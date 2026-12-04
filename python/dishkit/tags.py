"""From a person's request in plain words to the model's condition tags.

Three ways in, one way out (a tags dict that follows TAG_SCHEMA, then tags_to_tokens):
  request_to_tags(request, llm)    any language model you have a key for; llm is a function (system, user, schema) -> dict
  anthropic_llm(api_key=None)      a reference llm function for the Anthropic API, through its official Python SDK
  keyword_tags(request)            no language model at all: keywords, numbers and defaults (rougher, but free and offline)

Ingredients the model does not know are swapped for the nearest one it does know (data/substitutes.json, or the language
model's own suggestion when it is on the list), and every swap is reported in tags['substitutions'] so it can be said to the
person. Something with no reasonable substitute is left out and reported in tags['left_out'].
"""
import json, os, re

HERE = os.path.dirname(os.path.abspath(__file__)); DATA = os.path.normpath(os.path.join(HERE, '..', '..', 'data'))
TIME_CHOICES = [10, 20, 30, 45, 60, 90, 180]
KIND_CHOICES = ['stir', 'braise', 'soup', 'steam', 'other']; METHOD_CHOICES = ['dry', 'wet', 'steam', 'deep']
CUISINE_CHOICES = ['chinese', 'italian', 'french', 'other_western', 'japanese_korean', 'southeast_asian', 'other']
VESSEL_CHOICES = ['wok', 'nonstick', 'saucepan', 'stockpot', 'claypot', 'steamer']
FORMS = {'egg_custard': 'egg', 'whole_egg': 'egg', 'fresh_noodles': 'noodles'}      # forms the model chooses itself; tags name the base

TAG_SCHEMA = {
    'type': 'object', 'additionalProperties': False,
    'required': ['servings', 'time_minutes', 'kind', 'method', 'cuisine', 'skill', 'taste', 'vessels', 'ingredients', 'substitutions', 'left_out'],
    'properties': {
        'servings': {'type': 'integer', 'description': '1-8 people'},
        'time_minutes': {'type': 'integer', 'enum': TIME_CHOICES, 'description': 'the smallest of these that covers the time the person has'},
        'kind': {'type': 'string', 'enum': KIND_CHOICES}, 'method': {'type': 'string', 'enum': METHOD_CHOICES}, 'cuisine': {'type': 'string', 'enum': CUISINE_CHOICES},
        'skill': {'type': 'string', 'enum': ['easy', 'mid', 'hard']}, 'taste': {'type': 'string', 'enum': ['none', 'light', 'normal', 'strong']},
        'vessels': {'type': 'array', 'items': {'type': 'string', 'enum': VESSEL_CHOICES}},
        'ingredients': {'type': 'array', 'items': {'type': 'string'}, 'description': 'ingredient ids from the list only'},
        'substitutions': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': False, 'required': ['asked', 'used', 'why'],
                                                     'properties': {'asked': {'type': 'string'}, 'used': {'type': 'string'}, 'why': {'type': 'string'}}}},
        'left_out': {'type': 'array', 'items': {'type': 'string'}, 'description': 'things the person named that have no reasonable substitute in the list'},
    }}

PROMPT = """You turn a home cook's request into condition tags for a small cooking model. The model can only cook with ingredients that are listed, so list everything the dish needs: the foods the person names (each mapped to an id below), plus the ordinary seasonings, oil and water a home kitchen has and this dish would use (for example oil and salt for a stir-fry; water for a soup; soy sauce, garlic, ginger or scallion where usual). Do not add main ingredients the person did not mention.

If the person names a food that is not in the list, use the nearest id that cooks in a similar way and add an entry to "substitutions" (asked: what they said, used: the id, why: a few plain words in the person's language). If nothing in the list is reasonably close, leave it out and put it in "left_out". Never invent ids.

Fields: servings (1-8; 2 if not said). time_minutes: the smallest of 10, 20, 30, 45, 60, 90, 180 that covers the time the person has (30 if not said). kind: stir (stir-fry or scramble), braise (red-cooked, stewed in sauce), soup, steam, other (boiled noodles or pasta, cold dishes, fried things). method: dry (little or no water), wet (water or stock added), steam, deep (deep-fried). cuisine: chinese unless the request is clearly something else. skill: easy unless the person asks for something elaborate. taste: how salty: none, light, normal, strong. vessels: the pans to use (wok, nonstick, saucepan, stockpot, claypot, steamer).

Ingredient ids (id = Chinese name / English name):
{listing}"""


def _load(name): return json.load(open(os.path.join(DATA, name)))


def ingredients(): return _load('ingredients.json')


def system_prompt():
    ing = ingredients(); return PROMPT.replace('{listing}', '\n'.join(f'{k} = {v["zh"]} / {v["en"]}' for k, v in ing.items() if k not in FORMS))


# ---- the provider-neutral entry point -------------------------------------------------------------------------------------------
def request_to_tags(request, llm=None):
    """request: plain words in any language. llm: function(system, user, schema) -> dict following the schema, or None for the
    keyword fallback. Returns a cleaned tags dict (see normalize)."""
    if llm is None: return keyword_tags(request)
    return normalize(llm(system_prompt(), request, TAG_SCHEMA), request)


def anthropic_llm(api_key=None, model='claude-opus-5-5', effort='low'):
    """A reference llm function for the Anthropic API, using the official `anthropic` Python SDK. The key comes from the
    argument or the ANTHROPIC_API_KEY environment variable; it is only ever sent to the API. Returns a function, and keeps
    the token usage of every call in fn.usage so the cost can be shown."""
    import anthropic
    client = anthropic.Anthropic(api_key=api_key, timeout=120, max_retries=2) if api_key else anthropic.Anthropic(timeout=120, max_retries=2)

    def call(system, user, schema):
        kw = dict(model=model, max_tokens=4000, system=[{'type': 'text', 'text': system, 'cache_control': {'type': 'ephemeral'}}],
                  messages=[{'role': 'user', 'content': user}], output_config={'effort': effort, 'format': {'type': 'json_schema', 'schema': schema}})
        try: r = client.beta.messages.create(betas=['server-side-fallback-2026-07-01'], fallbacks='default', **kw)      # a declined request is retried on a fallback model in the same call
        except anthropic.BadRequestError: r = client.messages.create(**kw)
        call.usage.append({'input': r.usage.input_tokens, 'output': r.usage.output_tokens, 'cache_read': getattr(r.usage, 'cache_read_input_tokens', 0) or 0, 'cache_write': getattr(r.usage, 'cache_creation_input_tokens', 0) or 0})
        if r.stop_reason == 'refusal': raise RuntimeError('the language model declined this request')
        return json.loads(next(b.text for b in r.content if b.type == 'text'))
    call.usage = []
    return call


# ---- cleaning what came back -------------------------------------------------------------------------------------------------------
def normalize(t, request=''):
    """Clamp every field to what the model knows; map unknown ingredient words through data/substitutes.json; report swaps."""
    ing = ingredients(); subs = {k.lower(): v for k, v in _load('substitutes.json').items() if not k.startswith('_')}
    out = {'servings': max(1, min(8, int(t.get('servings') or 2))), 'time_minutes': min([x for x in TIME_CHOICES if x >= int(t.get('time_minutes') or 30)] or [180]),
           'kind': t.get('kind') if t.get('kind') in KIND_CHOICES else 'stir', 'method': t.get('method') if t.get('method') in METHOD_CHOICES else 'dry',
           'cuisine': t.get('cuisine') if t.get('cuisine') in CUISINE_CHOICES else 'chinese', 'skill': t.get('skill') if t.get('skill') in ('easy', 'mid', 'hard') else 'easy',
           'taste': t.get('taste') if t.get('taste') in ('none', 'light', 'normal', 'strong') else 'normal',
           'vessels': [v for v in VESSEL_CHOICES if v in (t.get('vessels') or [])] or ['wok'], 'ingredients': [], 'substitutions': [], 'left_out': list(t.get('left_out') or [])}
    for s in t.get('substitutions') or []:
        if s.get('used') in FORMS: s['used'] = FORMS[s['used']]
        if s.get('used') in ing: out['substitutions'].append({'asked': s.get('asked', ''), 'used': s['used'], 'why': s.get('why', '')})
        else: out['left_out'].append(s.get('asked', ''))
    for k in t.get('ingredients') or []:
        k2 = str(k).strip().lower().replace(' ', '_'); k2 = FORMS.get(k2, k2)
        if k2 in ing: out['ingredients'].append(k2); continue
        sub = subs.get(str(k).strip().lower())
        if sub and sub[0]: out['ingredients'].append(sub[0]); out['substitutions'].append({'asked': str(k), 'used': sub[0], 'why': sub[1]})
        else: out['left_out'].append(str(k))
    for s in out['substitutions']:
        if s['used'] not in out['ingredients']: out['ingredients'].append(s['used'])
    out['ingredients'] = sorted(set(out['ingredients']), key=list(ing).index)
    for need, ids in (('dry', ['oil']), ('wet', ['water']), ('steam', ['water']), ('deep', ['oil'])):
        if out['method'] == need:
            for x in ids:
                if x not in out['ingredients']: out['ingredients'].append(x)
    if out['method'] == 'steam' and 'steamer' not in out['vessels'] and 'wok' not in out['vessels']: out['vessels'].append('steamer')
    return out


def tags_to_tokens(t):
    """A tags dict -> the model's tag tokens, in the order the model was trained on."""
    ing = ingredients(); order = list(ing)
    have = sorted({x for x in t['ingredients'] if x in ing}, key=order.index)
    return (['SERV_%d' % t['servings'], 'TIME_%d' % t['time_minutes'], 'KIND_' + t['kind'], 'METH_' + t['method'], 'CUI_' + t['cuisine'], 'SKILL_' + t['skill'], 'TASTE_' + t['taste']]
            + ['VES_' + v for v in VESSEL_CHOICES if v in t['vessels']] + ['HAVE'] + ['I_' + x for x in have])


# ---- the fallback: no language model ------------------------------------------------------------------------------------------------
ZH_NUM = {'一': 1, '两': 2, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10, '半': 0.5}
EN_NUM = {'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5, 'six': 6, 'seven': 7, 'eight': 8, 'ten': 10, 'fifteen': 15, 'twenty': 20, 'thirty': 30, 'forty': 40, 'forty-five': 45, 'sixty': 60, 'ninety': 90}


def _zh_number(s):
    if not s: return None
    if s.isdigit(): return int(s)
    if s == '半': return 0.5
    if '十' in s:
        a, _, b = s.partition('十'); return (ZH_NUM.get(a, 1) if a else 1) * 10 + (ZH_NUM.get(b, 0) if b else 0)
    return ZH_NUM.get(s)


def keyword_tags(request):
    """A rough reading of the request with keywords only. Good enough to try the model without any key."""
    r = request.lower(); ing = ingredients(); subs = {k.lower(): v for k, v in _load('substitutes.json').items() if not k.startswith('_')}
    minutes = None
    m = re.search(r'(\d+)\s*(分钟|分|min|minute)', r) or re.search(r'([一二两三四五六七八九十半]+)\s*(分钟|分)', r)
    if m: minutes = _zh_number(m.group(1)) if not m.group(1).isdigit() else int(m.group(1))
    m = re.search(r'(\d+|[一二两三半])\s*(个)?\s*(小时|hour|hr)', r) or re.search(r'(an|one|two|half an)\s*(hour)', r)
    if m: v = m.group(1); minutes = 60 * ({'an': 1, 'one': 1, 'two': 2, 'half an': 0.5}.get(v) or _zh_number(v) or 1)
    m = re.search(r'\b(ten|fifteen|twenty|thirty|forty-five|forty|sixty|ninety)\s*(min|minute)', r)
    if m: minutes = EN_NUM[m.group(1)]
    if minutes is None: minutes = 20 if re.search(r'快|赶时间|quick|fast|hurry', r) else 90 if re.search(r'慢慢|周末|不赶|slow|weekend', r) else 30
    serv = 2; m = re.search(r'([一两二三四五六七八\d])\s*(个人|口人|人份|人)', r) or re.search(r'for\s+(\d|one|two|three|four|five|six)\b', r) or re.search(r'(\d)\s*(people|servings|persons)', r)
    if m: v = m.group(1); serv = int(v) if v.isdigit() else EN_NUM.get(v) or ZH_NUM.get(v, 2)
    if re.search(r'一个人|just me|for myself|只有我', r): serv = 1
    kind = 'soup' if re.search(r'汤|soup|broth', r) and not re.search(r'汤面|noodle soup', r) else 'braise' if re.search(r'炖|红烧|焖|卤|braise|stew', r) else 'steam' if re.search(r'蒸|steam', r) else 'stir'
    found = []; taken = r
    words = sorted(((w.lower(), k) for k, v in ing.items() for w in v['keywords']), key=lambda x: -len(x[0]))
    for w, k in words:
        if w and w in taken:
            if re.fullmatch(r'[a-z ]+', w) and not re.search(r'\b' + re.escape(w) + r's?\b', taken): continue
            found.append(k); taken = taken.replace(w, ' ')
    substitutions = []; left = []
    for w, (k, why) in sorted(subs.items(), key=lambda x: -len(x[0])):
        if w in taken:
            if k: found.append(k); substitutions.append({'asked': w, 'used': k, 'why': why})
            else: left.append(w)
            taken = taken.replace(w, ' ')
    if re.search(r'面|noodle|pasta|意面|饭|rice', r) and kind == 'stir' and not re.search(r'炒饭|炒面|fried rice|fried noodle', r): kind = 'other'
    if kind == 'stir' and re.search(r'汤面|noodle soup', r): kind = 'other'
    method = {'soup': 'wet', 'braise': 'wet', 'steam': 'steam', 'stir': 'dry'}.get(kind, 'wet' if any(k in found for k in ('noodles', 'pasta', 'spaghetti', 'rice_noodles', 'glass_noodles', 'macaroni', 'penne')) else 'dry')
    if re.search(r'炸|deep[- ]fr', r): method = 'deep'
    taste = 'light' if re.search(r'少盐|清淡|淡一点|light|not too salty|less salt|mild', r) else 'strong' if re.search(r'重口|咸一点|下饭|strong|bold|salty', r) else 'normal'
    cuisine = 'italian' if any(k in found for k in ('pasta', 'spaghetti', 'penne', 'macaroni')) or 'pasta' in r else 'chinese' if re.search(r'[一-鿿]', request) else 'other_western' if re.search(r'butter|cream|steak', r) else 'chinese'
    vessels = {'stir': ['wok'], 'braise': ['wok', 'claypot'], 'soup': ['stockpot'], 'steam': ['wok', 'steamer'], 'other': ['saucepan', 'wok']}[kind]
    base = ['oil', 'salt'] + (['water'] if method in ('wet', 'steam') else []) + (['light_soy_sauce'] if kind == 'braise' and cuisine == 'chinese' else [])
    return normalize({'servings': serv, 'time_minutes': minutes, 'kind': kind, 'method': method, 'cuisine': cuisine, 'skill': 'easy', 'taste': taste,
                      'vessels': vessels, 'ingredients': found + base, 'substitutions': substitutions, 'left_out': left}, request)

"""to_recipe(script, lang): readable cooking steps from a script's tokens, in Chinese ('zh') or English ('en').

Mechanical: one line per step, nothing invented. Consecutive waits are merged; the heat and stirring that go with a wait are
said in the same line, so the recipe reads like what a cook would write rather than like a machine log.
"""
import json, os
from .script import parse, uses, base_id

HERE = os.path.dirname(os.path.abspath(__file__))
_ING = None
DRY_SEASONING = {'salt', 'sugar', 'rock_sugar', 'brown_sugar', 'msg', 'chicken_bouillon', 'black_pepper', 'white_pepper', 'pepper', 'starch', 'sweet_potato_starch', 'flour'}
NO_CUT = {'quail_egg', 'noodles', 'fresh_noodles', 'pasta', 'spaghetti', 'penne', 'macaroni', 'rice_noodles', 'glass_noodles', 'cooked_rice', 'peanut', 'cashew', 'sesame', 'sesame_seed', 'black_sesame', 'corn', 'bean_sprout', 'enoki', 'sichuan_pepper', 'star_anise', 'bay_leaf', 'clove', 'red_date', 'dried_shrimp'}      # said by name only


def names():
    global _ING
    if _ING is None: _ING = json.load(open(os.path.normpath(os.path.join(HERE, '..', '..', 'data', 'ingredients.json'))))
    return _ING


PAN_KINDS = ['wok', 'nonstick', 'saucepan', 'stockpot', 'claypot', 'steamer']
PAN_WORDS = {'zh': dict(zip(PAN_KINDS, ['铁锅', '不粘锅', '奶锅', '汤锅', '砂锅', '蒸笼'])), 'en': dict(zip(PAN_KINDS, ['wok', 'frying pan', 'saucepan', 'stockpot', 'clay pot', 'steamer']))}
FLAME_LEVELS = ['off', 'low', 'medium-low', 'medium', 'medium-high', 'high']
HEAT_WORDS = {'zh': dict(zip(FLAME_LEVELS, ['关火', '小火', '中小火', '中火', '中大火', '大火'])),
        'en': dict(zip(FLAME_LEVELS, FLAME_LEVELS))}


def nm(k, lang):
    n = names().get(k); return (n['zh'] if lang == 'zh' else n['en']) if n else k.replace('_', ' ')


def grams(x, lang):
    v = int(round(x)) if x >= 10 else (int(x) if float(x).is_integer() else x); return f'{v} 克' if lang == 'zh' else f'{v} g'


def dur(s, lang):
    if s >= 3600: v = round(s / 3600, 1); v = int(v) if float(v).is_integer() else v; return f'{v} 小时' if lang == 'zh' else f'{v} h'
    if s >= 120: return f'{round(s / 60)} 分钟' if lang == 'zh' else f'{round(s / 60)} min'
    return f'{int(s)} 秒' if lang == 'zh' else f'{int(s)} s'


def cut(k, mm, shape, lang):
    mm = int(mm) if float(mm).is_integer() else mm
    if base_id(k) == 'egg' or k in NO_CUT: return ''
    if lang == 'zh':
        if shape == 1: return f'切成 {mm} 毫米厚片'
        if shape == 2: return f'切成 {mm} 毫米细丝' if mm <= 4 else f'切成 {mm} 毫米宽条'
        return '剁碎' if mm <= 2 else f'切成 {mm} 毫米小丁' if mm <= 12 else '整个或切大块' if mm >= 50 else f'切成 {mm} 毫米大块'
    if shape == 1: return f'sliced {mm} mm thick'
    if shape == 2: return f'shredded ({mm} mm)' if mm <= 4 else f'cut in {mm} mm strips'
    return 'minced' if mm <= 2 else f'diced ({mm} mm)' if mm <= 12 else 'whole or in large pieces' if mm >= 50 else f'cut in {mm} mm chunks'


def _stir(e, lang):
    if lang == 'zh': return '不翻动' if e == 0 else '不停翻炒' if e <= 3 else f'每 {e} 秒左右翻一下'
    return "don't stir" if e == 0 else 'stir constantly' if e <= 3 else f'stir every {e} s or so'


def to_recipe(script, lang='zh'):
    """Returns {'ingredients': [(name, amount text)], 'steps': [str], 'total_time': str, 'method': str}."""
    steps = parse(script); u = uses(steps); zh = lang == 'zh'; out = []; pan = None; pending = []
    egg_word = lambda s: ('整只磕进锅' if zh else 'cracked in whole') if s.get('fried') else ('摊成薄蛋皮' if zh else 'spread into a thin omelette') if s.get('omelette') else (('打散' if zh else 'beaten') if base_id(s['id']) == 'egg' and s['id'] != 'whole_egg' else ('带壳整个' if zh else 'whole, in the shell'))

    prefix = []

    def flush():
        if pending:
            line = ('，' if zh else ', ').join(pending); out.append(''.join(prefix) + line[:1].upper() + line[1:] + ('。' if zh else '.')); pending.clear(); prefix.clear()
    i = 0
    while i < len(steps):
        s = steps[i]; d = s['do']; here = ''
        if d == 'pan':
            if s['pan'] != pan and pan is not None: flush(); prefix.append(f'【换{PAN_WORDS["zh"][s["pan"]]}】' if zh else f'[{PAN_WORDS["en"][s["pan"]]}] ')
            elif pan is None: prefix.append(f'【{PAN_WORDS["zh"][s["pan"]]}】' if zh else f'[{PAN_WORDS["en"][s["pan"]]}] ')
            pan = s['pan']; i += 1; continue
        if d == 'heat': pending.append(('关火' if s['level'] == 'off' else '开' + HEAT_WORDS['zh'][s['level']]) if zh else ('turn off the heat' if s['level'] == 'off' else f'heat on {s["level"]}'))
        elif d == 'lid': pending.append(('盖上盖子' if s['on'] else '打开盖子') if zh else ('cover with the lid' if s['on'] else 'take the lid off'))
        elif d == 'stir': pending.append(_stir(s['every'], lang))
        elif d == 'wait':
            total = s['s']
            while i + 1 < len(steps) and steps[i + 1]['do'] == 'wait': i += 1; total += steps[i]['s']
            pending.append(f'煮 {dur(total, lang)}' if zh else f'cook {dur(total, lang)}'); flush()
        elif d == 'add':
            how = egg_word(s) if base_id(s['id']) in ('egg',) else cut(s['id'], s['mm'], s['shape'], lang)
            extra = []
            if s['with']: extra.append(('先用' + '、'.join(f'{nm(k, lang)} {grams(x, lang)}' for k, x in s['with'].items()) + '拌匀') if zh else ('mixed first with ' + ', '.join(f'{grams(x, lang)} {nm(k, lang)}' for k, x in s['with'].items())))
            if s.get('rack'): extra.append('装盘放进蒸笼' if zh else 'on a plate on the steaming rack')
            if s.get('mash_in'): extra.append('压碎' if zh else 'mashed')
            body = f'下{nm(s["id"], lang)} {grams(s["g"], lang)}' if zh else f'add {grams(s["g"], lang)} {nm(s["id"], lang)}'
            pending.append(body + ('（' + '，'.join([x for x in [how] + extra if x]) + '）' if zh else ' (' + '; '.join([x for x in [how] + extra if x]) + ')') if (how or extra) else body)
        elif d == 'pour':
            if s.get('frying'): pending.append(f'倒入{nm(s["id"], lang)} {grams(s["g"], lang)}（炸用）' if zh else f'pour in {grams(s["g"], lang)} {nm(s["id"], lang)} for deep-frying')
            else: pending.append(f'加{"热" if s.get("hot") else ""}{nm(s["id"], lang)} {grams(s["g"], lang)}' if zh else f'add {grams(s["g"], lang)} {"hot " if s.get("hot") else ""}{nm(s["id"], lang)}')
        elif d == 'dress':
            dry = s['id'] in DRY_SEASONING
            pending.append((f'最后撒上{nm(s["id"], lang)} {grams(s["g"], lang)}' if dry else f'最后浇上{nm(s["id"], lang)} {grams(s["g"], lang)}') if zh else (f'sprinkle {grams(s["g"], lang)} {nm(s["id"], lang)} over the plate' if dry else f'drizzle {grams(s["g"], lang)} {nm(s["id"], lang)} over the plate'))
        elif d == 'take':
            what = '、'.join(nm(k, lang) for k in s['ids']) if zh else ' and '.join(nm(k, lang) for k in s['ids'])
            pending.append((f'把{what or "锅中食材"}' + ('捞出来控干水' if s['drain'] else '先盛到碗里')) if zh else (f'lift out the {what or "contents"}' + (' and drain' if s['drain'] else ' and set aside')))
        elif d == 'back': pending.append((('、'.join(nm(k, lang) for k in s['ids']) or '先盛出的') + '倒回锅里') if zh else ('return the ' + (' and '.join(nm(k, lang) for k in s['ids']) or 'set-aside food') + ' to the pan'))
        elif d == 'drain': pending.append(('连锅倒进漏勺，留下食材' if s['all'] else '倒掉锅里的水') if zh else ('tip everything into a colander to drain' if s['all'] else 'pour off the liquid'))
        elif d == 'serve': pending.append('装盘' if zh else 'serve'); flush()
        elif d == 'garnish': pending.append(f'最后撒{nm(s["id"], lang)} {grams(s["g"], lang)}（{cut(s["id"], s["mm"], s["shape"], lang)}）' if zh else f'garnish with {grams(s["g"], lang)} {nm(s["id"], lang)} ({cut(s["id"], s["mm"], s["shape"], lang)})')
        elif d == 'mash': pending.append(f'用勺背把{nm(s["id"], lang) if s["id"] else "锅中食材"}碾碎' if zh else f'mash the {nm(s["id"], lang) if s["id"] else "contents"}')
        elif d == 'cut': pending.append(f'把{nm(s["id"], lang)}{cut(s["id"], s["mm"], s["shape"], lang)}' if zh else f'cut the {nm(s["id"], lang)}: {cut(s["id"], s["mm"], s["shape"], lang)}')
        i += 1
    flush()
    ings = [(nm(k, lang), grams(g, lang) if g > 0 else ('炸用油' if zh else 'for deep-frying')) for k, g in sorted(u['grams'].items(), key=lambda kv: -kv[1])]
    meth = {'zh': {'dry': '炒/煎（少水）', 'wet': '煮/炖（加水）', 'steam': '蒸', 'deep': '炸'}, 'en': {'dry': 'dry heat (little water)', 'wet': 'simmered in liquid', 'steam': 'steamed', 'deep': 'deep-fried'}}[lang][u['method']]
    return {'ingredients': ings, 'steps': [s for s in out if s.strip('。.')], 'total_time': dur(u['seconds'], lang), 'method': meth}

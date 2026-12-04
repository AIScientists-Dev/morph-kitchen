"""Food-safety rules, from general kitchen guidance (not tuned on any test set). Used twice: while the model writes (a script
may not end while a rule is unmet) and when the kit chooses (a script that breaks a rule is repaired or rejected).

Which foods (data/ingredients.json, field safety_group):
  poultry  chicken, duck                       must be cooked through (the usual guidance: 74 °C / 165 °F inside)
  pork     pork cuts, ribs, belly, bacon        must be cooked through (63-71 °C inside)
  mince    minced pork, beef or chicken         cooked until no pink is left (71 °C inside)
  seafood  fish and shrimp                      flesh opaque and flaking (the "10 minutes per inch" rule of thumb)
  egg      eggs                                 set; the kit does not offer runny or raw eggs
  bean     green beans, long beans              cooked through: raw or half-cooked beans can make people ill

How long on the heat, at least (seconds; d = how thick the pieces are, in mm, as the script cuts them). Heat takes longer to
reach the middle of thicker pieces, roughly with the square of the thickness, so the rules grow with d²:
  poultry  max(300, 120 + 1.2 d²)     e.g. 3 mm strips 5 min, 20 mm pieces 10 min, 30 mm pieces 20 min
  pork     max(180,  90 + 1.0 d²)     e.g. 3 mm slices 3 min, 25 mm chunks 12 min
  mince    max(360,  90 + 1.0 d²)     at least 6 min
  seafood  max(90, 24 d)              e.g. 10 mm fish 4 min (10 minutes per 25 mm)
  egg      90; a steamed custard or an egg in its shell 480
  bean     600                        10 min
Time counts while the pan's heat is on: low heat counts half, medium-low three quarters, off not at all. Each portion is
counted on its own (a handful added late gets only its own time), and a safety food scattered on raw as a garnish fails.
Cold liquid must come up to heat first (60 s plus 0.25 s a gram of heating does not count), and a later cut sets the size. These rules lower the
risk; they are not a guarantee. A thermometer is the real check.
"""
import json, os
from .script import parse

HERE = os.path.dirname(os.path.abspath(__file__))
_GROUP = None
# what the model's own outcome guess must say for each group: the ingredient listed, with doneness at least this bin (0-7)
MIN_DONE_BIN = {'poultry': 5, 'pork': 5, 'mince': 5, 'seafood': 4, 'egg': 4, 'bean': 4}
SAFETY_TEXT = {
    'poultry': ('鸡鸭肉要完全熟透', 'poultry must be cooked all the way through'),
    'pork': ('猪肉要完全熟透', 'pork must be cooked all the way through'),
    'mince': ('肉末要炒到完全不见粉色', 'minced meat must be cooked until no pink is left'),
    'seafood': ('鱼虾要熟透', 'fish and shrimp must be cooked through'),
    'egg': ('鸡蛋要完全凝固', 'eggs must be fully set'),
    'bean': ('四季豆、豆角必须烧熟，夹生的会让人中毒', 'green beans must be cooked through; half-cooked ones can make people ill'),
}


def group_of(ing):
    global _GROUP
    if _GROUP is None:
        _GROUP = {k: v.get('safety_group') for k, v in json.load(open(os.path.normpath(os.path.join(HERE, '..', '..', 'data', 'ingredients.json')))).items()}
    return _GROUP.get(ing)


def required_seconds(group, mm, form=None):
    if group == 'poultry': return max(300.0, 120 + 1.2 * mm * mm)
    if group == 'pork': return max(180.0, 90 + 1.0 * mm * mm)
    if group == 'mince': return max(360.0, 90 + 1.0 * mm * mm)
    if group == 'seafood': return max(90.0, 24 * mm)
    if group == 'egg': return 480.0 if form in ('egg_custard', 'whole_egg', 'quail_egg') else 90.0
    if group == 'bean': return 600.0
    return 0.0


HEAT_WEIGHT = {'off': 0.0, 'low': 0.5, 'medium-low': 0.75}      # any other level counts in full


LIQUID_IDS = {'water', 'stock', 'garlic_water', 'scallion_ginger_water', 'beer', 'cola', 'milk', 'coconut_milk', 'cream', 'white_wine', 'cooking_wine', 'canned_tomato', 'tomato_sauce'}


def portions(tokens):
    """Every portion of food put in a pan or on the plate, with the seconds it spent over real heat. Each ADD is its own portion
    (a second handful added late gets only the time after it went in); a garnish goes on raw and gets none. Cold liquid poured
    into a pan must heat up first: 60 s plus a quarter of a second per gram (about 7 minutes for 1.5 litres) of heating does
    not count for the food in that pan. A later CUT sets the piece size to the new cut."""
    pan, flame, warm, out = None, {}, {}, []
    same = lambda p, ids: not ids or p['base'] in {('egg' if i in ('egg_custard', 'whole_egg') else i) for i in ids}
    for s in parse(tokens):
        d = s['do']
        if d == 'pan': pan = s['pan']
        elif d == 'heat': flame[pan] = s['level']
        elif d == 'pour' and s['id'] in LIQUID_IDS and not s.get('hot') and not s.get('frying'): warm[pan] = warm.get(pan, 0.0) + 60 + 0.25 * s['g']
        elif d in ('add', 'garnish'):
            out.append({'id': s['id'], 'base': 'egg' if s['id'] in ('egg_custard', 'whole_egg') else s['id'], 'mm': s['mm'], 'seconds': 0.0, 'where': pan if d == 'add' else 'plate'})
        elif d == 'cut':
            for p in out:
                if same(p, [s['id']]): p['mm'] = max(p['mm'], s['mm'])
        elif d == 'wait':
            heat = s['s'] * HEAT_WEIGHT.get(flame.get(pan, 'off'), 1.0); used = min(heat, warm.get(pan, 0.0)); warm[pan] = warm.get(pan, 0.0) - used
            for p in out:
                if p['where'] in ('plate', 'aside'): continue
                h = s['s'] * HEAT_WEIGHT.get(flame.get(p['where'], 'off'), 1.0)
                if p['where'] == pan: h -= used
                p['seconds'] += max(0.0, h)
        elif d == 'take':
            for p in out:
                if p['where'] == pan and same(p, s['ids']): p['where'] = 'aside'
        elif d == 'back':
            for p in out:
                if p['where'] == 'aside' and same(p, s['ids']): p['where'] = pan
        elif d == 'drain':
            warm[pan] = 0.0
            if s['all']:
                for p in out:
                    if p['where'] == pan: p['where'] = 'aside'
    return out


def short_of_heat(tokens):
    """[(ingredient, group, seconds it had, seconds it needs)] for every portion of a safety food that has had too little heat."""
    bad = {}
    for p in portions(tokens):
        g = group_of(p['base'])
        if not g: continue
        need = required_seconds(g, p['mm'], p['id'])
        if p['seconds'] < need and (p['base'] not in bad or p['seconds'] < bad[p['base']][2]): bad[p['base']] = (p['base'], g, p['seconds'], need)
    return list(bad.values())


def outcome_problems(tokens, outcome):
    """What the model's own outcome guess says against safety: not cooked, or a safety food it does not confirm as cooked."""
    probs = []
    if outcome is None: return [('没有结果预测', 'no outcome guess')]
    if outcome['verdict'] in ('raw', 'unsafe') or outcome['severity'] >= 3: probs.append(('模型预计没熟或不安全', 'the model expects it raw or unsafe'))
    done = {}
    for it in outcome['items']:
        b = 'egg' if it['ingredient'] in ('egg_custard', 'whole_egg') else it['ingredient']; done[b] = max(done.get(b, -1), it['done'])
    for s in parse(tokens):
        if s['do'] != 'add': continue
        k = 'egg' if s['id'] in ('egg_custard', 'whole_egg') else s['id']; g = group_of(k)
        if g and done.get(k, -1) < MIN_DONE_BIN[g]:
            probs.append((f'模型没有确认{k}已熟透', f'the model does not confirm the {k.replace("_", " ")} is cooked through'))
    return list(dict.fromkeys(probs))

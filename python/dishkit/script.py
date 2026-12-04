"""A script's tokens as steps, and what a script uses. Written from the token definitions in model/TOKENS.md.

parse(tokens) -> list of steps, each a dict with 'do' and its fields:
    pan        {'pan'}                                     the pan in use changes (wok, nonstick, saucepan, stockpot, claypot, steamer)
    heat       {'level'}                                   off, low, medium-low, medium, medium-high, high
    lid        {'on'}
    stir       {'every'}                                   seconds between stirs; 0 = stop stirring
    wait       {'s'}                                       let it cook this many seconds
    add        {'id', 'g', 'mm', 'shape', 'whole', 'fried', 'omelette', 'mash_in', 'rack', 'with': {id: g}}
    pour       {'id', 'g', 'hot', 'frying'}                something pourable goes into the pan (hot: already hot; frying: oil for deep-frying)
    dress      {'id', 'g'}                                 a liquid poured over the plate at the end
    take       {'ids', 'drain'}                            lift out (and drain); no ids = everything
    back       {'ids'}                                     return what was taken out
    drain      {'all'}                                     pour off the liquid (all: tip everything into a colander)
    serve      {}
    garnish    {'id', 'g', 'mm', 'shape'}                  on the plate at the end
    mash       {'id'}
    cut        {'id', 'mm', 'shape'}
shape: 1 = slices (mm thick), 2 = strips (mm wide), 3 = pieces (mm across).
"""
SHAPES = {1: 'slice', 2: 'strip', 3: 'piece'}
WATER_LIKE = {'water', 'stock', 'garlic_water', 'scallion_ginger_water', 'beer', 'cola', 'milk', 'coconut_milk', 'cream', 'white_wine', 'cooking_wine', 'canned_tomato', 'tomato_sauce'}
EGG_FORMS = {'egg_custard': 'egg', 'whole_egg': 'egg', 'fresh_noodles': 'noodles'}


def _num(tok): return float(tok.split('_', 1)[1])


def parse(tokens):
    toks = [t for t in tokens if t not in ('<end>', '<cut>')]; steps = []; i = 0; last = None; pan = None
    ing = lambda k: toks[k][2:] if k < len(toks) and toks[k].startswith('I_') else None
    while i < len(toks):
        t = toks[i]; i += 1
        if t.startswith('PAN_'): pan = t[4:]; steps.append({'do': 'pan', 'pan': pan})
        elif t.startswith('FLAME_'): steps.append({'do': 'heat', 'level': t[6:]})
        elif t.startswith('LID_'): steps.append({'do': 'lid', 'on': t == 'LID_on'})
        elif t.startswith('STIR_'): steps.append({'do': 'stir', 'every': int(t[5:])})
        elif t == 'WAIT': steps.append({'do': 'wait', 's': _num(toks[i])}); i += 1
        elif t == 'ADD':
            last = {'do': 'add', 'id': ing(i), 'g': _num(toks[i + 1]), 'mm': _num(toks[i + 2]), 'shape': int(_num(toks[i + 3])), 'with': {}}; i += 4; steps.append(last)
        elif t in ('RACK', 'FRIED', 'OMELETTE', 'MASHIN') and last is not None: last[{'RACK': 'rack', 'FRIED': 'fried', 'OMELETTE': 'omelette', 'MASHIN': 'mash_in'}[t]] = True
        elif t == 'WITH' and last is not None: last['with'][ing(i)] = last['with'].get(ing(i), 0) + _num(toks[i + 1]); i += 2
        elif t == 'POUR': last = {'do': 'pour', 'id': ing(i), 'g': _num(toks[i + 1])}; i += 2; steps.append(last)
        elif t in ('HOT', 'FRYING') and last is not None: last[t.lower() if t == 'HOT' else 'frying'] = True
        elif t == 'DRESS': steps.append({'do': 'dress', 'id': ing(i), 'g': _num(toks[i + 1])}); i += 2
        elif t in ('TAKE', 'TAKED', 'BACK'):
            ids = []
            while ing(i): ids.append(ing(i)); i += 1
            steps.append({'do': 'back', 'ids': ids} if t == 'BACK' else {'do': 'take', 'ids': ids, 'drain': t == 'TAKED'})
        elif t in ('DRAIN', 'DRAINALL'): steps.append({'do': 'drain', 'all': t == 'DRAINALL'})
        elif t == 'SERVE': steps.append({'do': 'serve'})
        elif t == 'GARNISH': steps.append({'do': 'garnish', 'id': ing(i), 'g': _num(toks[i + 1]), 'mm': _num(toks[i + 2]), 'shape': int(_num(toks[i + 3]))}); i += 4
        elif t == 'MASH':
            s = {'do': 'mash', 'id': ing(i)}; i += 1 if s['id'] else 0; steps.append(s)
        elif t == 'CUT': steps.append({'do': 'cut', 'id': ing(i), 'mm': _num(toks[i + 1]), 'shape': int(_num(toks[i + 2]))}); i += 3
        else: raise ValueError('unexpected token ' + t)
    return steps


def uses(steps):
    """{'grams': {id: g}, 'seconds': total waiting, 'method': dry|wet|steam|deep, 'pans': [...], 'deep_oil': g}"""
    g = {}; secs = 0.0; deep = False; rack = False; watery = 0.0; pans = []; deep_oil = 0.0
    def put(k, x): g[k] = g.get(k, 0) + x
    for s in steps:
        d = s['do']
        if d == 'pan' and s['pan'] not in pans: pans.append(s['pan'])
        elif d in ('add', 'garnish'):
            put(s['id'], s['g']); rack = rack or s.get('rack', False)
            for k, x in s.get('with', {}).items(): put(k, x)
        elif d == 'pour':
            if s.get('frying'): deep = True; deep_oil += s['g']; put(s['id'], 0)
            else: put(s['id'], s['g'])
            if s['id'] in WATER_LIKE: watery += s['g']
        elif d == 'dress': put(s['id'], s['g'])
        elif d == 'wait': secs += s['s']
    return {'grams': g, 'seconds': secs, 'method': 'deep' if deep else 'steam' if rack else 'wet' if watery >= 150 else 'dry', 'pans': pans, 'deep_oil': deep_oil}


def base_id(k): return EGG_FORMS.get(k, k)


HEAT_WEIGHT = {'off': 0.0, 'low': 0.5, 'medium-low': 0.75, 'medium': 1.0, 'medium-high': 1.0, 'high': 1.0}


def heat_exposure(steps):
    """For each ingredient added to a pan: how long it sat over the heat (seconds, low heat counted at half), and how thick
    its pieces are (mm). A plain, open estimate, used only for the cautious safety rules in choose.py."""
    flame = {}; inside = {}; out = {}; cur = None; held = set()
    for s in steps:
        d = s['do']
        if d == 'pan': cur = s['pan']; inside.setdefault(cur, set())
        elif d == 'heat': flame[cur] = s['level']
        elif d == 'add':
            k = base_id(s['id']); inside.setdefault(cur, set()).add(k); e = out.setdefault(k, {'seconds': 0.0, 'mm': 0.0}); e['mm'] = max(e['mm'], s['mm'])
        elif d == 'wait':
            for p, items in inside.items():
                w = HEAT_WEIGHT.get(flame.get(p, 'off'), 1.0) * s['s']
                for k in items: out[k]['seconds'] += w
        elif d == 'take':
            ids = {base_id(k) for k in s['ids']} or set(inside.get(cur, set()))
            inside[cur] = inside.get(cur, set()) - ids; held |= ids
        elif d == 'back':
            ids = {base_id(k) for k in s['ids']} or set(held)
            inside.setdefault(cur, set()).update(i for i in ids if i in out); held -= ids
        elif d == 'drain' and s['all']: held |= inside.get(cur, set()); inside[cur] = set()
    return out

"""Choosing one script out of several, with nothing but the model and open checks (no cooking simulator).

A version can only be served if it is safe and complete (it cooks every main ingredient it was given). Safety comes first and
is not traded against anything else (rules in safety.py):
  - every safety food (poultry, pork, minced meat, fish and shrimp, eggs, green beans) has had enough heat for its cut size;
  - the model's own outcome guess does not say raw or unsafe, and lists each safety food as cooked through.
A candidate that fails safety is sent to the model's repair task (up to `repairs` attempts in all) and checked again. If no
candidate is safe, choose() returns refused=True and no script: the kit then says it found no safe version.

Among safe candidates, the other open checks decide:
  1. it follows the grammar and ends (the model did not run out of room);
  2. it uses every main ingredient it was given, and nothing it was not given;
  3. its waiting adds up to no more than the time the person has;
  4. it is the method asked for (deep-frying only when asked, steaming when asked, liquid for soups and braises);
  5. the model's outcome guess shows no serious fault.
Candidates that pass all of these are ranked by the model's probability that nothing serious goes wrong, then by fewer steps.
If none passes all of them, the best safe one is returned with passed=False and the reasons.
"""
from .script import parse, uses, base_id
from .recipe import names
from .safety import short_of_heat, outcome_problems, SAFETY_TEXT


def tag_info(tags):
    """The parts of the tag tokens the checks need: ingredients on hand, time limit (minutes or 'max'), kind and method."""
    out = {'have': [], 'time': None, 'kind': None, 'method': None}; fields = {'TIME': 'time', 'KIND': 'kind', 'METH': 'method'}
    for tok in tags:
        head, _, rest = tok.partition('_')
        if head == 'I': out['have'].append(rest)
        elif head in fields: out[fields[head]] = rest
    return out


def safety_problems(script, outcome):
    ing = names(); probs = []
    for k, g, had, need in short_of_heat(script):
        zh, en = SAFETY_TEXT[g]; probs.append((f'安全：{zh}（{ing[k]["zh"]}加热约 {round(had / 60, 1)} 分钟，至少要 {round(need / 60, 1)} 分钟）', f'safety: {en} ({ing[k]["en"]} had about {round(had / 60, 1)} min on the heat, needs at least {round(need / 60, 1)})'))
    return probs + [('安全：' + a, 'safety: ' + b) for a, b in outcome_problems(script, outcome)]


def check(script, tags, outcome=None, model=None):
    """One candidate: {'safe', 'passed', 'problems': [(zh, en)], 'score'}"""
    info = tag_info(tags); ing = names(); probs = []
    if not script or script[-1] == '<cut>' or (model is not None and not model.valid(script)):
        return {'safe': False, 'passed': False, 'problems': [('脚本不完整', 'the script is incomplete')], 'score': -1.0}
    sp = safety_problems(script, outcome)
    u = uses(parse(script)); used = {base_id(k) for k in u['grams']}
    missing = [k for k in info['have'] if ing.get(k, {}).get('main') and k not in used]
    extra = [k for k in used if k not in info['have']]
    if missing: probs.append(('没用上：' + '、'.join(ing[k]['zh'] for k in missing), 'does not use: ' + ', '.join(ing[k]['en'] for k in missing)))
    if extra: probs.append(('用了没给的：' + '、'.join(ing.get(k, {}).get('zh', k) for k in extra), 'uses something not given: ' + ', '.join(ing.get(k, {}).get('en', k) for k in extra)))
    if info['time'] and info['time'] != 'max' and u['seconds'] > 60 * float(info['time']) + 1e-6:
        probs.append((f'超时（要 {round(u["seconds"] / 60)} 分钟）', f'takes too long ({round(u["seconds"] / 60)} min)'))
    m = info['method']
    if (u['method'] == 'deep') != (m == 'deep') or (m == 'steam' and u['method'] != 'steam') or (m == 'wet' and u['method'] not in ('wet', 'steam')):
        probs.append(('做法和要求不一致', f'cooks by a different method ({u["method"]}) than asked ({m})'))
    score = 0.0
    if outcome is not None:
        score = outcome['pass_prob']
        if outcome['severity'] >= 2: probs.append(('模型预计会出问题：' + outcome['verdict'], 'the model expects a fault: ' + outcome['verdict']))
    complete = not missing and bool(used & {k for k in ing if ing[k].get('type') == 'food'})      # it actually cooks the food it was given
    return {'safe': not sp and complete, 'passed': not sp and complete and not probs, 'problems': sp + probs, 'score': round(score - 0.0005 * len(script), 4)}


def choose(model, tags, scripts, repairs=4):
    """Score every candidate, repair unsafe ones, pick one.
    Returns {'refused', 'index', 'script', 'outcome', 'safe', 'passed', 'problems', 'repaired', 'candidates': [...]};
    when refused is True, script is None: no safe version was found."""
    rows = []

    def add(s, i, repaired=False):
        ok_shape = bool(s) and s[-1] != '<cut>' and model.valid(s)
        o = model.predict_outcome(s, tags) if ok_shape else None
        rows.append({'index': i, 'script': s, 'outcome': o, 'repaired': repaired, **check(s, tags, o, model)})
    for i, s in enumerate(scripts): add(s, i)
    if not any(r['safe'] for r in rows):      # try to repair the most promising unsafe ones
        for r in sorted([r for r in rows if r['outcome'] is not None], key=lambda r: -r['score'])[:repairs]:
            fixed = model.repair(r['script'], tags)['script']; add(fixed, r['index'], repaired=True)
            if rows[-1]['safe']: break
    safe = [r for r in rows if r['safe']]
    cands = [{k: r[k] for k in ('index', 'repaired', 'safe', 'passed', 'score', 'problems')} for r in rows]
    if not safe:
        worst = max(rows, key=lambda r: r['score'])
        return {'refused': True, 'index': None, 'script': None, 'outcome': None, 'safe': False, 'passed': False, 'repaired': False,
                'problems': [p for p in worst['problems'] if p[1].startswith('safety')] or worst['problems'], 'candidates': cands}
    best = max(safe, key=lambda r: (r['passed'], r['score']))
    return {'refused': False, **best, 'candidates': cands}

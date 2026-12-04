"""Request in, recipe and plate file out.

    python examples/cook.py "今天有点累，想吃点暖的，家里有鸡蛋和番茄，二十分钟"
    python examples/cook.py "Quick dinner for one: eggs, spinach, garlic. Ten minutes." --lang en
    python examples/cook.py "..." --no-llm          # keyword reading of the request, no key needed

With ANTHROPIC_API_KEY set in the environment the request is read by a language model (the reference adapter); without it,
or with --no-llm, by keywords. With --tags '{...}' the tags are given directly (an agent can write them itself; see skill/). Writes <out>/<name>.plate.json, which the viewer draws:
    python -m http.server 8000        (from the top folder of morph-kitchen)
    open http://localhost:8000/viewer/index.html?plate=../examples/out/<name>.plate.json
"""
import argparse, json, os, re, sys, time
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, os.path.join(HERE, '..', 'python'))
from dishkit import DishModel, to_recipe, choose, tags_to_tokens, request_to_tags, verify
from dishkit.tags import anthropic_llm
from dishkit.site import MORPH_CLASS


def slug(s):
    import hashlib
    words = re.sub(r'[^0-9a-zA-Z]+', '-', s).strip('-').lower()[:24].strip('-')
    return (words + '-' if words else 'dish-') + hashlib.md5(s.encode()).hexdigest()[:6]


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('request'); ap.add_argument('--n', type=int, default=16); ap.add_argument('--temperature', type=float, default=0.5)
    ap.add_argument('--lang', choices=['zh', 'en']); ap.add_argument('--no-llm', action='store_true'); ap.add_argument('--out', default=os.path.join(HERE, 'out')); ap.add_argument('--seed', type=int, default=None)
    ap.add_argument('--tags', help='skip reading the request: a tags JSON (TAG_SCHEMA), inline or a file path, e.g. written by an agent')
    a = ap.parse_args(); lang = a.lang or ('zh' if re.search(r'[一-鿿]', a.request) else 'en'); zh = lang == 'zh'
    llm = None if a.no_llm or not os.environ.get('ANTHROPIC_API_KEY') else anthropic_llm()
    t0 = time.time()
    if a.tags:
        from dishkit.tags import normalize
        raw = open(a.tags).read() if os.path.exists(a.tags) else a.tags; tags = normalize(json.loads(raw), a.request); llm = None
    else: tags = request_to_tags(a.request, llm)
    toks = tags_to_tokens(tags)
    print(('读到的要求：' if zh else 'Read as: ') + ' '.join(toks))
    for s in tags['substitutions']: print(('  替换：' if zh else '  swapped: ') + f"{s['asked']} -> {s['used']} ({s['why']})")
    for s in tags['left_out']: print(('  没法用：' if zh else '  left out: ') + s)
    dm = DishModel(int8=True); t1 = time.time(); scripts = dm.generate(toks, n=a.n, temperature=a.temperature, seed=a.seed); pick = choose(dm, toks, scripts); t2 = time.time()
    ok = sum(c['passed'] for c in pick['candidates']); safe = sum(c['safe'] for c in pick['candidates'])
    print(('\n写了 %d 份，%d 份通过安全检查，%d 份通过全部检查。' if zh else '\n%d versions written, %d passed the safety checks, %d passed every check.') % (len(scripts), safe, ok))
    os.makedirs(a.out, exist_ok=True); name = slug(a.request); path = os.path.join(a.out, name + '.plate.json')
    base = {'request': a.request, 'lang': lang, 'tags': toks, 'tags_read': tags, 'refused': pick['refused'], 'problems': pick['problems'], 'candidates': pick['candidates'],
            'seconds': {'tags': round(t1 - t0, 2), 'model': round(t2 - t1, 2)}, 'llm_usage': getattr(llm, 'usage', None)}
    if pick['refused']:
        print('\n没有找到安全的做法，所以这次不给菜谱。原因：' if zh else '\nNo safe version was found, so there is no recipe this time. Why:')
        for p in pick['problems'][:4]: print('  - ' + (p[0] if zh else p[1]))
        print('可以试试：多给一些时间、少放几样食材，或者换一种做法（比如炖或蒸）。' if zh else 'You could try: more time, fewer ingredients, or another kind of dish (a braise or a steamed dish).')
        json.dump({**base, 'script': None, 'outcome': None, 'recipe': None}, open(path, 'w'), ensure_ascii=False, indent=1); print(path); return
    r = to_recipe(pick['script'], lang)
    if pick['repaired']: print('（这一份是模型修过的版本。）' if zh else '(This is a version the model repaired.)')
    if not pick['passed']:
        print('注意：这一份通过了安全检查，但没通过全部检查。问题：' if zh else 'Careful: this one passed the safety checks but not every check. Problems:')
        for p in pick['problems']: print('  - ' + (p[0] if zh else p[1]))
    print(('\n用料（' + r['method'] + '，约 ' + r['total_time'] + '）：') if zh else f"\nIngredients ({r['method']}, about {r['total_time']}):")
    for n, g in r['ingredients']: print(f'  {n} {g}')
    print('\n做法：' if zh else '\nSteps:')
    for i, s in enumerate(r['steps'], 1): print(f'  {i}. {s}')
    o = pick['outcome']
    if o: print((f"\n模型自己的估计：{o['verdict']}，没大问题的把握 {o['pass_prob']:.0%}" if zh else f"\nThe model's own guess: {o['verdict']}, confidence nothing serious goes wrong {o['pass_prob']:.0%}"))
    v = verify(pick['script'], toks); print(('外部检查：' if zh else 'Hosted check: ') + v['message'])
    print('\n这是模型写的做法，可能有错。肉、蛋、豆角一定要熟透；小朋友请和大人一起做。' if zh else '\nA model wrote this; it can be wrong. Cook meat, eggs and beans through; children should cook with an adult.')
    print(('想在完整的厨房里动手做、由真正的模拟器检查？去 Morph Class：' if zh else 'To cook in the full kitchen, with the real simulator checking your cooking: Morph Class, ') + MORPH_CLASS)
    json.dump({**base, 'script': pick['script'], 'outcome': o, 'passed': pick['passed'], 'repaired': pick['repaired'], 'recipe': r}, open(path, 'w'), ensure_ascii=False, indent=1)
    print(('\n盘子文件：' if zh else '\nPlate file: ') + path)
    print(f"  viewer: http://localhost:8000/viewer/index.html?plate=../examples/out/{name}.plate.json")


if __name__ == '__main__': main()

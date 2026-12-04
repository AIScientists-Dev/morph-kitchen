<div align="center">

<img src="assets/banner.svg" alt="Morph Kitchen: a 10 MB open model that writes a step-by-step cooking script from what you have, and open 3D food pieces that change as they cook" width="860">

[![license](https://img.shields.io/badge/code_·_weights_·_skill-MIT-2f8f57?style=flat-square)](LICENSE)
&nbsp;[![assets](https://img.shields.io/badge/3D_assets-CC_BY_4.0-2f8f57?style=flat-square)](library/LICENSE)
&nbsp;![model](https://img.shields.io/badge/model-10_MB,_CPU_or_browser-2f8f57?style=flat-square)
&nbsp;![pieces](https://img.shields.io/badge/3D_food_pieces-115-1c1a15?style=flat-square)
&nbsp;![languages](https://img.shields.io/badge/recipes-中文_·_English-555?style=flat-square)
&nbsp;[![stars](https://img.shields.io/github/stars/AIScientists-Dev/morph-kitchen?style=flat-square&color=1c1a15)](https://github.com/AIScientists-Dev/morph-kitchen/stargazers)

[中文说明](README.zh-CN.md) · [Demo](examples/web/index.html) · [Food pieces gallery](library/index.html) · [Morph Class](https://morphclass.com)

</div>

**Morph Kitchen** is three things:

1. **A 10 MB open model** that writes a step-by-step cooking script from what you have at home and how much time you have. It
   runs on a laptop CPU in a fraction of a second, or in a browser tab.
2. **A skill** that lets any LLM agent drive it: turn a request into the model's tags, run it, check the result, explain the
   recipe in Chinese or English, and draw the plate.
3. **An open library of 115 low-poly 3D food pieces** with their cut variants, raw and cooked colours and cooking shape changes,
   plus a small three.js material that shows any piece going from raw to cooked to burnt.

It is made by MorphMind, the team behind [Morph Class](https://morphclass.com), to help people cook a little better and see how
cooking works.

> [!WARNING]
> **A small model wrote these recipes, and it gets things wrong.** On dishes it has not seen, about one recipe in three is
> right on the first try. The kit adds safety checks from ordinary kitchen guidance (poultry, pork, minced meat, fish, eggs and
> green beans must get enough heat for their size) and refuses to give a recipe when it cannot find a safe one. That is still not
> a food-safety guarantee. Cook meat, eggs and beans all the way through, use a thermometer if you have one, and check allergies
> yourself. Children should cook with an adult.

## See it work

A request in plain words, the recipe the model wrote, and the plate drawn from it. This is a real output, one of the ten test
requests in [`test-results/`](test-results/cli_10_requests.txt); two of those ten were refused as unsafe.

<img src="assets/see-it-work-zh.png" alt="排骨和玉米，炖个汤，四个人: the recipe and the plate" width="860">

Four food pieces, each at five points between raw and burnt, set by five numbers (doneness, browning, char, sauce, gloss):

<img src="assets/raw-to-burnt.png" alt="tomato, scrambled egg, broccoli and pork belly, each from raw to burnt" width="640">

## Why we built this

We make interactive cooking lessons, and behind them is a cooking simulator that checks every move a student makes. We wanted
to know how far a very small model could get on its own: no simulator, no server, just the model on a laptop or in a browser.
So we trained one from scratch on cooking scripts and taught it three things: write a recipe, repair a spoiled one, and guess
how a dish will turn out.

It works some of the time and fails in ways that teach something, so we are sharing it. People who want to cook with it can.
People who study small structured models, or build food scenes in 3D, get the model, the checks and the pieces. The simulator
stays closed; it is what the [Morph Class](https://morphclass.com) kitchen uses.

## How good it is

"Good" means the dish cooks without a real fault, uses the main ingredients it was given and nothing else, fits the time, and
uses the method asked for. We measured on 25 dishes the model never saw, 16 versions each, three runs, and judged every result
with our internal simulator (not in this repo):

| how a recipe is chosen | dishes that end up good | unsafe or undercooked recipes handed out |
|---|---|---|
| one version, no checks | about 31% | not checked |
| earlier version of this kit (no safety rules, earlier model) | about 45% | 9 of 75 |
| **this kit as shipped (safety rules on)** | **about 29%** | **0 of 58** (17 of 75 dishes refused) |
| our simulator choosing from the same 16 versions | about 84% | it is the judge |

The safety rules trade good dishes for safety: the kit now says "no safe version found" for about one dish in four rather than
hand out a risky one. When it does give a recipe, the simulator judged it good about 38% of the time. With 25 dishes, a
difference of a few points is noise. Dishes close to the training recipes come out much better.

## Install

```bash
git clone https://github.com/AIScientists-Dev/morph-kitchen
cd morph-kitchen
pip install numpy onnxruntime
```

## Use

```bash
python examples/cook.py "有五花肉，想吃红烧的，时间不赶"
python examples/cook.py "Quick dinner for one: eggs, spinach, garlic. Ten minutes." --no-llm
python -m http.server 8000             # then open http://localhost:8000/examples/web/index.html
```

With `ANTHROPIC_API_KEY` set, the request is read by the reference language-model adapter, which copes better with free wording
and unknown ingredients (about US$0.006 a request in our tests). Without a key it is read by keywords. An agent can pass the
tags itself with `--tags '{...}'`; see [`skill/SKILL.md`](skill/SKILL.md).

## The 3D food pieces

<img src="assets/library-pieces.png" alt="sixteen of the 115 food pieces" width="860">

115 pieces in [`library/`](library/), each a small `.glb` with its cut variants (464 in all) and named morph targets (`cook`,
`slump`, `shrink`, `wilt`, `limp`, `curl`, `dry`, `sheet`, `clump`), an uncooked and a cooked colour image, and a preview.
[`library/catalog.json`](library/catalog.json) lists every piece with its Chinese and English name, category, cuts, size in mm,
triangle count, layers and morphs. [`library/state-material.js`](library/state-material.js) is a short three.js material that
blends raw to cooked and adds browning, char, sauce and gloss from five numbers. Serve the folder and open
[`library/index.html`](library/index.html) to turn any piece on a turntable, move the sliders, and download it as `.glb`.

Licence: [`library/LICENSE`](library/LICENSE). When you use the pieces, please credit "Morph Kitchen by MorphMind" with a link to
https://morphclass.com.

## Kitchen disasters

Real versions the model wrote before any checking, drawn by the kit, with our simulator's verdict:

<img src="assets/kitchen-disasters.png" alt="four failed plates: burnt tomato and egg, pink pork ribs in soup, scorched beef and broccoli, tough braised pork" width="860">

For the first three, the model's own outcome guess named the same fault. The kit's safety checks would not have served the
second one.

## Make it yours

- **Another language model:** `request_to_tags(request, llm)` takes any function `llm(system, user, schema) -> dict`.
- **Stricter or looser rules:** the safety rules are a few lines in [`python/dishkit/safety.py`](python/dishkit/safety.py),
  mirrored in [`js/dishkit.js`](js/dishkit.js).
- **Your own plates:** [`viewer/plate.js`](viewer/plate.js) lays pieces out by plain rules; change the dishes, the layout or the
  piece set.
- **The pieces alone:** use `library/` in any three.js, Blender or game project.

## How it works

The model is a decoder-only transformer (10.2M parameters, 8 layers, width 320, a vocabulary of 428 tokens) trained from scratch
on cooking scripts written as tokens: pans, heat, stirring, adding, pouring, waiting, cuts and amounts. A grammar makes every
script it writes readable as steps. One network does three jobs, chosen by the first token: write a script for a set of tags,
repair a spoiled script, and guess the outcome. The kit writes 16 versions, sets aside any that break a safety rule or skip a
main ingredient, asks the model to repair the unsafe ones, and picks the version the model is most confident about. Details in
[`MODEL_CARD.md`](MODEL_CARD.md) and [`model/TOKENS.md`](model/TOKENS.md).

## What is and is not here

Here: the model (ONNX, 32-bit and 8-bit), Python and browser code, the safety checks, the request adapter, the skill, the plate
viewer, the browser demo, the 115 food pieces with their gallery, and our test outputs. Not here: the cooking simulator and judge
that labelled the training data and produced the numbers above, the data generator, and the tools that made the pieces. The
function `verify(script, tags)` is an empty hook for a hosted checker; it answers "not configured".

## Play the full kitchen

To cook step by step in a full kitchen, with the real simulator checking every move, visit
**[Morph Class](https://morphclass.com)**.

If this helped you cook or build something, a star helps other people find it.

## Acknowledgments and licences

- Training recipes come from **[HowToCook](https://github.com/Anduin2017/HowToCook)** (The Unlicense). An earlier model also
  used a few Wikibooks Cookbook recipes (CC BY-SA); the shipped model was retrained without them.
- The browser parts use [three.js](https://threejs.org) and [ONNX Runtime Web](https://onnxruntime.ai), both MIT.
- Code, skill and model weights: MIT ([`LICENSE`](LICENSE)). Food pieces: [`library/LICENSE`](library/LICENSE).

Morph Kitchen is made by MorphMind · [morphclass.com](https://morphclass.com)

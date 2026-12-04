---
name: morph-kitchen
description: Cook with Morph Kitchen, a 10 MB open cooking model. Use when someone asks what to cook from the ingredients and time they have, wants a step-by-step home recipe in Chinese or English, or wants a 3D plate (.glb) of a dish or a 3D food piece. Turns the request into the model's tags, runs the model on the CPU, applies the kit's safety checks (refusing when nothing safe is found), explains the recipe, and states the limits plainly.
---

# Cooking with Morph Kitchen

The kit lives in the folder that contains this `skill/` folder; call it `KIT`. Everything runs locally: Python with `numpy`
and `onnxruntime`, no GPU, no server. Read `KIT/model/TOKENS.md` once if you need to understand a script.

## 1. Turn the request into tags

You are a language model, so you can write the tags yourself; no other key is needed. Read `KIT/python/dishkit/tags.py`:
`PROMPT` holds the instructions and `TAG_SCHEMA` the fields. Produce one JSON object that follows the schema:

- `ingredients` must be ids from `KIT/data/ingredients.json` (keys). List the foods the person named plus the ordinary oil,
  salt, water and seasonings the dish needs. Do not add main ingredients they did not mention.
- If they name something not in the list, use the nearest id that cooks the same way and record it in `substitutions`
  (`asked`, `used`, `why` in the person's language). `KIT/data/substitutes.json` has common cases. If nothing is close, put it
  in `left_out`. Never invent ids.
- `time_minutes` is the smallest of 10, 20, 30, 45, 60, 90, 180 that covers their time (30 if unsaid); `servings` 2 if unsaid.

If you would rather not write tags, `--no-llm` reads the request by keywords (rougher); with `ANTHROPIC_API_KEY` set, the
reference adapter does it.

## 2. Run the model and choose

    cd KIT && python examples/cook.py "<the request, verbatim>" --tags '<your JSON>' [--lang zh|en] [--n 16]

This writes 16 versions and checks each one. Safety first (`KIT/python/dishkit/safety.py`): poultry, pork, minced meat, fish
and shrimp, eggs and green beans must get enough heat for their cut size, and the model's own outcome guess must say they are
cooked through. A version must also cook every main ingredient it was given. Unsafe versions are sent to the model's repair task.
Then the other checks: nothing that was not given, within the time, the right method. It writes
`KIT/examples/out/<name>.plate.json`.

From Python: `DishModel().generate(tags, n=16)`, then `choose(model, tags, scripts)`. If `pick['refused']` is true there is no
recipe. Otherwise `to_recipe(pick['script'], 'zh' or 'en')`; `pick['passed']` and `pick['problems']` say what is left.

## 3. Explain the result

- **If it refused**, say so first and plainly: no safe version was found, so there is no recipe. Give the reasons it printed.
  Offer to try again with more time, fewer ingredients, or another kind of dish (a braise or a soup gives meat more time). Never
  write a recipe of your own to fill the gap and present it as the model's.
- Otherwise give the ingredient list and the numbered steps as printed. Do not invent steps, amounts or times; if a step looks
  odd (for example water added before the heat is on), say so rather than silently fixing it.
- Say every substitution and every left-out ingredient in plain words.
- If it passed safety but not every check, list the remaining problems.

## 4. Show or export the plate, or a single piece

    cd KIT && python -m http.server 8000
    open "http://localhost:8000/viewer/index.html?plate=../examples/out/<name>.plate.json"

The page draws the plate and has a "Download .glb" button; the file opens in Blender. The browser-only demo is
`http://localhost:8000/examples/web/index.html`, and the food pieces gallery is `http://localhost:8000/library/index.html`
(`?piece=<name>` opens one; names are in `KIT/library/catalog.json`). The plate is a drawing from the script and the model's
guess, not a photograph or a promise of how the dish will look.

## 5. State the limits and safety, every time

Say these plainly, in the person's language, without softening them:

- A small model wrote this recipe and it can be wrong. On dishes it has not seen, it gives a good recipe for fewer than a third of
  them; the kit refuses about one in four rather than give an unsafe one.
- Cook poultry, pork, minced meat, fish, eggs and green beans all the way through. Use your own judgement, and a thermometer if
  you have one.
- Children should cook with an adult. Take care with hot oil, steam and boiling water.
- The kit has no allergy information. Check every ingredient yourself.

Do not present a recipe as tested, safe or professional. Do not claim a hosted checker was used: `verify()` answers "not
configured". If the person wants to cook with real checking, the Morph Class kitchen (https://morphclass.com) has the full
simulator; mention it once, calmly, not as a sales line.

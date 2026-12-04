# Model card: Morph Kitchen dish model, small

Made by MorphMind · [Morph Class](https://morphclass.com) · licence MIT

## What it is

A decoder-only transformer trained from scratch to write home-cooking scripts in a small token language
(`model/TOKENS.md`). 10,231,680 parameters: 8 layers, 8 heads, width 320, context 720 tokens, vocabulary 428 tokens. Shipped as
ONNX, 32-bit (41.5 MB) and 8-bit (10.6 MB, weights quantised after training).

One network does three jobs, chosen by the first token: write a script for a set of condition tags; name the most likely fault in
a script and write a repaired one; and guess how a script will turn out (fault, severity, liquid, sauce thickness, saltiness, and
how cooked and how brown each main ingredient gets).

## Purpose

To help people cook a little better and see how cooking works: what heat, time, cut size and order do to a dish. It is a
starting point for a cook to read and judge, a toy for learning, and a small model anyone can inspect for research on structured
generation.

Not for: food-safety decisions, dietary or medical advice, allergen handling, professional kitchens, or any use where nobody reads
the recipe before cooking.

## Training data

Synthetic variations of openly licensed recipes, filtered by a private cooking simulator: more than a million sequences across
the three jobs. No personal data. The recipes come from HowToCook (The Unlicense). The shipped weights were retrained without the
seven Wikibooks-derived (CC BY-SA) recipes an earlier model had used, so that the weights can be MIT.

## Evaluation

The headline measure is strict: the script cooks without a real fault, uses every main ingredient given and nothing else, fits
the time tag, and uses the tagged method. Judged by MorphMind's internal simulator on a held-out set of 25 unseen dishes, 16
samples each:

| | earlier model | shipped model (retrained) |
|---|---|---|
| one sample is good | 33% | 31% |
| repair task: spoiled scripts that come out repaired | 31% | 40% |
| outcome guess agrees with the simulator on pass or fail | 65% | 66% |

The kit as shipped (shipped model, safety rules on, three runs of the same 25 dishes): 29% of dishes end with a good recipe, 17
of 75 are refused because no safe version was found, and 0 of the 58 recipes handed out were judged unsafe or undercooked. When
it gives a recipe, it was judged good 38% of the time. Before the safety rules, the earlier kit gave a good recipe for 45% of
dishes but handed out 9 unsafe or undercooked recipes out of 75. With the simulator choosing from the same 16 samples, about 84%
of dishes get a good recipe. The differences between the two models are within the noise of a 25-dish set. On dishes seen in
training, nearly every sample is good.

## Limits

- It mostly knows the dishes it was trained on. On unfamiliar combinations it often writes scripts that would burn, stay raw,
  come out too salty or too watery.
- 173 ingredients only. Anything else must be swapped for a known ingredient or left out; the kit says when it does this.
- Amounts and times are rounded to fixed steps. Scripts can contain odd orders (adding water before the heat is on) that a cook
  would not write.
- The outcome guess is overconfident: it rates most scripts as fine. On its own it is a weak filter.
- The readable recipe is a mechanical translation of the tokens. It adds nothing the script does not contain.

## Safety

This model can produce undercooked or otherwise unsafe instructions and must not be relied on for food safety. The kit's rules
(`python/dishkit/safety.py`) come from general kitchen guidance, not from tuning on a test set: poultry, pork, minced meat, fish
and shrimp, eggs and green beans must spend enough time on the heat for their cut size, cold liquid must come up to heat first,
and the model's own outcome guess must say each of them is cooked through. When no version passes, the kit refuses rather than
returning a dish. In our measurement no unsafe recipe got through, but 58 served recipes is a small sample. Always cook those
foods all the way through, by your own judgement and with a thermometer where you have one. Watch hot oil, steam and boiling
water. Children should cook with an adult.

## Compute

Trained on one rented GPU in about nine minutes (6,000 steps, about 0.58 billion training tokens). Inference needs no GPU.

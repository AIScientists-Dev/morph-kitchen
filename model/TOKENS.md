# The dish token language

Everything the model reads and writes is a sequence of tokens from `vocab.json` (428 tokens). This page says what they mean.

## A whole sequence

    <gen> TAGS <script> STEPS <end>                                   write a cooking script for the tags
    <fix> TAGS <bad> STEPS <fault> V_x <good> STEPS <end>              say what is wrong with a script and write a repaired one
    <out> TAGS <script> STEPS <outcome> V_x SEV_n LIQ_b THK_b SALT_b (ITEM I_x DONE_b BRN_b)* <end>
                                                                      guess how a script turns out

## Tags (the request)

In this order: `SERV_n` (1-8 people), `TIME_m` (10, 20, 30, 45, 60, 90, 180 minutes or `max`), `KIND_` (stir, braise, soup,
steam, other), `METH_` (dry, wet, steam, deep), `CUI_` (chinese, italian, french, other_western, japanese_korean,
southeast_asian, other), `SKILL_` (easy, mid, hard), `TASTE_` (how salty: none, light, normal, strong), one `VES_` per pan
that may be used, then `HAVE` and the ingredients on hand as `I_` tokens, in vocabulary order.

## Steps (the script)

A script starts with a pan and is a list of steps. Amounts are rounded to fixed steps: grams `G_`, seconds `S_`, millimetres
`D_`.

| step | meaning |
|---|---|
| `PAN_x` | from now on, work in this pan (wok, nonstick, saucepan, stockpot, claypot, steamer) |
| `FLAME_x` | set the heat: off, low, medium-low, medium, medium-high, high |
| `LID_on`, `LID_off` | put the lid on or take it off |
| `STIR_n` | stir every n seconds from now on (3 = constantly, 0 = stop stirring) |
| `WAIT S_s` | let it cook for s seconds |
| `ADD I_x G_g D_d DIM_k` | add g grams of x, cut to d mm: `DIM_1` slices d mm thick, `DIM_2` strips d mm wide, `DIM_3` pieces d mm across |
| … then `RACK` | it sits on a plate on the steaming rack |
| … then `FRIED` | an egg cracked in whole |
| … then `OMELETTE` | beaten egg spread into a thin sheet |
| … then `MASHIN` | crushed as it goes in |
| … then `WITH I_y G_g` | mixed first with g grams of y (a marinade or coating); may repeat |
| `POUR I_y G_g` | pour in a liquid, fat or seasoning; `HOT` after it: already hot; `FRYING` after it: oil for deep-frying |
| `DRESS I_y G_g` | pour it over the plate at the end |
| `TAKE I_x…` / `TAKED I_x…` | lift these out (and drain them); with no ingredient named, everything |
| `BACK I_x…` | put what was taken out back in |
| `DRAIN` / `DRAINALL` | pour off the liquid / tip everything into a colander |
| `GARNISH I_x G_g D_d DIM_k` | scatter on the plate at the end |
| `MASH [I_x]` | mash (that ingredient, or everything) |
| `CUT I_x D_d DIM_k` | cut what is already cooked |
| `SERVE` | put it on the plate |

The grammar in `vocab.json` (`grammar`, `classes`) is a small state machine: in each state, a token of a given class leads to
the next state. Sampling only ever picks tokens it allows, so every script the model writes can be read back as steps.
`classes.IMAIN` lists the ingredients that count as main ingredients (the ones a dish must use when it is given them).

## Outcome tokens (the model's own guess)

| token | meaning |
|---|---|
| `V_x` | the most important thing about the result, e.g. `V_good`, `V_raw`, `V_burnt` (plain words in `data/outcome_bins.json`) |
| `SEV_n` | 0 fine, 1 small flaw, 2 a real fault, 3 serious (for example unsafe) |
| `LIQ_b` | how much liquid is on the plate, 0 (dry) to 7 (a soup) |
| `THK_b` | how thick the sauce is, 0 to 4 |
| `SALT_b` | how salty, 0 to 5 (2-3 is ordinary) |
| `ITEM I_x DONE_b BRN_b` | for up to six main ingredients: how cooked (0 raw to 7 far past done) and how brown (0 to 6 burnt) |

These are ordered scales, not measurements. The exact cut points are not published.

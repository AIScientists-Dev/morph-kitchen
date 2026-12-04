// dishkit.js — Morph Kitchen's cooking model in a browser (by MorphMind, https://morphclass.com) (onnxruntime-web), with the same functions as the Python package:
//   const kit = await DishKit.load({ base: '../', int8: true });
//   kit.generate(tags, { n, temperature, constraints })  kit.repair(script, tags)  kit.predictOutcome(script, tags)
//   kit.encode(tokens) / kit.decode(ids)   kit.toRecipe(script, 'zh' | 'en')   kit.choose(tags, scripts)
//   kit.keywordTags(request)   kit.requestToTags(request, llm)   anthropicLLM(apiKey)   verify(script, tags)
// Everything runs on the person's own device. The only network call the kit can make is the optional one to a language
// model provider, with a key the person types in; the key is held in memory for that call and never stored.
const ORT_VERSION = '1.30.0';
let ortMod = null;
async function ort() {
  if (!ortMod) { ortMod = await import(`https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/ort.wasm.min.mjs`); ortMod.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`; ortMod.env.wasm.numThreads = 1; }
  return ortMod;
}
const FORMS = { egg: ['egg_custard', 'whole_egg'], noodles: ['fresh_noodles'] }, FORM_BASE = { egg_custard: 'egg', whole_egg: 'egg', fresh_noodles: 'noodles' };
const baseForm = (k) => FORM_BASE[k] || k;
const DRY_SEASONING = new Set(['salt', 'sugar', 'rock_sugar', 'brown_sugar', 'msg', 'chicken_bouillon', 'black_pepper', 'white_pepper', 'pepper', 'starch', 'sweet_potato_starch', 'flour']);
const NO_CUT = new Set(['quail_egg', 'noodles', 'fresh_noodles', 'pasta', 'spaghetti', 'penne', 'macaroni', 'rice_noodles', 'glass_noodles', 'cooked_rice', 'peanut', 'cashew', 'sesame', 'sesame_seed', 'black_sesame', 'corn', 'bean_sprout', 'enoki', 'sichuan_pepper', 'star_anise', 'bay_leaf', 'clove', 'red_date', 'dried_shrimp']);
const rngOf = (seed) => { let x = ((seed ?? Math.floor(Math.random() * 2 ** 31)) >>> 0) || 0x9e3779b9; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; }; };      // xorshift32

// ---- the grammar ----------------------------------------------------------------------------------------------------------------
class Grammar {
  constructor(g) {
    this.vocab = g.vocab; this.id = Object.fromEntries(g.vocab.map((t, i) => [t, i])); const V = g.vocab.length, rules = g.grammar, states = [...Object.keys(rules), 'END'];
    this.st = Object.fromEntries(states.map((s, i) => [s, i])); this.ok = states.map(() => new Uint8Array(V)); this.nxt = states.map(() => new Int32Array(V)); const cls = g.classes;
    // a transition: in state `from`, any token of class `cls` is allowed and leads to state `to`
    const link = (from, cls2, to) => (cls[cls2] || []).forEach((tok) => { this.ok[this.st[from]][tok] = 1; this.nxt[this.st[from]][tok] = this.st[to]; });
    const endTok = this.id['<end>'];
    Object.keys(rules).forEach((from) => {
      const edges = rules[from], opensStep = from === 'S0' || !!edges.free;      // a state that can also begin the next step (or end the script)
      if (opensStep) { Object.keys(rules.S0).forEach((k) => link(from, k, rules.S0[k])); this.ok[this.st[from]][endTok] = 1; this.nxt[this.st[from]][endTok] = this.st.END; }
      Object.keys(edges).filter((k) => k !== 'free').forEach((k) => link(from, k, edges[k]));
    });
    this.main = new Set(cls.IMAIN || []); this.food = cls.IF || []; this.liquid = cls.IA || [];
    this.secs = g.vocab.map((t) => (t.startsWith('S_') ? +t.slice(2) : 0)); this.limited = g.vocab.map((t) => t.startsWith('I_') || t.startsWith('PAN_'));
    this.naming = new Set(['A1', 'G1', 'P1', 'Q1', 'W1'].map((s) => this.st[s])); this.base = {};
    for (const [b, vs] of Object.entries(FORMS)) for (const v of vs) this.base[this.id['I_' + v]] = this.id['I_' + b];
  }
  valid(ids) { let s = this.st.START; for (const t of ids) { if (!this.ok[s][t]) return false; s = this.nxt[s][t]; } return !!this.ok[s][this.id['<end>']]; }
  promptMask(tagIds) {
    const m = this.limited.map((x) => !x);
    for (const t of tagIds) { const n = this.vocab[t]; if (n.startsWith('I_')) { m[t] = true; for (const v of FORMS[n.slice(2)] || []) m[this.id['I_' + v]] = true; } if (n.startsWith('VES_')) m[this.id['PAN_' + n.slice(4)]] = true; }
    if (!this.food.some((t) => m[t])) for (const x of ['ADD', 'GARNISH', 'CUT']) m[this.id[x]] = false;
    if (!this.liquid.some((t) => m[t])) for (const x of ['POUR', 'DRESS', 'WITH']) m[this.id[x]] = false;
    return m;
  }
}

// ---- script: parse, uses, heat exposure (same rules as python/dishkit/script.py) --------------------------------------------------
// Table-driven: each step token says which argument tokens follow it, which flag tokens may trail it, and what step it makes.
const WATER_LIKE = new Set(['water', 'stock', 'garlic_water', 'scallion_ginger_water', 'beer', 'cola', 'milk', 'coconut_milk', 'cream', 'white_wine', 'cooking_wine', 'canned_tomato', 'tomato_sauce']);
const valOf = (t) => +t.slice(t.indexOf('_') + 1), idOf = (t) => t.slice(2);
const STEP = {
  ADD: { args: ['I', 'G', 'D', 'DIM'], make: ([i, g, d, f]) => ({ do: 'add', id: idOf(i), g: valOf(g), mm: valOf(d), shape: valOf(f), with: {} }) },
  GARNISH: { args: ['I', 'G', 'D', 'DIM'], make: ([i, g, d, f]) => ({ do: 'garnish', id: idOf(i), g: valOf(g), mm: valOf(d), shape: valOf(f) }) },
  POUR: { args: ['I', 'G'], make: ([i, g]) => ({ do: 'pour', id: idOf(i), g: valOf(g) }) },
  DRESS: { args: ['I', 'G'], make: ([i, g]) => ({ do: 'dress', id: idOf(i), g: valOf(g) }) },
  WAIT: { args: ['S'], make: ([s]) => ({ do: 'wait', s: valOf(s) }) },
  CUT: { args: ['I', 'D', 'DIM'], make: ([i, d, f]) => ({ do: 'cut', id: idOf(i), mm: valOf(d), shape: valOf(f) }) },
  TAKE: { list: true, make: (ids) => ({ do: 'take', ids: ids.map(idOf), drain: false }) },
  TAKED: { list: true, make: (ids) => ({ do: 'take', ids: ids.map(idOf), drain: true }) },
  BACK: { list: true, make: (ids) => ({ do: 'back', ids: ids.map(idOf) }) },
  MASH: { list: true, make: (ids) => ({ do: 'mash', id: ids.length ? idOf(ids[0]) : null }) },
  DRAIN: { make: () => ({ do: 'drain', all: false }) }, DRAINALL: { make: () => ({ do: 'drain', all: true }) }, SERVE: { make: () => ({ do: 'serve' }) },
};
const PREFIXED = { PAN_: (v) => ({ do: 'pan', pan: v }), FLAME_: (v) => ({ do: 'heat', level: v }), LID_: (v) => ({ do: 'lid', on: v === 'on' }), STIR_: (v) => ({ do: 'stir', every: +v }) };
const FLAG = { RACK: 'rack', FRIED: 'fried', OMELETTE: 'omelette', MASHIN: 'mash_in', HOT: 'hot', FRYING: 'frying' };
export function parse(tokens) {
  const T = tokens.filter((t) => t !== '<end>' && t !== '<cut>'), steps = [];
  for (let k = 0; k < T.length;) {
    const tok = T[k++], pre = Object.keys(PREFIXED).find((p) => tok.startsWith(p));
    if (pre) { steps.push(PREFIXED[pre](tok.slice(pre.length))); continue; }
    const rule = STEP[tok]; if (!rule) throw new Error('unexpected token ' + tok);
    let args = [];
    if (rule.args) { args = T.slice(k, k + rule.args.length); k += rule.args.length; }
    else if (rule.list) while (k < T.length && T[k].startsWith('I_') && (tok !== 'MASH' || args.length < 1)) args.push(T[k++]);
    const step = rule.make(args);
    while (FLAG[T[k]]) step[FLAG[T[k++]]] = true;
    while (T[k] === 'WITH' && step.with) { const id = idOf(T[k + 1]); step.with[id] = (step.with[id] || 0) + valOf(T[k + 2]); k += 3; }
    steps.push(step);
  }
  return steps;
}
export function uses(steps) {
  const grams = {}, pans = []; let seconds = 0, watery = 0, deep = false, rack = false; const add = (id, g) => { grams[id] = (grams[id] || 0) + g; };
  for (const s of steps) {
    if (s.do === 'pan') { if (!pans.includes(s.pan)) pans.push(s.pan); }
    else if (s.do === 'wait') seconds += s.s;
    else if (s.do === 'add' || s.do === 'garnish') { add(s.id, s.g); if (s.rack) rack = true; Object.entries(s.with || {}).forEach(([id, g]) => add(id, g)); }
    else if (s.do === 'pour') { add(s.id, s.frying ? 0 : s.g); if (s.frying) deep = true; if (WATER_LIKE.has(s.id)) watery += s.g; }
    else if (s.do === 'dress') add(s.id, s.g);
  }
  return { grams, seconds, method: deep ? 'deep' : rack ? 'steam' : watery >= 150 ? 'wet' : 'dry', pans };
}
const HEAT_WEIGHT = { off: 0, low: 0.5, 'medium-low': 0.75, medium: 1, 'medium-high': 1, high: 1 };
export function heatExposure(steps) {
  const level = {}, contents = {}, out = {}, aside = new Set(); let pan = null;
  const box = (p) => (contents[p] ||= new Set());
  for (const s of steps) {
    switch (s.do) {
      case 'pan': pan = s.pan; box(pan); break;
      case 'heat': level[pan] = s.level; break;
      case 'add': { const id = baseForm(s.id); box(pan).add(id); out[id] ||= { seconds: 0, mm: 0 }; out[id].mm = Math.max(out[id].mm, s.mm); break; }
      case 'wait': for (const p in contents) { const w = (HEAT_WEIGHT[level[p] || 'off'] ?? 1) * s.s; contents[p].forEach((id) => { out[id].seconds += w; }); } break;
      case 'take': (s.ids.length ? s.ids.map(baseForm) : [...box(pan)]).forEach((id) => { box(pan).delete(id); aside.add(id); }); break;
      case 'back': (s.ids.length ? s.ids.map(baseForm) : [...aside]).forEach((id) => { if (out[id]) { box(pan).add(id); aside.delete(id); } }); break;
      case 'drain': if (s.all) { box(pan).forEach((id) => aside.add(id)); contents[pan] = new Set(); } break;
    }
  }
  return out;
}

// ---- safety (same rules as python/dishkit/safety.py: general kitchen guidance, not tuned on any test set) -------------------------
const MIN_DONE_BIN = { poultry: 5, pork: 5, mince: 5, seafood: 4, egg: 4, bean: 4 };
const SAFETY_WORDS = { poultry: ['鸡鸭肉要完全熟透', 'poultry must be cooked all the way through'], pork: ['猪肉要完全熟透', 'pork must be cooked all the way through'],
  mince: ['肉末要炒到完全不见粉色', 'minced meat must be cooked until no pink is left'], seafood: ['鱼虾要熟透', 'fish and shrimp must be cooked through'],
  egg: ['鸡蛋要完全凝固', 'eggs must be fully set'], bean: ['四季豆、豆角必须烧熟，夹生的会让人中毒', 'green beans must be cooked through; half-cooked ones can make people ill'] };
export function requiredSeconds(group, mm, form) {
  return { poultry: Math.max(300, 120 + 1.2 * mm * mm), pork: Math.max(180, 90 + mm * mm), mince: Math.max(360, 90 + mm * mm), seafood: Math.max(90, 24 * mm),
    egg: ['egg_custard', 'whole_egg', 'quail_egg'].includes(form) ? 480 : 90, bean: 600 }[group] || 0;
}
const SAFE_HEAT = { off: 0, low: 0.5, 'medium-low': 0.75 };
// every portion put in a pan or on the plate, with its seconds over real heat (cold liquid must heat up first; a later cut sets the size)
export function portions(tokens) {
  let pan = null; const flame = {}, warm = {}, out = [], same = (p, ids) => !ids.length || ids.map(baseForm).includes(p.base);
  for (const s of parse(tokens)) {
    if (s.do === 'pan') pan = s.pan;
    else if (s.do === 'heat') flame[pan] = s.level;
    else if (s.do === 'pour' && WATER_LIKE.has(s.id) && !s.hot && !s.frying) warm[pan] = (warm[pan] || 0) + 60 + 0.25 * s.g;
    else if (s.do === 'add' || s.do === 'garnish') out.push({ id: s.id, base: baseForm(s.id), mm: s.mm, seconds: 0, where: s.do === 'add' ? pan : 'plate' });
    else if (s.do === 'cut') out.forEach((p) => { if (same(p, [s.id])) p.mm = Math.max(p.mm, s.mm); });
    else if (s.do === 'wait') {
      const heat = s.s * (SAFE_HEAT[flame[pan] || 'off'] ?? 1), used = Math.min(heat, warm[pan] || 0); warm[pan] = (warm[pan] || 0) - used;
      for (const p of out) { if (p.where === 'plate' || p.where === 'aside') continue; let h = s.s * (SAFE_HEAT[flame[p.where] || 'off'] ?? 1); if (p.where === pan) h -= used; p.seconds += Math.max(0, h); }
    }
    else if (s.do === 'take') out.forEach((p) => { if (p.where === pan && same(p, s.ids)) p.where = 'aside'; });
    else if (s.do === 'back') out.forEach((p) => { if (p.where === 'aside' && same(p, s.ids)) p.where = pan; });
    else if (s.do === 'drain') { warm[pan] = 0; if (s.all) out.forEach((p) => { if (p.where === pan) p.where = 'aside'; }); }
  }
  return out;
}
let GROUPS = {};
export function shortOfHeat(tokens) {
  const bad = {};
  for (const p of portions(tokens)) { const g = GROUPS[p.base]; if (!g) continue; const need = requiredSeconds(g, p.mm, p.id); if (p.seconds < need && (!bad[p.base] || p.seconds < bad[p.base][2])) bad[p.base] = [p.base, g, p.seconds, need]; }
  return Object.values(bad);
}
function safetyProblems(script, outcome, ing) {
  const probs = shortOfHeat(script).map(([k, g, had, need]) => [`安全：${SAFETY_WORDS[g][0]}（${ing[k].zh}加热约 ${(had / 60).toFixed(1)} 分钟，至少要 ${(need / 60).toFixed(1)} 分钟）`, `safety: ${SAFETY_WORDS[g][1]} (${ing[k].en} had about ${(had / 60).toFixed(1)} min on the heat, needs at least ${(need / 60).toFixed(1)})`]);
  if (!outcome) return [...probs, ['安全：没有结果预测', 'safety: no outcome guess']];
  if (['raw', 'unsafe'].includes(outcome.verdict) || outcome.severity >= 3) probs.push(['安全：模型预计没熟或不安全', 'safety: the model expects it raw or unsafe']);
  const done = {}; for (const it of outcome.items) { const b = baseForm(it.ingredient); done[b] = Math.max(done[b] ?? -1, it.done); }
  for (const s of parse(script)) { if (s.do !== 'add') continue; const k = baseForm(s.id), g = GROUPS[k]; if (g && (done[k] ?? -1) < MIN_DONE_BIN[g]) { const msg = [`安全：模型没有确认${ing[k].zh}已熟透`, `safety: the model does not confirm the ${ing[k].en} is cooked through`]; if (!probs.some((p) => p[1] === msg[1])) probs.push(msg); } }
  return probs;
}

// ---- recipe (same wording as python/dishkit/recipe.py) -----------------------------------------------------------------------
const PAN_KINDS = ['wok', 'nonstick', 'saucepan', 'stockpot', 'claypot', 'steamer'], FLAME_LEVELS = ['off', 'low', 'medium-low', 'medium', 'medium-high', 'high'];
const zip = (a, b) => Object.fromEntries(a.map((k, i) => [k, b[i]]));
const PAN = { zh: zip(PAN_KINDS, ['铁锅', '不粘锅', '奶锅', '汤锅', '砂锅', '蒸笼']), en: zip(PAN_KINDS, ['wok', 'frying pan', 'saucepan', 'stockpot', 'clay pot', 'steamer']) };
const HEATZ = zip(FLAME_LEVELS, ['关火', '小火', '中小火', '中火', '中大火', '大火']);
const fmt = (x) => (x >= 10 ? Math.round(x) : +x);
const grams = (x, zh) => (zh ? `${fmt(x)} 克` : `${fmt(x)} g`);
const dur = (s, zh) => (s >= 3600 ? `${+(s / 3600).toFixed(1)} ${zh ? '小时' : 'h'}` : s >= 120 ? `${Math.round(s / 60)} ${zh ? '分钟' : 'min'}` : `${Math.round(s)} ${zh ? '秒' : 's'}`);
function cutWords(k, mm, shape, zh) {
  if (baseForm(k) === 'egg' || NO_CUT.has(k)) return '';
  if (zh) return shape === 1 ? `切成 ${mm} 毫米厚片` : shape === 2 ? (mm <= 4 ? `切成 ${mm} 毫米细丝` : `切成 ${mm} 毫米宽条`) : mm <= 2 ? '剁碎' : mm <= 12 ? `切成 ${mm} 毫米小丁` : mm >= 50 ? '整个或切大块' : `切成 ${mm} 毫米大块`;
  return shape === 1 ? `sliced ${mm} mm thick` : shape === 2 ? (mm <= 4 ? `shredded (${mm} mm)` : `cut in ${mm} mm strips`) : mm <= 2 ? 'minced' : mm <= 12 ? `diced (${mm} mm)` : mm >= 50 ? 'whole or in large pieces' : `cut in ${mm} mm chunks`;
}

// ---- the kit ----------------------------------------------------------------------------------------------------------------------
export class DishKit {
  static async load({ base = './', int8 = true } = {}) {
    const j = (p) => fetch(base + p).then((r) => { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); });
    const [cfg, vocab, ing, subs, bins] = await Promise.all([j('model/config.json'), j('model/vocab.json'), j('data/ingredients.json'), j('data/substitutes.json'), j('data/outcome_bins.json')]);
    const o = await ort(), sess = await o.InferenceSession.create(base + 'model/' + cfg.files[int8 ? 'int8' : 'fp32'], { executionProviders: ['wasm'] });
    return new DishKit(o, sess, cfg, vocab, ing, subs, bins);
  }
  constructor(o, sess, cfg, vocab, ing, subs, bins) { Object.assign(this, { o, sess, cfg, ing, subs, bins }); GROUPS = Object.fromEntries(Object.entries(ing).map(([k, v]) => [k, v.safety_group])); this.gr = new Grammar(vocab); this.vocab = vocab.vocab; this.id = this.gr.id; this.L = cfg.layers; this.H = cfg.heads; this.dh = cfg.width / cfg.heads; }
  encode(tokens) { return tokens.map((t) => { if (!(t in this.id)) throw new Error('unknown token ' + t); return this.id[t]; }); }
  decode(ids) { return ids.map((i) => this.vocab[i]); }
  name(k, lang = 'zh') { const n = this.ing[k]; return n ? (lang === 'zh' ? n.zh : n.en) : k.replace(/_/g, ' '); }
  async feed(ids, k, v) {
    const O = this.o; let lg = null; k = k || new O.Tensor('float32', new Float32Array(0), [this.L, 1, this.H, 0, this.dh]); v = v || new O.Tensor('float32', new Float32Array(0), [this.L, 1, this.H, 0, this.dh]);
    for (const t of ids) { const r = await this.sess.run({ token: new O.Tensor('int64', BigInt64Array.from([BigInt(t)]), [1, 1]), keys: k, values: v }); lg = r.logits.data; k = r.keys_out; v = r.values_out; }
    return [Float64Array.from(lg), k, v];
  }
  tagIds(tags) { return this.encode(tags.filter((t) => !['<gen>', '<fix>', '<out>', '<script>'].includes(t))); }
  async sample(prompt, n, temperature, cons, rng, maxNew, fix = false) {
    const gr = this.gr, END = this.id['<end>'], [lg0, k0, v0] = await this.feed(prompt), pm = gr.promptMask(prompt), names = prompt.map((t) => this.vocab[t]);
    const need0 = prompt.filter((t) => gr.main.has(t)), tm = names.find((x) => x.startsWith('TIME_') && x !== 'TIME_max'), budget0 = tm ? 60 * +tm.slice(5) : 1e9, deep = names.includes('METH_deep'), steam = names.includes('METH_steam'), outs = [];
    for (let r = 0; r < n; r++) {
      let lg = lg0, k = k0, v = v0, state = gr.st.START, budget = budget0, stage = fix ? 0 : 2; const out = [], need = new Set(need0);
      while (out.length < maxNew + 3) {
        let ok;
        if (stage === 0) ok = this.vocab.map((t) => t.startsWith('V_'));
        else if (stage === 1) ok = this.vocab.map((t) => t === '<good>');
        else {
          ok = Array.from(gr.ok[state], (x, i) => !!x && pm[i]);
          if (!fix && cons.length) {
            if (cons.includes('cover') && need.size) ok[END] = false;
            if (cons.includes('time')) { for (let i = 0; i < ok.length; i++) if (gr.secs[i] > budget + 1e-6) ok[i] = false; if (budget < 5) ok[this.id.WAIT] = false; }
            if (cons.includes('meth')) { if (!deep) ok[this.id.FRYING] = false; if (!steam) ok[this.id.RACK] = false; }
            if (cons.includes('safe') && (ok[END] || ok[this.id.SERVE]) && out.length < maxNew && shortOfHeat(this.decode(out)).length) { ok[END] = false; ok[this.id.SERVE] = false; }      // a safety food needs more heat
          }
          if (out.length >= maxNew && gr.ok[state][END]) { ok = ok.map(() => false); ok[END] = true; }
          if (!ok.some(Boolean)) break;
        }
        let best = -Infinity; for (let i = 0; i < lg.length; i++) if (ok[i] && lg[i] > best) best = lg[i];
        let t;
        if (temperature > 0) { let z = 0; const p = new Float64Array(lg.length); for (let i = 0; i < lg.length; i++) if (ok[i]) { p[i] = Math.exp((lg[i] - best) / temperature); z += p[i]; } let u = rng() * z; t = 0; for (let i = 0; i < p.length; i++) { if (!p[i]) continue; t = i; u -= p[i]; if (u <= 0) break; } }
        else { t = 0; let b = -Infinity; for (let i = 0; i < lg.length; i++) if (ok[i] && lg[i] > b) { b = lg[i]; t = i; } }
        out.push(t);
        if (stage < 2) stage++;
        else { if (gr.naming.has(state)) need.delete(gr.base[t] ?? t); budget -= gr.secs[t]; state = gr.nxt[state][t]; if (state === gr.st.END) break; }
        [lg, k, v] = await this.feed([t], k, v);
      }
      outs.push(out);
    }
    return outs;
  }
  async generate(tags, { n = 8, temperature = 0.5, constraints = ['cover', 'time', 'meth', 'safe'], seed, maxNew = 300 } = {}) {
    const prompt = [this.id['<gen>'], ...this.tagIds(tags), this.id['<script>']], rng = rngOf(seed);
    return (await this.sample(prompt, n, temperature, constraints || [], rng, maxNew)).map((o) => { const s = this.decode(o); return s.at(-1) === '<end>' ? s.slice(0, -1) : [...s, '<cut>']; });
  }
  async repair(script, tags, { temperature = 0, seed } = {}) {
    const prompt = [this.id['<fix>'], ...this.tagIds(tags), this.id['<bad>'], ...this.encode(script), this.id['<fault>']], o = this.decode((await this.sample(prompt, 1, temperature, [], rngOf(seed), 300, true))[0]), body = o.slice(2);
    return { fault: o[0] ? o[0].slice(2) : null, script: body.at(-1) === '<end>' ? body.slice(0, -1) : [...body, '<cut>'] };
  }
  async predictOutcome(script, tags) {
    const V = this.vocab, ids = [this.id['<out>'], ...this.tagIds(tags), this.id['<script>'], ...this.encode(script), this.id['<outcome>']];
    const pick = (lg, pre) => { let b = -1; for (let i = 0; i < V.length; i++) if (V[i].startsWith(pre) && (b < 0 || lg[i] > lg[b])) b = i; return b; };
    let [lg, k, v] = await this.feed(ids); const verdict = pick(lg, 'V_'); [lg, k, v] = await this.feed([verdict], k, v);
    let mx = Math.max(...lg), z = 0; for (const x of lg) z += Math.exp(x - mx); const passProb = (Math.exp(lg[this.id.SEV_0] - mx) + Math.exp(lg[this.id.SEV_1] - mx)) / z;
    const sev = pick(lg, 'SEV_'); [lg, k, v] = await this.feed([sev], k, v); const res = { verdict: V[verdict].slice(2), severity: +V[sev].slice(4), pass_prob: +passProb.toFixed(4) }, seq = [verdict, sev];
    for (const [key, pre] of [['liquid', 'LIQ_'], ['thickness', 'THK_'], ['salt', 'SALT_']]) { const t = pick(lg, pre); res[key] = +V[t].split('_')[1]; seq.push(t); [lg, k, v] = await this.feed([t], k, v); }
    const used = new Set(script.filter((t) => t.startsWith('I_')).map((t) => this.id[t])); for (const t of [...used]) if (this.gr.base[t] != null) used.add(this.gr.base[t]);
    const mains = [...used].filter((t) => this.gr.main.has(t)); res.items = [];
    for (let q = 0; q < 6 && mains.length; q++) {
      if (lg[this.id['<end>']] >= lg[this.id.ITEM]) break;
      [lg, k, v] = await this.feed([this.id.ITEM], k, v); const ing = mains.reduce((a, b) => (lg[b] > lg[a] ? b : a)); mains.splice(mains.indexOf(ing), 1);
      [lg, k, v] = await this.feed([ing], k, v); const d = pick(lg, 'DONE_'); [lg, k, v] = await this.feed([d], k, v); const b = pick(lg, 'BRN_'); [lg, k, v] = await this.feed([b], k, v);
      res.items.push({ ingredient: V[ing].slice(2), done: +V[d].split('_')[1], brown: +V[b].split('_')[1] }); seq.push(this.id.ITEM, ing, d, b);
    }
    res.tokens = this.decode(seq); return res;
  }
  valid(script) { try { return this.gr.valid(this.encode(script)); } catch { return false; } }

  // ---- readable recipe ----
  toRecipe(script, lang = 'zh') {
    const zh = lang === 'zh', steps = parse(script), u = uses(steps), out = [], pending = [], nm = (k) => this.name(k, lang); let pan = null;
    const prefix = [], flush = () => { if (pending.length) { const s = pending.join(zh ? '，' : ', '); out.push(prefix.join('') + s[0].toUpperCase() + s.slice(1) + (zh ? '。' : '.')); pending.length = 0; prefix.length = 0; } };
    const eggWord = (s) => (s.fried ? (zh ? '整只磕进锅' : 'cracked in whole') : s.omelette ? (zh ? '摊成薄蛋皮' : 'spread into a thin omelette') : s.id === 'whole_egg' ? (zh ? '带壳整个' : 'whole, in the shell') : (zh ? '打散' : 'beaten'));
    for (let i = 0; i < steps.length; i++) { const s = steps[i];
      if (s.do === 'pan') { if (pan !== null && s.pan !== pan) { flush(); prefix.push(zh ? `【换${PAN.zh[s.pan]}】` : `[${PAN.en[s.pan]}] `); } else if (pan === null) prefix.push(zh ? `【${PAN.zh[s.pan]}】` : `[${PAN.en[s.pan]}] `); pan = s.pan; continue; }
      if (s.do === 'heat') pending.push(zh ? (s.level === 'off' ? '关火' : '开' + HEATZ[s.level]) : s.level === 'off' ? 'turn off the heat' : `heat on ${s.level}`);
      else if (s.do === 'lid') pending.push(zh ? (s.on ? '盖上盖子' : '打开盖子') : s.on ? 'cover with the lid' : 'take the lid off');
      else if (s.do === 'stir') pending.push(zh ? (s.every === 0 ? '不翻动' : s.every <= 3 ? '不停翻炒' : `每 ${s.every} 秒左右翻一下`) : s.every === 0 ? "don't stir" : s.every <= 3 ? 'stir constantly' : `stir every ${s.every} s or so`);
      else if (s.do === 'wait') { let tot = s.s; while (steps[i + 1]?.do === 'wait') tot += steps[++i].s; pending.push(zh ? `煮 ${dur(tot, zh)}` : `cook ${dur(tot, zh)}`); flush(); }
      else if (s.do === 'add') { const how = baseForm(s.id) === 'egg' ? eggWord(s) : cutWords(s.id, s.mm, s.shape, zh), extra = [];
        if (Object.keys(s.with).length) extra.push(zh ? '先用' + Object.entries(s.with).map(([k, x]) => `${nm(k)} ${grams(x, zh)}`).join('、') + '拌匀' : 'mixed first with ' + Object.entries(s.with).map(([k, x]) => `${grams(x, zh)} ${nm(k)}`).join(', '));
        if (s.rack) extra.push(zh ? '装盘放进蒸笼' : 'on a plate on the steaming rack'); if (s.mash_in) extra.push(zh ? '压碎' : 'mashed');
        const body = zh ? `下${nm(s.id)} ${grams(s.g, zh)}` : `add ${grams(s.g, zh)} ${nm(s.id)}`, parts = [how, ...extra].filter(Boolean);
        pending.push(parts.length ? body + (zh ? '（' + parts.join('，') + '）' : ' (' + parts.join('; ') + ')') : body); }
      else if (s.do === 'pour') pending.push(s.frying ? (zh ? `倒入${nm(s.id)} ${grams(s.g, zh)}（炸用）` : `pour in ${grams(s.g, zh)} ${nm(s.id)} for deep-frying`) : zh ? `加${s.hot ? '热' : ''}${nm(s.id)} ${grams(s.g, zh)}` : `add ${grams(s.g, zh)} ${s.hot ? 'hot ' : ''}${nm(s.id)}`);
      else if (s.do === 'dress') { const dry = DRY_SEASONING.has(s.id); pending.push(zh ? `最后${dry ? '撒上' : '浇上'}${nm(s.id)} ${grams(s.g, zh)}` : `${dry ? 'sprinkle' : 'drizzle'} ${grams(s.g, zh)} ${nm(s.id)} over the plate`); }
      else if (s.do === 'take') { const w = s.ids.map(nm).join(zh ? '、' : ' and '); pending.push(zh ? `把${w || '锅中食材'}${s.drain ? '捞出来控干水' : '先盛到碗里'}` : `lift out the ${w || 'contents'}${s.drain ? ' and drain' : ' and set aside'}`); }
      else if (s.do === 'back') pending.push(zh ? `${s.ids.map(nm).join('、') || '先盛出的'}倒回锅里` : `return the ${s.ids.map(nm).join(' and ') || 'set-aside food'} to the pan`);
      else if (s.do === 'drain') pending.push(zh ? (s.all ? '连锅倒进漏勺，留下食材' : '倒掉锅里的水') : s.all ? 'tip everything into a colander to drain' : 'pour off the liquid');
      else if (s.do === 'serve') { pending.push(zh ? '装盘' : 'serve'); flush(); }
      else if (s.do === 'garnish') pending.push(zh ? `最后撒${nm(s.id)} ${grams(s.g, zh)}（${cutWords(s.id, s.mm, s.shape, zh)}）` : `garnish with ${grams(s.g, zh)} ${nm(s.id)} (${cutWords(s.id, s.mm, s.shape, zh)})`);
      else if (s.do === 'mash') pending.push(zh ? `用勺背把${s.id ? nm(s.id) : '锅中食材'}碾碎` : `mash the ${s.id ? nm(s.id) : 'contents'}`);
      else if (s.do === 'cut') pending.push(zh ? `把${nm(s.id)}${cutWords(s.id, s.mm, s.shape, zh)}` : `cut the ${nm(s.id)}: ${cutWords(s.id, s.mm, s.shape, zh)}`);
    }
    flush();
    const meth = { zh: { dry: '炒/煎（少水）', wet: '煮/炖（加水）', steam: '蒸', deep: '炸' }, en: { dry: 'dry heat (little water)', wet: 'simmered in liquid', steam: 'steamed', deep: 'deep-fried' } }[lang][u.method];
    return { ingredients: Object.entries(u.grams).sort((a, b) => b[1] - a[1]).map(([k, g]) => [nm(k), g > 0 ? grams(g, zh) : zh ? '炸用油' : 'for deep-frying']), steps: out, total_time: dur(u.seconds, zh), method: meth };
  }

  // ---- choosing (same rules as python/dishkit/choose.py and safety.py) ----
  check(script, tags, outcome) {
    const ing = this.ing, have = tags.filter((t) => t.startsWith('I_')).map((t) => t.slice(2)), field = (h) => (tags.find((t) => t.split('_')[0] === h) || '').split('_').slice(1).join('_'), probs = [];
    if (!script.length || script.at(-1) === '<cut>' || !this.valid(script)) return { safe: false, passed: false, problems: [['脚本不完整', 'the script is incomplete']], score: -1 };
    const sp = safetyProblems(script, outcome, ing), u = uses(parse(script)), used = new Set(Object.keys(u.grams).map(baseForm)), time = field('TIME'), m = field('METH');
    const missing = have.filter((k) => ing[k]?.main && !used.has(k)), extra = [...used].filter((k) => !have.includes(k));
    if (missing.length) probs.push(['没用上：' + missing.map((k) => ing[k].zh).join('、'), 'does not use: ' + missing.map((k) => ing[k].en).join(', ')]);
    if (extra.length) probs.push(['用了没给的：' + extra.map((k) => ing[k]?.zh || k).join('、'), 'uses something not given: ' + extra.map((k) => ing[k]?.en || k).join(', ')]);
    if (time && time !== 'max' && u.seconds > 60 * +time + 1e-6) probs.push([`超时（要 ${Math.round(u.seconds / 60)} 分钟）`, `takes too long (${Math.round(u.seconds / 60)} min)`]);
    if ((u.method === 'deep') !== (m === 'deep') || (m === 'steam' && u.method !== 'steam') || (m === 'wet' && !['wet', 'steam'].includes(u.method))) probs.push(['做法和要求不一致', `cooks by a different method (${u.method}) than asked (${m})`]);
    let score = 0; if (outcome) { score = outcome.pass_prob; if (outcome.severity >= 2) probs.push(['模型预计会出问题：' + outcome.verdict, 'the model expects a fault: ' + outcome.verdict]); }
    const complete = !missing.length && [...used].some((k) => ing[k]?.type === 'food');      // it actually cooks the food it was given
    return { safe: !sp.length && complete, passed: !sp.length && complete && !probs.length, problems: [...sp, ...probs], score: +(score - 0.0005 * script.length).toFixed(4) };
  }
  // pick one; unsafe candidates go to the repair task; if nothing is safe: { refused: true, script: null }
  async choose(tags, scripts, { repairs = 4 } = {}) {
    const rows = [], add = async (s, i, repaired = false) => { const o = s.length && s.at(-1) !== '<cut>' && this.valid(s) ? await this.predictOutcome(s, tags) : null; rows.push({ index: i, script: s, outcome: o, repaired, ...this.check(s, tags, o) }); };
    for (let i = 0; i < scripts.length; i++) await add(scripts[i], i);
    if (!rows.some((r) => r.safe)) for (const r of rows.filter((r) => r.outcome).sort((a, b) => b.score - a.score).slice(0, repairs)) { await add((await this.repair(r.script, tags)).script, r.index, true); if (rows.at(-1).safe) break; }
    const safe = rows.filter((r) => r.safe), candidates = rows.map(({ index, repaired, safe: sf, passed, score, problems }) => ({ index, repaired, safe: sf, passed, score, problems }));
    if (!safe.length) { const w = rows.reduce((a, b) => (b.score > a.score ? b : a)); return { refused: true, script: null, outcome: null, safe: false, passed: false, problems: w.problems.filter((p) => p[1].startsWith('safety')).length ? w.problems.filter((p) => p[1].startsWith('safety')) : w.problems, candidates }; }
    const best = safe.reduce((a, b) => ((b.passed && !a.passed) || (b.passed === a.passed && b.score > a.score) ? b : a));
    return { refused: false, ...best, candidates };
  }

  // ---- tags ----
  tagsToTokens(t) { const order = Object.keys(this.ing), have = [...new Set(t.ingredients.filter((x) => x in this.ing))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return [`SERV_${t.servings}`, `TIME_${t.time_minutes}`, 'KIND_' + t.kind, 'METH_' + t.method, 'CUI_' + t.cuisine, 'SKILL_' + t.skill, 'TASTE_' + t.taste, ...VESSEL_CHOICES.filter((v) => t.vessels.includes(v)).map((v) => 'VES_' + v), 'HAVE', ...have.map((x) => 'I_' + x)]; }
  systemPrompt() { return PROMPT.replace('{listing}', Object.entries(this.ing).filter(([k]) => !FORM_BASE[k]).map(([k, v]) => `${k} = ${v.zh} / ${v.en}`).join('\n')); }
  async requestToTags(request, llm = null) { return llm ? this.normalize(await llm(this.systemPrompt(), request, TAG_SCHEMA), request) : this.keywordTags(request); }
  substitutes() { return Object.fromEntries(Object.entries(this.subs).filter(([k]) => !k.startsWith('_')).map(([k, v]) => [k.toLowerCase(), v])); }
  normalize(t) {
    const ing = this.ing, subs = this.substitutes(), pick = (x, list, d) => (list.includes(x) ? x : d);
    const out = { servings: Math.max(1, Math.min(8, Math.round(+t.servings || 2))), time_minutes: TIME_CHOICES.find((x) => x >= (+t.time_minutes || 30)) || 180, kind: pick(t.kind, KIND_CHOICES, 'stir'), method: pick(t.method, METHOD_CHOICES, 'dry'), cuisine: pick(t.cuisine, CUISINE_CHOICES, 'chinese'),
      skill: pick(t.skill, ['easy', 'mid', 'hard'], 'easy'), taste: pick(t.taste, ['none', 'light', 'normal', 'strong'], 'normal'), vessels: VESSEL_CHOICES.filter((v) => (t.vessels || []).includes(v)), ingredients: [], substitutions: [], left_out: [...(t.left_out || [])] };
    if (!out.vessels.length) out.vessels = ['wok'];
    for (const s of t.substitutions || []) if ((s.used = baseForm(s.used || '')) in ing) out.substitutions.push({ asked: s.asked || '', used: s.used, why: s.why || '' }); else out.left_out.push(s.asked || '');
    for (const k of t.ingredients || []) { const k2 = baseForm(String(k).trim().toLowerCase().replace(/ /g, '_')); if (k2 in ing) { out.ingredients.push(k2); continue; } const sub = subs[String(k).trim().toLowerCase()]; if (sub && sub[0]) { out.ingredients.push(sub[0]); out.substitutions.push({ asked: String(k), used: sub[0], why: sub[1] }); } else out.left_out.push(String(k)); }
    for (const s of out.substitutions) if (!out.ingredients.includes(s.used)) out.ingredients.push(s.used);
    const order = Object.keys(ing); out.ingredients = [...new Set(out.ingredients)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const need = { dry: ['oil'], wet: ['water'], steam: ['water'], deep: ['oil'] }[out.method]; for (const x of need) if (!out.ingredients.includes(x)) out.ingredients.push(x);
    if (out.method === 'steam' && !out.vessels.includes('steamer') && !out.vessels.includes('wok')) out.vessels.push('steamer');
    return out;
  }
  keywordTags(request) {
    const r = request.toLowerCase(), subs = this.substitutes(); let minutes = null, m;
    if ((m = r.match(/(\d+)\s*(分钟|分|min|minute)/) || r.match(/([一二两三四五六七八九十半]+)\s*(分钟|分)/))) minutes = /^\d+$/.test(m[1]) ? +m[1] : zhNumber(m[1]);
    if ((m = r.match(/(\d+|[一二两三半])\s*(个)?\s*(小时|hour|hr)/) || r.match(/(an|one|two|half an)\s*(hour)/))) minutes = 60 * ({ an: 1, one: 1, two: 2, 'half an': 0.5 }[m[1]] || zhNumber(m[1]) || 1);
    if ((m = r.match(/\b(ten|fifteen|twenty|thirty|forty-five|forty|sixty|ninety)\s*(min|minute)/))) minutes = EN_NUM[m[1]];
    if (minutes == null) minutes = /快|赶时间|quick|fast|hurry/.test(r) ? 20 : /慢慢|周末|不赶|slow|weekend/.test(r) ? 90 : 30;
    let serv = 2; if ((m = r.match(/([一两二三四五六七八\d])\s*(个人|口人|人份|人)/) || r.match(/for\s+(\d|one|two|three|four|five|six)\b/) || r.match(/(\d)\s*(people|servings|persons)/))) serv = /^\d$/.test(m[1]) ? +m[1] : EN_NUM[m[1]] || ZH_NUM[m[1]] || 2;
    if (/一个人|just me|for myself|只有我/.test(r)) serv = 1;
    let kind = /汤|soup|broth/.test(r) && !/汤面|noodle soup/.test(r) ? 'soup' : /炖|红烧|焖|卤|braise|stew/.test(r) ? 'braise' : /蒸|steam/.test(r) ? 'steam' : 'stir';
    const found = [], substitutions = [], left = []; let taken = r;
    const words = Object.entries(this.ing).flatMap(([k, v]) => v.keywords.map((w) => [w.toLowerCase(), k])).sort((a, b) => b[0].length - a[0].length);
    for (const [w, k] of words) { if (!w || !taken.includes(w)) continue; if (/^[a-z ]+$/.test(w) && !new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + 's?\\b').test(taken)) continue; found.push(k); taken = taken.split(w).join(' '); }
    for (const [w, [k, why]] of Object.entries(subs).sort((a, b) => b[0].length - a[0].length)) { if (!taken.includes(w)) continue; if (k) { found.push(k); substitutions.push({ asked: w, used: k, why }); } else left.push(w); taken = taken.split(w).join(' '); }
    if (/面|noodle|pasta|意面|饭|rice/.test(r) && kind === 'stir' && !/炒饭|炒面|fried rice|fried noodle/.test(r)) kind = 'other';
    let method = { soup: 'wet', braise: 'wet', steam: 'steam', stir: 'dry' }[kind] || (found.some((k) => ['noodles', 'pasta', 'spaghetti', 'rice_noodles', 'glass_noodles', 'macaroni', 'penne'].includes(k)) ? 'wet' : 'dry');
    if (/炸|deep[- ]fr/.test(r)) method = 'deep';
    const taste = /少盐|清淡|淡一点|light|not too salty|less salt|mild/.test(r) ? 'light' : /重口|咸一点|下饭|strong|bold|salty/.test(r) ? 'strong' : 'normal';
    const cuisine = found.some((k) => ['pasta', 'spaghetti', 'penne', 'macaroni'].includes(k)) || r.includes('pasta') ? 'italian' : /[一-鿿]/.test(request) ? 'chinese' : /butter|cream|steak/.test(r) ? 'other_western' : 'chinese';
    const vessels = { stir: ['wok'], braise: ['wok', 'claypot'], soup: ['stockpot'], steam: ['wok', 'steamer'], other: ['saucepan', 'wok'] }[kind];
    const base = ['oil', 'salt', ...(['wet', 'steam'].includes(method) ? ['water'] : []), ...(kind === 'braise' && cuisine === 'chinese' ? ['light_soy_sauce'] : [])];
    return this.normalize({ servings: serv, time_minutes: minutes, kind, method, cuisine, skill: 'easy', taste, vessels, ingredients: [...found, ...base], substitutions, left_out: left });
  }
}
const TIME_CHOICES = [10, 20, 30, 45, 60, 90, 180], KIND_CHOICES = ['stir', 'braise', 'soup', 'steam', 'other'], METHOD_CHOICES = ['dry', 'wet', 'steam', 'deep'], CUISINE_CHOICES = ['chinese', 'italian', 'french', 'other_western', 'japanese_korean', 'southeast_asian', 'other'], VESSEL_CHOICES = PAN_KINDS;
const ZH_NUM = { 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 半: 0.5 }, EN_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, ten: 10, fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, sixty: 60, ninety: 90 };
function zhNumber(s) { if (!s) return null; if (/^\d+$/.test(s)) return +s; if (s === '半') return 0.5; if (s.includes('十')) { const [a, b] = s.split('十'); return (a ? ZH_NUM[a] || 1 : 1) * 10 + (b ? ZH_NUM[b] || 0 : 0); } return ZH_NUM[s] ?? null; }
export const TAG_SCHEMA = { type: 'object', additionalProperties: false, required: ['servings', 'time_minutes', 'kind', 'method', 'cuisine', 'skill', 'taste', 'vessels', 'ingredients', 'substitutions', 'left_out'],
  properties: { servings: { type: 'integer' }, time_minutes: { type: 'integer', enum: TIME_CHOICES }, kind: { type: 'string', enum: KIND_CHOICES }, method: { type: 'string', enum: METHOD_CHOICES }, cuisine: { type: 'string', enum: CUISINE_CHOICES },
    skill: { type: 'string', enum: ['easy', 'mid', 'hard'] }, taste: { type: 'string', enum: ['none', 'light', 'normal', 'strong'] }, vessels: { type: 'array', items: { type: 'string', enum: VESSEL_CHOICES } }, ingredients: { type: 'array', items: { type: 'string' } },
    substitutions: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['asked', 'used', 'why'], properties: { asked: { type: 'string' }, used: { type: 'string' }, why: { type: 'string' } } } }, left_out: { type: 'array', items: { type: 'string' } } } };
// (the same instructions as python/dishkit/tags.py PROMPT)
const PROMPT = `You turn a home cook's request into condition tags for a small cooking model. The model can only cook with ingredients that are listed, so list everything the dish needs: the foods the person names (each mapped to an id below), plus the ordinary seasonings, oil and water a home kitchen has and this dish would use (for example oil and salt for a stir-fry; water for a soup; soy sauce, garlic, ginger or scallion where usual). Do not add main ingredients the person did not mention.

If the person names a food that is not in the list, use the nearest id that cooks in a similar way and add an entry to "substitutions" (asked: what they said, used: the id, why: a few plain words in the person's language). If nothing in the list is reasonably close, leave it out and put it in "left_out". Never invent ids.

Fields: servings (1-8; 2 if not said). time_minutes: the smallest of 10, 20, 30, 45, 60, 90, 180 that covers the time the person has (30 if not said). kind: stir (stir-fry or scramble), braise (red-cooked, stewed in sauce), soup, steam, other (boiled noodles or pasta, cold dishes, fried things). method: dry (little or no water), wet (water or stock added), steam, deep (deep-fried). cuisine: chinese unless the request is clearly something else. skill: easy unless the person asks for something elaborate. taste: how salty: none, light, normal, strong. vessels: the pans to use (wok, nonstick, saucepan, stockpot, claypot, steamer).

Ingredient ids (id = Chinese name / English name):
{listing}`;

// A reference llm function for the Anthropic API, through its official JavaScript SDK (loaded from a CDN only when used).
// The key is passed in by the caller, used for this client only, and never written anywhere.
export function anthropicLLM(apiKey, { model = 'claude-opus-5-5', effort = 'low' } = {}) {
  const call = async (system, user, schema) => {
    const { default: Anthropic } = await import('https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.10.0/+esm');
    const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
    const r = await client.beta.messages.create({ betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', model, max_tokens: 4000, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: user }], output_config: { effort, format: { type: 'json_schema', schema } } });
    call.usage.push({ input: r.usage.input_tokens, output: r.usage.output_tokens, cache_read: r.usage.cache_read_input_tokens || 0, cache_write: r.usage.cache_creation_input_tokens || 0 });
    if (r.stop_reason === 'refusal') throw new Error('the language model declined this request');
    return JSON.parse(r.content.find((b) => b.type === 'text').text);
  };
  call.usage = []; return call;
}

// Optional hosted checker: not configured. setVerifier(fn) plugs one in later without any other change.
let verifier = null;
export function setVerifier(fn) { verifier = fn; }
export async function verify(script, tags) {
  if (!verifier) return { configured: false, verdict: null, severity: null, message: 'not configured: no hosted checker is set up; the kit chose with the model and open checks only' };
  const r = await verifier([...script], [...tags]); return { configured: true, verdict: r.verdict ?? null, severity: r.severity ?? null, message: r.message || '' };
}

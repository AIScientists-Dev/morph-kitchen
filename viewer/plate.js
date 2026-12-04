// plate.js — a 3D plate from a picked script and the model's predicted outcome. Written for this kit from simple rules.
//
//   const layout = layoutPlate({ tags, script, outcome }, pieceMap, catalogShapes(library.catalog))   // plain JSON: what goes where
//   const group = await makePlate(layout, library, pieceSet)                     // three.js objects (library: openLibrary('library/'))
//   const viewer = await mountViewer(element, { tags, script, outcome }, { pieces: 'pieces/starter/' })
//   await viewer.exportGLB()  -> Blob (.glb, opens in Blender)
//
// The rules:
//  1. Contents: each solid ingredient the script puts in a pan or on the plate becomes pieces from the piece set (via
//     piece_map.json). Liquids, fats and seasonings get no pieces; they only tint the sauce.
//  2. Count: the grams the script uses, scaled to about two portions, divided by the rough weight of one piece; never more than
//     a set number per ingredient, and at most three of each whole spice.
//  3. Shape: slices, strips or pieces (and their size in mm) from the script choose among the piece's shapes when it has them.
//  4. Cooked look: doneness and browning from the model's predicted outcome when it names the ingredient; otherwise from how
//     long the script kept it on the heat. Blackened only in the top browning bin.
//  5. Vessel: rice or noodles -> served on that base (in a bowl if there is broth); soup -> a soup bowl; braise -> a clay pot if
//     the tags use one, else a deep plate; steamed -> one flat layer; a whole fish -> in the middle; anything else -> heaped on a
//     plate. A steamed egg custard is drawn as a set yellow surface.
//  6. Sauce: a pale broth, shifted toward brown, red or cream by how concentrated the soy-type, chilli/tomato-type and
//     milk-type ingredients are in the liquid; its depth follows the predicted liquid bin and its opacity the thickness bin.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { openLibrary } from '../library/pieces.js';
import { stateMaterial, bakedMaterial } from '../library/state-material.js';

const lim = (x, lo = 0, hi = 1) => (x < lo ? lo : x > hi ? hi : x);
function prng(seed) { let x = (seed >>> 0) || 0x9e3779b9; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x100000000; }; }      // xorshift32
function seedOf(text) { let h = 7; for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0; return h; }

const FLESH = new Set(['pork', 'pork_lean', 'pork_belly', 'beef', 'beef_brisket', 'lamb', 'chicken', 'chicken_bone_in', 'duck', 'fish_fillet', 'fatty_beef', 'bacon', 'cured_pork', 'pork_ribs', 'pork_trotter', 'lamb_chop']);
const WHOLE_SPICES = new Set(['peppercorn', 'dried-chilli', 'star_anise', 'whole_spice', 'cinnamon', 'bay_leaf']);
const SPRINKLES = new Set(['scallion-ring', 'herb', 'sesame', 'black_sesame', 'peanut', 'chilli', 'garlic']);
const CENTREPIECES = new Set(['whole-fish', 'fried-egg', 'omelette', 'steak', 'chicken-wing', 'lamb_chop']);
const STARCH_BEDS = new Set(['rice-mound', 'noodle-nest']);
// which way each liquid or seasoning pushes the sauce colour (grams of it per 100 g of liquid needed for the full effect)
const TINT = { brown: { dark_soy_sauce: 1, light_soy_sauce: 3, steamed_fish_soy_sauce: 3, oyster_sauce: 2.5, black_vinegar: 3, brown_sugar: 4, rock_sugar: 6, cola: 40 },
  red: { doubanjiang: 2, chili_oil: 2.5, tomato_paste: 2, tomato_ketchup: 4, canned_tomato: 15, tomato_sauce: 10 },
  cream: { milk: 25, cream: 12, coconut_milk: 15, butter: 6, sesame_paste: 5 } };
const SHADES = { broth: '#d2ad68', brown: '#4a2410', red: '#b8331c', cream: '#f1ead8' };
const WET = ['water', 'stock', 'garlic_water', 'scallion_ginger_water', 'beer', 'cola', 'milk', 'cream', 'coconut_milk', 'cooking_wine', 'white_wine', 'canned_tomato', 'tomato_sauce'];

// ---- reading the script: which solids, how long on the heat, which liquids ---------------------------------------------------------
function inventory(script) {
  const solids = new Map(), liquids = {}, heated = {}, flameOf = {}, inPan = {}; let pan = null;
  const ARGS = { ADD: 4, GARNISH: 4, POUR: 2, DRESS: 2, WAIT: 1, CUT: 3 }, onHeat = (lvl) => ({ off: 0, low: 0.5, 'medium-low': 0.75 }[lvl || 'off'] ?? 1);
  let k = 0;
  while (k < script.length) {
    const op = script[k], args = []; let j = k + 1;
    if (ARGS[op]) { args.push(...script.slice(j, j + ARGS[op])); j += ARGS[op]; }
    else if (['TAKE', 'TAKED', 'BACK', 'MASH'].includes(op)) while (script[j]?.startsWith('I_')) args.push(script[j++]);
    const flags = []; while (['RACK', 'FRIED', 'OMELETTE', 'MASHIN', 'HOT', 'FRYING'].includes(script[j])) flags.push(script[j++]);
    const withs = []; while (script[j] === 'WITH') { withs.push([script[j + 1].slice(2), +script[j + 2].slice(2)]); j += 3; }
    if (op.startsWith('PAN_')) { pan = op.slice(4); inPan[pan] ||= new Set(); }
    else if (op.startsWith('FLAME_')) flameOf[pan] = op.slice(6);
    else if (op === 'WAIT') { const secs = +args[0].slice(2); for (const p in inPan) for (const id of inPan[p]) heated[id] = (heated[id] || 0) + secs * onHeat(flameOf[p]); }
    else if (op === 'ADD' || op === 'GARNISH') {
      const id = args[0].slice(2), rec = solids.get(id) || { id, g: 0, garnish: op === 'GARNISH', flags: new Set() };
      rec.g += +args[1].slice(2); rec.mm = +args[2].slice(2); rec.form = +args[3].slice(4); flags.forEach((f) => rec.flags.add(f)); solids.set(id, rec);
      if (op === 'ADD') (inPan[pan] ||= new Set()).add(id);
    }
    else if ((op === 'POUR' || op === 'DRESS') && !flags.includes('FRYING')) { const id = args[0].slice(2); liquids[id] = (liquids[id] || 0) + +args[1].slice(2); }
    else if (op === 'TAKE' || op === 'TAKED' || op === 'DRAINALL') { const ids = args.length ? args.map((a) => a.slice(2)) : [...(inPan[pan] || [])]; ids.forEach((id) => inPan[pan]?.delete(id)); }
    else if (op === 'BACK') args.forEach((a) => (inPan[pan] ||= new Set()).add(a.slice(2)));
    for (const [id, g] of withs) liquids[id] = (liquids[id] || 0) + g;
    k = j;
  }
  return { solids: [...solids.values()], liquids, heated };
}

function mixSauceTint(liquids, solids, braise = false) {
  const wet = WET.reduce((s, id) => s + (liquids[id] || 0), 0) + (solids.find((s) => s.id === 'tomato')?.g || 0) * 0.5 + 30;
  const c = new THREE.Color(SHADES.broth);
  for (const dir of ['brown', 'red', 'cream']) {
    let pull = 0; for (const [id, full] of Object.entries(TINT[dir])) pull += (liquids[id] || 0) / wet * 100 / full;
    if (dir === 'red') pull += (solids.find((s) => s.id === 'tomato')?.g || 0) / wet * 3;
    if (dir === 'brown' && braise && pull > 0) pull = Math.max(pull * 3, 2.2);      // a braise reduces: its sauce is far darker than the raw liquid
    c.lerp(new THREE.Color(SHADES[dir]), 0.85 * (1 - Math.exp(-pull)));
  }
  return '#' + c.getHexString();
}

function pickShapes(info, form, mm, flesh) {
  const pref = form === 1 ? ['mslice', 'slice', 'petal', 'leaf', 'length'] : form === 2 ? ['shred', 'petal:strip', 'strand', 'length']
    : mm <= 3 ? (flesh ? ['mince', 'dice'] : ['bit', 'dice', 'ring']) : mm <= 14 ? ['dice', 'ring', 'bit', 'ball'] : flesh ? ['mchunk', 'chunk'] : ['chunk', 'wedge', 'petal', 'leaf', 'ball'];
  for (const want of pref) { const hits = info.shapes.flatMap((s, i) => ((s.cut || '') === want || (s.cut || '').split(':')[0] === want ? [i] : [])); if (hits.length) return hits; }
  return info.shapes.map((_, i) => i);
}
const tagValue = (tags, prefix) => (tags.find((t) => t.startsWith(prefix)) || '').slice(prefix.length);

// layoutPlate: plain numbers only, so the same dish always gives the same plate. pieceSet: { name: piece info } (manifest.json)
export function layoutPlate({ tags, script, outcome }, pieceMap, pieceSet) {
  const { solids, liquids, heated } = inventory(script), kind = tagValue(tags, 'KIND_'), vessels = tags.filter((t) => t.startsWith('VES_')).map((t) => t.slice(4));
  const guess = Object.fromEntries((outcome?.items || []).map((x) => [x.ingredient, x])), liquidBin = outcome ? outcome.liquid : { soup: 6, braise: 3 }[kind] ?? 1, thickBin = outcome ? outcome.thickness : 1;
  const L = { kind, seed: seedOf(script.join(' ')), dish: 'plate', style: 'heap', bed: null, pieces: [], skipped: [], custard: false,
    sauce: { colour: mixSauceTint(liquids, solids, kind === 'braise'), depth: lim(liquidBin / 7), body: lim(thickBin / 4), oil: lim((liquids.oil || 0) / 60 + (liquids.chili_oil || 0) / 20) } };
  const hasBed = solids.some((s) => STARCH_BEDS.has(pieceMap[s.id]));
  if (hasBed) { L.style = 'on-bed'; L.dish = liquidBin >= 3 || kind === 'soup' ? 'bowl' : 'plate'; }
  else if (kind === 'soup') { L.style = 'in-broth'; L.dish = 'soupbowl'; }
  else if (kind === 'braise') L.dish = vessels.includes('claypot') ? 'claypot' : 'deepplate';
  else if (kind === 'steam') L.style = 'single-layer';
  const portions = lim(2.2 / (+tagValue(tags, 'SERV_') || 2), 0, 1);
  for (const s of solids) {
    let name = pieceMap[s.id]; const egg = s.id === 'egg' || s.id === 'egg_custard';
    if (egg && (s.flags.has('RACK') || (s.id === 'egg_custard' && kind === 'steam')) && !s.flags.has('FRIED') && !s.flags.has('OMELETTE')) { L.custard = true; if (L.dish === 'plate') L.dish = 'deepplate'; continue; }
    if (egg) name = s.flags.has('FRIED') ? 'fried-egg' : s.flags.has('OMELETTE') ? 'omelette' : 'egg-curd';
    const info = name && pieceSet[name]; if (!info) { L.skipped.push(s.id); continue; }
    const g = guess[s.id] || guess[{ egg_custard: 'egg', whole_egg: 'egg' }[s.id]], t = heated[s.id] || 0;
    const look = { cooked: +(g ? lim(g.done / 4) : lim(t / 90)).toFixed(2), brown: +(g ? lim(g.brown / 5) : liquids.oil && t > 60 && L.style !== 'in-broth' ? 0.15 : 0).toFixed(2), black: g && g.brown >= 6 ? 0.6 : 0 };
    look.glaze = +(lim(L.sauce.depth * 1.2 + L.sauce.body * 0.6 + (kind === 'braise' ? 0.4 : 0)) * (L.style === 'in-broth' ? 0.4 : 0.8)).toFixed(2);
    if (STARCH_BEDS.has(name)) { L.bed = { name, look: { ...look, brown: 0, glaze: +(look.glaze * 0.5).toFixed(2) } }; continue; }
    const shapes = pickShapes(info, s.form, s.mm, FLESH.has(name)), dims = (info.shapes[shapes[0]] || info.shapes[0]).size_m, centre = CENTREPIECES.has(name);
    const shrinkToCut = !centre && s.form === 3 && s.mm < 40 ? lim(s.mm / 1000 / Math.max(...dims), 0.55, 1.2) : 1, onePiece = Math.max(1, dims[0] * dims[1] * dims[2] * 5.5e5 * shrinkToCut ** 3);
    const most = WHOLE_SPICES.has(name) ? 3 : centre ? { 'chicken-wing': 8, 'fried-egg': 3 }[name] || 1 : ['garlic', 'ginger'].includes(name) ? 10 : SPRINKLES.has(name) || s.garnish ? 30 : L.style === 'in-broth' ? 14 : shrinkToCut < 0.9 ? 39 : 26;
    const count = name === 'egg-curd' ? lim(Math.round(s.g * portions / 25), 3, 14) : lim(Math.round(s.g * portions / onePiece), 1, most);
    const bend = {}; for (const m of info.morphs) bend[m] = ['cook', 'limp', 'wilt', 'slump', 'curl'].includes(m) ? +(look.cooked * 0.85).toFixed(2) : m === 'shrink' ? +(look.brown * 0.5).toFixed(2) : 0;
    L.pieces.push({ id: s.id, name, count, shapes, look, bend, sprinkle: s.garnish || SPRINKLES.has(name), centre, size: +((s.id === 'prawn' ? 1.3 : s.id === 'quail_egg' ? 0.5 : 1) * shrinkToCut).toFixed(2) });
  }
  // a serving fills a plate: if the pieces cover less than about 40% of the dish's usable area, add more of each (up to 3x)
  const target = { plate: 0.0095, deepplate: 0.008, bowl: 0.0035, soupbowl: 0.0045, claypot: 0.0065 }[L.dish] || 0.008;      // m² of food footprint
  const cover = L.pieces.filter((p) => !p.sprinkle && !p.centre).reduce((a, p) => { const d = (pieceSet[p.name].shapes[p.shapes[0]] || pieceSet[p.name].shapes[0]).size_m; return a + p.count * d[0] * d[2] * p.size * p.size; }, 0);
  if (cover > 0 && cover < target && !L.bed) { const k = Math.min(5, target / cover); for (const p of L.pieces) if (!p.sprinkle && !p.centre && !WHOLE_SPICES.has(p.name)) p.count = Math.min(90, Math.max(1, Math.round(p.count * k))); }
  if (L.pieces.some((p) => p.name === 'whole-fish')) L.style = 'fish-centre';
  return L;
}

// ---- dishes: each one turned from five numbers: rim radius, rim height, flat-floor radius, floor height, wall thickness --------
// The inside wall rises from the edge of the flat floor to the rim along a quarter-ellipse; the outside follows it, a wall's
// thickness away, down to a foot ring. "basin" is how deep a liquid can stand in it.
const DISHWARE = {
  plate: { R: 0.122, H: 0.02, F: 0.078, f: 0.0045, t: 0.004, glaze: '#f3efe6', basin: 0 },
  deepplate: { R: 0.117, H: 0.034, F: 0.062, f: 0.008, t: 0.004, glaze: '#f1ede2', basin: 0.022 },
  bowl: { R: 0.083, H: 0.07, F: 0.034, f: 0.01, t: 0.0045, glaze: '#f2eee4', basin: 0.05 },
  soupbowl: { R: 0.105, H: 0.058, F: 0.05, f: 0.009, t: 0.0045, glaze: '#f4f1e8', basin: 0.04 },
  claypot: { R: 0.096, H: 0.072, F: 0.07, f: 0.013, t: 0.008, glaze: '#4b3326', matt: true, basin: 0.05 },
};
function dishware(kind) {
  const d = DISHWARE[kind] || DISHWARE.plate, steps = 14, wall = [];
  for (let i = 0; i <= steps; i++) { const a = (i / steps) * Math.PI / 2; wall.push([d.F + (d.R - d.F) * Math.sin(a), d.f + (d.H - d.f) * (1 - Math.cos(a))]); }
  const outside = wall.slice().reverse().map(([r, y]) => [Math.min(r + d.t, d.R + d.t), Math.max(y - d.t, 0)]).filter(([, y]) => y > 0.001);
  const prof = [[0, d.f], ...wall, ...outside, [d.F * 0.75 + d.t, 0], [0, 0]].map(([r, y]) => new THREE.Vector2(r, y));
  const mesh = new THREE.Mesh(new THREE.LatheGeometry(prof, 72), new THREE.MeshStandardMaterial({ color: d.glaze, roughness: d.matt ? 0.85 : 0.25, side: THREE.DoubleSide }));
  mesh.castShadow = mesh.receiveShadow = true; mesh.name = 'dish';
  const radiusAt = (h) => (h <= d.f ? d.F : h >= d.H ? d.R : d.F + (d.R - d.F) * Math.sin(Math.acos(1 - (h - d.f) / (d.H - d.f))));
  return { mesh, bottom: d.f, usable: d.F + (d.R - d.F) * 0.45, basin: d.basin, radiusAt };
}

// ---- pieces come from the library (../library/pieces.js) and are drawn with its state material ------------------------------------
const FLAT = new Set(['fish_fillet']);      // pieces whose cooked colour image has a strong pattern: drawn with its average colour instead
const flatten = (tex) => { const c = document.createElement('canvas'); c.width = c.height = 1; const x = c.getContext('2d'); x.drawImage(tex.image, 0, 0, 1, 1); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; return t; };

export async function makePlate(L, library, pieceSet) {
  const braiseKind = L.kind === 'braise';
  const root = new THREE.Group(), dish = dishware(L.dish), rnd = prng(L.seed), lib = {}; root.add(dish.mesh); root.name = 'plate';
  for (const n of new Set([...L.pieces.map((p) => p.name), ...(L.bed ? [L.bed.name] : [])])) { const d = await library.load(n); lib[n] = FLAT.has(n) ? { ...d, raw: flatten(d.raw), cooked: flatten(d.cooked) } : d; }
  const make = (name, look, bend, which) => { const p = lib[name], m = new THREE.Mesh(p.geometries[which % p.geometries.length], stateMaterial(p.raw, p.cooked, { doneness: look.cooked, browning: look.brown, char: look.black || 0, sauce: look.glaze || 0, gloss: lim(0.25 + 0.6 * (look.glaze || 0)), sauceColor: L.sauce.colour })); m.castShadow = m.receiveShadow = true; m.updateMorphTargets(); for (const k in bend) if (k in p.targets) m.morphTargetInfluences[p.targets[k]] = bend[k]; return m; };
  const broth = L.style === 'in-broth', surfaceY = L.custard ? dish.bottom + (dish.basin || 0.01) * 0.6 : broth ? dish.bottom + (dish.basin || 0.03) * (0.55 + 0.35 * L.sauce.depth)
    : dish.basin ? dish.bottom + dish.basin * (0.15 + 0.55 * L.sauce.depth) : L.sauce.depth > 0.08 ? dish.bottom + 0.0015 + 0.003 * L.sauce.depth : null;
  const settled = [];      // every piece already down: { x, z, r, top }. A new piece rests on whatever it overlaps.
  const restHeight = (x, z, r) => settled.reduce((h, q) => { const d = Math.hypot(x - q.x, z - q.z), reach = (r + q.r) * 0.75; return d < reach ? Math.max(h, q.top - 0.35 * (r + q.r) * (d / reach)) : h; }, 0);
  let room = dish.usable * 0.9;
  if (L.bed) {
    const dims = pieceSet[L.bed.name].shapes[0].size_m, s = Math.min(1.3, 2 * (dish.basin ? dish.radiusAt(dish.bottom + 0.012) : dish.usable * 0.8) * 0.95 / dims[0]), m = make(L.bed.name, L.bed.look, {}, 0);
    m.scale.setScalar(s); m.position.y = dish.bottom + (dish.basin ? 0.006 : 0) - 0.001; m.rotation.y = rnd() * 6.28; root.add(m);
    settled.push({ x: 0, z: 0, r: dims[0] * s * 0.45, top: dims[1] * s * 0.9 + (dish.basin ? 0.006 : 0) }); room = dims[0] * s * 0.33;
  }
  // the order things go down: centrepieces, then the rest mixed, then what is scattered over the top
  const queue = []; for (const p of L.pieces) for (let i = 0; i < p.count; i++) queue.push(p);
  const centre = queue.filter((p) => p.centre), heap = queue.filter((p) => !p.centre && !p.sprinkle), sprinkle = queue.filter((p) => p.sprinkle && !p.centre);
  for (let i = heap.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [heap[i], heap[j]] = [heap[j], heap[i]]; }
  const area = heap.reduce((s, p) => { const d = (pieceSet[p.name].shapes[p.shapes[0]] || pieceSet[p.name].shapes[0]).size_m; return s + d[0] * d[2] * p.size * p.size; }, 0);
  const radius = lim(Math.sqrt(area / (Math.PI * (broth ? 0.9 : 0.5))) * (L.style === 'single-layer' ? 1.3 : 1), 0.02, room - 0.006);
  const place = (p, x, z, yaw, tilt, ontop) => {
    const which = p.shapes[Math.floor(rnd() * p.shapes.length)], d = (pieceSet[p.name].shapes[which] || pieceSet[p.name].shapes[0]).size_m, s = p.size * (p.centre ? 1 : 0.8 + 0.4 * rnd()), r = Math.max(d[0], d[2]) * s * 0.5;
    let y = ontop ? restHeight(x, z, r * 0.5) : restHeight(x, z, r); if (broth && !ontop) y = Math.min(y, 0.008);
    let base = (broth ? Math.max(dish.bottom, surfaceY - 0.012) : dish.bottom) + y - 0.0008; if (broth && ontop) base = surfaceY + 0.0005; else if (broth && d[1] * s < 0.009) base = Math.max(base, surfaceY - d[1] * s * 0.5);
    const holder = new THREE.Group(); holder.add(make(p.name, { ...p.look, brown: lim(p.look.brown * (0.8 + 0.4 * rnd())) }, p.bend, which));
    holder.position.set(x, base, z); holder.rotation.set((rnd() - 0.5) * tilt, yaw, (rnd() - 0.5) * tilt); holder.scale.setScalar(s); root.add(holder);
    if (!ontop) settled.push({ x, z, r, top: y + d[1] * s * 0.85 });
  };
  centre.forEach((p, i) => { const n = centre.length, a = (i / n) * Math.PI * 2, off = n === 1 ? 0 : Math.min(0.05, room - 0.01); place(p, Math.cos(a) * off, Math.sin(a) * off, n === 1 ? 1.3 : -a + Math.PI / 2, 0.05, false); });
  heap.forEach((p, i) => {
    if (L.style === 'single-layer') { const a = i * 2.39996, rr = radius * Math.sqrt((i + 0.5) / heap.length); place(p, Math.cos(a) * rr, Math.sin(a) * rr, a + (rnd() - 0.5) * 0.4, 0.08, false); return; }      // a sunflower spiral: one even layer
    let pick = null; for (let tries = 0; tries < 6; tries++) { const a = rnd() * Math.PI * 2, rr = radius * Math.sqrt(rnd()), x = Math.cos(a) * rr, z = Math.sin(a) * rr, cost = restHeight(x, z, 0.01) + 0.05 * rr; if (!pick || cost < pick.cost) pick = { x, z, cost }; }
    place(p, pick.x, pick.z, rnd() * Math.PI * 2, 0.5, false);
  });
  sprinkle.forEach((p) => { const a = rnd() * Math.PI * 2, rr = (radius + 0.01) * Math.sqrt(rnd()); place(p, Math.cos(a) * rr, Math.sin(a) * rr, rnd() * Math.PI * 2, 0.5, true); });
  if (surfaceY !== null) {      // the sauce, broth or custard: one flat surface, as wide as the dish at that height (on a flat plate it spreads a little beyond the food)
    const rad = dish.basin || broth ? dish.radiusAt(surfaceY) * 0.995 : Math.min(dish.radiusAt(surfaceY), radius + 0.022 + 0.03 * L.sauce.depth);
    const mat = L.custard ? new THREE.MeshPhysicalMaterial({ color: '#f0c64a', roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 })
      : new THREE.MeshPhysicalMaterial({ color: L.sauce.colour, roughness: 0.08, transparent: true, opacity: broth ? 0.45 + 0.3 * L.sauce.body : braiseKind ? 0.88 : 0.7 + 0.28 * L.sauce.body, clearcoat: 1, clearcoatRoughness: 0.05, depthWrite: false });
    const top = new THREE.Mesh(new THREE.CircleGeometry(rad, 64), mat); top.rotation.x = -Math.PI / 2; top.position.y = surfaceY; top.renderOrder = 2; top.name = L.custard ? 'custard' : 'sauce'; root.add(top);
    const drops = L.custard ? 0 : Math.round(20 * L.sauce.oil);
    for (let i = 0; i < drops; i++) { const a = rnd() * Math.PI * 2, rr = rad * Math.sqrt(rnd()) * 0.95, dot = new THREE.Mesh(new THREE.CircleGeometry(0.002 + 0.004 * rnd(), 16), new THREE.MeshPhysicalMaterial({ color: '#f0b030', roughness: 0.05, transparent: true, opacity: 0.6, depthWrite: false })); dot.rotation.x = -Math.PI / 2; dot.position.set(Math.cos(a) * rr, surfaceY + 0.0003, Math.sin(a) * rr); dot.renderOrder = 3; root.add(dot); }
  }
  return root;
}

// ---- a small viewer: renderer, light, orbit, screenshot, .glb export ---------------------------------------------------------------
// the library catalogue in the shape the layout needs: { name: { shapes: [{ cut, size_m }], morphs } }
export const catalogShapes = (catalog) => Object.fromEntries(catalog.pieces.map((p) => [p.name, { shapes: p.cuts.map((c) => ({ cut: c.cut === 'default' ? '' : c.cut, size_m: c.size_mm.map((v) => v / 1000) })), morphs: p.morphs }]));
export async function loadMap(url) { return (await (await fetch(url)).json()).map; }
export async function mountViewer(parent, dish, { pieces = new URL('../library/', import.meta.url).href, map = new URL('piece_map.json', import.meta.url).href, width, height } = {}) {
  const [library, pieceMap] = await Promise.all([openLibrary(pieces), loadMap(map)]), pieceSet = catalogShapes(library.catalog), layout = layoutPlate(dish, pieceMap, pieceSet), plate = await makePlate(layout, library, pieceSet);
  const W = width || parent.clientWidth || 640, Hgt = height || parent.clientHeight || 480, renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1)); renderer.setSize(W, Hgt); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.ACESFilmicToneMapping;
  parent.innerHTML = ''; parent.appendChild(renderer.domElement);
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#e9e3d6'); scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.55;
  const table = new THREE.Mesh(new THREE.CircleGeometry(0.6, 64), new THREE.MeshStandardMaterial({ color: '#b89a74', roughness: 0.85 })); table.rotation.x = -Math.PI / 2; table.receiveShadow = true; scene.add(table);
  const sun = new THREE.DirectionalLight('#fff4e6', 2.2); sun.position.set(0.25, 0.6, 0.2); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -0.2, right: 0.2, top: 0.2, bottom: -0.2, near: 0.1, far: 2 }); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.002; scene.add(sun);
  scene.add(new THREE.HemisphereLight('#fffaf0', '#8a7560', 0.5)); scene.add(plate);
  const camera = new THREE.PerspectiveCamera(32, W / Hgt, 0.01, 5); camera.position.set(0, 0.3, 0.33); const controls = new OrbitControls(camera, renderer.domElement); controls.target.set(0, 0.012, 0); controls.enableDamping = true; controls.minDistance = 0.12; controls.maxDistance = 1.2; controls.update();
  let running = true; const frame = () => { if (!running) return; controls.update(); renderer.render(scene, camera); requestAnimationFrame(frame); }; frame();
  return {
    layout, plate, scene, renderer,
    screenshot: () => { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
    exportGLB: async () => { const copy = plate.clone(true); copy.traverse((o) => { if (o.isMesh && o.material.userData.uniforms) o.material = bakedMaterial(o.material); }); return new Blob([await new GLTFExporter().parseAsync(copy, { binary: true })], { type: 'model/gltf-binary' }); },
    dispose: () => { running = false; renderer.dispose(); },
  };
}

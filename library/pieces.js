// pieces.js — load the food pieces of the library and make meshes in any cooking state.
//
//   const lib = await openLibrary('library/');                // reads catalog.json
//   const mesh = await lib.mesh('pork', { cut: 'mslice', state: { doneness: 1, browning: 0.4 }, morphs: { cook: 0.8 } });
//
// A piece's .glb holds one mesh per cut variant (in catalogue order) with its morph targets; its two .webp images are the
// uncooked and cooked colours, laid out on the same UVs.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { stateMaterial } from './state-material.js';

export async function openLibrary(base) {
  const cat = await (await fetch(base + 'catalog.json')).json(), byName = Object.fromEntries(cat.pieces.map((p) => [p.name, p])), cache = new Map();
  const texture = (f) => new Promise((ok, no) => new THREE.TextureLoader().load(base + f, (t) => { t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; ok(t); }, undefined, no));
  const load = (name) => {
    if (!cache.has(name)) cache.set(name, (async () => {
      const info = byName[name]; if (!info) throw new Error('no piece called ' + name);
      const [gltf, raw, cooked] = await Promise.all([new GLTFLoader().loadAsync(base + info.files.model), texture(info.files.raw), texture(info.files.cooked)]);
      const parts = []; gltf.scene.traverse((o) => o.isMesh && parts.push(o)); parts.sort((a, b) => a.name.localeCompare(b.name));
      return { info, geometries: parts.map((p) => p.geometry), targets: parts[0].morphTargetDictionary || {}, raw, cooked };
    })());
    return cache.get(name);
  };
  // which variants match a cut name ('mslice', or 'slice' for any 'slice:...'); all of them when none match
  const variants = (info, cut) => { const hit = info.cuts.filter((c) => cut && (c.cut === cut || c.cut.split(':')[0] === cut)).map((c) => c.variant); return hit.length ? hit : info.cuts.map((c) => c.variant); };
  async function mesh(name, { variant, cut, state = {}, morphs = {} } = {}) {
    const p = await load(name), v = variant ?? variants(p.info, cut)[0], m = new THREE.Mesh(p.geometries[v % p.geometries.length], stateMaterial(p.raw, p.cooked, state));
    m.castShadow = m.receiveShadow = true; m.name = name; m.updateMorphTargets();
    for (const [k, x] of Object.entries(morphs)) if (k in p.targets) m.morphTargetInfluences[p.targets[k]] = x;
    return m;
  }
  return { catalog: cat, byName, load, mesh, variants };
}

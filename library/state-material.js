// state-material.js — show a food piece anywhere between raw and burnt, with five numbers (each 0..1):
//
//   doneness   blends the piece's uncooked colour image into its cooked one
//   browning   golden-to-brown patches, strongest on the faces turned up and out (where a pan or grill would reach)
//   char       black patches on top of the browning
//   sauce      tints the piece with a sauce colour, more on its sides and underside (where sauce collects)
//   gloss      from matt (0) to wet and shiny (1)
//
//   import { stateMaterial, setState, bakedMaterial } from './state-material.js';
//   const mat = stateMaterial(rawTexture, cookedTexture, { doneness: 1, browning: 0.4 });
//   setState(mat, { char: 0.3, sauce: 0.5, sauceColor: '#6a2a10' });     // change it at any time
//   mesh.material = bakedMaterial(mat);    // a plain MeshStandardMaterial with the look baked into a texture, for .glb export
//
// Written for Morph Kitchen. Patches come from a small procedural noise over the piece's own coordinates, so every piece gets
// them without extra texture layers.
import * as THREE from 'three';

const DEFAULTS = { doneness: 0, browning: 0, char: 0, sauce: 0, gloss: 0.3, sauceColor: '#8a3a14', browningColor: '#9a5a22' };

const GLSL_NOISE = /* glsl */ `
  vec3 mkHash(vec3 p) { p = fract(p * vec3(0.1127, 0.1049, 0.0891)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
  float mkNoise(vec3 p) {
    vec3 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
    float a = mkHash(i).x, b = mkHash(i + vec3(1, 0, 0)).x, c = mkHash(i + vec3(0, 1, 0)).x, d = mkHash(i + vec3(1, 1, 0)).x;
    float e = mkHash(i + vec3(0, 0, 1)).x, f1 = mkHash(i + vec3(1, 0, 1)).x, g = mkHash(i + vec3(0, 1, 1)).x, h = mkHash(i + vec3(1, 1, 1)).x;
    return mix(mix(mix(a, b, u.x), mix(c, d, u.x), u.y), mix(mix(e, f1, u.x), mix(g, h, u.x), u.y), u.z);
  }
  float mkPatches(vec3 p) { return 0.65 * mkNoise(p) + 0.35 * mkNoise(p * 2.3 + 7.1); }`;

export function stateMaterial(raw, cooked, state = {}) {
  const s = { ...DEFAULTS, ...state };
  const uniforms = {
    mkCooked: { value: cooked }, mkState: { value: new THREE.Vector4(s.doneness, s.browning, s.char, s.sauce) },
    mkGloss: { value: s.gloss }, mkSauceColor: { value: new THREE.Color(s.sauceColor) }, mkBrownColor: { value: new THREE.Color(s.browningColor) },
  };
  const mat = new THREE.MeshStandardMaterial({ map: raw, roughness: 1, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 mkLocal; varying vec3 mkUp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nmkLocal = position; mkUp = normalize(mat3(modelMatrix) * objectNormal);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D mkCooked; uniform vec4 mkState; uniform float mkGloss; uniform vec3 mkSauceColor, mkBrownColor; varying vec3 mkLocal; varying vec3 mkUp;\n' + GLSL_NOISE)
      .replace('#include <map_fragment>', /* glsl */ `
        vec3 rawCol = texture2D(map, vMapUv).rgb, ckCol = texture2D(mkCooked, vMapUv).rgb;
        vec3 col = mix(rawCol, ckCol, smoothstep(0.0, 1.0, mkState.x));
        float facing = clamp(0.5 + 0.5 * mkUp.y, 0.0, 1.0);                       // 1 on top, 0 underneath
        float spots = mkPatches(mkLocal * 260.0);                                 // about 4 mm patches on a piece measured in metres
        float brownAmt = clamp((mkState.y * 1.4) - (1.0 - spots) * 0.7 - (1.0 - facing) * 0.3, 0.0, 1.0);
        col = mix(col, col * mkBrownColor * 1.7, brownAmt);
        col = mix(col, col * 0.55, clamp(mkState.y - 0.6, 0.0, 0.4) * 1.5);      // deep brown when browning is high
        float charAmt = mkState.z * smoothstep(1.0 - mkState.z, 1.18 - mkState.z, spots * 0.7 + facing * 0.3);
        col = mix(col, vec3(0.05, 0.045, 0.04), clamp(charAmt, 0.0, 1.0));
        float sauceAmt = mkState.w * (0.55 + 0.45 * (1.0 - facing));
        col = mix(col, col * mkSauceColor * 1.8, clamp(sauceAmt, 0.0, 1.0) * 0.8);
        diffuseColor.rgb *= col;`)
      .replace('#include <roughnessmap_fragment>', /* glsl */ `
        float roughnessFactor = clamp(mix(0.88, 0.14, mkGloss) + 0.08 * (spots - 0.5) + 0.3 * mkState.z, 0.05, 1.0);`);
  };
  mat.customProgramCacheKey = () => 'morph-kitchen-state';
  mat.userData.state = s; mat.userData.uniforms = uniforms; mat.userData.raw = raw; mat.userData.cooked = cooked;
  return mat;
}

export function setState(mat, state) {
  const s = Object.assign(mat.userData.state, state), u = mat.userData.uniforms;
  u.mkState.value.set(s.doneness, s.browning, s.char, s.sauce); u.mkGloss.value = s.gloss; u.mkSauceColor.value.set(s.sauceColor); u.mkBrownColor.value.set(s.browningColor);
}

// The same look as a plain material, for export (.glb keeps standard materials only): the two colour images are blended at the
// doneness into one texture, and browning, char and sauce become an even tint. Patches are lost; the overall colour is kept.
export function bakedMaterial(mat) {
  const s = mat.userData.state, rawImg = mat.userData.raw.image, ckImg = mat.userData.cooked.image, w = ckImg.width, h = ckImg.height;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const ctx = cv.getContext('2d');
  ctx.drawImage(rawImg, 0, 0, w, h); ctx.globalAlpha = Math.min(1, Math.max(0, s.doneness)); ctx.drawImage(ckImg, 0, 0, w, h); ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(cv); tex.flipY = false; tex.colorSpace = THREE.SRGBColorSpace;
  const tint = new THREE.Color(1, 1, 1).lerp(new THREE.Color(s.browningColor).multiplyScalar(1.4), 0.55 * s.browning).lerp(new THREE.Color(s.sauceColor).multiplyScalar(1.5), 0.45 * s.sauce).lerp(new THREE.Color(0.06, 0.05, 0.045), 0.6 * s.char);
  return new THREE.MeshStandardMaterial({ map: tex, color: tint, roughness: Math.min(1, 0.88 - 0.74 * s.gloss + 0.3 * s.char), metalness: 0 });
}

import * as THREE from 'three'

export const shared = {
  uDusk: { value: 0 },
  uFocus: { value: new THREE.Vector2(0, 0) },
  uIsolate: { value: 0 },
  uIsolateRadius: { value: 120 },
  uTime: { value: 0 },
  uNyu: { value: 1 },
}

const VERT_HEAD = /* glsl */ `
attribute vec3 facade;
attribute float bid;
uniform vec2 uFocus;
uniform float uIsolate;
uniform float uIsolateRadius;
uniform float uHide[4];
uniform float uSelected;
varying vec3 vFacade;
varying float vBid;
varying vec3 vObjNormal;
`

const VERT_BODY = /* glsl */ `
vec3 transformed = vec3(position);
bool hidden = false;
for (int i = 0; i < 4; i++) if (abs(bid - uHide[i]) < 0.5) hidden = true;
if (hidden) transformed.y = -2.0;
float dFocus = distance(transformed.xz, uFocus);
float sink = uIsolate * (1.0 - smoothstep(uIsolateRadius * 0.6, uIsolateRadius, dFocus)) * step(0.5, abs(bid - uSelected));
transformed.y *= mix(1.0, 0.06, sink);
vFacade = vec3(facade.x, transformed.y, facade.z);
vBid = bid;
vObjNormal = normal;
`

const FRAG_HEAD = /* glsl */ `
uniform float uDusk;
uniform float uHover;
uniform float uSelected;
uniform float uDetail;
uniform float uNyu;
varying vec3 vFacade;
varying float vBid;
varying vec3 vObjNormal;
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
`

const FRAG_COLOR = /* glsl */ `
float style = vFacade.z;
float typ = mod(style, 8.0);
float nyu = step(7.5, mod(style, 16.0)) * uNyu;
float reg = step(15.5, style);
bool roof = vObjNormal.y > 0.5;
vec3 base = vec3(0.955, 0.950, 0.938);
if (typ < 0.5) base = vec3(0.93, 0.905, 0.88);
else if (typ < 1.5) base = vec3(0.945, 0.925, 0.90);
else if (typ < 2.5) base = vec3(0.94, 0.93, 0.915);
else if (typ < 3.5) base = vec3(0.935, 0.925, 0.915);
else if (typ < 4.5) base = vec3(0.90, 0.895, 0.885);
else if (typ < 5.5) base = vec3(0.905, 0.925, 0.94);
vec3 nyuTint = vec3(0.80, 0.74, 0.95);
base = mix(base, nyuTint, nyu * 0.75);
base = mix(base, vec3(0.53, 0.38, 0.92), reg * 0.9 * uNyu);
float win = 0.0;
float glassy = typ > 4.5 && typ < 5.5 ? 1.0 : 0.0;
vec2 cellId = vec2(0.0);
if (!roof) {
  float floorH = typ < 0.5 ? 3.3 : typ < 2.5 ? 3.9 : typ < 4.5 ? 3.0 : 3.8;
  float bay = typ < 0.5 ? 2.2 : typ < 2.5 ? 2.6 : typ < 4.5 ? 3.2 : 1.6;
  float groundH = typ < 0.5 ? 1.2 : typ < 4.5 ? 4.6 : 5.0;
  float y = vFacade.y;
  vec2 cell = vec2(vFacade.x / bay, (y - groundH) / floorH);
  vec2 f = fract(cell);
  cellId = floor(cell);
  vec2 w = fwidth(cell);
  float wx = glassy > 0.5 ? 0.92 : typ > 3.5 ? 0.62 : 0.46;
  float wy = glassy > 0.5 ? 0.72 : typ > 3.5 ? 0.48 : 0.56;
  float mx = smoothstep(0.5 - wx * 0.5 - w.x, 0.5 - wx * 0.5 + w.x, f.x) * (1.0 - smoothstep(0.5 + wx * 0.5 - w.x, 0.5 + wx * 0.5 + w.x, f.x));
  float my = smoothstep(0.18 - w.y, 0.18 + w.y, f.y) * (1.0 - smoothstep(0.18 + wy - w.y, 0.18 + wy + w.y, f.y));
  float fade = 1.0 - smoothstep(0.18, 0.42, max(w.x, w.y));
  win = mx * my * fade * uDetail * step(groundH, y);
  float storefront = (1.0 - step(groundH, y)) * step(0.6, y) * step(0.5, typ) * (1.0 - step(groundH - 0.8, y));
  win = max(win, storefront * fade * uDetail * 0.8 * step(0.2, fract(vFacade.x / 5.5)));
  float ao = mix(0.74, 1.0, smoothstep(0.0, 14.0, y));
  base *= ao;
}
vec3 glassTint = mix(vec3(0.70, 0.71, 0.72), vec3(0.62, 0.67, 0.72), glassy);
base = mix(base, base * glassTint, win);
float hl = (1.0 - step(0.5, abs(vBid - uHover)));
float sel = (1.0 - step(0.5, abs(vBid - uSelected)));
base = mix(base, vec3(1.0, 0.42, 0.18), sel * 0.85);
base = mix(base, base * 0.86 + vec3(0.06, 0.03, 0.12), hl);
diffuseColor.rgb = base;
`

const FRAG_ROUGH = /* glsl */ `
roughnessFactor = mix(roughnessFactor, 0.32, win * (0.4 + glassy * 0.5));
`

const FRAG_EMISSIVE = /* glsl */ `
float lit = step(0.6, hash21(cellId + vec2(vBid * 0.137, vBid * 0.071)));
totalEmissiveRadiance += vec3(1.0, 0.66, 0.36) * win * lit * uDusk * 1.35;
totalEmissiveRadiance += vec3(1.0, 0.45, 0.2) * sel * 0.08;
`

export type CityUniforms = { uHover: { value: number }; uSelected: { value: number }; uDetail: { value: number }; uHide: { value: number[] } }

export function makeCityMaterial() {
  const local: CityUniforms = { uHover: { value: -1 }, uSelected: { value: -1 }, uDetail: { value: 1 }, uHide: { value: [-1, -1, -1, -1] } }
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88, metalness: 0 })
  material.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, local)
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_HEAD)
      .replace('#include <begin_vertex>', VERT_BODY)
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\n' + FRAG_HEAD)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + FRAG_COLOR)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n' + FRAG_ROUGH)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + FRAG_EMISSIVE)
  }
  material.customProgramCacheKey = () => 'dao-city-v1'
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  depth.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, shared, local)
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERT_HEAD)
      .replace('#include <begin_vertex>', VERT_BODY)
  }
  depth.customProgramCacheKey = () => 'dao-city-depth-v1'
  return { material, depth, local }
}

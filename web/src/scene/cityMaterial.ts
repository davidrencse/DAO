import * as THREE from 'three'

export const shared = {
  uDusk: { value: 0 },
  uFocus: { value: new THREE.Vector2(0, 0) },
  uIsolate: { value: 0 },
  uIsolateRadius: { value: 120 },
  uTime: { value: 0 },
  uNyu: { value: 1 },
  uGhost: { value: 0.86 },
}

const VERT_HEAD = /* glsl */ `
attribute vec3 facade;
attribute float bid;
uniform vec2 uFocus;
uniform float uIsolate;
uniform float uIsolateRadius;
uniform float uHide[8];
uniform float uSelected;
varying vec3 vFacade;
varying float vBid;
varying vec3 vObjNormal;
`

const VERT_BODY = /* glsl */ `
vec3 transformed = vec3(position);
bool hidden = false;
for (int i = 0; i < 8; i++) if (abs(bid - uHide[i]) < 0.5) hidden = true;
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
uniform float uGhost;
varying vec3 vFacade;
varying float vBid;
varying vec3 vObjNormal;
float hash21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
`

const FRAG_COLOR = /* glsl */ `
float style = vFacade.z;
float nyu = step(7.5, mod(style, 16.0)) * uNyu;
float reg = step(15.5, style);
float nyuAny = max(nyu, reg * uNyu);
bool roof = vObjNormal.y > 0.5;
float y = vFacade.y;
vec3 base = roof ? vec3(0.16, 0.165, 0.178) : vec3(0.11, 0.114, 0.124);
base *= mix(0.62, 1.0, smoothstep(0.0, 22.0, y));
base *= mix(0.92, 1.12, clamp(y / 180.0, 0.0, 1.0));
vec3 blue = roof ? vec3(0.12, 0.3, 0.75) : vec3(0.06, 0.18, 0.5);
base = mix(base, blue, nyuAny);
float hl = (1.0 - step(0.5, abs(vBid - uHover)));
float sel = (1.0 - step(0.5, abs(vBid - uSelected)));
base = mix(base, base + vec3(0.08, 0.1, 0.14), hl);
base = mix(base, vec3(0.42, 0.66, 1.0), sel);
diffuseColor.rgb = base;
diffuseColor.a = mix(mix(uGhost, 0.6, nyuAny), 0.78, max(sel, hl * 0.5));
float win = 0.0;
float glassy = 0.0;
vec2 cellId = vec2(0.0);
`

const FRAG_ROUGH = /* glsl */ `
roughnessFactor = 0.7;
`

const FRAG_EMISSIVE = /* glsl */ `
totalEmissiveRadiance += vec3(0.05, 0.16, 0.42) * nyuAny + vec3(0.1, 0.25, 0.6) * sel;
`

export type CityUniforms = { uHover: { value: number }; uSelected: { value: number }; uDetail: { value: number }; uHide: { value: number[] } }

export function makeCityMaterial(ghost = false, shared_local?: CityUniforms) {
  const local: CityUniforms = shared_local ?? { uHover: { value: -1 }, uSelected: { value: -1 }, uDetail: { value: 1 }, uHide: { value: [-1, -1, -1, -1, -1, -1, -1, -1] } }
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0, transparent: ghost, depthWrite: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 })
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
  material.customProgramCacheKey = () => (ghost ? 'dao-city-ghost-v1' : 'dao-city-v1')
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

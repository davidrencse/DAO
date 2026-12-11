import * as THREE from 'three'
import type { FootprintGeometry } from '../data/types'

export type Typology = 'masonry' | 'midcentury' | 'curtain'
export type Edge = { a: THREE.Vector2; b: THREE.Vector2; n: THREE.Vector2; len: number; facade: boolean; part: number }
export type Frame = { origin: THREE.Vector2; U: THREE.Vector2; V: THREE.Vector2; u0: number; u1: number; v0: number; v1: number }
export type FloorSpec = { index: number; y0: number; y1: number }
export type Part = { bin: number; height: number; rings: THREE.Vector2[][]; floors: FloorSpec[] }
export type HeroLayout = { parts: Part[]; edges: Edge[]; frame: Frame; floors: number; levelBase: number[]; height: number; typology: Typology; outline: THREE.Vector2[] }

const v2 = (x: number, z: number) => new THREE.Vector2(x, z)

function signed(r: THREE.Vector2[]) {
  let a = 0
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j].x * r[i].y - r[i].x * r[j].y
  return a / 2
}

export function pointInRing(p: THREE.Vector2, ring: THREE.Vector2[]) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j]
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

export const typologyFor = (year: number, height: number): Typology => (year && year < 1940 ? 'masonry' : year && year < 1985 && height < 120 ? 'midcentury' : 'curtain')

export function buildLayout(geo: FootprintGeometry, neighbors: THREE.Vector2[][], totalFloors: number): HeroLayout {
  const src = geo.parts ?? [{ bin: geo.bin, heightM: geo.heightM, rings: geo.rings }]
  const typology = typologyFor(geo.year, geo.heightM)
  const maxH = Math.max(...src.map((p) => p.heightM))
  const ground = typology === 'masonry' ? 4.6 : 5.2
  const top = typology === 'masonry' ? 1.1 : 0.8
  const floors = Math.max(1, totalFloors)
  const typical = floors > 1 ? (maxH - ground - top) / (floors - 1) : maxH - top
  const levelBase = Array.from({ length: floors + 1 }, (_, i) => (i === 0 ? 0 : ground + (i - 1) * typical))
  const parts: Part[] = src.map((p) => {
    const rings = p.rings[0].map((ring, ri) => {
      const pts: THREE.Vector2[] = []
      for (let i = 0; i < ring.length; i += 2) pts.push(v2(ring[i] / 10, ring[i + 1] / 10))
      const s = signed(pts)
      return (ri === 0 ? s < 0 : s > 0) ? pts.reverse() : pts
    })
    const n = Math.max(1, Math.min(floors, Math.round(floors * (p.heightM / maxH))))
    const fl = Array.from({ length: n }, (_, i) => ({ index: i, y0: levelBase[i], y1: i === n - 1 ? p.heightM : levelBase[i + 1] }))
    return { bin: p.bin, height: p.heightM, rings, floors: fl }
  })
  const edges: Edge[] = []
  parts.forEach((part, pi) => {
    for (const ring of part.rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i], b = ring[(i + 1) % ring.length]
        const d = b.clone().sub(a)
        const len = d.length()
        if (len < 0.5) continue
        const n = v2(d.y, -d.x).normalize()
        const shared = parts.some((q, qi) => qi !== pi && q.rings.some((r) => r.some((p0, k) => {
          const p1 = r[(k + 1) % r.length]
          return (p0.distanceTo(b) < 0.8 && p1.distanceTo(a) < 0.8) || (p0.distanceTo(a) < 0.8 && p1.distanceTo(b) < 0.8)
        })))
        if (shared) continue
        let blocked = 0
        for (const t of [0.2, 0.5, 0.8]) {
          const probe = a.clone().lerp(b, t).addScaledVector(n, 1.4)
          if (neighbors.some((r) => pointInRing(probe, r))) blocked++
        }
        edges.push({ a, b, n, len, facade: len > 2.5 && blocked < 2, part: pi })
      }
    }
  })
  const main = parts.reduce((m, p) => (Math.abs(signed(p.rings[0])) > Math.abs(signed(m.rings[0])) ? p : m), parts[0])
  const facades = edges.filter((e) => e.facade).sort((x, y) => y.len - x.len)
  const e1 = facades[0] ?? [...edges].sort((x, y) => y.len - x.len)[0]
  const U = e1.b.clone().sub(e1.a).normalize()
  const V = e1.n.clone().negate()
  const all = parts.flatMap((p) => p.rings[0])
  const us = all.map((p) => p.clone().sub(e1.a).dot(U)), vs = all.map((p) => p.clone().sub(e1.a).dot(V))
  const frame: Frame = { origin: e1.a.clone(), U, V, u0: Math.min(...us), u1: Math.max(...us), v0: Math.min(...vs), v1: Math.max(...vs) }
  return { parts, edges, frame, floors, levelBase, height: maxH, typology, outline: main.rings[0] }
}

export const frameToWorld = (f: { origin: THREE.Vector2; U: THREE.Vector2; V: THREE.Vector2 }, u: number, v: number) => f.origin.clone().addScaledVector(f.U, u).addScaledVector(f.V, v)

type Box = { pos: THREE.Vector3; size: THREE.Vector3; yaw: number }
export type FacadeSet = { frame: Box[]; infill: Box[]; glass: Box[]; wall: Box[]; trim: Box[] }

export function facadeBoxes(layout: HeroLayout, floor: number): FacadeSet {
  const out: FacadeSet = { frame: [], infill: [], glass: [], wall: [], trim: [] }
  const t = layout.typology
  for (const e of layout.edges) {
    const part = layout.parts[e.part]
    const f = part.floors[floor]
    if (!f) continue
    const fh = f.y1 - f.y0
    const dir = e.b.clone().sub(e.a).normalize()
    const yaw = Math.atan2(-dir.y, dir.x)
    const push = (list: Box[], s: number, width: number, y: number, h: number, depth: number, off: number) => {
      const p = e.a.clone().addScaledVector(dir, s).addScaledVector(e.n, off)
      list.push({ pos: new THREE.Vector3(p.x, y, p.y), size: new THREE.Vector3(Math.max(0.01, width), Math.max(0.01, h), depth), yaw })
    }
    if (!e.facade) { push(out.wall, e.len / 2, e.len, f.y0 + fh / 2, fh, 0.45, -0.22); continue }
    const ground = floor === 0
    const last = floor === part.floors.length - 1
    if (t === 'masonry') {
      const bays = Math.max(1, Math.round(e.len / (ground ? 4.6 : 2.9)))
      const bw = e.len / bays, pw = ground ? 0.9 : 0.7
      for (let i = 0; i <= bays; i++) push(out.frame, Math.min(e.len - pw / 2, Math.max(pw / 2, i * bw)), pw, f.y0 + fh / 2, fh, ground ? 0.8 : 0.62, ground ? 0.1 : 0.04)
      for (let i = 0; i < bays; i++) {
        const s = (i + 0.5) * bw, w = bw - pw, sill = ground ? 0.45 : 0.95, head = ground ? 0.7 : last ? 1.4 : 0.55, gh = fh - sill - head
        push(out.infill, s, w, f.y0 + sill / 2, sill, 0.5, -0.05)
        push(out.infill, s, w, f.y1 - head / 2, head, 0.5, -0.05)
        push(out.glass, s, w, f.y0 + sill + gh / 2, gh, 0.1, -0.25)
        if (!ground) push(out.trim, s, w + 0.25, f.y0 + sill - 0.06, 0.12, 0.42, 0.1)
      }
      if (ground) push(out.trim, e.len / 2, e.len + 0.4, f.y1 - 0.25, 0.5, 1.0, 0.25)
      if (last) { push(out.trim, e.len / 2, e.len + 0.8, f.y1 - 0.45, 0.9, 1.4, 0.45); push(out.trim, e.len / 2, e.len + 1.0, f.y1 - 0.08, 0.18, 1.8, 0.6) }
    } else if (t === 'midcentury') {
      const band = ground ? 0.6 : 1.05
      push(out.infill, e.len / 2, e.len, f.y0 + band / 2, band, 0.5, 0.02)
      push(out.glass, e.len / 2, e.len - 0.2, f.y0 + band + (fh - band - 0.15) / 2, fh - band - 0.15, 0.1, -0.2)
      const mull = Math.max(1, Math.round(e.len / 1.5))
      for (let i = 0; i <= mull; i++) push(out.frame, Math.min(e.len - 0.06, Math.max(0.06, (i * e.len) / mull)), 0.12, f.y0 + band + (fh - band) / 2, fh - band, 0.3, -0.1)
      if (last) push(out.trim, e.len / 2, e.len + 0.3, f.y1 + 0.5, 1.0, 0.6, 0.1)
    } else {
      push(out.glass, e.len / 2, e.len - 0.1, f.y0 + fh / 2, fh - 0.1, 0.08, -0.05)
      push(out.trim, e.len / 2, e.len, f.y0 + 0.2, 0.4, 0.3, 0.06)
      const mull = Math.max(1, Math.round(e.len / 1.5))
      for (let i = 0; i <= mull; i++) push(out.frame, Math.min(e.len - 0.04, Math.max(0.04, (i * e.len) / mull)), 0.08, f.y0 + fh / 2, fh, 0.25, 0.08)
      if (last) push(out.trim, e.len / 2, e.len + 0.1, f.y1 + 0.6, 1.2, 0.3, 0.05)
    }
  }
  return out
}

export function toInstanced(list: Box[], material: THREE.Material, geo: THREE.BufferGeometry) {
  const mesh = new THREE.InstancedMesh(geo, material, Math.max(1, list.length))
  const q = new THREE.Quaternion(), m = new THREE.Matrix4(), e = new THREE.Euler()
  list.forEach((b, i) => { q.setFromEuler(e.set(0, b.yaw, 0)); m.compose(b.pos, q, b.size); mesh.setMatrixAt(i, m) })
  mesh.count = list.length
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

export function slabGeometry(rings: THREE.Vector2[][], thickness: number) {
  const shape = new THREE.Shape(rings[0].map((p) => new THREE.Vector2(p.x, -p.y)))
  for (const h of rings.slice(1)) shape.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p.x, -p.y))))
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false })
  g.rotateX(-Math.PI / 2)
  return g
}

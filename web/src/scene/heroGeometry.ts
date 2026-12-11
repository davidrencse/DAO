import * as THREE from 'three'
import type { FootprintGeometry } from '../data/types'
import type { StreetData } from '../data/cityData'

export type Edge = { a: THREE.Vector2; b: THREE.Vector2; n: THREE.Vector2; len: number; street: boolean; part: number }
export type Frame = { origin: THREE.Vector2; U: THREE.Vector2; V: THREE.Vector2 }
export type FloorSpec = { index: number; y0: number; y1: number }
export type Part = { bin: number; height: number; rings: THREE.Vector2[][]; floors: FloorSpec[] }

export type HeroLayout = { parts: Part[]; edges: Edge[]; frame: Frame; floors: number; levelBase: number[]; height: number; entrance: THREE.Vector2 }

const v2 = (x: number, z: number) => new THREE.Vector2(x, z)

function signed(r: THREE.Vector2[]) {
  let a = 0
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j].x * r[i].y - r[i].x * r[j].y
  return a / 2
}

function distToStreets(p: THREE.Vector2, streets: StreetData['s']) {
  let best = Infinity
  for (const s of streets) {
    for (let i = 0; i < s.p.length / 2 - 1; i++) {
      const ax = s.p[i * 2] / 10, az = s.p[i * 2 + 1] / 10, bx = s.p[i * 2 + 2] / 10, bz = s.p[i * 2 + 3] / 10
      const dx = bx - ax, dz = bz - az
      const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - az) * dz) / (dx * dx + dz * dz || 1)))
      const d = Math.hypot(p.x - ax - t * dx, p.y - az - t * dz) - s.w / 2
      if (d < best) best = d
    }
  }
  return best
}

export function buildLayout(geo: FootprintGeometry & { parts?: { bin: number; heightM: number; rings: number[][][] }[] }, streetData: StreetData, totalFloors: number): HeroLayout {
  const srcParts = geo.parts ?? [{ bin: geo.bin, heightM: geo.heightM, rings: geo.rings }]
  const [cx, cz] = geo.centroid
  const near = streetData.s.filter((s) => s.t !== 3 && Math.hypot(s.p[0] / 10 - cx, s.p[1] / 10 - cz) < 260)
  const maxH = Math.max(...srcParts.map((p) => p.heightM))
  const ground = 4.6, cornice = 1.1
  const typical = (maxH - ground - cornice) / (totalFloors - 1)
  const levelBase = Array.from({ length: totalFloors + 1 }, (_, i) => (i === 0 ? 0 : ground + (i - 1) * typical))
  const parts: Part[] = srcParts.map((p) => {
    const rings = p.rings[0].map((ring, ri) => {
      const pts: THREE.Vector2[] = []
      for (let i = 0; i < ring.length; i += 2) pts.push(v2(ring[i] / 10, ring[i + 1] / 10))
      const s = signed(pts)
      return (ri === 0 ? s < 0 : s > 0) ? pts.reverse() : pts
    })
    const scale = (p.heightM - cornice) / (maxH - cornice)
    const floors = Array.from({ length: totalFloors }, (_, i) => ({ index: i, y0: levelBase[i] * (i ? scale : 1), y1: i === totalFloors - 1 ? p.heightM : levelBase[i + 1] * scale }))
    return { bin: p.bin, height: p.heightM, rings, floors }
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
        const mid = a.clone().add(b).multiplyScalar(0.5)
        const street = len > 3 && distToStreets(mid.clone().addScaledVector(n, 2), near) < 9
        edges.push({ a, b, n, len, street, part: pi })
      }
    }
  })
  const streetEdges = edges.filter((e) => e.street).sort((x, y) => y.len - x.len)
  const e1 = streetEdges[0] ?? edges.sort((x, y) => y.len - x.len)[0]
  let origin = e1.a, U = e1.b.clone().sub(e1.a).normalize()
  let V = e1.n.clone().negate()
  for (const e2 of streetEdges.slice(1)) {
    const dir = e2.b.clone().sub(e2.a).normalize()
    if (Math.abs(dir.dot(U)) > 0.3) continue
    const shareA = [e2.a, e2.b].find((p) => p.distanceTo(e1.a) < 0.8)
    const shareB = [e2.a, e2.b].find((p) => p.distanceTo(e1.b) < 0.8)
    if (shareA) { origin = e1.a; U = e1.b.clone().sub(e1.a).normalize() }
    else if (shareB) { origin = e1.b; U = e1.a.clone().sub(e1.b).normalize() }
    else continue
    V = e1.n.clone().negate()
    break
  }
  const entrance = origin.clone().addScaledVector(U, 15)
  return { parts, edges, frame: { origin, U, V }, floors: totalFloors, levelBase, height: maxH, entrance }
}

export const frameToWorld = (f: Frame, u: number, v: number) => f.origin.clone().addScaledVector(f.U, u).addScaledVector(f.V, v)

type Box = { pos: THREE.Vector3; size: THREE.Vector3; yaw: number }

export function facadeBoxes(layout: HeroLayout, floor: number) {
  const piers: Box[] = [], stone: Box[] = [], glass: Box[] = [], brickWall: Box[] = [], trim: Box[] = []
  for (const e of layout.edges) {
    const part = layout.parts[e.part]
    const f = part.floors[floor]
    if (!f) continue
    const fh = f.y1 - f.y0
    const dir = e.b.clone().sub(e.a).normalize()
    const yaw = Math.atan2(-dir.y, dir.x)
    const at = (s: number, out: number) => e.a.clone().addScaledVector(dir, s).addScaledVector(e.n, out)
    const push = (list: Box[], s: number, width: number, y: number, h: number, depth: number, out: number) => {
      const p = at(s, out)
      list.push({ pos: new THREE.Vector3(p.x, y, p.y), size: new THREE.Vector3(width, h, depth), yaw })
    }
    if (!e.street) {
      push(brickWall, e.len / 2, e.len, f.y0 + fh / 2, fh, 0.45, -0.22)
      continue
    }
    const ground = floor === 0
    const top = floor === part.floors.length - 1
    const bays = Math.max(1, Math.round(e.len / (ground ? 4.6 : 2.9)))
    const bw = e.len / bays
    const pw = ground ? 0.9 : 0.7
    for (let i = 0; i <= bays; i++) {
      const s = Math.min(e.len - pw / 2, Math.max(pw / 2, i * bw))
      push(ground ? stone : piers, s, pw, f.y0 + fh / 2, fh, ground ? 0.8 : 0.62, ground ? 0.1 : 0.04)
    }
    for (let i = 0; i < bays; i++) {
      const s = (i + 0.5) * bw, wW = bw - pw
      const sill = ground ? 0.45 : 0.95
      const head = ground ? 0.7 : top ? 1.5 : 0.55
      const gh = fh - sill - head
      push(ground ? stone : piers, s, wW, f.y0 + sill / 2, sill, 0.5, -0.05)
      push(ground ? stone : piers, s, wW, f.y1 - head / 2, head, 0.5, -0.05)
      push(glass, s, wW, f.y0 + sill + gh / 2, gh, 0.12, -0.25)
      if (!ground) push(trim, s, wW + 0.25, f.y0 + sill - 0.06, 0.12, 0.42, 0.1)
      if (!ground && gh > 1.6) push(trim, s, 0.08, f.y0 + sill + gh / 2, gh, 0.2, -0.16)
    }
    if (ground) push(trim, e.len / 2, e.len + 0.4, f.y1 - 0.25, 0.5, 1.0, 0.25)
    if (top) {
      push(trim, e.len / 2, e.len + 0.8, f.y1 - 0.45, 0.9, 1.4, 0.45)
      push(trim, e.len / 2, e.len + 1.0, f.y1 - 0.08, 0.18, 1.8, 0.6)
    }
  }
  return { piers, stone, glass, brickWall, trim }
}

export function toInstanced(list: Box[], material: THREE.Material) {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, Math.max(1, list.length))
  const q = new THREE.Quaternion(), m = new THREE.Matrix4()
  list.forEach((b, i) => {
    q.setFromEuler(new THREE.Euler(0, b.yaw, 0))
    m.compose(b.pos, q, b.size)
    mesh.setMatrixAt(i, m)
  })
  mesh.count = list.length
  mesh.castShadow = true
  mesh.receiveShadow = true
  return mesh
}

export function slabGeometry(rings: THREE.Vector2[][], thickness: number) {
  const shape = new THREE.Shape(rings[0].map((p) => new THREE.Vector2(p.x, -p.y)))
  for (const h of rings.slice(1)) shape.holes.push(new THREE.Path(h.map((p) => new THREE.Vector2(p.x, -p.y))))
  const g = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false })
  g.rotateX(-Math.PI / 2)
  return g
}

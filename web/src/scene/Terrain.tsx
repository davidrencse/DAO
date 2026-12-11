import { useEffect, useMemo, useState } from 'react'
import * as THREE from 'three'
import earcut from 'earcut'
import { useStore } from '../state/store'

import { loadLand, loadStreets, type LandData, type StreetData } from '../data/cityData'

export const WATER_Y = -3.2
const PLINTH_DEPTH = 90

function polygons(list: { r: number[][] }[], y: number, walls?: { bottom: number }) {
  const pos: number[] = [], nor: number[] = [], idx: number[] = []
  for (const poly of list) {
    const flat: number[] = [], holes: number[] = []
    poly.r.forEach((ring, ri) => {
      if (ri) holes.push(flat.length / 2)
      for (let i = 0; i < ring.length; i++) flat.push(ring[i] / 10)
    })
    const base = pos.length / 3
    for (let i = 0; i < flat.length; i += 2) { pos.push(flat[i], y, flat[i + 1]); nor.push(0, 1, 0) }
    const tris = earcut(flat, holes, 2)
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t], b = tris[t + 1], c = tris[t + 2]
      const cross = (flat[b * 2 + 1] - flat[a * 2 + 1]) * (flat[c * 2] - flat[a * 2]) - (flat[b * 2] - flat[a * 2]) * (flat[c * 2 + 1] - flat[a * 2 + 1])
      if (cross > 0) idx.push(base + a, base + b, base + c)
      else idx.push(base + a, base + c, base + b)
    }
    if (walls) {
      for (const ring of poly.r) {
        const n = ring.length / 2
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n
          const ax = ring[i * 2] / 10, az = ring[i * 2 + 1] / 10, bx = ring[j * 2] / 10, bz = ring[j * 2 + 1] / 10
          const len = Math.hypot(bx - ax, bz - az) || 1
          const b0 = pos.length / 3
          pos.push(ax, y, az, bx, y, bz, bx, walls.bottom, bz, ax, walls.bottom, az)
          for (let k = 0; k < 4; k++) nor.push((bz - az) / len, 0, -(bx - ax) / len)
          idx.push(b0, b0 + 1, b0 + 2, b0, b0 + 2, b0 + 3, b0, b0 + 2, b0 + 1, b0, b0 + 3, b0 + 2)
        }
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3))
  g.setIndex(idx)
  return g
}

function ribbons(list: StreetData['s'], baseY: number, deck = 0) {
  const pos: number[] = [], idx: number[] = []
  for (const s of list) {
    const n = s.p.length / 2
    const half = s.w / 2
    for (let i = 0; i < n - 1; i++) {
      const ax = s.p[i * 2] / 10, az = s.p[i * 2 + 1] / 10, bx = s.p[i * 2 + 2] / 10, bz = s.p[i * 2 + 3] / 10
      const ay = baseY + (s.y ? s.y[i] / 10 : 0), by = baseY + (s.y ? s.y[i + 1] / 10 : 0)
      const len = Math.hypot(bx - ax, bz - az) || 1
      const ox = (-(bz - az) / len) * half, oz = ((bx - ax) / len) * half
      const ext = Math.min(half, 3) / len
      const sx = ax - (bx - ax) * ext, sz = az - (bz - az) * ext, ex = bx + (bx - ax) * ext, ez = bz + (bz - az) * ext
      const b0 = pos.length / 3
      pos.push(sx + ox, ay, sz + oz, sx - ox, ay, sz - oz, ex - ox, by, ez - oz, ex + ox, by, ez + oz)
      idx.push(b0, b0 + 2, b0 + 1, b0, b0 + 3, b0 + 2)
      if (deck) {
        const d0 = pos.length / 3
        pos.push(sx + ox, ay, sz + oz, ex + ox, by, ez + oz, ex + ox, by - deck, ez + oz, sx + ox, ay - deck, sz + oz)
        pos.push(sx - ox, ay, sz - oz, ex - ox, by, ez - oz, ex - ox, by - deck, ez - oz, sx - ox, ay - deck, sz - oz)
        pos.push(sx + ox, ay - deck, sz + oz, ex + ox, by - deck, ez + oz, ex - ox, by - deck, ez - oz, sx - ox, ay - deck, sz - oz)
        for (const o of [0, 4, 8]) idx.push(d0 + o, d0 + o + 1, d0 + o + 2, d0 + o, d0 + o + 2, d0 + o + 3, d0 + o, d0 + o + 2, d0 + o + 1, d0 + o, d0 + o + 3, d0 + o + 2)
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

function bridgeStructures(towers: StreetData['towers']) {
  const legs: THREE.Matrix4[] = []
  const cables: number[] = []
  for (const t of towers) {
    const a = new THREE.Vector3(t.a[0] / 10, 0, t.a[1] / 10), b = new THREE.Vector3(t.b[0] / 10, 0, t.b[1] / 10)
    const dir = b.clone().sub(a).normalize()
    const side = new THREE.Vector3(-dir.z, 0, dir.x)
    const yaw = Math.atan2(dir.x, dir.z)
    const masonry = t.name.startsWith('Brooklyn')
    const legW = masonry ? 9 : 4, legD = masonry ? 14 : 5, spread = masonry ? 12 : 13
    for (const p of [a, b]) {
      for (const s of [-1, 1]) {
        const c = p.clone().addScaledVector(side, s * spread)
        legs.push(new THREE.Matrix4().compose(new THREE.Vector3(c.x, (t.h + WATER_Y) / 2, c.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)), new THREE.Vector3(legW, t.h - WATER_Y, legD)))
      }
      for (const y of masonry ? [t.h - 6] : [t.h - 3, t.deck + 12, t.deck - 4]) {
        legs.push(new THREE.Matrix4().compose(new THREE.Vector3(p.x, y, p.z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0)), new THREE.Vector3(spread * 2 + legW, masonry ? 12 : 3, legD * 0.8)))
      }
    }
    const span = a.distanceTo(b)
    for (const s of [-1, 1]) {
      const offset = side.clone().multiplyScalar(s * spread)
      const top = t.h - 1
      const seg = (p0: THREE.Vector3, p1: THREE.Vector3, h0: number, h1: number, sag: number) => {
        const steps = 32
        for (let i = 0; i < steps; i++) {
          for (const k of [i, i + 1]) {
            const f = k / steps
            const p = p0.clone().lerp(p1, f).add(offset)
            const y = h0 + (h1 - h0) * f - sag * 4 * f * (1 - f)
            cables.push(p.x, y, p.z)
          }
        }
      }
      seg(a, b, top, top, top - t.deck - 2)
      const ext = Math.min(320, span * 0.62)
      seg(a.clone().addScaledVector(dir, -ext), a, t.deck, top, (top - t.deck) * 0.18)
      seg(b, b.clone().addScaledVector(dir, ext), top, t.deck, (top - t.deck) * 0.18)
    }
  }
  const lines = new THREE.BufferGeometry()
  lines.setAttribute('position', new THREE.Float32BufferAttribute(cables, 3))
  return { legs, lines }
}

export default function Terrain() {
  const meta = useStore((s) => s.meta)
  const dusk = useStore((s) => s.dusk)
  const [land, setLand] = useState<LandData | null>(null)
  const [streets, setStreets] = useState<StreetData | null>(null)
  useEffect(() => {
    loadLand().then(setLand)
    loadStreets().then(setStreets)
  }, [])

  const geos = useMemo(() => {
    if (!land || !streets) return null
    return {
      land: polygons(land.land, 0, { bottom: WATER_Y - 0.2 }),
      parks: polygons(land.parks, 0.12),
      streets: ribbons(streets.s.filter((s) => s.t !== 3 && s.t !== 6 && s.t !== 7), 0.06),
      paths: ribbons(streets.s.filter((s) => s.t === 6 || s.t === 7).map((s) => ({ ...s, w: 1.6 })), 0.16),
      bridges: ribbons(streets.s.filter((s) => s.t === 3), 0.3, 1.8),
      structures: bridgeStructures(streets.towers),
    }
  }, [land, streets])

  useEffect(() => () => { if (geos) Object.values(geos).forEach((g) => g instanceof THREE.BufferGeometry && g.dispose()) }, [geos])

  const legsMesh = useMemo(() => {
    if (!geos) return null
    const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#d9d4cc', roughness: 0.9 }), geos.structures.legs.length)
    geos.structures.legs.forEach((mat, i) => m.setMatrixAt(i, mat))
    m.castShadow = true
    m.receiveShadow = true
    return m
  }, [geos])

  if (!meta) return null
  const { rect } = meta
  const w = rect.maxX - rect.minX, d = rect.maxZ - rect.minZ
  const cx = (rect.minX + rect.maxX) / 2, cz = (rect.minZ + rect.maxZ) / 2

  return (
    <group>
      <mesh position={[cx, WATER_Y - PLINTH_DEPTH / 2 - 0.05, cz]} receiveShadow>
        <boxGeometry args={[w, PLINTH_DEPTH, d]} />
        <meshStandardMaterial color={dusk ? '#1d2228' : '#2b3036'} roughness={0.7} />
      </mesh>
      <mesh position={[cx, WATER_Y, cz]} rotation-x={-Math.PI / 2} receiveShadow>
        <planeGeometry args={[w, d]} />
        <meshStandardMaterial color={dusk ? '#2c3a4a' : '#5d7088'} roughness={0.55} metalness={0.05} />
      </mesh>
      {geos && (
        <>
          <mesh geometry={geos.land} receiveShadow>
            <meshStandardMaterial color={dusk ? '#9a9890' : '#e3e1db'} roughness={0.95} />
          </mesh>
          <mesh geometry={geos.parks} receiveShadow>
            <meshStandardMaterial color={dusk ? '#7f8a74' : '#cdd5c0'} roughness={1} polygonOffset polygonOffsetFactor={-2} />
          </mesh>
          <mesh geometry={geos.streets} receiveShadow>
            <meshStandardMaterial color={dusk ? '#b4b1a8' : '#f2f1ed'} roughness={0.95} polygonOffset polygonOffsetFactor={-1} />
          </mesh>
          <mesh geometry={geos.paths} receiveShadow>
            <meshStandardMaterial color={dusk ? '#a9b19f' : '#e6eadf'} roughness={1} polygonOffset polygonOffsetFactor={-3} />
          </mesh>
          <mesh geometry={geos.bridges} castShadow receiveShadow>
            <meshStandardMaterial color="#e8e5df" roughness={0.85} side={THREE.DoubleSide} />
          </mesh>
          {legsMesh && <primitive object={legsMesh} />}
          <lineSegments geometry={geos.structures.lines}>
            <lineBasicMaterial color={dusk ? '#c9c2b4' : '#6d6a66'} transparent opacity={0.8} />
          </lineSegments>
        </>
      )}
    </group>
  )
}

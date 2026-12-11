import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Line } from '@react-three/drei'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { CAMPUS_VIEWS, toLocal, type CampusKey } from '../geo'
import type { Registry } from '../data/registry'
import { getForecast } from '../data/api'
import type { Building, Forecast } from '../data/types'

function hull(points: [number, number][]) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower: [number, number][] = [], upper: [number, number][] = []
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q) }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q) }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

function inflate(poly: [number, number][], by: number) {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length, cz = poly.reduce((s, p) => s + p[1], 0) / poly.length
  return poly.map(([x, z]) => { const d = Math.hypot(x - cx, z - cz) || 1; return [x + ((x - cx) / d) * by, z + ((z - cz) / d) * by] as [number, number] })
}

export function campusRegions(registry: Registry) {
  const groups: Record<string, [number, number][]> = { manhattan: [], brooklyn: [] }
  for (const l of registry.lots) {
    if (l.borough !== 'MN' && l.borough !== 'BK') continue
    const [x, z] = toLocal(l.lat, l.lon)
    const key = l.borough === 'MN' ? 'manhattan' : 'brooklyn'
    const c = CAMPUS_VIEWS[key].target
    if (Math.hypot(x - c[0], z - c[1]) > (key === 'manhattan' ? 900 : 500)) continue
    groups[key].push([x, z])
  }
  for (const b of registry.buildings) groups[b.campus].push([b.x, b.z])
  return Object.entries(groups).filter(([, pts]) => pts.length >= 3).map(([k, pts]) => {
    const h = inflate(hull(pts), 45)
    const north = h.reduce((m, p) => (p[1] < m[1] ? p : m), h[0])
    return { key: k as CampusKey, hull: h, north }
  })
}

export function CampusRegions() {
  const registry = useStore((s) => s.registry)
  const level = useStore((s) => s.level)
  const regions = useMemo(() => {
    if (!registry) return []
    return campusRegions(registry).map((r) => {
      const shape = new THREE.Shape(r.hull.map(([x, z]) => new THREE.Vector2(x, -z)))
      const geo = new THREE.ShapeGeometry(shape)
      geo.rotateX(-Math.PI / 2)
      return { key: r.key, geo, line: [...r.hull, r.hull[0]].map(([x, z]) => new THREE.Vector3(x, 0.6, z)) }
    })
  }, [registry])
  return (
    <group>
      {regions.map((r) => (
        <group key={r.key}>
          <mesh geometry={r.geo} position-y={0.35} renderOrder={2}>
            <meshBasicMaterial color="#7b5cf0" transparent opacity={level === 'city' ? 0.09 : 0.04} depthWrite={false} />
          </mesh>
          <Line points={r.line} color="#6a46e8" lineWidth={1.6} dashed dashSize={14} gapSize={9} transparent opacity={0.8} depthTest={false} renderOrder={5} />
        </group>
      ))}
    </group>
  )
}

const occColor = (v: number) => (v < 0.4 ? '#7fa28a' : v < 0.65 ? '#e0a63d' : '#ff5a1f')

export const useForecasts = () => useStore((s) => s.forecasts)

export function Markers() {
  const registry = useStore((s) => s.registry)
  const level = useStore((s) => s.level)
  const layers = useStore((s) => s.layers)
  const selectedId = useStore((s) => s.selectedId)
  const forecasts = useForecasts()
  if (!registry) return null
  return (
    <group>
      {registry.buildings.filter((b) => !b.parent).map((b) => {
        const h = b.geometry?.heightM ?? 20
        const f = forecasts[b.id]
        const occ = f?.mean != null && f.unit === 'fraction' ? f.mean : null
        return (
          <group key={b.id} position={[b.x, 0, b.z]}>
            {layers.congestion && level !== 'city' && occ != null && selectedId !== b.id && <CongestionRing value={occ} radius={Math.max(16, Math.sqrt(h) * 4)} />}
            {level === 'city' && <CityDot building={b} />}
          </group>
        )
      })}
    </group>
  )
}

function CityDot({ building }: { building: Building }) {
  const ref = useRef<THREE.Mesh>(null!)
  useFrame(({ clock }) => {
    const s = 1 + Math.sin(clock.elapsedTime * 1.6 + building.x * 0.01) * 0.08
    ref.current.scale.setScalar(s)
  })
  return (
    <mesh ref={ref} position-y={(building.geometry?.heightM ?? 20) + 30} onClick={(e) => { e.stopPropagation(); useStore.getState().select(building.id) }}>
      <sphereGeometry args={[11, 16, 12]} />
      <meshBasicMaterial color="#6a46e8" />
    </mesh>
  )
}

function CongestionRing({ value, radius }: { value: number; radius: number }) {
  return (
    <mesh rotation-x={-Math.PI / 2} position-y={0.5} renderOrder={3}>
      <ringGeometry args={[radius, radius + 2.2 + value * 4, 48, 1, 0, Math.PI * 2 * Math.max(0.08, value)]} />
      <meshBasicMaterial color={occColor(value)} transparent opacity={0.85} depthWrite={false} />
    </mesh>
  )
}

export function DayRouteLayer() {
  const dayRoute = useStore((s) => s.dayRoute)
  const visible = useStore((s) => s.layers.routes)
  const level = useStore((s) => s.level)
  const registry = useStore((s) => s.registry)
  const flow = useRef<{ material: { dashOffset: number } }[]>([])
  useFrame((_, dt) => { if (!useStore.getState().reducedMotion) flow.current.forEach((l) => { if (l?.material) l.material.dashOffset -= dt * 18 }) })
  if (!dayRoute || !visible || !registry) return null
  const overlay = level !== 'building'
  return (
    <group>
      {dayRoute.legs.map((leg, i) => {
        if (leg.route.points.length < 2) return null
        const active = dayRoute.activeLeg === i
        const pts = leg.route.points.map(([x, y, z]) => new THREE.Vector3(x, y + 2.2, z))
        return (
          <group key={i}>
            <Line points={pts} color={active ? '#ff5a1f' : '#ff5a1f'} lineWidth={active ? 5 : 3} transparent opacity={dayRoute.activeLeg == null || active ? 0.95 : 0.3} depthTest={!overlay} renderOrder={10} />
            {active && <Line ref={(l) => { flow.current[i] = l as never }} points={pts} color="#fff3ea" lineWidth={2} dashed dashSize={6} gapSize={22} depthTest={!overlay} renderOrder={11} />}
          </group>
        )
      })}
    </group>
  )
}

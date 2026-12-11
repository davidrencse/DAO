import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html, Line } from '@react-three/drei'
import * as THREE from 'three'
import { useStore } from '../state/store'
import { toLocal } from '../geo'
import { getForecast } from '../data/api'
import { openStatus } from '../data/hours'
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

export function CampusRegions() {
  const registry = useStore((s) => s.registry)
  const level = useStore((s) => s.level)
  const regions = useMemo(() => {
    if (!registry) return []
    const groups: Record<string, [number, number][]> = { manhattan: [], brooklyn: [] }
    for (const l of registry.lots) {
      if (l.borough !== 'MN' && l.borough !== 'BK') continue
      const [x, z] = toLocal(l.lat, l.lon)
      if (l.borough === 'MN' && z < -2600) continue
      if (l.borough === 'MN' && (x > 900 || z < -2300)) continue
      if (l.borough === 'BK' && (x > 900 || z < 1700 || z > 2400)) continue
      groups[l.borough === 'MN' ? 'manhattan' : 'brooklyn'].push([x, z])
    }
    for (const b of registry.buildings) groups[b.campus].push([b.x, b.z])
    return Object.entries(groups).filter(([, pts]) => pts.length >= 3).map(([k, pts]) => {
      const h = inflate(hull(pts), 45)
      const shape = new THREE.Shape(h.map(([x, z]) => new THREE.Vector2(x, -z)))
      const geo = new THREE.ShapeGeometry(shape)
      geo.rotateX(-Math.PI / 2)
      const c = h.reduce((s, p) => [s[0] + p[0] / h.length, s[1] + p[1] / h.length], [0, 0])
      const north = h.reduce((m, p) => (p[1] < m[1] ? p : m), h[0])
      return { key: k, geo, line: [...h, h[0]].map(([x, z]) => new THREE.Vector3(x, 0.6, z)), c, north }
    })
  }, [registry])
  return (
    <group>
      {regions.map((r) => (
        <group key={r.key}>
          <mesh geometry={r.geo} position-y={0.35} renderOrder={2}>
            <meshBasicMaterial color="#7b5cf0" transparent opacity={level === 'city' ? 0.09 : 0.04} depthWrite={false} />
          </mesh>
          <Line points={r.line} color="#6a46e8" lineWidth={1.4} dashed dashSize={14} gapSize={9} transparent opacity={0.7} />
          {level === 'city' && (
            <Html position={[r.north[0], 120, r.north[1] - 40]} center zIndexRange={[30, 0]}>
              <button className="campus-tag" onClick={() => { const s = useStore.getState(); s.set({ campus: r.key as 'manhattan' | 'brooklyn', level: 'campus' }); s.fly({ kind: 'campus', campus: r.key as 'manhattan' | 'brooklyn' }) }}>
                <span className="campus-tag__idx">{r.key === 'manhattan' ? 'A' : 'B'}</span>
                <span>{r.key === 'manhattan' ? 'Washington Square' : 'Downtown Brooklyn'}</span>
              </button>
            </Html>
          )}
        </group>
      ))}
    </group>
  )
}

const occColor = (v: number) => (v < 0.4 ? '#7fa28a' : v < 0.65 ? '#e0a63d' : '#ff5a1f')

export function useForecasts() {
  const registry = useStore((s) => s.registry)
  const now = useStore((s) => s.now)
  const [map, setMap] = useState<Record<string, Forecast>>({})
  useEffect(() => {
    if (!registry) return
    const ids = registry.buildings.filter((b) => b.facilityId && !b.contains)
    Promise.all(ids.map(async (b) => [b.id, (await getForecast(b.facilityId!, now, b.category === 'dining' ? 'dining_wait' : undefined)).data] as const)).then((pairs) => setMap(Object.fromEntries(pairs)))
  }, [registry, now])
  return map
}

export function Markers() {
  const registry = useStore((s) => s.registry)
  const level = useStore((s) => s.level)
  const layers = useStore((s) => s.layers)
  const selectedId = useStore((s) => s.selectedId)
  const hoveredId = useStore((s) => s.hoveredId)
  const now = useStore((s) => s.now)
  const forecasts = useForecasts()
  if (!registry) return null
  const visible = registry.buildings.filter((b) => !b.parent)
  return (
    <group>
      {visible.map((b, i) => {
        const h = b.geometry?.heightM ?? 20
        const status = openStatus(b.hoursKey, now)
        const f = forecasts[b.id]
        const occ = f?.mean != null && f.unit === 'fraction' ? f.mean : null
        const wait = f?.mean != null && f.unit === 'minutes' ? f.mean : null
        const isSel = selectedId === b.id
        const show = layers.labels && (level !== 'city' || isSel) && !(isSel && level === 'building')
        return (
          <group key={b.id} position={[b.x, 0, b.z]}>
            {layers.congestion && level !== 'city' && occ != null && !isSel && <CongestionRing value={occ} radius={Math.max(16, Math.sqrt(h) * 4)} />}
            {level === 'city' && <CityDot building={b} />}
            {show && (
              <Html position={[0, h + 6, 0]} center zIndexRange={[40, 0]} style={{ pointerEvents: 'none' }}>
                <button
                  className={`pin${hoveredId === b.id ? ' is-hover' : ''}${isSel ? ' is-selected' : ''}`}
                  style={{ pointerEvents: 'auto' }}
                  onPointerEnter={() => useStore.getState().set({ hoveredId: b.id })}
                  onPointerLeave={() => useStore.getState().set({ hoveredId: null })}
                  onClick={() => useStore.getState().select(b.id)}
                >
                  <span className="pin__idx">{String(i + 1).padStart(2, '0')}</span>
                  <span className="pin__name">{b.short}</span>
                  {layers.status && status.status !== 'unavailable' && <span className={`pin__state is-${status.data.state}`} title={status.data.label} />}
                  {layers.congestion && occ != null && <span className="pin__metric">{Math.round(occ * 100)}%<i>sim</i></span>}
                  {layers.congestion && wait != null && <span className="pin__metric">{Math.round(wait)}m<i>sim</i></span>}
                </button>
                <span className="pin__stem" />
              </Html>
            )}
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
  const schedule = useStore((s) => s.schedule)
  const alternative = useStore((s) => s.alternative)
  const registry = useStore((s) => s.registry)
  const flow = useRef<{ material: { dashOffset: number } }[]>([])
  useFrame((_, dt) => { if (!useStore.getState().reducedMotion) flow.current.forEach((l) => { if (l?.material) l.material.dashOffset -= dt * 18 }) })
  if (!dayRoute || !visible || !registry) return null
  const acts = schedule?.data.alternatives[alternative]?.activities ?? []
  const stops = acts.map((a) => registry.byFacilityId.get(a.facility_id)).filter(Boolean) as Building[]
  return (
    <group>
      {dayRoute.legs.map((leg, i) => {
        if (leg.route.points.length < 2) return null
        const active = dayRoute.activeLeg === i
        const pts = leg.route.points.map(([x, y, z]) => new THREE.Vector3(x, y + 2.2, z))
        return (
          <group key={i}>
            <Line points={pts} color={active ? '#ff5a1f' : '#1c1f24'} lineWidth={active ? 4.5 : 2.2} transparent opacity={dayRoute.activeLeg == null || active ? 0.95 : 0.35} />
            {active && <Line ref={(l) => { flow.current[i] = l as never }} points={pts} color="#fff3ea" lineWidth={2} dashed dashSize={6} gapSize={22} />}
          </group>
        )
      })}
      {stops.map((b, i) => (
        <Html key={i + b.id} position={[b.x, 4, b.z]} center zIndexRange={[35, 0]} style={{ pointerEvents: 'none' }}>
          <div className="stop">{i + 1}</div>
        </Html>
      ))}
    </group>
  )
}

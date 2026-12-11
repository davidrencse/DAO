import { useMemo } from 'react'
import { useStore } from '../state/store'
import { useAnchor } from '../scene/anchors'
import { useForecasts, campusRegions } from '../scene/Overlays'
import { openStatus } from '../data/hours'
import { frameToWorld } from '../scene/heroGeometry'
import { GAP, UPPER_LIFT } from '../scene/HeroBuilding'
import { INDOOR_404 } from '../data/indoor'
import type { Building } from '../data/types'

function Anchored({ x, y, z, className, children }: { x: number; y: number; z: number; className?: string; children: React.ReactNode }) {
  const ref = useAnchor(x, y, z)
  return <div ref={ref} className={`anchor ${className ?? ''}`}>{children}</div>
}

function Pin({ b, index }: { b: Building; index: number }) {
  const hovered = useStore((s) => s.hoveredId === b.id)
  const selected = useStore((s) => s.selectedId === b.id)
  const layers = useStore((s) => s.layers)
  const now = useStore((s) => s.now)
  const status = openStatus(b.hoursKey, now)
  const f = useForecasts()[b.id]
  const occ = f?.mean != null && f.unit === 'fraction' ? f.mean : null
  const wait = f?.mean != null && f.unit === 'minutes' ? f.mean : null
  return (
    <Anchored x={b.x} y={(b.geometry?.heightM ?? 20) + 6} z={b.z}>
      <span className="pin__stem" />
      <button
        className={`pin${hovered ? ' is-hover' : ''}${selected ? ' is-selected' : ''}`}
        onPointerEnter={() => useStore.getState().set({ hoveredId: b.id })}
        onPointerLeave={() => useStore.getState().set({ hoveredId: null })}
        onClick={() => useStore.getState().select(b.id)}
      >
        <span className="pin__idx">{String(index + 1).padStart(2, '0')}</span>
        <span className="pin__name">{b.short}</span>
        {layers.status && status.status !== 'unavailable' && <span className={`pin__state is-${status.data.state}`} title={status.data.label} />}
        {layers.congestion && occ != null && <span className="pin__metric">{Math.round(occ * 100)}%<i>sim</i></span>}
        {layers.congestion && wait != null && <span className="pin__metric">{Math.round(wait)}m<i>sim</i></span>}
      </button>
    </Anchored>
  )
}

function HeroLabels() {
  const layout = useStore((s) => s.heroLayout)
  const exploded = useStore((s) => s.exploded && s.selectedId === INDOOR_404.buildingId)
  const floor = useStore((s) => (s.selectedId === INDOOR_404.buildingId ? s.floor : null))
  const target = useStore((s) => s.indoor.target)
  if (!layout || (!exploded && floor === null)) return null
  const facility = 3
  const levelY = (i: number) => layout.levelBase[i] + 0.9 + (exploded ? (i < facility ? i * GAP : facility * GAP + UPPER_LIFT) : 0)
  const active = INDOOR_404.nodes.find((n) => n.id === target)?.label
  return (
    <>
      {INDOOR_404.levels.filter((l) => floor === null || floor === l.index).map((l) => {
        const p = frameToWorld(layout.frame, -4, -4)
        return (
          <Anchored key={'lv' + l.index} x={p.x} y={levelY(l.index)} z={p.y}>
            <div className="level-tag"><span>{String(l.index + 1).padStart(2, '0')}</span>{l.label}</div>
          </Anchored>
        )
      })}
      {INDOOR_404.zones.filter((z) => z.kind !== 'core' && (floor === null || floor === z.level)).map((z, i) => {
        const p = frameToWorld(layout.frame, (z.u0 + z.u1) / 2, (z.v0 + z.v1) / 2)
        return (
          <Anchored key={'z' + i} x={p.x} y={levelY(z.level)} z={p.y}>
            <div className={`zone-label${z.label === active ? ' is-active' : ''}`}>{z.label}</div>
          </Anchored>
        )
      })}
    </>
  )
}

export default function Labels() {
  const registry = useStore((s) => s.registry)
  const level = useStore((s) => s.level)
  const selectedId = useStore((s) => s.selectedId)
  const labels = useStore((s) => s.layers.labels)
  const routes = useStore((s) => s.layers.routes)
  const schedule = useStore((s) => s.schedule)
  const alternative = useStore((s) => s.alternative)
  const dayRoute = useStore((s) => s.dayRoute)
  const regions = useMemo(() => (registry ? campusRegions(registry) : []), [registry])
  if (!registry) return null
  const pins = registry.buildings.filter((b) => !b.parent)
  const stops = new Map<string, { b: Building; n: number[] }>()
  ;(schedule?.data.alternatives[alternative]?.activities ?? []).forEach((a, i) => {
    const b = registry.byFacilityId.get(a.facility_id)
    if (!b) return
    const key = b.parent ?? b.id
    const host = registry.byId.get(key) ?? b
    stops.set(key, { b: host, n: [...(stops.get(key)?.n ?? []), i + 1] })
  })
  return (
    <div className="labels" aria-hidden={false}>
      {level === 'city' && regions.map((r) => (
        <Anchored key={r.key} x={r.north[0]} y={60} z={r.north[1] - 30}>
          <button className="campus-tag" onClick={() => { const s = useStore.getState(); s.set({ campus: r.key, level: 'campus' }); s.fly({ kind: 'campus', campus: r.key }) }}>
            <span className="campus-tag__idx">{r.key === 'manhattan' ? 'A' : 'B'}</span>
            <span>{r.key === 'manhattan' ? 'Washington Square' : 'Downtown Brooklyn'}</span>
          </button>
        </Anchored>
      ))}
      {labels && level !== 'city' && pins.map((b, i) => (level === 'building' && b.id === selectedId ? null : <Pin key={b.id} b={b} index={i} />))}
      {routes && dayRoute && level !== 'building' && [...stops.values()].map(({ b, n }) => (
        <Anchored key={'s' + b.id} x={b.x} y={3} z={b.z}>
          <div className="stop">{n.join('·')}</div>
        </Anchored>
      ))}
      <HeroLabels />
    </div>
  )
}

import { useMemo } from 'react'
import { useStore } from '../state/store'
import { useAnchor } from '../scene/anchors'
import { useForecasts, campusRegions } from '../scene/Overlays'
import { openStatus } from '../data/hours'
import { frameToWorld } from '../scene/heroGeometry'
import { levelY } from '../scene/HeroBuilding'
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
  const interior = useStore((s) => s.interior)
  const exploded = useStore((s) => s.exploded)
  const floor = useStore((s) => s.floor)
  const inside = useStore((s) => s.inside)
  const room = useStore((s) => s.room)
  const target = useStore((s) => s.indoor.target)
  if (!layout || !interior || (!exploded && floor === null)) return null
  const y = (i: number) => levelY(layout, i, { exploded }) + (inside ? 2.2 : 0.9)
  const active = interior.nodes.find((n) => n.id === target)?.label
  const levels = interior.levels.filter((l) => (floor === null ? l.index < 40 : floor === l.index))
  const zones = interior.zones.filter((z) => z.kind !== 'core' && (floor === null ? exploded && z.level < 12 : floor === z.level))
  return (
    <>
      {!inside && levels.map((l) => {
        const p = frameToWorld(layout.frame, layout.frame.u0 - 3, layout.frame.v0 - 3)
        return (
          <Anchored key={'lv' + l.index} x={p.x} y={y(l.index)} z={p.y}>
            <button className="level-tag" onClick={() => { const s = useStore.getState(); s.set({ floor: l.index, exploded: false, inside: false }); s.fly({ kind: 'building', id: interior.buildingId, floor: l.index }) }}>
              <span>{String(l.index + 1).padStart(2, '0')}</span>{l.label}
            </button>
          </Anchored>
        )
      })}
      {zones.map((z, i) => {
        const p = frameToWorld(layout.frame, (z.u0 + z.u1) / 2, (z.v0 + z.v1) / 2)
        return (
          <Anchored key={'z' + i} x={p.x} y={y(z.level)} z={p.y}>
            <button className={`zone-label${z.label === active || z.label === room ? ' is-active' : ''}`} onClick={() => useStore.getState().set({ room: z.label })}>{z.label}</button>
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
  useStore((s) => s.hoveredId)
  const regions = useMemo(() => (registry ? campusRegions(registry) : []), [registry])
  if (!registry) return null
  const pins = registry.buildings.filter((b) => !b.parent && !b.id.startsWith('lot-'))
  const hovered = useStore.getState().hoveredId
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
      {hovered?.startsWith('lot-') && level !== 'building' && <LotTip id={hovered} />}
      <HeroLabels />
    </div>
  )
}

function LotTip({ id }: { id: string }) {
  const b = useStore((s) => s.registry?.byId.get(id))
  if (!b) return null
  return (
    <Anchored x={b.x} y={(b.geometry?.heightM ?? 20) + 4} z={b.z}>
      <div className="lot-tip"><strong>{b.name}</strong><span>{b.floors?.total ? `${b.floors.total} floors · ` : ''}NYU</span></div>
    </Anchored>
  )
}

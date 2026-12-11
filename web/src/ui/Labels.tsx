import { memo, useMemo } from 'react'
import { useStore } from '../state/store'
import { toLocal } from '../geo'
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

const Pin = memo(function Pin({ b, index }: { b: Building; index: number }) {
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
})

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
  const regions = useMemo(() => (registry ? campusRegions(registry) : []), [registry])
  const pins = useMemo(() => registry?.buildings.filter((b) => !b.parent && !b.id.startsWith('lot-')) ?? [], [registry])
  const stops = useMemo(() => {
    const result = new Map<string, { b: Building; n: number[] }>()
    if (!registry) return result
    ;(schedule?.data.alternatives[alternative]?.activities ?? []).forEach((a, i) => {
      const b = registry.byFacilityId.get(a.facility_id)
      if (!b) return
      const key = b.parent ?? b.id
      const host = registry.byId.get(key) ?? b
      result.set(key, { b: host, n: [...(result.get(key)?.n ?? []), i + 1] })
    })
    return result
  }, [registry, schedule, alternative])
  if (!registry) return null
  return (
    <div className="labels" aria-hidden={false}>
      {level === 'city' && regions.map((r) => (
        <Anchored key={r.key} x={r.north[0]} y={60} z={r.north[1] - 30}>
          <button className="campus-tag" onClick={() => { const s = useStore.getState(); s.select(null); s.set({ campus: r.key, level: 'campus' }); s.fly({ kind: 'campus', campus: r.key }) }}>
            <span className="campus-tag__idx">{r.key === 'manhattan' ? 'A' : 'B'}</span>
            <span>{r.key === 'manhattan' ? 'Manhattan' : 'Brooklyn'}</span>
          </button>
        </Anchored>
      ))}
      {labels && level !== 'city' && pins.map((b, i) => (level === 'building' && b.id === selectedId ? null : <Pin key={b.id} b={b} index={i} />))}
      {routes && dayRoute && level !== 'building' && [...stops.values()].map(({ b, n }) => (
        <Anchored key={'s' + b.id} x={b.x} y={3} z={b.z}>
          <div className="stop">{n.join('·')}</div>
        </Anchored>
      ))}
      {level !== 'building' && <HoveredLotTip />}
      {level !== 'building' && <EventPins />}
      <HomePin />
      <HeroLabels />
    </div>
  )
}

function HoveredLotTip() {
  const id = useStore((s) => s.hoveredId)
  if (!id?.startsWith('lot-')) return null
  return <LotTip id={id} />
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

function EventPins() {
  const level = useStore((s) => s.level)
  const events = useStore((s) => s.events)
  const on = useStore((s) => s.layers.events)
  const registry = useStore((s) => s.registry)
  if (!on || !registry) return null
  const nowIso = new Date().toISOString()
  const horizon = new Date(Date.now() + 14 * 864e5).toISOString()
  const groups = new Map<string, { x: number; z: number; y: number; n: number; next: (typeof events)[number]; b: Building | null; cats: Set<string> }>()
  for (const e of events) {
    if (e.end < nowIso || e.start > horizon) continue
    const fb = e.facility_id ? registry.byFacilityId.get(e.facility_id) : null
    const b = fb ? ((fb.parent && registry.byId.get(fb.parent)) || fb) : null
    let x: number, z: number
    if (b) { x = b.x; z = b.z } else if (e.lat != null && e.lon != null) { [x, z] = toLocal(e.lat, e.lon) } else continue
    const cell = level === 'city' ? 450 : 50
    const key = level === 'city' ? `${Math.round(x / cell)}:${Math.round(z / cell)}` : b ? b.id : `${Math.round(x / cell)}:${Math.round(z / cell)}`
    const g = groups.get(key)
    if (g) { g.n++; g.cats.add(e.category); if (e.start < g.next.start) g.next = e }
    else groups.set(key, { x, z, y: (b?.geometry?.heightM ?? 25) + 34, n: 1, next: e, b, cats: new Set([e.category]) })
  }
  return (
    <>
      {[...groups.entries()].map(([key, { x, z, y, n, next, b, cats }]) => {
        const live = next.start <= nowIso
        const cat = cats.has('tech') ? 'tech' : cats.has('party') ? 'party' : 'nyu'
        return (
          <Anchored key={'ev' + key} x={x} y={y} z={z}>
            <button className={`evpin evpin--${cat}${live ? ' is-live' : ''}`} onClick={() => { if (b) useStore.getState().select(b.id); else if (next.source_url) window.open(next.source_url, '_blank', 'noopener') }} aria-label={`${n} event${n > 1 ? 's' : ''}. Next: ${next.title}`}>
              <span className="evpin__disc">
                {cat === 'tech' ? <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M5 5 2 8l3 3M11 5l3 3-3 3M9.5 3l-3 10" /></svg>
                  : cat === 'party' ? <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M3 14 6.5 4l5.5 5.5zM9 2v1.5M13 6h1.5M11.5 3.5l1-1" /></svg>
                  : <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="2" y="3" width="12" height="11" rx="2" /><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" /></svg>}
                {n > 1 && <span className="evpin__count num">{n}</span>}
              </span>
              <span className="evpin__card">
                <span className="evpin__when num">{live ? 'Happening now' : new Date(next.start).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })}</span>
                <span className="evpin__title">{next.title}</span>
              </span>
            </button>
            <span className="evpin__stem" />
          </Anchored>
        )
      })}
    </>
  )
}

function HomePin() {
  useStore((s) => s.originVersion)
  const level = useStore((s) => s.level)
  const raw = localStorage.getItem('dao.origin')
  if (!raw || level === 'building') return null
  const o = JSON.parse(raw) as { x: number; z: number; label: string }
  return (
    <Anchored x={o.x} y={4} z={o.z}>
      <div className="home-pin"><span><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="M2.5 7.5 8 3l5.5 4.5V13H2.5z" /></svg></span>Start · {o.label}</div>
    </Anchored>
  )
}

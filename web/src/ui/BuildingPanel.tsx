import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { getForecastCurve, getTravel } from '../data/api'
import { fmtHour, fmtSpan, openStatus } from '../data/hours'
import { ACCURACY_LABEL, CATEGORY_LABEL, METHOD_LABEL } from '../data/registry'
import { indoorRoute, searchableRooms } from '../data/indoor'
import { getRoomAvailability, type RoomAvailability } from '../data/rooms'
import { addGoal } from '../data/goals'
import MenuCard from './MenuCard'

const st0 = () => useStore.getState()
import { routeBetween, type WalkRoute } from '../data/walk'
import { walkMinutes } from '../geo'
import type { Forecast, Sourced } from '../data/types'
import OccupancyChart, { analyse } from './OccupancyChart'
import { Section, StatusChip } from './Status'

const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '').toLowerCase()

export default function BuildingPanel() {
  const id = useStore((s) => s.selectedId)
  const registry = useStore((s) => s.registry)
  const now = useStore((s) => s.now)
  const schedule = useStore((s) => s.schedule)
  const alternative = useStore((s) => s.alternative)
  const exploded = useStore((s) => s.exploded)
  const floor = useStore((s) => s.floor)
  const indoor = useStore((s) => s.indoor)
  const interior = useStore((s) => s.interior)
  const inside = useStore((s) => s.inside)
  const roomSel = useStore((s) => s.room)
  const [avail, setAvail] = useState<Sourced<RoomAvailability[]> | null>(null)
  const b = id ? registry?.byId.get(id) : null
  const [curve, setCurve] = useState<Sourced<Forecast>[]>([])
  const [travel, setTravel] = useState<{ from: string; route: WalkRoute; backend: { duration_seconds: number | null; provider: string } | null } | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const events = useStore((s) => s.events)

  useEffect(() => { if (b && interior) getRoomAvailability(b, interior, new Date()).then(setAvail) }, [b?.id, interior])

  const status = useMemo(() => openStatus(b?.hoursKey, now), [b, now])
  const activities = useMemo(() => (schedule?.data.alternatives[alternative]?.activities ?? []).filter((a) => a.facility_id === b?.facilityId), [schedule, alternative, b])

  useEffect(() => {
    setCurve([]); setTravel(null); setAdded(null); setQuery('')
    if (!b?.facilityId) return
    getForecastCurve(b.facilityId, now, b.category === 'dining' ? 'dining_wait' : undefined).then(setCurve)
  }, [b?.id])

  useEffect(() => {
    if (!b || !registry) return
    const acts = schedule?.data.alternatives[alternative]?.activities ?? []
    const idx = acts.findIndex((a) => a.facility_id === b.facilityId)
    const prev = idx > 0 ? acts[idx - 1] : null
    const origin = (prev && registry.byFacilityId.get(prev.facility_id)) || registry.byId.get(b.id === 'bobst' ? 'kimmel' : 'bobst')!
    if (origin.id === b.id) return
    let alive = true
    Promise.all([routeBetween([origin.x, origin.z], [b.x, b.z]), origin.facilityId && b.facilityId ? getTravel(origin.facilityId, b.facilityId) : null]).then(([route, backend]) => {
      if (alive) setTravel({ from: origin.short, route, backend })
    })
    return () => { alive = false }
  }, [b?.id, schedule, alternative])

  if (!b) return null
  const hereEvents = events.filter((e) => e.facility_id && e.facility_id === b.facilityId && e.end >= new Date().toISOString()).sort((x, y) => x.start.localeCompare(y.start))
  const g = b.geometry
  const isHero = Boolean(b.geometry)
  const occ = curve.length ? analyse(curve, status.data.today?.span ?? null) : null
  const fraction = curve[0]?.data.unit !== 'minutes'
  const rooms = interior ? searchableRooms(interior).slice(0, 60) : []
  const matches = query ? rooms.filter((r) => r.label!.toLowerCase().includes(query.toLowerCase())) : rooms
  const route = interior && indoor.target ? indoorRoute(interior, 'entrance', indoor.target, indoor.accessible) : null
  const bestSlot = occ?.quiet.find((q) => q.h > (now.getHours() + now.getMinutes() / 60)) ?? occ?.quiet[0]
  const minutes = travel?.backend?.duration_seconds ? travel.backend.duration_seconds / 60 : travel ? walkMinutes(travel.route.meters) : null

  const addToSchedule = () => {
    const s = useStore.getState()
    if (!b.facilityId || !bestSlot) return
    const kind = b.category === 'gym' ? 'gym' : b.category === 'library' ? 'study' : b.category === 'dining' ? 'meal' : b.category === 'lab' ? 'lab' : 'study'
    const title = kind === 'gym' ? `Workout at ${b.short}` : kind === 'meal' ? `Meal at ${b.short}` : kind === 'lab' ? `Lab time at ${b.short}` : `Study at ${b.short}`
    addGoal(s.planDate, { id: `${kind}-${b.id}`, title, kind, duration_minutes: kind === 'meal' ? 45 : 60, facility_ids: [b.facilityId], required: false })
    setAdded(fmtHour(bestSlot.h))
  }

  const directions = () => {
    const s = useStore.getState()
    if (!travel || travel.route.points.length < 2) return
    s.set({ dayRoute: { legs: [{ from: travel.from, to: b.short, route: travel.route }], activeLeg: 0 }, layers: { ...s.layers, routes: true }, level: 'campus' })
    s.fly({ kind: 'route' })
    window.setTimeout(() => {
      const st = useStore.getState()
      if (st.selectedId !== b.id) return
      const target = st.indoor.target ? st.interior?.nodes.find((n) => n.id === st.indoor.target) : null
      st.set({ level: 'building', floor: target ? target.level : null, exploded: false })
      st.fly({ kind: 'building', id: b.id, floor: target ? target.level : null })
    }, st0().reducedMotion ? 1500 : 3500)
  }

  return (
    <aside className="panel panel--building" aria-label={`${b.name} details`}>
      <header className="bp__head">
        <div className="bp__eyebrow">
          <span className="mono">{CATEGORY_LABEL[b.category]}</span>
          <span className="mono muted">{b.campus === 'manhattan' ? 'Manhattan' : b.campus === 'brooklyn' ? 'Brooklyn' : 'NYU, citywide'}</span>
        </div>
        <h2>{b.name}</h2>
        <p className="bp__addr mono">{b.address}</p>
        <button className="icon-btn bp__close" aria-label="Close" onClick={() => useStore.getState().select(null)}>×</button>
      </header>

      <div className="bp__status">
        <span className={`dot is-${status.data.state}`} />
        <strong>{status.data.label}</strong>
        <StatusChip status={status.status} title={status.source}>{status.status === 'verified' ? `Verified · ${status.retrieved}` : undefined}</StatusChip>
      </div>

      <div className="bp__scroll">
        {status.status !== 'unavailable' && (
          <Section index="01" title="Hours" aside={<a href={b.provenance[0]?.url} target="_blank" rel="noreferrer" className="mono link">Source ↗</a>}>
            <ol className="hours">
              {status.data.week.map((d, i) => (
                <li key={d.iso} className={i === 0 ? 'is-today' : ''}>
                  <span className="mono">{DAY[new Date(d.iso + 'T12:00:00').getDay()]} {d.iso.slice(5).replace('-', '/')}</span>
                  <span>{fmtSpan(d.span)}{d.modified && <sup title="Modified hours">*</sup>}</span>
                  {d.note && <em>{d.note}</em>}
                </li>
              ))}
            </ol>
            {status.data.upcoming.length > 0 && (
              <p className="note"><span className="mono">* Modified</span> {status.data.upcoming.map((u) => `${u.from.slice(5).replace('-', '/')}${u.to !== u.from ? '–' + u.to.slice(5).replace('-', '/') : ''} ${fmtSpan(u.span)}`).slice(0, 3).join(' · ')}</p>
            )}
          </Section>
        )}

        {curve.length > 0 && (
          <Section index="02" title={fraction ? 'Predicted occupancy' : 'Predicted wait'} aside={<StatusChip status={curve[0].status} title={curve[0].source} />}>
            <OccupancyChart curve={curve} now={now} open={status.data.today?.span ?? null} />
            {occ && (
              <dl className="facts">
                <div><dt>Peak</dt><dd>{fmtHour(occ.peak.h)}{fraction ? ` · ${Math.round(occ.peak.v * 100)}%` : ` · ${Math.round(occ.peak.v)} min`}</dd></div>
                <div><dt>Quietest</dt><dd>{occ.quiet.map((q) => fmtHour(q.h)).join(', ')}</dd></div>
              </dl>
            )}
            <p className="note">Model estimate by hour; not a live count.</p>
          </Section>
        )}

        <Section index="03" title="Plan">
          {activities.length > 0 && (
            <ul className="mini-acts">
              {activities.map((a) => <li key={a.id}><span className="mono">{timeOf(a.start)}</span>{a.title}</li>)}
            </ul>
          )}
          {travel && minutes != null && (
            <div className="travel">
              <span className="travel__min">{Math.round(minutes)}<small>min</small></span>
              <span>walk from {travel.from}<br /><span className="mono muted">{(travel.route.meters / 1000).toFixed(2)} km · {travel.backend ? travel.backend.provider : 'street-centerline network'}</span></span>
              <StatusChip status={travel.backend ? 'predicted' : 'estimated'} title="Shortest path on NYC street centerlines; sidewalks, crossings and signals are not modelled" />
            </div>
          )}
          <div className="actions">
            <button className="btn btn--primary" disabled={!b.facilityId || !!added} onClick={addToSchedule}>
              {added ? 'Added to plans' : 'Add to my day'}
            </button>
            {travel && travel.route.points.length > 1 && (
              <button className="btn" onClick={() => {
                const s = useStore.getState()
                const legs = [{ from: travel.from, to: b.short, route: travel.route }]
                s.set({ dayRoute: { legs, activeLeg: 0 }, layers: { ...s.layers, routes: true }, level: 'campus' })
                s.fly({ kind: 'route' })
              }}>Show route</button>
            )}
          </div>
          {added && <p className="note">Added to your plans — open Today and build your day to place it.</p>}
        </Section>

        {isHero && interior && (
          <Section index="04" title="Floors" aside={<StatusChip status={b.floors?.status ?? b.geometry?.floorsStatus ?? 'estimated'} title={b.floors?.source ?? 'Floor count from MapPLUTO where available, otherwise height ÷ 3.8 m'}>{interior.levels.length} floors</StatusChip>}>
            <div className="floors">
              <button className={`seg${exploded ? ' is-on' : ''}`} onClick={() => { const s = useStore.getState(); s.set({ exploded: !s.exploded, floor: null, inside: false }); s.fly({ kind: 'building', id: b.id }) }}>{exploded ? 'Stack' : 'Separate floors'}</button>
              {floor !== null && <button className={`seg${inside ? ' is-on' : ''}`} onClick={() => { const s = useStore.getState(); const next = !s.inside; s.set({ inside: next, exploded: false }); s.fly(next ? { kind: 'inside', id: b.id, floor: floor } : { kind: 'building', id: b.id, floor }) }}>{inside ? 'Leave inside view' : 'Inside view'}</button>}
            </div>
            <ol className="stack" aria-label="Floors">
              {[...interior.levels].reverse().slice(0, 60).map((l) => (
                <li key={l.index}>
                  <button className={floor === l.index ? 'is-on' : ''} onClick={() => { const s = useStore.getState(); const f = s.floor === l.index ? null : l.index; s.set({ floor: f, exploded: false, inside: false, room: null }); s.fly({ kind: 'building', id: b.id, floor: f }) }}
                    onDoubleClick={() => { const s = useStore.getState(); s.set({ floor: l.index, exploded: false, inside: true }); s.fly({ kind: 'inside', id: b.id, floor: l.index }) }}>
                    <span className="num">{String(l.index + 1).padStart(2, '0')}</span>
                    <span>{l.label}</span>
                    <span className="muted">{interior.zones.filter((z) => z.level === l.index && z.kind !== 'core').length} spaces</span>
                  </button>
                </li>
              ))}
            </ol>
            <label className="search">
              <span>Find a room</span>
              <input value={query} placeholder="Room number or type" onChange={(e) => setQuery(e.target.value)} />
            </label>
            {query && (
              <ul className="rooms">
                {matches.slice(0, 8).map((r) => (
                  <li key={r.id}>
                    <button className={indoor.target === r.id ? 'is-on' : ''} onClick={() => {
                      const s = useStore.getState()
                      s.set({ indoor: { ...s.indoor, target: r.id }, floor: r.level, exploded: false, inside: false, room: r.label ?? null })
                      s.fly({ kind: 'building', id: b.id, floor: r.level })
                    }}>
                      <span>{r.label}</span><span className="muted num">{interior.levels[r.level]?.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <label className="toggle">
              <input type="checkbox" checked={indoor.accessible} onChange={(e) => useStore.getState().set({ indoor: { ...indoor, accessible: e.target.checked } })} />
              <span>Step-free route</span>
            </label>
            {route && (
              <ol className="steps">
                {travel && <li>Walk {Math.round(minutes ?? 0)} min from {travel.from}</li>}
                <li>Enter at the main entrance</li>
                {route.steps.map((st, i) => <li key={i}>{st}</li>)}
              </ol>
            )}
            {route && travel && <button className="btn" onClick={directions}>Show directions</button>}
            {roomSel && <p className="sel-room">Selected · <strong>{roomSel}</strong></p>}
            <p className="note">{interior.note}</p>
          </Section>
        )}

        {avail && (avail.data.length > 0 || avail.status !== 'unavailable') && (
          <Section index="05" title="Rooms" aside={<StatusChip status={avail.status} title={avail.source} />}>
            <ul className="avail">
              {avail.data.map((r) => (
                <li key={r.roomId}>
                  <button className={roomSel === r.label ? 'is-on' : ''} onClick={() => { const s = useStore.getState(); s.set({ room: r.label, floor: r.level, exploded: false }); s.fly({ kind: 'building', id: b.id, floor: r.level }) }}>
                    <span className="avail__name">{r.label}</span>
                    <span className="muted num">{r.capacity ? `${r.capacity} seats` : ''}</span>
                    <span className="avail__slots">{r.slots.map((sl) => <i key={sl.start} className={sl.free ? 'is-free' : ''} title={`${timeOf(sl.start)} ${sl.free ? 'free' : 'taken'}`} />)}</span>
                  </button>
                </li>
              ))}
            </ul>
            <p className="note">{avail.source}. Booking needs your NYU login on LibCal; DAO never books without your confirmation.</p>
          </Section>
        )}

        {b.category === 'dining' && (
          <Section index="05" title="Today’s menu">
            <MenuCard building={b} />
          </Section>
        )}

        {hereEvents.length > 0 && (
          <Section index="06" title="Events here">
            <ul className="rows">
              {hereEvents.slice(0, 6).map((e) => (
                <li key={e.id}>
                  <span className="num">{new Date(e.start).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })} {timeOf(e.start)}</span>
                  <span>{e.title}</span>
                  {e.source_url ? <a className="link-btn" href={e.source_url} target="_blank" rel="noreferrer">Details</a> : <span />}
                </li>
              ))}
            </ul>
          </Section>
        )}

        {b.amenities && b.amenities.length > 0 && (
          <Section index="07" title="Facilities">
            <ul className="amen">
              {b.amenities.map((a) => <li key={a.label}><span>{a.label}</span><StatusChip status={a.status} title={a.note} /></li>)}
            </ul>
          </Section>
        )}

        <Section index="08" title="Model & data">
          <dl className="facts facts--grid">
            <div><dt>Model</dt><dd>{ACCURACY_LABEL[b.model.accuracy] ?? b.model.accuracy}</dd></div>
            {g && <div><dt>Roof height</dt><dd>{g.heightM.toFixed(1)} m <StatusChip status="measured" /></dd></div>}
            {g && <div><dt>Built</dt><dd>{g.year || '—'}</dd></div>}
            {g && <div><dt>Footprint</dt><dd>{METHOD_LABEL[g.method]}{(g.parts?.length ?? 0) > 1 ? ` · ${g.parts!.length} parts` : ''}</dd></div>}
            {g && <div><dt>BIN / BBL</dt><dd className="mono">{g.bin} / {g.bbl}</dd></div>}
            <div><dt>Location</dt><dd><StatusChip status={b.location.status} title={b.location.source} /></dd></div>
            {b.accessibility && <div><dt>Access</dt><dd><StatusChip status={b.accessibility.status} title={b.accessibility.note} /></dd></div>}
          </dl>
          {g?.note && <p className="note">{g.note}</p>}
          {isHero && <p className="note">Massing and floor count are measured; facade pattern, materials and interiors are generated by construction era and are not photo-verified.</p>}
          <ul className="prov">
            {b.provenance.map((p) => <li key={p.url}><a href={p.url} target="_blank" rel="noreferrer">{p.label} ↗</a>{p.retrieved && <span className="mono muted">{p.retrieved}</span>}</li>)}
          </ul>
        </Section>
      </div>
    </aside>
  )
}

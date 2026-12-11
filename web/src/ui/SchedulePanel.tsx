import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { StatusChip } from './Status'

const KIND: Record<string, string> = { class: 'Class', meeting: 'Meeting', personal: 'Personal', study: 'Study', gym: 'Gym', meal: 'Dining', event: 'Event', lab: 'Lab', break: 'Break' }
const t = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '').toLowerCase()

export default function SchedulePanel() {
  const schedule = useStore((s) => s.schedule)
  const alternative = useStore((s) => s.alternative)
  const registry = useStore((s) => s.registry)
  const dayRoute = useStore((s) => s.dayRoute)
  const active = useStore((s) => s.activeActivity)
  const selectedId = useStore((s) => s.selectedId)
  const now = useStore((s) => s.now)
  const [open, setOpen] = useState(true)
  const [playing, setPlaying] = useState(false)
  const timer = useRef<number | null>(null)

  useEffect(() => () => { if (timer.current) clearInterval(timer.current) }, [])

  if (!schedule || !registry) return null
  const alt = schedule.data.alternatives[alternative]
  const acts = alt?.activities ?? []
  const date = new Date(schedule.data.date + 'T12:00:00')
  const legFor = (fromId: string) => dayRoute?.legs.findIndex((l) => l.from === fromId) ?? -1
  const nowMs = now.getTime()

  const play = () => {
    const s = useStore.getState()
    if (!s.dayRoute?.legs.length) return
    if (playing) { if (timer.current) clearInterval(timer.current); setPlaying(false); s.set({ dayRoute: { ...s.dayRoute, activeLeg: null } }); s.fly({ kind: 'route' }); return }
    setPlaying(true)
    s.select(null)
    s.set({ level: 'campus', layers: { ...s.layers, routes: true }, dayRoute: { ...s.dayRoute, activeLeg: 0 } })
    s.fly({ kind: 'route' })
    let i = 0
    timer.current = window.setInterval(() => {
      const st = useStore.getState()
      i++
      if (!st.dayRoute || i >= st.dayRoute.legs.length) { if (timer.current) clearInterval(timer.current); setPlaying(false); st.set({ dayRoute: st.dayRoute && { ...st.dayRoute, activeLeg: null } }); st.fly({ kind: 'route' }); return }
      st.set({ dayRoute: { ...st.dayRoute, activeLeg: i } })
      st.fly({ kind: 'route' })
    }, st().reducedMotion ? 2500 : 4200)
  }

  return (
    <aside className={`panel panel--schedule${open ? '' : ' is-collapsed'}`} aria-label="Today's plan">
      <header className="sp__head">
        <button className="sp__toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className="mono">{date.toLocaleDateString('en-US', { weekday: 'short' }).toUpperCase()}</span>
          <strong>{date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</strong>
          <span className="sp__count mono">{acts.length} stops</span>
        </button>
        <StatusChip status={schedule.status} title={schedule.source}>{schedule.status === 'simulated' ? 'Sample day' : undefined}</StatusChip>
      </header>
      {open && (
        <>
          <div className="sp__alts" role="tablist">
            {schedule.data.alternatives.map((_, i) => (
              <button key={i} role="tab" aria-selected={alternative === i} className={`seg${alternative === i ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ alternative: i, activeActivity: null })}>
                Plan {String.fromCharCode(65 + i)}
              </button>
            ))}
            <button className={`seg seg--play${playing ? ' is-on' : ''}`} onClick={play} disabled={!dayRoute?.legs.length}>{playing ? 'Stop' : 'Play day'}</button>
          </div>
          {schedule.data.quick_plan && <div className="why" role="status">
            <strong>{schedule.data.quick_plan.todoist.status === 'refreshed' ? `Todoist refreshed · ${schedule.data.quick_plan.todoist.imported} open` : schedule.data.quick_plan.todoist.status === 'cached' ? 'Todoist unavailable · using last sync' : 'Using DAO tasks · Todoist not connected'}</strong>
            <p>{schedule.data.quick_plan.selected} tasks considered{schedule.data.quick_plan.remaining > 0 ? ` · ${schedule.data.quick_plan.remaining} left in the inbox` : ''}</p>
          </div>}
          {schedule.data.simulation && <div className="why" role="status"><strong>Simulation · {schedule.data.simulation.facility}</strong><p>Closed {t(schedule.data.simulation.start)}–{t(schedule.data.simulation.end)}. Your saved plan is unchanged.</p></div>}
          <ol className="timeline">
            {acts.map((a) => {
              const b = registry.byFacilityId.get(a.facility_id)
              const li = legFor(a.id)
              const leg = alt.travel.find(x => x.from_activity_id === a.id && x.to_activity_id !== a.id)
              const isPast = Date.parse(a.end) <= nowMs
              const isNow = Date.parse(a.start) <= nowMs && !isPast
              const occ = a.forecast?.mean
              const changed = alternative === 0 && schedule.data.differences?.some(d => d.activity_id === a.id)
              return (
                <li key={a.id} className={`${isPast ? 'is-past' : ''}${isNow ? ' is-now' : ''}${active === a.id || (b && selectedId === b.id) ? ' is-active' : ''}${changed ? ' is-replanned' : ''}`}>
                  <button className="act" onClick={() => { const s = useStore.getState(); s.set({ activeActivity: a.id }); if (b) s.select(b.id) }}>
                    <span className="act__time mono">{t(a.start)}<br /><span className="muted">{t(a.end)}</span></span>
                    <span className={`act__bar kind-${a.kind}`} />
                    <span className="act__body">
                      <span className="act__title">{a.title}</span>
                      <span className="act__meta">
                        <span className="mono">{KIND[a.kind] ?? a.kind}</span>
                        <span>{b?.short ?? 'Unknown location'}</span>
                        {a.fixed ? <span className="mono muted">fixed</span> : <span className="mono violet">suggested</span>}
                        {changed && <span className="mono violet">Changed</span>}
                        {a.estimated_minutes != null && <span className="mono">{a.estimated_minutes} min assumed</span>}
                        {a.late && <span className="mono">Past due</span>}
                        {occ != null && a.forecast?.unit === 'fraction' && <span className="mono">{Math.round(occ * 100)}% {a.forecast.status === 'simulated' && <i className="muted">sim</i>}</span>}
                      </span>
                      {a.room && <span className="act__room mono muted">{a.room}</span>}
                    </span>
                  </button>
                  {leg && (leg.duration_seconds !== 0 || leg.buffer_minutes > 0) && (
                    <button disabled={li < 0} className={`leg${dayRoute?.activeLeg === li ? ' is-on' : ''}`} onClick={() => { const s = useStore.getState(); if (!s.dayRoute) return; s.select(null); s.set({ level: 'campus', layers: { ...s.layers, routes: true }, dayRoute: { ...s.dayRoute, activeLeg: s.dayRoute.activeLeg === li ? null : li } }); s.fly({ kind: 'route' }) }}>
                      <span className="leg__line" />
                      <span className="mono">{leg.duration_seconds == null ? 'Travel unknown' : `${Math.ceil(leg.duration_seconds / 60)} min ${leg.mode.toLowerCase()}${leg.status === 'estimated' ? ' (est.)' : ''} · ${leg.buffer_minutes} min buffer`}</span>
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
          {schedule.data.status !== 'feasible' && <div className="why" role="status"><strong>No plan available</strong>{schedule.data.explanations.map((e, i) => <p key={i}>{e.detail ?? e.code.replaceAll('_', ' ')}</p>)}<p>Open Day planner to review your commitments.</p></div>}
          {alternative === 0 && !!schedule.data.differences?.length && <div className="why"><strong>{schedule.data.simulation ? 'What changed' : 'Changes from saved plan'}</strong>{schedule.data.differences.map(d => {
            const to = d.after && registry.byFacilityId.get(d.after.facility_id)?.short
            return <p key={d.activity_id}>{d.after?.title ?? d.before?.title}: {d.change}{d.change === 'moved' && d.after ? ` to ${t(d.after.start)}${to ? ` at ${to}` : ''}` : ''}</p>
          })}</div>}
          {schedule.data.simulation && alt && <p className="why">{acts.filter(a => a.fixed).length} fixed stops preserved.</p>}
          {alt?.explanation && (
            <div className="why">
              <span className="mono">Why this plan</span>
              <p>{alt.explanation.objective}</p>
              {alt.explanation.omitted_activities.length > 0 && <p>{alt.explanation.omitted_activities.length} selected goals did not fit.</p>}
              {alt.explanation.travel_assumptions.map((x) => <p key={x} className="note">{x}</p>)}
            </div>
          )}
        </>
      )}
    </aside>
  )
}

const st = () => useStore.getState()

import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { walkMinutes } from '../geo'
import { choosePlan, getPersonalPlan } from '../data/api'
import { fixtureSchedule } from '../data/fixtures'
import { nyParts } from '../data/hours'
import { StatusChip } from './Status'

const KIND: Record<string, string> = { class: 'Class', meeting: 'Meeting', personal: 'Personal', study: 'Study', gym: 'Gym', meal: 'Meal', event: 'Event', lab: 'Lab', break: 'Break' }
const t = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '').toLowerCase()

function startDemo() {
  const s = useStore.getState()
  if (!s.registry) return
  const ids = Object.fromEntries(s.registry.buildings.filter((b) => b.facilityId).map((b) => [b.id, b.facilityId!]))
  s.set({ demo: true, alternative: 0, schedule: { data: fixtureSchedule(nyParts(new Date()).iso, ids), status: 'simulated', source: 'Demo day — sample data, not your schedule' } })
}

function exitDemo() {
  const s = useStore.getState()
  s.set({ demo: false, dayRoute: null, schedule: s.plan?.kind === 'plan' ? s.plan.result : null, alternative: s.plan?.kind === 'plan' ? s.plan.chosen ?? 0 : 0 })
}

export default function SchedulePanel() {
  const schedule = useStore((s) => s.schedule)
  const plan = useStore((s) => s.plan)
  const demo = useStore((s) => s.demo)
  const alternative = useStore((s) => s.alternative)
  const registry = useStore((s) => s.registry)
  const dayRoute = useStore((s) => s.dayRoute)
  const active = useStore((s) => s.activeActivity)
  const selectedId = useStore((s) => s.selectedId)
  const open = true
  const [playing, setPlaying] = useState(false)
  const [saving, setSaving] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(() => () => { if (timer.current) clearInterval(timer.current) }, [])

  const today = new Date()
  const header = (
    <header className="sp__head">
      <div className="sp__toggle">
        <strong>{today.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</strong>
        {schedule && <span className="muted">{schedule.data.alternatives[alternative]?.activities.length ?? 0} blocks</span>}
      </div>
      {demo && <StatusChip status="simulated" title={schedule?.source}>Sample</StatusChip>}
    </header>
  )

  if (!registry) return null
  if (!schedule) {
    return (
      <div className="sp">
        {header}
        {open && (
          <div className="sp__empty">
            <p className="sp__empty-title">{plan?.kind === 'empty' ? 'Nothing scheduled today' : plan?.kind === 'error' ? 'Couldn’t build a plan' : plan ? 'No plan yet' : 'Loading…'}</p>
            {plan?.kind === 'empty' && <p className="note">Import your class calendar to plan around it.</p>}
            {plan?.kind === 'error' && <p className="note">{plan.detail}</p>}
            <div className="actions">
              {plan?.kind === 'error' && <button className="btn" onClick={() => getPersonalPlan(nyParts(new Date()).iso).then((p) => useStore.getState().set({ plan: p, schedule: p.kind === 'plan' ? p.result : null }))}>Retry</button>}
              <button className="btn" onClick={startDemo}>See a sample day</button>
            </div>
          </div>
        )}
      </div>
    )
  }

  const alt = schedule.data.alternatives[alternative]
  const acts = alt?.activities ?? []
  const legFor = (fromId: string) => dayRoute?.legs.findIndex((l) => l.from === fromId) ?? -1
  const backendLeg = (fromId: string) => alt?.travel.find((l) => l.from_activity_id === fromId)
  const nowIso = new Date().toISOString()
  const chosen = plan?.kind === 'plan' && !demo ? plan.chosen : null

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
    }, useStore.getState().reducedMotion ? 2500 : 4000)
  }

  const choose = async () => {
    if (demo || !schedule) return
    setSaving(true)
    const ok = await choosePlan(schedule.data.date, schedule.data.id, alternative).catch(() => false)
    setSaving(false)
    if (ok) { const s = useStore.getState(); if (s.plan?.kind === 'plan') s.set({ plan: { ...s.plan, chosen: alternative } }) }
  }

  return (
    <div className="sp">
      {header}
      {open && (
        <>
          <div className="sp__alts" role="tablist">
            {schedule.data.alternatives.map((_, i) => (
              <button key={i} role="tab" aria-selected={alternative === i} className={`seg${alternative === i ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ alternative: i, activeActivity: null })}>
                {String.fromCharCode(65 + i)}{chosen === i && <span className="seg__dot" title="Chosen plan" />}
              </button>
            ))}
            <button className={`seg seg--play${playing ? ' is-on' : ''}`} onClick={play} disabled={!dayRoute?.legs.length}>{playing ? 'Stop' : 'Walk the day'}</button>
          </div>
          {schedule.data.status !== 'feasible' && (
            <div className="sp__empty"><p className="sp__empty-title">No feasible plan</p>{(schedule.data.explanations as { code?: string; detail?: string }[]).map((x, i) => <p key={i} className="note">{x.code}: {x.detail}</p>)}</div>
          )}
          <ol className="timeline">
            {acts.map((a) => {
              const b = registry.byFacilityId.get(a.facility_id)
              const li = legFor(a.id)
              const local = li >= 0 ? dayRoute!.legs[li] : null
              const leg = backendLeg(a.id)
              const secs = leg?.duration_seconds ?? null
              const meters = leg?.distance_meters ?? local?.route.meters ?? null
              const mins = secs != null ? secs / 60 : meters ? walkMinutes(meters) : null
              const occ = a.forecast?.mean
              return (
                <li key={a.id} className={`${a.end < nowIso ? 'is-past' : ''}${a.start <= nowIso && a.end > nowIso ? ' is-now' : ''}${active === a.id || (b && selectedId === b.id) ? ' is-active' : ''}`}>
                  <button className="act" onClick={() => { const s = useStore.getState(); s.set({ activeActivity: a.id }); if (b) s.select(b.id) }}>
                    <span className="act__time num">{t(a.start)}<br /><span className="muted">{t(a.end)}</span></span>
                    <span className={`act__bar${a.fixed ? ' is-fixed' : ''}`} />
                    <span className="act__body">
                      <span className="act__title">{a.title}</span>
                      <span className="act__meta">
                        <span>{KIND[a.kind] ?? a.kind}</span>
                        <span>{b?.short ?? (a as { location?: string }).location ?? 'Location unresolved'}</span>
                        <span className="muted">{a.fixed ? 'Fixed' : 'Suggested'}</span>
                        {occ != null && a.forecast?.unit === 'fraction' && <span className="num">{Math.round(occ * 100)}% <span className="muted">{a.forecast.status}</span></span>}
                      </span>
                    </span>
                  </button>
                  {(leg || local) && (
                    <button className={`leg${dayRoute?.activeLeg === li ? ' is-on' : ''}`} disabled={li < 0} onClick={() => { const s = useStore.getState(); s.select(null); s.set({ level: 'campus', layers: { ...s.layers, routes: true }, dayRoute: { ...s.dayRoute!, activeLeg: s.dayRoute!.activeLeg === li ? null : li } }); s.fly({ kind: 'route' }) }}>
                      <span className="leg__line" />
                      <span className="num">{mins != null ? `${Math.round(mins)} min walk` : 'Travel unknown'}{meters ? ` · ${(meters / 1000).toFixed(1)} km` : ''}</span>
                      <span className="muted">{leg ? leg.status : 'estimate'}</span>
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
          <div className="why">
            {alt?.explanation && <p>{alt.explanation.objective}</p>}
            {alt?.explanation.omitted_activities.length ? <p className="note">Not placed: {alt.explanation.omitted_activities.join(', ')}</p> : null}
          </div>
          <div className="sp__foot">
            {demo ? <button className="btn" onClick={exitDemo}>Exit demo</button> : (
              <button className="btn btn--primary" disabled={saving || chosen === alternative} onClick={choose}>{chosen === alternative ? `Plan ${String.fromCharCode(65 + alternative)} chosen` : `Use plan ${String.fromCharCode(65 + alternative)}`}</button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

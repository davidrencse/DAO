import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { walkMinutes } from '../geo'
import { choosePlan, live, replanDay } from '../data/api'
import { readChosen, readGoals, writeChosen } from '../data/goals'

const KIND: Record<string, string> = { class: 'Class', meeting: 'Meeting', personal: 'Personal', study: 'Study', gym: 'Gym', meal: 'Meal', event: 'Event', lab: 'Lab', break: 'Break' }
const t = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '').toLowerCase()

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
  const [reason, setReason] = useState('')
  const [proposal, setProposal] = useState<{ result: import('../data/types').ScheduleResult; changes: string[] } | null>(null)
  const timer = useRef<number | null>(null)
  useEffect(() => () => { if (timer.current) clearInterval(timer.current) }, [])


  if (!registry || !schedule) return null
  const alt = schedule.data.alternatives[alternative]
  const acts = alt?.activities ?? []
  const legFor = (fromId: string) => dayRoute?.legs.findIndex((l) => l.from === fromId) ?? -1
  const backendLeg = (fromId: string) => alt?.travel.find((l) => l.from_activity_id === fromId)
  const nowIso = new Date().toISOString()
  const chosen = (plan?.kind === 'plan' && !demo ? plan.chosen : null) ?? readChosen(schedule.data.date, schedule.data.id)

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
    if (!schedule) return
    setSaving(true)
    writeChosen(schedule.data.date, schedule.data.id, alternative)
    if (live('dailyPlans')) await choosePlan(schedule.data.date, schedule.data.id, alternative).catch(() => false)
    setSaving(false)
    const s = useStore.getState()
    s.set({ plan: { kind: 'plan', result: schedule, chosen: alternative } })
  }

  const replan = async () => {
    if (!schedule || !reason) return
    setSaving(true)
    const before = schedule.data.alternatives[chosen ?? alternative]?.activities ?? []
    const next = await replanDay(schedule.data.date, readGoals(schedule.data.date), schedule.data.id, [reason])
    const after = next.alternatives[0]?.activities ?? []
    const byId = new Map(before.map((a) => [a.id, a]))
    const changes = after.flatMap((a) => {
      const b = byId.get(a.id)
      if (!b) return [`Added ${a.title} at ${t(a.start)}`]
      if (b.start !== a.start || b.facility_id !== a.facility_id) return [`Moved ${a.title}: ${t(b.start)} → ${t(a.start)}${b.facility_id !== a.facility_id ? ` · ${registry.byFacilityId.get(a.facility_id)?.short ?? 'new place'}` : ''}`]
      return []
    })
    before.forEach((b) => { if (!after.find((a) => a.id === b.id)) changes.push(`Removed ${b.title}`) })
    setProposal({ result: next, changes })
    setSaving(false)
  }

  const accept = () => {
    if (!proposal) return
    const s = useStore.getState()
    s.set({ schedule: { data: proposal.result, status: 'predicted', source: 'DAO planner' }, alternative: 0, plan: { kind: 'plan', result: { data: proposal.result, status: 'predicted', source: 'DAO planner' }, chosen: null } })
    setProposal(null); setReason('')
  }

  return (
    <div className="sp">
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
            <button className="btn btn--primary" disabled={saving || chosen === alternative} onClick={choose}>{chosen === alternative ? `Plan ${String.fromCharCode(65 + alternative)} in use` : `Use plan ${String.fromCharCode(65 + alternative)}`}</button>
          </div>
          <div className="replan">
            <label><span>Something changed?</span>
              <select value={reason} onChange={(e) => setReason(e.target.value)}>
                <option value="">Choose a reason</option>
                <option value="closure">A place is closed</option>
                <option value="congestion">Too crowded</option>
                <option value="room_change">Room changed</option>
                <option value="event_cancelled">Event cancelled</option>
                <option value="transport_delay">Running late</option>
                <option value="student_change">My plans changed</option>
              </select>
            </label>
            <button className="btn" disabled={!reason || saving} onClick={replan}>Replan</button>
          </div>
          {proposal && (
            <div className="proposal">
              <strong>Proposed changes</strong>
              {proposal.changes.length ? <ul>{proposal.changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="note">Your current plan still works — nothing needs to move.</p>}
              <div className="actions"><button className="btn btn--primary" onClick={accept} disabled={!proposal.changes.length}>Accept</button><button className="btn" onClick={() => setProposal(null)}>Keep current</button></div>
            </div>
          )}
          <div>
          </div>
        </>
      )}
    </div>
  )
}

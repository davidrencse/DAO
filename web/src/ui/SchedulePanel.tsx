import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useStore } from '../state/store'
import { walkMinutes } from '../geo'
import { changePlanInChat, choosePlan, live, previewClosure, replanDay } from '../data/api'
import type { ScheduleResult } from '../data/types'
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
  const [chat, setChat] = useState('')
  const [reply, setReply] = useState('')
  const [todoistUrl, setTodoistUrl] = useState('')
  const original = useRef<{ data: ScheduleResult; index: number } | null>(null)
  const [proposal, setProposal] = useState<{ result: import('../data/types').ScheduleResult; changes: string[] } | null>(null)
  const timer = useRef<number | null>(null)
  useEffect(() => () => { if (timer.current) clearInterval(timer.current) }, [])


  if (!registry || !schedule) return null
  const alt = schedule.data.alternatives[alternative]
  const titles: Record<string, string> = JSON.parse(localStorage.getItem('dao.goalTitles') ?? '{}')
  const omittedNames = (alt?.explanation.omitted_activities ?? []).map((id) => titles[id] ?? schedule.data.alternatives.flatMap((x) => x.activities).find((a) => a.id === id)?.title ?? (id.startsWith('event-') ? 'an event' : id.replace(/^pref-/, '')))
  const fixedCount = alt?.activities.filter((a) => a.fixed).length ?? 0
  const planned = (alt?.activities.length ?? 0) - fixedCount
  const walk = Math.round((alt?.travel ?? []).reduce((t, l) => t + (l.duration_seconds ?? 0), 0) / 60)
  const raw = alt?.explanation.objective ?? ''
  const summary = raw && !/^Activity priority/i.test(raw) ? raw : `${planned} plan${planned === 1 ? '' : 's'} fit around ${fixedCount} class${fixedCount === 1 ? '' : 'es'}${walk ? `, about ${walk} min of walking` : ''}. Busy times and travel are avoided where possible.`
  const acts = alt?.activities ?? []
  const legFor = (fromId: string) => dayRoute?.legs.findIndex((l) => l.from === fromId) ?? -1
  const backendLeg = (fromId: string) => alt?.travel.find((l) => l.from_activity_id === fromId)
  const now = Date.now()
  const livePlan = schedule.data.status === 'feasible' && !demo && !schedule.data.simulation && schedule.data.student_id !== 'local'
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
    try {
      if (livePlan) {
        const saved = await choosePlan(schedule.data.date, schedule.data.id, alternative)
        setTodoistUrl(saved.todoist?.url ?? '')
        setReply('Plan approved and sent to Todoist.')
      }
      writeChosen(schedule.data.date, schedule.data.id, alternative)
      useStore.getState().set({ plan: { kind: 'plan', result: schedule, chosen: alternative } })
    } catch (error) { setReply(String((error as { body?: { detail?: string } }).body?.detail ?? error)) }
    finally { setSaving(false) }
  }

  const replan = async () => {
    if (!schedule || !reason) return
    setSaving(true)
    const before = schedule.data.alternatives[chosen ?? alternative]?.activities ?? []
    let next: ScheduleResult
    try { next = await replanDay(schedule.data, readGoals(schedule.data.date), chosen ?? alternative, [reason]) }
    catch (error) { setReply(String(error)); setSaving(false); return }
    if (next.status !== 'feasible') { setReply('No revised plan fits. Your current plan is unchanged.'); setSaving(false); return }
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

  function showDraft(data: ScheduleResult, index = 0) {
    const result = { data, status: data.status === 'feasible' ? 'predicted' as const : 'unavailable' as const, source: data.simulation ? 'Closure simulation' : 'DAO planner' }
    useStore.getState().set({ schedule: result, plan: { kind: 'plan', result, chosen: null }, alternative: index, activeActivity: null })
  }

  async function submitChat(event: FormEvent) {
    event.preventDefault()
    if (!schedule || !livePlan || !chat.trim()) return
    setSaving(true); setReply('Rebuilding your day…')
    try {
      const response = await changePlanInChat(schedule.data.date, schedule.data.id, alternative, chat.trim())
      setReply(response.message)
      if (response.schedule) { showDraft(response.schedule); setChat('') }
    } catch (error) { setReply(String((error as { body?: { detail?: string } }).body?.detail ?? error)) }
    finally { setSaving(false) }
  }

  async function simulate() {
    if (!schedule) return
    setSaving(true); setReply('Simulating closure…')
    try {
      const next = await previewClosure(schedule.data.date, schedule.data.id, alternative)
      original.current = { data: schedule.data, index: alternative }
      showDraft(next)
      setReply('Simulation only. Your saved plan is unchanged.')
    } catch (error) { setReply(String((error as { body?: { detail?: string } }).body?.detail ?? error)) }
    finally { setSaving(false) }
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
          {schedule.data.quick_plan && <p className="note" role="status">{schedule.data.quick_plan.todoist.status === 'refreshed' ? `Todoist refreshed · ${schedule.data.quick_plan.todoist.imported} open` : schedule.data.quick_plan.todoist.status === 'cached' ? 'Using last Todoist sync' : 'Using DAO tasks'}</p>}
          {schedule.data.simulation && <p className="note">Simulation: {schedule.data.simulation.facility} closed {t(schedule.data.simulation.start)}–{t(schedule.data.simulation.end)}.</p>}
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
                <li key={a.id} className={`${Date.parse(a.end) <= now ? 'is-past' : ''}${Date.parse(a.start) <= now && Date.parse(a.end) > now ? ' is-now' : ''}${active === a.id || (b && selectedId === b.id) ? ' is-active' : ''}`}>
                  <button className="act" onClick={() => { const s = useStore.getState(); s.set({ activeActivity: a.id }); if (b) s.select(b.id) }}>
                    <span className="act__time num">{t(a.start)}<br /><span className="muted">{t(a.end)}</span></span>
                    <span className={`act__bar${a.fixed ? ' is-fixed' : ''}`} />
                    <span className="act__body">
                      <span className="act__title">{a.title}</span>
                      <span className="act__meta">
                        <span>{KIND[a.kind] ?? a.kind}</span>
                        <span>{b?.short ?? (a as { location?: string }).location ?? 'Location unresolved'}</span>
                        <span className="muted">{a.fixed ? 'Fixed' : 'Suggested'}</span>
                        {a.estimated_minutes != null && <span>{a.estimated_minutes} min assumed</span>}
                        {a.late && <span>Past due</span>}
                        {occ != null && a.forecast?.unit === 'fraction' && <span className="num">{Math.round(occ * 100)}% <span className="muted">{a.forecast.status}</span></span>}
                      </span>
                    </span>
                  </button>
                  {a.todoist_url && <a className="link-btn" href={a.todoist_url} target="_blank" rel="noreferrer">Open task in Todoist</a>}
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
            {alt && <p>{summary}</p>}
            {omittedNames.length ? <p className="note">Couldn’t fit {omittedNames.join(', ')} — try a shorter length, another place or another day.</p> : null}
          </div>
          {schedule.data.differences?.length ? <div className="why"><strong>What changed</strong>{schedule.data.differences.map(d => <p key={d.activity_id}>{d.after?.title ?? d.before?.title}: {d.change}{d.after && d.change !== 'removed' ? ` · ${t(d.after.start)}` : ''}</p>)}</div> : null}
          {reply && <p className="note" role="status">{reply}</p>}
          {todoistUrl && <a className="link-btn" href={todoistUrl} target="_blank" rel="noreferrer">Open approved plan in Todoist</a>}
          <div className="sp__actions">
            {livePlan && live('planChat') && (
              <form className="ask" onSubmit={submitChat}>
                <label htmlFor="ask-dao">Ask DAO to change this day</label>
                <div className="ask__field">
                  <input id="ask-dao" value={chat} onChange={e => setChat(e.target.value)} maxLength={1000} placeholder="Skip Physics and work out after 5pm" />
                  <button aria-label="Send" disabled={saving || !chat.trim()}><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden><path d="M3 8h10M9 4l4 4-4 4" /></svg></button>
                </div>
              </form>
            )}
            <button className="btn btn--primary sp__use" disabled={saving || chosen === alternative || schedule.data.status !== 'feasible' || demo || !!schedule.data.simulation} onClick={choose}>{chosen === alternative ? `Plan ${String.fromCharCode(65 + alternative)} in use` : `Approve & send plan ${String.fromCharCode(65 + alternative)} to Todoist`}</button>
            <div className="sp__row">
              <button className="btn" disabled={!acts.length} onClick={() => exportIcs(schedule.data.date, acts, registry)}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M8 2v8M5 7l3 3 3-3M2.5 11v2.5h11V11" /></svg>Export .ics
              </button>
              {livePlan && live('closurePreview') && acts.some(a => !a.fixed && Date.parse(a.start) > now) && <button className="btn" disabled={saving} onClick={simulate}>Simulate closure</button>}
              {schedule.data.simulation && original.current && <button className="btn" onClick={() => { const saved = original.current; if (saved) showDraft(saved.data, saved.index); original.current = null; setReply('') }}>Restore original</button>}
            </div>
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
            <button className="btn" disabled={!reason || saving || !!schedule.data.simulation || schedule.data.status !== 'feasible' || demo} onClick={replan}>Replan</button>
          </div>
          {proposal && (
            <div className="proposal">
              <strong>Proposed changes</strong>
              {proposal.changes.length ? <ul>{proposal.changes.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="note">Your current plan still works — nothing needs to move.</p>}
              <div className="actions"><button className="btn btn--primary" onClick={accept} disabled={!proposal.changes.length}>Accept</button><button className="btn" onClick={() => setProposal(null)}>Keep current</button></div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function exportIcs(date: string, acts: import('../data/types').ScheduledActivity[], registry: import('../data/registry').Registry) {
  const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/[,;]/g, (m) => '\\' + m).replace(/\n/g, '\\n')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//DAO//Campus planner//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:DAO plan ' + date]
  for (const a of acts) {
    const b = registry.byFacilityId.get(a.facility_id)
    lines.push('BEGIN:VEVENT', `UID:${a.id.replace(/[^A-Za-z0-9-]/g, '')}-${date}@dao`, `DTSTAMP:${stamp(new Date().toISOString())}`, `DTSTART:${stamp(a.start)}`, `DTEND:${stamp(a.end)}`, `SUMMARY:${esc(a.title)}`, ...(b ? [`LOCATION:${esc(b.name + ', ' + b.address)}`] : []), `DESCRIPTION:${esc(a.fixed ? 'Class' : 'Planned with DAO')}`, 'END:VEVENT')
  }
  lines.push('END:VCALENDAR')
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: `dao-plan-${date}.ics` })
  document.body.appendChild(link); link.click(); link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

import { useEffect, useRef, useState, type FormEvent } from 'react'
import { campusTimestamp, hasPlannerProfile, plannerCall, PlannerError, plannerProfile, type Choice, type Goal, type ImportResult, type Issue, type Meeting, type PlanResult, type Task } from '../data/planner'
import { fixtureSchedule } from '../data/fixtures'
import { nyParts } from '../data/hours'
import { useStore } from '../state/store'

const fields = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); return new FormData(event.currentTarget) }
const value = (form: FormData, key: string) => String(form.get(key) ?? '').trim()
const dayKey = 'dao.planner.date'

function manualMeeting(form: FormData): Meeting {
  const start = value(form, 'start'), until = value(form, 'until')
  if (until && until < start.slice(0, 10)) throw new Error('The repeat end must not precede the first meeting.')
  const rrule = until ? 'FREQ=WEEKLY;UNTIL=' + campusTimestamp(`${until}T23:59`).replace(/[-:]/g, '').replace('.000', '') : undefined
  return { external_id: crypto.randomUUID(), title: value(form, 'title'), kind: value(form, 'kind'), start: campusTimestamp(start), end: campusTimestamp(value(form, 'end')), facility_id: value(form, 'facility') || null, rrule }
}

export default function Planner() {
  const dialog = useRef<HTMLDialogElement>(null)
  const registry = useStore(s => s.registry)
  const schedule = useStore(s => s.schedule)
  const alternative = useStore(s => s.alternative)
  const [day, setDay] = useState(() => sessionStorage.getItem(dayKey) ?? nyParts(new Date()).iso)
  const [meetings, setMeetings] = useState<Meeting[]>([])
  const [tasks, setTasks] = useState<Task[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [goals, setGoals] = useState<Goal[]>([])
  const [review, setReview] = useState<Meeting[] | null>(null)
  const [editing, setEditing] = useState(false)
  const [issues, setIssues] = useState<Issue[]>([])
  const [choice, setChoice] = useState<Choice | null>(null)
  const [estimated, setEstimated] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const working = useRef(false)
  const baseline = useRef<{ plan: PlanResult; alternative: number } | null>(null)
  const [action, setAction] = useState<'plan' | 'closure' | null>(null)
  const locations = registry?.buildings.filter(b => b.facilityId) ?? []

  function show(plan: PlanResult, index = 0) {
    useStore.getState().set({ schedule: { data: plan, status: plan.status === 'feasible' ? 'predicted' : 'unavailable', source: plan.simulation ? 'Closure simulation' : 'DAO planner' }, alternative: index, dayRoute: null, activeActivity: null })
  }

  async function run(job: () => Promise<void>) {
    if (working.current) return
    working.current = true
    setBusy(true); setNotice('')
    try { await job() } catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
    finally { working.current = false; setBusy(false) }
  }

  async function refresh(date: string, restore = false) {
    const profile = await plannerProfile()
    const [nextMeetings, nextTasks] = await Promise.all([
      plannerCall<Meeting[]>(profile, `/commitments?day=${date}`), plannerCall<Task[]>(profile, '/tasks'),
    ])
    setMeetings(nextMeetings); setTasks(nextTasks)
    setSelected(ids => ids.filter(id => nextTasks.some(t => t.id === id && t.status === 'open' && t.available !== false)))
    const saved = await plannerCall<Choice>(profile, `/daily-plans/${date}`).catch(error => {
      if (error instanceof PlannerError && error.status === 404) return null
      throw error
    })
    setChoice(saved)
    if (restore) {
      const request = (saved?.schedule as PlanResult | undefined)?.request
      setSelected((request?.task_ids ?? []).filter(id => nextTasks.some(t => t.id === id && t.status === 'open' && t.available !== false && t.estimated_minutes)))
      setGoals(request?.activities ?? [])
      setEstimated(request?.allow_estimated_travel ?? false)
      if (saved) show(saved.schedule, saved.alternative_index)
      else useStore.getState().set({ schedule: null, dayRoute: null, activeActivity: null })
    }
  }

  async function quickPlan() {
    setAction('plan')
    try {
      const profile = await plannerProfile()
      const result = await plannerCall<PlanResult>(profile, '/schedules/quick-plan', 'POST', { date: day, activities: goals })
      baseline.current = null
      show(result)
      if (result.status === 'feasible') dialog.current?.close()
    } finally { setAction(null) }
  }

  async function simulateClosure() {
    if (!schedule?.data.id || schedule.data.status !== 'feasible' || schedule.status === 'simulated' || schedule.data.simulation) return
    setAction('closure')
    try {
      const result = await plannerCall<PlanResult>(await plannerProfile(), '/schedules/simulate-closure', 'POST', { date: schedule.data.date, schedule_id: schedule.data.id, alternative_index: alternative })
      baseline.current = { plan: schedule.data, alternative }
      show(result)
    } finally { setAction(null) }
  }

  async function generate(replan: boolean) {
    const body = { date: day, task_ids: selected, activities: goals, use_default_activities: false, allow_estimated_travel: estimated, allow_simulated_forecasts: false }
    const profile = await plannerProfile()
    const result = replan && choice
      ? await plannerCall<PlanResult>(profile, '/schedules/replan', 'POST', { day: body, previous_schedule_id: choice.schedule_id, previous_alternative_index: choice.alternative_index, reasons: ['student_change'] })
      : await plannerCall<PlanResult>(profile, '/schedules/day', 'POST', body)
    show(result)
    if (result.status === 'feasible') dialog.current?.close()
    else setNotice(result.explanations.map(reason => reason.detail ?? reason.code.replaceAll('_', ' ')).join(' · ') || 'No feasible plan.')
    if (result.differences) setNotice(result.differences.length ? `${result.differences.length} changes proposed. The saved plan is unchanged.` : 'No changes from the saved plan.')
  }

  async function commit(items: Meeting[]) {
    const next = await plannerCall<ImportResult>(await plannerProfile(), '/commitments/import', 'POST', { mode: 'commit', format: 'json', items })
    setIssues(next.issues)
    if (next.status === 'imported') { setReview(null); await refresh(day); setNotice(`${next.items.length} commitments saved.`) }
  }

  const restoreOnLoad = useRef(() => { if (hasPlannerProfile()) void run(() => refresh(day, true)) })
  useEffect(() => { restoreOnLoad.current() }, [])

  const pickLocation = (selectedId?: string | null) => <><option value="">Unresolved location</option>{locations.map(b => <option key={b.id} value={b.facilityId}>{b.short}</option>)}{selectedId && !locations.some(b => b.facilityId === selectedId) && <option value={selectedId}>Existing campus facility</option>}</>

  return <>
    <div className="planner-launch" aria-label="Day planning actions">
      <button className="seg is-on" disabled={busy} onClick={() => void run(quickPlan)}>{action === 'plan' ? 'Planning…' : 'Plan my day'}</button>
      {schedule?.data.simulation && baseline.current ? <button className="seg" disabled={busy} onClick={() => { const original = baseline.current; if (original) show(original.plan, original.alternative); baseline.current = null }}>Restore original</button> : schedule?.data.status === 'feasible' && schedule.status !== 'simulated' && schedule.data.alternatives[alternative]?.activities.some(a => !a.fixed && Date.parse(a.start) > Date.now()) && <button className="seg" disabled={busy} onClick={() => void run(simulateClosure)}>{action === 'closure' ? 'Simulating…' : 'Simulate closure'}</button>}
      <button className="seg" onClick={() => { dialog.current?.showModal(); void run(() => refresh(day, !schedule)) }}>Day planner</button>
      {notice && !dialog.current?.open && <span className="mono planner-launch__notice" role="status">{notice}</span>}
    </div>
    <dialog className="planner-dialog" ref={dialog} aria-labelledby="planner-title">
      <header><div><span className="mono muted">DAO / DAY CONTROL</span><h2 id="planner-title">Plan your day</h2></div><button className="seg" onClick={() => dialog.current?.close()}>Close</button></header>
      <fieldset disabled={busy}>
        <label>Date <input type="date" required value={day} onChange={e => { const date = e.target.value; if (date) { sessionStorage.setItem(dayKey, date); setDay(date); setReview(null); setIssues([]); void run(() => refresh(date, true)) } }} /></label>
        {choice && <p>{choice.stale ? 'Saved plan needs review: inputs changed.' : `Saved plan ${String.fromCharCode(65 + choice.alternative_index)}.`}</p>}
        {notice && <p role="status" className="planner-notice">{notice}</p>}
        {busy && <p role="status">Working…</p>}
        <details open><summary>01 / Commitments · {meetings.length}</summary>
          <ul>{meetings.map((m, i) => <li key={i}>{new Date(m.start).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' })} · {m.title}{!m.facility_id && ' · location unresolved'}</li>)}</ul>
          <form onSubmit={event => { const form = fields(event); void run(() => commit([manualMeeting(form)])) }}>
            <input name="title" placeholder="Commitment title" aria-label="Commitment title" required />
            <select name="kind" aria-label="Commitment type"><option>class</option><option>meeting</option><option>personal</option></select>
            <label>Start (NYU) <input name="start" type="datetime-local" defaultValue={`${day}T09:00`} required key={`${day}-start`} /></label>
            <label>End (NYU) <input name="end" type="datetime-local" defaultValue={`${day}T10:00`} required key={`${day}-end`} /></label>
            <label>Repeat weekly through <input name="until" type="date" min={day} /></label>
            <select name="facility" aria-label="Campus building">{pickLocation()}</select><button className="seg">Add commitment</button>
          </form>
          <button className="seg" onClick={() => void run(async () => { const rows = await plannerCall<(Meeting & { id: string; provenance: unknown })[]>(await plannerProfile(), '/commitments'); setReview(rows.filter(row => row.external_id.startsWith('dao-calendar:')).map(({ id: _id, provenance: _provenance, ...row }) => row)); setEditing(true); setIssues([]) })}>Edit timetable</button>
          <label>Preview calendar <input type="file" accept=".ics,text/calendar" onChange={e => { const file = e.target.files?.[0]; if (file) void run(async () => { if (file.size > 2_000_000) throw new Error('Calendar exceeds 2 MB.'); const result = await plannerCall<ImportResult>(await plannerProfile(), '/commitments/import', 'POST', { mode: 'preview', format: 'ics', content: await file.text() }); setEditing(false); setReview(result.items); setIssues(result.issues) }) }} /></label>
          {issues.length > 0 && <ul>{issues.map((issue, i) => <li key={i}>{issue.record}: {issue.reason}</li>)}</ul>}
          {review && <div className="planner-review"><p>{editing ? 'Changes apply to the entire recurring entry. Skipping a row does not delete it.' : `Review ${review.length} timed entries. Only the listed entries will be imported.`}</p>{review.map((m, i) => <div key={i}><input aria-label="Imported title" value={m.title} onChange={e => setReview(review.map((r, n) => n === i ? { ...r, title: e.target.value } : r))} /><span>{m.start}{m.location && ` · ${m.location}`}</span><select aria-label="Match campus building" value={m.facility_id ?? ''} onChange={e => setReview(review.map((r, n) => n === i ? { ...r, facility_id: e.target.value || null } : r))}>{pickLocation(m.facility_id)}</select>{editing && <select aria-label="Commitment status" value={m.status ?? 'confirmed'} onChange={e => setReview(review.map((r, n) => n === i ? { ...r, status: e.target.value } : r))}><option value="confirmed">Keep</option><option value="cancelled">Cancel</option></select>}<button className="seg" onClick={() => setReview(review.filter((_, n) => n !== i))}>Skip</button></div>)}<button className="seg" disabled={!review.length} onClick={() => void run(() => commit(review))}>{editing ? 'Save edits' : 'Import reviewed entries'}</button></div>}
        </details>
        <details open><summary>02 / Tasks · {selected.length} selected</summary>
          <button className="seg" onClick={() => void run(async () => { await plannerCall(await plannerProfile(), '/tasks/import/todoist', 'POST'); await refresh(day) })}>Refresh Todoist</button>
          <ul>{tasks.filter(t => t.status === 'open' && t.available !== false).map(t => <li key={t.id}><label><input type="checkbox" disabled={!t.estimated_minutes} checked={selected.includes(t.id)} onChange={e => setSelected(e.target.checked ? [...selected, t.id] : selected.filter(id => id !== t.id))} /> {t.title} {t.estimated_minutes ? `· ${t.estimated_minutes} min` : ''}</label>
            <form onSubmit={e => { const f = fields(e); void run(async () => { await plannerCall(await plannerProfile(), `/tasks/${t.id}`, 'PATCH', { estimated_minutes: Number(f.get('minutes')) }); await refresh(day) }) }}><input type="number" aria-label={`Minutes for ${t.title}`} name="minutes" defaultValue={t.estimated_minutes ?? ''} min="5" max="480" placeholder="Minutes" required /><button className="seg">Set effort</button>{t.source === 'manual' && <button type="button" className="seg" onClick={() => void run(async () => { await plannerCall(await plannerProfile(), `/tasks/${t.id}`, 'PATCH', { status: 'completed' }); await refresh(day) })}>Done</button>}</form></li>)}</ul>
          <form onSubmit={e => { const f = fields(e); const form = e.currentTarget; void run(async () => { await plannerCall(await plannerProfile(), '/tasks', 'POST', { title: value(f, 'title'), estimated_minutes: Number(f.get('minutes')), due_on: value(f, 'due') || null }); form.reset(); await refresh(day) }) }}><input name="title" aria-label="Task title" placeholder="Task title" required /><input name="minutes" aria-label="Effort in minutes" type="number" min="5" max="480" placeholder="Minutes" required /><label>Due <input name="due" type="date" /></label><button className="seg">Add task</button></form>
        </details>
        <details><summary>03 / Activities · {goals.length}</summary>
          <ul>{goals.map(g => <li key={g.id}>{g.title} · {g.duration_minutes} min <button className="seg" onClick={() => setGoals(goals.filter(a => a.id !== g.id))}>Remove</button></li>)}</ul>
          <form onSubmit={e => { const f = fields(e); const kind = value(f, 'kind'); setGoals([...goals, { id: crypto.randomUUID(), title: kind[0].toUpperCase() + kind.slice(1), kind, duration_minutes: Number(f.get('minutes')), required: f.has('required') }]) }}><select name="kind" aria-label="Activity type"><option>study</option><option>gym</option><option>meal</option><option>break</option></select><input name="minutes" aria-label="Activity minutes" type="number" min="5" max="480" defaultValue="45" required /><label><input name="required" type="checkbox" /> Must fit</label><button className="seg">Add activity</button></form>
        </details>
        <footer><label><input type="checkbox" checked={estimated} onChange={e => setEstimated(e.target.checked)} /> Allow estimated walking</label><div>
          <button className="seg is-on" onClick={() => void run(() => generate(false))}>Generate plan</button>
          {choice && <button className="seg" onClick={() => void run(() => generate(true))}>Replan saved day</button>}
          {schedule?.data.date === day && schedule.status !== 'simulated' && !schedule.data.simulation && schedule.data.status === 'feasible' && <button className="seg" onClick={() => void run(async () => { const saved = await plannerCall<Choice>(await plannerProfile(), `/daily-plans/${day}`, 'PUT', { schedule_id: schedule.data.id, alternative_index: alternative }); setChoice(saved); setNotice('Plan saved.') })}>Use plan {String.fromCharCode(65 + alternative)}</button>}
          {choice && !choice.stale && <button className="seg" onClick={() => void run(async () => { const blob = await plannerCall<Blob>(await plannerProfile(), `/daily-plans/${day}/calendar.ics`); const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = `dao-${day}.ics`; link.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000) })}>Export .ics</button>}
          {registry && <button className="seg" onClick={() => { const ids = Object.fromEntries(locations.map(b => [b.id, b.facilityId!])); useStore.getState().set({ schedule: { data: fixtureSchedule(day, ids), status: 'simulated', source: 'Explicit sample day' }, alternative: 0, dayRoute: null, activeActivity: null }); dialog.current?.close() }}>View sample</button>}
        </div></footer>
      </fieldset>
    </dialog>
  </>
}
import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { buildDay, importClasses, listClasses, live, type ClassRow, type Goal, type ImportResult } from '../data/api'
import { nyParts } from '../data/hours'
import SchedulePanel from './SchedulePanel'

const DAYS = [['MO', 'Mon'], ['TU', 'Tue'], ['WE', 'Wed'], ['TH', 'Thu'], ['FR', 'Fri'], ['SA', 'Sat'], ['SU', 'Sun']] as const
const KINDS: { kind: Goal['kind']; label: string; cats: string[] }[] = [
  { kind: 'study', label: 'Study', cats: ['library', 'student_center', 'academic'] },
  { kind: 'gym', label: 'Workout', cats: ['gym'] },
  { kind: 'meal', label: 'Meal', cats: ['dining', 'student_center'] },
  { kind: 'lab', label: 'Lab / build', cats: ['lab', 'academic'] },
  { kind: 'event', label: 'Event', cats: ['student_center', 'academic', 'library'] },
  { kind: 'break', label: 'Break', cats: ['student_center', 'dining'] },
]

const t = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '').toLowerCase()
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }

function nyOffset(date: string) {
  const d = new Date(date + 'T12:00:00Z')
  const name = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5'
  const m = name.match(/GMT([+-])(\d+)(?::(\d+))?/)
  return m ? `${m[1]}${m[2].padStart(2, '0')}:${(m[3] ?? '00').padStart(2, '0')}` : '-05:00'
}

const GOALS_KEY = (date: string) => `dao.goals.${date}`

function useGoals(date: string) {
  const [goals, setGoals] = useState<Goal[]>(() => JSON.parse(localStorage.getItem(GOALS_KEY(date)) ?? '[]'))
  useEffect(() => { setGoals(JSON.parse(localStorage.getItem(GOALS_KEY(date)) ?? '[]')) }, [date])
  const save = (g: Goal[]) => { setGoals(g); localStorage.setItem(GOALS_KEY(date), JSON.stringify(g)) }
  return [goals, save] as const
}

function AddClass({ date, onDone }: { date: string; onDone: (r: ImportResult) => void }) {
  const registry = useStore((s) => s.registry)
  const places = useMemo(() => (registry?.buildings ?? []).filter((b) => b.facilityId).sort((a, b) => a.name.localeCompare(b.name)), [registry])
  const [title, setTitle] = useState('')
  const [facility, setFacility] = useState('')
  const [location, setLocation] = useState('')
  const [days, setDays] = useState<string[]>([])
  const [start, setStart] = useState('09:30')
  const [end, setEnd] = useState('10:45')
  const [from, setFrom] = useState(date)
  const [until, setUntil] = useState(addDays(date, 120))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const valid = title.trim() && days.length && start < end && from <= until && (facility || location.trim())

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!valid) return
    const order = DAYS.map(([k]) => k)
    let first = from
    for (let i = 0; i < 7; i++) {
      const d = addDays(from, i)
      const wd = (new Date(d + 'T12:00:00Z').getUTCDay() + 6) % 7
      if (days.includes(order[wd])) { first = d; break }
    }
    const off = nyOffset(first)
    const meeting = {
      external_id: `${title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${days.join('').toLowerCase()}-${start.replace(':', '')}`,
      title: title.trim(),
      start: `${first}T${start}:00${off}`,
      end: `${first}T${end}:00${off}`,
      ...(facility ? { facility_id: facility } : { location: location.trim() }),
      rrule: `FREQ=WEEKLY;BYDAY=${days.join(',')};UNTIL=${until.replace(/-/g, '')}T235959Z`,
    }
    setBusy(true); setError(null)
    try { onDone(await importClasses('json', JSON.stringify([meeting]))) } catch (err) { setError(String((err as { body?: { detail?: string } }).body?.detail ?? err)) }
    setBusy(false)
  }

  return (
    <form className="form" onSubmit={submit}>
      <label><span>Course</span><input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. CS-UY 1134 Data Structures" /></label>
      <label><span>Building</span>
        <select value={facility} onChange={(e) => setFacility(e.target.value)}>
          <option value="">Other / not listed</option>
          {places.map((b) => <option key={b.id} value={b.facilityId}>{b.name}</option>)}
        </select>
      </label>
      {!facility && <label><span>Location</span><input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Building name as written on your schedule" /></label>}
      <fieldset className="days"><legend>Days</legend>
        {DAYS.map(([k, l]) => <button type="button" key={k} className={days.includes(k) ? 'is-on' : ''} aria-pressed={days.includes(k)} onClick={() => setDays(days.includes(k) ? days.filter((d) => d !== k) : [...days, k])}>{l}</button>)}
      </fieldset>
      <div className="form__row">
        <label><span>Starts</span><input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label><span>Ends</span><input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
      </div>
      <div className="form__row">
        <label><span>First class</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span>Last class</span><input type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
      </div>
      {error && <p className="form__error">{error}</p>}
      <div className="actions"><button className="btn btn--primary" disabled={!valid || busy}>{busy ? 'Saving…' : 'Save class'}</button></div>
    </form>
  )
}

function AddGoal({ onAdd }: { onAdd: (g: Goal) => void }) {
  const registry = useStore((s) => s.registry)
  const [kind, setKind] = useState<Goal['kind']>('study')
  const [title, setTitle] = useState('')
  const [duration, setDuration] = useState(60)
  const [place, setPlace] = useState('')
  const [required, setRequired] = useState(false)
  const k = KINDS.find((x) => x.kind === kind)!
  const places = useMemo(() => (registry?.buildings ?? []).filter((b) => b.facilityId && k.cats.includes(b.category)), [registry, k])
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault()
      const ids = place ? [place] : places.map((p) => p.facilityId!)
      onAdd({ id: `${kind}-${Date.now().toString(36)}`, title: title.trim() || k.label, kind, duration_minutes: duration, facility_ids: ids.slice(0, 12), required })
      setTitle(''); setPlace('')
    }}>
      <div className="chips">
        {KINDS.map((x) => <button type="button" key={x.kind} className={kind === x.kind ? 'is-on' : ''} onClick={() => { setKind(x.kind); setPlace('') }}>{x.label}</button>)}
      </div>
      <label><span>Name</span><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={k.label} /></label>
      <div className="form__row">
        <label><span>Length</span>
          <select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>{[30, 45, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} h`}</option>)}</select>
        </label>
        <label><span>Where</span>
          <select value={place} onChange={(e) => setPlace(e.target.value)}>
            <option value="">Best available</option>
            {places.map((b) => <option key={b.id} value={b.facilityId}>{b.short}</option>)}
          </select>
        </label>
      </div>
      <label className="check"><input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /><span>Must happen today</span></label>
      <div className="actions"><button className="btn">Add to plan</button></div>
    </form>
  )
}

export default function Planner() {
  const registry = useStore((s) => s.registry)
  const schedule = useStore((s) => s.schedule)
  const plan = useStore((s) => s.plan)
  const backend = useStore((s) => s.backend)
  const [date, setDate] = useState(() => nyParts(new Date()).iso)
  const [classes, setClasses] = useState<ClassRow[] | null>(null)
  const [goals, setGoals] = useGoals(date)
  const [panel, setPanel] = useState<'none' | 'class' | 'goal'>('none')
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const online = Boolean(backend?.reachable && live('classes'))

  const refresh = () => listClasses(date).then(setClasses).catch(() => setClasses(null))
  useEffect(() => { if (online) refresh() }, [date, online])

  const onImported = (r: ImportResult) => {
    if (r.status === 'imported') { setNotice(`Saved ${r.imported} class${r.imported === 1 ? '' : 'es'}.`); setPanel('none'); refresh() }
    else setNotice(`Needs review: ${r.ambiguities.map((a) => a.reason).join('; ')}`)
  }

  const importIcs = async (file: File) => {
    setNotice(null)
    try { onImported(await importClasses('ics', await file.text())) } catch (err) { setNotice(String((err as { body?: { detail?: string } }).body?.detail ?? err)) }
  }

  const build = async () => {
    setBusy(true); setNotice(null)
    try {
      const result = await buildDay(date, goals)
      useStore.getState().set({ schedule: { data: result, status: result.status === 'feasible' ? 'predicted' : 'unavailable', source: 'DAO planner' }, plan: { kind: 'plan', result: { data: result, status: 'predicted', source: 'DAO planner' }, chosen: null }, alternative: 0, demo: false })
      if (result.status !== 'feasible') setNotice('No plan fits everything — see the reasons below.')
    } catch (err) {
      setNotice(String((err as { body?: { detail?: string } }).body?.detail ?? err))
    }
    setBusy(false)
  }

  const nameOf = (id: string | null, loc: string | null) => (id && registry?.byFacilityId.get(id)?.short) || loc || 'Location needed'
  const label = new Date(date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })

  return (
    <div className="planner">
      <header className="planner__date">
        <button className="icon-btn" aria-label="Previous day" onClick={() => setDate(addDays(date, -1))}>‹</button>
        <strong>{label}</strong>
        <button className="icon-btn" aria-label="Next day" onClick={() => setDate(addDays(date, 1))}>›</button>
      </header>

      {!online && <p className="planner__offline">{plan?.kind === 'offline' ? plan.detail : 'Connecting to the DAO server…'}</p>}

      {schedule && schedule.data.date === date && <SchedulePanel />}

      <section className="planner__sec">
        <header><h4>Classes</h4><span className="muted num">{classes?.length ?? 0}</span>
          <button className="link-btn" disabled={!online} onClick={() => setPanel(panel === 'class' ? 'none' : 'class')}>{panel === 'class' ? 'Cancel' : '+ Add class'}</button>
        </header>
        {panel === 'class' && <AddClass date={date} onDone={onImported} />}
        {classes && classes.length > 0 ? (
          <ul className="rows">
            {classes.map((c) => (
              <li key={c.id}><span className="num">{t(c.start)}–{t(c.end)}</span><span>{c.title}</span><span className="muted">{nameOf(c.facility_id, c.location)}</span></li>
            ))}
          </ul>
        ) : online && panel !== 'class' && <p className="note">No classes on this day.</p>}
        <label className={`file-btn${online ? '' : ' is-disabled'}`}>
          <input type="file" accept=".ics,text/calendar" disabled={!online} onChange={(e) => { const f = e.target.files?.[0]; if (f) importIcs(f); e.target.value = '' }} />
          Import calendar (.ics)
        </label>
      </section>

      <section className="planner__sec">
        <header><h4>Plans</h4><span className="muted num">{goals.length}</span>
          <button className="link-btn" onClick={() => setPanel(panel === 'goal' ? 'none' : 'goal')}>{panel === 'goal' ? 'Cancel' : '+ Add plan'}</button>
        </header>
        {panel === 'goal' && <AddGoal onAdd={(g) => { setGoals([...goals, g]); setPanel('none') }} />}
        {goals.length > 0 && (
          <ul className="rows">
            {goals.map((g) => (
              <li key={g.id}>
                <span className="num">{g.duration_minutes} min</span>
                <span>{g.title}{g.required && <em> · required</em>}</span>
                <button className="link-btn" aria-label={`Remove ${g.title}`} onClick={() => setGoals(goals.filter((x) => x.id !== g.id))}>Remove</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {notice && <p className="planner__notice">{notice}</p>}
      <div className="planner__build">
        <button className="btn btn--primary" disabled={!online || busy} onClick={build}>{busy ? 'Planning…' : schedule?.data.date === date ? 'Rebuild my day' : 'Build my day'}</button>
      </div>
    </div>
  )
}

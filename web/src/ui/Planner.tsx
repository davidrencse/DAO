import { useEffect, useMemo, useState } from 'react'
import { useStore } from '../state/store'
import { buildDay, getBuildingPreferences, importClasses, listClasses, live, saveBuildingPreferences, type BuildingPreferences, type ClassRow, type Goal, type ImportResult } from '../data/api'
import { readGoals, writeGoals } from '../data/goals'
import { localPlan, readOrigin, type Origin } from '../data/local'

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

function useGoals(date: string) {
  const version = useStore((s) => s.goalsVersion)
  const goals = useMemo(() => readGoals(date), [date, version])
  return [goals, (g: Goal[]) => writeGoals(date, g)] as const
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
      <label><span>Course name</span><input name="course-title" autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. CS-UY 1134 Data Structures" /></label>
      <label><span>Building</span>
        <select value={facility} onChange={(e) => setFacility(e.target.value)}>
          <option value="">Other / not listed</option>
          {places.map((b) => <option key={b.id} value={b.facilityId}>{b.name}</option>)}
        </select>
      </label>
      {!facility && <label><span>Location</span><input name="class-location" autoComplete="off" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Building or room…" /></label>}
      <fieldset className="days"><legend>Repeats on</legend>
        {DAYS.map(([k, l]) => <button type="button" key={k} className={days.includes(k) ? 'is-on' : ''} aria-pressed={days.includes(k)} onClick={() => setDays(days.includes(k) ? days.filter((d) => d !== k) : [...days, k])}>{l}</button>)}
      </fieldset>
      <div className="form__row">
        <label><span>Starts</span><input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></label>
        <label><span>Ends</span><input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
      </div>
      <div className="form__row">
        <label><span>Starts on</span><input name="class-start-date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label><span>Last day</span><input name="class-end-date" type="date" value={until} onChange={(e) => setUntil(e.target.value)} /></label>
      </div>
      {start >= end && <p className="form__error">End time must be after start time.</p>}
      {from > until && <p className="form__error">Last day must be on or after the start date.</p>}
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
  const events = useStore((s) => s.events)
  const date = useStore((s) => s.planDate)
  const setDate = (d: string) => useStore.getState().set({ planDate: d })
  const [classes, setClasses] = useState<ClassRow[]>([])
  const [goals, setGoals] = useGoals(date)
  const [panel, setPanel] = useState<'none' | 'class' | 'goal'>('none')
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const backend = useStore(s => s.backend)
  const [preferred, setPreferredRaw] = useState<BuildingPreferences>(() => JSON.parse(localStorage.getItem('dao.prefs') ?? 'null') ?? { preferred_study_locations: [], preferred_gym_locations: [] })
  const setPreferred = (p: BuildingPreferences) => { setPreferredRaw(p); localStorage.setItem('dao.prefs', JSON.stringify(p)) }
  const refresh = () => listClasses(date).then(setClasses)
  useEffect(() => { refresh() }, [date, backend])
  useEffect(() => {
    if (backend?.capabilities.students) getBuildingPreferences().then((p) => { if (p.preferred_study_locations?.length || p.preferred_gym_locations?.length) setPreferred({ preferred_study_locations: p.preferred_study_locations ?? [], preferred_gym_locations: p.preferred_gym_locations ?? [] }) }).catch(() => null)
  }, [backend])
  const dayEvents = events.filter((e) => new Date(e.start).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) === date)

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
      const lib = preferred.preferred_study_locations[0], gym = preferred.preferred_gym_locations[0]
      const withPrefs = goals.map((g) => (g.kind === 'study' && lib && g.facility_ids.length !== 1 ? { ...g, facility_ids: [lib] } : g.kind === 'gym' && gym && g.facility_ids.length !== 1 ? { ...g, facility_ids: [gym] } : g))
      const auto: Goal[] = []
      if (lib && !withPrefs.some((g) => g.kind === 'study')) auto.push({ id: 'pref-study', title: `Study at ${registry?.byFacilityId.get(lib)?.short ?? 'library'}`, kind: 'study', duration_minutes: 90, facility_ids: [lib], required: false })
      if (gym && !withPrefs.some((g) => g.kind === 'gym')) auto.push({ id: 'pref-gym', title: `Workout at ${registry?.byFacilityId.get(gym)?.short ?? 'gym'}`, kind: 'gym', duration_minutes: 60, facility_ids: [gym], required: false })
      let result = await buildDay(date, [...withPrefs, ...auto])
      const all = [...withPrefs, ...auto]
      if (result.status !== 'feasible') { const fallback = localPlan(date, all, 3, classes); if (fallback.status === 'feasible') result = fallback }
      else {
        const alt = result.alternatives[0]
        const missing = all.filter((g) => alt.explanation.omitted_activities.includes(g.id))
        if (missing.length) {
          const fixedRows = alt.activities.map((a) => ({ id: a.id, title: a.title, kind: 'class', start: a.start, end: a.end, facility_id: a.facility_id, location: null }))
          const lp = localPlan(date, missing, 1, fixedRows)
          const added = lp.alternatives[0]?.activities.filter((a) => !a.fixed) ?? []
          if (added.length) {
            const activities = [...alt.activities, ...added].sort((x, y) => x.start.localeCompare(y.start))
            const still = missing.filter((g) => !added.some((a) => a.id === g.id)).map((g) => g.id)
            result = { ...result, alternatives: [{ ...alt, activities, travel: lp.alternatives[0].travel, explanation: { ...alt.explanation, omitted_activities: still } }, ...result.alternatives.slice(1)] }
          }
        }
      }
      localStorage.setItem('dao.goalTitles', JSON.stringify(Object.fromEntries(all.map((g) => [g.id, g.title]))))
      const sourced = { data: { ...result, date }, status: result.status === 'feasible' ? result.student_id === 'local' ? 'estimated' as const : 'predicted' as const : 'unavailable' as const, source: result.student_id === 'local' ? 'Offline planner' : 'DAO planner' }
      useStore.getState().set({ schedule: sourced, plan: { kind: 'plan', result: sourced, chosen: null }, alternative: 0, demo: false })
      if (result.status === 'feasible') useStore.getState().set({ section: 'timeline' })
      if (result.status !== 'feasible') setNotice('A required plan doesn’t fit — try a shorter length or another place.')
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


      <StartFrom />

      <section className="planner__sec">
        <header><h4>Classes</h4><span className="muted num">{classes.length}</span>
          <button className="link-btn" aria-expanded={panel === 'class'} onClick={() => setPanel(panel === 'class' ? 'none' : 'class')}>{panel === 'class' ? 'Cancel' : '+ Add class'}</button>
        </header>
        {panel === 'class' && <AddClass date={date} onDone={onImported} />}
        {classes.length > 0 ? (
          <ul className="rows">
            {classes.map((c) => (
              <li key={c.id}><span className="num">{t(c.start)}–{t(c.end)}</span><span className="class-title">{c.title}</span><span className="muted class-location">{nameOf(c.facility_id, c.location)}</span></li>
            ))}
          </ul>
        ) : panel !== 'class' && <p className="note">No classes on this day.</p>}
        <label className="file-btn">
          <input name="class-calendar" type="file" accept=".ics,text/calendar" aria-label="Import calendar file" onChange={(e) => { const f = e.target.files?.[0]; if (f) importIcs(f); e.target.value = '' }} />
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

      <section className="planner__sec">
        <header><h4>Preferred buildings</h4></header>
        <p className="note">DAO favors these when hours and travel allow.</p>
        <form className="form prefs" onSubmit={async e => {
          e.preventDefault()
          setBusy(true)
          setPreferred(preferred)
          try { if (live('students')) await saveBuildingPreferences(preferred) } catch {}
          setNotice('Preferences saved — Build my day will use them.')
          setBusy(false)
        }}>
          {([['Library', 'library', 'preferred_study_locations'], ['Gym', 'gym', 'preferred_gym_locations']] as const).map(([label, category, key]) => <label key={key}><span>{label}</span>
            <select value={preferred[key][0] ?? ''} onChange={e => setPreferred({ ...preferred, [key]: e.target.value ? [e.target.value] : [] })}>
              <option value="">No preference</option>
              {registry?.buildings.filter(b => b.category === category && b.facilityId).map(b => <option key={b.id} value={b.facilityId}>{b.short}</option>)}
            </select>
          </label>)}
          <div className="prefs__actions"><button className="btn" disabled={busy}>Save</button></div>
        </form>
      </section>

      <section className="planner__sec">
        <header><h4>Events</h4><span className="muted num">{dayEvents.length}</span></header>
        {dayEvents.length ? (
          <ul className="rows">
            {dayEvents.slice(0, 8).map((e) => {
              const b = e.facility_id ? registry?.byFacilityId.get(e.facility_id) : null
              const added = goals.some((g) => g.event_id === e.id)
              const mins = Math.max(15, Math.round((new Date(e.end).getTime() - new Date(e.start).getTime()) / 60000))
              return (
                <li key={e.id}>
                  <span className="num">{t(e.start)}</span>
                  <button className="row-link" onClick={() => b && useStore.getState().select(b.id)}>{e.title}<span className="muted"> · {b?.short ?? e.location ?? 'TBA'}</span></button>
                  <button className="link-btn" disabled={added} onClick={() => setGoals([...goals, { id: `event-${e.id}`, title: e.title, kind: 'event', duration_minutes: Math.min(480, mins), facility_ids: e.facility_id ? [e.facility_id] : [], required: false, event_id: e.id, earliest: e.start, latest: e.end }])}>{added ? 'Added' : 'Add'}</button>
                </li>
              )
            })}
          </ul>
        ) : <p className="note">No campus events found for this day.</p>}
      </section>

      {notice && <p className="planner__notice">{notice}</p>}
      <div className="planner__build">
        <button className={`build-btn${busy ? ' is-busy' : ''}`} disabled={busy || (!live('quickPlan') && !goals.length && !classes.length && !preferred.preferred_study_locations.length && !preferred.preferred_gym_locations.length)} onClick={build}>
          {busy ? <span className="build-btn__spin" aria-hidden /> : <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.4 3.4l2.1 2.1M10.5 10.5l2.1 2.1M3.4 12.6l2.1-2.1M10.5 5.5l2.1-2.1" /></svg>}
          <span>{busy ? 'Planning your day…' : schedule?.data.date === date ? 'Rebuild my day' : 'Build my day'}</span>
        </button>
        <p className="build-hint num">{classes.length} class{classes.length === 1 ? '' : 'es'} · {goals.length + (preferred.preferred_study_locations.length && !goals.some((g) => g.kind === 'study') ? 1 : 0) + (preferred.preferred_gym_locations.length && !goals.some((g) => g.kind === 'gym') ? 1 : 0)} plans, fit around travel and hours</p>
      </div>
    </div>
  )
}

function StartFrom() {
  const registry = useStore((s) => s.registry)
  const [origin, setOrigin] = useState<Origin | null>(() => readOrigin())
  const options = useMemo(() => {
    const all = (registry?.buildings ?? []).filter((b) => !b.parent)
    const res = all.filter((b) => b.category === 'residence').sort((a, b) => a.name.localeCompare(b.name))
    const rest = all.filter((b) => b.category !== 'residence' && !b.id.startsWith('lot-')).sort((a, b) => a.name.localeCompare(b.name))
    return { res, rest }
  }, [registry])
  const pick = (id: string) => {
    const b = registry?.byId.get(id)
    const o = b ? { id: b.id, label: b.short, x: b.x, z: b.z, facilityId: b.facilityId } : null
    setOrigin(o)
    if (o) localStorage.setItem('dao.origin', JSON.stringify(o)); else localStorage.removeItem('dao.origin')
    useStore.getState().set({ originVersion: useStore.getState().originVersion + 1 })
  }
  return (
    <section className="planner__sec start-from">
      <header><h4>Start from</h4>{origin && <button className="link-btn" onClick={() => { const b = registry?.byId.get(origin.id); if (b) useStore.getState().select(b.id) }}>Show on map</button>}</header>
      <label className="start-from__field">
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden><path d="M2.5 7.5 8 3l5.5 4.5V13a.5.5 0 0 1-.5.5H9.5V10h-3v3.5H3a.5.5 0 0 1-.5-.5z" /></svg>
        <select value={origin?.id ?? ''} onChange={(e) => pick(e.target.value)} aria-label="Starting point">
          <option value="">Choose where your day starts</option>
          <optgroup label="NYU residences">{options.res.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</optgroup>
          <optgroup label="Campus buildings">{options.rest.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</optgroup>
        </select>
      </label>
      <p className="note">Walking time from here is counted before your first stop.</p>
    </section>
  )
}

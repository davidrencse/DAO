import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useStore, type LayerKey } from '../state/store'
import Planner from './Planner'
import TodoList from './TodoList'
import SchedulePanel from './SchedulePanel'
import { importClasses, studentSession, live } from '../data/api'
import { StatusChip } from './Status'

export type Section = 'todoist' | 'search' | 'timeline' | 'plan' | 'events' | 'uploads' | 'account' | 'settings' | 'about'

const ICON: Record<Section, string> = {
  todoist: 'm3 4 2 2 3-3M10 5h4M3 10l2 2 3-3M10 11h4',
  search: 'M7 12a5 5 0 1 1 0-10 5 5 0 0 1 0 10zm4-1 4 4',
  timeline: 'M3 2v12M3 4h7M3 8h10M3 12h5',
  plan: 'M2 3h12v11H2zM2 6h12M5 1v4M11 1v4M5 9h2M5 11h4',
  events: 'M8 2a4 4 0 0 0-4 4v3l-1.5 2.5h11L12 9V6a4 4 0 0 0-4-4zM6.5 13.5a1.5 1.5 0 0 0 3 0',
  uploads: 'M8 11V2M4.5 5.5 8 2l3.5 3.5M2 11v3h12v-3',
  account: 'M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2.5 14.5c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5',
  settings: 'M8 10.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M3 13l1.4-1.4M11.6 4.4 13 3',
  about: 'M8 15A7 7 0 1 0 8 1a7 7 0 0 0 0 14zM8 7v5M8 4.5v.5',
}

const Icon = ({ d }: { d: string }) => <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>

const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }).replace(' ', '').toLowerCase()

function Uploads() {
  const [log, setLog] = useState<{ name: string; at: string; result: string }[]>(() => JSON.parse(localStorage.getItem('dao.uploads') ?? '[]'))
  const [drag, setDrag] = useState(false)
  const handle = async (file: File) => {
    const text = await file.text()
    const ext = file.name.split('.').pop()?.toLowerCase()
    let result = ''
    try {
      if (ext === 'ics') {
        const r = await importClasses('ics', text)
        result = r.status === 'imported' ? `${r.imported} classes imported` : `${r.ambiguities.length} entries need review`
      } else if (ext === 'json') {
        const r = await importClasses('json', text)
        result = `${r.imported} classes imported`
      } else if (ext === 'csv') {
        const [head, ...rows] = text.trim().split(/\r?\n/).map((l) => l.split(',').map((c) => c.trim()))
        const idx = (k: string) => head.findIndex((h) => h.toLowerCase() === k)
        const items = rows.map((r, i) => ({ external_id: `csv-${file.name}-${i}`, title: r[idx('title')], start: r[idx('start')], end: r[idx('end')], location: idx('location') >= 0 ? r[idx('location')] : undefined, rrule: idx('rrule') >= 0 ? r[idx('rrule')] : undefined }))
        const res = await importClasses('json', JSON.stringify(items))
        result = `${res.imported} classes imported`
      } else result = 'Unsupported file type'
    } catch (err) { result = String((err as { body?: { detail?: string } }).body?.detail ?? err) }
    const next = [{ name: file.name, at: new Date().toISOString(), result }, ...log].slice(0, 12)
    setLog(next)
    localStorage.setItem('dao.uploads', JSON.stringify(next))
  }
  return (
    <div className="pane">
      <label className={`dropzone${drag ? ' is-drag' : ''}`} onDragOver={(e) => { e.preventDefault(); setDrag(true) }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); Array.from(e.dataTransfer.files).forEach(handle) }}>
        <input type="file" accept=".ics,.csv,.json" multiple onChange={(e) => { Array.from(e.target.files ?? []).forEach(handle); e.target.value = '' }} />
        <Icon d={ICON.uploads} />
        <strong>Drop your class schedule</strong>
        <span>Calendar (.ics), spreadsheet (.csv) or JSON</span>
      </label>
      <p className="note">CSV columns: title, start, end, location, rrule (optional). Times as ISO, e.g. 2027-01-25T09:30:00-05:00.</p>
      {log.length > 0 && (
        <>
          <h4 className="pane__h">Recent uploads</h4>
          <ul className="rows">{log.map((l) => <li key={l.at}><span className="num muted">{new Date(l.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span><span>{l.name}</span><span className="muted">{l.result}</span></li>)}</ul>
        </>
      )}
    </div>
  )
}

function Account() {
  const [name, setName] = useState(() => localStorage.getItem('dao.name') ?? '')
  const [netid, setNetid] = useState(() => localStorage.getItem('dao.netid') ?? '')
  const [speed, setSpeed] = useState(() => localStorage.getItem('dao.walk') ?? 'normal')
  const [crowd, setCrowd] = useState(() => localStorage.getItem('dao.crowd') ?? 'avoid')
  const [session, setSession] = useState<string | null>(null)
  useEffect(() => { if (live('students')) studentSession().then((s) => setSession(s?.id ?? null)).catch(() => null) }, [])
  const save = (k: string, v: string, set: (v: string) => void) => { set(v); localStorage.setItem(k, v) }
  return (
    <div className="pane">
      <div className="profile">
        <span className="profile__avatar">{(name || 'N').slice(0, 1).toUpperCase()}</span>
        <div><strong>{name || 'NYU student'}</strong><span className="muted">{netid ? `${netid}@nyu.edu` : 'Profile on this device'}</span></div>
      </div>
      <div className="form">
        <label><span>Name</span><input value={name} onChange={(e) => save('dao.name', e.target.value, setName)} placeholder="Your name" /></label>
        <label><span>NetID</span><input value={netid} onChange={(e) => save('dao.netid', e.target.value.replace(/[^a-z0-9]/gi, ''), setNetid)} placeholder="abc123" /></label>
        <label><span>Walking pace</span><select value={speed} onChange={(e) => save('dao.walk', e.target.value, setSpeed)}><option value="relaxed">Relaxed</option><option value="normal">Normal</option><option value="brisk">Brisk</option></select></label>
        <label><span>Crowds</span><select value={crowd} onChange={(e) => save('dao.crowd', e.target.value, setCrowd)}><option value="avoid">Avoid busy times</option><option value="neutral">Don’t mind</option></select></label>
      </div>
      {session && <p className="note">Planner profile <span className="num">{session.slice(0, 8)}</span></p>}
      <button className="btn" onClick={() => { Object.keys(localStorage).filter((k) => k.startsWith('dao.')).forEach((k) => localStorage.removeItem(k)); location.reload() }}>Clear data on this device</button>
    </div>
  )
}

const OVERLAYS: { key: LayerKey; label: string }[] = [
  { key: 'labels', label: 'Building labels' },
  { key: 'status', label: 'Open now' },
  { key: 'congestion', label: 'Crowd levels' },
  { key: 'routes', label: 'Day route' },
  { key: 'lots', label: 'Highlight NYU buildings' },
]

function Settings() {
  const layers = useStore((s) => s.layers)
  const s = useStore()
  return (
    <div className="pane">
      <h4 className="pane__h">Model</h4>
      <div className="seg-row">
        <button className={`seg${!s.photo ? ' is-on' : ''}`} onClick={() => s.set({ photo: false })}>Massing</button>
        <button className={`seg${s.photo ? ' is-on' : ''}`} disabled={!__PHOTO_TILES__} onClick={() => s.set({ photo: true })}>Photoreal</button>
      </div>
      <h4 className="pane__h">View</h4>
      <div className="seg-row">
        <button className={`seg${!s.iso ? ' is-on' : ''}`} onClick={() => s.set({ iso: false })}>Perspective</button>
        <button className={`seg${s.iso ? ' is-on' : ''}`} onClick={() => s.set({ iso: true })}>Isometric</button>
      </div>
      <div className="seg-row">
        <button className={`seg${!s.dusk ? ' is-on' : ''}`} onClick={() => s.set({ dusk: false })}>Day</button>
        <button className={`seg${s.dusk ? ' is-on' : ''}`} onClick={() => s.set({ dusk: true })}>Night</button>
      </div>
      <h4 className="pane__h">Overlays</h4>
      {OVERLAYS.map((l) => <label key={l.key} className="check"><input type="checkbox" checked={layers[l.key]} onChange={() => s.toggleLayer(l.key)} /><span>{l.label}</span></label>)}
      <h4 className="pane__h">Notifications</h4>
      <label className="check"><input type="checkbox" checked={layers.events} onChange={() => s.toggleLayer('events')} /><span>Event alerts</span></label>
      <h4 className="pane__h">Accessibility & performance</h4>
      <label className="check"><input type="checkbox" checked={s.reducedMotion} onChange={() => s.set({ reducedMotion: !s.reducedMotion })} /><span>Reduce motion</span></label>
      <label className="check"><input type="checkbox" checked={s.perf} onChange={() => s.set({ perf: !s.perf })} /><span>Show frame rate</span></label>
    </div>
  )
}

function About() {
  const meta = useStore((s) => s.meta)
  return (
    <div className="pane about">
      <p>DAO is a working model of New York for NYU students: every building in the five boroughs, NYU’s own buildings in detail, and a planner that fits your day around classes, hours and crowds.</p>
      <h4 className="pane__h">What the labels mean</h4>
      <ul className="legend">
        <li><StatusChip status="verified" /> Published by NYU or the city</li>
        <li><StatusChip status="measured" /> Surveyed geometry</li>
        <li><StatusChip status="predicted" /> From the planner or a trained model</li>
        <li><StatusChip status="simulated" /> Modelled estimate</li>
        <li><StatusChip status="estimated" /> Approximate</li>
        <li><StatusChip status="illustrative" /> Layout for orientation only</li>
      </ul>
      <h4 className="pane__h">Data</h4>
      <ul className="sources">{meta?.sources.map((src) => <li key={src.id}><a href={src.url} target="_blank" rel="noreferrer">{src.name}</a></li>)}</ul>
      {meta && <p className="note num">{meta.counts.buildings.toLocaleString()} buildings · {meta.counts.nyuLots} NYU-owned lots · built {meta.generated.slice(0, 10)}</p>}
      <h4 className="pane__h">Controls</h4>
      <dl className="keys">
        <dt>Drag</dt><dd>Pan</dd><dt>Right-drag</dt><dd>Orbit / tilt</dd><dt>Scroll</dt><dd>Zoom to cursor</dd>
        <dt>W A S D</dt><dd>Move</dd><dt>Q / E</dt><dd>Rotate</dd><dt>R / F</dt><dd>Tilt</dd><dt>/ or ⌘K</dt><dd>Search</dd><dt>Esc</dt><dd>Step back</dd>
      </dl>
    </div>
  )
}

export function EventToast() {
  const events = useStore((s) => s.events)
  const on = useStore((s) => s.layers.events)
  const [hidden, setHidden] = useState(false)
  const today = dayOf(new Date().toISOString())
  const upcoming = useMemo(() => events.filter((e) => e.end >= new Date().toISOString() && dayOf(e.start) <= dayOf(new Date(Date.now() + 2 * 864e5).toISOString())).sort((a, b) => a.start.localeCompare(b.start)), [events])
  useEffect(() => { if (!upcoming.length) return; const t = setTimeout(() => setHidden(true), 12000); return () => clearTimeout(t) }, [upcoming.length])
  if (!on || hidden || !upcoming.length) return null
  const next = upcoming[0]
  return (
    <div className="toast" role="status">
      <Icon d={ICON.events} />
      <div>
        <strong>{upcoming.length} campus event{upcoming.length > 1 ? 's' : ''} {dayOf(next.start) === today ? 'today' : 'coming up'}</strong>
        <span>Next: {next.title} · {time(next.start)}</span>
      </div>
      <button className="link-btn" onClick={() => { useStore.getState().set({ section: 'events' }); setHidden(true) }}>View</button>
      <button className="icon-btn" aria-label="Dismiss" onClick={() => setHidden(true)}>×</button>
    </div>
  )
}

type RailItem = { id: Section | 'places'; label: string; icon: string }
const RAIL: RailItem[] = [
  { id: 'places', label: 'Buildings', icon: 'M2 14V5l4-2v11M6 14V7l4-2v9M10 14V8l4 1.5V14M1 14h14' },
  { id: 'todoist', label: 'Todoist', icon: ICON.todoist },
  { id: 'plan', label: 'Plan', icon: ICON.plan },
  { id: 'timeline', label: 'Today', icon: ICON.timeline },
  { id: 'events', label: 'Events', icon: ICON.events },
  { id: 'uploads', label: 'Uploads', icon: ICON.uploads },
]
const RAIL_FOOT: RailItem[] = [
  { id: 'settings', label: 'Settings', icon: ICON.settings },
  { id: 'about', label: 'About', icon: ICON.about },
]

type Node = { id: string; label: string; count?: number; children?: Node[]; onClick?: () => void; active?: boolean; leaf?: boolean }

function Tree({ nodes, depth = 0 }: { nodes: Node[]; depth?: number }) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  return (
    <ul className={`tree${depth ? ' tree--nested' : ''}`} style={depth ? ({ '--guide': `${8 + (depth - 1) * 18 + 4}px` } as React.CSSProperties) : undefined}>
      {nodes.map((n) => {
        const isOpen = open[n.id] ?? depth === 0
        return (
          <li key={n.id}>
            <button className={`tree__row${n.active ? ' is-on' : ''}`} style={{ paddingLeft: 8 + depth * 18 }} onClick={() => { if (n.children) setOpen({ ...open, [n.id]: !isOpen }); n.onClick?.() }}>
              {n.children ? (
                <svg className={`tree__caret${isOpen ? ' is-open' : ''}`} width="10" height="10" viewBox="0 0 16 16" fill="currentColor" aria-hidden><path d="M6 3l5 5-5 5z" /></svg>
              ) : <span className="tree__caret" />}
              <svg className="tree__glyph" width="14" height="14" viewBox="0 0 16 16" fill={n.children ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.3" aria-hidden>
                {n.children ? <path d="M1.5 4.5a1 1 0 0 1 1-1h3.6l1.4 1.5h6a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" /> : <path d="M3 14V3.5l5-2 5 2V14M3 14h10M6 6h1M9 6h1M6 9h1M9 9h1" />}
              </svg>
              <span className="tree__label">{n.label}</span>
              {n.count != null && <span className="tree__count num">{n.count}</span>}
            </button>
            <AnimatePresence initial={false}>
              {n.children && isOpen && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.2, ease: [0.2, 0.7, 0.1, 1] }} style={{ overflow: 'hidden' }}>
                  <Tree nodes={n.children} depth={depth + 1} />
                </motion.div>
              )}
            </AnimatePresence>
          </li>
        )
      })}
    </ul>
  )
}

const CAT_ORDER = ['library', 'academic', 'gym', 'dining', 'student_center', 'lab', 'residence', 'nyu_property']
const CAT_NAME: Record<string, string> = { library: 'Libraries', academic: 'Academic', gym: 'Athletics', dining: 'Dining', student_center: 'Student life', lab: 'Labs', residence: 'Residences', nyu_property: 'Other NYU' }

function Places() {
  const registry = useStore((s) => s.registry)
  const selectedId = useStore((s) => s.selectedId)
  const [q, setQ] = useState('')
  const [mode, setMode] = useState<'campus' | 'type'>('campus')
  const nodes = useMemo<Node[]>(() => {
    if (!registry) return []
    const needle = q.trim().toLowerCase()
    const list = registry.buildings.filter((b) => !b.parent && (!needle || `${b.name} ${b.address}`.toLowerCase().includes(needle)))
    const leaf = (b: (typeof list)[number]): Node => ({ id: b.id, label: b.short.length > 26 ? b.name : b.short, onClick: () => useStore.getState().select(b.id), active: selectedId === b.id })
    const byCat = (items: typeof list, prefix: string): Node[] => CAT_ORDER.map((c) => ({ id: prefix + c, label: CAT_NAME[c], children: items.filter((b) => b.category === c).sort((a, b) => a.name.localeCompare(b.name)).map(leaf) })).filter((n) => n.children.length).map((n) => ({ ...n, count: n.children.length }))
    if (mode === 'type') return byCat(list, 't-')
    return ([['manhattan', 'Manhattan'], ['brooklyn', 'Brooklyn'], ['other', 'Elsewhere']] as const).map(([k, l]) => {
      const items = list.filter((b) => b.campus === k)
      return { id: 'c-' + k, label: l, count: items.length, children: byCat(items, k + '-') }
    }).filter((n) => n.count)
  }, [registry, q, mode, selectedId])
  return (
    <>
      <label className="col__search">
        <Icon d={ICON.search} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search buildings" />
      </label>
      <Segmented value={mode} onChange={setMode} options={[['campus', 'Campuses'], ['type', 'Types']]} id="places" />
      <div className="col__scroll"><Tree key={mode + q} nodes={nodes} /></div>
    </>
  )
}

function Segmented<T extends string>({ value, onChange, options, id }: { value: T; onChange: (v: T) => void; options: [T, string][]; id: string }) {
  return (
    <div className="segmented" role="tablist">
      {options.map(([v, l]) => (
        <button key={v} role="tab" aria-selected={value === v} className={value === v ? 'is-on' : ''} onClick={() => onChange(v)}>
          {value === v && <motion.span layoutId={'seg-' + id} className="segmented__pill" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
          <span>{l}</span>
        </button>
      ))}
    </div>
  )
}

function EventsTree() {
  const events = useStore((s) => s.events)
  const registry = useStore((s) => s.registry)
  const [mode, setMode] = useState<'when' | 'kind'>('when')
  const [q, setQ] = useState('')
  const nodes = useMemo<Node[]>(() => {
    const nowIso = new Date().toISOString()
    const list = events.filter((e) => e.end >= nowIso && (!q || e.title.toLowerCase().includes(q.toLowerCase())))
    const leaf = (e: (typeof list)[number]): Node => ({ id: e.id, label: `${time(e.start)} · ${e.title}`, onClick: () => {
      const b = e.facility_id ? registry?.byFacilityId.get(e.facility_id) : null
      if (b) useStore.getState().select(b.id)
      else if (e.source_url) window.open(e.source_url, '_blank', 'noopener')
    } })
    if (mode === 'kind') {
      return ([['tech', 'Tech & startups'], ['party', 'Parties & socials'], ['nyu', 'NYU & campus'], ['research', 'Library & research'], ['study', 'Study'], ['social', 'Social'], ['engineering', 'Engineering']] as const)
        .map(([k, l]) => { const items = list.filter((e) => e.category === k); return { id: 'k-' + k, label: l, count: items.length, children: items.slice(0, 40).map(leaf) } }).filter((n) => n.count)
    }
    const days = new Map<string, typeof list>()
    list.forEach((e) => { const d = dayOf(e.start); days.set(d, [...(days.get(d) ?? []), e]) })
    return [...days.entries()].slice(0, 14).map(([d, items]) => ({ id: 'd-' + d, label: new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }), count: items.length, children: items.map(leaf) }))
  }, [events, mode, q, registry])
  return (
    <>
      <label className="col__search">
        <Icon d={ICON.search} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events" aria-label="Search events" />
      </label>
      <Segmented value={mode} onChange={setMode} options={[['when', 'By day'], ['kind', 'By type']]} id="events" />
      <div className="col__scroll"><Tree key={mode} nodes={nodes} /></div>
    </>
  )
}

const TITLE: Record<string, string> = { todoist: 'Max’s Todoist', places: 'NYU Buildings', plan: 'Plan my day', timeline: 'Today', events: 'Events', uploads: 'Uploads', settings: 'Settings', about: 'About', account: 'Account', search: 'Search' }

export default function Sidebar() {
  const section = (useStore((s) => s.section) ?? 'places') as Section | 'places'
  const events = useStore((s) => s.events)
  const schedule = useStore((s) => s.schedule)
  const [open, setOpen] = useState(() => localStorage.getItem('dao.colOpen') !== '0')
  const upcoming = events.filter((e) => e.end >= new Date().toISOString() && dayOf(e.start) <= dayOf(new Date(Date.now() + 7 * 864e5).toISOString())).length
  const setOpenP = (v: boolean) => { setOpen(v); localStorage.setItem('dao.colOpen', v ? '1' : '0'); useStore.getState().set({ colOpen: v }) }
  const go = (id: Section | 'places') => {
    if (id === section && open) { setOpenP(false); return }
    useStore.getState().set({ section: id })
    setOpenP(true)
  }
  const railBtn = (r: RailItem) => (
    <button key={r.id} className={`rail__btn${section === r.id && open ? ' is-on' : ''}`} onClick={() => go(r.id)} aria-label={r.label} data-tip={r.label}>
      {section === r.id && open && <motion.span layoutId="rail-mark" className="rail__mark" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
      {section === r.id && open && <motion.span layoutId="rail-bg" className="rail__bg" transition={{ type: 'spring', stiffness: 520, damping: 40 }} />}
      <Icon d={r.icon} />
      {r.id === 'events' && upcoming > 0 && <span className="rail__badge" />}
      {r.id === 'timeline' && schedule && <span className="rail__badge" />}
    </button>
  )
  const name = localStorage.getItem('dao.name') || 'N'
  return (
    <aside className={`sidebar${open ? ' is-open' : ''}`} aria-label="DAO">
      <nav className="rail">
        <button className="rail__logo" aria-label="DAO home" onClick={() => { const st = useStore.getState(); st.select(null); st.set({ campus: null, level: 'city' }); st.fly({ kind: 'overview' }) }}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="M12 2.5 21.5 20h-19z" /><path d="M12 9.5 16.5 17h-9z" /></svg>
        </button>
        {RAIL.map(railBtn)}
        <div className="rail__spacer" />
        {RAIL_FOOT.map(railBtn)}
        <button className={`rail__avatar${section === 'account' && open ? ' is-on' : ''}`} onClick={() => go('account')} aria-label="Account" data-tip="Account">{name.slice(0, 1).toUpperCase()}</button>
      </nav>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div className="col" key="col" initial={{ width: 0, opacity: 0 }} animate={{ width: 280, opacity: 1 }} exit={{ width: 0, opacity: 0 }} transition={{ type: 'spring', stiffness: 420, damping: 42 }}>
            <div className="col__inner">
              <header className="col__head">
                <h2>{TITLE[section]}</h2>
                <div className="col__actions">
                  {section === 'plan' && <button className="col__icon" aria-label="Add" title="Add a plan" onClick={() => useStore.getState().set({ section: 'plan' })}><Icon d="M8 3v10M3 8h10" /></button>}
                  <button className="col__icon" aria-label="Collapse panel" title="Collapse" onClick={() => setOpenP(false)}><Icon d="M2.5 2.5h11v11h-11zM6 2.5v11" /></button>
                </div>
              </header>
              <motion.div className="col__body" key={section} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2, ease: [0.2, 0.7, 0.1, 1] }}>
                {section === 'places' && <Places />}
                {section === 'search' && <Places />}
                {section === 'events' && <EventsTree />}
                {section === 'timeline' && (schedule ? <div className="col__scroll"><SchedulePanel /></div> : <div className="pane"><p className="note">Your day shows up here once it’s planned.</p><button className="btn btn--primary" onClick={() => useStore.getState().set({ section: 'plan' })}>Plan my day</button></div>)}
                {section === 'plan' && <div className="col__scroll"><Planner /></div>}
                {section === 'todoist' && <div className="col__scroll"><TodoList /></div>}
                {section === 'uploads' && <div className="col__scroll"><Uploads /></div>}
                {section === 'account' && <div className="col__scroll"><Account /></div>}
                {section === 'settings' && <div className="col__scroll"><Settings /></div>}
                {section === 'about' && <div className="col__scroll"><About /></div>}
              </motion.div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </aside>
  )
}

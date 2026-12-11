import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state/store'
import { CATEGORY_LABEL } from '../data/registry'
import { openStatus } from '../data/hours'
import { bookableLabel } from '../data/interior'
import { cameraState } from '../scene/cameraState'
import { walkMinutes } from '../geo'
import type { Building } from '../data/types'

type Filters = {
  campus: Set<string>
  type: Set<string>
  openNow: boolean
  quiet: boolean
  events: boolean
  bookable: boolean
  floors: '' | 'low' | 'mid' | 'high'
  era: '' | 'pre1900' | 'pre1946' | 'pre1985' | 'modern'
  sort: 'relevance' | 'distance' | 'crowd' | 'height' | 'name'
}

const EMPTY: Filters = { campus: new Set(), type: new Set(), openNow: false, quiet: false, events: false, bookable: false, floors: '', era: '', sort: 'relevance' }
const CAMPUS = [['manhattan', 'Manhattan'], ['brooklyn', 'Brooklyn'], ['other', 'Elsewhere']] as const
const TYPES = ['library', 'gym', 'dining', 'academic', 'lab', 'student_center', 'residence', 'nyu_property'] as const
const FLOORS = [['', 'Any'], ['low', '1–5'], ['mid', '6–15'], ['high', '16+']] as const
const ERAS = [['', 'Any'], ['pre1900', 'Before 1900'], ['pre1946', '1900–1945'], ['pre1985', '1946–1984'], ['modern', '1985+']] as const
const SORTS = [['relevance', 'Best match'], ['distance', 'Nearest to view'], ['crowd', 'Least crowded'], ['height', 'Tallest'], ['name', 'A–Z']] as const

function score(b: Building, q: string) {
  if (!q) return 1
  const name = b.name.toLowerCase(), short = b.short.toLowerCase(), addr = b.address.toLowerCase()
  if (name.startsWith(q) || short.startsWith(q)) return 3
  if (name.includes(q) || short.includes(q)) return 2
  if (addr.includes(q) || (CATEGORY_LABEL[b.category] ?? '').toLowerCase().includes(q)) return 1
  return 0
}

function Chip({ on, children, onClick }: { on: boolean; children: React.ReactNode; onClick: () => void }) {
  return <button type="button" className={`fchip${on ? ' is-on' : ''}`} aria-pressed={on} onClick={onClick}>{children}</button>
}

export default function Search({ inline = false }: { inline?: boolean }) {
  const registry = useStore((s) => s.registry)
  const forecasts = useStore((s) => s.forecasts)
  const events = useStore((s) => s.events)
  const now = useStore((s) => s.now)
  const [open, setOpen] = useState(inline)
  const [q, setQ] = useState('')
  const [f, setF] = useState<Filters>(EMPTY)
  const [showFilters, setShowFilters] = useState(inline)
  const [cursor, setCursor] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)

  useEffect(() => {
    if (inline) return
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest('input,textarea,select')
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) { e.preventDefault(); setOpen(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => { if (open) requestAnimationFrame(() => input.current?.focus()) }, [open])

  const eventsBy = useMemo(() => {
    const m = new Map<string, number>()
    const nowIso = new Date().toISOString()
    for (const e of events) if (e.facility_id && e.end >= nowIso) m.set(e.facility_id, (m.get(e.facility_id) ?? 0) + 1)
    return m
  }, [events])

  const results = useMemo(() => {
    if (!registry) return []
    const needle = q.trim().toLowerCase()
    const t = cameraState.target
    const rows = registry.buildings.filter((b) => !b.parent).map((b) => {
      const st = openStatus(b.hoursKey, now)
      const fc = forecasts[b.id]
      const occ = fc?.mean != null && fc.unit === 'fraction' ? fc.mean : null
      const floors = b.floors?.total ?? b.geometry?.floors ?? null
      const year = b.geometry?.year ?? 0
      return { b, s: score(b, needle), st, occ, floors, year, dist: Math.hypot(b.x - t.x, b.z - t.z), ev: b.facilityId ? eventsBy.get(b.facilityId) ?? 0 : 0 }
    }).filter((r) => {
      if (needle && !r.s) return false
      if (f.campus.size && !f.campus.has(r.b.campus)) return false
      if (f.type.size && !f.type.has(r.b.category)) return false
      if (f.openNow && !(r.st.data.state === 'open' || r.st.data.state === 'closing')) return false
      if (f.quiet && !(r.occ != null && r.occ < 0.4)) return false
      if (f.events && !r.ev) return false
      if (f.bookable && !bookableLabel(r.b)) return false
      if (f.floors === 'low' && !(r.floors && r.floors <= 5)) return false
      if (f.floors === 'mid' && !(r.floors && r.floors > 5 && r.floors <= 15)) return false
      if (f.floors === 'high' && !(r.floors && r.floors > 15)) return false
      if (f.era === 'pre1900' && !(r.year && r.year < 1900)) return false
      if (f.era === 'pre1946' && !(r.year >= 1900 && r.year < 1946)) return false
      if (f.era === 'pre1985' && !(r.year >= 1946 && r.year < 1985)) return false
      if (f.era === 'modern' && !(r.year >= 1985)) return false
      return true
    })
    const curated = (r: (typeof rows)[number]) => (r.b.id.startsWith('lot-') ? 0 : 1)
    const sorters: Record<Filters['sort'], (a: (typeof rows)[number], b: (typeof rows)[number]) => number> = {
      relevance: (a, b) => b.s - a.s || curated(b) - curated(a) || a.dist - b.dist,
      distance: (a, b) => a.dist - b.dist,
      crowd: (a, b) => (a.occ ?? 2) - (b.occ ?? 2),
      height: (a, b) => (b.b.geometry?.heightM ?? 0) - (a.b.geometry?.heightM ?? 0),
      name: (a, b) => a.b.name.localeCompare(b.b.name),
    }
    return rows.sort(sorters[f.sort]).slice(0, 60)
  }, [registry, q, f, forecasts, now, eventsBy, open])

  const matchedEvents = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (needle.length < 2) return []
    const nowIso = new Date().toISOString()
    return events.filter((e) => e.end >= nowIso && e.title.toLowerCase().includes(needle)).slice(0, 4)
  }, [events, q])

  useEffect(() => { setCursor(0) }, [q, f])
  useEffect(() => { list.current?.querySelector(`[data-i="${cursor}"]`)?.scrollIntoView({ block: 'nearest' }) }, [cursor])

  const active = [f.campus.size, f.type.size, f.openNow, f.quiet, f.events, f.bookable, f.floors, f.era].filter(Boolean).length
  const toggle = (key: 'campus' | 'type', v: string) => setF((p) => { const n = new Set(p[key]); n.has(v) ? n.delete(v) : n.add(v); return { ...p, [key]: n } })
  const pick = (b: Building) => { useStore.getState().select(b.id); useStore.getState().set({ hoveredId: null }); if (!inline) setOpen(false) }
  const close = () => { if (!inline) setOpen(false); useStore.getState().set({ hoveredId: null }) }

  const panel = (
          <div className={`palette${inline ? ' palette--inline' : ''}`} role={inline ? undefined : 'dialog'} aria-label="Search" onKeyDown={(e) => {
            if (e.key === 'Escape') { e.preventDefault(); close() }
            if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(results.length - 1, c + 1)) }
            if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)) }
            if (e.key === 'Enter' && results[cursor]) { e.preventDefault(); pick(results[cursor].b) }
          }}>
            <div className="palette__input">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.5" /></svg>
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Bobst, 370 Jay, gym, dining…" aria-label="Search" aria-controls="search-results" aria-activedescendant={results[cursor] ? `sr-${cursor}` : undefined} />
              <button className={`palette__ftoggle${showFilters || active ? ' is-on' : ''}`} onClick={() => setShowFilters(!showFilters)} aria-expanded={showFilters}>
                Filters{active ? <span className="num"> · {active}</span> : null}
              </button>
            </div>

            {showFilters && (
              <div className="filters">
                <div className="filters__row"><span>Where</span><div>{CAMPUS.map(([k, l]) => <Chip key={k} on={f.campus.has(k)} onClick={() => toggle('campus', k)}>{l}</Chip>)}</div></div>
                <div className="filters__row"><span>Type</span><div>{TYPES.map((k) => <Chip key={k} on={f.type.has(k)} onClick={() => toggle('type', k)}>{CATEGORY_LABEL[k]}</Chip>)}</div></div>
                <div className="filters__row"><span>Now</span><div>
                  <Chip on={f.openNow} onClick={() => setF({ ...f, openNow: !f.openNow })}>Open now</Chip>
                  <Chip on={f.quiet} onClick={() => setF({ ...f, quiet: !f.quiet })}>Quiet now</Chip>
                  <Chip on={f.events} onClick={() => setF({ ...f, events: !f.events })}>Has events</Chip>
                  <Chip on={f.bookable} onClick={() => setF({ ...f, bookable: !f.bookable })}>Bookable rooms</Chip>
                </div></div>
                <div className="filters__row"><span>Floors</span><div>{FLOORS.map(([k, l]) => <Chip key={l} on={f.floors === k} onClick={() => setF({ ...f, floors: k })}>{l}</Chip>)}</div></div>
                <div className="filters__row"><span>Built</span><div>{ERAS.map(([k, l]) => <Chip key={l} on={f.era === k} onClick={() => setF({ ...f, era: k })}>{l}</Chip>)}</div></div>
                <div className="filters__row"><span>Sort</span><div>{SORTS.map(([k, l]) => <Chip key={k} on={f.sort === k} onClick={() => setF({ ...f, sort: k })}>{l}</Chip>)}</div></div>
                {active > 0 && <button className="link-btn filters__clear" onClick={() => setF({ ...EMPTY, sort: f.sort })}>Clear filters</button>}
              </div>
            )}

            <div className="palette__meta"><span className="num">{results.length}{results.length === 60 ? '+' : ''} buildings</span>{!inline && <span>↑↓ to move · Enter to open · Esc to close</span>}</div>
            <ul className="palette__results" id="search-results" role="listbox" ref={list}>
              {results.map((r, i) => (
                <li key={r.b.id} id={`sr-${i}`} role="option" aria-selected={i === cursor} data-i={i}>
                  <button className={i === cursor ? 'is-on' : ''} onMouseEnter={() => { setCursor(i); useStore.getState().set({ hoveredId: r.b.id }) }} onClick={() => pick(r.b)}>
                    <span className={`dot is-${r.st.data.state === 'unknown' ? 'closed' : r.st.data.state}`} aria-hidden />
                    <span className="res__main">
                      <span className="res__name">{r.b.name}</span>
                      <span className="res__meta">{[CATEGORY_LABEL[r.b.category], r.b.campus === 'manhattan' ? 'Manhattan' : r.b.campus === 'brooklyn' ? 'Brooklyn' : 'NYC', r.floors ? `${r.floors} fl` : null, r.year ? `${r.year}` : null, r.ev ? `${r.ev} event${r.ev > 1 ? 's' : ''}` : null].filter(Boolean).join(' · ')}</span>
                    </span>
                    <span className="res__side num">
                      {r.occ != null && <span>{Math.round(r.occ * 100)}%</span>}
                      <span className="muted">{r.dist < 2500 ? `${Math.max(1, Math.round(walkMinutes(r.dist * 1.3)))} min` : `${(r.dist / 1000).toFixed(1)} km`}</span>
                    </span>
                  </button>
                </li>
              ))}
              {!results.length && <li className="palette__empty">No buildings match. Try removing a filter.</li>}
            </ul>
            {matchedEvents.length > 0 && (
              <div className="palette__events">
                <span className="palette__label">Events</span>
                {matchedEvents.map((e) => {
                  const b = e.facility_id ? registry?.byFacilityId.get(e.facility_id) : null
                  return (
                    <button key={e.id} onClick={() => b && pick(b)}>
                      <span>{e.title}</span>
                      <span className="muted num">{new Date(e.start).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })} · {b?.short ?? 'TBA'}</span>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
  )
  if (inline) return panel
  return (
    <>
      <button className="searchbar" onClick={() => setOpen(true)} aria-label="Search NYU buildings">
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden><circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.5" /></svg>
        <span>Search buildings, addresses, events</span>
        <kbd>/</kbd>
      </button>
      {open && (
        <div className="palette__scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
          {panel}
        </div>
      )}
    </>
  )
}

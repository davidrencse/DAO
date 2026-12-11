import { useState } from 'react'
import { useStore } from '../state/store'
import { CAMPUS_VIEWS, type CampusKey } from '../geo'
import { StatusChip } from './Status'

export function TopBar() {
  const level = useStore((s) => s.level)
  const campus = useStore((s) => s.campus)
  const selectedId = useStore((s) => s.selectedId)
  const registry = useStore((s) => s.registry)
  const b = selectedId ? registry?.byId.get(selectedId) : null
  const go = (k: 'city' | CampusKey) => {
    const s = useStore.getState()
    s.select(null)
    if (k === 'city') { s.set({ campus: null, level: 'city', dayRoute: s.dayRoute && { ...s.dayRoute, activeLeg: null } }); s.fly({ kind: 'overview' }) }
    else { s.set({ campus: k, level: 'campus' }); s.fly({ kind: 'campus', campus: k }) }
  }
  return (
    <header className="topbar">
      <nav className="crumbs" aria-label="Location">
        <button className={level === 'city' ? 'is-on' : ''} onClick={() => go('city')}>New York</button>
        {campus && <><i>/</i><button className={level === 'campus' ? 'is-on' : ''} onClick={() => go(campus)}>{CAMPUS_VIEWS[campus].label}</button></>}
        {b && <><i>/</i><span className="is-on">{b.short}</span></>}
      </nav>
      <div className="topbar__right"><Bell /><button className="avatar" aria-label="Account" onClick={() => useStore.getState().set({ section: 'account' })}>{(localStorage.getItem('dao.name') || 'N').slice(0, 1).toUpperCase()}</button></div>
    </header>
  )
}


export function Dock() {
  const level = useStore((s) => s.level)
  const campus = useStore((s) => s.campus)
  const photo = useStore((s) => s.photo)
  const go = (k: 'city' | CampusKey) => {
    const s = useStore.getState()
    s.select(null)
    if (k === 'city') { s.set({ campus: null, level: 'city' }); s.fly({ kind: 'overview' }) }
    else { s.set({ campus: k, level: 'campus' }); s.fly({ kind: 'campus', campus: k }) }
  }
  return (
    <div className="dock" role="toolbar" aria-label="View">
      <div className="dock__group">
        <button className={`dock__btn${level === 'city' ? ' is-on' : ''}`} onClick={() => go('city')}>New York</button>
        <button className={`dock__btn${campus === 'manhattan' && level !== 'city' ? ' is-on' : ''}`} onClick={() => go('manhattan')}>Manhattan</button>
        <button className={`dock__btn${campus === 'brooklyn' && level !== 'city' ? ' is-on' : ''}`} onClick={() => go('brooklyn')}>Brooklyn</button>
      </div>
      <div className="dock__group">
        <button className={`dock__btn${photo ? ' is-on' : ''}`} disabled={!__PHOTO_TILES__} onClick={() => useStore.getState().set({ photo: !photo })}>{photo ? 'Photoreal' : 'Massing'}</button>
      </div>
    </div>
  )
}

export function DataStatus() {
  const backend = useStore((s) => s.backend)
  const meta = useStore((s) => s.meta)
  const [open, setOpen] = useState(false)
  const caps = backend ? Object.entries(backend.capabilities) : []
  const liveCount = caps.filter(([, v]) => v).length
  return (
    <div className="datastatus">
      <button className="datastatus__btn" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`dot ${backend?.reachable ? (liveCount ? 'is-open' : 'is-closing') : 'is-closed'}`} />
        <span className="mono">{backend == null ? 'Checking backend…' : backend.reachable ? `Backend · ${liveCount}/${caps.length} feeds` : 'Backend not connected · fixtures'}</span>
      </button>
      {open && (
        <div className="datastatus__menu">
          <p className="mono muted">Campus intelligence</p>
          {caps.map(([k, v]) => <div key={k} className="row"><span>{k}</span><StatusChip status={v ? 'predicted' : 'simulated'}>{v ? 'Live API' : 'Fixture'}</StatusChip></div>)}
          {backend && !backend.reachable && <p className="note">No OpenAPI schema at {String(import.meta.env.VITE_DAO_API ?? '/api')}/openapi.json ({backend.detail}). Forecasts, schedules and events shown are labelled fixtures.</p>}
          <p className="mono muted">Geometry</p>
          {meta?.sources.map((s) => <div key={s.id} className="row"><a href={s.url} target="_blank" rel="noreferrer">{s.name}</a><StatusChip status="measured" /></div>)}
          {meta && <p className="note">{meta.counts.buildings.toLocaleString()} footprints · built {meta.generated.slice(0, 10)}. Facades are procedural by construction year and height.</p>}
        </div>
      )}
      <p className="attrib mono">Geometry © NYC Open Data (OTI, DCP, NYC Parks)</p>
    </div>
  )
}

export function PerfHud() {
  const perf = useStore((s) => s.perf)
  const stats = useStore((s) => s.stats)
  if (!perf) return null
  return (
    <div className="perf mono" aria-live="off">
      <span>{stats.fps} fps</span>
      <span>{(stats.triangles / 1e6).toFixed(2)}M tris</span>
      <span>{stats.calls} calls</span>
      <span>{stats.tiles} tiles</span>
      <span>{stats.geometries} geos</span>
    </div>
  )
}

function Bell() {
  const events = useStore((s) => s.events)
  const registry = useStore((s) => s.registry)
  const [open, setOpen] = useState(false)
  const [seen, setSeen] = useState(() => Number(localStorage.getItem('dao.seenEvents') ?? 0))
  const upcoming = events.filter((e) => e.end >= new Date().toISOString()).sort((a, b) => a.start.localeCompare(b.start))
  const unread = Math.max(0, Math.min(upcoming.length, upcoming.length - seen))
  return (
    <div className="bell">
      <button className="icon-square" aria-label={`Notifications${unread ? `, ${unread} new` : ''}`} aria-expanded={open} onClick={() => { setOpen(!open); setSeen(upcoming.length); localStorage.setItem('dao.seenEvents', String(upcoming.length)) }}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden><path d="M8 2a4 4 0 0 0-4 4v3l-1.5 2.5h11L12 9V6a4 4 0 0 0-4-4zM6.5 13.5a1.5 1.5 0 0 0 3 0" /></svg>
        {unread > 0 && <span className="bell__dot" />}
      </button>
      {open && (
        <div className="menu" role="menu">
          <p className="menu__title">Upcoming on campus</p>
          {upcoming.slice(0, 6).map((e) => {
            const b = e.facility_id ? registry?.byFacilityId.get(e.facility_id) : null
            return (
              <button key={e.id} className="menu__item" role="menuitem" onClick={() => { setOpen(false); if (b) useStore.getState().select(b.id) }}>
                <span>{e.title}</span>
                <span className="muted num">{new Date(e.start).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })} · {b?.short ?? 'TBA'}</span>
              </button>
            )
          })}
          {!upcoming.length && <p className="note">Nothing coming up.</p>}
          <button className="menu__footer" onClick={() => { setOpen(false); useStore.getState().set({ section: 'events' }) }}>See all events</button>
        </div>
      )}
    </div>
  )
}

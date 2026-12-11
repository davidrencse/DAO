import { useState } from 'react'
import { useStore, type LayerKey } from '../state/store'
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
      <div className="brand">
        <span className="brand__mark" aria-hidden>道</span>
        <span className="brand__word">DAO</span>
        <span className="brand__sub mono">Campus model · NYU</span>
      </div>
      <nav className="crumbs" aria-label="Location">
        <button className={level === 'city' ? 'is-on' : ''} onClick={() => go('city')}>New York</button>
        {campus && <><i>/</i><button className={level === 'campus' ? 'is-on' : ''} onClick={() => go(campus)}>{CAMPUS_VIEWS[campus].label}</button></>}
        {b && <><i>/</i><span className="is-on">{b.short}</span></>}
      </nav>
      <TimeControl />
    </header>
  )
}

function TimeControl() {
  const now = useStore((s) => s.now)
  const [live, setLive] = useState(true)
  const hours = now.getHours() + now.getMinutes() / 60
  return (
    <div className="clock">
      <span className="mono clock__day">{now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
      <input
        type="range" min={5} max={23.5} step={0.25} value={hours} aria-label="Time of day"
        onChange={(e) => {
          const v = Number(e.target.value)
          const d = new Date(now); d.setHours(Math.floor(v), Math.round((v % 1) * 60), 0, 0)
          setLive(false)
          useStore.getState().set({ now: d, dusk: v >= 17.5 || v < 6.5 })
        }}
      />
      <span className="mono clock__time">{now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
      <button className={`chiplet${live ? ' is-on' : ''}`} onClick={() => { setLive(true); useStore.getState().set({ now: new Date() }) }}>Live</button>
    </div>
  )
}

const LAYERS: { key: LayerKey; label: string; note: string }[] = [
  { key: 'labels', label: 'Building labels', note: 'NYU registry' },
  { key: 'status', label: 'Open status', note: 'verified hours' },
  { key: 'congestion', label: 'Congestion', note: 'simulated' },
  { key: 'routes', label: 'Day route', note: 'street network' },
  { key: 'lots', label: 'NYU-owned lots', note: 'MapPLUTO' },
]

export function Dock() {
  const level = useStore((s) => s.level)
  const campus = useStore((s) => s.campus)
  const iso = useStore((s) => s.iso)
  const dusk = useStore((s) => s.dusk)
  const layers = useStore((s) => s.layers)
  const [open, setOpen] = useState(false)
  const go = (k: 'city' | CampusKey) => {
    const s = useStore.getState()
    s.select(null)
    if (k === 'city') { s.set({ campus: null, level: 'city' }); s.fly({ kind: 'overview' }) }
    else { s.set({ campus: k, level: 'campus' }); s.fly({ kind: 'campus', campus: k }) }
  }
  return (
    <div className="dock" role="toolbar" aria-label="View">
      <div className="dock__group">
        <button className={`dock__btn${level === 'city' ? ' is-on' : ''}`} onClick={() => go('city')}><span className="mono">00</span>City</button>
        <button className={`dock__btn${campus === 'manhattan' && level !== 'city' ? ' is-on' : ''}`} onClick={() => go('manhattan')}><span className="mono">A</span>Washington Sq</button>
        <button className={`dock__btn${campus === 'brooklyn' && level !== 'city' ? ' is-on' : ''}`} onClick={() => go('brooklyn')}><span className="mono">B</span>Brooklyn</button>
      </div>
      <div className="dock__group">
        <button className="dock__btn" onClick={() => useStore.getState().select('404-fitness')}><span className="mono violet">★</span>404 Fitness</button>
      </div>
      <div className="dock__group">
        <button className={`dock__btn${iso ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ iso: !iso })} title="Near-orthographic projection">{iso ? 'Isometric' : 'Perspective'}</button>
        <button className={`dock__btn${dusk ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ dusk: !dusk })}>{dusk ? 'Dusk' : 'Day'}</button>
        <div className="layers">
          <button className={`dock__btn${open ? ' is-on' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open}>Layers</button>
          {open && (
            <div className="layers__menu">
              {LAYERS.map((l) => (
                <label key={l.key}>
                  <input type="checkbox" checked={layers[l.key]} onChange={() => useStore.getState().toggleLayer(l.key)} />
                  <span>{l.label}</span>
                  <span className="mono muted">{l.note}</span>
                </label>
              ))}
            </div>
          )}
        </div>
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

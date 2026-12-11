import { useMemo, useState } from 'react'
import { useStore, type LayerKey } from '../state/store'
import { CATEGORY_LABEL } from '../data/registry'
import SchedulePanel from './SchedulePanel'

type Tab = 'today' | 'places' | 'layers'

const LAYERS: { key: LayerKey; label: string }[] = [
  { key: 'labels', label: 'Building labels' },
  { key: 'status', label: 'Open now' },
  { key: 'congestion', label: 'Crowd levels' },
  { key: 'routes', label: 'Today’s route' },
  { key: 'lots', label: 'Highlight NYU buildings' },
]

function Places() {
  const registry = useStore((s) => s.registry)
  const selectedId = useStore((s) => s.selectedId)
  const [q, setQ] = useState('')
  const groups = useMemo(() => {
    if (!registry) return []
    const needle = q.trim().toLowerCase()
    const list = registry.buildings.filter((b) => !b.parent && (!needle || `${b.name} ${b.address}`.toLowerCase().includes(needle)))
    const order: [string, string][] = [['manhattan', 'Washington Square'], ['brooklyn', 'Downtown Brooklyn'], ['other', 'Elsewhere in NYC']]
    return order.map(([k, label]) => ({ label, items: list.filter((b) => b.campus === k).sort((a, b) => Number(a.id.startsWith('lot-')) - Number(b.id.startsWith('lot-')) || a.name.localeCompare(b.name)) })).filter((g) => g.items.length)
  }, [registry, q])
  return (
    <div className="places">
      <input className="places__search" placeholder="Search NYU buildings" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search NYU buildings" />
      {groups.map((g) => (
        <section key={g.label}>
          <h4>{g.label}<span className="muted num">{g.items.length}</span></h4>
          <ul>
            {g.items.slice(0, q ? 40 : 60).map((b) => (
              <li key={b.id}>
                <button className={selectedId === b.id ? 'is-on' : ''} onClick={() => useStore.getState().select(b.id)}
                  onMouseEnter={() => useStore.getState().set({ hoveredId: b.id })} onMouseLeave={() => useStore.getState().set({ hoveredId: null })}>
                  <span>{b.name}</span>
                  <span className="muted">{CATEGORY_LABEL[b.category]}{b.floors?.total ? ` · ${b.floors.total} fl` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function Layers() {
  const layers = useStore((s) => s.layers)
  const dusk = useStore((s) => s.dusk)
  const iso = useStore((s) => s.iso)
  const photo = useStore((s) => s.photo)
  const meta = useStore((s) => s.meta)
  const backend = useStore((s) => s.backend)
  const attribution = useStore((s) => s.photoAttribution)
  return (
    <div className="layerpane">
      <h4>Model</h4>
      <div className="seg-row">
        <button className={`seg${!photo ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ photo: false })}>Massing</button>
        <button className={`seg${photo ? ' is-on' : ''}`} disabled={!__PHOTO_TILES__} title={__PHOTO_TILES__ ? 'Google Photorealistic 3D Tiles, streamed' : 'Set DAO_GOOGLE_MAPS_KEY to enable'} onClick={() => useStore.getState().set({ photo: true })}>Photoreal</button>
      </div>
      <div className="seg-row">
        <button className={`seg${!dusk ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ dusk: false })}>Day</button>
        <button className={`seg${dusk ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ dusk: true })}>Dusk</button>
        <button className={`seg${iso ? ' is-on' : ''}`} onClick={() => useStore.getState().set({ iso: !iso })}>Isometric</button>
      </div>
      <h4>Overlays</h4>
      {LAYERS.map((l) => (
        <label key={l.key} className="check">
          <input type="checkbox" checked={layers[l.key]} onChange={() => useStore.getState().toggleLayer(l.key)} />
          <span>{l.label}</span>
        </label>
      ))}
      <h4>Sources</h4>
      <ul className="sources">
        {meta?.sources.map((s) => <li key={s.id}><a href={s.url} target="_blank" rel="noreferrer">{s.name}</a></li>)}
        {photo && attribution && <li>3D imagery: {attribution}</li>}
      </ul>
      <p className="note">{meta ? `${meta.counts.buildings.toLocaleString()} buildings, all five boroughs.` : ''} Facades and interiors are generated; heights and footprints are measured. Crowd levels are model estimates{backend?.reachable ? '' : ' (sample data until the DAO server is running)'}.</p>
      <h4>Controls</h4>
      <dl className="keys">
        <dt>Drag</dt><dd>Pan</dd><dt>Right-drag</dt><dd>Orbit / tilt</dd><dt>Scroll</dt><dd>Zoom to cursor</dd>
        <dt>W A S D</dt><dd>Move</dd><dt>Q / E</dt><dd>Rotate</dd><dt>R / F</dt><dd>Tilt</dd><dt>Esc</dt><dd>Step back</dd>
      </dl>
    </div>
  )
}

export default function Sidebar() {
  const [tab, setTab] = useState<Tab>('today')
  const [open, setOpen] = useState(true)
  return (
    <aside className={`sidebar${open ? '' : ' is-closed'}`} aria-label="DAO">
      <div className="sidebar__brand">
        <span className="brand__word">DAO</span>
        <span className="muted">NYU campus model</span>
        <button className="icon-btn" aria-label={open ? 'Collapse sidebar' : 'Expand sidebar'} onClick={() => setOpen(!open)}>{open ? '‹' : '›'}</button>
      </div>
      {open && (
        <>
          <nav className="sidebar__tabs" role="tablist">
            {(['today', 'places', 'layers'] as Tab[]).map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'is-on' : ''} onClick={() => setTab(t)}>
                {t === 'today' ? 'Today' : t === 'places' ? 'Places' : 'Layers'}
              </button>
            ))}
          </nav>
          <div className="sidebar__body">
            {tab === 'today' && <SchedulePanel />}
            {tab === 'places' && <Places />}
            {tab === 'layers' && <Layers />}
          </div>
        </>
      )}
    </aside>
  )
}

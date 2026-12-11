import { useEffect, useState } from 'react'
import Scene from './scene/Scene'
import { useStore } from './state/store'
import { loadRegistry } from './data/registry'
import { getEvents, getForecast, getPersonalPlan, probeBackend } from './data/api'
import { routeBetween } from './data/walk'
import { nyParts } from './data/hours'
import BuildingPanel from './ui/BuildingPanel'
import Sidebar, { EventToast } from './ui/Sidebar'
import { InspectCard, NavWidget } from './ui/MapControls'
import Labels from './ui/Labels'
import Search from './ui/Search'
import { Dock, PerfHud, TopBar } from './ui/Chrome'

export default function App() {
  const registry = useStore((s) => s.registry)
  const schedule = useStore((s) => s.schedule)
  const alternative = useStore((s) => s.alternative)
  const selectedId = useStore((s) => s.selectedId)
  const dusk = useStore((s) => s.dusk)
  const colOpen = useStore((s) => s.colOpen)
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    Promise.all([fetch('/data/meta.json').then((r) => r.json()), loadRegistry(), probeBackend()])
      .then(([meta, reg, backend]) => { useStore.getState().set({ meta, registry: reg, backend }); setReady(true) })
      .catch((e) => setError(String(e)))
    const t = setInterval(() => { const s = useStore.getState(); if (Math.abs(s.now.getTime() - Date.now()) < 120000) s.set({ now: new Date() }) }, 60000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!registry) return
    Object.assign(window, { __daoIds: Object.fromEntries(registry.buildings.filter((b) => b.facilityId).map((b) => [b.id, b.facilityId!])) })
    getEvents().then((events) => useStore.getState().set({ events }))
    getPersonalPlan(nyParts(new Date()).iso).then((plan) => {
      const s = useStore.getState()
      if (s.demo) return
      s.set({ plan, schedule: plan.kind === 'plan' ? plan.result : null, alternative: plan.kind === 'plan' ? plan.chosen ?? 0 : 0 })
    })
  }, [registry])

  const now = useStore((s) => s.now)
  useEffect(() => {
    if (!registry) return
    const list = registry.buildings.filter((b) => b.facilityId && !b.contains)
    Promise.all(list.map(async (b) => [b.id, (await getForecast(b.facilityId!, now, b.category === 'dining' ? 'dining_wait' : undefined)).data] as const))
      .then((pairs) => useStore.getState().set({ forecasts: Object.fromEntries(pairs) }))
  }, [registry, now])

  useEffect(() => {
    if (!schedule || !registry) return
    const acts = schedule.data.alternatives[alternative]?.activities ?? []
    let alive = true
    const pairs = acts.slice(1).map((b, i) => [acts[i], b] as const).filter(([a, b]) => a.facility_id !== b.facility_id)
    Promise.all(pairs.map(async ([a, b]) => {
      const fa = registry.byFacilityId.get(a.facility_id), fb = registry.byFacilityId.get(b.facility_id)
      const route = fa && fb ? await routeBetween([fa.x, fa.z], [fb.x, fb.z]) : { points: [], meters: 0, status: 'unavailable' as const }
      return { from: a.id, to: b.id, route }
    })).then((legs) => { if (alive) useStore.getState().set({ dayRoute: { legs, activeLeg: null } }) })
    return () => { alive = false }
  }, [schedule, alternative, registry])

  return (
    <div className={`app${dusk ? ' is-dusk' : ''}${selectedId ? ' has-panel' : ''}${colOpen ? ' has-col' : ''}`}>
      <div className="stage"><Scene /></div>
      <Labels />
      <InspectCard />
      <TopBar />
      <Sidebar />
      <Search />
      <EventToast />
      {selectedId && <BuildingPanel key={selectedId} />}
      <Dock />
      <NavWidget />
      <PerfHud />
      {!ready && !error && <div className="loader"><span className="mono">Loading city model</span><span className="loader__bar" /></div>}
      {error && <div className="loader"><span className="mono">Could not load city data</span><p className="note">{error}. Run <code>npm run data</code> to build public/data.</p></div>}
    </div>
  )
}

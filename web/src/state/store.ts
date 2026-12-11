import { create } from 'zustand'
import type { Registry } from '../data/registry'
import type { CityMeta, CampusKey } from '../geo'
import type { CampusEvent, Forecast, ScheduleResult, Sourced } from '../data/types'
import type { WalkRoute } from '../data/walk'
import type { BackendState, PlanState } from '../data/api'
import type { HeroLayout } from '../scene/heroGeometry'
import type { IndoorModel } from '../data/indoor'

export type Level = 'city' | 'campus' | 'building'
export type LayerKey = 'labels' | 'status' | 'congestion' | 'routes' | 'events' | 'lots'

export type CameraIntent =
  | { kind: 'overview' }
  | { kind: 'nyc' }
  | { kind: 'campus'; campus: CampusKey }
  | { kind: 'building'; id: string; floor?: number | null }
  | { kind: 'route' }
  | { kind: 'reveal' }
  | { kind: 'restore' }
  | { kind: 'inside'; id: string; floor: number }

export type DayRoute = { legs: { from: string; to: string; route: WalkRoute }[]; activeLeg: number | null }

type State = {
  meta: CityMeta | null
  registry: Registry | null
  backend: BackendState | null
  level: Level
  campus: CampusKey | null
  selectedId: string | null
  hoveredId: string | null
  layers: Record<LayerKey, boolean>
  exploded: boolean
  floor: number | null
  inside: boolean
  room: string | null
  iso: boolean
  dusk: boolean
  photo: boolean
  photoAttribution: string
  inspect: { bin: number; h: number; year: number; x: number; z: number } | null
  reducedMotion: boolean
  perf: boolean
  intent: CameraIntent & { nonce: number }
  schedule: Sourced<ScheduleResult> | null
  plan: PlanState | null
  demo: boolean
  alternative: number
  activeActivity: string | null
  dayRoute: DayRoute | null
  indoor: { target: string | null; accessible: boolean }
  now: Date
  heroLayout: HeroLayout | null
  interior: IndoorModel | null
  forecasts: Record<string, Forecast>
  events: CampusEvent[]
  goalsVersion: number
  planDate: string
  section: string | null
  colOpen: boolean
  originVersion: number
  stats: { tiles: number; triangles: number; calls: number; fps: number; geometries: number }
  set: (p: Partial<State>) => void
  fly: (intent: CameraIntent) => void
  toggleLayer: (k: LayerKey) => void
  select: (id: string | null) => void
}

const prefersReduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

export const useStore = create<State>((set, get) => ({
  meta: null,
  registry: null,
  backend: null,
  level: 'city',
  campus: null,
  selectedId: null,
  hoveredId: null,
  layers: { labels: true, status: true, congestion: true, routes: true, events: true, lots: true },
  exploded: false,
  floor: null,
  inside: false,
  room: null,
  iso: false,
  dusk: false,
  photo: false,
  photoAttribution: '',
  inspect: null,
  reducedMotion: prefersReduced,
  perf: false,
  intent: { kind: 'reveal', nonce: 0 },
  schedule: null,
  plan: null,
  demo: false,
  alternative: 0,
  activeActivity: null,
  dayRoute: null,
  indoor: { target: null, accessible: false },
  now: new Date(),
  heroLayout: null,
  interior: null,
  forecasts: {},
  events: [],
  goalsVersion: 0,
  section: null,
  originVersion: 0,
  colOpen: typeof localStorage === 'undefined' || localStorage.getItem('dao.colOpen') !== '0',
  planDate: new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }),
  stats: { tiles: 0, triangles: 0, calls: 0, fps: 0, geometries: 0 },
  set: (p) => set(p),
  fly: (intent) => set({ intent: { ...intent, nonce: get().intent.nonce + 1 } }),
  toggleLayer: (k) => set({ layers: { ...get().layers, [k]: !get().layers[k] } }),
  select: (id) => {
    if (!id) {
      set({ selectedId: null, exploded: false, floor: null, inside: false, room: null, hoveredId: null, indoor: { ...get().indoor, target: null }, level: get().campus ? 'campus' : 'city' })
      get().fly({ kind: 'restore' })
      return
    }
    const b = get().registry?.byId.get(id)
    if (!b) return
    set({ selectedId: id, level: 'building', campus: b.campus !== 'other' ? b.campus : null, exploded: false, floor: null, inside: false, room: null, indoor: { ...get().indoor, target: null } })
    get().fly({ kind: 'building', id })
  },
}))

import type { CampusEvent, Forecast, ScheduleResult, Sourced } from './types'
import { fixtureEvents, fixtureForecast, fixtureSchedule } from './fixtures'

const BASE = (import.meta.env.VITE_DAO_API as string | undefined) ?? '/api'

export type Capability = 'forecast' | 'schedule' | 'travel' | 'events' | 'facilities'

const EXPECTED: Record<Capability, { method: 'get' | 'post'; path: string }> = {
  facilities: { method: 'get', path: '/facilities' },
  forecast: { method: 'get', path: '/facilities/{facility_id}/forecast' },
  schedule: { method: 'post', path: '/schedules' },
  travel: { method: 'post', path: '/travel' },
  events: { method: 'get', path: '/events' },
}

export type BackendState = { reachable: boolean; checkedAt: string; capabilities: Record<Capability, boolean>; detail: string }

let state: BackendState | null = null

export async function probeBackend(): Promise<BackendState> {
  const capabilities = Object.fromEntries(Object.keys(EXPECTED).map((k) => [k, false])) as Record<Capability, boolean>
  try {
    const res = await fetch(`${BASE}/openapi.json`, { signal: AbortSignal.timeout(2500) })
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error(`HTTP ${res.status}`)
    const spec = await res.json()
    for (const [cap, { method, path }] of Object.entries(EXPECTED)) capabilities[cap as Capability] = Boolean(spec.paths?.[path]?.[method])
    state = { reachable: true, checkedAt: new Date().toISOString(), capabilities, detail: `${spec.info?.title ?? 'DAO API'} ${spec.info?.version ?? ''}`.trim() }
  } catch (e) {
    state = { reachable: false, checkedAt: new Date().toISOString(), capabilities, detail: e instanceof Error ? e.message : 'unreachable' }
  }
  return state
}

const live = (cap: Capability) => Boolean(state?.reachable && state.capabilities[cap])

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000) })
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`)
  return res.json()
}

const FIXTURE_NOTE = 'Development fixture — backend endpoint not connected'

export async function getForecast(facilityId: string, at: Date, target?: string): Promise<Sourced<Forecast>> {
  if (live('forecast')) {
    try {
      const q = new URLSearchParams({ at: at.toISOString(), ...(target ? { target } : {}) })
      const data = await call<Forecast>('GET', `/facilities/${facilityId}/forecast?${q}`)
      return { data, status: data.status === 'unknown' ? 'unavailable' : data.status, source: `DAO backend · model ${data.model_version ?? 'n/a'}` }
    } catch (e) {
      return { data: fixtureForecast(facilityId, at, target), status: 'simulated', source: FIXTURE_NOTE, note: String(e) }
    }
  }
  return { data: fixtureForecast(facilityId, at, target), status: 'simulated', source: FIXTURE_NOTE }
}

export async function getForecastCurve(facilityId: string, day: Date, target?: string) {
  const start = new Date(day)
  start.setHours(5, 0, 0, 0)
  const hours = Array.from({ length: 19 }, (_, i) => new Date(start.getTime() + i * 3600000))
  return Promise.all(hours.map((h) => getForecast(facilityId, h, target)))
}

export async function getSchedule(date: string, ids: Record<string, string>): Promise<Sourced<ScheduleResult>> {
  if (live('schedule')) {
    try {
      const data = await call<ScheduleResult>('POST', '/schedules', { date, timezone: 'America/New_York', alternatives: 3 })
      return { data, status: 'predicted', source: 'DAO backend optimizer (CP-SAT)' }
    } catch (e) {
      return { data: fixtureSchedule(date, ids), status: 'simulated', source: FIXTURE_NOTE, note: String(e) }
    }
  }
  return { data: fixtureSchedule(date, ids), status: 'simulated', source: 'Sample day — backend optimizer not connected' }
}

export async function getEvents(date: string, ids: Record<string, string>): Promise<Sourced<CampusEvent[]>> {
  if (live('events')) {
    try {
      return { data: await call<CampusEvent[]>('GET', `/events?date=${date}`), status: 'verified', source: 'DAO backend event discovery' }
    } catch (e) {
      return { data: fixtureEvents(date, ids), status: 'simulated', source: FIXTURE_NOTE, note: String(e) }
    }
  }
  return { data: fixtureEvents(date, ids), status: 'simulated', source: 'Sample events — backend event discovery not connected' }
}

export async function getTravel(originId: string, destinationId: string) {
  if (!live('travel')) return null
  try {
    return await call<{ duration_seconds: number | null; distance_meters: number | null; status: string; provider: string; reason: string | null }>('POST', '/travel', { origin_id: originId, destination_id: destinationId, mode: 'WALK' })
  } catch {
    return null
  }
}

export const backendState = () => state

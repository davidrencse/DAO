import type { CampusEvent, Forecast, ScheduleResult, Sourced } from './types'
import { fixtureEvents, fixtureForecast } from './fixtures'
import { localClasses, localImport, localMeetings, localPlan, readOrigin } from './local'

const ROOT = (import.meta.env.VITE_DAO_API as string | undefined) ?? ''
const V1 = ROOT + '/api/v1'

export type Capability = 'facilities' | 'forecast' | 'hours' | 'status' | 'travel' | 'events' | 'rooms' | 'students' | 'commitments' | 'classes' | 'schedule' | 'replan' | 'dailyPlans' | 'quickPlan' | 'planChat' | 'closurePreview'

const EXPECTED: Record<Capability, [method: string, path: string]> = {
  facilities: ['get', '/api/v1/facilities'],
  forecast: ['get', '/api/v1/facilities/{facility_id}/forecasts'],
  hours: ['get', '/api/v1/facilities/{facility_id}/hours'],
  status: ['get', '/api/v1/facilities/{facility_id}/status'],
  travel: ['post', '/api/v1/travel-times'],
  events: ['get', '/api/v1/events'],
  rooms: ['get', '/api/v1/study-rooms/availability'],
  students: ['post', '/api/v1/students'],
  commitments: ['get', '/api/v1/students/{student_id}/commitments'],
  classes: ['get', '/api/v1/students/{student_id}/classes'],
  schedule: ['post', '/api/v1/students/{student_id}/schedules/day'],
  replan: ['post', '/api/v1/students/{student_id}/schedules/replan'],
  dailyPlans: ['get', '/api/v1/students/{student_id}/daily-plans/{day}'],
  quickPlan: ['post', '/api/v1/students/{student_id}/schedules/quick-plan'],
  planChat: ['post', '/api/v1/students/{student_id}/schedules/chat'],
  closurePreview: ['post', '/api/v1/students/{student_id}/schedules/simulate-closure'],
}

export type BackendState = { reachable: boolean; checkedAt: string; capabilities: Record<Capability, boolean>; detail: string; universityId: string | null }

let state: BackendState | null = null

export async function probeBackend(): Promise<BackendState> {
  const capabilities = Object.fromEntries(Object.keys(EXPECTED).map((k) => [k, false])) as Record<Capability, boolean>
  try {
    const res = await fetch(`${ROOT}/openapi.json`, { signal: AbortSignal.timeout(2500) })
    if (!res.ok || !res.headers.get('content-type')?.includes('json')) throw new Error(`HTTP ${res.status}`)
    const spec = await res.json()
    for (const [cap, [method, path]] of Object.entries(EXPECTED)) capabilities[cap as Capability] = Boolean(spec.paths?.[path]?.[method])
    state = { reachable: true, checkedAt: new Date().toISOString(), capabilities, detail: `${spec.info?.title ?? 'DAO API'} ${spec.info?.version ?? ''}`.trim(), universityId: null }
    try {
      const unis = await call<{ id: string; name: string }[]>('GET', '/universities')
      state.universityId = unis.find((u) => /new york/i.test(u.name))?.id ?? unis[0]?.id ?? null
    } catch { state.universityId = null }
  } catch (e) {
    state = { reachable: false, checkedAt: new Date().toISOString(), capabilities, detail: e instanceof Error ? e.message : 'unreachable', universityId: null }
  }
  return state
}

export const live = (cap: Capability) => Boolean(state?.reachable && state.capabilities[cap])
export const backendState = () => state

export class ApiError extends Error {
  constructor(public status: number, public body: unknown) { super(`HTTP ${status}`) }
}

async function call<T>(method: string, path: string, body?: unknown, student?: Session): Promise<T> {
  const headers: Record<string, string> = {}
  if (body) headers['content-type'] = 'application/json'
  if (student) headers['x-student-token'] = student.token
  const res = await fetch(V1 + path, { method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(path.includes('/schedules/') ? 90000 : 20000) })
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null))
  return res.json()
}

type Session = { id: string; token: string }
const SESSION_KEY = 'dao.student'

let creatingSession: Promise<Session> | undefined

export async function studentSession(): Promise<Session | null> {
  const legacy = JSON.parse(sessionStorage.getItem('dao.student.v1') ?? 'null')
  if (legacy?.id && legacy?.access_token) {
    const session = { id: legacy.id, token: legacy.access_token }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    return session
  }
  const stored = localStorage.getItem(SESSION_KEY)
  if (stored) return JSON.parse(stored)
  if (!live('students')) return null
  creatingSession ??= call<{ id: string; access_token: string }>('POST', '/students', state?.universityId ? { university_id: state.universityId } : {}).then(created => {
    const session = { id: created.id, token: created.access_token }
    localStorage.setItem(SESSION_KEY, JSON.stringify(session))
    return session
  }).finally(() => { creatingSession = undefined })
  return creatingSession
}

async function studentCall<T>(method: string, path: string, body?: unknown) {
  const session = await studentSession()
  if (!session) throw new Error('Connect the DAO backend first.')
  return call<T>(method, `/students/${session.id}${path}`, body, session)
}

export type BuildingPreferences = { preferred_study_locations: string[]; preferred_gym_locations: string[] }
export const getBuildingPreferences = () => studentCall<BuildingPreferences>('GET', '/preferences')
export const saveBuildingPreferences = (body: BuildingPreferences) => studentCall<BuildingPreferences>('PATCH', '/preferences/buildings', body)
export const changePlanInChat = (date: string, schedule_id: string, alternative_index: number, message: string) => studentCall<{ status: string; message: string; schedule?: ScheduleResult }>('POST', '/schedules/chat', { date, schedule_id, alternative_index, message })
export const previewClosure = (date: string, schedule_id: string, alternative_index: number) => studentCall<ScheduleResult>('POST', '/schedules/simulate-closure', { date, schedule_id, alternative_index })

const FIXTURE = 'Frontend fixture — backend forecast endpoint not connected'

export async function getForecast(facilityId: string, at: Date, target?: string): Promise<Sourced<Forecast>> {
  if (!live('forecast')) return { data: fixtureForecast(facilityId, at, target), status: 'simulated', source: FIXTURE }
  try {
    const q = new URLSearchParams({ at: at.toISOString(), ...(target ? { target } : {}) })
    const data = await call<Forecast>('GET', `/facilities/${facilityId}/forecasts?${q}`)
    return { data, status: data.status === 'unknown' ? 'unavailable' : data.status, source: `DAO backend · ${data.model_version ? 'model ' + data.model_version : 'no model'}`, note: data.reason }
  } catch (e) {
    return { data: { ...fixtureForecast(facilityId, at, target), status: 'unknown', mean: null, lower: null, upper: null }, status: 'unavailable', source: 'Backend forecast request failed', note: String(e) }
  }
}

export async function getForecastCurve(facilityId: string, day: Date, target?: string) {
  const start = new Date(day)
  start.setHours(5, 0, 0, 0)
  return Promise.all(Array.from({ length: 19 }, (_, i) => getForecast(facilityId, new Date(start.getTime() + i * 3600000), target)))
}

export type PlanState =
  | { kind: 'offline'; detail: string }
  | { kind: 'empty'; detail: string }
  | { kind: 'plan'; result: Sourced<ScheduleResult>; chosen: number | null }
  | { kind: 'error'; detail: string }

export async function getPersonalPlan(date: string): Promise<PlanState> {
  if (!live('schedule')) return { kind: 'empty', detail: '' }
  try {
    const session = await studentSession()
    if (!session) return { kind: 'empty', detail: '' }
    if (live('dailyPlans')) {
      const chosen = await call<{ schedule: ScheduleResult; alternative_index: number } | null>('GET', `/students/${session.id}/daily-plans/${date}`, undefined, session).catch(() => null)
      if (chosen?.schedule) return { kind: 'plan', result: { data: chosen.schedule, status: 'predicted', source: 'DAO planner' }, chosen: chosen.alternative_index }
    }
    return { kind: 'empty', detail: '' }
  } catch (e) {
    return { kind: 'empty', detail: '' }
  }
}

export async function choosePlan(date: string, scheduleId: string, index: number) {
  if (!live('dailyPlans')) throw new Error('Connect to DAO before approving a plan.')
  const session = await studentSession()
  if (!session) throw new Error('DAO session unavailable.')
  return await call<{ todoist?: { url: string } }>('PUT', `/students/${session.id}/daily-plans/${date}`, { schedule_id: scheduleId, alternative_index: index, publish_todoist: true }, session)
}

async function discovered(): Promise<CampusEvent[]> {
  try { return (await fetch('/data/events.json').then((r) => r.json())).events } catch { return [] }
}

export async function getEvents(date?: string): Promise<CampusEvent[]> {
  const [own, found] = await Promise.all([getCampusEvents(date), discovered()])
  const seen = new Set(own.map((e) => e.title + e.start))
  return [...own, ...found.filter((e) => !seen.has(e.title + e.start))].sort((a, b) => a.start.localeCompare(b.start))
}

async function getCampusEvents(date?: string): Promise<CampusEvent[]> {
  const fallback = () => { const reg = (window as unknown as { __daoIds?: Record<string, string> }).__daoIds ?? {}; return fixtureEvents(date ?? new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), reg) }
  if (!live('events')) return fallback()
  try {
    const raw = await call<{ id: string; name: string; start: string; end: string; facility_id: string | null; location?: string; source_url?: string; categories?: string[] }[]>('GET', `/events${date ? `?day=${date}` : ''}`)
    const list = raw.map((e) => ({ id: e.id, title: e.name, start: e.start, end: e.end, facility_id: e.facility_id, category: e.categories?.[0] ?? 'event', source_url: e.source_url, location: e.location }))
    return list.length ? list : fallback()
  } catch { return fallback() }
}

export async function replanDay(previous: ScheduleResult, goals: Goal[], alternative: number, reasons: string[]): Promise<ScheduleResult> {
  if (!live('replan') || previous.student_id === 'local') return localPlan(previous.date, goals)
  return studentCall<ScheduleResult>('POST', '/schedules/replan', {
    previous_schedule_id: previous.id, previous_alternative_index: alternative, reasons,
    day: previous.request ?? { date: previous.date, activities: goals, allow_estimated_travel: true, use_default_activities: false },
  })
}

export async function getTravel(originId: string, destinationId: string) {
  if (!live('travel')) return null
  try {
    return await call<{ duration_seconds: number | null; distance_meters: number | null; status: string; provider: string; reason: string | null }>('POST', '/travel-times', { origin_id: originId, destination_id: destinationId, mode: 'WALK' })
  } catch { return null }
}

export type StudyRooms = { status: string; rooms: { id: string; name?: string; capacity?: number }[]; room_catalog?: { id: string; name?: string; capacity?: number }[]; reason?: string; source_url?: string; policy?: Record<string, unknown> }

export async function getStudyRooms(facilityId: string, start: Date, end: Date, attendees = 2): Promise<StudyRooms | null> {
  if (!live('rooms')) return null
  try {
    return await call<StudyRooms>('GET', `/study-rooms/availability?${new URLSearchParams({ facility_id: facilityId, start: start.toISOString(), end: end.toISOString(), attendees: String(attendees) })}`)
  } catch { return null }
}


export type ClassRow = { id: string; title: string; kind?: string; start: string; end: string; facility_id: string | null; location: string | null; rrule?: string | null }
export type ImportResult = { imported: number; ambiguities: { record: number; reason: string }[]; status: string }
export type Goal = { id: string; title: string; kind: 'study' | 'gym' | 'meal' | 'event' | 'lab' | 'break'; duration_minutes: number; facility_ids: string[]; required: boolean; event_id?: string; earliest?: string; latest?: string }

export async function listClasses(date: string): Promise<ClassRow[]> {
  if (live('classes')) {
    try {
      const session = await studentSession()
      if (session) {
        const online = await call<ClassRow[]>('GET', `/students/${session.id}/classes?day=${date}`, undefined, session)
        const ids = new Set(online.map(row => row.id.endsWith(':' + row.start) ? row.id.slice(0, -row.start.length - 1) : row.id))
        return [...online, ...localClasses(date).filter(row => !ids.has(row.id.slice(0, -date.length - 1)))].sort((a, b) => a.start.localeCompare(b.start))
      }
    } catch {}
  }
  return localClasses(date)
}

export async function importClasses(format: 'json' | 'ics', content: string): Promise<ImportResult> {
  if (live('classes')) {
    try {
      const session = await studentSession()
      if (session) return await call<ImportResult>('POST', `/students/${session.id}/classes/import`, { format, content, timezone: 'America/New_York' }, session)
    } catch (e) { if (e instanceof ApiError && e.status === 422) throw e }
  }
  return localImport(format, content)
}

async function syncOfflineClasses(date: string) {
  const offline = localMeetings(date)
  if (!offline.length) return
  const saved = await studentCall<{ external_id: string }[]>('GET', '/classes')
  const existing = new Set(saved.map(row => row.external_id))
  const missing = offline.filter(row => !existing.has(row.external_id))
  if (!missing.length) return
  const result = await studentCall<ImportResult>('POST', '/classes/import', { format: 'json', content: JSON.stringify(missing), timezone: 'America/New_York' })
  if (result.status !== 'imported') throw new Error(result.ambiguities[0]?.reason ?? 'Some offline classes need review.')
}

export async function buildDay(date: string, goals: Goal[]): Promise<ScheduleResult> {
  if (!live('schedule')) return localPlan(date, goals)
  await syncOfflineClasses(date)
  if (live('quickPlan')) return studentCall<ScheduleResult>('POST', '/schedules/quick-plan', { date, activities: goals })
  return studentCall<ScheduleResult>('POST', '/schedules/day', {
    date, timezone: 'America/New_York', alternatives: 3, travel_mode: 'WALK', allow_estimated_travel: true, allow_simulated_forecasts: true, use_default_activities: false,
    ...(readOrigin()?.facilityId ? { origin_facility_id: readOrigin()!.facilityId } : {}),
    activities: goals.map((g) => ({ id: g.id, title: g.title, kind: g.kind, duration_minutes: g.duration_minutes, facility_ids: g.facility_ids, required: g.required, ...(g.event_id ? { event_id: g.event_id } : {}), ...(g.earliest ? { earliest: g.earliest } : {}), ...(g.latest ? { latest: g.latest } : {}) })),
  })
}

export type TodoTask = { id: string; title: string; status: 'open' | 'completed'; source: string; available?: boolean; estimated_minutes: number | null; due_on?: string | null; due_at?: string | null; external_id?: string }
export const listTasks = () => studentCall<TodoTask[]>('GET', '/tasks')
export const refreshTodoist = () => studentCall<{ imported: number }>('POST', '/tasks/import/todoist')
export const createTask = (title: string, estimated_minutes: number) => studentCall<TodoTask>('POST', '/tasks', { title, estimated_minutes })
export const updateTask = (id: string, patch: { status?: 'open' | 'completed'; estimated_minutes?: number }) => studentCall<TodoTask>('PATCH', `/tasks/${encodeURIComponent(id)}`, patch)

export const chatWithAdaption = (messages: { role: 'user' | 'assistant'; content: string }[]) => call<{ message: string }>('POST', '/chat', { messages })

export const connectedTodoistTasks = () => call<TodoTask[]>('GET', '/todoist/tasks')

export const addConnectedTask = (title: string) => call('POST', '/todoist/tasks', { title })
export const editConnectedTask = (id: string, title: string) => call('PATCH', `/todoist/tasks/${encodeURIComponent(id)}`, { title })

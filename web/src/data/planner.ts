import type { ScheduleResult, ScheduledActivity } from './types'

const base = ((import.meta.env.VITE_DAO_API as string | undefined) ?? '/api') + '/api/v1'
const profileKey = 'dao.student.v1'
export type Profile = { id: string; access_token: string }
export type Task = { id: string; title: string; estimated_minutes: number | null; source: string; status: string; available?: boolean }
export type Meeting = { external_id: string; title: string; start: string; end: string; kind: string; facility_id?: string | null; location?: string | null; status?: string; rrule?: string }
export type Choice = { schedule_id: string; alternative_index: number; schedule: ScheduleResult; stale: boolean }
export type Issue = { record: number | string; reason: string }
export type ImportResult = { status: string; items: Meeting[]; issues: Issue[] }
export type Goal = { id: string; title: string; kind: string; duration_minutes: number; required: boolean }
export type PlanResult = ScheduleResult & { request?: { task_ids: string[]; activities: Goal[]; allow_estimated_travel: boolean }; differences?: { activity_id: string; change: string; before?: ScheduledActivity; after?: ScheduledActivity }[] }

export class PlannerError extends Error {
  constructor(public status: number, detail: string) { super(detail) }
}

export async function plannerCall<T>(profile: Profile | null, path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`${base}${profile ? `/students/${profile.id}` : ''}${path}`, {
    method, headers: { ...(profile && { 'X-Student-Token': profile.access_token }), ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(90000),
  })
  if (!res.ok) {
    const error = await res.json().catch(() => null)
    const detail = typeof error?.detail === 'string' ? error.detail : error?.detail?.[0]?.msg
    throw new PlannerError(res.status, detail ?? `Planner request failed (${res.status})`)
  }
  return (path.endsWith('.ics') ? res.blob() : res.json()) as Promise<T>
}

export const hasPlannerProfile = () => Boolean(sessionStorage.getItem(profileKey))

export async function plannerProfile(): Promise<Profile> {
  const saved = sessionStorage.getItem(profileKey)
  if (saved) {
    const profile = JSON.parse(saved) as Profile
    if (typeof profile.id === 'string' && typeof profile.access_token === 'string') return profile
  }
  const profile = await plannerCall<Profile>(null, '/students', 'POST', {})
  sessionStorage.setItem(profileKey, JSON.stringify(profile))
  return profile
}

// Resolve a local wall time in the campus zone, rejecting DST gaps/folds.
export function campusTimestamp(value: string) {
  const guess = Date.parse(`${value}:00Z`)
  if (!Number.isFinite(guess)) throw new Error('Enter a valid campus date and time.')
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' })
  const matches = [-4, -5].map(offset => new Date(guess - offset * 3600000)).filter(dt => format.format(dt).replace(' ', 'T') === value)
  if (matches.length !== 1) throw new Error('That campus time is ambiguous or does not exist.')
  return matches[0].toISOString()
}
import type { CampusEvent, Forecast, ScheduleResult } from './types'
import { nyParts } from './hours'

export function simulatedOccupancy(at: Date) {
  const { hour, weekday } = nyParts(at)
  const weekend = weekday === 0 || weekday === 6 ? 1 : 0
  return Math.min(0.99, Math.max(0.01, 0.18 + 0.43 * Math.exp(-(((hour - 18) / 3) ** 2)) + 0.23 * Math.exp(-(((hour - 12) / 3) ** 2)) - 0.08 * weekend))
}

export function fixtureForecast(facilityId: string, at: Date, target = 'gym_occupancy'): Forecast {
  const mean = simulatedOccupancy(at)
  const scale = target === 'dining_wait' ? 30 : 1
  return {
    facility_id: facilityId,
    at: at.toISOString(),
    target,
    status: 'simulated',
    mean: Math.round(mean * scale * 1000) / 1000,
    lower: Math.round(Math.max(0, mean - 0.09) * scale * 1000) / 1000,
    upper: Math.round(Math.min(1, mean + 0.09) * scale * 1000) / 1000,
    unit: scale > 1 ? 'minutes' : 'fraction',
    model_version: 'fixture-seasonal-v1',
    reason: 'Frontend fixture mirroring the backend development seasonal model; no real occupancy observations',
  }
}

const at = (date: string, hm: string) => new Date(`${date}T${hm}:00-05:00`).toISOString()

export function fixtureSchedule(date: string, ids: Record<string, string>): ScheduleResult {
  const f = (k: string, d: Date) => fixtureForecast(ids[k], d)
  const base = [
    { id: 'cls-1', title: 'ECE-UY 2004 · Fundamentals of Electrical Engineering', kind: 'class' as const, start: at(date, '09:30'), end: at(date, '10:50'), facility_id: ids['rogers-hall'], fixed: true, reservation_id: null, forecast: null, room: 'Room unassigned' },
    { id: 'study-1', title: 'Study block', kind: 'study' as const, start: at(date, '11:15'), end: at(date, '12:30'), facility_id: ids['dibner'], fixed: false, reservation_id: null, forecast: null },
    { id: 'meal-1', title: 'Lunch', kind: 'meal' as const, start: at(date, '13:30'), end: at(date, '14:15'), facility_id: ids['weinstein'], fixed: false, reservation_id: null, forecast: null },
    { id: 'cls-2', title: 'CSCI-UA 310 · Basic Algorithms', kind: 'class' as const, start: at(date, '14:30'), end: at(date, '15:45'), facility_id: ids['kimmel'], fixed: true, reservation_id: null, forecast: null, room: 'Room unassigned' },
    { id: 'gym-1', title: 'Strength session', kind: 'gym' as const, start: at(date, '16:15'), end: at(date, '17:15'), facility_id: ids['404-fitness'], fixed: false, reservation_id: null, forecast: null },
    { id: 'study-2', title: 'Evening study', kind: 'study' as const, start: at(date, '17:45'), end: at(date, '19:15'), facility_id: ids['bobst'], fixed: false, reservation_id: null, forecast: null },
  ]
  const withForecast = base.map((a) => (a.fixed ? a : { ...a, forecast: f(Object.keys(ids).find((k) => ids[k] === a.facility_id)!, new Date(a.start)) }))
  const alt = withForecast.map((a) => (a.id === 'gym-1' ? { ...a, start: at(date, '19:30'), end: at(date, '20:00'), title: 'Short strength session' } : a.id === 'study-2' ? { ...a, start: at(date, '16:15'), end: at(date, '19:00') } : a)).sort((a, b) => a.start.localeCompare(b.start))
  const legs = (list: typeof withForecast) =>
    list.slice(1).map((b, i) => ({ from_activity_id: list[i].id, to_activity_id: b.id, duration_seconds: null, distance_meters: null, status: 'unknown', provider: 'frontend_walk_graph', mode: 'WALK' as const, reason: 'Computed client-side on NYC street centerlines', buffer_minutes: 5 }))
  return {
    id: 'fixture-day',
    student_id: 'fixture-student',
    date,
    status: 'feasible',
    explanations: [],
    alternatives: [
      { activities: withForecast, travel: legs(withForecast), objective_score: 0, solver_status: 'FIXTURE', explanation: { objective: 'Gym placed at 4:15pm, before the simulated 6pm peak; evening study at Bobst keeps you on the Manhattan campus after your last class.', grid_minutes: 15, travel_assumptions: ['Cross-campus leg walks the Manhattan Bridge; transit routing needs the backend'], omitted_activities: [], unavailable: [] } },
      { activities: alt, travel: legs(alt), objective_score: 0, solver_status: 'FIXTURE', explanation: { objective: 'Longer uninterrupted study block; gym shortened and pushed to 7:30pm, 30 minutes before the Friday close.', grid_minutes: 15, travel_assumptions: [], omitted_activities: [], unavailable: [] } },
    ],
  }
}

export function fixtureEvents(date: string, ids: Record<string, string>): CampusEvent[] {
  return [
    { id: 'evt-1', title: 'Open studio hours', start: at(date, '12:00'), end: at(date, '16:00'), facility_id: ids['makerspace'], category: 'engineering' },
    { id: 'evt-2', title: 'Late study night', start: at(date, '20:00'), end: at(date, '23:00'), facility_id: ids['bobst'], category: 'study' },
    { id: 'evt-3', title: 'Student org showcase', start: at(date, '18:00'), end: at(date, '20:00'), facility_id: ids['kimmel'], category: 'social' },
  ]
}

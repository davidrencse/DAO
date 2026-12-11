import type { ScheduleResult, ScheduledActivity } from './types'
import type { ClassRow, Goal, ImportResult } from './api'
import { simulatedOccupancy, fixtureForecast } from './fixtures'
import { isOpenAt, nyParts } from './hours'
import { useStore } from '../state/store'

type Meeting = { external_id: string; title: string; start: string; end: string; facility_id?: string; location?: string; rrule?: string }

const KEY = 'dao.classes'
const read = (): Meeting[] => JSON.parse(localStorage.getItem(KEY) ?? '[]')
const write = (m: Meeting[]) => localStorage.setItem(KEY, JSON.stringify(m))
const WD = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

function expand(m: Meeting, date: string): ClassRow | null {
  const start = new Date(m.start), end = new Date(m.end)
  const first = nyParts(start).iso
  const dayWd = WD[new Date(date + 'T12:00:00Z').getUTCDay()]
  const make = () => {
    const shift = (new Date(date + 'T12:00:00Z').getTime() - new Date(first + 'T12:00:00Z').getTime())
    return { id: `${m.external_id}:${date}`, title: m.title, kind: 'class', start: new Date(start.getTime() + shift).toISOString(), end: new Date(end.getTime() + shift).toISOString(), facility_id: m.facility_id ?? null, location: m.location ?? null }
  }
  if (!m.rrule) return first === date ? make() : null
  if (date < first) return null
  const byday = /BYDAY=([A-Z,]+)/.exec(m.rrule)?.[1]?.split(',') ?? [WD[new Date(first + 'T12:00:00Z').getUTCDay()]]
  const until = /UNTIL=(\d{8})/.exec(m.rrule)?.[1]
  if (until && date.replace(/-/g, '') > until) return null
  return byday.includes(dayWd) ? make() : null
}

export const localMeetings = (date: string) => read().filter(m => expand(m, date) !== null)
export const localClasses = (date: string) => read().map((m) => expand(m, date)).filter(Boolean).sort((a, b) => a!.start.localeCompare(b!.start)) as ClassRow[]

function parseIcs(text: string): Meeting[] {
  const unfolded = text.replace(/\r?\n[ \t]/g, '')
  const events = unfolded.split('BEGIN:VEVENT').slice(1)
  const val = (block: string, key: string) => new RegExp(`^${key}[^:\\n]*:(.*)$`, 'm').exec(block)?.[1]?.trim()
  const dt = (v?: string) => {
    if (!v) return null
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v)
    if (!m) return null
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`
    return m[7] ? new Date(iso + 'Z').toISOString() : new Date(iso + '-05:00').toISOString()
  }
  return events.flatMap((b, i) => {
    const start = dt(val(b, 'DTSTART')), end = dt(val(b, 'DTEND'))
    if (!start || !end) return []
    return [{ external_id: val(b, 'UID') ?? `ics-${i}`, title: val(b, 'SUMMARY') ?? 'Class', start, end, location: val(b, 'LOCATION')?.replace(/\\,/g, ',') ?? undefined, rrule: val(b, 'RRULE') ?? undefined }]
  })
}

export function localImport(format: 'json' | 'ics', content: string): ImportResult {
  const incoming: Meeting[] = format === 'json' ? JSON.parse(content) : parseIcs(content)
  const registry = useStore.getState().registry
  for (const m of incoming) {
    if (!m.facility_id && m.location && registry) {
      const loc = m.location.toLowerCase()
      const hit = registry.buildings.find((b) => b.facilityId && (loc.includes(b.short.toLowerCase()) || loc.includes(b.name.toLowerCase())))
      if (hit) m.facility_id = hit.facilityId
    }
  }
  const byId = new Map(read().map((m) => [m.external_id, m]))
  incoming.forEach((m) => byId.set(m.external_id, m))
  write([...byId.values()])
  return { imported: incoming.length, ambiguities: [], status: 'imported' }
}

const HOURS_KEY: Record<string, string> = {}

function nyDate(date: string, minutes: number) {
  const off = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(new Date(date + 'T12:00:00Z')).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5'
  const m = off.match(/GMT([+-])(\d+)/)
  const sign = m?.[1] === '+' ? 1 : -1
  const hours = Number(m?.[2] ?? 5) * sign
  return new Date(new Date(date + 'T00:00:00Z').getTime() + (minutes - hours * 60) * 60000)
}

export type Origin = { id: string; label: string; x: number; z: number; facilityId?: string }
export const readOrigin = (): Origin | null => JSON.parse(localStorage.getItem('dao.origin') ?? 'null')

export function localPlan(date: string, goals: Goal[], alternatives = 3, fixedClasses?: ClassRow[]): ScheduleResult {
  const registry = useStore.getState().registry
  const origin = readOrigin()
  const pos = (fid: string | null) => { const b = fid ? registry?.byFacilityId.get(fid) : null; return b ? [b.x, b.z] as const : null }
  const travel = (a: readonly [number, number] | null, b: readonly [number, number] | null) => (a && b ? Math.ceil(Math.hypot(a[0] - b[0], a[1] - b[1]) * 1.35 / 1.3 / 60) + 5 : 10)
  const fixed = fixedClasses ?? localClasses(date)
  const hoursKey = (fid: string) => registry?.byFacilityId.get(fid)?.hoursKey ?? HOURS_KEY[fid]
  const busy: [number, number, string | null][] = fixed.map((c) => {
    const a = nyParts(new Date(c.start)), b = nyParts(new Date(c.end))
    return [Math.round(a.hour * 60), Math.round(b.hour * 60), c.facility_id]
  })
  const strategies = [
    { name: 'quiet', score: (m: number, occ: number) => occ * 100 + m / 60 },
    { name: 'early', score: (m: number, occ: number) => m + occ * 20 },
    { name: 'late', score: (m: number, occ: number) => -m + occ * 20 },
  ]
  const results = strategies.slice(0, alternatives).map((strategy) => {
    const taken = [...busy]
    const placed: ScheduledActivity[] = fixed.map((c) => ({ id: c.id, title: c.title, kind: 'class', start: c.start, end: c.end, facility_id: c.facility_id ?? '', fixed: true, reservation_id: null, forecast: null }))
    const omitted: string[] = []
    const ordered = [...goals].sort((a, b) => Number(b.required) - Number(a.required) || b.duration_minutes - a.duration_minutes)
    for (const g of ordered) {
      let best: { m: number; fid: string; s: number } | null = null
      const candidates = g.facility_ids.length ? g.facility_ids : registry?.buildings.filter((b) => b.facilityId).map((b) => b.facilityId!) ?? []
      for (let m = 8 * 60; m + g.duration_minutes <= 22 * 60; m += 15) {
        const e = m + g.duration_minutes
        if (taken.some(([a, b]) => m < b && e > a)) continue
        for (const fid of candidates.slice(0, 6)) {
          const here = pos(fid)
          const prev = taken.filter(([, b]) => b <= m).sort((x, y) => y[1] - x[1])[0]
          const next = taken.filter(([a]) => a >= e).sort((x, y) => x[0] - y[0])[0]
          const prevPos = prev ? pos(prev[2]) : origin ? [origin.x, origin.z] as const : null
          const earliest = prev ? prev[1] + travel(prevPos, here) : 7 * 60 + (origin ? travel(prevPos, here) : 0)
          if (m < earliest) continue
          if (next && e + travel(here, pos(next[2])) > next[0]) continue
          const at = nyDate(date, m)
          const key = hoursKey(fid)
          if (key && (!isOpenAt(key, at) || !isOpenAt(key, nyDate(date, e - 1)))) continue
          const occ = simulatedOccupancy(at)
          const s = strategy.score(m, occ)
          if (!best || s < best.s) best = { m, fid, s }
        }
      }
      if (!best) { omitted.push(g.id); continue }
      taken.push([best.m, best.m + g.duration_minutes, best.fid])
      const start = nyDate(date, best.m), end = nyDate(date, best.m + g.duration_minutes)
      placed.push({ id: g.id, title: g.title, kind: g.kind, start: start.toISOString(), end: end.toISOString(), facility_id: best.fid, fixed: false, reservation_id: null, forecast: fixtureForecast(best.fid, start, g.kind === 'meal' ? 'dining_wait' : undefined) })
    }
    placed.sort((a, b) => a.start.localeCompare(b.start))
    const why = strategy.name === 'quiet' ? 'Placed each plan at its least crowded time while keeping your classes fixed.' : strategy.name === 'early' ? 'Front-loads your plans so the evening stays free.' : 'Keeps the morning clear and pushes plans later in the day.'
    return {
      activities: placed,
      travel: placed.slice(1).map((b, i) => { const mins = travel(pos(placed[i].facility_id), pos(b.facility_id)) - 5; return { from_activity_id: placed[i].id, to_activity_id: b.id, duration_seconds: mins * 60, distance_meters: null, status: 'estimated', provider: 'street_network', mode: 'WALK' as const, reason: null, buffer_minutes: 5 } }),
      objective_score: 0, solver_status: 'LOCAL',
      explanation: { objective: why, grid_minutes: 15, travel_assumptions: [], omitted_activities: omitted, unavailable: [] },
    }
  })
  const feasible = results.some((r) => r.explanation.omitted_activities.every((id) => !goals.find((g) => g.id === id)?.required))
  return { id: `local-${date}-${Date.now().toString(36)}`, student_id: 'local', date, status: feasible ? 'feasible' : 'infeasible', alternatives: feasible ? results : [], explanations: feasible ? [] : [{ code: 'no_known_open_slot', detail: 'A required plan does not fit between your classes and opening hours.' }] }
}

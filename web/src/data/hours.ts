import type { Sourced } from './types'

type Span = [number, number] | null
type Hours = {
  valid: [string, string]
  week: Span[]
  modified: { from: string; to: string; span: Span; note?: string }[]
}

const SOURCE = 'gonyuathletics.com — NYU Athletics Facilities Hours & Access'
const RETRIEVED = '2026-12-11'
const h = (a: number, b: number): Span => [a, b]

const TABLE: Record<string, Hours> = {
  '404': {
    valid: ['2026-08-31', '2027-03-28'],
    week: [h(8, 20), h(6, 22.5), h(6, 22.5), h(6, 22.5), h(6, 22.5), h(6, 20), h(8, 20)],
    modified: [
      { from: '2026-12-14', to: '2026-12-18', span: h(6.5, 20) },
      { from: '2026-12-19', to: '2026-12-20', span: h(8, 18) },
      { from: '2026-12-21', to: '2026-12-22', span: h(6.5, 20) },
      { from: '2026-12-23', to: '2027-01-03', span: null, note: 'Winter closure' },
      { from: '2027-01-04', to: '2027-01-08', span: h(8, 19) },
      { from: '2027-01-09', to: '2027-01-10', span: h(8, 16) },
      { from: '2027-01-11', to: '2027-01-12', span: null, note: 'Cardio installation' },
      { from: '2027-01-13', to: '2027-01-15', span: h(8, 19) },
      { from: '2027-01-16', to: '2027-01-17', span: h(8, 16) },
      { from: '2027-01-18', to: '2027-01-18', span: null, note: 'MLK Day' },
      { from: '2027-02-15', to: '2027-02-15', span: h(8, 20) },
      { from: '2027-03-13', to: '2027-03-14', span: h(8, 16) },
      { from: '2027-03-15', to: '2027-03-19', span: h(8, 20) },
      { from: '2027-03-20', to: '2027-03-21', span: h(8, 16) },
      { from: '2027-03-28', to: '2027-03-28', span: null },
    ],
  },
  palladium: {
    valid: ['2026-08-31', '2027-03-28'],
    week: [h(8, 20), h(7.5, 22), h(7.5, 22), h(7.5, 22), h(7.5, 22), h(7.5, 21), h(8, 20)],
    modified: [],
  },
  baf: {
    valid: ['2026-08-31', '2026-12-13'],
    week: [h(9, 19), h(8, 22), h(8, 22), h(8, 22), h(8, 22), h(8, 20), h(9, 19)],
    modified: [
      { from: '2026-12-16', to: '2026-12-17', span: h(8, 20) },
      { from: '2026-12-19', to: '2026-12-20', span: h(9, 17) },
      { from: '2026-12-21', to: '2026-12-22', span: h(8, 20) },
      { from: '2026-12-23', to: '2027-01-03', span: null, note: 'Winter closure' },
    ],
  },
}

export function nyParts(date: Date) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' })
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]))
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday)
  return { iso: `${p.year}-${p.month}-${p.day}`, weekday, hour: Number(p.hour) + Number(p.minute) / 60 }
}

export const fmtHour = (v: number) => {
  const hr = Math.floor(v), m = Math.round((v - hr) * 60)
  const suffix = hr >= 12 && hr < 24 ? 'pm' : 'am'
  const h12 = ((hr + 11) % 12) + 1
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''}${suffix}`
}

export const fmtSpan = (s: Span) => (s ? `${fmtHour(s[0])} – ${fmtHour(s[1])}` : 'Closed')

export type DayHours = { iso: string; span: Span; modified: boolean; note?: string }

function dayHours(hours: Hours, iso: string, weekday: number): DayHours {
  const mod = hours.modified.find((m) => iso >= m.from && iso <= m.to)
  if (mod) return { iso, span: mod.span, modified: true, note: mod.note }
  if (iso < hours.valid[0] || iso > hours.valid[1]) return { iso, span: null, modified: false, note: 'Outside published schedule' }
  return { iso, span: hours.week[weekday], modified: false }
}

export type OpenStatus = {
  state: 'open' | 'closing' | 'closed' | 'unknown'
  label: string
  today: DayHours | null
  week: DayHours[]
  upcoming: { from: string; to: string; span: Span; note?: string }[]
}

export function openStatus(key: string | undefined, now: Date): Sourced<OpenStatus> {
  const hours = key ? TABLE[key] : undefined
  if (!hours) {
    return { data: { state: 'unknown', label: 'Hours unavailable', today: null, week: [], upcoming: [] }, status: 'unavailable', source: 'No verified hours ingested for this facility' }
  }
  const { iso, weekday, hour } = nyParts(now)
  const today = dayHours(hours, iso, weekday)
  const week: DayHours[] = []
  for (let i = 0; i < 7; i++) {
    const d = new Date(now.getTime() + i * 86400000)
    const p = nyParts(d)
    week.push(dayHours(hours, p.iso, p.weekday))
  }
  let state: OpenStatus['state'] = 'closed'
  let label = today.note ? `Closed · ${today.note}` : 'Closed today'
  if (today.span) {
    const [a, b] = today.span
    if (hour >= a && hour < b) {
      state = b - hour <= 1 ? 'closing' : 'open'
      label = `Open · closes ${fmtHour(b)}`
    } else if (hour < a) label = `Closed · opens ${fmtHour(a)}`
    else label = 'Closed for today'
  }
  const upcoming = hours.modified.filter((m) => m.to >= iso).slice(0, 4)
  const stale = iso > hours.valid[1]
  return { data: { state, label, today, week, upcoming }, status: stale ? 'stale' : 'verified', source: SOURCE, retrieved: RETRIEVED }
}

export function isOpenAt(key: string | undefined, at: Date) {
  const s = openStatus(key, at)
  return s.data.state === 'open' || s.data.state === 'closing'
}

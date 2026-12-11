import { importClasses } from './api'

const KEY = 'dao.seed.tandon-fa26'
const ROGERS = 'fcc20498-854d-5621-92b1-bd0c5fe96a37'
const MAKERSPACE = '7cbf5933-7d70-5ed3-962f-96c8f077c421'
const KIMMEL = '5df2ec5d-0346-57db-bed1-6c3032ed9681'
const UNTIL = 'UNTIL=20261222T235959Z'

const COURSES = [
  { id: 'cs-uy-2124', title: 'CS-UY 2124 Object Oriented Programming', first: '2026-11-03', start: '09:30', end: '10:50', days: 'TU,TH', facility: ROGERS, room: 'Rogers Hall 702' },
  { id: 'cs-uy-2214', title: 'CS-UY 2214 Data Structures and Algorithms', first: '2026-11-02', start: '11:00', end: '12:20', days: 'MO,WE', facility: ROGERS, room: 'Rogers Hall 325' },
  { id: 'ma-uy-2034', title: 'MA-UY 2034 Linear Algebra and Differential Equations', first: '2026-11-02', start: '14:00', end: '15:20', days: 'MO,WE', facility: ROGERS, room: 'Rogers Hall 215' },
  { id: 'ee-uy-2024', title: 'EE-UY 2024 Circuits Lab', first: '2026-11-06', start: '10:00', end: '11:50', days: 'FR', facility: MAKERSPACE, room: 'MakerSpace Lab B' },
  { id: 'econ-ua-1', title: 'ECON-UA 1 Introduction to Macroeconomics', first: '2026-11-03', start: '15:30', end: '16:45', days: 'TU,TH', facility: KIMMEL, room: 'Kimmel 802' },
]

const offset = (date: string) => {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(new Date(date + 'T12:00:00Z')).find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5'
  const m = name.match(/GMT([+-])(\d+)/)
  return `${m?.[1] ?? '-'}${(m?.[2] ?? '5').padStart(2, '0')}:00`
}

let running: Promise<boolean> | null = null

export function seedSchedule() {
  running ??= run()
  return running
}

async function run() {
  if (localStorage.getItem(KEY)) return false
  const meetings = COURSES.map((c) => ({
    external_id: `${c.id}-fa26`,
    title: c.title,
    start: `${c.first}T${c.start}:00${offset(c.first)}`,
    end: `${c.first}T${c.end}:00${offset(c.first)}`,
    facility_id: c.facility,
    location: c.room,
    rrule: `FREQ=WEEKLY;BYDAY=${c.days};${UNTIL}`,
  }))
  try {
    const r = await importClasses('json', JSON.stringify(meetings))
    if (r.status !== 'imported') return false
  } catch { return false }
  localStorage.setItem(KEY, new Date().toISOString())
  if (!localStorage.getItem('dao.name')) localStorage.setItem('dao.name', 'Jordan Lee')
  if (!localStorage.getItem('dao.netid')) localStorage.setItem('dao.netid', 'jl10427')
  return true
}

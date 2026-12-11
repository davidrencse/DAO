export type DataStatus = 'verified' | 'measured' | 'predicted' | 'simulated' | 'estimated' | 'illustrative' | 'stale' | 'unavailable'

export type Sourced<T> = {
  data: T
  status: DataStatus
  source: string
  retrieved?: string
  note?: string
}

export type Campus = 'manhattan' | 'brooklyn'
export type Category = 'gym' | 'library' | 'dining' | 'academic' | 'lab' | 'student_center'

export type RegistryEntry = {
  id: string
  backendKey?: string
  facilityId?: string
  name: string
  short: string
  address: string
  campus: Campus
  category: Category
  parent?: string
  contains?: string[]
  location: { lat: number; lon: number; status: DataStatus; source: string }
  footprint?: { bbl?: string; bin?: number; lat?: number; lon?: number; note?: string }
  floors?: { total: number; facilityLevels?: number; status: DataStatus; source: string }
  entrances?: { id: string; label: string; side: string; status: DataStatus }[]
  amenities?: { label: string; status: DataStatus; note?: string }[]
  accessibility?: { status: DataStatus; note?: string }
  contact?: { phone?: string }
  hoursKey?: string
  model: { kind: 'hero' | 'procedural' | 'glb'; accuracy: string; glb?: string }
  provenance: { label: string; url: string; retrieved?: string; status: DataStatus }[]
}

export type FootprintGeometry = {
  bin: number
  bbl: string
  heightM: number
  groundM: number
  centroid: [number, number]
  year: number
  rings: number[][][]
  method: 'bbl' | 'bin' | 'point_in_footprint' | 'nearest_footprint' | 'complex_footprint'
  note?: string
  parts?: { bin: number; heightM: number; rings: number[][][] }[]
}

export type Building = RegistryEntry & { geometry?: FootprintGeometry; x: number; z: number }

export type Forecast = {
  facility_id: string
  at: string
  target: string
  status: 'simulated' | 'predicted' | 'unknown'
  mean: number | null
  lower: number | null
  upper: number | null
  unit: 'fraction' | 'minutes'
  model_version: string | null
  reason?: string
}

export type ScheduledActivity = {
  id: string
  title: string
  kind: 'class' | 'meeting' | 'personal' | 'study' | 'gym' | 'meal' | 'event' | 'lab' | 'break'
  start: string
  end: string
  facility_id: string
  fixed: boolean
  reservation_id: string | null
  forecast: Forecast | null
  room?: string
  task_id?: string
  late?: boolean
  estimated_minutes?: number
}

export type TravelLeg = {
  from_activity_id: string
  to_activity_id: string
  duration_seconds: number | null
  distance_meters: number | null
  status: string
  provider: string
  mode: 'WALK' | 'TRANSIT'
  reason: string | null
  buffer_minutes: number
}

export type ScheduleAlternative = {
  activities: ScheduledActivity[]
  travel: TravelLeg[]
  objective_score: number
  solver_status: string
  explanation: { objective: string; grid_minutes: number; travel_assumptions: string[]; omitted_activities: string[]; unavailable: unknown[] }
}

export type ScheduleResult = {
  id: string
  student_id: string
  date: string
  status: 'feasible' | 'infeasible' | 'unknown'
  alternatives: ScheduleAlternative[]
  explanations: { code: string; detail?: string; activity_id?: string }[]
  differences?: { activity_id: string; change: string; before?: ScheduledActivity; after?: ScheduledActivity }[]
  quick_plan?: { todoist: { status: 'refreshed' | 'cached' | 'not_connected'; imported?: number }; selected: number; remaining: number }
  simulation?: { facility: string; start: string; end: string; target: string }
}

export type CampusEvent = {
  id: string
  title: string
  start: string
  end: string
  facility_id: string | null
  category: string
  source_url?: string
}

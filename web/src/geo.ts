export const ORIGIN = { lat: 40.7125, lon: -73.993 }
const R = 6378137
const RAD = Math.PI / 180
const KX = RAD * R * Math.cos(ORIGIN.lat * RAD)
const KZ = RAD * R

export function toLocal(lat: number, lon: number): [number, number] {
  return [(lon - ORIGIN.lon) * KX, -(lat - ORIGIN.lat) * KZ]
}

export function toLatLon(x: number, z: number): [number, number] {
  return [ORIGIN.lat - z / KZ, ORIGIN.lon + x / KX]
}

export const dm = (v: number) => v / 10

export type Rect = { minX: number; maxX: number; minZ: number; maxZ: number }

export type SourceInfo = { id: string; name: string; dataset: string; license: string; url: string; status: string }

export type CityMeta = {
  generated: string
  rect: Rect
  tileSize: number
  tiles: Record<string, { n: number; h: number; lo?: number }>
  sources: SourceInfo[]
  counts: { buildings: number; vertices: number; streets: number; walkNodes: number; nyuLots: number }
}

export const CAMPUS_VIEWS = {
  manhattan: { label: 'Washington Square', target: toLocal(40.7295, -73.9965), distance: 1150 },
  brooklyn: { label: 'Downtown Brooklyn', target: toLocal(40.6938, -73.9866), distance: 1500 },
} as const

export type CampusKey = keyof typeof CAMPUS_VIEWS

export function walkMinutes(meters: number) {
  return meters / 1.3 / 60
}

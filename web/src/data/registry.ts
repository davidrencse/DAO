import entries from '../registry/buildings.json'
import { toLocal } from '../geo'
import type { Building, FootprintGeometry, RegistryEntry } from './types'

export type NyuLot = { bbl: string; address: string; borough: string; floors: number | null; year: number | null; lat: number; lon: number }

export type Registry = {
  buildings: Building[]
  byId: Map<string, Building>
  byFacilityId: Map<string, Building>
  byBin: Map<number, Building>
  lots: NyuLot[]
}

export async function loadRegistry(): Promise<Registry> {
  const res = await fetch('/data/registry-geometry.json')
  const geo: { buildings: Record<string, FootprintGeometry>; lots: NyuLot[] } = await res.json()
  const buildings = (entries as RegistryEntry[]).map((e) => {
    const g = geo.buildings[e.id]
    const [x, z] = g ? g.centroid : toLocal(e.location.lat, e.location.lon)
    return { ...e, geometry: g, x, z }
  })
  const byBin = new Map<number, Building>()
  for (const b of buildings) if (b.geometry && !b.parent && !byBin.has(b.geometry.bin)) byBin.set(b.geometry.bin, b)
  return {
    buildings,
    byId: new Map(buildings.map((b) => [b.id, b])),
    byFacilityId: new Map(buildings.filter((b) => b.facilityId).map((b) => [b.facilityId!, b])),
    byBin,
    lots: geo.lots,
  }
}

export const CATEGORY_LABEL: Record<string, string> = {
  gym: 'Athletics',
  library: 'Library',
  dining: 'Dining',
  academic: 'Academic',
  lab: 'Lab',
  student_center: 'Student center',
}

export const ACCURACY_LABEL: Record<string, string> = {
  procedural_from_measured_massing: 'Measured massing · procedural facade',
  measured_massing: 'Measured massing',
  verified_model: 'Verified model',
}

export const METHOD_LABEL: Record<string, string> = {
  bbl: 'Matched by tax lot (BBL)',
  bin: 'Matched by building ID (BIN)',
  point_in_footprint: 'Matched by coordinate in footprint',
  nearest_footprint: 'Nearest footprint to estimated coordinate',
  complex_footprint: 'Shared complex footprint',
}

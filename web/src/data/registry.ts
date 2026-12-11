import entries from '../registry/buildings.json'
import buildingNames from '../registry/building-names.json'
import { CAMPUS_VIEWS, toLocal } from '../geo'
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
  const geo: { buildings: Record<string, FootprintGeometry>; nyuLots?: Record<string, FootprintGeometry & { address: string; borough: string; bldgclass: string; lat: number; lon: number }>; lots: NyuLot[] } = await res.json()
  const curated = (entries as RegistryEntry[]).map((e) => {
    const g = geo.buildings[e.id]
    const [x, z] = g && g.method !== 'complex_footprint' && !e.parent ? g.centroid : toLocal(e.location.lat, e.location.lon)
    return { ...e, geometry: g, x, z }
  })
  const lots: Building[] = Object.entries(geo.nyuLots ?? {}).map(([bbl, g]) => {
    const [x, z] = g.centroid
    const campus = g.borough === 'MN' && Math.hypot(x - CAMPUS_VIEWS.manhattan.target[0], z - CAMPUS_VIEWS.manhattan.target[1]) < 1600 ? 'manhattan' : g.borough === 'BK' && Math.hypot(x - CAMPUS_VIEWS.brooklyn.target[0], z - CAMPUS_VIEWS.brooklyn.target[1]) < 1200 ? 'brooklyn' : 'other'
    const address = titleCase(g.address)
    const name = LOT_NAMES[bbl] ?? address
    return {
      id: 'lot-' + bbl, name, short: name,
      address: `${address}, ${BORO[g.borough] ?? g.borough}`, campus, category: g.bldgclass?.startsWith('H') || g.bldgclass?.startsWith('D') ? 'residence' : 'nyu_property',
      location: { lat: g.lat, lon: g.lon, status: 'verified', source: `MapPLUTO lot centroid, BBL ${bbl}` },
      floors: g.floors ? { total: g.floors, status: 'verified', source: 'MapPLUTO numfloors' } : undefined,
      model: { kind: 'procedural', accuracy: 'measured_massing' },
      provenance: [{ label: 'Lot & ownership (MapPLUTO)', url: 'https://data.cityofnewyork.us/d/64uk-42ks', status: 'verified' }],
      geometry: g, x, z,
    } as Building
  })
  const buildings = [...curated, ...lots]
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

const LOT_NAMES: Readonly<Record<string, string>> = buildingNames.byBbl

const BORO: Record<string, string> = { MN: 'Manhattan', BK: 'Brooklyn', QN: 'Queens', BX: 'Bronx', SI: 'Staten Island' }
const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (_, n, x) => n + x.toLowerCase())

export const CATEGORY_LABEL: Record<string, string> = {
  residence: 'NYU residence',
  nyu_property: 'NYU property',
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

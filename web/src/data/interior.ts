import * as THREE from 'three'
import type { Building } from './types'
import type { IndoorModel, IndoorNode, IndoorEdge, Zone } from './indoor'
import { INDOOR_404 } from './indoor'
import { frameToWorld, pointInRing, type HeroLayout } from '../scene/heroGeometry'

const PROGRAM: Record<string, { ground: string[]; upper: string[]; bookable?: string }> = {
  library: { ground: ['Service desk', 'Reading room', 'Exhibits'], upper: ['Reading room', 'Stacks', 'Group study', 'Group study', 'Quiet study'], bookable: 'Group study' },
  academic: { ground: ['Lobby', 'Lecture hall', 'Café'], upper: ['Classroom', 'Classroom', 'Lab', 'Faculty offices', 'Lounge'], bookable: 'Classroom' },
  lab: { ground: ['Lobby', 'Fabrication', 'Tool crib'], upper: ['Lab', 'Project room', 'Lab', 'Studio'], bookable: 'Project room' },
  gym: { ground: ['Front desk', 'Lockers', 'Cardio'], upper: ['Weight room', 'Studio', 'Courts', 'Stretch'], bookable: 'Studio' },
  dining: { ground: ['Servery', 'Seating', 'Seating'], upper: ['Seating', 'Meeting room', 'Offices'] },
  student_center: { ground: ['Lobby', 'Event space', 'Info desk'], upper: ['Meeting room', 'Lounge', 'Meeting room', 'Offices'], bookable: 'Meeting room' },
  residence: { ground: ['Lobby', 'Mail room', 'Lounge'], upper: ['Residences', 'Residences', 'Study lounge', 'Residences'], bookable: 'Study lounge' },
  nyu_property: { ground: ['Lobby', 'Program space'], upper: ['Offices', 'Program space', 'Seminar room', 'Offices'], bookable: 'Seminar room' },
}

export const bookableLabel = (b: Building) => PROGRAM[b.category]?.bookable ?? null

export function generateInterior(b: Building, layout: HeroLayout): IndoorModel {
  if (b.id === INDOOR_404.buildingId) return INDOOR_404
  const program = PROGRAM[b.category] ?? PROGRAM.nyu_property
  const f = layout.frame
  const floors = Math.min(layout.floors, 60)
  const inset = 1.6
  const u0 = f.u0 + inset, u1 = f.u1 - inset, v0 = f.v0 + inset, v1 = f.v1 - inset
  const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2
  const inside = (u: number, v: number) => pointInRing(frameToWorld(f, u, v), layout.outline)
  const corridorHalf = 1.2
  const coreW = Math.min(9, (u1 - u0) * 0.3), coreD = Math.min(6, (v1 - v0) * 0.4)
  const nodes: IndoorNode[] = [], edges: IndoorEdge[] = [], zones: Zone[] = []
  const levels = Array.from({ length: floors }, (_, i) => ({ index: i, label: i === 0 ? 'Ground floor' : `Floor ${i + 1}` }))
  nodes.push({ id: 'entrance', level: 0, u: uc, v: f.v0 + 0.5, kind: 'entrance', label: 'Main entrance' })
  for (let l = 0; l < floors; l++) {
    const hall = `h-${l}`, stair = `stair-${l}`, elev = `elev-${l}`
    nodes.push({ id: hall, level: l, u: uc, v: vc, kind: 'corridor' })
    nodes.push({ id: stair, level: l, u: uc + coreW / 4, v: vc, kind: 'stair', label: 'Stair' })
    nodes.push({ id: elev, level: l, u: uc - coreW / 4, v: vc, kind: 'elevator', label: 'Elevator' })
    edges.push({ a: hall, b: stair, accessible: true }, { a: hall, b: elev, accessible: true })
    if (l > 0) edges.push({ a: `stair-${l - 1}`, b: stair, accessible: false, vertical: true }, { a: `elev-${l - 1}`, b: elev, accessible: true, vertical: true })
    zones.push({ level: l, label: 'Core', u0: uc - coreW / 2, v0: vc - coreD / 2, u1: uc + coreW / 2, v1: vc + coreD / 2, kind: 'core' })
    if (l === 0) edges.push({ a: 'entrance', b: hall, accessible: true })
    const names = l === 0 ? program.ground : program.upper
    let k = 0
    for (const side of [-1, 1]) {
      const va = side < 0 ? v0 : vc + corridorHalf, vb = side < 0 ? vc - corridorHalf : v1
      if (vb - va < 3) continue
      const span = u1 - u0
      const count = Math.max(1, Math.round(span / 9))
      for (let r = 0; r < count; r++) {
        const ua = u0 + (span * r) / count, ub = u0 + (span * (r + 1)) / count
        const cu = (ua + ub) / 2, cv = (va + vb) / 2
        if (!inside(cu, cv)) continue
        if (Math.abs(cu - uc) < coreW / 2 + 1 && Math.abs(cv - vc) < coreD / 2 + 3) continue
        const base = names[k % names.length]
        const number = `${l === 0 ? 'G' : l + 1}${String(k + 1).padStart(2, '0')}`
        const id = `r-${l}-${k}`
        zones.push({ level: l, label: `${base} ${number}`, u0: ua + 0.15, v0: va + 0.15, u1: ub - 0.15, v1: vb - 0.15, kind: base === 'Lobby' || base.includes('desk') ? 'service' : 'room' })
        nodes.push({ id, level: l, u: cu, v: cv, kind: 'room', label: `${base} ${number}` })
        const door = `d-${l}-${k}`
        nodes.push({ id: door, level: l, u: cu, v: vc + side * 0.2, kind: 'corridor' })
        edges.push({ a: hall, b: door, accessible: true }, { a: door, b: id, accessible: true })
        k++
      }
    }
  }
  return {
    buildingId: b.id,
    status: 'illustrative',
    note: 'Illustrative layout generated inside the measured footprint. Room names, numbers, cores and positions are not verified floor-plan data.',
    levels,
    nodes,
    edges,
    zones,
  }
}

export const zoneCenter = (layout: HeroLayout, z: Zone) => {
  const p = frameToWorld(layout.frame, (z.u0 + z.u1) / 2, (z.v0 + z.v1) / 2)
  return new THREE.Vector3(p.x, 0, p.y)
}

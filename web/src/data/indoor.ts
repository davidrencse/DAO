export type IndoorNode = { id: string; level: number; u: number; v: number; kind: 'entrance' | 'corridor' | 'stair' | 'elevator' | 'room' | 'desk'; label?: string }
export type IndoorEdge = { a: string; b: string; accessible: boolean; vertical?: boolean }
export type Zone = { level: number; label: string; u0: number; v0: number; u1: number; v1: number; kind: 'room' | 'core' | 'service' }

export type IndoorModel = {
  buildingId: string
  status: 'illustrative' | 'verified'
  note: string
  levels: { index: number; label: string }[]
  nodes: IndoorNode[]
  edges: IndoorEdge[]
  zones: Zone[]
}

const levels = [
  { index: 0, label: 'Level 1' },
  { index: 1, label: 'Level 2' },
  { index: 2, label: 'Level 3' },
]

const nodes: IndoorNode[] = [
  { id: 'entrance', level: 0, u: 15, v: 0.6, kind: 'entrance', label: 'Lafayette St entrance' },
  { id: 'desk', level: 0, u: 15, v: 5, kind: 'desk', label: 'Front desk' },
  { id: 'l1-hall', level: 0, u: 15, v: 11, kind: 'corridor' },
  { id: 'l1-west', level: 0, u: 15, v: 20, kind: 'corridor' },
  { id: 'cardio', level: 0, u: 27, v: 16, kind: 'room', label: 'Cardio area' },
  { id: 'lockers', level: 0, u: 6, v: 20, kind: 'room', label: 'Locker rooms' },
  ...[0, 1, 2].flatMap((l) => [
    { id: `stair-${l}`, level: l, u: 22, v: 11, kind: 'stair' as const, label: 'Stair' },
    { id: `elev-${l}`, level: l, u: 9, v: 11, kind: 'elevator' as const, label: 'Elevator' },
  ]),
  { id: 'l2-hall', level: 1, u: 15, v: 11, kind: 'corridor' },
  { id: 'l2-core', level: 1, u: 15, v: 19, kind: 'corridor' },
  { id: 'fitness', level: 1, u: 25, v: 22, kind: 'room', label: 'Fitness Room' },
  { id: 'l3-hall', level: 2, u: 15, v: 11, kind: 'corridor' },
  { id: 'l3-core', level: 2, u: 15, v: 18, kind: 'corridor' },
  { id: 'studio', level: 2, u: 22, v: 23, kind: 'room', label: 'Dance Studio' },
]

const edges: IndoorEdge[] = [
  { a: 'entrance', b: 'desk', accessible: true },
  { a: 'desk', b: 'l1-hall', accessible: true },
  { a: 'l1-hall', b: 'l1-west', accessible: true },
  { a: 'l1-hall', b: 'cardio', accessible: true },
  { a: 'l1-west', b: 'lockers', accessible: true },
  { a: 'l1-hall', b: 'stair-0', accessible: true },
  { a: 'l1-hall', b: 'elev-0', accessible: true },
  { a: 'stair-0', b: 'stair-1', accessible: false, vertical: true },
  { a: 'stair-1', b: 'stair-2', accessible: false, vertical: true },
  { a: 'elev-0', b: 'elev-1', accessible: true, vertical: true },
  { a: 'elev-1', b: 'elev-2', accessible: true, vertical: true },
  { a: 'stair-1', b: 'l2-hall', accessible: true },
  { a: 'elev-1', b: 'l2-hall', accessible: true },
  { a: 'l2-hall', b: 'l2-core', accessible: true },
  { a: 'l2-core', b: 'fitness', accessible: true },
  { a: 'stair-2', b: 'l3-hall', accessible: true },
  { a: 'elev-2', b: 'l3-hall', accessible: true },
  { a: 'l3-hall', b: 'l3-core', accessible: true },
  { a: 'l3-core', b: 'studio', accessible: true },
]

const zones: Zone[] = [
  { level: 0, label: 'Front desk', u0: 11, v0: 2.5, u1: 19, v1: 7.5, kind: 'service' },
  { level: 0, label: 'Cardio area', u0: 20, v0: 13, u1: 35, v1: 27, kind: 'room' },
  { level: 0, label: 'Locker rooms', u0: 2, v0: 15, u1: 12, v1: 27, kind: 'room' },
  { level: 1, label: 'Fitness Room', u0: 17, v0: 14, u1: 35, v1: 29, kind: 'room' },
  { level: 1, label: 'Stretch', u0: 2, v0: 15, u1: 12, v1: 27, kind: 'room' },
  { level: 2, label: 'Dance Studio', u0: 14, v0: 16, u1: 33, v1: 29, kind: 'room' },
  ...[0, 1, 2].flatMap((l) => [
    { level: l, label: 'Stair', u0: 20.5, v0: 8.5, u1: 24, v1: 13.5, kind: 'core' as const },
    { level: l, label: 'Lift', u0: 7.5, v0: 9, u1: 10.5, v1: 13, kind: 'core' as const },
  ]),
]

export const INDOOR_404: IndoorModel = {
  buildingId: '404-fitness',
  status: 'illustrative',
  note: 'Illustrative demonstration layout. Room names come from the published facility list; positions, cores and level assignments are not verified floor-plan data.',
  levels,
  nodes,
  edges,
  zones,
}

export function indoorRoute(model: IndoorModel, from: string, to: string, accessibleOnly: boolean) {
  const byId = new Map(model.nodes.map((n) => [n.id, n]))
  const adj = new Map<string, { to: string; cost: number }[]>()
  for (const e of model.edges) {
    if (accessibleOnly && !e.accessible) continue
    const a = byId.get(e.a)!, b = byId.get(e.b)!
    const cost = e.vertical ? (e.accessible ? 25 : 12) : Math.hypot(a.u - b.u, a.v - b.v)
    adj.set(e.a, [...(adj.get(e.a) ?? []), { to: e.b, cost }])
    adj.set(e.b, [...(adj.get(e.b) ?? []), { to: e.a, cost }])
  }
  const dist = new Map<string, number>([[from, 0]])
  const prev = new Map<string, string>()
  const open = new Set([from])
  while (open.size) {
    let u = ''
    for (const k of open) if (!u || dist.get(k)! < dist.get(u)!) u = k
    open.delete(u)
    if (u === to) break
    for (const { to: v, cost } of adj.get(u) ?? []) {
      const nd = dist.get(u)! + cost
      if (nd < (dist.get(v) ?? Infinity)) { dist.set(v, nd); prev.set(v, u); open.add(v) }
    }
  }
  if (!dist.has(to)) return null
  const path: IndoorNode[] = []
  for (let v: string | undefined = to; v; v = prev.get(v)) path.unshift(byId.get(v)!)
  const steps: string[] = []
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    if (a.level !== b.level) {
      if (steps.at(-1)?.startsWith('Take')) steps.pop()
      steps.push(`Take the ${b.kind === 'elevator' ? 'elevator' : 'stairs'} to ${model.levels[b.level].label}`)
    } else if (b.label && b.kind !== 'stair' && b.kind !== 'elevator') steps.push(`${b.kind === 'room' ? 'Arrive at' : 'Pass'} ${b.label}`)
  }
  return { path, cost: dist.get(to)!, steps }
}

export const searchableRooms = (model: IndoorModel) => model.nodes.filter((n) => n.kind === 'room' || n.kind === 'desk')

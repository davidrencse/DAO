export type WalkGraph = { x: Float32Array; y: Float32Array; z: Float32Array; adj: Int32Array[]; w: Float32Array[] }

let graph: Promise<WalkGraph> | null = null

export function loadWalkGraph() {
  graph ??= fetch('/data/walk.json')
    .then((r) => r.json())
    .then(({ n, e }: { n: number[]; e: number[] }) => {
      const count = n.length / 3
      const x = new Float32Array(count), y = new Float32Array(count), z = new Float32Array(count)
      for (let i = 0; i < count; i++) { x[i] = n[i * 3] / 10; y[i] = n[i * 3 + 1] / 10; z[i] = n[i * 3 + 2] / 10 }
      const lists: number[][] = Array.from({ length: count }, () => [])
      const weights: number[][] = Array.from({ length: count }, () => [])
      for (let i = 0; i < e.length; i += 3) {
        const [a, b, len] = [e[i], e[i + 1], e[i + 2] / 10]
        lists[a].push(b); weights[a].push(len)
        lists[b].push(a); weights[b].push(len)
      }
      return { x, y, z, adj: lists.map((l) => Int32Array.from(l)), w: weights.map((l) => Float32Array.from(l)) }
    })
  return graph
}

function nearest(g: WalkGraph, px: number, pz: number) {
  let best = -1, d = Infinity
  for (let i = 0; i < g.x.length; i++) {
    if (!g.adj[i].length) continue
    const dd = (g.x[i] - px) ** 2 + (g.z[i] - pz) ** 2
    if (dd < d) { d = dd; best = i }
  }
  return best
}

class Heap {
  items: [number, number][] = []
  push(v: [number, number]) {
    const a = this.items
    a.push(v)
    let i = a.length - 1
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p }
  }
  pop() {
    const a = this.items, top = a[0], last = a.pop()!
    if (a.length) {
      a[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1
        let m = i
        if (l < a.length && a[l][0] < a[m][0]) m = l
        if (r < a.length && a[r][0] < a[m][0]) m = r
        if (m === i) break
        ;[a[m], a[i]] = [a[i], a[m]]
        i = m
      }
    }
    return top
  }
  get size() { return this.items.length }
}

export type WalkRoute = { points: [number, number, number][]; meters: number; status: 'measured_network' | 'unavailable' }

export async function routeBetween(from: [number, number], to: [number, number]): Promise<WalkRoute> {
  const g = await loadWalkGraph()
  const s = nearest(g, from[0], from[1]), t = nearest(g, to[0], to[1])
  if (s < 0 || t < 0) return { points: [], meters: 0, status: 'unavailable' }
  const dist = new Float32Array(g.x.length).fill(Infinity)
  const prev = new Int32Array(g.x.length).fill(-1)
  const h = (i: number) => Math.hypot(g.x[i] - g.x[t], g.z[i] - g.z[t])
  dist[s] = 0
  const heap = new Heap()
  heap.push([h(s), s])
  while (heap.size) {
    const [, u] = heap.pop()
    if (u === t) break
    const adj = g.adj[u], w = g.w[u]
    for (let k = 0; k < adj.length; k++) {
      const v = adj[k], nd = dist[u] + w[k]
      if (nd < dist[v]) { dist[v] = nd; prev[v] = u; heap.push([nd + h(v), v]) }
    }
  }
  if (!isFinite(dist[t])) return { points: [], meters: 0, status: 'unavailable' }
  const path: [number, number, number][] = []
  for (let v = t; v !== -1; v = prev[v]) path.push([g.x[v], g.y[v], g.z[v]])
  path.reverse()
  const lead = Math.hypot(path[0][0] - from[0], path[0][2] - from[1]) + Math.hypot(path[path.length - 1][0] - to[0], path[path.length - 1][2] - to[1])
  return { points: [[from[0], 0, from[1]], ...path, [to[0], 0, to[1]]], meters: dist[t] + lead, status: 'measured_network' }
}

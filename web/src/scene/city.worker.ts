import earcut from 'earcut'

type Rec = { h: number; y: number; i: number; f: number; p: number[][][] }
type Street = [number, number, number[], number[] | 0]
type Req = { key: string; url: string; registryBins: number[]; lod: 0 | 1 }

export type TileBuffers = {
  key: string
  position: Float32Array
  normal: Int8Array
  facade: Float32Array
  bid: Float32Array
  index: Uint32Array
  nyuIndex: Uint32Array
  edges: Float32Array
  edgeColors: Float32Array
  edgeEnds: Uint32Array
  ends: Uint32Array
  heights: Float32Array
  bins: Int32Array
  years: Uint16Array
  centers: Float32Array
  lod: 0 | 1
  streets: { position: Float32Array; index: Uint32Array }
  bridges: { position: Float32Array; index: Uint32Array }
}

function ribbons(list: Street[], baseY: number, deck: number) {
  const pos: number[] = [], idx: number[] = []
  for (const [, w, p, y] of list) {
    const n = p.length / 2, half = w / 2
    for (let i = 0; i < n - 1; i++) {
      const ax = p[i * 2] / 10, az = p[i * 2 + 1] / 10, bx = p[i * 2 + 2] / 10, bz = p[i * 2 + 3] / 10
      const ay = baseY + (y ? y[i] / 10 : 0), by = baseY + (y ? y[i + 1] / 10 : 0)
      const len = Math.hypot(bx - ax, bz - az) || 1
      const ox = (-(bz - az) / len) * half, oz = ((bx - ax) / len) * half
      const ext = Math.min(half, 3) / len
      const sx = ax - (bx - ax) * ext, sz = az - (bz - az) * ext, ex = bx + (bx - ax) * ext, ez = bz + (bz - az) * ext
      const b0 = pos.length / 3
      pos.push(sx + ox, ay, sz + oz, sx - ox, ay, sz - oz, ex - ox, by, ez - oz, ex + ox, by, ez + oz)
      idx.push(b0, b0 + 2, b0 + 1, b0, b0 + 3, b0 + 2)
      if (deck) {
        const d0 = pos.length / 3
        pos.push(sx + ox, ay, sz + oz, ex + ox, by, ez + oz, ex + ox, by - deck, ez + oz, sx + ox, ay - deck, sz + oz)
        pos.push(sx - ox, ay, sz - oz, ex - ox, by, ez - oz, ex - ox, by - deck, ez - oz, sx - ox, ay - deck, sz - oz)
        for (const o of [0, 4]) idx.push(d0 + o, d0 + o + 1, d0 + o + 2, d0 + o, d0 + o + 2, d0 + o + 3, d0 + o, d0 + o + 2, d0 + o + 1, d0 + o, d0 + o + 3, d0 + o + 2)
      }
    }
  }
  return { position: new Float32Array(pos), index: new Uint32Array(idx) }
}

function typology(y: number, h: number, area: number) {
  if (h < 9 && area > 400) return 6
  if (y && y < 1915 && h < 22 && area < 260) return 0
  if (y && y < 1940) return h > 70 ? 2 : 1
  if (y && y < 1985) return h > 45 && area > 900 ? 4 : 3
  if (y >= 1985 || h > 90) return 5
  return 1
}

function signedArea(r: number[]) {
  let a = 0
  for (let i = 0, n = r.length / 2, j = n - 1; i < n; j = i++) a += r[j * 2] * r[i * 2 + 1] - r[i * 2] * r[j * 2 + 1]
  return a / 2
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const { key, url, registryBins, lod } = e.data
  const reg = new Set(registryBins)
  const { b, s = [] }: { b: Rec[]; s?: Street[] } = await (await fetch(url)).json()
  // Low-detail overview tiles only contain skyline buildings. Road ribbons
  // and facade edge lines are invisible at NYC-wide scale but expensive to
  // generate and upload while panning.
  const streets = lod ? ribbons(s.filter((x) => x[0] !== 3 && !x[3]), 0.06, 0) : { position: new Float32Array(0), index: new Uint32Array(0) }
  const bridges = lod ? ribbons(s.filter((x) => x[0] === 3 || x[3]), 0.3, 1.8) : { position: new Float32Array(0), index: new Uint32Array(0) }
  let vCount = 0, iCount = 0
  for (const rec of b) for (const poly of rec.p) {
    let ringVerts = 0
    for (const r of poly) { const n = r.length / 2; vCount += n * 4; iCount += n * 6; ringVerts += n }
    vCount += ringVerts
    iCount += (ringVerts - 2) * 3 + 6 * poly.length
  }
  const position = new Float32Array(vCount * 3)
  const normal = new Int8Array(vCount * 3)
  const facade = new Float32Array(vCount * 3)
  const bid = new Float32Array(vCount)
  const index = new Uint32Array(iCount)
  const nyuIndex = new Uint32Array(iCount)
  const edgeEnds = new Uint32Array(b.length)
  const edgePos: number[] = []
  const edgeCol: number[] = []
  let ni = 0
  const ends = new Uint32Array(b.length)
  const heights = new Float32Array(b.length)
  const bins = new Int32Array(b.length)
  const years = new Uint16Array(b.length)
  const centers = new Float32Array(b.length * 2)
  let v = 0, ii = 0

  b.forEach((rec, k) => {
    const h = rec.h / 10
    const outer0 = rec.p[0][0]
    const area = Math.abs(signedArea(outer0)) / 100
    const style = typology(rec.y, h, area) + (rec.f ? 8 : 0) + (reg.has(rec.i) ? 16 : 0)
    const isNyu = rec.f === 1 || reg.has(rec.i)
    const out = isNyu ? nyuIndex : index
    let w = isNyu ? ni : ii
    let cx = 0, cz = 0
    for (let i = 0; i < outer0.length; i += 2) { cx += outer0[i]; cz += outer0[i + 1] }
    centers[k * 2] = cx / 10 / (outer0.length / 2)
    centers[k * 2 + 1] = cz / 10 / (outer0.length / 2)
    for (const poly of rec.p) {
      poly.forEach((ring, ri) => {
        const n = ring.length / 2
        const sign = (signedArea(ring) > 0 ? 1 : -1) * (ri === 0 ? 1 : -1)
        let u = 0
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n
          const ax = ring[i * 2] / 10, az = ring[i * 2 + 1] / 10, bx = ring[j * 2] / 10, bz = ring[j * 2 + 1] / 10
          const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1
          const nx = (sign * dz) / len, nz = (-sign * dx) / len
          const corners: [number, number, number, number][] = [[ax, 0, az, u], [bx, 0, bz, u + len], [bx, h, bz, u + len], [ax, h, az, u]]
          const base = v
          for (const [x, y, z, uu] of corners) {
            position[v * 3] = x; position[v * 3 + 1] = y; position[v * 3 + 2] = z
            normal[v * 3] = Math.round(nx * 127); normal[v * 3 + 1] = 0; normal[v * 3 + 2] = Math.round(nz * 127)
            facade[v * 3] = uu; facade[v * 3 + 1] = y; facade[v * 3 + 2] = style
            bid[v] = k
            v++
          }
          if (sign < 0) { out.set([base, base + 1, base + 2, base, base + 2, base + 3], w) }
          else { out.set([base, base + 2, base + 1, base, base + 3, base + 2], w) }
          w += 6
          if (lod) {
            const pi = (i + n - 1) % n
            const px = ring[pi * 2] / 10, pz = ring[pi * 2 + 1] / 10
            const d0x = ax - px, d0z = az - pz, l0 = Math.hypot(d0x, d0z) || 1
            const turn = Math.abs((d0x * dz - d0z * dx) / (l0 * len))
            const [r, g, bb] = isNyu ? [1, 1, 1] : [0.62, 0.64, 0.68]
            edgePos.push(ax, h, az, bx, h, bz)
            edgeCol.push(r, g, bb, r, g, bb)
            if (turn > 0.35) { edgePos.push(ax, 0, az, ax, h, az); edgeCol.push(r * 0.35, g * 0.35, bb * 0.35, r, g, bb) }
          }
          u += len
        }
      })
      const flat: number[] = [], holes: number[] = []
      poly.forEach((ring, ri) => {
        if (ri) holes.push(flat.length / 2)
        for (let i = 0; i < ring.length; i++) flat.push(ring[i] / 10)
      })
      const tris = earcut(flat, holes, 2)
      const base = v
      for (let i = 0; i < flat.length / 2; i++) {
        position[v * 3] = flat[i * 2]; position[v * 3 + 1] = h; position[v * 3 + 2] = flat[i * 2 + 1]
        normal[v * 3 + 1] = 127
        facade[v * 3] = 0; facade[v * 3 + 1] = h; facade[v * 3 + 2] = style
        bid[v] = k
        v++
      }
      for (let t = 0; t < tris.length; t += 3) {
        const a = tris[t], c = tris[t + 1], d = tris[t + 2]
        const cross = (flat[c * 2 + 1] - flat[a * 2 + 1]) * (flat[d * 2] - flat[a * 2]) - (flat[c * 2] - flat[a * 2]) * (flat[d * 2 + 1] - flat[a * 2 + 1])
        if (cross > 0) out.set([base + a, base + c, base + d], w)
        else out.set([base + a, base + d, base + c], w)
        w += 3
      }
    }
    if (isNyu) ni = w
    else ii = w
    ends[k] = ii
    edgeEnds[k] = edgePos.length / 3
    heights[k] = h
    bins[k] = rec.i
    years[k] = rec.y
  })

  const msg: TileBuffers = {
    key,
    position: position.length === v * 3 ? position : position.slice(0, v * 3),
    normal: normal.length === v * 3 ? normal : normal.slice(0, v * 3),
    facade: facade.length === v * 3 ? facade : facade.slice(0, v * 3),
    bid: bid.length === v ? bid : bid.slice(0, v),
    index: index.length === ii ? index : index.slice(0, ii),
    nyuIndex: nyuIndex.length === ni ? nyuIndex : nyuIndex.slice(0, ni),
    edges: new Float32Array(edgePos),
    edgeColors: new Float32Array(edgeCol),
    edgeEnds,
    ends, heights, bins, years, centers, lod, streets, bridges,
  }
  ;(self as unknown as Worker).postMessage(msg, [msg.position.buffer, msg.normal.buffer, msg.facade.buffer, msg.bid.buffer, msg.index.buffer, msg.nyuIndex.buffer, msg.edges.buffer, msg.edgeColors.buffer, edgeEnds.buffer, ends.buffer, heights.buffer, bins.buffer, years.buffer, centers.buffer, streets.position.buffer, streets.index.buffer, bridges.position.buffer, bridges.index.buffer])
}

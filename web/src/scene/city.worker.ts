import earcut from 'earcut'

type Rec = { h: number; y: number; i: number; f: number; p: number[][][] }
type Req = { key: string; url: string; registryBins: number[] }

export type TileBuffers = {
  key: string
  position: Float32Array
  normal: Int8Array
  facade: Float32Array
  bid: Float32Array
  index: Uint32Array
  ends: Uint32Array
  heights: Float32Array
  bins: Int32Array
  centers: Float32Array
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
  const { key, url, registryBins } = e.data
  const reg = new Set(registryBins)
  const { b }: { b: Rec[] } = await (await fetch(url)).json()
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
  const ends = new Uint32Array(b.length)
  const heights = new Float32Array(b.length)
  const bins = new Int32Array(b.length)
  const centers = new Float32Array(b.length * 2)
  let v = 0, ii = 0

  b.forEach((rec, k) => {
    const h = rec.h / 10
    const outer0 = rec.p[0][0]
    const area = Math.abs(signedArea(outer0)) / 100
    const style = typology(rec.y, h, area) + (rec.f ? 8 : 0) + (reg.has(rec.i) ? 16 : 0)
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
          if (sign < 0) { index.set([base, base + 1, base + 2, base, base + 2, base + 3], ii) }
          else { index.set([base, base + 2, base + 1, base, base + 3, base + 2], ii) }
          ii += 6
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
        if (cross > 0) index.set([base + a, base + c, base + d], ii)
        else index.set([base + a, base + d, base + c], ii)
        ii += 3
      }
    }
    ends[k] = ii
    heights[k] = h
    bins[k] = rec.i
  })

  const msg: TileBuffers = {
    key,
    position: position.subarray(0, v * 3),
    normal: normal.subarray(0, v * 3),
    facade: facade.subarray(0, v * 3),
    bid: bid.subarray(0, v),
    index: index.subarray(0, ii),
    ends, heights, bins, centers,
  }
  ;(self as unknown as Worker).postMessage(msg, [position.buffer, normal.buffer, facade.buffer, bid.buffer, index.buffer, ends.buffer, heights.buffer, bins.buffer, centers.buffer])
}

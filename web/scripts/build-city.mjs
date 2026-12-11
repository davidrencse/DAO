import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'public', 'data')
const API = 'https://data.cityofnewyork.us/resource/'
const BOX = { s: 40.4774, n: 40.9176, w: -74.2591, e: -73.7004 }
const CAMPUS = { s: 40.676, n: 40.748, w: -74.025, e: -73.96 }
const ORIGIN = { lat: 40.7125, lon: -73.993 }
const TILE = 500
const R = 6378137
const RAD = Math.PI / 180
const KX = RAD * R * Math.cos(ORIGIN.lat * RAD)
const KZ = RAD * R
const FT = 0.3048
const MAIN_BRIDGE = /^(BROOKLYN|MANHATTAN|WILLIAMSBURG) (BRIDGE|BRG|BRDG)( PEDESTRIAN PATH| PED AND BIKE| BIKE PATH)?$/i

const project = ([lon, lat]) => [(lon - ORIGIN.lon) * KX, -(lat - ORIGIN.lat) * KZ]
const q = (v) => Math.round(v * 10)
const [minX, maxZ] = project([BOX.w, BOX.s])
const [maxX, minZ] = project([BOX.e, BOX.n])
const RECT = { minX, maxX, minZ, maxZ }

async function soqlPaged(id, params, onPage) {
  let offset = 0
  for (;;) {
    const cacheFile = join(root, '.cache', `${id}-p${offset}.json`)
    let page
    try { page = JSON.parse(await readFile(cacheFile, 'utf8')) } catch {
      const url = new URL(API + id + '.json')
      for (const [k, v] of Object.entries({ ...params, $limit: 50000, $offset: offset, $order: ':id' })) url.searchParams.set(k, v)
      let res
      for (let attempt = 0; attempt < 5; attempt++) {
        res = await fetch(url).catch(() => null)
        if (res?.ok) break
        await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)))
      }
      if (!res?.ok) throw new Error(`${id} page ${offset} failed: ${res?.status}`)
      page = await res.json()
      await mkdir(dirname(cacheFile), { recursive: true })
      await writeFile(cacheFile, JSON.stringify(page))
    }
    onPage(page)
    offset += page.length
    process.stdout.write(`  ${id}: ${offset}\r`)
    if (page.length < 50000) break
  }
  process.stdout.write('\n')
}

async function soql(id, params) {
  const cacheFile = join(root, '.cache', id + '-' + Buffer.from(JSON.stringify(params)).toString('base64url').slice(0, 40) + '.json')
  try { return JSON.parse(await readFile(cacheFile, 'utf8')) } catch {}
  const rows = await download(id, params)
  await mkdir(dirname(cacheFile), { recursive: true })
  await writeFile(cacheFile, JSON.stringify(rows))
  return rows
}

async function download(id, params) {
  const rows = []
  for (let offset = 0; ; offset += 50000) {
    const url = new URL(API + id + '.json')
    for (const [k, v] of Object.entries({ ...params, $limit: 50000, $offset: offset, $order: ':id' })) url.searchParams.set(k, v)
    let res
    for (let attempt = 0; attempt < 4; attempt++) {
      res = await fetch(url).catch(() => null)
      if (res?.ok) break
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)))
    }
    if (!res?.ok) throw new Error(`${id} failed: ${res?.status}`)
    const page = await res.json()
    rows.push(...page)
    process.stdout.write(`  ${id}: ${rows.length}\r`)
    if (page.length < 50000) break
  }
  process.stdout.write('\n')
  return rows
}

const within = (field) => `within_box(${field},${BOX.n},${BOX.w},${BOX.s},${BOX.e})`

function simplify(points, tol) {
  if (points.length < 4) return points
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()
    const [ax, az] = points[a], [bx, bz] = points[b]
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz)
    let best = -1, idx = -1
    for (let i = a + 1; i < b; i++) {
      const d = len < 1e-6 ? Math.hypot(points[i][0] - ax, points[i][1] - az) : Math.abs(dz * points[i][0] - dx * points[i][1] + bx * az - bz * ax) / len
      if (d > best) { best = d; idx = i }
    }
    if (best > tol) { keep[idx] = 1; stack.push([a, idx], [idx, b]) }
  }
  return points.filter((_, i) => keep[i])
}

function ringArea(r) {
  let a = 0
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1])
  return a / 2
}

function cleanRing(coords, tol) {
  let pts = coords.map(project)
  if (pts.length > 1) {
    const [a, b] = [pts[0], pts[pts.length - 1]]
    if (a[0] === b[0] && a[1] === b[1]) pts.pop()
  }
  pts = simplify([...pts, pts[0]], tol)
  pts.pop()
  return pts.length >= 3 ? pts : null
}

function clipRing(pts, rect) {
  const edges = [
    (p) => p[0] >= rect.minX, (p) => p[0] <= rect.maxX,
    (p) => p[1] >= rect.minZ, (p) => p[1] <= rect.maxZ,
  ]
  const cut = [
    (a, b) => lerpAt(a, b, 0, rect.minX), (a, b) => lerpAt(a, b, 0, rect.maxX),
    (a, b) => lerpAt(a, b, 1, rect.minZ), (a, b) => lerpAt(a, b, 1, rect.maxZ),
  ]
  let output = pts
  for (let e = 0; e < 4; e++) {
    const input = output
    output = []
    if (!input.length) break
    for (let i = 0; i < input.length; i++) {
      const cur = input[i], prev = input[(i + input.length - 1) % input.length]
      const ci = edges[e](cur), pi = edges[e](prev)
      if (ci) {
        if (!pi) output.push(cut[e](prev, cur))
        output.push(cur)
      } else if (pi) output.push(cut[e](prev, cur))
    }
  }
  return output.length >= 3 ? output : null
}

function lerpAt(a, b, axis, value) {
  const t = (value - a[axis]) / (b[axis] - a[axis])
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

function pointInRing(p, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j]
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

function pointInPolygon(p, rings) {
  const bb = rings.bb || (rings.bb = rings[0].reduce((b, q) => [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])], [Infinity, Infinity, -Infinity, -Infinity]))
  if (p[0] < bb[0] || p[1] < bb[1] || p[0] > bb[2] || p[1] > bb[3]) return false
  if (!pointInRing(p, rings[0])) return false
  for (let i = 1; i < rings.length; i++) if (pointInRing(p, rings[i])) return false
  return true
}

function segDist(p, a, b) {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / (dx * dx + dz * dz || 1)))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz)
}

const flat = (ring) => ring.flatMap(([x, z]) => [q(x), q(z)])

const inBox = (p, b) => { const [x0, z1] = project([b.w, b.s]), [x1, z0] = project([b.e, b.n]); return p[0] >= x0 && p[0] <= x1 && p[1] >= z0 && p[1] <= z1 }

function edgeGrid(edges, cell) {
  const g = new Map()
  for (const e of edges) {
    const x0 = Math.floor(Math.min(e[0][0], e[1][0]) / cell), x1 = Math.floor(Math.max(e[0][0], e[1][0]) / cell)
    const z0 = Math.floor(Math.min(e[0][1], e[1][1]) / cell), z1 = Math.floor(Math.max(e[0][1], e[1][1]) / cell)
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) { const k = x + ',' + z; if (!g.has(k)) g.set(k, []); g.get(k).push(e) }
  }
  return (p, maxRing = 4) => {
    const cx = Math.floor(p[0] / cell), cz = Math.floor(p[1] / cell)
    let best = Infinity
    for (let r = 0; r <= maxRing; r++) {
      for (let x = cx - r; x <= cx + r; x++) for (let z = cz - r; z <= cz + r; z++) {
        if (Math.max(Math.abs(x - cx), Math.abs(z - cz)) !== r) continue
        for (const e of g.get(x + ',' + z) ?? []) best = Math.min(best, segDist(p, e[0], e[1]))
      }
      if (best < r * cell) break
    }
    return best
  }
}

async function main() {
  await rm(join(out, 'tiles'), { recursive: true, force: true })
  await mkdir(join(out, 'tiles'), { recursive: true })
  const registry = JSON.parse(await readFile(join(root, 'src', 'registry', 'buildings.json'), 'utf8'))

  console.log('PLUTO: NYU-owned lots (citywide)')
  const lots = await soql('64uk-42ks', {
    $select: 'bbl,address,borough,numfloors,yearbuilt,bldgclass,latitude,longitude,bldgarea',
    $where: `(upper(ownername) like '%NEW YORK UNIV%' OR upper(ownername) like 'NYU%') AND latitude IS NOT NULL`,
  })
  const nyuBbl = new Map(lots.map((l) => [String(Math.round(Number(l.bbl))), l]))

  console.log('Shoreline')
  const boros = await soql('gthc-hcne', { $select: 'the_geom,boroname' })
  const land = []
  for (const b of boros) for (const poly of b.the_geom.coordinates) {
    const rings = poly.map((r) => cleanRing(r, 2.5)).filter(Boolean)
    if (!rings.length || Math.abs(ringArea(rings[0])) < 400) continue
    land.push({ boro: b.boroname, rings })
  }
  const shoreEdges = []
  for (const l of land) for (const r of l.rings) for (let i = 0; i < r.length; i++) shoreEdges.push([r[i], r[(i + 1) % r.length]])
  const shoreDist = edgeGrid(shoreEdges, 250)
  const onLand = (p) => land.some((l) => pointInPolygon(p, l.rings))

  console.log('Parks')
  const parkRows = await soql('enfh-gkve', { $select: 'multipolygon,name311,typecategory,acres' })
  const parks = []
  for (const p of parkRows) {
    if (!p.multipolygon || Number(p.acres) < 0.3) continue
    for (const poly of p.multipolygon.coordinates) {
      const rings = poly.map((r) => cleanRing(r, 2)).filter(Boolean)
      if (rings.length) parks.push({ name: p.name311, kind: p.typecategory, r: rings.map(flat) })
    }
  }

  console.log('Street centerlines (citywide)')
  const pending = []
  await soqlPaged('inkn-q76z', { $select: 'the_geom,rw_type,streetwidth,full_street_name' }, (rows) => {
    for (const s of rows) {
      const t = Number(s.rw_type)
      if (![1, 2, 3, 6, 7, 9, 10].includes(t) || !s.the_geom) continue
      for (const line of s.the_geom.coordinates) {
        const pts = simplify(line.map(project), 0.8)
        if (pts.length < 2) continue
        pending.push({ t, w: Math.max(3, Number(s.streetwidth || 30) * FT), n: s.full_street_name, pts })
      }
    }
  })
  console.log('  bridge elevations')
  const majorWater = []
  for (const s of pending) {
    if (s.t !== 3) continue
    s.water = s.pts.map((p) => !onLand(p))
    s.pts.forEach((p, i) => { if (s.water[i] && shoreDist(p) > 60) majorWater.push(p) })
  }
  const waterGrid = edgeGrid(majorWater.map((p) => [p, p]), 300)
  const tileStreets = new Map()
  const walkNodes = new Map(), nodeXYZ = [], walkEdges = []
  for (const s of pending) {
    let ys = null
    if (s.t === 3) {
      ys = s.pts.map((p, i) => s.water[i] ? Math.min(41, 5 + shoreDist(p) * 0.16) : Math.max(0, 41 - waterGrid(p, 3) * 0.06))
      if (ys.every((y) => y < 0.5)) ys = null
    }
    const named = s.t === 3 && MAIN_BRIDGE.test(s.n || '')
    const key = `${Math.floor(s.pts[0][0] / TILE)}_${Math.floor(s.pts[0][1] / TILE)}`
    if (!tileStreets.has(key)) tileStreets.set(key, [])
    tileStreets.get(key).push([s.t, Math.round(s.w * 10) / 10, s.pts.flatMap(([x, z]) => [q(x), q(z)]), ys ? ys.map((y) => Math.round(y * 10)) : 0])
    if (!inBox(s.pts[0], CAMPUS) || !([1, 6, 7, 10].includes(s.t) || named)) continue
    const node = (p, y) => {
      const k = `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`
      if (!walkNodes.has(k)) { walkNodes.set(k, nodeXYZ.length / 3); nodeXYZ.push(q(p[0]), Math.round((y || 0) * 10), q(p[1])) }
      return walkNodes.get(k)
    }
    let prev = node(s.pts[0], ys?.[0])
    for (let i = 1; i < s.pts.length; i++) {
      const cur = node(s.pts[i], ys?.[i])
      if (cur !== prev) walkEdges.push(prev, cur, Math.round(Math.hypot(s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1]) * 10))
      prev = cur
    }
  }
  const towers = []
  const byBridge = new Map()
  for (const s of pending) {
    if (s.t !== 3 || !MAIN_BRIDGE.test(s.n || '')) continue
    const word = s.n.split(' ')[0]
    const name = word[0] + word.slice(1).toLowerCase() + ' Bridge'
    for (let i = 1; i < s.pts.length; i++) if (s.water[i] !== s.water[i - 1]) {
      if (!byBridge.has(name)) byBridge.set(name, [])
      byBridge.get(name).push(s.water[i] ? s.pts[i] : s.pts[i - 1])
    }
  }
  for (const [name, crossings] of byBridge) {
    if (crossings.length < 2) continue
    let a = crossings[0], b = crossings[1], best = 0
    for (const p of crossings) for (const r of crossings) { const d = Math.hypot(p[0] - r[0], p[1] - r[1]); if (d > best) { best = d; a = p; b = r } }
    const mean = (ps) => [ps.reduce((t, p) => t + p[0], 0) / ps.length, ps.reduce((t, p) => t + p[1], 0) / ps.length]
    const ma = mean(crossings.filter((p) => Math.hypot(p[0] - a[0], p[1] - a[1]) < best / 2)), mb = mean(crossings.filter((p) => Math.hypot(p[0] - b[0], p[1] - b[1]) < best / 2))
    const span = name.startsWith('Brooklyn') ? 486 : name.startsWith('Manhattan') ? 448 : 488
    const height = name.startsWith('Brooklyn') ? 84 : name.startsWith('Manhattan') ? 98 : 102
    const mid = [(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2], len = Math.hypot(mb[0] - ma[0], mb[1] - ma[1])
    const dir = [(mb[0] - ma[0]) / len, (mb[1] - ma[1]) / len]
    towers.push({ name, a: [q(mid[0] - dir[0] * span / 2), q(mid[1] - dir[1] * span / 2)], b: [q(mid[0] + dir[0] * span / 2), q(mid[1] + dir[1] * span / 2)], h: height, deck: 41 })
  }

  console.log('Building footprints (citywide)')
  const tiles = new Map()
  const nyuParts = new Map()
  const registryPoints = registry.filter((e) => e.footprint?.lat).map((e) => ({ id: e.id, p: project([e.footprint.lon, e.footprint.lat]) }))
  const registryHits = new Map()
  const wantBins = new Set(registry.filter((e) => e.footprint?.bin).map((e) => e.footprint.bin))
  const wantBbls = new Set(registry.filter((e) => e.footprint?.bbl).map((e) => e.footprint.bbl))
  let kept = 0, verts = 0
  await soqlPaged('5zhs-2jue', { $select: 'the_geom,height_roof,ground_elevation,bin,base_bbl,construction_year,feature_code' }, (rows) => {
    for (const b of rows) {
      if (!b.the_geom || b.feature_code === '2110') continue
      const h = Number(b.height_roof) * FT
      if (!(h >= 2)) continue
      const polys = []
      for (const poly of b.the_geom.coordinates) {
        const rings = poly.map((r) => cleanRing(r, 0.4)).filter(Boolean)
        if (!rings.length || Math.abs(ringArea(rings[0])) < 6) continue
        polys.push(rings)
      }
      if (!polys.length) continue
      const outer = polys[0][0]
      const c = outer.reduce((t, p) => [t[0] + p[0] / outer.length, t[1] + p[1] / outer.length], [0, 0])
      const bbl = String(Math.round(Number(b.base_bbl || 0)))
      const bin = Number(b.bin) || 0
      const year = Number(b.construction_year) || 0
      const rec = { h: Math.round(h * 10), y: year, i: bin, f: nyuBbl.has(bbl) ? 1 : 0, p: polys.map((rs) => rs.map(flat)) }
      const key = `${Math.floor(c[0] / TILE)}_${Math.floor(c[1] / TILE)}`
      if (!tiles.has(key)) tiles.set(key, [])
      tiles.get(key).push(rec)
      kept++
      verts += polys.reduce((t, rs) => t + rs.reduce((u, r) => u + r.length, 0), 0)
      const part = { bin, heightM: Math.round(h * 10) / 10, year, groundM: Math.round(Number(b.ground_elevation) * FT * 10) / 10 || 0, bbl, c, rings: rec.p }
      if (nyuBbl.has(bbl) || wantBbls.has(bbl)) { if (!nyuParts.has(bbl)) nyuParts.set(bbl, []); nyuParts.get(bbl).push(part) }
      if (wantBins.has(bin)) registryHits.set('bin:' + bin, part)
      for (const r of registryPoints) {
        if (Math.abs(r.p[0] - c[0]) > 150 || Math.abs(r.p[1] - c[1]) > 150) continue
        const inside = polys.some((rs) => pointInPolygon(r.p, rs))
        const d = Math.hypot(c[0] - r.p[0], c[1] - r.p[1])
        const prev = registryHits.get('pt:' + r.id)
        if (inside) registryHits.set('pt:' + r.id, { ...part, method: 'point_in_footprint', d: -1 })
        else if (d < 40 && (!prev || (prev.d >= 0 && d < prev.d))) registryHits.set('pt:' + r.id, { ...part, method: 'nearest_footprint', d })
      }
    }
  })

  const floorsByBbl = new Map(lots.map((l) => [String(Math.round(Number(l.bbl))), Number(l.numfloors) || null]))
  const extraBbls = [...wantBbls].filter((b) => !floorsByBbl.has(b))
  if (extraBbls.length) {
    const extra = await soql('64uk-42ks', { $select: 'bbl,numfloors', $where: `bbl in(${extraBbls.map((b) => `'${b}'`).join(',')})` })
    for (const e of extra) floorsByBbl.set(String(Math.round(Number(e.bbl))), Number(e.numfloors) || null)
  }
  const shape = (parts, method, note, floors) => {
    const main = [...parts].sort((x, y) => y.heightM - x.heightM)[0]
    return {
      bin: main.bin, bbl: main.bbl, heightM: main.heightM, groundM: main.groundM, year: main.year, method, ...(note ? { note } : {}),
      centroid: [Math.round(parts.reduce((t, p) => t + p.c[0], 0) / parts.length * 10) / 10, Math.round(parts.reduce((t, p) => t + p.c[1], 0) / parts.length * 10) / 10],
      rings: main.rings, floors: floors ?? null, floorsStatus: floors ? 'verified' : 'estimated',
      parts: parts.map((p) => ({ bin: p.bin, heightM: p.heightM, rings: p.rings })),
    }
  }
  const registryGeometry = {}
  for (const entry of registry) {
    const src = entry.footprint
    if (!src) continue
    let parts = null, method = null
    if (src.bin && registryHits.has('bin:' + src.bin)) { parts = [registryHits.get('bin:' + src.bin)]; method = src.note ? 'complex_footprint' : 'bin' }
    else if (src.bbl && nyuParts.has(src.bbl)) { parts = nyuParts.get(src.bbl); method = 'bbl' }
    else if (registryHits.has('pt:' + entry.id)) { const hit = registryHits.get('pt:' + entry.id); parts = [hit]; method = hit.method }
    if (!parts) { console.warn(`  unresolved footprint: ${entry.id}`); continue }
    const floors = floorsByBbl.get(parts[0].bbl) ?? null
    registryGeometry[entry.id] = shape(parts, method, src.note, floors)
    console.log(`  ${entry.id.padEnd(18)} ${method.padEnd(18)} parts ${parts.length} h=${parts[0].heightM}m floors ${floors ?? '?'}`)
  }
  const claimed = new Set(Object.values(registryGeometry).map((g) => g.bbl))
  const lotGeometry = {}
  for (const l of lots) {
    const bbl = String(Math.round(Number(l.bbl)))
    const parts = nyuParts.get(bbl)
    if (!parts || claimed.has(bbl)) continue
    lotGeometry[bbl] = { ...shape(parts, 'bbl', null, Number(l.numfloors) || null), address: l.address, borough: l.borough, bldgclass: l.bldgclass, lat: Number(l.latitude), lon: Number(l.longitude) }
  }

  console.log('Writing tiles')
  const index = {}
  const keys = new Set([...tiles.keys(), ...tileStreets.keys()])
  for (const key of keys) {
    const list = (tiles.get(key) ?? []).sort((a, b) => b.h - a.h)
    const lo = list.filter((r) => r.h >= 180).map((r) => ({ ...r, p: [r.p[0].slice(0, 1).map((ring) => { const pts = []; for (let i = 0; i < ring.length; i += 2) pts.push([ring[i] / 10, ring[i + 1] / 10]); const s2 = simplify([...pts, pts[0]], 1.5); s2.pop(); return s2.length >= 3 ? flat(s2) : ring })] }))
    const st = tileStreets.get(key) ?? []
    index[key] = { n: list.length, h: list.length ? list[0].h / 10 : 0, lo: lo.length }
    await writeFile(join(out, 'tiles', key + '.json'), JSON.stringify({ b: list, s: st }))
    await writeFile(join(out, 'tiles', key + '.lo.json'), JSON.stringify({ b: lo, s: st.filter((x) => x[0] === 2 || x[0] === 3 || x[1] > 18) }))
  }
  const generated = new Date().toISOString()
  const sources = [
    { id: 'doitt-footprints', name: 'NYC Building Footprints (OTI)', dataset: '5zhs-2jue', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/5zhs-2jue', status: 'measured' },
    { id: 'borough-boundaries', name: 'Borough Boundaries, shoreline-clipped (DCP)', dataset: 'gthc-hcne', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/gthc-hcne', status: 'measured' },
    { id: 'parks', name: 'Parks Properties (NYC Parks)', dataset: 'enfh-gkve', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/enfh-gkve', status: 'measured' },
    { id: 'cscl', name: 'NYC Street Centerline (CSCL)', dataset: 'inkn-q76z', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/inkn-q76z', status: 'measured' },
    { id: 'pluto', name: 'MapPLUTO (DCP) — ownership & floors', dataset: '64uk-42ks', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/64uk-42ks', status: 'measured' },
  ]
  await writeFile(join(out, 'meta.json'), JSON.stringify({ generated, origin: ORIGIN, bbox: BOX, rect: RECT, tileSize: TILE, tiles: index, sources, counts: { buildings: kept, vertices: verts, streets: pending.length, walkNodes: nodeXYZ.length / 3, nyuLots: lots.length } }))
  await writeFile(join(out, 'land.json'), JSON.stringify({ land: land.map((l) => ({ boro: l.boro, r: l.rings.map(flat) })), parks }))
  await writeFile(join(out, 'streets.json'), JSON.stringify({ s: [], towers }))
  await writeFile(join(out, 'walk.json'), JSON.stringify({ n: nodeXYZ, e: walkEdges }))
  await writeFile(join(out, 'registry-geometry.json'), JSON.stringify({ generated, buildings: registryGeometry, nyuLots: lotGeometry, lots: lots.map((l) => ({ bbl: String(Math.round(Number(l.bbl))), address: l.address, borough: l.borough, floors: Number(l.numfloors) || null, year: Number(l.yearbuilt) || null, lat: Number(l.latitude), lon: Number(l.longitude) })) }))
  console.log(`buildings ${kept}, vertices ${verts}, tiles ${keys.size}, streets ${pending.length}, walk nodes ${nodeXYZ.length / 3}, towers ${towers.length}, nyu lots ${lots.length} (${Object.keys(lotGeometry).length} with geometry)`)
}

main().catch((e) => { console.error(e); process.exit(1) })

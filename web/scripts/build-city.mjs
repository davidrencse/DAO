import { mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'public', 'data')
const API = 'https://data.cityofnewyork.us/resource/'
const BOX = { s: 40.676, n: 40.748, w: -74.025, e: -73.96 }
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

async function main() {
  await rm(join(out, 'tiles'), { recursive: true, force: true })
  await mkdir(join(out, 'tiles'), { recursive: true })
  const registry = JSON.parse(await readFile(join(root, 'src', 'registry', 'buildings.json'), 'utf8'))

  console.log('PLUTO: NYU-owned lots')
  const lots = await soql('64uk-42ks', {
    $select: 'bbl,address,borough,numfloors,yearbuilt,bldgclass,latitude,longitude',
    $where: `(upper(ownername) like '%NEW YORK UNIV%' OR upper(ownername) like 'NYU%') AND latitude between ${BOX.s} and ${BOX.n} AND longitude between ${BOX.w} and ${BOX.e}`,
  })
  const nyuBbl = new Map(lots.map((l) => [String(Math.round(Number(l.bbl))), l]))

  console.log('Shoreline (borough boundaries)')
  const boros = await soql('gthc-hcne', { $select: 'the_geom,boroname' })
  const land = []
  for (const b of boros) {
    if (!['Manhattan', 'Brooklyn', 'Queens'].includes(b.boroname)) continue
    for (const poly of b.the_geom.coordinates) {
      const rings = poly.map((r) => cleanRing(r, 1.5)).map((r) => r && clipRing(r, RECT)).filter(Boolean)
      if (!rings.length || Math.abs(ringArea(rings[0])) < 200) continue
      land.push({ boro: b.boroname, rings })
    }
  }
  const shoreEdges = []
  for (const l of land) for (const r of l.rings) for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length]
    const onRect = (p) => Math.abs(p[0] - RECT.minX) < 0.5 || Math.abs(p[0] - RECT.maxX) < 0.5 || Math.abs(p[1] - RECT.minZ) < 0.5 || Math.abs(p[1] - RECT.maxZ) < 0.5
    if (!(onRect(a) && onRect(b))) shoreEdges.push([a, b])
  }
  const onLand = (p) => land.some((l) => pointInPolygon(p, l.rings))
  const shoreDist = (p) => { let d = Infinity; for (const [a, b] of shoreEdges) d = Math.min(d, segDist(p, a, b)); return d }

  console.log('Parks')
  const parkRows = await soql('enfh-gkve', { $select: 'multipolygon,name311,typecategory,acres', $where: within('multipolygon') })
  const parks = []
  for (const p of parkRows) {
    if (!p.multipolygon || Number(p.acres) < 0.05) continue
    for (const poly of p.multipolygon.coordinates) {
      const rings = poly.map((r) => cleanRing(r, 1)).map((r) => r && clipRing(r, RECT)).filter(Boolean)
      if (rings.length) parks.push({ name: p.name311, kind: p.typecategory, r: rings.map(flat) })
    }
  }

  console.log('Street centerlines')
  const streetRows = await soql('inkn-q76z', { $select: 'the_geom,rw_type,streetwidth,full_street_name,physicalid', $where: within('the_geom') })
  const streets = []
  const walkNodes = new Map()
  const nodeXYZ = []
  const walkEdges = []
  const majorWater = []
  const pending = []
  for (const s of streetRows) {
    const t = Number(s.rw_type)
    if (![1, 2, 3, 6, 7, 9, 10].includes(t) || !s.the_geom) continue
    for (const line of s.the_geom.coordinates) {
      const pts = simplify(line.map(project), 0.6).filter((p) => p[0] >= minX && p[0] <= maxX && p[1] >= minZ && p[1] <= maxZ)
      if (pts.length < 2) continue
      pending.push({ t, w: Math.max(3, Number(s.streetwidth || 30) * FT), n: s.full_street_name, pts })
    }
  }
  for (const s of pending) {
    if (s.t !== 3) continue
    s.water = s.pts.map((p) => !onLand(p))
    s.pts.forEach((p, i) => {
      if (s.water[i]) {
        const d = shoreDist(p)
        if (d > 60) majorWater.push(p)
      }
    })
  }
  for (const s of pending) {
    let ys = null
    if (s.t === 3) {
      ys = s.pts.map((p, i) => {
        if (s.water[i]) return Math.min(41, 5 + shoreDist(p) * 0.16)
        let dm = Infinity
        for (const m of majorWater) dm = Math.min(dm, Math.hypot(p[0] - m[0], p[1] - m[1]))
        return Math.max(0, 41 - dm * 0.06)
      })
    }
    const named = s.t === 3 && MAIN_BRIDGE.test(s.n || '')
    streets.push({ t: s.t, w: Math.round(s.w * 10) / 10, ...(named ? { n: s.n } : {}), p: s.pts.flatMap(([x, z]) => [q(x), q(z)]), ...(ys ? { y: ys.map((y) => Math.round(y * 10)) } : {}) })
    const walkable = [1, 6, 7, 10].includes(s.t) || named
    if (!walkable) continue
    const key = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`
    const node = (p, y) => {
      const k = key(p)
      if (!walkNodes.has(k)) { walkNodes.set(k, nodeXYZ.length / 3); nodeXYZ.push(q(p[0]), Math.round((y || 0) * 10), q(p[1])) }
      return walkNodes.get(k)
    }
    let prev = node(s.pts[0], ys?.[0])
    for (let i = 1; i < s.pts.length; i++) {
      const cur = node(s.pts[i], ys?.[i])
      const len = Math.hypot(s.pts[i][0] - s.pts[i - 1][0], s.pts[i][1] - s.pts[i - 1][1])
      if (cur !== prev) walkEdges.push(prev, cur, Math.round(len * 10))
      prev = cur
    }
  }

  const towers = []
  const byBridge = new Map()
  for (const s of pending) {
    if (s.t !== 3 || !MAIN_BRIDGE.test(s.n || '')) continue
    const word = s.n.split(' ')[0]
    const name = word[0] + word.slice(1).toLowerCase() + ' Bridge'
    for (let i = 1; i < s.pts.length; i++) {
      if (s.water[i] !== s.water[i - 1]) {
        const p = s.water[i] ? s.pts[i] : s.pts[i - 1]
        if (!byBridge.has(name)) byBridge.set(name, [])
        byBridge.get(name).push(p)
      }
    }
  }
  for (const [name, crossings] of byBridge) {
    if (crossings.length < 2) continue
    let a = crossings[0], b = crossings[1], best = 0
    for (const p of crossings) for (const r of crossings) {
      const d = Math.hypot(p[0] - r[0], p[1] - r[1])
      if (d > best) { best = d; a = p; b = r }
    }
    const sideA = crossings.filter((p) => Math.hypot(p[0] - a[0], p[1] - a[1]) < best / 2)
    const sideB = crossings.filter((p) => Math.hypot(p[0] - b[0], p[1] - b[1]) < best / 2)
    const mean = (ps) => [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length]
    const [ma, mb] = [mean(sideA), mean(sideB)]
    const span = name.startsWith('Brooklyn') ? 486 : name.startsWith('Manhattan') ? 448 : 488
    const height = name.startsWith('Brooklyn') ? 84 : name.startsWith('Manhattan') ? 98 : 102
    const mid = [(ma[0] + mb[0]) / 2, (ma[1] + mb[1]) / 2]
    const len = Math.hypot(mb[0] - ma[0], mb[1] - ma[1])
    const dir = [(mb[0] - ma[0]) / len, (mb[1] - ma[1]) / len]
    const ta = [mid[0] - dir[0] * span / 2, mid[1] - dir[1] * span / 2]
    const tb = [mid[0] + dir[0] * span / 2, mid[1] + dir[1] * span / 2]
    towers.push({ name, a: [q(ta[0]), q(ta[1])], b: [q(tb[0]), q(tb[1])], h: height, deck: 41 })
  }

  console.log('Building footprints')
  const rows = await soql('5zhs-2jue', {
    $select: 'the_geom,height_roof,ground_elevation,bin,base_bbl,construction_year,feature_code',
    $where: within('the_geom'),
  })
  const tiles = new Map()
  const all = []
  let kept = 0, verts = 0
  for (const b of rows) {
    if (!b.the_geom || b.feature_code === '2110') continue
    const h = Number(b.height_roof) * FT
    if (!(h >= 2)) continue
    const polys = []
    for (const poly of b.the_geom.coordinates) {
      const rings = poly.map((r) => cleanRing(r, 0.35)).filter(Boolean)
      if (!rings.length || Math.abs(ringArea(rings[0])) < 6) continue
      polys.push(rings)
    }
    if (!polys.length) continue
    const outer = polys[0][0]
    const c = outer.reduce((s, p) => [s[0] + p[0] / outer.length, s[1] + p[1] / outer.length], [0, 0])
    if (c[0] < minX || c[0] > maxX || c[1] < minZ || c[1] > maxZ) continue
    const bbl = String(Math.round(Number(b.base_bbl || 0)))
    const rec = { h: Math.round(h * 10), y: Number(b.construction_year) || 0, i: Number(b.bin) || 0, f: nyuBbl.has(bbl) ? 1 : 0, p: polys.map((rs) => rs.map(flat)) }
    all.push({ rec, polys, bbl, c, h, ground: Number(b.ground_elevation) * FT || 0 })
    const key = `${Math.floor(c[0] / TILE)}_${Math.floor(c[1] / TILE)}`
    if (!tiles.has(key)) tiles.set(key, [])
    tiles.get(key).push(rec)
    kept++
    verts += polys.reduce((s, rs) => s + rs.reduce((t, r) => t + r.length, 0), 0)
  }

  const registryGeometry = {}
  for (const entry of registry) {
    const src = entry.footprint
    if (!src) continue
    let match = null, method = null
    if (src.bin) {
      match = all.find((a) => a.rec.i === src.bin) || null
      method = match ? (src.note ? 'complex_footprint' : 'bin') : null
    }
    if (!match && src.bbl) {
      const cands = all.filter((a) => a.bbl === src.bbl)
      if (cands.length) { match = cands.sort((x, y) => y.h - x.h)[0]; method = 'bbl' }
    }
    if (!match && src.lat) {
      const p = project([src.lon, src.lat])
      match = all.find((a) => a.polys.some((rs) => pointInPolygon(p, rs)))
      method = match ? 'point_in_footprint' : null
      if (!match) {
        let best = Infinity
        for (const a of all) { const d = Math.hypot(a.c[0] - p[0], a.c[1] - p[1]); if (d < best) { best = d; match = a } }
        method = best < 40 ? 'nearest_footprint' : null
        if (!method) match = null
      }
    }
    if (!match) { console.warn(`  unresolved footprint: ${entry.id}`); continue }
    const siblings = method === 'bbl' ? all.filter((a) => a.bbl === match.bbl) : [match]
    registryGeometry[entry.id] = {
      bin: match.rec.i, bbl: match.bbl, heightM: Math.round(match.h * 10) / 10, groundM: Math.round(match.ground * 10) / 10,
      centroid: [Math.round(match.c[0] * 10) / 10, Math.round(match.c[1] * 10) / 10], year: match.rec.y, rings: match.rec.p, method, ...(src.note ? { note: src.note } : {}),
      parts: siblings.map((a) => ({ bin: a.rec.i, heightM: Math.round(a.h * 10) / 10, rings: a.rec.p })),
    }
    console.log(`  ${entry.id.padEnd(16)} ${method.padEnd(18)} BIN ${match.rec.i} h=${match.h.toFixed(1)}m year=${match.rec.y}`)
  }

  const index = {}
  for (const [key, list] of tiles) {
    list.sort((a, b) => b.h - a.h)
    index[key] = { n: list.length, h: list[0].h / 10 }
    await writeFile(join(out, 'tiles', key + '.json'), JSON.stringify({ b: list }))
  }
  const generated = new Date().toISOString()
  const sources = [
    { id: 'doitt-footprints', name: 'NYC Building Footprints (DoITT / OTI)', dataset: '5zhs-2jue', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/5zhs-2jue', status: 'measured' },
    { id: 'borough-boundaries', name: 'Borough Boundaries, clipped to shoreline (DCP)', dataset: 'gthc-hcne', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/gthc-hcne', status: 'measured' },
    { id: 'parks', name: 'Parks Properties (NYC Parks)', dataset: 'enfh-gkve', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/enfh-gkve', status: 'measured' },
    { id: 'cscl', name: 'NYC Street Centerline (CSCL)', dataset: 'inkn-q76z', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/inkn-q76z', status: 'measured' },
    { id: 'pluto', name: 'MapPLUTO (DCP) — lot ownership', dataset: '64uk-42ks', license: 'NYC Open Data Terms of Use', url: 'https://data.cityofnewyork.us/d/64uk-42ks', status: 'measured' },
  ]
  await writeFile(join(out, 'meta.json'), JSON.stringify({ generated, origin: ORIGIN, bbox: BOX, rect: RECT, tileSize: TILE, tiles: index, sources, counts: { buildings: kept, vertices: verts, streets: streets.length, walkNodes: nodeXYZ.length / 3, nyuLots: lots.length } }))
  await writeFile(join(out, 'land.json'), JSON.stringify({ land: land.map((l) => ({ boro: l.boro, r: l.rings.map(flat) })), parks }))
  await writeFile(join(out, 'streets.json'), JSON.stringify({ s: streets, towers }))
  await writeFile(join(out, 'walk.json'), JSON.stringify({ n: nodeXYZ, e: walkEdges }))
  await writeFile(join(out, 'registry-geometry.json'), JSON.stringify({ generated, buildings: registryGeometry, lots: lots.map((l) => ({ bbl: String(Math.round(Number(l.bbl))), address: l.address, borough: l.borough, floors: Number(l.numfloors) || null, year: Number(l.yearbuilt) || null, lat: Number(l.latitude), lon: Number(l.longitude) })) }))
  console.log(`buildings ${kept}, vertices ${verts}, tiles ${tiles.size}, streets ${streets.length}, walk nodes ${nodeXYZ.length / 3}, towers ${towers.length}, nyu lots ${lots.length}`)
}

main().catch((e) => { console.error(e); process.exit(1) })

import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const UA = { 'User-Agent': 'Mozilla/5.0' }
const now = new Date()
const horizon = new Date(now.getTime() + 21 * 864e5)

const registry = JSON.parse(await readFile(join(root, 'src', 'registry', 'buildings.json'), 'utf8'))
const geo = JSON.parse(await readFile(join(root, 'public', 'data', 'registry-geometry.json'), 'utf8'))
const places = registry.map((r) => ({ id: r.facilityId ?? null, keys: [r.name, r.short, r.address.split(',')[0]].map((k) => k.toLowerCase()), lat: r.location.lat, lon: r.location.lon }))
const KNOWN = [
  ['25 w 4th', 40.7290, -73.9965], ['silver center', 40.7302, -73.9958], ['kimmel', 40.7299, -73.9979], ['bobst', 40.72939, -73.99713], ['stern', 40.7290, -73.9963], ['tisch hall', 40.7290, -73.9963], ['gcasl', 40.7343, -73.9924], ['global center', 40.7343, -73.9924], ['paulson', 40.7268, -73.9971], ['palladium', 40.7333, -73.9883], ['370 jay', 40.6929, -73.9877], ['metrotech', 40.6942, -73.9866], ['tandon', 40.6942, -73.9866], ['makerspace', 40.6942, -73.9866], ['courant', 40.7286, -73.9955], ['warren weaver', 40.7286, -73.9955], ['meyer', 40.7293, -73.9953], ['brown building', 40.7302, -73.9955], ['lipton', 40.7316, -73.9997], ['weinstein', 40.73095, -73.9948], ['third north', 40.7323, -73.9873], ['rubin', 40.7340, -73.9940], ['founders', 40.7333, -73.9881], ['washington square', 40.7308, -73.9973], ['skirball', 40.7271, -73.9993], ['cantor film', 40.7319, -73.9902], ['king juan carlos', 40.7300, -73.9986], ['20 cooper', 40.7279, -73.9917], ['404 lafayette', 40.72826, -73.99334], ['60 5th', 40.7350, -73.9948], ['19 w 4th', 40.7291, -73.9950],
]
function locate(text) {
  const t = (text ?? '').toLowerCase()
  for (const p of places) if (p.keys.some((k) => k.length > 3 && t.includes(k))) return { lat: p.lat, lon: p.lon, facility_id: p.id }
  for (const [k, lat, lon] of KNOWN) if (t.includes(k)) return { lat, lon, facility_id: null }
  return null
}
const category = (s) => /hack|ai\b|a\.i\.|startup|founder|tech|engineer|developer|data|robot|machine learning|llm|crypto|web3|product|demo day|pitch|coding|software/i.test(s) ? 'tech' : /party|mixer|social|night|karaoke|happy hour|dj|rave|gala|celebration|festival|dance/i.test(s) ? 'party' : 'nyu'

const out = []

let cursor = null
for (let page = 0; page < 4 && out.filter((e) => e.source === 'luma').length < 70; page++) {
  const url = new URL('https://api.lu.ma/discover/get-paginated-events')
  url.searchParams.set('discover_place_api_id', 'discplace-Izx1rQVSh8njYpP')
  url.searchParams.set('pagination_limit', '50')
  if (cursor) url.searchParams.set('pagination_cursor', cursor)
  const d = await fetch(url, { headers: UA }).then((r) => r.json()).catch(() => null)
  if (!d) break
  for (const { event: ev } of d.entries ?? []) {
    const c = ev.coordinate ?? ev.geo_address_info?.coordinate
    if (!c?.latitude) continue
    if (new Date(ev.start_at) > horizon) continue
    const cat = category(ev.name)
    if (cat === 'nyu' && !/nyu|student|college|university/i.test(ev.name)) continue
    out.push({ id: 'luma-' + ev.api_id, title: ev.name, start: ev.start_at, end: ev.end_at ?? ev.start_at, lat: c.latitude, lon: c.longitude, location: ev.geo_address_info?.address ?? ev.geo_address_info?.full_address ?? 'New York', source_url: 'https://lu.ma/' + ev.url, category: cat, source: 'luma', facility_id: null })
  }
  cursor = d.next_cursor
  if (!d.has_more) break
}

const engage = await fetch(`https://engage.nyu.edu/api/discovery/event/search?endsAfter=${encodeURIComponent(now.toISOString())}&orderByField=endsOn&orderByDirection=ascending&status=Approved&take=150`, { headers: UA }).then((r) => r.json()).catch(() => ({ value: [] }))
for (const ev of engage.value ?? []) {
  if (new Date(ev.startsOn) > horizon) continue
  const loc = locate(ev.location)
  if (!loc) continue
  out.push({ id: 'engage-' + ev.id, title: ev.name, start: ev.startsOn, end: ev.endsOn, lat: loc.lat, lon: loc.lon, facility_id: loc.facility_id, location: ev.location, source_url: `https://engage.nyu.edu/event/${ev.id}`, category: category(ev.name + ' ' + (ev.categoryNames ?? []).join(' ')) === 'nyu' ? 'nyu' : category(ev.name), source: 'engage' })
}

const seen = new Set()
const events = out.filter((e) => !seen.has(e.title + e.start) && seen.add(e.title + e.start)).sort((a, b) => a.start.localeCompare(b.start)).slice(0, 140)
await writeFile(join(root, 'public', 'data', 'events.json'), JSON.stringify({ generated: now.toISOString(), events }))
const by = events.reduce((m, e) => ({ ...m, [e.category]: (m[e.category] ?? 0) + 1 }), {})
console.log(`events ${events.length}`, by, 'luma', events.filter((e) => e.source === 'luma').length, 'engage', events.filter((e) => e.source === 'engage').length)

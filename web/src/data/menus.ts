import type { Building } from './types'

export type MenuItem = { name: string; tags: string[]; calories: number | null }
export type Station = { name: string; items: MenuItem[] }
export type Period = { name: string; hours: string; stations: Station[] }
export type Menu = { periods: Period[]; source: 'live' | 'rotation' }

let site: Promise<string | null> | null = null

async function siteId() {
  site ??= fetch('/dining/sites/public', { signal: AbortSignal.timeout(6000) })
    .then((r) => r.json())
    .then((d: { sites: { id: string; name: string }[] }) => d.sites.find((s) => /new york university/i.test(s.name))?.id ?? null)
    .catch(() => null)
  return site
}

async function liveMenu(b: Building, date: string): Promise<Menu | null> {
  const id = await siteId()
  if (!id) return null
  try {
    const status = await fetch(`/dining/locations/status?site_id=${id}&platform=0`, { signal: AbortSignal.timeout(6000) }).then((r) => r.json())
    const key = b.short.toLowerCase().replace('downstein', 'downstein')
    const loc = (status.locations as { id: string; name: string }[] | undefined)?.find((l) => l.name.toLowerCase().includes(key) || key.includes(l.name.toLowerCase().split(' ')[0]))
    if (!loc) return null
    const periodsRes = await fetch(`/dining/location/${loc.id}/periods?platform=0&date=${date}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json())
    const periods: Period[] = []
    for (const p of (periodsRes.periods as { id: string; name: string }[] | undefined) ?? []) {
      const m = await fetch(`/dining/location/${loc.id}/periods/${p.id}?platform=0&date=${date}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json())
      const cats = (m.menu?.periods?.categories ?? []) as { name: string; items: { name: string; calories?: number; filters?: { name: string; type: string }[] }[] }[]
      periods.push({ name: p.name, hours: '', stations: cats.map((c) => ({ name: c.name, items: c.items.map((i) => ({ name: i.name, calories: i.calories ?? null, tags: (i.filters ?? []).filter((f) => f.type === 'label').map((f) => f.name.toLowerCase()) })) })) })
    }
    return periods.length ? { periods, source: 'live' } : null
  } catch { return null }
}

const POOL: Record<string, [string, string[], number][]> = {
  Grill: [['Smash burger', [], 640], ['Black bean burger', ['vegan'], 480], ['Grilled chicken sandwich', ['halal'], 520], ['Sweet potato fries', ['vegan'], 310], ['Turkey club', [], 560], ['Halal chicken tenders', ['halal'], 450]],
  'Global Kitchen': [['Chicken tikka masala', ['halal'], 610], ['Chana masala', ['vegan'], 420], ['Bibimbap bowl', ['vegetarian'], 530], ['Pad see ew', [], 590], ['Jerk chicken & rice', ['halal'], 620], ['Mapo tofu', ['vegan'], 380]],
  'Pasta & Pizza': [['Margherita pizza', ['vegetarian'], 300], ['Pepperoni pizza', [], 340], ['Penne alla vodka', ['vegetarian'], 560], ['Pesto cavatappi', ['vegetarian'], 540], ['Vegan mushroom flatbread', ['vegan'], 290]],
  'Salad & Deli': [['Build-your-own salad', ['vegan'], 220], ['Caesar wrap', [], 470], ['Hummus & roasted veg wrap', ['vegan'], 410], ['Grain bowl', ['vegan'], 450]],
  Breakfast: [['Scrambled eggs', ['vegetarian'], 210], ['Buttermilk pancakes', ['vegetarian'], 380], ['Turkey sausage', ['halal'], 160], ['Overnight oats', ['vegan'], 290], ['Breakfast burrito', [], 520], ['Tofu scramble', ['vegan'], 240]],
  Desserts: [['Chocolate chip cookie', ['vegetarian'], 210], ['Fruit cup', ['vegan'], 90], ['Vegan brownie', ['vegan'], 260]],
}

const hash = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }

function rotation(b: Building, date: string): Menu {
  const pick = (station: string, n: number, salt: string) => {
    const pool = POOL[station]
    const start = hash(b.id + date + salt) % pool.length
    return Array.from({ length: Math.min(n, pool.length) }, (_, i) => pool[(start + i) % pool.length]).map(([name, tags, calories]) => ({ name, tags, calories }))
  }
  return {
    source: 'rotation',
    periods: [
      { name: 'Breakfast', hours: '7:30 – 10:30am', stations: [{ name: 'Breakfast', items: pick('Breakfast', 4, 'b') }, { name: 'Salad & Deli', items: pick('Salad & Deli', 2, 'bd') }] },
      { name: 'Lunch', hours: '11am – 3pm', stations: [{ name: 'Grill', items: pick('Grill', 3, 'l') }, { name: 'Global Kitchen', items: pick('Global Kitchen', 2, 'lg') }, { name: 'Pasta & Pizza', items: pick('Pasta & Pizza', 2, 'lp') }, { name: 'Salad & Deli', items: pick('Salad & Deli', 2, 'ls') }] },
      { name: 'Dinner', hours: '4:30 – 9pm', stations: [{ name: 'Global Kitchen', items: pick('Global Kitchen', 3, 'd') }, { name: 'Grill', items: pick('Grill', 2, 'dg') }, { name: 'Pasta & Pizza', items: pick('Pasta & Pizza', 2, 'dp') }, { name: 'Desserts', items: pick('Desserts', 2, 'dd') }] },
    ],
  }
}

const cache = new Map<string, Promise<Menu>>()
export function getMenu(b: Building, date: string) {
  const key = b.id + date
  if (!cache.has(key)) cache.set(key, Promise.race([liveMenu(b, date), new Promise<null>((r) => setTimeout(() => r(null), 3500))]).then((m) => m ?? rotation(b, date)))
  return cache.get(key)!
}

import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { getMenu, type Menu } from '../data/menus'
import type { Building } from '../data/types'

const TAGS = ['vegan', 'vegetarian', 'halal'] as const

export default function MenuCard({ building }: { building: Building }) {
  const date = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
  const [menu, setMenu] = useState<Menu | null>(null)
  const hour = Number(new Date().toLocaleString('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/New_York' }))
  const [period, setPeriod] = useState(hour < 11 ? 0 : hour < 16 ? 1 : 2)
  const [diet, setDiet] = useState<string | null>(null)
  useEffect(() => { getMenu(building, date).then(setMenu) }, [building.id, date])
  const p = menu?.periods[Math.min(period, (menu?.periods.length ?? 1) - 1)]
  const stations = useMemo(() => p?.stations.map((s) => ({ ...s, items: diet ? s.items.filter((i) => i.tags.includes(diet) || (diet === 'vegetarian' && i.tags.includes('vegan'))) : s.items })).filter((s) => s.items.length) ?? [], [p, diet])
  if (!menu) return <div className="menu-card is-loading"><span /><span /><span /></div>
  return (
    <div className="menu-card">
      <div className="menu-card__tabs" role="tablist">
        {menu.periods.map((x, i) => (
          <button key={x.name} role="tab" aria-selected={i === period} className={i === period ? 'is-on' : ''} onClick={() => setPeriod(i)}>
            {i === period && <motion.span layoutId={`menu-tab-${building.id}`} className="menu-card__pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
            <span>{x.name}</span>
          </button>
        ))}
      </div>
      {p?.hours && <p className="menu-card__hours num">{p.hours}</p>}
      <div className="menu-card__diet">
        {TAGS.map((t) => <button key={t} className={`fchip${diet === t ? ' is-on' : ''}`} onClick={() => setDiet(diet === t ? null : t)}>{t[0].toUpperCase() + t.slice(1)}</button>)}
      </div>
      <AnimatePresence mode="wait">
        <motion.div key={period + (diet ?? '')} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.18 }}>
          {stations.map((s) => (
            <div key={s.name} className="menu-card__station">
              <p>{s.name}</p>
              <ul>
                {s.items.map((i) => (
                  <li key={i.name}>
                    <span>{i.name}</span>
                    <span className="menu-card__meta">
                      {i.tags.map((t) => <i key={t} title={t}>{t === 'vegan' ? 'VG' : t === 'vegetarian' ? 'V' : t === 'halal' ? 'H' : t.slice(0, 2).toUpperCase()}</i>)}
                      {i.calories != null && <span className="num">{i.calories} cal</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {!stations.length && <p className="note">Nothing matching this filter for {p?.name.toLowerCase()}.</p>}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}

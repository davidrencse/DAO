import { fmtHour, nyParts } from '../data/hours'
import type { Forecast, Sourced } from '../data/types'

type Props = { curve: Sourced<Forecast>[]; now: Date; open: [number, number] | null }

export function analyse(curve: Sourced<Forecast>[], open: [number, number] | null) {
  const pts = curve.map((c) => ({ h: nyParts(new Date(c.data.at)).hour, v: c.data.mean ?? 0, lo: c.data.lower ?? 0, hi: c.data.upper ?? 0 }))
  const inOpen = pts.filter((p) => !open || (p.h >= open[0] && p.h < open[1]))
  const peak = inOpen.reduce((m, p) => (p.v > m.v ? p : m), inOpen[0] ?? pts[0])
  const quiet = [...inOpen].sort((a, b) => a.v - b.v).slice(0, 3).sort((a, b) => a.h - b.h)
  return { pts, peak, quiet }
}

export default function OccupancyChart({ curve, now, open }: Props) {
  if (!curve.length) return null
  const { pts, peak, quiet } = analyse(curve, open)
  const W = 300, H = 92, h0 = pts[0].h, h1 = pts[pts.length - 1].h
  const x = (h: number) => ((h - h0) / (h1 - h0)) * W
  const y = (v: number) => H - 8 - v * (H - 22)
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.h).toFixed(1)},${y(p.v).toFixed(1)}`).join('')
  const band = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.h).toFixed(1)},${y(p.hi).toFixed(1)}`).join('') + [...pts].reverse().map((p) => `L${x(p.h).toFixed(1)},${y(p.lo).toFixed(1)}`).join('') + 'Z'
  const nowH = nyParts(now).hour
  const nowV = pts.reduce((a, b) => (Math.abs(b.h - nowH) < Math.abs(a.h - nowH) ? b : a)).v
  return (
    <figure className="occ">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Simulated occupancy, peak around ${fmtHour(peak.h)}`}>
        {open && <rect x={x(Math.max(h0, open[0]))} y={0} width={Math.max(0, x(Math.min(h1, open[1])) - x(Math.max(h0, open[0])))} height={H - 8} className="occ__open" />}
        {[0.25, 0.5, 0.75].map((g) => <line key={g} x1={0} x2={W} y1={y(g)} y2={y(g)} className="occ__grid" />)}
        <path d={band} className="occ__band" />
        <path d={line} className="occ__line" />
        {quiet.map((q) => <circle key={q.h} cx={x(q.h)} cy={y(q.v)} r={3} className="occ__quiet" />)}
        <line x1={x(peak.h)} x2={x(peak.h)} y1={y(peak.v) - 4} y2={10} className="occ__peak" />
        <text x={x(peak.h)} y={8} className="occ__label" textAnchor="middle">PEAK {fmtHour(peak.h).toUpperCase()}</text>
        {nowH >= h0 && nowH <= h1 && (
          <g>
            <line x1={x(nowH)} x2={x(nowH)} y1={0} y2={H - 8} className="occ__now" />
            <circle cx={x(nowH)} cy={y(nowV)} r={4} className="occ__nowdot" />
          </g>
        )}
        {[6, 9, 12, 15, 18, 21].filter((t) => t >= h0 && t <= h1).map((t) => <text key={t} x={x(t)} y={H} className="occ__tick" textAnchor="middle">{t > 12 ? t - 12 : t}{t >= 12 ? 'p' : 'a'}</text>)}
      </svg>
    </figure>
  )
}

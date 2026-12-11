import type { DataStatus } from '../data/types'

const LABEL: Record<DataStatus, string> = {
  verified: 'Verified',
  measured: 'Measured',
  predicted: 'Predicted',
  simulated: 'Simulated',
  estimated: 'Estimated',
  illustrative: 'Illustrative',
  stale: 'Stale',
  unavailable: 'Unavailable',
}

export function StatusChip({ status, title, children }: { status: DataStatus; title?: string; children?: React.ReactNode }) {
  return (
    <span className={`chip chip--${status}`} title={title}>
      <i aria-hidden className="chip__glyph" />
      {children ?? LABEL[status]}
    </span>
  )
}

export function Section({ index, title, aside, children }: { index: string; title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="sec">
      <header className="sec__head">
        <span className="sec__idx">{index}</span>
        <h3>{title}</h3>
        {aside && <span className="sec__aside">{aside}</span>}
      </header>
      {children}
    </section>
  )
}

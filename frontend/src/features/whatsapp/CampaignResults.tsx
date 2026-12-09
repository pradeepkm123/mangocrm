import { useState } from 'react'
import { cn } from '@/lib/utils'

/** The campaign counts the chart needs; the parts never overlap and add up to `total`. */
export type ResultCounts = { total: number; replied: number; readNoReply: number; deliveredNoRead: number; sentNoReceipt: number; failed: number; skipped: number; queued: number }

/*
 * Engagement is ordinal (replied > read > delivered > sent), so it takes one violet ramp, strongest
 * darkest (validated light and dark: monotone lightness, visible steps, light end clears the
 * surface). Failed uses the reserved "bad" colour; waiting is neutral. The legend names every part
 * with its number, so colour is never the only cue.
 */
const PARTS: { key: string; label: string; color: string; of: (s: ResultCounts) => number }[] = [
  { key: 'replied', label: 'Replied', color: 'var(--ramp-1)', of: (s) => s.replied },
  { key: 'read', label: 'Read, no reply', color: 'var(--ramp-2)', of: (s) => s.readNoReply },
  { key: 'delivered', label: 'Delivered, not read', color: 'var(--ramp-3)', of: (s) => s.deliveredNoRead },
  { key: 'sent', label: 'Sent, no receipt yet', color: 'var(--ramp-4)', of: (s) => s.sentNoReceipt },
  { key: 'failed', label: 'Failed or skipped', color: 'var(--bad)', of: (s) => s.failed + s.skipped },
  { key: 'waiting', label: 'Waiting to send', color: 'var(--ramp-wait)', of: (s) => s.queued },
]

const SIZE = 148
const STROKE = 18
const R = (SIZE - STROKE) / 2
const C = 2 * Math.PI * R
const pctOf = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)

/** Donut of what happened to everyone in a campaign, with a legend that doubles as the table. */
export function ResultsChart({ stats }: { stats: ResultCounts }) {
  const [hover, setHover] = useState<string | null>(null)
  const parts = PARTS.map((p) => ({ ...p, n: p.of(stats) }))
  const total = stats.total
  const shown = parts.filter((p) => p.n > 0)
  const gap = shown.length > 1 ? 2 : 0 // a 2px surface gap between parts
  // Each part starts where the parts before it end.
  const arcs = shown.map((p, i) => {
    const start = shown.slice(0, i).reduce((a, x) => a + (x.n / total) * C, 0)
    return { ...p, dash: Math.max((p.n / total) * C - gap, 0.5), offset: -start }
  })
  const focus = parts.find((p) => p.key === hover)
  const summary = parts.filter((p) => p.n).map((p) => `${p.label} ${p.n}`).join(', ')

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-4" data-testid="campaign-chart">
      <div className="relative shrink-0" style={{ width: SIZE, height: SIZE }}>
        <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={total ? `Results of ${total} people: ${summary}` : 'Nobody in this campaign'}>
          <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" stroke="var(--s2)" strokeWidth={STROKE} />
          <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
            {arcs.map((a) => (
              <circle
                key={a.key}
                cx={SIZE / 2}
                cy={SIZE / 2}
                r={R}
                fill="none"
                stroke={a.color}
                strokeWidth={hover === a.key ? STROKE + 4 : STROKE}
                strokeDasharray={`${a.dash} ${C}`}
                strokeDashoffset={a.offset}
                className={cn('cursor-default transition-[stroke-width,opacity]', hover && hover !== a.key && 'opacity-40')}
                onMouseEnter={() => setHover(a.key)}
                onMouseLeave={() => setHover(null)}
              >
                <title>{`${a.label}: ${a.n} (${pctOf(a.n, total)}%)`}</title>
              </circle>
            ))}
          </g>
        </svg>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
          <div>
            <b className="block text-2xl font-extrabold leading-none tracking-tight">{(focus ? focus.n : total).toLocaleString('en-IN')}</b>
            <span className="mt-1 block max-w-[6.5rem] text-[11px] font-semibold text-dim">{focus ? focus.label : total === 1 ? 'person' : 'people'}</span>
          </div>
        </div>
      </div>
      <ul className="min-w-[13rem] flex-1 space-y-0.5 text-[13px]" aria-label="Results">
        {parts.map((p) => (
          <li
            key={p.key}
            className={cn('flex items-center gap-2 rounded-lg px-2 py-1', hover === p.key && 'bg-s2', !p.n && 'text-faint')}
            onMouseEnter={() => p.n && setHover(p.key)}
            onMouseLeave={() => setHover(null)}
          >
            <span className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: p.color }} aria-hidden />
            <span className="min-w-0 flex-1 truncate">{p.label}</span>
            <b className="tabular-nums">{p.n.toLocaleString('en-IN')}</b>
            <span className="w-9 text-right text-xs tabular-nums text-faint">{pctOf(p.n, total)}%</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

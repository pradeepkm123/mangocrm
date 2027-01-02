import { cn, fmtDate } from '@/lib/utils'
import { money } from '@/features/portal/ui'
import type { PortalTarget } from './types'

/** A target's figure in its measure: rupees for a value target, units for a units target. */
export const targetAmount = (t: Pick<PortalTarget, 'measure'>, n: number) => (t.measure === 'value' ? money(n) : `${n.toLocaleString('en-IN')} unit${n === 1 ? '' : 's'}`)

/** The products a target counts, in words (payment collection counts money, not products). */
export const targetOn = (t: Pick<PortalTarget, 'basis' | 'scope' | 'values' | 'products'>) =>
  t.basis === 'collection' ? 'Verified payments only' : t.scope === 'all' ? 'All products' : t.scope === 'product' ? t.products.map((p) => p.name).join(', ') : `${t.scope === 'brand' ? 'Brand' : 'Category'} ${t.values.join(', ')}`

/** How far a target has got: the figure against the goal, what is left, and what waits for dispatch (or, for payments, for verification). */
export function TargetProgress({ t }: { t: PortalTarget }) {
  const done = t.state === 'reached' || t.state === 'missed' || t.state === 'cancelled'
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-[13px]">
        <span>
          <b className="tabular-nums">{targetAmount(t, t.achieved)}</b> <span className="text-dim">of {targetAmount(t, t.goal)}</span>
        </span>
        <span className="text-xs font-bold tabular-nums text-dim">{t.pct}%</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-s2" role="progressbar" aria-valuenow={t.pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Progress on ${t.name}`}>
        <div className={cn('h-full rounded-full', t.state === 'missed' || t.state === 'cancelled' ? 'bg-faint' : t.pct >= 100 ? 'bg-ok' : 'bg-accent')} style={{ width: `${t.pct}%` }} />
      </div>
      <p className="mt-1.5 text-xs text-dim">
        {t.state === 'upcoming' ? `Starts ${fmtDate(t.from)}` : done ? `${fmtDate(t.from)} to ${fmtDate(t.to)}` : t.left > 0 ? `${targetAmount(t, t.left)} to go` : 'Goal reached: the reward comes when the period ends'}
        {t.daysLeft != null ? ` · ${t.daysLeft} day${t.daysLeft === 1 ? '' : 's'} left` : ''}
        {t.state === 'closing' ? ' · the period has ended; it is being closed' : ''}
        {t.pending > 0 && !done ? ` · ${targetAmount(t, t.pending)} ${t.basis === 'collection' ? 'recorded, counted once verified' : 'billed, counted once dispatched'}` : ''}
      </p>
    </div>
  )
}

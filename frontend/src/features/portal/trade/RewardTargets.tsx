import { useQuery } from '@tanstack/react-query'
import { Target as TargetIcon } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { TargetProgress, targetAmount, targetOn } from '@/features/rewards/targetView'
import { TARGET_STATE, pts, type PortalTarget, type Stage } from '@/features/rewards/types'

const what = (t: PortalTarget, kind: Stage) =>
  t.basis === 'purchases' ? 'What you buy' : t.basis === 'downstream' ? 'Your sales to your dealers' : kind === 'distributor' ? "Your dealers' sales to end customers" : 'Your sales to end customers'

/** The partner's sales targets (Partner Rewards F4): how far each has got, what is left and its bonus. */
export function MyTargets() {
  const r = useQuery({ queryKey: ['portal', 'rewards', 'targets'], queryFn: () => get<{ kind: Stage; items: PortalTarget[] }>('/portal/rewards/targets') })
  if (r.error) return <ErrorState error={r.error} onRetry={() => r.refetch()} />
  if (!r.data) return <SkeletonRows />
  const { kind, items } = r.data
  if (!items.length) return <Empty title="No targets yet">When the company sets you a sales target, it shows here with your progress.</Empty>
  const open = items.filter((t) => t.state === 'active' || t.state === 'closing' || t.state === 'upcoming')
  const past = items.filter((t) => !open.includes(t))
  const card = (t: PortalTarget) => {
    const [label, tone] = TARGET_STATE[t.state]
    return (
      <li key={t.id} className="flex flex-col gap-2 rounded-panel border border-card-line bg-surface p-3 shadow-panel">
        <div className="flex flex-wrap items-center gap-2">
          <TargetIcon className="h-4 w-4 text-accent" aria-hidden />
          <b className="text-[14px]">{t.name}</b>
          <Badge tone={tone}>{label}</Badge>
        </div>
        <p className="text-[13px] font-extrabold text-accent">{pts(t.points)} bonus points</p>
        <p className="text-xs text-dim">
          {what(t, kind)}, by {t.measure === 'value' ? 'value before GST' : 'units'} · {targetOn(t)} · {fmtDate(t.from)} to {fmtDate(t.to)}
        </p>
        {t.description && <p className="text-[12.5px] text-dim">{t.description}</p>}
        <TargetProgress t={t} />
        {t.state === 'reached' && <p className="text-xs font-semibold text-ok">Reached: {pts(t.points)} points were added to you.</p>}
        {t.state === 'missed' && <p className="text-xs text-dim">Missed by {targetAmount(t, t.left)}.</p>}
        {t.state === 'cancelled' && <p className="text-xs text-dim">Cancelled by the company{t.cancelReason ? `: ${t.cancelReason}` : ''}.</p>}
      </li>
    )
  }
  return (
    <div className="grid gap-4">
      <Panel title="Your targets">
        {open.length ? <ul className="grid gap-3 lg:grid-cols-2">{open.map(card)}</ul> : <p className="text-[13px] text-dim">No target is open for you now.</p>}
        <p className="mt-3 text-xs text-dim">Sales count once they are dispatched, and accepted returns and credited shortages come off. The bonus is added once, when the period ends.</p>
      </Panel>
      {past.length > 0 && (
        <Panel title="Ended">
          <ul className="grid gap-3 lg:grid-cols-2">{past.map(card)}</ul>
        </Panel>
      )}
    </div>
  )
}

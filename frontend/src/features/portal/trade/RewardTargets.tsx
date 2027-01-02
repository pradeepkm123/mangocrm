import { useQuery } from '@tanstack/react-query'
import { Target as TargetIcon } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { TargetProgress, targetAmount, targetOn } from '@/features/rewards/targetView'
import { TARGET_STATE, pts, type PortalTarget, type Stage } from '@/features/rewards/types'

const what = (t: PortalTarget, kind: Stage) =>
  t.basis === 'purchases' ? 'What you buy'
    : t.basis === 'downstream' ? 'Your sales to your dealers'
      : t.basis === 'group' ? 'What you and your dealers buy (goods you sell on to them count both times)'
        : t.basis === 'collection' ? 'Money you pay for your purchases'
          : kind === 'distributor' ? "Your dealers' sales to end customers" : 'Your sales to end customers'

/** Where the reward of a reached target stands, in the partner's words. */
function reached(t: PortalTarget) {
  if (t.rewardType === 'coupon') return t.rewardRef?.code ? `your coupon ${t.rewardRef.code} is under Coupons${t.rewardRef.couponTo ? `, to use until ${fmtDate(t.rewardRef.couponTo)}` : ''}.` : 'your coupon is under Coupons.'
  if (t.rewardType === 'gift') {
    const ref = t.rewardRef
    if (t.rewardState === 'owed' || ref?.orderState === 'rejected' || ref?.orderState === 'cancelled') return 'the company is arranging your gift.'
    return ref?.orderNumber ? `your gift is order ${ref.orderNumber}: follow it under Gift orders.` : 'your gift is sent once the company approves it.'
  }
  if (t.rewardType === 'benefit') return t.rewardState === 'owed' ? 'the company settles your benefit by hand.' : 'the company marked your benefit as given.'
  return `${pts(t.points)} points were added to you.`
}

/** The partner's sales targets (Partner Rewards F4): how far each has got, what is left and its reward. */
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
        <p className="break-words text-[13px] font-extrabold text-accent">{t.rewardType === 'points' ? `${pts(t.points)} bonus points` : t.rewardText}</p>
        <p className="text-xs text-dim">
          {what(t, kind)}, by {t.basis === 'collection' ? 'amount' : t.measure === 'value' ? 'value before GST' : 'units'} · {targetOn(t)} · {fmtDate(t.from)} to {fmtDate(t.to)}
        </p>
        {t.description && <p className="text-[12.5px] text-dim">{t.description}</p>}
        <TargetProgress t={t} />
        {t.state === 'reached' && <p className="text-xs font-semibold text-ok">Reached: {reached(t)}</p>}
        {t.state === 'missed' && <p className="text-xs text-dim">Missed by {targetAmount(t, t.left)}.</p>}
        {t.state === 'cancelled' && <p className="text-xs text-dim">Cancelled by the company{t.cancelReason ? `: ${t.cancelReason}` : ''}.</p>}
      </li>
    )
  }
  return (
    <div className="grid gap-4">
      <Panel title="Your targets">
        {open.length ? <ul className="grid gap-3 lg:grid-cols-2">{open.map(card)}</ul> : <p className="text-[13px] text-dim">No target is open for you now.</p>}
        <p className="mt-3 text-xs text-dim">Sales count once they are dispatched, and accepted returns and credited shortages come off; payments count once verified. A reward is given once, when the period ends.</p>
      </Panel>
      {past.length > 0 && (
        <Panel title="Ended">
          <ul className="grid gap-3 lg:grid-cols-2">{past.map(card)}</ul>
        </Panel>
      )}
    </div>
  )
}

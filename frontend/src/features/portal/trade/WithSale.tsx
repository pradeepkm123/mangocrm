import { Gift, Sparkles, TicketPercent } from 'lucide-react'
import { fmtDate } from '@/lib/utils'
import { pts } from '@/features/rewards/types'
import { money } from '../ui'
import type { Transfer } from '@/features/partners/trade'

/** Where the gift that went with a sale is, in the words of the sale's page (its order is the gift order in Partner Rewards). */
const GIFT_STATE: Record<string, string> = {
  approved: 'goes out with the shipment',
  packed: 'being packed with the shipment',
  dispatched: 'sent with the shipment',
  delivered: 'received',
  cancelled: 'cancelled with the sale',
}

/**
 * What the company gave with a sale of its own (backend rewards/sale.js): the points it earned by the rules, the bonus points
 * and the gift. Shown to the company and to the buyer, on the sale's page; nothing when there was none of it.
 */
export function WithSale({ rewards }: { rewards: Transfer['rewards'] }) {
  if (!rewards || (!rewards.bonus && !rewards.gift && !rewards.coupon && !rewards.points)) return null
  const { bonus, gift, points, coupon } = rewards
  return (
    <div className="mt-3 rounded-lg bg-[color-mix(in_srgb,var(--ok)_10%,transparent)] px-3 py-2.5 text-xs" data-testid="with-sale">
      <p className="mb-1 flex items-center gap-1.5 font-bold">
        <Sparkles className="h-3.5 w-3.5 text-ok" aria-hidden="true" /> Rewards with this sale
      </p>
      <ul className="grid gap-1">
        {points && (
          <li>
            Points by the rules: <b className="tabular-nums">{pts(points.counted)}</b> counted
            {points.waiting > 0 && <> · <b className="tabular-nums">{pts(points.waiting)}</b> waiting until it is paid</>}
          </li>
        )}
        {bonus && (
          <li>
            Bonus points: <b className="tabular-nums">{pts(bonus.points)}</b>
            {bonus.note ? ` (${bonus.note})` : ''} · {bonus.given ? 'added to the points' : 'added when it is dispatched'}
          </li>
        )}
        {gift && (
          <li>
            <Gift className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-ok" aria-hidden="true" />
            Gift: <b>{gift.name}{gift.qty > 1 ? ` ×${gift.qty}` : ''}</b> · {GIFT_STATE[gift.state] || gift.state}
            {gift.number && <span className="text-faint"> ({gift.number})</span>}
          </li>
        )}
        {coupon && (
          <li>
            <TicketPercent className="mr-1 inline h-3.5 w-3.5 align-[-2px] text-ok" aria-hidden="true" />
            Coupon for the next order: {coupon.given ? <b className="font-mono">{coupon.code}</b> : null} <b>{coupon.offer}</b>
            {coupon.minValue > 0 ? ` on ${money(coupon.minValue)} or more` : ''} ·{' '}
            {coupon.given ? `until ${coupon.until ? fmtDate(coupon.until) : ''}, for them only, once` : `made when it is dispatched, valid ${coupon.days} days`}
          </li>
        )}
      </ul>
    </div>
  )
}

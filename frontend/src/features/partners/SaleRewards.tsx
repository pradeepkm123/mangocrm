import { Link } from 'react-router-dom'
import { Check, Gift, Sparkles, TicketPercent } from 'lucide-react'
import { cn, fmtDate } from '@/lib/utils'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { money } from '@/features/portal/ui'
import { pts } from '@/features/rewards/types'
import type { useSaleRewards } from './useSaleRewards'
import type { useCouponCheck } from './trade'

/**
 * "Rewards with this sale", on the form where the company sells to a distributor or a dealer (backend rewards/sale.js):
 * the points the sale earns by the rules, bonus points the company adds, a gift from the gift stock and the coupons the buyer
 * may use. What the form asks is `POST /rewards/sale-options`; what it gives goes with the sale as `rewards`.
 */

export function SaleRewards({ r, coupon, hasLines }: { r: ReturnType<typeof useSaleRewards>; coupon: ReturnType<typeof useCouponCheck>; hasLines: boolean }) {
  const o = r.options
  if (!o) return r.loading ? <p className="rounded-xl border border-line p-3 text-xs text-dim">Looking up the rewards for this buyer…</p> : null
  const name = o.buyer.name
  const points = o.points
  return (
    <section className="space-y-3 rounded-xl border border-line p-3" aria-label="Rewards with this sale">
      <h3 className="flex items-center gap-2 text-[13px] font-extrabold">
        <Sparkles className="h-4 w-4 text-accent" aria-hidden="true" /> Rewards with this sale
      </h3>

      {/* Points by the rules */}
      {!o.enabled ? (
        <p className="rounded-lg bg-warn-d px-3 py-2 text-xs text-warn">
          The rewards programme is off, so this sale earns no points by the rules and {name} cannot use points on gifts yet.{' '}
          {o.canManage && <Link to="/rewards?tab=settings" className="font-bold underline">Switch it on in Partner Rewards › Settings</Link>}
        </p>
      ) : !hasLines ? (
        <p className="text-xs text-dim">Add the products to see the points this sale earns {name}.</p>
      ) : !r.settled && points.total === 0 ? (
        <p className="text-xs text-dim">Working out the points this sale earns {name}…</p>
      ) : points.total > 0 ? (
        <div className={cn('text-[13px] transition-opacity', !r.settled && 'opacity-60')} aria-busy={!r.settled}>
          <p>
            <b className="tabular-nums text-ok">{pts(points.total)} points</b> for {name} on this sale
            {points.campaigns.length > 0 && <span className="text-dim"> · {points.campaigns.join(', ')}</span>}
            {points.tierMultiplier > 1 && <span className="text-dim"> · ×{points.tierMultiplier} for their tier</span>}
          </p>
          <p className="mt-0.5 text-xs text-dim">
            {o.earnWhen === 'paid' ? 'They count when the invoice is paid.' : 'They count when the sale is dispatched.'}
            {points.lines.length > 1 && ` ${points.lines.map((l) => `${l.name}: ${pts(l.points)}`).join(' · ')}`}
          </p>
        </div>
      ) : (
        <p className="text-xs text-dim">These lines earn no points by the rules. You can still give bonus points below.</p>
      )}

      {/* Bonus points */}
      {o.canBonus && (
        <div className="grid gap-3 sm:grid-cols-[11rem_1fr]">
          <Field label="Bonus points (optional)" hint="Added when it is dispatched">
            <Input inputMode="numeric" value={r.bonus} placeholder="0" onChange={(e) => r.setBonus(e.target.value.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, 7))} />
          </Field>
          {Number(r.bonus) > 0 && (
            <Field label="Reason (they see it)">
              <Input value={r.why} maxLength={200} placeholder="e.g. Thank you for the big order" onChange={(e) => r.setWhy(e.target.value)} />
            </Field>
          )}
        </div>
      )}

      {/* A gift */}
      {o.canGift && (o.gifts.length ? (
        <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
          <Field label="Gift (optional)" hint={r.gift ? 'Taken out of the gift stock now and sent with the shipment' : undefined}>
            <Select value={r.giftId} onChange={(e) => { r.setGiftId(e.target.value); r.setQty('1') }}>
              <option value="">No gift</option>
              {o.gifts.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} · {g.stock} in stock
                </option>
              ))}
            </Select>
          </Field>
          {r.gift && (
            <Field label="How many">
              <Input inputMode="numeric" value={r.qty} onChange={(e) => r.setQty(e.target.value.replace(/\D/g, '').slice(0, 4))} />
            </Field>
          )}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-xs text-dim">
          <Gift className="h-4 w-4 shrink-0 text-faint" aria-hidden="true" /> No gift is in stock to send with this sale.
          <Link to="/rewards?tab=gifts&view=catalogue" className="font-bold text-accent underline">Gifts</Link>
        </p>
      ))}

      {/* A coupon for their next order */}
      {o.canManage && (
        <div>
          <Checkbox checked={r.give} onChange={r.setGive} label={<b>Give a coupon for their next order</b>} />
          {r.give && (
            <div className="mt-2 grid gap-3 sm:grid-cols-[auto_8rem_8rem_1fr]">
              <Field label="It gives">
                <Segmented label="Coupon type" value={r.kind} onChange={r.setKind} options={[{ value: 'percent', label: '% off' }, { value: 'amount', label: '₹ off' }]} />
              </Field>
              <Field label={r.kind === 'percent' ? 'Percent off' : 'Rupees off'}>
                <Input inputMode="decimal" value={r.value} placeholder={r.kind === 'percent' ? '5' : '500'} onChange={(e) => r.setValue(e.target.value)} />
              </Field>
              <Field label="Valid (days)">
                <Input inputMode="numeric" value={r.days} onChange={(e) => r.setDays(e.target.value.replace(/\D/g, '').slice(0, 3))} />
              </Field>
              <Field label="Least purchase (₹, optional)" hint="Only they can use it, once. It is made when you dispatch, and they are told.">
                <Input inputMode="decimal" value={r.least} placeholder="Any value" onChange={(e) => r.setLeast(e.target.value)} />
              </Field>
            </div>
          )}
        </div>
      )}

      {/* The coupons this buyer may use now: one click fills the coupon box below */}
      {o.coupons.length > 0 && (
        <div>
          <p className="mb-1.5 text-xs font-bold text-dim">Coupons {name} can use on this sale</p>
          <ul className="flex flex-wrap gap-2">
            {o.coupons.map((c) => {
              const on = coupon.code === c.code
              return (
                <li key={c.code}>
                  <button
                    type="button"
                    disabled={!hasLines || (!!coupon.code && !on)}
                    aria-pressed={on}
                    onClick={() => coupon.reset(on ? '' : c.code)}
                    title={`${c.name}. ${c.offer} on ${c.on}${c.minValue ? `, purchases of ${money(c.minValue)}+ before GST` : ''}${c.minQty > 1 ? `, ${c.minQty}+ units` : ''}${c.to ? `, until ${fmtDate(c.to)}` : ''}${hasLines ? '' : '. Add the products first'}`}
                    className={cn(
                      'press inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-bold disabled:pointer-events-none disabled:opacity-50',
                      on ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-fg hover:bg-hover',
                    )}
                  >
                    {on ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <TicketPercent className="h-3.5 w-3.5 text-faint" aria-hidden="true" />}
                    <span className="font-mono">{c.code}</span>
                    <span className="font-medium text-dim">{c.offer}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}

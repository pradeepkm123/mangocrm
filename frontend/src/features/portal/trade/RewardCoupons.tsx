import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Lock, TicketPercent } from 'lucide-react'
import { get, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { COUPON_STATE, COUPON_WHO, PURCHASES_RULE, REIMBURSEMENT_STATE, SETTLE_METHOD, pts, type PortalCoupon, type PortalCoupons, type PortalOffer } from '@/features/rewards/types'
import { Can, money, usePortalCan } from '../ui'

const fail = (e: unknown) => toast.error((e as Error).message)
const ORDER: Record<PortalCoupon['state'], number> = { active: 0, upcoming: 1, used: 2, used_up: 3, ended: 4, stopped: 5 }

/** What came of a coupon bought with points, in words (null for one that was not). */
function boughtText(c: PortalCoupon) {
  if (c.points === null) return null
  if (c.refunded) return `Bought with ${pts(c.points)} points · stopped by the company before you used it: the points are back`
  if (c.state === 'active' || c.state === 'upcoming') return `Bought with ${pts(c.points)} points · if you do not use it by ${fmtDate(c.to)}, they are not given back`
  return `Bought with ${pts(c.points)} points${c.state === 'ended' ? ' · it ended unused: they are not given back' : ''}`
}

/** Who pays a company coupon's discount on a distributor's sale, in the distributor's words. */
const paysText = (c: NonNullable<PortalCoupons['toAgree']>[number]) =>
  c.fundedBy === 'company' ? 'The company pays this discount back to you' : c.fundedBy === 'shared' ? `The company pays ${c.companyShare}% of this discount back to you` : 'You bear this discount'

export const usePortalCoupons = (enabled = true) => useQuery({ queryKey: ['portal', 'rewards', 'coupons'], queryFn: () => get<PortalCoupons>('/portal/rewards/coupons'), enabled })

/** Where a coupon works for this partner, in words. */
function whereText(c: PortalCoupon) {
  const at = [c.withCompany && 'from the company', c.withDistributor && `from ${c.withDistributor}`].filter(Boolean)
  if (at.length) return `Buying ${at.join(' or ')}${c.distributorPending ? ' · with your distributor once it agrees' : ''}`
  return c.distributorPending ? 'With your distributor, once it agrees to it' : 'Not with your suppliers now'
}

/**
 * The coupons a distributor or dealer may use (Partner Rewards F3), where each works for it and how
 * often it used one; a distributor also chooses which company coupons its own bills take.
 */
export function MyCoupons() {
  const r = usePortalCoupons()
  const can = usePortalCan()
  const openTransfers = can('buying.view') || can('selling.view') || can('stock.view')
  if (r.error) return <ErrorState error={r.error} onRetry={() => r.refetch()} />
  if (!r.data) return <SkeletonRows />
  const v = r.data
  const list = v.coupons.slice().sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.to.localeCompare(b.to))
  return (
    <div className="grid gap-4">
      {v.toAgree && <ForMyDealers list={v.toAgree} />}
      {v.reimbursements && v.reimbursements.items.length > 0 && <OwedToMe r={v.reimbursements} />}
      {v.offers.length > 0 && <BuyWithPoints offers={v.offers} points={v.points} />}
      <Panel title="Your coupons">
        {list.length ? (
          <>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {list.map((c) => {
                const [label, tone] = COUPON_STATE[c.state]
                const live = c.state === 'active' && !c.lockedTo
                return (
                  <li key={c.id} className={`flex flex-col rounded-panel border border-card-line bg-surface p-3 shadow-panel ${live ? '' : 'opacity-75'}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <TicketPercent className="h-4 w-4 text-accent" aria-hidden />
                      <b className="font-mono text-[14px] tracking-wide">{c.code}</b>
                      <Badge tone={tone}>{label}</Badge>
                      {c.lockedTo && <Badge><Lock className="h-3 w-3" /> {c.lockedTo}</Badge>}
                    </div>
                    <p className="mt-1 text-[14px] font-extrabold text-accent">{c.offer}</p>
                    <p className="text-[13px] font-semibold">{c.name}</p>
                    {c.description && <p className="text-[12.5px] text-dim">{c.description}</p>}
                    <p className="mt-1 text-xs text-dim">
                      On {c.on}
                      {c.minValue ? ` · purchases of ${money(c.minValue)}+ before GST` : ''}
                      {c.minQty > 1 ? ` · ${c.minQty}+ units` : ''}
                      {c.firstOnly ? ' · your first purchase from a seller' : ''}
                    </p>
                    {PURCHASES_RULE[c.purchases] && <p className="text-xs text-dim">{PURCHASES_RULE[c.purchases]}</p>}
                    <p className="text-xs text-dim">{whereText(c)}</p>
                    {boughtText(c) && <p className="text-xs font-semibold text-dim">{boughtText(c)}</p>}
                    <p className="mt-auto pt-1 text-xs text-faint">
                      {c.lockedTo ? `For ${c.lockedTo} members and above · ` : ''}
                      {c.state === 'upcoming' ? `From ${fmtDate(c.from)} to ${fmtDate(c.to)}` : `Until ${fmtDate(c.to)}`}
                      {c.limitPerPartner ? ` · used ${c.usedByMe} of ${c.limitPerPartner}` : c.usedByMe ? ` · used ${c.usedByMe} time${c.usedByMe === 1 ? '' : 's'}` : ''}
                    </p>
                  </li>
                )
              })}
            </ul>
            <p className="mt-3 text-xs text-dim">Pick a coupon on your order, or give its code to your supplier when it bills you. Its discount comes off the bill's value before GST.</p>
          </>
        ) : <Empty title="No coupons for you now">When the company offers you a coupon, it shows here.</Empty>}
      </Panel>
      {v.uses.length > 0 && (
        <Panel title="Coupons you used">
          <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
            {v.uses.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <span className="min-w-0">
                  <b className="font-mono">{u.code}</b> on{' '}
                  {openTransfers ? <Link to={`/portal/buying/${u.transferId}`} className="font-bold text-accent">{u.number}</Link> : <b>{u.number}</b>}
                  <span className="text-dim"> from {u.seller}</span>
                  <span className="block text-xs text-faint">{fmtDate(u.at)}</span>
                </span>
                <span className="flex items-center gap-2">
                  {u.state === 'given_back' && <Badge>Bill cancelled</Badge>}
                  <b className={u.state === 'given_back' ? 'tabular-nums text-faint line-through' : 'tabular-nums text-ok'}>{money(u.discount)} off</b>
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  )
}

/** A distributor: the company's coupons its dealers can use on its bills, once it agrees (and until it withdraws). */
function ForMyDealers({ list }: { list: NonNullable<PortalCoupons['toAgree']> }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const m = useMutation({
    mutationFn: ({ id, yes }: { id: string; yes: boolean }) => post<{ code: string; agreed: boolean }>(`/portal/rewards/coupons/${id}/${yes ? 'agree' : 'withdraw'}`),
    onSuccess: (x) => { toast.success(x.agreed ? `Your bills take ${x.code} now` : `Your bills no longer take ${x.code}`); qc.invalidateQueries({ queryKey: ['portal', 'rewards', 'coupons'] }) },
    onError: fail,
  })
  return (
    <Panel title="Coupons for your dealers">
      <p className="mb-3 text-[13px] text-dim">The company's coupons your dealers can use when they buy from you. Their discount comes off your bill, so they apply only once you agree. Where the company pays part of one, each use is listed below as owed to you.</p>
      {list.length ? (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {list.map((c) => (
            <li key={c.id} className="flex flex-wrap items-start gap-3 px-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="font-mono text-[14px] tracking-wide">{c.code}</b>
                  <span className="text-[13.5px] font-semibold">{c.name}</span>
                  <Badge tone="accent">{c.offer}</Badge>
                  {c.agreed && <Badge tone="ok"><Check className="h-3 w-3" /> Agreed{c.agreedAt ? ` ${fmtDate(c.agreedAt)}` : ''}</Badge>}
                </div>
                {c.description && <p className="mt-0.5 text-[13px] text-dim">{c.description}</p>}
                <p className="mt-0.5 text-xs text-faint">On {c.on} · {c.who === 'dealers_of' ? 'Your dealers' : COUPON_WHO[c.who]} · {fmtDate(c.from)} to {fmtDate(c.to)}</p>
                <p className="text-xs font-semibold text-dim">{paysText(c)}{c.pointsCost ? ' · your dealers buy it with their points' : ''}</p>
              </div>
              <Can perm="rewards.manage">{c.agreed ? (
                <Button size="sm" variant="ghost" loading={m.isPending && m.variables?.id === c.id} onClick={async () => { if ((await confirm({ title: `Withdraw from ${c.code}?`, body: 'Your new bills will not take it. Bills that have it keep their discount.', confirm: 'Withdraw', danger: true })).ok) m.mutate({ id: c.id, yes: false }) }}>
                  Withdraw
                </Button>
              ) : (
                <Button size="sm" loading={m.isPending && m.variables?.id === c.id} onClick={() => m.mutate({ id: c.id, yes: true })}>
                  <Check className="h-4 w-4" /> Agree
                </Button>
              )}</Can>
            </li>
          ))}
        </ul>
      ) : <p className="text-[13px] text-dim">No company coupon is open to your dealers now.</p>}
    </Panel>
  )
}

/** The coupons a partner can buy with its points (the offers), with why one cannot be bought now. */
function BuyWithPoints({ offers, points }: { offers: PortalOffer[]; points: PortalCoupons['points'] }) {
  const qc = useQueryClient()
  const confirm = useConfirm()
  const m = useMutation({
    mutationFn: (o: PortalOffer) => post<{ id: string; code: string; to: string; points: number }>(`/portal/rewards/coupons/${o.id}/claim`),
    onSuccess: (x) => { toast.success(`Your coupon ${x.code} is ready: use it by ${fmtDate(x.to)}`) },
    onError: fail,
    // The coupons and the points on this page change together.
    onSettled: () => qc.invalidateQueries({ queryKey: ['portal', 'rewards'] }),
  })
  const why = (o: PortalOffer) => {
    const short = o.pointsCost - points.available
    return points.frozen ? 'Your rewards are frozen by the company' : !points.enabled ? 'The rewards programme is paused' : o.blocked || (short > 0 ? `You need ${pts(short)} more points` : null)
  }
  const buy = async (o: PortalOffer) => {
    const ok = await confirm({ title: `Use ${pts(o.pointsCost)} points for a coupon?`, body: `${o.offer}. You get your own code, to use once within ${o.claimDays} days. If you do not use it in time, the points are not given back.`, confirm: 'Get coupon' })
    if (ok.ok) m.mutate(o)
  }
  return (
    <Panel title="Coupons you can buy with points">
      <p className="mb-3 text-[13px] text-dim">You have <b className="tabular-nums">{pts(points.available)}</b> points available. Points used for a coupon are not given back if it ends unused.</p>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="coupon-offers">
        {offers.map((o) => {
          const blocked = why(o)
          return (
            <li key={o.id} className="flex flex-col rounded-panel border border-card-line bg-surface p-3 shadow-panel">
              <div className="flex flex-wrap items-center gap-2">
                <TicketPercent className="h-4 w-4 text-accent" aria-hidden />
                <b className="text-[14px]">{o.name}</b>
                <Badge tone="accent">{pts(o.pointsCost)} points</Badge>
              </div>
              <p className="mt-1 text-[14px] font-extrabold text-accent">{o.offer}</p>
              {o.description && <p className="text-[12.5px] text-dim">{o.description}</p>}
              <p className="mt-1 text-xs text-dim">
                On {o.on}
                {o.minValue ? ` · purchases of ${money(o.minValue)}+ before GST` : ''}
                {o.minQty > 1 ? ` · ${o.minQty}+ units` : ''}
                {o.firstOnly ? ' · your first purchase from a seller' : ''}
              </p>
              {PURCHASES_RULE[o.purchases] && <p className="text-xs text-dim">{PURCHASES_RULE[o.purchases]}</p>}
              <p className="text-xs text-dim">
                {[o.withCompany && 'from the company', o.withDistributor && `from ${o.withDistributor}`].filter(Boolean).length
                  ? `Buying ${[o.withCompany && 'from the company', o.withDistributor && `from ${o.withDistributor}`].filter(Boolean).join(' or ')}`
                  : 'Not with your suppliers now'}
              </p>
              <p className="mt-auto pt-1 text-xs text-faint">
                Use it within {o.claimDays} days of getting it · on offer until {fmtDate(o.to)}
                {o.left !== null ? ` · ${pts(o.left)} left` : ''}
                {o.limitPerPartner ? ` · you bought ${o.bought} of ${o.limitPerPartner}` : ''}
              </p>
              <Can perm="rewards.manage"><Button className="mt-2 self-start" size="sm" disabled={!!blocked || m.isPending} loading={m.isPending && m.variables?.id === o.id} onClick={() => void buy(o)}>
                Get for {pts(o.pointsCost)} points
              </Button></Can>
              {blocked && <p className="mt-1 text-xs font-semibold text-warn">{blocked}</p>}
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

/** A distributor: what the company owes it for the coupons the company funds, used on its sales. */
function OwedToMe({ r }: { r: NonNullable<PortalCoupons['reimbursements']> }) {
  const can = usePortalCan()
  const openTransfers = can('buying.view') || can('selling.view') || can('stock.view')
  const label = { due: 'To be paid to you', waiting: 'Waiting for dispatch', settled: REIMBURSEMENT_STATE.settled[0], cancelled: REIMBURSEMENT_STATE.cancelled[0] }
  return (
    <Panel title="What the company owes you for coupons">
      <dl className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]" data-testid="owed-totals">
        <div className="flex gap-1.5"><dt className="text-dim">To be paid to you</dt><dd className="font-bold tabular-nums">{money(r.totals.toPay)}</dd></div>
        <div className="flex gap-1.5"><dt className="text-dim">Waiting for dispatch</dt><dd className="font-bold tabular-nums">{money(r.totals.waiting)}</dd></div>
        <div className="flex gap-1.5"><dt className="text-dim">Settled</dt><dd className="font-bold tabular-nums">{money(r.totals.settled)}</dd></div>
        {r.totals.recover > 0 && <div className="flex gap-1.5"><dt className="text-warn">Settled but no longer owed</dt><dd className="font-bold tabular-nums text-warn">{money(r.totals.recover)}</dd></div>}
      </dl>
      <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
        {r.items.map((x) => (
          <li key={x.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2.5">
            <span className="min-w-0 flex-1 basis-56">
              {openTransfers ? <Link to={`/portal/selling/${x.transferId}`} className="font-bold text-accent">{x.number}</Link> : <b>{x.number}</b>}
              <span className="text-dim"> to {x.dealer.name}</span> <span className="font-mono">{x.code}</span>
              <span className="block text-xs text-faint">
                {fmtDate(x.at)} · discount {money(x.discount)} · the company pays {x.share}%{x.returned > 0 ? ` · ${money(x.returned)} taken off for returns` : ''}
              </span>
              {x.settled && <span className="block break-words text-xs text-faint">Settled {fmtDate(x.settled.at)} by {SETTLE_METHOD[x.settled.method].toLowerCase()} {x.settled.reference}{x.settled.note ? `. ${x.settled.note}` : ''}</span>}
              {x.over > 0 && <span className="block text-xs font-semibold text-warn">{money(x.over)} of what was settled is no longer owed (goods came back).</span>}
            </span>
            <span className="flex items-center gap-2">
              <Badge tone={REIMBURSEMENT_STATE[x.state][1]}>{label[x.state]}</Badge>
              <b className={x.state === 'cancelled' ? 'tabular-nums text-faint line-through' : 'tabular-nums'}>{money(x.settled ? x.settled.amount : x.state === 'cancelled' ? x.owed : x.amount)}</b>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-dim">The company records here when it issues a credit note or pays you. Nothing is taken off your bills by itself.</p>
    </Panel>
  )
}

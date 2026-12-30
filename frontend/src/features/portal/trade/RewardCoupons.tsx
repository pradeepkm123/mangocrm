import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Check, Lock, TicketPercent } from 'lucide-react'
import { get, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { COUPON_STATE, COUPON_WHO, type PortalCoupon, type PortalCoupons } from '@/features/rewards/types'
import { money } from '../ui'

const fail = (e: unknown) => toast.error((e as Error).message)
const ORDER: Record<PortalCoupon['state'], number> = { active: 0, upcoming: 1, used: 2, used_up: 3, ended: 4, stopped: 5 }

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
  if (r.error) return <ErrorState error={r.error} onRetry={() => r.refetch()} />
  if (!r.data) return <SkeletonRows />
  const v = r.data
  const list = v.coupons.slice().sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.to.localeCompare(b.to))
  return (
    <div className="grid gap-4">
      {v.toAgree && <ForMyDealers list={v.toAgree} />}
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
                    <p className="text-xs text-dim">{whereText(c)}</p>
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
                  <Link to={`/portal/buying/${u.transferId}`} className="font-bold text-accent">{u.number}</Link>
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
      <p className="mb-3 text-[13px] text-dim">The company's coupons your dealers can use when they buy from you. Their discount comes off your bill, so they apply only once you agree.</p>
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
              </div>
              {c.agreed ? (
                <Button size="sm" variant="ghost" loading={m.isPending && m.variables?.id === c.id} onClick={async () => { if ((await confirm({ title: `Withdraw from ${c.code}?`, body: 'Your new bills will not take it. Bills that have it keep their discount.', confirm: 'Withdraw', danger: true })).ok) m.mutate({ id: c.id, yes: false }) }}>
                  Withdraw
                </Button>
              ) : (
                <Button size="sm" loading={m.isPending && m.variables?.id === c.id} onClick={() => m.mutate({ id: c.id, yes: true })}>
                  <Check className="h-4 w-4" /> Agree
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="text-[13px] text-dim">No company coupon is open to your dealers now.</p>}
    </Panel>
  )
}

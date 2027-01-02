import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Ledger, TierProgress } from '@/features/rewards/ledger'
import { pts, tierAmount, type Entry, type PortalRewards } from '@/features/rewards/types'
import { Tile, usePage, useTab, type List } from '../ui'
import { CoinControls, CoinShower, CountUp } from '../coins'
import { coinCount, useCoinOpening } from '../useCoins'
import { GiftShop, MyGiftOrders } from './RewardGifts'
import { MyCoupons } from './RewardCoupons'
import { MyTargets } from './RewardTargets'

const LIMIT = 20
const TABS = ['points', 'gifts', 'orders', 'coupons', 'targets', 'membership'] as const
const TAB_LABEL: Record<(typeof TABS)[number], string> = { points: 'Points History', gifts: 'Gift Catalogue', orders: 'My Redemptions', coupons: 'My Coupons', targets: 'My Targets', membership: 'My Membership' }

/**
 * The partner's rewards (docs/CHANNEL_NETWORK_PLAN.md phase F): its tier badge and how far to the next,
 * points it can use and points still waiting for payment (and those expiring soon), whether the company
 * has frozen them; then tabs: every points line with the products, serial numbers and campaigns behind it
 * (and the campaigns open now), the gifts it can ask for, its gift requests (and the gifts the company sends
 * it), its coupons, sales targets and membership (benefits and tiers).
 */
export function TradeRewards() {
  const { page, setPage } = usePage()
  const [tab, setTab] = useTab(TABS, 'points')
  const r = useQuery({ queryKey: ['portal', 'rewards'], queryFn: () => get<PortalRewards>('/portal/rewards') })
  const ledger = useQuery({
    queryKey: ['portal', 'rewards', 'ledger', page],
    queryFn: () => get<List<Entry>>(`/portal/rewards/ledger${qs({ page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  const v = r.data
  // Opening the page with points on it: coins fall and ring, the Available tile glows and counts up (portal/coins.tsx).
  const coins = coinCount(v?.available ?? 0)
  const open = useCoinOpening(!!v && (v.enabled || v.earned > 0 || v.waiting > 0 || v.available > 0), coins)
  const title = { kicker: 'Partner portal', title: 'Rewards', subtitle: 'Points on what you buy in the network. Use them on gifts once they are available.' }
  const header = <PageHeader {...title} />
  if (r.error) return <div className="page-in">{header}<ErrorState error={r.error} onRetry={() => r.refetch()} /></div>
  if (!v) return <div className="page-in">{header}<SkeletonRows /></div>
  // Coupons work without the points programme: they show even before it starts.
  if (!v.enabled && !v.earned && !v.waiting && !v.available && !v.frozen)
    return <div className="page-in">{header}<Empty title="No points programme yet">The company has not started a points programme. When it does, your points show here.</Empty><div className="mt-4"><MyCoupons /></div></div>
  return (
    <div className="page-in">
      <div className="relative">
        <PageHeader {...title} actions={<CoinControls soundOn={open.soundOn} replay={open.replay} toggle={open.toggle} />} />
        {!v.enabled && <p className="mb-4 rounded-2xl bg-warn-d px-4 py-3 text-[13px] text-warn">The rewards programme is paused: new purchases give no points and gifts cannot be asked for now. Your points stay.</p>}
        {v.frozen && (
          <p role="status" className="mb-4 rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn" data-testid="rewards-frozen">
            <b>Your rewards are frozen by the company.</b> {v.frozen.reason ? `Reason: ${v.frozen.reason.replace(/[.\s]+$/, '')}. ` : ''}You cannot ask for gifts or use points coupons until it unfreezes them. Points you earn are still recorded.
          </p>
        )}
        <Panel className="mb-4">
          <p className="mb-2" data-testid="tier-badge"><Badge tone="accent">{v.badge.label}</Badge></p>
          <TierProgress s={v} basis={v.tierBasis} />
        </Panel>
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div key={open.run} className="coin-glow rounded-panel [&>*]:h-full">
            <Tile label="Available" value={<CountUp to={v.available} />} tone="ok" sub="Points you can use" />
          </div>
          <Tile label="Waiting" value={pts(v.waiting)} sub={v.earnWhen === 'paid' ? 'They count when the bill is paid' : 'Held after a payment was not accepted'} />
          <Tile label="Reserved" value={pts(v.reserved)} sub="For gifts you asked for" />
          <Tile label="Earned in all" value={pts(v.earned)} sub={`${pts(v.redeemed)} used · ${pts(v.takenBack)} taken back${v.expired > 0 ? ` · ${pts(v.expired)} expired` : ''}`} />
        </div>
        {v.expiring?.on && (
          <p className={cn('mb-4 rounded-2xl px-4 py-3 text-[13px]', v.expiring.soon > 0 ? 'bg-warn-d text-warn' : 'bg-s2/60 text-dim')} data-testid="expiring-soon">
            {v.expiring.soon > 0 ? <b>{pts(v.expiring.soon)} points expire in the next {v.expiring.soonDays} days. </b> : null}
            {v.expiring.next ? `Use ${pts(v.expiring.next.points)} points by ${fmtDate(v.expiring.next.day)}, or they lapse. ` : ''}
            Points expire {v.expiring.months} months after they are counted, the oldest first.
          </p>
        )}
        <CoinShower run={open.run} coins={coins} />
      </div>
      <Segmented label="Rewards" className="mb-4" value={tab} onChange={setTab} options={TABS.map((t) => ({ value: t, label: TAB_LABEL[t] }))} />
      {tab === 'gifts' && <GiftShop frozen={!!v.frozen} onAsked={() => setTab('orders')} />}
      {tab === 'orders' && <MyGiftOrders />}
      {tab === 'coupons' && <MyCoupons />}
      {tab === 'targets' && <MyTargets />}
      {tab === 'membership' && (
        <Panel title="My membership">
          <p className="text-[13px]"><b>{v.tier.name}</b>{v.tier.multiplier > 1 ? <span className="text-accent"> · ×{v.tier.multiplier} points</span> : null}</p>
          {v.tier.benefits.length > 0
            ? <ul className="mt-2 list-inside list-disc text-[13px] text-dim">{v.tier.benefits.map((b) => <li key={b}>{b}</li>)}</ul>
            : <p className="mt-2 text-[13px] text-dim">No benefits are listed for your tier.</p>}
          <ul className="mt-4 grid gap-1 text-[12.5px]">
            {v.tiers.map((t) => (
              <li key={t.key} className={cn('flex justify-between gap-2 rounded-lg px-2.5 py-1.5', t.key === v.tier.key ? 'bg-tint font-bold text-accent' : 'text-dim')}>
                <span>{t.name}{t.multiplier > 1 ? ` · ×${t.multiplier} points` : ''}</span>
                <span className="tabular-nums">from {tierAmount(v.unit, t.min)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {tab === 'points' && (
        <>
          <Panel title="Campaigns for you" className="mb-4">
              {v.campaigns.length ? (
                <ul className="grid gap-2">
                  {v.campaigns.map((c) => (
                    <li key={c.id} className="rounded-xl bg-s2/60 px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <b className="text-[13.5px]">{c.name}</b>
                        <Badge tone="accent">{c.kind === 'multiplier' ? `×${c.multiplier} points` : `+${pts(c.points)} a unit`}</Badge>
                      </div>
                      {c.description && <p className="mt-0.5 text-[13px] text-dim">{c.description}</p>}
                      <p className="mt-0.5 text-xs text-faint">
                        On {c.on}{c.serialOnly ? ', serial-numbered units' : ''}{c.minQty > 1 ? `, ${c.minQty}+ units a line` : ''} · {fmtDate(c.from)} to {fmtDate(c.to)}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-[13px] text-dim">No campaign is running for you now.</p>}
              {v.waitingSales.length > 0 && (
                <div className="mt-4">
                  <p className="mb-1.5 text-[13px] font-bold">Waiting for payment</p>
                  <ul className="divide-y divide-line rounded-xl border border-line text-[13px]">
                    {v.waitingSales.map((w) => (
                      <li key={w.number} className="flex justify-between gap-2 px-3 py-2">
                        <span><b>{w.number}</b> <span className="text-xs text-faint">since {fmtDate(w.since)}</span></span>
                        <span className="tabular-nums">{pts(w.points)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
          </Panel>
          <Panel title="Points history">
            {ledger.error ? <ErrorState error={ledger.error} onRetry={() => ledger.refetch()} /> : !ledger.data ? <SkeletonRows /> : ledger.data.items.length ? (
              <>
                <Ledger items={ledger.data.items} />
                <Pagination page={page} pages={Math.max(1, Math.ceil(ledger.data.total / LIMIT))} total={ledger.data.total} onPage={setPage} />
              </>
            ) : <p className="text-[13px] text-dim">No points yet. Purchases give points when they are dispatched to you.</p>}
          </Panel>
        </>
      )}
    </div>
  )
}

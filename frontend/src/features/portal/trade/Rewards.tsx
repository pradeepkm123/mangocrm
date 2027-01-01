import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { cn, fmtDate } from '@/lib/utils'
import { Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Ledger, TierProgress } from '@/features/rewards/ledger'
import { pts, type Entry, type PortalRewards } from '@/features/rewards/types'
import { Tile, usePage, useTab, type List } from '../ui'
import { CoinControls, CoinShower, CountUp } from '../coins'
import { coinCount, useCoinOpening } from '../useCoins'
import { GiftShop, MyGiftOrders } from './RewardGifts'
import { MyCoupons } from './RewardCoupons'
import { MyTargets } from './RewardTargets'

const LIMIT = 20
const TABS = ['points', 'gifts', 'orders', 'coupons', 'targets'] as const

/**
 * The partner's rewards (docs/CHANNEL_NETWORK_PLAN.md phase F): points it can use and points still
 * waiting for payment, its tier and how far to the next, the campaigns open to it now, and every
 * points line with the products, serial numbers and campaigns behind it; the gifts it can ask for
 * with its points, and its gift orders (and the gifts the company sends it); its coupons and sales targets.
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
  if (!v.enabled && !v.earned && !v.waiting && !v.available)
    return <div className="page-in">{header}<Empty title="No points programme yet">The company has not started a points programme. When it does, your points show here.</Empty><div className="mt-4"><MyCoupons /></div></div>
  return (
    <div className="page-in">
      <div className="relative">
        <PageHeader {...title} actions={<CoinControls soundOn={open.soundOn} replay={open.replay} toggle={open.toggle} />} />
        {!v.enabled && <p className="mb-4 rounded-2xl bg-warn-d px-4 py-3 text-[13px] text-warn">The rewards programme is paused: new purchases give no points and gifts cannot be asked for now. Your points stay.</p>}
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div key={open.run} className="coin-glow rounded-panel [&>*]:h-full">
            <Tile label="Available" value={<CountUp to={v.available} />} tone="ok" sub="Points you can use" />
          </div>
          <Tile label="Waiting" value={pts(v.waiting)} sub={v.earnWhen === 'paid' ? 'They count when the bill is paid' : 'Held after a payment was not accepted'} />
          <Tile label="Reserved" value={pts(v.reserved)} sub="For gifts you asked for" />
          <Tile label="Earned in all" value={pts(v.earned)} sub={`${pts(v.redeemed)} used · ${pts(v.takenBack)} taken back`} />
        </div>
        <CoinShower run={open.run} coins={coins} />
      </div>
      <Segmented label="Rewards" className="mb-4" value={tab} onChange={setTab} options={[{ value: 'points', label: 'Points' }, { value: 'gifts', label: 'Gifts' }, { value: 'orders', label: 'My gift orders' }, { value: 'coupons', label: 'Coupons' }, { value: 'targets', label: 'Targets' }]} />
      {tab === 'gifts' && <GiftShop onAsked={() => setTab('orders')} />}
      {tab === 'orders' && <MyGiftOrders />}
      {tab === 'coupons' && <MyCoupons />}
      {tab === 'targets' && <MyTargets />}
      {tab === 'points' && (
        <>
          <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Panel title="Your tier">
              <TierProgress s={v} basis={v.tierBasis} />
              {v.tier.benefits.length > 0 && <ul className="mt-3 list-inside list-disc text-[13px] text-dim">{v.tier.benefits.map((b) => <li key={b}>{b}</li>)}</ul>}
              <ul className="mt-4 grid gap-1 text-[12.5px]">
                {v.tiers.map((t) => (
                  <li key={t.key} className={cn('flex justify-between gap-2 rounded-lg px-2.5 py-1.5', t.key === v.tier.key ? 'bg-tint font-bold text-accent' : 'text-dim')}>
                    <span>{t.name}{t.multiplier > 1 ? ` · ×${t.multiplier} points` : ''}</span>
                    <span className="tabular-nums">from {pts(t.min)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
            <Panel title="Campaigns for you">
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
          </div>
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

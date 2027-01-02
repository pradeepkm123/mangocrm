import { useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { Field, Input } from '@/components/ui/form'
import { Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Ledger } from './ledger'
import OverviewChart from './OverviewChart'
import { todayIst } from './kit'
import { pts, type Entry, type Overview } from './types'

/**
 * The programme at a glance: the headline tiles (partners, points outstanding, points redeemed, coupons
 * running, gift requests waiting), points issued and redeemed month by month, points issued and taken away
 * in a period (this month unless chosen), what partners hold now, how many members are in each tier, and
 * the latest ledger lines.
 */
export default function OverviewTab() {
  const today = todayIst()
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`)
  const [to, setTo] = useState(today)
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to
  const o = useQuery({ queryKey: ['rewards', 'overview', from, to], queryFn: () => get<Overview>(`/rewards/overview${qs({ from, to })}`), enabled: valid, placeholderData: keepPreviousData })
  const latest = useQuery({ queryKey: ['rewards', 'ledger', 'latest'], queryFn: () => get<{ items: Entry[] }>('/rewards/ledger?limit=8') })
  if (o.error) return <ErrorState error={o.error} onRetry={() => o.refetch()} />
  const v = o.data
  const most = Math.max(1, ...(v?.tiers || []).map((t) => t.members))
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6" data-testid="rewards-tiles">
        {!v ? Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-[112px] animate-pulse rounded-2xl bg-s2" aria-hidden />) : (
          <>
            <Tile label="Total distributors" value={v.partners.distributors.total} hint={`${v.partners.distributors.active} active · ${v.partners.distributors.withPoints} with points`} to="/rewards?tab=points" />
            <Tile label="Total dealers" value={v.partners.dealers.total} hint={`${v.partners.dealers.active} active · ${v.partners.dealers.withPoints} with points`} to="/rewards?tab=points" />
            <Tile label="Outstanding points" value={v.now.outstanding} hint={`${pts(v.now.available)} available · ${pts(v.now.waiting)} waiting · ${pts(v.now.reserved)} reserved`} to="/rewards?tab=points" />
            <Tile label="Redeemed points" value={v.allTime.redeemed} hint={`All time · ${pts(v.period.redeemed)} in the period chosen below`} to="/rewards?tab=transactions" />
            <Tile label="Active coupons" value={v.coupons.active} hint="Running today and not used up" to="/rewards?tab=coupons" />
            <Tile label="Pending gift requests" value={v.gifts.requests + v.gifts.direct} hint={`${v.gifts.requests} redemption${v.gifts.requests === 1 ? '' : 's'} · ${v.gifts.direct} direct · ${v.gifts.toDispatch} to dispatch`} to="/rewards?tab=orders" />
          </>
        )}
      </div>
      <OverviewChart />
      <Panel
        title="In the period"
        actions={
          <div className="flex flex-wrap items-end gap-2">
            <Field label="From" className="w-40"><Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="To" className="w-40"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        }
      >
        {!valid && <p className="mb-3 text-xs text-bad">Choose a start date on or before the end date.</p>}
        {!v ? <SkeletonRows /> : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Figure label="Points issued" value={v.period.issued} hint={`${pts(v.period.earned)} on sales · ${pts(v.period.added)} by hand${v.period.targets ? ` · ${pts(v.period.targets)} targets` : ''}`} />
            <Figure label="Taken back" value={v.period.takenBack + v.period.taken} hint={`${pts(v.period.takenBack)} on returns and cancelled invoices · ${pts(v.period.taken)} by hand`} />
            <Figure label="Held: unpaid again" value={v.period.held} hint="A payment was rejected after the points counted" />
            <Figure label="Redeemed" value={v.period.redeemed} hint="Spent on gifts and coupons, with requests still waiting" />
          </div>
        )}
      </Panel>
      {v && v.gifts.requests + v.gifts.direct + v.gifts.toDispatch > 0 && (
        <Link to="/rewards?tab=orders" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn hover:brightness-95">
          <b>Gift orders waiting on you</b>
          <span>{v.gifts.requests} request{v.gifts.requests === 1 ? '' : 's'} to decide</span>
          <span>{v.gifts.direct} direct gift{v.gifts.direct === 1 ? '' : 's'} to approve</span>
          <span>{v.gifts.toDispatch} to dispatch</span>
        </Link>
      )}
      {v && v.targets.open + v.targets.reached + v.targets.missed > 0 && (
        <Link to="/rewards?tab=targets" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-line bg-surface px-4 py-3 text-[13px] hover:bg-hover">
          <b>Sales targets</b>
          <span className="text-dim">{v.targets.open} open now</span>
          <span className="text-dim">{v.targets.reached} reached and {v.targets.missed} missed, ending in the period</span>
        </Link>
      )}
      {v && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Panel title="Now">
            <div className="grid grid-cols-2 gap-3">
              <Figure label="Points available" value={v.now.available} hint="Partners can spend these" />
              <Figure label={v.earnWhen === 'paid' ? 'Waiting for payment' : 'Waiting'} value={v.now.waiting} hint={v.earnWhen === 'paid' ? 'They count when the sale is fully paid' : 'Not counted yet'} />
              <Figure label="Reserved" value={v.now.reserved} hint="For gift requests not yet decided" />
              <Figure label="Members earning" value={v.now.members} hint="Partners with points" />
            </div>
          </Panel>
          <Panel title="Members by tier" actions={<Link to="/rewards?tab=tiers" className="text-xs font-bold text-accent hover:underline">Membership tiers</Link>}>
            <ul className="grid gap-2.5">
              {v.tiers.map((t) => (
                <li key={t.key}>
                  <div className="flex items-baseline justify-between gap-2 text-[13px]">
                    <b>{t.name}</b>
                    <b className="tabular-nums">{t.members.toLocaleString('en-IN')}</b>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-s2" aria-hidden>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${(t.members / most) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      )}
      <Panel title="Latest points" actions={<Link to="/rewards?tab=transactions" className="text-xs font-bold text-accent hover:underline">All transactions</Link>}>
        {latest.error ? <ErrorState error={latest.error} onRetry={() => latest.refetch()} /> : !latest.data ? <SkeletonRows /> : latest.data.items.length ? <Ledger items={latest.data.items} staff /> : (
          <Empty title="No points yet">Points appear here when a sale to a distributor or dealer is dispatched while the programme is on.</Empty>
        )}
      </Panel>
    </div>
  )
}

/** A headline tile: a whole number with what it is made of, and where to see more. */
function Tile({ label, value, hint, to }: { label: string; value: number; hint: string; to: string }) {
  return (
    <Link to={to} className="block min-w-0 rounded-2xl border border-line/80 bg-surface px-4 py-3 transition hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
      <small className="block truncate text-[12px] font-bold text-dim">{label}</small>
      <b className="mt-1 block text-[26px] font-extrabold leading-none tracking-tight tabular-nums" data-testid="rewards-tile-value">{pts(value)}</b>
      <span className="mt-1.5 block text-[11.5px] leading-snug text-faint">{hint}</span>
    </Link>
  )
}

function Figure({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line/80 bg-surface px-4 py-3">
      <small className="block truncate text-[12px] font-bold text-dim">{label}</small>
      <b className="mt-1 block text-[22px] font-extrabold leading-none tracking-tight tabular-nums">{pts(value)}</b>
      <span className="mt-1.5 block text-[11.5px] leading-snug text-faint">{hint}</span>
    </div>
  )
}

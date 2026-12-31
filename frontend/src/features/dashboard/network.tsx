import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { BadgeCheck, Boxes, Gift, CalendarClock, HeartHandshake, IndianRupee, Megaphone, MessageSquareReply, Network, Send, ShieldAlert, ShoppingCart, Store, Truck, Users } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { inr, inrShort } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { allowed } from '@/components/layout/nav'
import { ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { TrendLines } from '@/components/charts'
import { Kpi } from './kpi'

/** GET /partners/dashboard (CHANNEL_NETWORK_PLAN phase D): each part only with its page's permission. */
type Network = {
  range: { from: string; to: string; key: string }
  allBranches: boolean
  partners?: {
    vendors?: { active: number; disabled: number; added: number }
    distributors?: { active: number; disabled: number; added: number }
    dealers?: { active: number; disabled: number; added: number; withoutDistributor: number; addedByDistributors: number }
  }
  sales?: {
    toNetwork: { amount: number; n: number; distributors: { v: number; n: number }; dealers: { v: number; n: number } }
    distributorsToDealers: { amount: number; n: number }
    retail: { amount: number; n: number; units: number }
    /** returns: returns asked for; shortages: goods reported missing at a receipt (J3). Both decided on Partners › Returns. */
    waiting: { orders: number; returns: number; shortages: number; toDispatch: number; onTheWay: number }
  }
  receivables?: { total: number; distributors: number; dealers: number; overdue: number; overdueInvoices: number; dealersOweDistributors: number; dealersOverdueToDistributors: number }
  purchases?: { billed: number; bills: number; payable: number; overdue: number; overdueBills: number; openOrders: { n: number; amount: number; waitingVendor: number; dispatched: number } }
  stock?: { company?: number; products?: number; distributors?: number; dealers?: number; inTransit?: number; onHold?: number }
  claims?: { open: number; withUs: number; withDistributors: number; oldestDays: number | null; raised: number; closed: number }
  checks?: { waiting: number; flagged: number }
  gifts?: { requests: number; direct: number; toDispatch: number; onTheWay: number }
  trend?: { month: string; sales: number; purchases?: number }[]
}

type CrmOverview = {
  contacts: number
  promoYes: number
  groups: number
  campaignsThisMonth: number
  sentThisMonth: number
  byChannel: Partial<Record<'whatsapp' | 'sms' | 'email', { sent: number; delivered: number }>>
  repliesThisMonth: number
  followUps: { due: number; overdue: number }
}

const NETWORK_PERMS = ['customers.view', 'vendors.view', 'billing.view', 'purchases.view', 'inventory.view', 'warranty.view', 'payments.verify', 'rewards.view']
const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`
const monthLabel = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })

function Heading({ title, sub }: { title: string; sub: ReactNode }) {
  return (
    <div className="mb-4 mt-10">
      <h2 className="text-[22px] font-extrabold tracking-tight">{title}</h2>
      <p className="text-[13.5px] text-dim">{sub}</p>
    </div>
  )
}

/** A line in "Inside the network": what, how much, and the page it opens. */
function Row({ label, value, sub, to }: { label: string; value: ReactNode; sub?: ReactNode; to?: string }) {
  const body = (
    <>
      <span className="min-w-0">
        <span className="block text-[13px] font-semibold">{label}</span>
        {sub && <span className="block text-xs text-faint">{sub}</span>}
      </span>
      <span className="shrink-0 text-[15px] font-extrabold tabular-nums">{value}</span>
    </>
  )
  return (
    <li>
      {to ? <Link to={to} className="-mx-2 flex items-center justify-between gap-3 rounded-xl px-2 py-2 hover:bg-s2">{body}</Link> : <div className="flex items-center justify-between gap-3 py-2">{body}</div>}
    </li>
  )
}

/**
 * The Super Admin dashboard's partner network: vendors, distributors and dealers for the whole
 * company, in the dashboard's date range. Each figure opens its page, and shows only with that
 * page's permission (the API leaves out the rest).
 */
export function NetworkFigures({ params, rangeLabel }: { params: Record<string, string>; rangeLabel: string }) {
  const profile = useAuth((s) => s.profile)
  const show = allowed(profile, { perm: NETWORK_PERMS, feature: 'billing' })
  const { data: d, error, refetch } = useQuery({ queryKey: ['dashboard', 'network', params], queryFn: () => get<Network>(`/partners/dashboard${qs(params)}`), enabled: show, refetchInterval: 120_000 })
  if (!show) return null
  const heading = <Heading title="Partner network" sub={`Vendors, distributors and dealers across the whole company · ${rangeLabel}`} />
  if (error) return <>{heading}<ErrorState error={error} onRetry={refetch} /></>
  if (!d) return <>{heading}<div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div></>
  if (!d.allBranches) {
    return (
      <>
        {heading}
        <Panel>
          {/* The branch switcher is the Super Admin's alone: anyone else is held to their branch (the API ignores a branch they send). */}
          {profile?.role.key === 'tenant_admin'
            ? <p className="text-[13px] text-dim">The partner network is the whole company’s: choose <b>All branches</b> in the branch switcher to see its figures.</p>
            : <p className="text-[13px] text-dim">The partner network is the whole company’s, so its figures are not shown for an account limited to one branch.</p>}
        </Panel>
      </>
    )
  }
  const { partners: p, sales: s, receivables: r, purchases: b, stock: st, claims: c, checks: k, gifts: g } = d
  const money = [
    s && <Kpi key="sold" icon={<Send className="h-5 w-5" />} tone="ok" label={`Sold to the network ${rangeLabel}`} value={inrShort(s.toNetwork.amount)} sub={`${n(s.toNetwork.n, 'sale')} · distributors ${inrShort(s.toNetwork.distributors.v)} · dealers ${inrShort(s.toNetwork.dealers.v)}`} to="/partners?view=sales" />,
    r && <Kpi key="owed" icon={<IndianRupee className="h-5 w-5" />} tone="warn" label="Partners owe us" value={inrShort(r.total)} sub={`${inr(r.overdue)} overdue · ${n(r.overdueInvoices, 'invoice')}`} to="/partners?view=network" />,
    b && <Kpi key="payable" icon={<Truck className="h-5 w-5" />} tone="bad" label="We owe vendors" value={inrShort(b.payable)} sub={`${inr(b.overdue)} overdue · ${n(b.overdueBills, 'bill')}`} to="/billing?tab=purchases" />,
    b && <Kpi key="bought" icon={<ShoppingCart className="h-5 w-5" />} label={`Purchases ${rangeLabel}`} value={inrShort(b.billed)} sub={`${n(b.bills, 'bill')} · ${n(b.openOrders.n, 'open order')}`} to="/billing?tab=buying&view=orders" />,
  ].filter(Boolean)
  const units = st ? (st.company || 0) + (st.distributors || 0) + (st.dealers || 0) : 0
  const counts = [
    p?.distributors && <Kpi key="dist" icon={<Network className="h-5 w-5" />} label="Distributors" value={p.distributors.active} sub={`${p.distributors.added} new ${rangeLabel}${p.distributors.disabled ? ` · ${p.distributors.disabled} switched off` : ''}`} to="/partners?view=network" />,
    p?.dealers && <Kpi key="dealers" icon={<Store className="h-5 w-5" />} label="Dealers" value={p.dealers.active} sub={`${p.dealers.withoutDistributor} without a distributor · ${p.dealers.addedByDistributors} added by distributors`} to="/partners?view=network" />,
    p?.vendors && <Kpi key="vendors" icon={<Users className="h-5 w-5" />} label="Vendors with a portal" value={p.vendors.active} sub={`${p.vendors.added} new ${rangeLabel}`} to="/partners?view=network" />,
    st && <Kpi key="stock" icon={<Boxes className="h-5 w-5" />} tone="info" label="Units in stock" value={units.toLocaleString('en-IN')} sub={[st.company !== undefined && `${st.company.toLocaleString('en-IN')} with us`, st.distributors !== undefined && `${st.distributors.toLocaleString('en-IN')} distributors`, st.dealers !== undefined && `${st.dealers.toLocaleString('en-IN')} dealers`, st.inTransit ? `${st.inTransit} on the way` : null].filter(Boolean).join(' · ')} to={st.company !== undefined ? '/billing?tab=inventory' : '/partners?view=network'} />,
    c && <Kpi key="claims" icon={<ShieldAlert className="h-5 w-5" />} tone={c.withUs ? 'warn' : 'accent'} label="Open warranty claims" value={c.open} sub={`${c.withUs} with us · ${c.withDistributors} with distributors${c.oldestDays !== null ? ` · oldest ${n(c.oldestDays, 'day')}` : ''}`} to="/partners?view=claims" />,
    k && <Kpi key="checks" icon={<BadgeCheck className="h-5 w-5" />} tone={k.flagged ? 'bad' : 'accent'} label="Payments to check" value={k.waiting + k.flagged} sub={`${k.flagged} flagged · ${k.waiting} waiting`} to="/billing?tab=checks" />,
    g && <Kpi key="gifts" icon={<Gift className="h-5 w-5" />} tone={g.requests + g.direct ? 'warn' : 'accent'} label="Gift requests waiting" value={g.requests + g.direct} sub={`${n(g.requests, 'redemption')} · ${n(g.direct, 'direct gift')} · ${g.toDispatch} to dispatch`} to="/rewards?tab=gifts" />,
  ].filter(Boolean)
  return (
    <>
      {heading}
      {money.length > 0 && <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Network money">{money}</div>}
      {counts.length > 0 && <div className={counts.length > 6 ? 'mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4' : 'mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6'} aria-label="Network counts">{counts}</div>}
      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {d.trend && (
          <Panel title="Sales and purchases · last 12 months" className="lg:col-span-2">
            <TrendLines
              data={d.trend.map((m) => ({ month: m.month, sales: m.sales, purchases: m.purchases ?? 0 }))}
              x="month"
              series={[{ key: 'sales', label: 'Sales (invoices less credit notes)', color: 'var(--series-1)' }, ...(d.trend[0]?.purchases !== undefined ? [{ key: 'purchases', label: 'Purchases (vendor bills)', color: 'var(--series-2)' }] : [])]}
              xLabel={monthLabel}
              format={inrShort}
              ariaLabel="Sales and purchases per month for the last 12 months"
              caption="Sales and purchases per month"
            />
          </Panel>
        )}
        {(s || r) && (
          <Panel title={`Inside the network · ${rangeLabel}`}>
            <ul className="divide-y divide-line">
              {s && <Row label="Distributors sold to dealers" value={inrShort(s.distributorsToDealers.amount)} sub={n(s.distributorsToDealers.n, 'sale')} to="/partners?view=sales" />}
              {s && <Row label="Dealers sold to customers" value={inrShort(s.retail.amount)} sub={`${n(s.retail.n, 'sale')} · ${n(s.retail.units, 'unit')}`} />}
              {r && <Row label="Dealers owe distributors" value={inrShort(r.dealersOweDistributors)} sub={`${inr(r.dealersOverdueToDistributors)} overdue`} to="/partners?view=network" />}
              {s && <Row label="Orders from partners waiting" value={s.waiting.orders} to="/partners?view=orders" />}
              {s && <Row label="Stock to dispatch" value={s.waiting.toDispatch} sub={`${s.waiting.onTheWay} on the way`} to="/partners?view=sales" />}
              {s && <Row label="Returns to decide" value={s.waiting.returns} to="/partners?view=returns&kind=return" />}
              {s && <Row label="Shortages to decide" value={s.waiting.shortages} sub="Reported missing when a shipment was received" to="/partners?view=returns&kind=shortage" />}
              {b && <Row label="Purchase orders open" value={inrShort(b.openOrders.amount)} sub={`${n(b.openOrders.n, 'order')} · ${b.openOrders.waitingVendor} waiting for the vendor · ${b.openOrders.dispatched} dispatched`} to="/billing?tab=buying&view=orders" />}
            </ul>
          </Panel>
        )}
      </div>
    </>
  )
}

/** Customer CRM this month (docs/CHANNEL_NETWORK_PLAN.md phase C): the customer list, campaigns, delivery and replies. */
export function CustomerCrmFigures() {
  const profile = useAuth((s) => s.profile)
  const show = allowed(profile, { perm: 'outreach.view', feature: 'whatsapp' })
  const { data: o, error, refetch } = useQuery({ queryKey: ['outreach', 'overview'], queryFn: () => get<CrmOverview>('/outreach/overview'), enabled: show, refetchInterval: 120_000 })
  if (!show) return null
  const heading = <Heading title="Customer CRM" sub="Customers across the network, campaigns and follow-ups · this month" />
  if (error) return <>{heading}<ErrorState error={error} onRetry={refetch} /></>
  if (!o) return <>{heading}<div className="grid grid-cols-2 gap-3 lg:grid-cols-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div></>
  const wa = o.byChannel.whatsapp
  return (
    <>
      {heading}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" aria-label="Customer CRM">
        <Kpi icon={<HeartHandshake className="h-5 w-5" />} label="Customers" value={o.contacts.toLocaleString('en-IN')} sub={`${o.promoYes.toLocaleString('en-IN')} agreed to offers`} to="/outreach" />
        <Kpi icon={<Megaphone className="h-5 w-5" />} label="Campaigns" value={o.campaignsThisMonth} sub={n(o.groups, 'saved group')} to="/outreach?tab=campaigns" />
        <Kpi icon={<Send className="h-5 w-5" />} tone="ok" label="Messages sent" value={o.sentThisMonth.toLocaleString('en-IN')} sub={wa ? `WhatsApp: ${wa.delivered} of ${wa.sent} delivered` : 'Email and SMS show sent only'} to="/outreach?tab=campaigns" />
        <Kpi icon={<MessageSquareReply className="h-5 w-5" />} tone="info" label="Replies" value={o.repliesThisMonth} sub="Invitation answers and enquiries" to="/outreach?tab=campaigns" />
        <Kpi icon={<CalendarClock className="h-5 w-5" />} tone={o.followUps.overdue ? 'warn' : 'accent'} label="Follow-ups due" value={o.followUps.due} sub={`${o.followUps.overdue} late`} to="/outreach?tab=followups" />
      </div>
    </>
  )
}

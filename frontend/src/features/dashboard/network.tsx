import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Award, BadgeCheck, Boxes, Gift, Ticket, CalendarClock, HeartHandshake, IndianRupee, Megaphone, MessageSquareReply, Network as NetworkIcon, Send, ShieldAlert, ShoppingCart, Store, Truck, Users } from 'lucide-react'
import { inr, inrShort } from '@/lib/utils'
import { Panel } from '@/components/ui/misc'
import { TrendLines } from '@/components/charts'
import { Kpi } from './kpi'

/** GET /partners/dashboard (CHANNEL_NETWORK_PLAN phase D): each part only with its page's permission. */
export type NetworkData = {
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
  /** Partner Rewards, with the right to view it: points partners hold now (available, waiting, reserved) and the coupons running today. */
  rewards?: { outstanding: number; activeCoupons: number }
  trend?: { month: string; sales: number; purchases?: number }[]
}

export type CrmOverview = {
  contacts: number
  promoYes: number
  groups: number
  campaignsThisMonth: number
  sentThisMonth: number
  byChannel: Partial<Record<'whatsapp' | 'sms' | 'email', { sent: number; delivered: number }>>
  repliesThisMonth: number
  followUps: { due: number; overdue: number }
}

const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`
const monthLabel = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })

/** A section heading of the dashboard: a title and a line under it. */
export function SectionHeading({ title, sub }: { title: string; sub: ReactNode }) {
  return (
    <div>
      <h2 className="text-[22px] font-extrabold tracking-tight">{title}</h2>
      <p className="text-[13.5px] text-dim">{sub}</p>
    </div>
  )
}

export const NetworkHeading = ({ rangeLabel }: { rangeLabel: string }) => <SectionHeading title="Partner network" sub={`Vendors, distributors and dealers across the whole company · ${rangeLabel}`} />

/** What the network figures say when the branch switcher is not on All branches (the whole company's figures need that). */
export function NetworkNote({ superAdmin }: { superAdmin: boolean }) {
  return (
    <Panel>
      {/* The branch switcher is the Super Admin's alone: anyone else is held to their branch (the API ignores a branch they send). */}
      {superAdmin
        ? <p className="text-[13px] text-dim">The partner network is the whole company’s: choose <b>All branches</b> in the branch switcher to see its figures.</p>
        : <p className="text-[13px] text-dim">The partner network is the whole company’s, so its figures are not shown for an account limited to one branch.</p>}
    </Panel>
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

// ---------- The network's figures, one tile each (each opens its page; the API leaves out what the person may not see) ----------

export function NetSold({ s, rangeLabel }: { s: NonNullable<NetworkData['sales']>; rangeLabel: string }) {
  return <Kpi icon={<Send className="h-5 w-5" />} tone="ok" label={`Sold to the network ${rangeLabel}`} value={inrShort(s.toNetwork.amount)} sub={`${n(s.toNetwork.n, 'sale')} · distributors ${inrShort(s.toNetwork.distributors.v)} · dealers ${inrShort(s.toNetwork.dealers.v)}`} to="/partners?view=sales" />
}
export function NetOwed({ r }: { r: NonNullable<NetworkData['receivables']> }) {
  return <Kpi icon={<IndianRupee className="h-5 w-5" />} tone="warn" label="Partners owe us" value={inrShort(r.total)} sub={`${inr(r.overdue)} overdue · ${n(r.overdueInvoices, 'invoice')}`} to="/partners?view=network" />
}
export function NetPayable({ b }: { b: NonNullable<NetworkData['purchases']> }) {
  return <Kpi icon={<Truck className="h-5 w-5" />} tone="bad" label="We owe vendors" value={inrShort(b.payable)} sub={`${inr(b.overdue)} overdue · ${n(b.overdueBills, 'bill')}`} to="/billing?tab=purchases" />
}
export function NetPurchases({ b, rangeLabel }: { b: NonNullable<NetworkData['purchases']>; rangeLabel: string }) {
  return <Kpi icon={<ShoppingCart className="h-5 w-5" />} label={`Purchases ${rangeLabel}`} value={inrShort(b.billed)} sub={`${n(b.bills, 'bill')} · ${n(b.openOrders.n, 'open order')}`} to="/billing?tab=buying&view=orders" />
}
export function NetDistributors({ p, rangeLabel }: { p: NonNullable<NonNullable<NetworkData['partners']>['distributors']>; rangeLabel: string }) {
  return <Kpi icon={<NetworkIcon className="h-5 w-5" />} label="Distributors" value={p.active} sub={`${p.added} new ${rangeLabel}${p.disabled ? ` · ${p.disabled} switched off` : ''}`} to="/partners?view=network" />
}
export function NetDealers({ p }: { p: NonNullable<NonNullable<NetworkData['partners']>['dealers']> }) {
  return <Kpi icon={<Store className="h-5 w-5" />} label="Dealers" value={p.active} sub={`${p.withoutDistributor} without a distributor · ${p.addedByDistributors} added by distributors`} to="/partners?view=network" />
}
export function NetVendors({ p, rangeLabel }: { p: NonNullable<NonNullable<NetworkData['partners']>['vendors']>; rangeLabel: string }) {
  return <Kpi icon={<Users className="h-5 w-5" />} label="Vendors with a portal" value={p.active} sub={`${p.added} new ${rangeLabel}`} to="/partners?view=network" />
}
export function NetStock({ st }: { st: NonNullable<NetworkData['stock']> }) {
  const units = (st.company || 0) + (st.distributors || 0) + (st.dealers || 0)
  return (
    <Kpi
      icon={<Boxes className="h-5 w-5" />}
      tone="info"
      label="Units in stock"
      value={units.toLocaleString('en-IN')}
      sub={[st.company !== undefined && `${st.company.toLocaleString('en-IN')} with us`, st.distributors !== undefined && `${st.distributors.toLocaleString('en-IN')} distributors`, st.dealers !== undefined && `${st.dealers.toLocaleString('en-IN')} dealers`, st.inTransit ? `${st.inTransit} on the way` : null].filter(Boolean).join(' · ')}
      to={st.company !== undefined ? '/billing?tab=inventory' : '/partners?view=network'}
    />
  )
}
export function NetClaims({ c }: { c: NonNullable<NetworkData['claims']> }) {
  return <Kpi icon={<ShieldAlert className="h-5 w-5" />} tone={c.withUs ? 'warn' : 'accent'} label="Open warranty claims" value={c.open} sub={`${c.withUs} with us · ${c.withDistributors} with distributors${c.oldestDays !== null ? ` · oldest ${n(c.oldestDays, 'day')}` : ''}`} to="/partners?view=claims" />
}
export function NetChecks({ k }: { k: NonNullable<NetworkData['checks']> }) {
  return <Kpi icon={<BadgeCheck className="h-5 w-5" />} tone={k.flagged ? 'bad' : 'accent'} label="Payments to check" value={k.waiting + k.flagged} sub={`${k.flagged} flagged · ${k.waiting} waiting`} to="/billing?tab=checks" />
}
export function NetGifts({ g }: { g: NonNullable<NetworkData['gifts']> }) {
  return <Kpi icon={<Gift className="h-5 w-5" />} tone={g.requests + g.direct ? 'warn' : 'accent'} label="Gift requests waiting" value={g.requests + g.direct} sub={`${n(g.requests, 'redemption')} · ${n(g.direct, 'direct gift')} · ${g.toDispatch} to dispatch`} to="/rewards?tab=orders" />
}

export function NetRewardPoints({ r }: { r: NonNullable<NetworkData['rewards']> }) {
  return <Kpi icon={<Award className="h-5 w-5" />} tone="accent" label="Outstanding reward points" value={r.outstanding.toLocaleString('en-IN')} sub="Held by distributors and dealers now" to="/rewards?tab=points" />
}
export function NetCoupons({ r }: { r: NonNullable<NetworkData['rewards']> }) {
  return <Kpi icon={<Ticket className="h-5 w-5" />} tone="accent" label="Active coupons" value={r.activeCoupons} sub="Running today and not used up" to="/rewards?tab=coupons" />
}

export function NetTrend({ trend }: { trend: NonNullable<NetworkData['trend']> }) {
  return (
    <Panel title="Sales and purchases · last 12 months" className="h-full">
      <TrendLines
        data={trend.map((m) => ({ month: m.month, sales: m.sales, purchases: m.purchases ?? 0 }))}
        x="month"
        series={[{ key: 'sales', label: 'Sales (invoices less credit notes)', color: 'var(--series-1)' }, ...(trend[0]?.purchases !== undefined ? [{ key: 'purchases', label: 'Purchases (vendor bills)', color: 'var(--series-2)' }] : [])]}
        xLabel={monthLabel}
        format={inrShort}
        ariaLabel="Sales and purchases per month for the last 12 months"
        caption="Sales and purchases per month"
      />
    </Panel>
  )
}

export function NetInside({ d, rangeLabel }: { d: NetworkData; rangeLabel: string }) {
  const { sales: s, receivables: r, purchases: b } = d
  return (
    <Panel title={`Inside the network · ${rangeLabel}`} className="h-full">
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
  )
}

// ---------- Customer CRM this month (docs/CHANNEL_NETWORK_PLAN.md phase C): the customer list, campaigns, delivery and replies ----------

export const CrmHeading = () => <SectionHeading title="Customer CRM" sub="Customers across the network, campaigns and follow-ups · this month" />

export const CrmCustomers = ({ o }: { o: CrmOverview }) => <Kpi icon={<HeartHandshake className="h-5 w-5" />} label="Customers" value={o.contacts.toLocaleString('en-IN')} sub={`${o.promoYes.toLocaleString('en-IN')} agreed to offers`} to="/outreach" />
export const CrmCampaigns = ({ o }: { o: CrmOverview }) => <Kpi icon={<Megaphone className="h-5 w-5" />} label="Campaigns" value={o.campaignsThisMonth} sub={n(o.groups, 'saved group')} to="/outreach?tab=campaigns" />
export function CrmSent({ o }: { o: CrmOverview }) {
  const wa = o.byChannel.whatsapp
  return <Kpi icon={<Send className="h-5 w-5" />} tone="ok" label="Messages sent" value={o.sentThisMonth.toLocaleString('en-IN')} sub={wa ? `WhatsApp: ${wa.delivered} of ${wa.sent} delivered` : 'Email and SMS show sent only'} to="/outreach?tab=campaigns" />
}
export const CrmReplies = ({ o }: { o: CrmOverview }) => <Kpi icon={<MessageSquareReply className="h-5 w-5" />} tone="info" label="Replies" value={o.repliesThisMonth} sub="Invitation answers and enquiries" to="/outreach?tab=campaigns" />
export const CrmFollowUps = ({ o }: { o: CrmOverview }) => <Kpi icon={<CalendarClock className="h-5 w-5" />} tone={o.followUps.overdue ? 'warn' : 'accent'} label="Follow-ups due" value={o.followUps.due} sub={`${o.followUps.overdue} late`} to="/outreach?tab=followups" />

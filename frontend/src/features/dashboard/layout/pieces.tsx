import type { ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AlertTriangle, Landmark, IndianRupee, PhoneCall, Receipt, Target, TrendingUp, Trophy, Truck, Wallet } from 'lucide-react'
import { qs } from '@/lib/api'
import { cn, inr, inrShort, ago } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Input } from '@/components/ui/form'
import { Panel, Skeleton } from '@/components/ui/misc'
import { ColumnChart, HBarChart } from '@/components/charts'
import type { AuditEntry } from '@/lib/types'
import { allowed } from '@/components/layout/nav'
import { useLeadSheet } from '../../leads/sheet-store'
import { useTicketSheet } from '../../services/sheet-store'
import type { Overview } from '../../billing/types'
import { greeting, guideMeta, summarySentence } from '../../guide/data'
import { StartDay } from '../../guide/dashboard'
import { Kpi } from '../kpi'
import {
  CrmCampaigns, CrmCustomers, CrmFollowUps, CrmReplies, CrmSent, NetChecks, NetClaims, NetDealers, NetDistributors, NetCoupons, NetGifts, NetInside, NetOwed, NetPayable, NetPurchases, NetRewardPoints, NetSold, NetStock, NetTrend,
  NetVendors, NetworkHeading, NetworkNote, type CrmOverview, type NetworkData,
} from '../network'
import { RingCard, WelcomeBanner } from '../widgets'
import { useDash, type Dash, type DashCtx } from './context'
import { RANGES } from './ranges'

const monthLabel = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })
const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
/** The payments page for one calendar month. */
const monthPayments = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return `/payments?from=${m}-01&to=${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

const TILE_SKELETON = 'h-28 rounded-[22px]'
const PANEL_SKELETON = 'h-72 rounded-[26px]'

/**
 * A widget that shows one part of a shared figure set: the part while it is there, a placeholder while the figures load.
 * (Once they have loaded without that part, the widget is not drawn at all: see `has` in registry.ts.)
 */
function Part<K extends keyof Dash>({ of, render, skeleton = TILE_SKELETON }: { of: K; render: (v: NonNullable<Dash[K]>, c: DashCtx, d: Dash) => ReactNode; skeleton?: string }) {
  const c = useDash()
  const d = c.dash.data
  const v = d?.[of]
  return v ? <>{render(v as NonNullable<Dash[K]>, c, d)}</> : <Skeleton className={skeleton} />
}

/** The same for the finance money-position figures (Billing → Overview, the same query). */
function Money({ render }: { render: (o: Overview, c: DashCtx) => ReactNode }) {
  const c = useDash()
  const o = c.money.data
  return o ? <>{render(o, c)}</> : <Skeleton className={TILE_SKELETON} />
}

/** The same for the partner network figures. */
function Net<T>({ pick, render }: { pick: (d: NetworkData) => T | undefined; render: (v: T, c: DashCtx) => ReactNode }) {
  const c = useDash()
  const d = c.network.data
  const v = d ? pick(d) : undefined
  return v !== undefined ? <>{render(v, c)}</> : <Skeleton className={TILE_SKELETON} />
}

/** The same for the customer CRM figures. */
function Crm({ render }: { render: (o: CrmOverview) => ReactNode }) {
  const o = useDash().crm.data
  return o ? <>{render(o)}</> : <Skeleton className={TILE_SKELETON} />
}

// ---------- Top of the page ----------

export function Welcome() {
  const { guide, dash, profile } = useDash()
  const data = dash.data
  const sub = data
    ? [`You have ${data.tasks.pending} open to-do${data.tasks.pending === 1 ? '' : 's'}`, data.leads ? `${data.leads.followUpsToday} lead follow-up${data.leads.followUpsToday === 1 ? '' : 's'} today` : null, data.services ? `${data.services.unassigned} job${data.services.unassigned === 1 ? '' : 's'} waiting for a technician` : null].filter(Boolean).join(' · ') + '.'
    : `Everything at ${profile?.tenant.name} in one place.`
  // MangoFlo Guide: the greeting speaks from today's plan once it is loaded (the figures below are unchanged).
  return guide ? <WelcomeBanner greet={greeting(guide.time)} meta={guideMeta(guide)} sub={summarySentence(guide)} actions={<StartDay g={guide} variant="light" />} /> : <WelcomeBanner sub={sub} />
}

// ---------- Business overview ----------

/** The heading of the business figures and the date range that sets them. */
export function OverviewHeading() {
  const { profile, range, setRange, custom, setCustom } = useDash()
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-[22px] font-extrabold tracking-tight">Business overview</h2>
        <p className="text-[13.5px] text-dim [overflow-wrap:anywhere]">Live figures for {profile?.tenant.name}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Date range">
        <div className="flex flex-wrap rounded-2xl bg-surface p-1 shadow-panel">
          {RANGES.map(([k, l]) => (
            <button key={k} onClick={() => setRange(k)} aria-pressed={range === k} className={cn('h-9 rounded-xl px-3 text-xs font-bold transition sm:h-8', range === k ? 'bg-accent text-white shadow-[0_6px_14px_color-mix(in_srgb,var(--accent)_35%,transparent)]' : 'text-dim hover:text-fg')}>
              {l}
            </button>
          ))}
        </div>
        {range === 'custom' && (
          <div className="flex items-center gap-2">
            <Input type="date" className="h-9 w-auto text-xs" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} aria-label="From" />
            <span className="text-faint">→</span>
            <Input type="date" className="h-9 w-auto text-xs" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} aria-label="To" />
          </div>
        )}
      </div>
    </div>
  )
}

export const CollectedToday = () => <Part of="revenue" render={(r, c) => <Kpi icon={<IndianRupee className="h-5 w-5" />} tone="ok" label="Collected today" value={inr(r.collectedToday)} sub={`${r.paymentsToday} payment(s)`} to={c.can('payments.view') ? '/payments' : undefined} />} />
export const CollectedRange = () => <Part of="revenue" render={(r, c) => <Kpi icon={<Wallet className="h-5 w-5" />} tone="ok" label={`Collected ${c.rangeLabel}`} value={inrShort(r.collected)} sub={`${r.payments} payment(s)`} to={c.can('payments.view') ? '/payments' : undefined} />} />
export const BilledRange = () => <Part of="revenue" render={(r, c) => <Kpi icon={<TrendingUp className="h-5 w-5" />} label={`Billed ${c.rangeLabel}`} value={inrShort(r.billed)} sub={`${r.invoices} invoice(s)`} to="/billing?tab=invoice" />} />
export const Outstanding = () => <Part of="revenue" render={(r) => <Kpi icon={<AlertTriangle className="h-5 w-5" />} tone="bad" label="Outstanding" value={inrShort(r.outstanding)} sub={`${inr(r.overdue)} overdue · ${r.unpaidInvoices} unpaid`} to="/billing?tab=invoice&status=Unpaid" />} />

// Finance: where the money stands today, across every branch (the same figures as Billing → Overview, the same query).
export const CashAndBank = () => <Money render={(o, c) => o.accounts && c.can('accounts.view') && <Kpi icon={<Landmark className="h-5 w-5" />} tone="ok" label="Cash & bank" value={inrShort(o.accounts.total)} sub={`${inr(o.accounts.cash)} cash · ${inr(o.accounts.bank)} bank`} to="/billing/accounts" />} />
export const CustomersOwe = () => <Money render={(o) => o.sales && <Kpi icon={<IndianRupee className="h-5 w-5" />} tone="warn" label="Customers owe" value={inrShort(o.sales.receivable)} sub={`${inr(o.sales.overdue)} overdue`} to="/billing?tab=invoice&status=Unpaid" />} />
export const WeOweVendors = () => <Money render={(o) => o.payables && <Kpi icon={<Truck className="h-5 w-5" />} tone="bad" label="We owe vendors" value={inrShort(o.payables.total)} sub={`${inr(o.payables.overdue)} overdue · ${o.payables.overdueBills} bill(s)`} to="/billing?tab=purchases" />} />
export const ExpensesMonth = () => <Money render={(o) => o.expenses && <Kpi icon={<Receipt className="h-5 w-5" />} label="Expenses this month" value={inrShort(o.expenses.month)} sub={`${o.expenses.n} expense(s)`} to="/billing?tab=expenses" />} />

export const NewLeads = () => <Part of="leads" render={(l) => <Kpi icon={<Target className="h-5 w-5" />} label="New leads" value={l.created} sub={`${l.total} total`} to="/leads" />} />
export const OpenPipeline = () => <Part of="leads" render={(l) => <Kpi icon={<TrendingUp className="h-5 w-5" />} label="Open pipeline" value={inrShort(l.pipelineValue)} sub={`${l.open} active leads`} to="/leads?view=board" />} />
export const ExpectedRevenue = () => <Part of="leads" render={(l) => <Kpi icon={<TrendingUp className="h-5 w-5" />} tone="info" label="Expected revenue" value={inrShort(l.expectedRevenue)} sub="Weighted by lead score" />} />
export const LeadsWon = () => <Part of="leads" render={(l) => <Kpi icon={<Trophy className="h-5 w-5" />} tone="ok" label="Won" value={l.won} sub={inr(l.wonValue)} to="/leads?stage=Closed%20Won" />} />
export const LeadsLost = () => <Part of="leads" render={(l) => <Kpi icon={<Target className="h-5 w-5" />} tone="bad" label="Lost" value={l.lost} sub={`${l.conversion}% win rate`} to="/leads?stage=Closed%20Lost" />} />
export const FollowUpsToday = () => <Part of="leads" render={(l) => <Kpi icon={<PhoneCall className="h-5 w-5" />} tone="warn" label="Follow-ups today" value={l.followUpsToday} sub={`${l.followUpsOverdue} overdue`} to="/leads?due=today" />} />

export const WinRate = () => <Part of="leads" skeleton="h-36 rounded-[26px]" render={(l, c) => <RingCard kicker="Leads" title="Win rate" value={l.conversion} note={`${l.won} won, ${l.lost} lost ${c.rangeLabel}`} to="/leads?stage=Closed%20Won" action="Check" />} />
export const JobsResolved = () => <Part of="services" skeleton="h-36 rounded-[26px]" render={(s, c) => <RingCard kicker="Service" title="Jobs resolved" value={s.created ? (s.resolved / s.created) * 100 : 0} note={`${s.resolved} resolved of ${s.created} new ${c.rangeLabel}`} to="/services?tab=resolved" action="Check" />} />

// ---------- Charts and tables ----------

export const CollectionsChart = () => (
  <Part
    of="revenue"
    skeleton={PANEL_SKELETON}
    render={(r, c) => (
      <Panel title="Collections · last 12 months">
        <ColumnChart
          ariaLabel="Payments collected per month"
          format={inrShort}
          tipFormat={inr}
          data={r.trend.map((t) => ({ label: monthLabel(t.month), value: t.total, title: monthName(t.month), detail: t.n ? `from ${plural(t.n, 'payment')}` : 'No payments', to: t.n && c.can('payments.view') ? monthPayments(t.month) : undefined }))}
        />
      </Panel>
    )}
  />
)

export const PipelineChart = () => (
  <Part
    of="leads"
    skeleton={PANEL_SKELETON}
    render={(l) => (
      <Panel title="Lead pipeline by stage">
        <HBarChart
          ariaLabel="Number of leads in each stage"
          tipFormat={(v) => plural(v, 'lead')}
          data={l.funnel.map((f) => ({ label: f.stage, value: f.n, detail: f.value ? `${inr(f.value)} in value` : undefined, to: `/leads?stage=${encodeURIComponent(f.stage)}` }))}
        />
      </Panel>
    )}
  />
)

export const SourcesChart = () => (
  <Part
    of="leads"
    skeleton={PANEL_SKELETON}
    render={(l, c, d) => (
      <Panel title={`Lead sources · ${c.rangeLabel}`}>
        <HBarChart
          ariaLabel="New leads by source"
          tipFormat={(v) => `${plural(v, 'new lead')} ${c.rangeLabel}`}
          data={l.bySource.map((s) => ({ label: s.source, value: s.n, to: s.source === 'Unknown' ? undefined : `/leads${qs({ source: s.source, from: d.range.from, to: d.range.to })}` }))}
        />
      </Panel>
    )}
  />
)

export const TeamPerformance = () => (
  <Part
    of="performance"
    skeleton={PANEL_SKELETON}
    render={(perf) => (
      <Panel title="Team performance" pad={false} actions={<Link to="/reports" className="pr-5 text-xs font-bold text-accent">Full report</Link>}>
        <div className="overflow-x-auto px-5 pb-4">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2">Member</th>
                <th className="py-2 text-right">New leads</th>
                <th className="py-2 text-right">Won</th>
                <th className="py-2 text-right">Won value</th>
                <th className="py-2 text-right">Win %</th>
                <th className="py-2 text-right">Jobs resolved</th>
              </tr>
            </thead>
            <tbody>
              {perf.map((p) => (
                <tr key={p.id} className="border-t border-line">
                  <td className="py-2 font-semibold">{p.name}</td>
                  <td className="py-2 text-right tabular-nums">{p.newLeads}</td>
                  <td className="py-2 text-right tabular-nums">{p.won}</td>
                  <td className="py-2 text-right tabular-nums">{inr(p.wonValue)}</td>
                  <td className="py-2 text-right tabular-nums">{p.conversion}%</td>
                  <td className="py-2 text-right tabular-nums">{p.jobsResolved}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    )}
  />
)

/** Where an activity line leads: the record it is about, when the person may open it. */
function useActivityOpen() {
  const profile = useAuth((s) => s.profile)
  const navigate = useNavigate()
  return (a: AuditEntry): (() => void) | null => {
    const id = a.entityId
    if (!id || a.open === false) return null
    // `entity` is the model name the backend logs (see audit.service.js).
    if (a.entity === 'Lead' && allowed(profile, { perm: 'leads.view', feature: 'leads' })) return () => useLeadSheet.getState().open(id)
    if (a.entity === 'Service' && allowed(profile, { perm: 'services.view', feature: 'service' })) return () => useTicketSheet.getState().open(id)
    if (a.entity === 'Customer' && allowed(profile, { perm: 'customers.view' })) return () => navigate(`/customers/${id}`)
    if (a.entity === 'BillingDoc' && allowed(profile, { perm: 'billing.view', feature: 'billing' })) return () => navigate(`/billing/${id}`)
    if (a.entity === 'Project' && allowed(profile, { perm: 'projects.view', feature: 'leads' })) return () => navigate(`/projects/${id}`)
    return null
  }
}

function ActivityList({ activity }: { activity: AuditEntry[] }) {
  const openActivity = useActivityOpen()
  return (
    <Panel title="Recent activity">
      <ul className="space-y-3 @min-[800px]:grid @min-[800px]:grid-cols-2 @min-[800px]:gap-x-8 @min-[800px]:gap-y-3 @min-[800px]:space-y-0">
        {activity.map((a) => {
          const go = openActivity(a)
          const body = (
            <>
              <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />
              <span className="min-w-0">
                <span className={cn('block [overflow-wrap:anywhere]', go && 'group-hover:text-accent')}>{a.summary}</span>
                <span className="text-xs text-faint">
                  {a.userName} · {ago(a.createdAt)}
                </span>
              </span>
            </>
          )
          return (
            <li key={a.id} className="text-[13px]">
              {go ? <button type="button" onClick={go} className="group -mx-2 flex w-[calc(100%+1rem)] gap-2.5 rounded-xl px-2 py-1 text-left hover:bg-s2">{body}</button> : <div className="flex gap-2.5 py-1">{body}</div>}
            </li>
          )
        })}
        {!activity.length && <li className="text-faint">No activity yet.</li>}
      </ul>
    </Panel>
  )
}

export const RecentActivity = () => <Part of="activity" skeleton={PANEL_SKELETON} render={(activity) => <ActivityList activity={activity} />} />

// ---------- Partner network and customer CRM ----------

export const NetHead = () => <NetworkHeading rangeLabel={useDash().rangeLabel} />
export const NetNote = () => <NetworkNote superAdmin={useDash().profile?.role.key === 'tenant_admin'} />
export const NSold = () => <Net pick={(d) => d.sales} render={(s, c) => <NetSold s={s} rangeLabel={c.rangeLabel} />} />
export const NOwed = () => <Net pick={(d) => d.receivables} render={(r) => <NetOwed r={r} />} />
export const NPayable = () => <Net pick={(d) => d.purchases} render={(b) => <NetPayable b={b} />} />
export const NPurchases = () => <Net pick={(d) => d.purchases} render={(b, c) => <NetPurchases b={b} rangeLabel={c.rangeLabel} />} />
export const NDistributors = () => <Net pick={(d) => d.partners?.distributors} render={(p, c) => <NetDistributors p={p} rangeLabel={c.rangeLabel} />} />
export const NDealers = () => <Net pick={(d) => d.partners?.dealers} render={(p) => <NetDealers p={p} />} />
export const NVendors = () => <Net pick={(d) => d.partners?.vendors} render={(p, c) => <NetVendors p={p} rangeLabel={c.rangeLabel} />} />
export const NStock = () => <Net pick={(d) => d.stock} render={(st) => <NetStock st={st} />} />
export const NClaims = () => <Net pick={(d) => d.claims} render={(k) => <NetClaims c={k} />} />
export const NChecks = () => <Net pick={(d) => d.checks} render={(k) => <NetChecks k={k} />} />
export const NGifts = () => <Net pick={(d) => d.gifts} render={(g) => <NetGifts g={g} />} />
export const NRewardPoints = () => <Net pick={(d) => d.rewards} render={(r) => <NetRewardPoints r={r} />} />
export const NCoupons = () => <Net pick={(d) => d.rewards} render={(r) => <NetCoupons r={r} />} />
export const NTrend = () => <Net pick={(d) => d.trend} render={(t) => <NetTrend trend={t} />} />
export const NInside = () => <Net pick={(d) => d} render={(d, c) => <NetInside d={d} rangeLabel={c.rangeLabel} />} />

export const CCustomers = () => <Crm render={(o) => <CrmCustomers o={o} />} />
export const CCampaigns = () => <Crm render={(o) => <CrmCampaigns o={o} />} />
export const CSent = () => <Crm render={(o) => <CrmSent o={o} />} />
export const CReplies = () => <Crm render={(o) => <CrmReplies o={o} />} />
export const CFollowUps = () => <Crm render={(o) => <CrmFollowUps o={o} />} />

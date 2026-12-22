import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Landmark, IndianRupee, PhoneCall, Receipt, Target, TrendingUp, Trophy, Truck, Wallet } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, inr, inrShort, ago, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Panel, Skeleton, ErrorState } from '@/components/ui/misc'
import { Input } from '@/components/ui/form'
import { ColumnChart, HBarChart } from '@/components/charts'
import type { AuditEntry } from '@/lib/types'
import type { Overview } from '../billing/types'
import { allowed } from '@/components/layout/nav'
import { useLeadSheet } from '../leads/sheet-store'
import { useTicketSheet } from '../services/sheet-store'
import { AttendanceToday } from './attendance-today'
import { ServiceDesk } from './service-desk'
import { AssignmentsPanel, NextMeeting, NotificationsPanel, PromoCard, QuickActions, RingCard, TodayTasks, WeekCalendar, WelcomeBanner } from './widgets'
import { greeting, guideMeta, summarySentence, useGuide } from '../guide/data'
import { GuideRow, StartDay } from '../guide/dashboard'

type Dash = {
  range: { from: string; to: string; key: string }
  leads?: {
    total: number; created: number; open: number; pipelineValue: number; expectedRevenue: number; won: number; wonValue: number; lost: number; conversion: number
    followUpsToday: number; followUpsOverdue: number; funnel: { stage: string; n: number; value: number }[]; bySource: { source: string; n: number }[]
  }
  services?: { created: number; resolved: number; unassigned: number; new: number; assigned: number; inProgress: number; pending: number; awaiting: number; byType: { type: string; n: number }[]; load: { name: string; n: number }[] }
  revenue?: { collected: number; payments: number; collectedToday: number; paymentsToday: number; billed: number; invoices: number; outstanding: number; overdue: number; unpaidInvoices: number; trend: { month: string; total: number; n: number }[] }
  tasks: { pending: number; todayMeetings: { id: string; title: string; time?: string; type: string }[] }
  activity?: AuditEntry[]
  performance?: { id: string; name: string; newLeads: number; won: number; wonValue: number; conversion: number; jobsResolved: number; tasksDone: number }[]
}

const RANGES = [
  ['today', 'Today'],
  ['yesterday', 'Yesterday'],
  ['week', 'This week'],
  ['month', 'This month'],
  ['quarter', 'This quarter'],
  ['year', 'This year'],
  ['custom', 'Custom'],
] as const

/**
 * Finance: where the money stands today, across every branch — cash & bank, what customers owe, what
 * is owed to vendors and this month's expenses. The same figures as Billing → Overview (same query).
 */
function MoneyPosition() {
  const can = useCan()
  const { data: o } = useQuery({ queryKey: ['billing', 'overview'], queryFn: () => get<Overview>('/billing/overview') })
  if (!o) return null
  const tiles = [
    o.accounts && can('accounts.view') && <Kpi key="cash" icon={<Landmark className="h-5 w-5" />} tone="ok" label="Cash & bank" value={inrShort(o.accounts.total)} sub={`${inr(o.accounts.cash)} cash · ${inr(o.accounts.bank)} bank`} to="/billing/accounts" />,
    o.sales && <Kpi key="owed" icon={<IndianRupee className="h-5 w-5" />} tone="warn" label="Customers owe" value={inrShort(o.sales.receivable)} sub={`${inr(o.sales.overdue)} overdue`} to="/billing?tab=invoice&status=Unpaid" />,
    o.payables && <Kpi key="payable" icon={<Truck className="h-5 w-5" />} tone="bad" label="We owe vendors" value={inrShort(o.payables.total)} sub={`${inr(o.payables.overdue)} overdue · ${o.payables.overdueBills} bill(s)`} to="/billing?tab=purchases" />,
    o.expenses && <Kpi key="spent" icon={<Receipt className="h-5 w-5" />} label="Expenses this month" value={inrShort(o.expenses.month)} sub={`${o.expenses.n} expense(s)`} to="/billing?tab=expenses" />,
  ].filter(Boolean)
  if (!tiles.length) return null
  return <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Money position">{tiles}</div>
}

function Kpi({ icon, label, value, sub, tone = 'accent', to }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone?: 'accent' | 'ok' | 'bad' | 'warn' | 'info'; to?: string }) {
  const navigate = useNavigate()
  const toneCls = { accent: 'bg-tint text-accent', ok: 'bg-ok-d text-ok', bad: 'bg-bad-d text-bad', warn: 'bg-warn-d text-warn', info: 'bg-info-d text-info' }[tone]
  return (
    <button
      type="button"
      onClick={() => to && navigate(to)}
      className={cn('rounded-[22px] border border-card-line bg-surface p-4 text-left shadow-panel transition md:p-5', to ? 'cursor-pointer hover:-translate-y-0.5 hover:shadow-pop' : 'cursor-default')}
    >
      <div className="flex items-center gap-2.5">
        <span className={cn('grid h-10 w-10 place-items-center rounded-2xl', toneCls)}>{icon}</span>
        <span className="text-[12px] font-bold text-dim">{label}</span>
      </div>
      <div className="mt-2.5 text-[26px] font-extrabold leading-none tracking-tight">{value}</div>
      {sub && <div className="mt-1.5 text-xs text-faint">{sub}</div>}
    </button>
  )
}

const monthLabel = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })
const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
/** The payments page for one calendar month. */
const monthPayments = (m: string) => {
  const [y, mo] = m.split('-').map(Number)
  return `/payments?from=${m}-01&to=${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** Where an activity line leads: the record it is about, when the person may open it. */
function useActivityOpen() {
  const profile = useAuth((s) => s.profile)
  const navigate = useNavigate()
  return (a: AuditEntry): (() => void) | null => {
    const id = a.entityId
    if (!id) return null
    // `entity` is the model name the backend logs (see audit.service.js).
    if (a.entity === 'Lead' && allowed(profile, { perm: 'leads.view', feature: 'leads' })) return () => useLeadSheet.getState().open(id)
    if (a.entity === 'Service' && allowed(profile, { perm: 'services.view', feature: 'service' })) return () => useTicketSheet.getState().open(id)
    if (a.entity === 'Customer' && allowed(profile, { perm: 'customers.view' })) return () => navigate(`/customers/${id}`)
    if (a.entity === 'BillingDoc' && allowed(profile, { perm: 'billing.view', feature: 'billing' })) return () => navigate(`/billing/${id}`)
    if (a.entity === 'Project' && allowed(profile, { perm: 'projects.view', feature: 'leads' })) return () => navigate(`/projects/${id}`)
    return null
  }
}

export default function DashboardPage() {
  const openActivity = useActivityOpen()
  const profile = useAuth((s) => s.profile)
  const [range, setRange] = useState<string>('month')
  const [custom, setCustom] = useState({ from: ymd(new Date(Date.now() - 30 * 864e5)), to: ymd() })
  const params = range === 'custom' ? { range, ...custom } : { range }
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dashboard', params], queryFn: () => get<Dash>(`/dashboard${qs(params)}`), refetchInterval: 60_000 })
  const rangeLabel = RANGES.find((r) => r[0] === range)?.[1].toLowerCase()

  const can = useCan()
  // Finance logins (or a company role that works like Finance) also see where the money stands.
  const finance = profile?.role.key === 'finance' || profile?.role.worksLike === 'finance'
  // MangoFlo Guide: the greeting speaks from today's plan once it is loaded (the figures below are unchanged).
  const guide = useGuide().data
  const sub = data
    ? [`You have ${data.tasks.pending} open to-do${data.tasks.pending === 1 ? '' : 's'}`, data.leads ? `${data.leads.followUpsToday} lead follow-up${data.leads.followUpsToday === 1 ? '' : 's'} today` : null, data.services ? `${data.services.unassigned} job${data.services.unassigned === 1 ? '' : 's'} waiting for a technician` : null].filter(Boolean).join(' · ') + '.'
    : `Everything at ${profile?.tenant.name} in one place.`
  const jobsPct = data?.services?.created ? (data.services.resolved / data.services.created) * 100 : 0
  // Recent activity fills what is left of the last row of the three-column chart grid.
  const used = data ? (data.revenue ? 2 : 0) + (data.leads ? 2 : 0) + (data.performance ? 2 : 0) : 0
  const activitySpan = ['lg:col-span-3', 'lg:col-span-2', ''][used % 3]

  return (
    <div className="page-in">
      {/* Bento: the welcome banner with the Intelligence orb, beside the quick actions. */}
      <section className="mb-6 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]">
        {guide ? <WelcomeBanner greet={greeting(guide.time)} meta={guideMeta(guide)} sub={summarySentence(guide)} actions={<StartDay g={guide} variant="light" />} /> : <WelcomeBanner sub={sub} />}
        <QuickActions />
      </section>

      <GuideRow />

      <AttendanceToday />

      <section className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <NotificationsPanel />
        {can('tasks.view') && <AssignmentsPanel />}
        {can('tasks.view') && <WeekCalendar />}
      </section>

      <section className="mb-10 grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,0.62fr)_minmax(0,1.15fr)]">
        {can('tasks.view') && <TodayTasks />}
        <PromoCard />
        <div className="grid min-w-0 content-start gap-4">
          {data && (data.leads || data.services) && (
            <div className="grid gap-4 sm:grid-cols-2">
              {data.leads && <RingCard kicker="Leads" title="Win rate" value={data.leads.conversion} note={`${data.leads.won} won, ${data.leads.lost} lost ${rangeLabel}`} to="/leads?stage=Closed%20Won" action="Check" />}
              {data.services && <RingCard kicker="Service" title="Jobs resolved" value={jobsPct} note={`${data.services.resolved} resolved of ${data.services.created} new ${rangeLabel}`} to="/services?tab=resolved" action="Check" />}
            </div>
          )}
          {can('tasks.view') && <NextMeeting />}
        </div>
      </section>

      <ServiceDesk />

      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-[22px] font-extrabold tracking-tight">Business overview</h2>
          <p className="text-[13.5px] text-dim">Live figures for {profile?.tenant.name}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Date range">
          <div className="flex flex-wrap rounded-2xl bg-surface p-1 shadow-panel">
            {RANGES.map(([k, l]) => (
              <button key={k} onClick={() => setRange(k)} aria-pressed={range === k} className={cn('h-8 rounded-xl px-3 text-xs font-bold transition', range === k ? 'bg-accent text-white shadow-[0_6px_14px_color-mix(in_srgb,var(--accent)_35%,transparent)]' : 'text-dim hover:text-fg')}>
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

      {error ? (
        <ErrorState error={error} onRetry={refetch} />
      ) : isLoading || !data ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-28" />
          ))}
        </div>
      ) : (
        <>
          {data.revenue && (
            <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi icon={<IndianRupee className="h-5 w-5" />} tone="ok" label="Collected today" value={inr(data.revenue.collectedToday)} sub={`${data.revenue.paymentsToday} payment(s)`} to="/payments" />
              <Kpi icon={<Wallet className="h-5 w-5" />} tone="ok" label={`Collected ${rangeLabel}`} value={inrShort(data.revenue.collected)} sub={`${data.revenue.payments} payment(s)`} to="/payments" />
              <Kpi icon={<TrendingUp className="h-5 w-5" />} label={`Billed ${rangeLabel}`} value={inrShort(data.revenue.billed)} sub={`${data.revenue.invoices} invoice(s)`} to="/billing?tab=invoice" />
              <Kpi icon={<AlertTriangle className="h-5 w-5" />} tone="bad" label="Outstanding" value={inrShort(data.revenue.outstanding)} sub={`${inr(data.revenue.overdue)} overdue · ${data.revenue.unpaidInvoices} unpaid`} to="/billing?tab=invoice&status=Unpaid" />
            </div>
          )}
          {finance && can('billing.view') && <MoneyPosition />}
          {data.leads && (
            <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Kpi icon={<Target className="h-5 w-5" />} label="New leads" value={data.leads.created} sub={`${data.leads.total} total`} to="/leads" />
              <Kpi icon={<TrendingUp className="h-5 w-5" />} label="Open pipeline" value={inrShort(data.leads.pipelineValue)} sub={`${data.leads.open} active leads`} to="/leads?view=board" />
              <Kpi icon={<TrendingUp className="h-5 w-5" />} tone="info" label="Expected revenue" value={inrShort(data.leads.expectedRevenue)} sub="Weighted by lead score" />
              <Kpi icon={<Trophy className="h-5 w-5" />} tone="ok" label="Won" value={data.leads.won} sub={inr(data.leads.wonValue)} to="/leads?stage=Closed%20Won" />
              <Kpi icon={<Target className="h-5 w-5" />} tone="bad" label="Lost" value={data.leads.lost} sub={`${data.leads.conversion}% win rate`} to="/leads?stage=Closed%20Lost" />
              <Kpi icon={<PhoneCall className="h-5 w-5" />} tone="warn" label="Follow-ups today" value={data.leads.followUpsToday} sub={`${data.leads.followUpsOverdue} overdue`} to="/leads?due=today" />
            </div>
          )}

          <div className="mt-4 grid gap-4 lg:grid-cols-3">
            {data.revenue && (
              <Panel title="Collections · last 12 months" className="lg:col-span-2">
                <ColumnChart
                  ariaLabel="Payments collected per month"
                  format={inrShort}
                  tipFormat={inr}
                  data={data.revenue.trend.map((t) => ({ label: monthLabel(t.month), value: t.total, title: monthName(t.month), detail: t.n ? `from ${plural(t.n, 'payment')}` : 'No payments', to: t.n && can('payments.view') ? monthPayments(t.month) : undefined }))}
                />
              </Panel>
            )}
            {data.leads && (
              <Panel title="Lead pipeline by stage">
                <HBarChart
                  ariaLabel="Number of leads in each stage"
                  tipFormat={(v) => plural(v, 'lead')}
                  data={data.leads.funnel.map((f) => ({ label: f.stage, value: f.n, detail: f.value ? `${inr(f.value)} in value` : undefined, to: `/leads?stage=${encodeURIComponent(f.stage)}` }))}
                />
              </Panel>
            )}
            {data.leads && (
              <Panel title={`Lead sources · ${rangeLabel}`}>
                <HBarChart
                  ariaLabel="New leads by source"
                  tipFormat={(v) => `${plural(v, 'new lead')} ${rangeLabel}`}
                  data={data.leads.bySource.map((s) => ({ label: s.source, value: s.n, to: s.source === 'Unknown' ? undefined : `/leads${qs({ source: s.source, from: data.range.from, to: data.range.to })}` }))}
                />
              </Panel>
            )}
            {data.performance && (
              <Panel title="Team performance" className="lg:col-span-2" pad={false} actions={<Link to="/reports" className="pr-5 text-xs font-bold text-accent">Full report</Link>}>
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
                      {data.performance.map((p) => (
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
            {data.activity && (
              <Panel title="Recent activity" className={activitySpan}>
                <ul className={cn('space-y-3', activitySpan === 'lg:col-span-3' && 'lg:grid lg:grid-cols-2 lg:gap-x-8 lg:gap-y-3 lg:space-y-0')}>
                  {data.activity.map((a) => {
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
                  {!data.activity.length && <li className="text-faint">No activity yet.</li>}
                </ul>
              </Panel>
            )}
          </div>
        </>
      )}
    </div>
  )
}

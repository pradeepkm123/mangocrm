import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, CalendarClock, CheckCircle2, ClipboardList, Hammer, IndianRupee, PhoneCall, Target, TrendingUp, Trophy, Wallet, Wrench } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, inr, inrShort, ago, ymd, greet } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Panel, PageHeader, Skeleton, ErrorState, Badge } from '@/components/ui/misc'
import { Input } from '@/components/ui/form'
import { ColumnChart, HBarChart } from '@/components/charts'
import type { AuditEntry } from '@/lib/types'

type Dash = {
  range: { from: string; to: string; key: string }
  leads?: {
    total: number; created: number; open: number; pipelineValue: number; expectedRevenue: number; won: number; wonValue: number; lost: number; conversion: number
    followUpsToday: number; followUpsOverdue: number; funnel: { stage: string; n: number; value: number }[]; bySource: { source: string; n: number }[]
  }
  services?: { created: number; resolved: number; unassigned: number; new: number; assigned: number; inProgress: number; pending: number; awaiting: number; byType: { type: string; n: number }[]; load: { name: string; n: number }[] }
  revenue?: { collected: number; payments: number; collectedToday: number; paymentsToday: number; billed: number; invoices: number; outstanding: number; overdue: number; unpaidInvoices: number; trend: { month: string; total: number }[] }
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

function Kpi({ icon, label, value, sub, tone = 'accent', to }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone?: 'accent' | 'ok' | 'bad' | 'warn' | 'info'; to?: string }) {
  const navigate = useNavigate()
  const toneCls = { accent: 'bg-tint text-accent', ok: 'bg-ok-d text-ok', bad: 'bg-bad-d text-bad', warn: 'bg-warn-d text-warn', info: 'bg-info-d text-info' }[tone]
  return (
    <button
      type="button"
      onClick={() => to && navigate(to)}
      className={cn('rounded-panel border border-line bg-surface p-4 text-left shadow-panel transition', to ? 'cursor-pointer hover:-translate-y-0.5 hover:border-accent/30' : 'cursor-default')}
    >
      <div className="flex items-center gap-2.5">
        <span className={cn('grid h-9 w-9 place-items-center rounded-xl', toneCls)}>{icon}</span>
        <span className="text-[12px] font-bold text-dim">{label}</span>
      </div>
      <div className="mt-2.5 text-[26px] font-extrabold leading-none tracking-tight">{value}</div>
      {sub && <div className="mt-1.5 text-xs text-faint">{sub}</div>}
    </button>
  )
}

const monthLabel = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' })

export default function DashboardPage() {
  const profile = useAuth((s) => s.profile)
  const [range, setRange] = useState<string>('month')
  const [custom, setCustom] = useState({ from: ymd(new Date(Date.now() - 30 * 864e5)), to: ymd() })
  const params = range === 'custom' ? { range, ...custom } : { range }
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dashboard', params], queryFn: () => get<Dash>(`/dashboard${qs(params)}`), refetchInterval: 60_000 })
  const rangeLabel = RANGES.find((r) => r[0] === range)?.[1].toLowerCase()

  return (
    <div className="page-in">
      <PageHeader kicker="Overview" title={`${greet()}, ${profile?.user.name.split(' ')[0]}`} subtitle={`Live overview of ${profile?.tenant.name}`} />

      <div className="mb-5 flex flex-wrap items-center gap-2" role="toolbar" aria-label="Date range">
        {RANGES.map(([k, l]) => (
          <button key={k} onClick={() => setRange(k)} className={cn('h-8 rounded-lg px-3 text-xs font-bold transition', range === k ? 'bg-accent text-white' : 'bg-surface text-dim hover:bg-hover border border-line')}>
            {l}
          </button>
        ))}
        {range === 'custom' && (
          <div className="flex items-center gap-2">
            <Input type="date" className="h-8 w-auto text-xs" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} aria-label="From" />
            <span className="text-faint">→</span>
            <Input type="date" className="h-8 w-auto text-xs" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} aria-label="To" />
          </div>
        )}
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
          {data.services && (
            <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              <Kpi icon={<Wrench className="h-5 w-5" />} tone="info" label="New tickets" value={data.services.created} sub={rangeLabel} to="/services" />
              <Kpi icon={<AlertTriangle className="h-5 w-5" />} tone="bad" label="Not assigned" value={data.services.unassigned} to="/services?tab=unassigned" />
              <Kpi icon={<ClipboardList className="h-5 w-5" />} tone="info" label="Work not started" value={data.services.assigned} to="/services?tab=assigned" />
              <Kpi icon={<Hammer className="h-5 w-5" />} tone="warn" label="On-process" value={data.services.inProgress + data.services.pending} sub={`${data.services.pending} pending`} to="/services?tab=in_progress" />
              <Kpi icon={<Wallet className="h-5 w-5" />} tone="warn" label="Awaiting payment" value={data.services.awaiting} to="/services?tab=awaiting" />
              <Kpi icon={<CheckCircle2 className="h-5 w-5" />} tone="ok" label="Resolved" value={data.services.resolved} sub={rangeLabel} to="/services?tab=resolved" />
            </div>
          )}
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
                <ColumnChart ariaLabel="Payments collected per month" data={data.revenue.trend.map((t) => ({ label: monthLabel(t.month), value: t.total }))} format={inrShort} />
              </Panel>
            )}
            <Panel title="Today" actions={<Link to="/todo" className="text-xs font-bold text-accent">Open to-do</Link>}>
              <div className="mb-3 flex items-center gap-3 rounded-xl bg-s2 p-3">
                <CalendarClock className="h-5 w-5 text-accent" />
                <div>
                  <b className="block">{data.tasks.pending} open to-do item(s)</b>
                  <span className="text-xs text-dim">Due today or overdue</span>
                </div>
              </div>
              <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-faint">Meetings & calls</p>
              {data.tasks.todayMeetings.length ? (
                <ul className="space-y-1.5">
                  {data.tasks.todayMeetings.map((m) => (
                    <li key={m.id} className="flex items-center gap-2 text-[13px]">
                      <Badge tone="accent">{m.time || 'Any time'}</Badge>
                      <span className="truncate">{m.title}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] text-faint">Nothing scheduled.</p>
              )}
            </Panel>
            {data.leads && (
              <Panel title="Lead pipeline by stage">
                <HBarChart ariaLabel="Number of leads in each stage" data={data.leads.funnel.map((f) => ({ label: f.stage, value: f.n }))} />
              </Panel>
            )}
            {data.leads && (
              <Panel title={`Lead sources · ${rangeLabel}`}>
                <HBarChart ariaLabel="New leads by source" data={data.leads.bySource.map((s) => ({ label: s.source, value: s.n }))} />
              </Panel>
            )}
            {data.services && (
              <Panel title="Technician workload" actions={<span className="text-xs text-faint">Open jobs</span>}>
                <HBarChart ariaLabel="Open jobs per technician" data={data.services.load.map((l) => ({ label: l.name, value: l.n }))} />
              </Panel>
            )}
            {data.services && (
              <Panel title={`Tickets by type · ${rangeLabel}`}>
                <HBarChart ariaLabel="Service tickets by issue type" data={data.services.byType.map((t) => ({ label: t.type, value: t.n }))} />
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
              <Panel title="Recent activity" className={data.performance ? '' : 'lg:col-span-3'}>
                <ul className="space-y-3">
                  {data.activity.map((a) => (
                    <li key={a.id} className="flex gap-2.5 text-[13px]">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" />
                      <span className="min-w-0">
                        <span className="block">{a.summary}</span>
                        <span className="text-xs text-faint">
                          {a.userName} · {ago(a.createdAt)}
                        </span>
                      </span>
                    </li>
                  ))}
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

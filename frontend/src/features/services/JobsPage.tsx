import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { AlertTriangle, Boxes, CheckCircle2, Clock, Hammer, IndianRupee, PauseCircle, Percent, Search, Sparkles, Wallet } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { cn, greetName, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Panel, Skeleton, StatTabs } from '@/components/ui/misc'
import { JobCard } from './JobCard'
import { qty, type JobCard as Card, type TechDashboard } from './ops'

const TABS = [
  ['today', 'Today', 'var(--accent)'],
  ['upcoming', 'Upcoming', '#4a6fd1'],
  ['new', 'New jobs', '#8a63d2'],
  ['in_progress', 'In progress', '#e07b2e'],
  ['pending', 'Pending', '#b07d0e'],
  ['awaiting', 'Awaiting payment', '#d9363e'],
  ['done', 'Done', '#2e9e6a'],
] as const
type Tab = (typeof TABS)[number][0]

function Tile({ icon, label, value, sub, tone, onClick }: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode; tone: string; onClick?: () => void }) {
  const Comp = onClick ? 'button' : 'div'
  return (
    <Comp type={onClick ? 'button' : undefined} onClick={onClick} className={cn('rounded-panel border border-card-line bg-surface p-3.5 text-left shadow-panel', onClick && 'transition hover:-translate-y-0.5')}>
      <div className="flex items-center gap-2">
        <span className="grid h-8 w-8 place-items-center rounded-xl" style={{ background: `color-mix(in srgb, ${tone} 14%, transparent)`, color: tone }}>{icon}</span>
        <span className="text-[12px] font-bold text-dim">{label}</span>
      </div>
      <div className="mt-2 text-[22px] font-extrabold leading-none tracking-tight tabular-nums">{value}</div>
      {sub && <div className="mt-1 text-[11.5px] text-faint">{sub}</div>}
    </Comp>
  )
}

export default function JobsPage() {
  const name = useAuth((s) => s.profile?.user.name || '')
  const can = useCan()
  const [sp, setSp] = useSearchParams()
  const tab = (sp.get('tab') as Tab) || 'today'
  const role = (sp.get('role') as 'all' | 'tech' | 'helper') || 'all'
  const [q, setQ] = useState('')
  const [dq, setDq] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDq(q.trim()), 300)
    return () => clearTimeout(t)
  }, [q])
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp)
    n.set(k, v)
    setSp(n, { replace: true })
  }

  const dash = useQuery({ queryKey: ['service', 'tech-dashboard'], queryFn: () => get<TechDashboard>('/tech/dashboard'), refetchInterval: 60_000 })
  const list = useQuery({
    queryKey: ['services', 'my-jobs', tab, role, dq],
    queryFn: () => get<{ data: Card[]; roles: { tech: number; helper: number } }>(`/tech/jobs${qs({ tab, role, q: dq })}`),
    placeholderData: keepPreviousData,
  })
  const d = dash.data
  const tabCount: Partial<Record<Tab, number>> | undefined = d && {
    today: d.today.length, upcoming: d.upcoming.length, new: d.counts.new, in_progress: d.counts.inProgress, pending: d.counts.pending, awaiting: d.counts.awaiting, done: d.counts.doneTotal,
  }

  return (
    <div className="page-in">
      <PageHeader
        kicker="My jobs"
        title={`Hi ${greetName(name) || 'there'}`}
        subtitle={d ? `${d.today.length} job${d.today.length === 1 ? '' : 's'} for today · ${d.counts.doneToday} done today` : 'Your jobs, collections and material at a glance.'}
      />
      {dash.error ? (
        <ErrorState error={dash.error} onRetry={dash.refetch} />
      ) : !d ? (
        <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile icon={<Sparkles className="h-4 w-4" />} label="New jobs" value={d.counts.new} tone="#8a63d2" onClick={() => set('tab', 'new')} />
            <Tile icon={<Hammer className="h-4 w-4" />} label="In progress" value={d.counts.inProgress} tone="#e07b2e" onClick={() => set('tab', 'in_progress')} />
            <Tile icon={<PauseCircle className="h-4 w-4" />} label="Pending" value={d.counts.pending} tone="#b07d0e" onClick={() => set('tab', 'pending')} />
            <Tile icon={<Clock className="h-4 w-4" />} label="Awaiting payment" value={d.counts.awaiting} tone="#d9363e" onClick={() => set('tab', 'awaiting')} />
            <Tile icon={<CheckCircle2 className="h-4 w-4" />} label="Done today" value={d.counts.doneToday} sub={`${d.counts.doneMonth} this month`} tone="#2e9e6a" onClick={() => set('tab', 'done')} />
            <Tile icon={<IndianRupee className="h-4 w-4" />} label="Collected today" value={inr(d.collections.today)} sub={`${d.collections.todayCount} payment(s)`} tone="#2f6fe4" />
            <Tile icon={<Wallet className="h-4 w-4" />} label="To hand over" value={inr(d.collections.withMe)} sub={d.collections.withMeByMode.map((m) => `${m.mode} ${inr(m.total)}`).join(' · ') || 'Nothing pending'} tone="#15141f" />
            <Tile icon={<Boxes className="h-4 w-4" />} label="Material with me" value={d.custody.length} sub={d.openIssues ? `${d.openIssues} open issue(s)` : 'No open issues'} tone="#2fa38a" />
          </div>

          {(d.openIssues > 0 || d.discounts.mine.length > 0 || d.discounts.toDecide > 0 || d.materialRequests > 0) && (
            <div className="mb-4 space-y-2">
              {d.openIssues > 0 && (
                <Link to="/issues" className="flex items-center gap-2 rounded-2xl border border-bad/30 bg-bad-d px-4 py-3 text-[13px] font-semibold text-bad">
                  <AlertTriangle className="h-4 w-4 shrink-0" /> {d.openIssues} material issue(s) need your reason or return. Tickets stay open until they are settled.
                </Link>
              )}
              {d.discounts.mine.map((x) => (
                <Link key={x.serviceId} to={`/services/${x.serviceId}`} className="flex items-center gap-2 rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px] font-semibold text-warn">
                  <Percent className="h-4 w-4 shrink-0" /> Discount of {inr(x.amount)} on #{x.ticketNo} is waiting for a decision.
                </Link>
              ))}
              {d.discounts.toDecide > 0 && can('services.assign') && (
                <Link to="/services" className="flex items-center gap-2 rounded-2xl border border-line bg-surface px-4 py-3 text-[13px] font-semibold">
                  <Percent className="h-4 w-4 shrink-0 text-accent" /> {d.discounts.toDecide} discount request(s) need your decision.
                </Link>
              )}
              {d.materialRequests > 0 && (
                <p className="flex items-center gap-2 rounded-2xl border border-line bg-surface px-4 py-3 text-[13px] font-semibold text-dim">
                  <Boxes className="h-4 w-4 shrink-0" /> {d.materialRequests} job(s) have material requests waiting for the store.
                </p>
              )}
            </div>
          )}

          {d.custody.length > 0 && (
            <Panel className="mb-4" title="Material with me">
              <ul className="divide-y divide-line text-[13px]">
                {d.custody.map((m, i) => (
                  <li key={`${m.serviceId}-${i}`} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0 truncate"><b>{m.name}</b> × {qty(m.qty)} {m.unit}</span>
                    <Link to={`/services/${m.serviceId}`} className="shrink-0 text-xs font-bold text-accent">#{m.ticketNo}</Link>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-faint">Record what you use on each job. Hand unused material back to the store.</p>
            </Panel>
          )}
        </>
      )}

      <StatTabs items={TABS.map(([k, l, c]) => ({ key: k, label: l, value: tabCount?.[k] ?? '·', color: c }))} active={tab} onSelect={(k) => set('tab', k)} />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          value={role}
          onChange={(v) => set('role', v)}
          options={[
            { value: 'all', label: 'All my jobs' },
            { value: 'tech', label: `As technician${list.data ? ` · ${list.data.roles.tech}` : ''}` },
            { value: 'helper', label: `As helper${list.data ? ` · ${list.data.roles.helper}` : ''}` },
          ]}
        />
        <Field className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Customer, phone or ticket no…" className="pl-9" aria-label="Search my jobs" />
        </Field>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : !list.data ? (
        <div className="grid gap-3 lg:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-44" />)}</div>
      ) : list.data.data.length === 0 ? (
        <Panel><Empty title="No jobs here">{tab === 'today' ? 'Nothing scheduled for today. New jobs appear here as soon as they are assigned to you.' : 'Jobs appear here as they move through the flow.'}</Empty></Panel>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">{list.data.data.map((j) => <JobCard key={j.id} job={j} />)}</div>
      )}
    </div>
  )
}

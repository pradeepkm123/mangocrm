import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { BarChart3, Boxes, KanbanSquare, LayoutGrid, Percent, Plus, RefreshCw, Search, Settings2 } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { useBranch } from '@/store/branch'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Pagination, Panel, StatTabs } from '@/components/ui/misc'
import { useBranchName } from '../settings/Branches'
import { ServiceForm } from './ServiceForm'
import { Pipeline, TicketGrid, type PipelineStage } from './DeskCards'
import { EngineersDialog } from './EngineersDialog'
import { useEngineers } from './use-engineers'
import { STAGE, type DeskTicket, type Stage } from './ops'

type Attention = { serviceId: string; ticketNo: number; customer?: string; open?: boolean } // open false: a ticket this login cannot open
type View = 'list' | 'pipeline'

/** Status cards, in work order. "free" is not a filter: it opens the engineers pop-up. */
const CARDS: { key: string; label: string; color: string }[] = [
  { key: 'all', label: 'All', color: 'var(--accent)' },
  { key: 'unassigned', label: 'Not assigned', color: '#d9363e' },
  { key: 'free', label: 'Free engineers', color: '#0f9d8a' },
  ...(['new', 'assigned', 'in_progress', 'pending', 'billing', 'payment', 'resolved', 'cancelled'] as Stage[]).map((k) => ({ key: k, ...STAGE[k] })),
]

const monthName = (offset = 0) => {
  const d = new Date()
  d.setDate(1)
  d.setMonth(d.getMonth() + offset)
  return d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}
const PERIODS = [
  ['today', 'Today'],
  ['week', 'This week'],
  ['month', `This month · ${monthName()}`],
  ['last_month', `Last month · ${monthName(-1)}`],
  ['year', `This year · ${new Date().getFullYear()}`],
  ['all', 'All time'],
] as const

const EMPTY: Record<string, string> = {
  unassigned: 'Every ticket has a technician.',
  billing: 'No finished work is waiting for the office bill.',
  payment: 'Nothing is waiting for payment.',
  pending: 'No work is on hold.',
}

/**
 * Service Flow: status cards (each one filters the list; "Free engineers" opens who is free), a
 * create bar, and every ticket as cards or as a pipeline by stage. Filters: search, period (open
 * tickets always show; closed ones count by when they closed), services/jobs, issue type and
 * technician. A card opens the ticket's quick view.
 */
export default function ServicesPage() {
  const [sp, setSp] = useSearchParams()
  const can = useCan()
  const isTech = useAuth((s) => s.profile?.role.scope === 'own')
  const canAssign = can('services.assign')
  const branchId = useBranch((s) => s.branchId)
  const branchName = useBranchName()(branchId)
  const view: View = sp.get('view') === 'pipeline' ? 'pipeline' : 'list'
  const filters = {
    q: sp.get('q') || '',
    kind: sp.get('kind') || '',
    issueType: sp.get('issue') || '',
    technicianId: sp.get('tech') || '',
    period: sp.get('period') || 'month',
  }
  const tab = sp.get('tab') || 'all'
  const page = Number(sp.get('page') || 1)
  const [q, setQ] = useState(filters.q)
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [create, setCreate] = useState<null | 'Service' | 'Job'>(null)
  const [engineers, setEngineers] = useState(false)
  // Built from the address bar at call time, not this render's copy: the debounced search then never
  // undoes a card or filter picked while it was waiting.
  const set = (p: Record<string, string | number>) => {
    const n = new URLSearchParams(window.location.search)
    for (const [k, v] of Object.entries(p)) {
      if (v) n.set(k, String(v))
      else n.delete(k)
    }
    if (!('page' in p)) n.delete('page')
    setSp(n, { replace: true })
  }

  const counts = useQuery({ queryKey: ['services', 'counts', filters], queryFn: () => get<Record<string, number>>(`/services/counts${qs(filters)}`), placeholderData: keepPreviousData })
  const list = useQuery({
    queryKey: ['services', 'list', { ...filters, tab, page }],
    queryFn: () => api<Page<DeskTicket>>(`/services${qs({ ...filters, tab, page, limit: 24 })}`),
    placeholderData: keepPreviousData,
    enabled: view === 'list',
  })
  const pipeline = useQuery({
    queryKey: ['services', 'pipeline', filters],
    queryFn: () => get<{ stages: PipelineStage[] }>(`/services/pipeline${qs(filters)}`),
    placeholderData: keepPreviousData,
    enabled: view === 'pipeline',
  })
  const crew = useEngineers(canAssign)
  const techs = useQuery({ queryKey: ['services', 'technicians'], queryFn: () => get<{ id: string; name: string }[]>('/services/technicians'), enabled: !isTech, staleTime: 60_000 })
  const issues = useQuery({ queryKey: ['services', 'issue-types'], queryFn: () => get<{ name: string; count: number }[]>('/services/issue-types'), staleTime: 60_000 })
  const discounts = useQuery({ queryKey: ['services', 'discount-requests'], queryFn: () => get<(Attention & { request: { amount: number; requestedByName?: string } })[]>('/discount-requests'), enabled: canAssign })
  const requests = useQuery({ queryKey: ['services', 'material-requests'], queryFn: () => get<(Attention & { line: { name: string } })[]>('/mat-requests'), enabled: can('materials.approve') })

  const cards = CARDS.filter((c) => c.key !== 'free' || canAssign).map((c) => ({
    ...c,
    value: c.key === 'free' ? crew.data?.counts.free ?? '·' : counts.data?.[c.key] ?? '·',
  }))
  const refresh = () => { counts.refetch(); if (view === 'list') list.refetch(); else pipeline.refetch(); if (canAssign) crew.refetch() }
  const refreshing = counts.isFetching || list.isFetching || pipeline.isFetching
  const activeLabel = CARDS.find((c) => c.key === tab)?.label || { open: 'All open', awaiting: 'Awaiting payment' }[tab] || 'All'

  return (
    <div className="page-in">
      <PageHeader
        kicker="Service desk"
        title="Service Flow"
        subtitle={isTech ? 'Your assigned jobs. Start work, add notes and mark work done.' : 'Every service and job, from first call to happy customer.'}
        actions={
          <>
            {canAssign && <Link to="/services/crew" className={buttonClass({ variant: 'ghost' })}><BarChart3 className="h-4 w-4" /> Crew stats</Link>}
            {can('settings.manage') && <Link to="/services/settings" className={buttonClass({ variant: 'ghost' })}><Settings2 className="h-4 w-4" /> Settings</Link>}
          </>
        }
      />

      {(!!discounts.data?.length || !!requests.data?.length) && (
        <div className="mb-4 space-y-2">
          {!!discounts.data?.length && (
            <div className="rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">
              <b className="mr-1 inline-flex items-center gap-1"><Percent className="h-4 w-4" /> {discounts.data.length} discount request(s) need a decision:</b>
              {discounts.data.slice(0, 5).map((d, i) => <span key={d.serviceId}>{i ? ', ' : ' '}{d.open === false ? <b title="This ticket is not open to you">#{d.ticketNo}</b> : <Link className="font-bold underline" to={`/services/${d.serviceId}`}>#{d.ticketNo}</Link>} ({inr(d.request.amount)})</span>)}
              {discounts.data.length > 5 && <span> and {discounts.data.length - 5} more</span>}
            </div>
          )}
          {!!requests.data?.length && (
            <div className="rounded-2xl border border-line bg-surface px-4 py-3 text-[13px]">
              <b className="mr-1 inline-flex items-center gap-1"><Boxes className="h-4 w-4 text-accent" /> {requests.data.length} material request(s) waiting:</b>
              {requests.data.slice(0, 4).map((r, i) => <span key={`${r.serviceId}-${i}`}>{i ? ', ' : ' '}{r.open === false ? <b title="This ticket is not open to you">#{r.ticketNo}</b> : <Link className="font-bold text-accent" to={`/services/${r.serviceId}`}>#{r.ticketNo}</Link>} {r.line.name}</span>)}
              {requests.data.length > 4 && <span> and {requests.data.length - 4} more</span>}
            </div>
          )}
        </div>
      )}

      <StatTabs items={cards} active={tab} onSelect={(k) => (k === 'free' ? setEngineers(true) : set({ tab: k, view: '' }))} />

      {can('services.create') && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-[22px] border border-card-line bg-surface px-4 py-3 shadow-panel">
          <p className="mr-auto text-[13px] font-bold text-dim">
            Create{branchName ? <> · <span className="text-fg">{branchName}</span></> : null}
          </p>
          <Button onClick={() => setCreate('Service')}><Plus className="h-4 w-4" /> New service</Button>
          <Button variant="secondary" onClick={() => setCreate('Job')}><Plus className="h-4 w-4" /> New job</Button>
        </div>
      )}

      <Panel
        title={<span>Services{view === 'list' && tab !== 'all' ? <span className="text-dim"> · {activeLabel}</span> : null}</span>}
        actions={
          <div className="flex items-center gap-2">
            <Segmented<View>
              value={view}
              onChange={(v) => set({ view: v === 'list' ? '' : v })}
              options={[
                { value: 'list', label: <><LayoutGrid className="h-3.5 w-3.5" /> List</> },
                { value: 'pipeline', label: <><KanbanSquare className="h-3.5 w-3.5" /> Pipeline</> },
              ]}
            />
            <Button variant="ghost" size="sm" onClick={refresh} aria-label="Refresh" loading={refreshing}><RefreshCw className="h-4 w-4" /> Refresh</Button>
          </div>
        }
      >
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <Field className="relative min-w-56 flex-[2]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input
              type="search"
              value={q}
              className="pl-9"
              placeholder="Search by customer, phone or ticket no…"
              aria-label="Search tickets"
              onChange={(e) => { setQ(e.target.value); clearTimeout(t.current); t.current = setTimeout(() => set({ q: e.target.value }), 300) }}
            />
          </Field>
          <Field className="min-w-[11rem] flex-1">
            <Select value={filters.period} onChange={(e) => set({ period: e.target.value })} aria-label="Period" title="Open tickets always show; closed ones count by when they closed">
              {PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </Field>
          <Field className="min-w-[11rem] flex-1">
            <Select value={filters.kind} onChange={(e) => set({ kind: e.target.value })} aria-label="Services or jobs">
              <option value="">Services & jobs</option>
              <option value="Service">Services</option>
              <option value="Job">Jobs</option>
            </Select>
          </Field>
          <Field className="min-w-[11rem] flex-1">
            <Select value={filters.issueType} onChange={(e) => set({ issue: e.target.value })} aria-label="Issue or job type">
              <option value="">All issues & job types</option>
              {filters.issueType && !issues.data?.some((i) => i.name.toLowerCase() === filters.issueType.toLowerCase()) && <option value={filters.issueType}>{filters.issueType}</option>}
              {(issues.data || []).map((i) => <option key={i.name} value={i.name}>{i.name} ({i.count})</option>)}
            </Select>
          </Field>
          {!isTech && (
            <Field className="min-w-[11rem] flex-1">
              <Select value={filters.technicianId} onChange={(e) => set({ tech: e.target.value })} aria-label="Technician">
                <option value="">All technicians</option>
                {(techs.data || []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </Field>
          )}
        </div>

        {view === 'list' ? (
          list.error ? (
            <ErrorState error={list.error} onRetry={list.refetch} />
          ) : (
            <>
              <TicketGrid
                rows={list.data?.data}
                loading={list.isLoading}
                canAssign={canAssign}
                empty={<Empty title="No tickets here">{EMPTY[tab] || (filters.q ? 'Nothing matches this search. Try a name, phone or ticket number.' : 'Tickets appear here as they move through the flow.')}</Empty>}
              />
              {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(p) => set({ page: p })} />}
            </>
          )
        ) : pipeline.error ? (
          <ErrorState error={pipeline.error} onRetry={pipeline.refetch} />
        ) : (
          <Pipeline stages={pipeline.data?.stages} loading={pipeline.isLoading} canAssign={canAssign} onShowAll={(k) => set({ tab: k, view: '' })} />
        )}
      </Panel>
      <ServiceForm open={!!create} onOpenChange={(o) => !o && setCreate(null)} kind={create || 'Service'} />
      {canAssign && <EngineersDialog open={engineers} onOpenChange={setEngineers} />}
    </div>
  )
}

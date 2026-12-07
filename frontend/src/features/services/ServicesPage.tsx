import { useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { BarChart3, Boxes, Percent, Plus, Search, Settings2 } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import { SERVICE_COLOR, type Page, type Service } from '@/lib/types'
import { ago, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button, buttonClass } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Pagination, Panel, StatTabs } from '@/components/ui/misc'
import { ServiceForm } from './ServiceForm'

type Attention = { serviceId: string; ticketNo: number; customer?: string }

const TABS = [
  ['all', 'All open', 'var(--accent)'],
  ['unassigned', 'Not assigned', '#d9363e'],
  ['assigned', 'Work not started', '#8a63d2'],
  ['in_progress', 'On-process', '#e07b2e'],
  ['pending', 'Work pending', '#b07d0e'],
  ['awaiting', 'Awaiting payment', '#c2410c'],
  ['resolved', 'Resolved', '#2e9e6a'],
  ['cancelled', 'Cancelled', '#8b8a9b'],
] as const
const PRI = { Low: 'neutral', Normal: 'info', High: 'warn', Urgent: 'bad' } as const

export default function ServicesPage() {
  const [sp, setSp] = useSearchParams()
  const navigate = useNavigate()
  const can = useCan()
  const isTech = useAuth((s) => s.profile?.role.scope === 'own')
  const f = { tab: sp.get('tab') || 'all', q: sp.get('q') || '', kind: sp.get('kind') || '', page: Number(sp.get('page') || 1) }
  const [q, setQ] = useState(f.q)
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [create, setCreate] = useState<null | 'Service' | 'Job'>(null)
  const set = (p: Record<string, string | number>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(p)) v ? n.set(k, String(v)) : n.delete(k)
    if (!('page' in p)) n.delete('page')
    setSp(n, { replace: true })
  }
  const counts = useQuery({ queryKey: ['services', 'counts'], queryFn: () => get<Record<string, number>>('/services/counts') })
  const list = useQuery({ queryKey: ['services', 'list', f], queryFn: () => api<Page<Service>>(`/services${qs({ ...f, limit: 25 })}`), placeholderData: keepPreviousData })
  const discounts = useQuery({ queryKey: ['services', 'discount-requests'], queryFn: () => get<(Attention & { request: { amount: number; requestedByName?: string } })[]>('/discount-requests'), enabled: can('services.assign') })
  const requests = useQuery({ queryKey: ['services', 'material-requests'], queryFn: () => get<(Attention & { line: { name: string } })[]>('/mat-requests'), enabled: can('materials.approve') })

  const columns = useMemo<Column<Service>[]>(
    () => [
      { key: 'no', header: 'Ticket', fixed: true, cell: (s) => <span><b>#{s.ticketNo}</b> <span className="text-xs text-faint">{s.kind === 'Job' ? '📋 Job' : '🛠'}</span></span>, className: 'w-28' },
      { key: 'customer', header: 'Customer', fixed: true, cell: (s) => <div className="min-w-0"><b className="block truncate">{s.customerId?.name}</b><span className="block truncate text-xs text-dim">{[s.customerId?.phone, s.issueType].filter(Boolean).join(' · ')}</span></div> },
      { key: 'status', header: 'Status', cell: (s) => <Badge color={SERVICE_COLOR[s.status]}>{s.status}</Badge> },
      { key: 'priority', header: 'Priority', cell: (s) => <Badge tone={PRI[s.priority]}>{s.priority}</Badge> },
      { key: 'tech', header: 'Technician', cell: (s) => (s.technicianId ? <span className="flex items-center gap-2"><Avatar name={s.technicianId.name} size="sm" /><span className="truncate">{s.technicianId.name}</span></span> : <Badge tone="bad">Unassigned</Badge>) },
      { key: 'due', header: 'Due', className: 'text-right', cell: (s) => { const d = s.charges - s.discount - s.paid; return d > 0 ? <b className="tabular-nums">{inr(d)}</b> : <span className="text-faint">—</span> } },
      { key: 'visit', header: 'Visit', cell: (s) => (s.scheduledAt ? new Date(s.scheduledAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—'), hidden: true },
      { key: 'created', header: 'Opened', cell: (s) => <span className="text-dim">{ago(s.createdAt)}</span> },
    ],
    [],
  )
  return (
    <div className="page-in">
      <PageHeader
        kicker="Service desk"
        title="Service Flow"
        subtitle={isTech ? 'Your assigned jobs. Start work, add notes and mark work done.' : 'Every service and job, from first call to happy customer.'}
        actions={
          <>
            {can('services.assign') && <Link to="/services/crew" className={buttonClass({ variant: 'ghost' })}><BarChart3 className="h-4 w-4" /> Crew stats</Link>}
            {can('settings.manage') && <Link to="/services/settings" className={buttonClass({ variant: 'ghost' })}><Settings2 className="h-4 w-4" /> Settings</Link>}
            {can('services.create') && (
              <>
                <Button variant="secondary" onClick={() => setCreate('Job')}><Plus className="h-4 w-4" /> New job</Button>
                <Button onClick={() => setCreate('Service')}><Plus className="h-4 w-4" /> New service</Button>
              </>
            )}
          </>
        }
      />
      {(!!discounts.data?.length || !!requests.data?.length) && (
        <div className="mb-4 space-y-2">
          {!!discounts.data?.length && (
            <div className="rounded-2xl border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">
              <b className="mr-1 inline-flex items-center gap-1"><Percent className="h-4 w-4" /> {discounts.data.length} discount request(s) need a decision:</b>
              {discounts.data.slice(0, 5).map((d, i) => <span key={d.serviceId}>{i ? ', ' : ' '}<Link className="font-bold underline" to={`/services/${d.serviceId}`}>#{d.ticketNo}</Link> ({inr(d.request.amount)})</span>)}
              {discounts.data.length > 5 && <span> and {discounts.data.length - 5} more</span>}
            </div>
          )}
          {!!requests.data?.length && (
            <div className="rounded-2xl border border-line bg-surface px-4 py-3 text-[13px]">
              <b className="mr-1 inline-flex items-center gap-1"><Boxes className="h-4 w-4 text-accent" /> {requests.data.length} material request(s) waiting:</b>
              {requests.data.slice(0, 4).map((r, i) => <span key={`${r.serviceId}-${i}`}>{i ? ', ' : ' '}<Link className="font-bold text-accent" to={`/services/${r.serviceId}`}>#{r.ticketNo}</Link> {r.line.name}</span>)}
              {requests.data.length > 4 && <span> and {requests.data.length - 4} more</span>}
            </div>
          )}
        </div>
      )}
      <StatTabs items={TABS.map(([k, l, c]) => ({ key: k, label: l, value: counts.data?.[k] ?? '·', color: c }))} active={f.tab} onSelect={(k) => set({ tab: k })} />
      <Panel>
        {list.error ? (
          <ErrorState error={list.error} onRetry={list.refetch} />
        ) : (
          <>
            <DataTable
              id="services"
              rows={list.data?.data}
              columns={columns}
              loading={list.isLoading}
              onRowClick={(s) => navigate(`/services/${s.id}`)}
              toolbar={
                <>
                  <Field className="relative min-w-52 flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
                    <Input type="search" value={q} className="pl-9" placeholder="Search by customer, phone, issue or ticket no…" aria-label="Search tickets" onChange={(e) => { setQ(e.target.value); clearTimeout(t.current); t.current = setTimeout(() => set({ q: e.target.value }), 300) }} />
                  </Field>
                  <Field>
                    <Select className="w-auto" value={f.kind} onChange={(e) => set({ kind: e.target.value })} aria-label="Kind">
                      <option value="">Services & jobs</option>
                      <option value="Service">Services</option>
                      <option value="Job">Jobs</option>
                    </Select>
                  </Field>
                </>
              }
              empty={<Empty title="No tickets here">{f.tab === 'unassigned' ? 'Every ticket has a technician. 🎉' : 'Tickets appear here as they move through the flow.'}</Empty>}
            />
            {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(p) => set({ page: p })} />}
          </>
        )}
      </Panel>
      <ServiceForm open={!!create} onOpenChange={(o) => !o && setCreate(null)} kind={create || 'Service'} />
    </div>
  )
}

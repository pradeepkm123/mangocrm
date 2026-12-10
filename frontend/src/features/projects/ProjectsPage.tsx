import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CalendarRange, FolderKanban, MapPin, Phone, Plus, Search, Target, Wrench } from 'lucide-react'
import { api, get, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { cn, fmtYmd, inrShort } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Avatar, Badge, Empty, ErrorState, PageHeader, Pagination, Skeleton, StatTabs } from '@/components/ui/misc'
import { PROJECT_COLOR, PROJECT_STATUSES, progressOf, projectKeys, type ProjectCard, type ProjectStats } from './api'
import { ProjectForm } from './ProjectForm'
import { BranchChip } from '../settings/Branches'

function Card({ p }: { p: ProjectCard }) {
  const pct = progressOf(p.tasks)
  const who = p.customer?.name || p.contact.company || p.contact.name
  return (
    <Link to={`/projects/${p.id}`} className="group flex flex-col rounded-panel border border-card-line bg-surface p-4 shadow-panel transition hover:border-accent/50">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-bold text-faint">
            #{p.projectNo}
            {p.fromLead && <span className="ml-1.5 inline-flex items-center gap-0.5"><Target className="h-3 w-3" /> from a lead</span>}
          </p>
          <b className="line-clamp-2 text-[14.5px] leading-snug group-hover:text-accent">{p.name}</b>
          {who && <p className="mt-0.5 truncate text-xs text-dim">{who}</p>}
        </div>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <Badge color={PROJECT_COLOR[p.status]}>{p.status}</Badge>
          <BranchChip id={p.branchId} />
        </span>
      </div>
      <div className="mt-3 space-y-1 text-xs text-dim">
        {p.siteAddress && (
          <p className="flex items-center gap-1.5 truncate"><MapPin className="h-3.5 w-3.5 shrink-0 text-faint" /> <span className="truncate">{p.siteAddress}</span></p>
        )}
        {(p.contact.phone || p.fromTicket) && (
          <p className="flex items-center gap-1.5 truncate">
            {p.contact.phone ? <Phone className="h-3.5 w-3.5 shrink-0 text-faint" /> : <Wrench className="h-3.5 w-3.5 shrink-0 text-faint" />}
            <span className="truncate">{[p.contact.phone, p.fromTicket && `#${p.fromTicket.ticketNo}`].filter(Boolean).join(' · ')}</span>
          </p>
        )}
        {(p.startDate || p.endDate) && (
          <p className="flex items-center gap-1.5"><CalendarRange className="h-3.5 w-3.5 shrink-0 text-faint" /> {p.startDate ? fmtYmd(p.startDate) : '…'} – {p.endDate ? fmtYmd(p.endDate) : '…'}</p>
        )}
      </div>
      <div className="mt-auto pt-4">
        <div className="mb-1 flex items-center justify-between text-[11.5px] font-bold">
          <span className="text-dim">{p.tasks.total ? `${p.tasks.done}/${p.tasks.total} tasks done` : 'No tasks yet'}</span>
          {p.value > 0 && <span className="tabular-nums">{inrShort(p.value)}</span>}
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-s2" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Task progress">
          <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-3 flex items-center gap-2">
          <div className="flex -space-x-2">
            {p.team.slice(0, 5).map((m) => (
              <span key={m.id} title={m.name} className="rounded-full ring-2 ring-surface">
                <Avatar name={m.name} size="sm" />
              </span>
            ))}
          </div>
          {p.team.length > 5 && <span className="text-xs font-bold text-faint">+{p.team.length - 5}</span>}
          <span className="min-w-0 flex-1 truncate text-right text-[11.5px] text-faint">{p.owner ? `Manager: ${p.owner.name}` : ''}</span>
        </div>
      </div>
    </Link>
  )
}

export default function ProjectsPage() {
  const [sp, setSp] = useSearchParams()
  const can = useCan()
  const f = { tab: sp.get('tab') || 'active', status: sp.get('status') || '', q: sp.get('q') || '', page: Number(sp.get('page') || 1) }
  const [q, setQ] = useState(f.q)
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [create, setCreate] = useState(false)
  const set = (p: Record<string, string | number>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(p)) v ? n.set(k, String(v)) : n.delete(k)
    if (!('page' in p)) n.delete('page')
    setSp(n, { replace: true })
  }
  const stats = useQuery({ queryKey: projectKeys.stats, queryFn: () => get<ProjectStats>('/projects/stats') })
  const list = useQuery({
    queryKey: projectKeys.list(f),
    queryFn: () => api<Page<ProjectCard>>(`/projects${qs({ q: f.q, page: f.page, limit: 24, ...(f.status ? { status: f.status } : { tab: f.tab }) })}`),
    placeholderData: keepPreviousData,
  })
  const s = stats.data
  const tabs = [
    { key: 'active', label: 'Active', value: s?.active ?? '·', color: 'var(--accent)' },
    ...PROJECT_STATUSES.map((st) => ({ key: st, label: st, value: s?.byStatus[st] ?? (s ? 0 : '·'), color: PROJECT_COLOR[st] })),
    { key: 'all', label: 'All projects', value: s?.total ?? '·', color: '#5b5a6e' },
  ]
  const active = f.status || f.tab
  const rows = list.data?.data

  return (
    <div className="page-in">
      <PageHeader
        kicker="Delivery"
        title="Projects"
        subtitle="Installations and jobs for customers: team, tasks, files, tickets and money in one place."
        actions={can('projects.create') && <Button onClick={() => setCreate(true)}><Plus className="h-4 w-4" /> New project</Button>}
      />
      <StatTabs items={tabs} active={active} onSelect={(k) => (PROJECT_STATUSES.includes(k as never) ? set({ status: k, tab: '' }) : set({ tab: k === 'active' ? '' : k, status: '' }))} />
      <div className="mb-4 max-w-md">
        <Field label={<span className="sr-only">Search projects</span>} className="relative [&>label]:mb-0">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
          <Input
            type="search"
            value={q}
            className="pl-9"
            placeholder="Search by name, customer, phone, site or number…"
            onChange={(e) => {
              setQ(e.target.value)
              clearTimeout(t.current)
              t.current = setTimeout(() => set({ q: e.target.value.trim() }), 300)
            }}
          />
        </Field>
      </div>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : list.isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-52 rounded-panel" />)}
        </div>
      ) : !rows?.length ? (
        <Empty
          title={f.q ? 'No projects match' : f.status === 'Completed' ? 'No projects completed yet' : 'No projects yet'}
          icon={<FolderKanban className="h-6 w-6" />}
          action={can('projects.create') && !f.q ? <Button onClick={() => setCreate(true)}><Plus className="h-4 w-4" /> New project</Button> : undefined}
        >
          {f.q ? 'Try another search.' : 'Open a lead and tap Convert to project, or start one with New project.'}
        </Empty>
      ) : (
        <>
          <div className={cn('grid gap-3 sm:grid-cols-2 xl:grid-cols-3', list.isPlaceholderData && 'opacity-60')}>
            {rows.map((p) => <Card key={p.id} p={p} />)}
          </div>
          {list.data && list.data.meta.pages > 1 && (
            <div className="mt-4">
              <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => set({ page })} />
            </div>
          )}
        </>
      )}
      <ProjectForm open={create} onOpenChange={setCreate} />
    </div>
  )
}

import { useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, Kanban, List, Plus, Search, Trash2, Upload, UserPlus, X } from 'lucide-react'
import { api, download, get, post, qs } from '@/lib/api'
import { LEAD_STAGES, STAGE_COLOR, type Lead, type LeadStage, type Page } from '@/lib/types'
import { cn, fmtYmd, inr, inrShort, isRealDay, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Input, Select, Segmented } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, StatTabs, Avatar } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { errMsg, usePeople } from '../shared'
import { LeadForm } from './LeadForm'
import { LeadBoard } from './LeadBoard'
import { useLeadSheet } from './sheet-store'

type Stats = { stages: Record<LeadStage, { n: number; value: number }>; total: number; followUpsDue: number }
const PRI = { Hot: 'bad', Warm: 'warn', Cold: 'info' } as const

export default function LeadsPage() {
  const [sp, setSp] = useSearchParams()
  const openLead = useLeadSheet((s) => s.open)
  const qc = useQueryClient()
  const can = useCan()
  const confirm = useConfirm()
  const { data: people } = usePeople()
  const view = (sp.get('view') as 'list' | 'board') || (localStorage.getItem('leads:view') as 'list' | 'board') || 'list'
  const f = { q: sp.get('q') || '', stage: sp.get('stage') || '', priority: sp.get('priority') || '', assigneeId: sp.get('assigneeId') || '', due: sp.get('due') || '', source: sp.get('source') || '', from: isRealDay(sp.get('from')) ? sp.get('from')! : '', to: isRealDay(sp.get('to')) ? sp.get('to')! : '', sort: sp.get('sort') || '-createdAt', page: Number(sp.get('page') || 1) }
  const set = (patch: Record<string, string | number | undefined>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(patch)) v ? n.set(k, String(v)) : n.delete(k)
    if (!('page' in patch)) n.delete('page')
    setSp(n, { replace: true })
  }
  const [q, setQ] = useState(f.q)
  const qTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [form, setForm] = useState(false)
  const [importOpen, setImportOpen] = useState(false)

  const stats = useQuery({ queryKey: ['leads', 'stats'], queryFn: () => get<Stats>('/leads/stats') })
  const listParams = view === 'board' ? { ...f, stage: '', page: undefined, sort: undefined, view: 'board' } : { ...f, limit: 25 }
  const listKey = ['leads', 'list', listParams]
  const list = useQuery({ queryKey: listKey, queryFn: () => api<Page<Lead>>(`/leads${qs(listParams)}`), placeholderData: keepPreviousData })

  const bulk = useMutation({
    mutationFn: (body: { action: 'assign' | 'stage' | 'delete'; assigneeId?: string; stage?: string }) => post<{ updated: number }>('/leads/bulk', { ids: [...selected], ...body }),
    onSuccess: (r) => {
      toast.success(`${r.updated} lead(s) updated`)
      setSelected(new Set())
      qc.invalidateQueries({ queryKey: ['leads'] })
    },
    onError: errMsg,
  })

  const columns = useMemo<Column<Lead>[]>(
    () => [
      { key: 'no', header: '#', cell: (l) => <span className="font-bold text-faint">{l.leadNo}</span>, sort: 'leadNo', className: 'w-14' },
      {
        key: 'name',
        header: 'Lead',
        fixed: true,
        sort: 'firstName',
        cell: (l) => (
          <div className="min-w-0">
            <b className="block truncate">{[l.title, l.firstName, l.lastName].filter(Boolean).join(' ')}</b>
            <span className="block truncate text-xs text-dim">{[l.company, l.phone].filter(Boolean).join(' · ')}</span>
          </div>
        ),
      },
      { key: 'stage', header: 'Stage', cell: (l) => <Badge color={STAGE_COLOR[l.stage]}>{l.stage}</Badge> },
      { key: 'priority', header: 'Priority', cell: (l) => <Badge tone={PRI[l.priority]}>{l.priority}</Badge> },
      { key: 'value', header: 'Value', sort: 'value', cell: (l) => <span className="tabular-nums font-semibold">{inr(l.value)}</span>, className: 'text-right' },
      {
        key: 'followUp',
        header: 'Follow-up',
        sort: 'followUp',
        cell: (l) => (l.followUp ? <span className={cn('font-semibold', l.followUp <= ymd() && !l.stage.startsWith('Closed') && 'text-bad')}>{fmtYmd(l.followUp)}</span> : <span className="text-faint">—</span>),
      },
      { key: 'source', header: 'Source', cell: (l) => l.source || '—' },
      { key: 'interest', header: 'Interest', cell: (l) => l.interest || '—', hidden: true },
      { key: 'location', header: 'Location', cell: (l) => l.location || '—', hidden: true },
      { key: 'score', header: 'Score', sort: 'score', cell: (l) => l.score, hidden: true },
      {
        key: 'assignee',
        header: 'Assigned',
        cell: (l) =>
          l.assigneeId ? (
            <span className="flex items-center gap-2">
              <Avatar name={l.assigneeId.name} size="sm" />
              <span className="truncate">{l.assigneeId.name}</span>
            </span>
          ) : (
            '—'
          ),
      },
    ],
    [],
  )

  const tabs = [
    { key: '', label: 'All leads', value: stats.data?.total ?? '·' },
    ...LEAD_STAGES.map((s) => ({ key: s, label: s, value: stats.data?.stages[s]?.n ?? '·', color: STAGE_COLOR[s] })),
    { key: 'due', label: 'Follow-ups due', value: stats.data?.followUpsDue ?? '·', color: 'var(--bad)' },
  ]
  const setView = (v: 'list' | 'board') => {
    localStorage.setItem('leads:view', v)
    set({ view: v })
  }

  return (
    <div className="page-in">
      <PageHeader
        kicker="Pipeline"
        title="Leads"
        subtitle={stats.data ? `${stats.data.total} leads · ${inrShort(Object.entries(stats.data.stages).filter(([s]) => !s.startsWith('Closed')).reduce((a, [, v]) => a + v.value, 0))} open pipeline` : 'Track every enquiry from first call to closed deal'}
        actions={
          <>
            {can('leads.import') && (
              <Button variant="secondary" onClick={() => setImportOpen(true)}>
                <Upload className="h-4 w-4" /> Import
              </Button>
            )}
            {can('leads.export') && (
              <Button variant="secondary" onClick={() => download(`/leads/export${qs({ ...f, page: undefined, sort: undefined })}`, `leads-${ymd()}.csv`).catch(errMsg)}>
                <Download className="h-4 w-4" /> Export
              </Button>
            )}
            {can('leads.create') && (
              <Button onClick={() => setForm(true)}>
                <Plus className="h-4 w-4" /> New lead
              </Button>
            )}
          </>
        }
      />
      <StatTabs items={tabs} active={f.due ? 'due' : f.stage} onSelect={(k) => (k === 'due' ? set({ due: 'due', stage: '', view: 'list' }) : set({ stage: k, due: '', view: k ? 'list' : view }))} />

      <Panel>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-52 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                clearTimeout(qTimer.current)
                qTimer.current = setTimeout(() => set({ q: e.target.value }), 300)
              }}
              placeholder="Search name, company, phone, email or lead no…"
              className="pl-9"
              type="search"
            />
          </div>
          <Select value={f.priority} onChange={(e) => set({ priority: e.target.value })} className="w-auto" aria-label="Priority">
            <option value="">Any priority</option>
            <option>Hot</option>
            <option>Warm</option>
            <option>Cold</option>
          </Select>
          {people && people.length > 1 && (
            <Select value={f.assigneeId} onChange={(e) => set({ assigneeId: e.target.value })} className="w-auto" aria-label="Assigned to">
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
          {f.due && (
            <Button variant="soft" size="sm" onClick={() => set({ due: '' })}>
              Follow-ups {f.due} <X className="h-3.5 w-3.5" />
            </Button>
          )}
          {f.source && (
            <Button variant="soft" size="sm" onClick={() => set({ source: '' })} aria-label={`Remove filter: source ${f.source}`}>
              Source: {f.source} <X className="h-3.5 w-3.5" />
            </Button>
          )}
          {(f.from || f.to) && (
            <Button variant="soft" size="sm" onClick={() => set({ from: '', to: '' })} aria-label="Remove filter: created dates">
              Created {f.from === f.to ? fmtYmd(f.from) : `${f.from ? fmtYmd(f.from) : '…'} – ${f.to ? fmtYmd(f.to) : 'today'}`} <X className="h-3.5 w-3.5" />
            </Button>
          )}
          <Segmented value={view} onChange={setView} options={[{ value: 'list', label: <><List className="h-4 w-4" /> List</> }, { value: 'board', label: <><Kanban className="h-4 w-4" /> Board</> }]} />
        </div>

        {selected.size > 0 && view === 'list' && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-tint px-3 py-2 text-[13px]">
            <b className="text-accent">{selected.size} selected</b>
            <span className="flex-1" />
            {can('leads.assign') && (
              <Select className="h-8 w-auto text-xs" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'assign', assigneeId: e.target.value })} aria-label="Assign selected">
                <option value="">Assign to…</option>
                {people?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )}
            <Select className="h-8 w-auto text-xs" value="" onChange={(e) => e.target.value && bulk.mutate({ action: 'stage', stage: e.target.value })} aria-label="Move selected to stage">
              <option value="">Move to stage…</option>
              {LEAD_STAGES.filter((s) => s !== 'Closed Lost').map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
            {can('leads.delete') && (
              <Button
                size="sm"
                variant="danger"
                onClick={async () => {
                  if ((await confirm({ title: `Archive ${selected.size} lead(s)?`, body: 'Archived leads are hidden from lists and reports.', confirm: 'Archive', danger: true })).ok) bulk.mutate({ action: 'delete' })
                }}
              >
                <Trash2 className="h-3.5 w-3.5" /> Archive
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </div>
        )}

        {list.error ? (
          <ErrorState error={list.error} onRetry={list.refetch} />
        ) : view === 'board' ? (
          list.data ? (
            <LeadBoard leads={list.data.data} queryKey={listKey} />
          ) : (
            <div className="h-64 animate-pulse rounded-2xl bg-s2" />
          )
        ) : (
          <>
            <DataTable
              id="leads"
              rows={list.data?.data}
              columns={columns}
              loading={list.isLoading}
              onRowClick={(l) => openLead(l.id)}
              selectable={can('leads.edit')}
              selected={selected}
              onSelectedChange={setSelected}
              sort={f.sort}
              onSort={(s) => set({ sort: s })}
              empty={
                <Empty
                  title={f.q || f.stage || f.priority ? 'No leads match these filters' : 'No leads yet'}
                  action={can('leads.create') && !f.q ? <Button onClick={() => setForm(true)}><UserPlus className="h-4 w-4" /> Add your first lead</Button> : undefined}
                >
                  {f.q || f.stage || f.source || f.due || f.from || f.to ? 'Try clearing a filter.' : 'Add enquiries manually or import a CSV.'}
                </Empty>
              }
            />
            {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(p) => set({ page: p })} />}
          </>
        )}
      </Panel>
      <LeadForm open={form} onOpenChange={setForm} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </div>
  )
}

function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [file, setFile] = useState<File | null>(null)
  const [report, setReport] = useState<{ created: number; duplicates: number; invalid: number; errors: { row: number; error: string }[] } | null>(null)
  const m = useMutation({
    mutationFn: async () => {
      const fd = new FormData()
      fd.append('file', file!)
      return (await api<{ data: NonNullable<typeof report> }>('/leads/import', { form: fd })).data
    },
    onSuccess: (r) => {
      setReport(r)
      qc.invalidateQueries({ queryKey: ['leads'] })
    },
    onError: errMsg,
  })
  const close = (o: boolean) => {
    if (!o) {
      setFile(null)
      setReport(null)
    }
    onOpenChange(o)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Import leads from CSV"
      description="Columns: Name (or First name, Last name), Phone, Email, Company, Location, Source, Interest, Value. Rows matching an existing phone or email are skipped."
      footer={
        report ? (
          <Button onClick={() => close(false)}>Done</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => close(false)}>
              Cancel
            </Button>
            <Button disabled={!file} loading={m.isPending} onClick={() => m.mutate()}>
              Import
            </Button>
          </>
        )
      }
    >
      {report ? (
        <div className="space-y-3 text-[13.5px]">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-ok-d p-3 text-ok"><b className="block text-2xl">{report.created}</b>created</div>
            <div className="rounded-xl bg-warn-d p-3 text-warn"><b className="block text-2xl">{report.duplicates}</b>duplicates</div>
            <div className="rounded-xl bg-bad-d p-3 text-bad"><b className="block text-2xl">{report.invalid}</b>invalid</div>
          </div>
          {report.errors.length > 0 && (
            <ul className="max-h-40 overflow-y-auto rounded-xl bg-s2 p-3 text-xs">
              {report.errors.map((e, i) => (
                <li key={i}>Row {e.row}: {e.error}</li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-line px-6 py-10 text-center hover:border-accent">
          <Upload className="h-7 w-7 text-accent" />
          <b>{file ? file.name : 'Choose a .csv file'}</b>
          <span className="text-xs text-faint">Up to 5,000 rows · 5 MB</span>
          <input type="file" accept=".csv,text/csv" hidden onChange={(e) => setFile(e.target.files?.[0] || null)} />
        </label>
      )}
    </Dialog>
  )
}

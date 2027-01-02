import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Download, Inbox, MessageSquare, Paperclip, Search, Settings, TriangleAlert } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { ago, cn, downloadBlob, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import type { Person } from '../types'
import { Figure } from '../ui'
import { asId, plural, useDebounced, usePage } from '../util'
import { SettingsDialog } from './SettingsDialog'
import { TicketSheet } from './TicketSheet'
import { useGrievanceSettings } from './hooks'
import type { InboxResult, InboxRow, Status } from './types'
import { ConfidentialBadge, StatusBadge, TicketPriorityBadge } from './ui'
import { fileNameOf } from './util'

const SORTS = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'activity', label: 'Latest activity' },
  { value: 'priority', label: 'Highest priority' },
]

/**
 * Complaints & Grievances: the inbox of HR and the Super Admin. It lists only the tickets the server lets the person read (the
 * counts follow the same rule), with filters, sorting and paging, and a panel for one ticket. A link from a notification
 * (?ticket=<id>) opens that ticket. Opening a ticket is recorded in the audit history.
 */
export default function GrievancesPage() {
  const [params, setParams] = useSearchParams()
  const linked = asId(params.get('ticket'))
  const [f, setF] = useState({ status: '', category: '', priority: '', kind: '', assignedTo: '', sort: 'newest' })
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const filters = { ...f, q }
  const [page, setPage] = usePage(JSON.stringify(filters))
  const [settings, setSettings] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [officers, setOfficers] = useState<Record<string, Person>>({})
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }))

  const list = useQuery({
    queryKey: ['hrms', 'grievances', 'list', { ...filters, page }],
    queryFn: () => api<InboxResult>(`/hrms/grievances${qs({ ...filters, page })}`),
    placeholderData: keepPreviousData,
  })
  const contact = useGrievanceSettings()
  const d = list.data?.data
  const meta = list.data?.meta
  const c = d?.counts
  const filtered = Boolean(f.status || f.category || f.priority || f.kind || f.assignedTo || q)

  // The officers for the "assigned to" filter are the ones the inbox has shown so far: the server has no separate list of them.
  // (State adjusted while rendering, the way React asks for a value that follows from props and earlier state.)
  const seen = (d?.items || []).flatMap((i) => (i.assignedTo ? [i.assignedTo] : []))
  if (seen.some((p) => !officers[p.id])) setOfficers({ ...officers, ...Object.fromEntries(seen.map((p) => [p.id, p])) })

  const setLinked = (id: string | null) => setParams(id ? { ticket: id } : {}, { replace: true })

  const exportCsv = async () => {
    setExporting(true)
    try {
      const res = await api<Response>(`/hrms/grievances/export${qs(filters)}`, { raw: true })
      const blob = await res.blob()
      // The server says how many rows the file holds and whether it stopped at its limit; the lines are counted only when it does not say.
      const said = Number(res.headers.get('X-Row-Count'))
      const rows = res.headers.has('X-Row-Count') && Number.isFinite(said) ? said : Math.max(0, (await blob.text()).split('\n').filter((l) => l.trim()).length - 1)
      downloadBlob(blob, fileNameOf(res, `grievances-${ymd()}.csv`))
      if (res.headers.get('X-Truncated') === 'true') toast.warning(`The file holds only the first ${plural(rows, 'ticket')}: more match. Narrow the filters and export again for the rest. It has no employee names and no text, and the export is recorded in the audit history.`)
      else toast.success(`Exported ${plural(rows, 'ticket')}. The file has no employee names and no text. The export is recorded in the audit history.`)
    } catch (e) {
      errMsg(e)
    } finally {
      setExporting(false)
    }
  }

  const statuses = (d?.statuses || []).filter((s) => s.key !== 'acknowledged' || (c?.byStatus.acknowledged || 0) > 0)
  const s = contact.data

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Complaints & Grievances"
        subtitle="Feedback and complaints from employees, for the tickets you are allowed to read. A confidential ticket shows no subject and no name here until you open it."
        actions={<Button variant="secondary" onClick={() => setSettings(true)}><Settings className="h-4 w-4" /> Settings</Button>}
      />
      <div className="space-y-4">
        {s && !s.escalationUserId && (
          <div role="status" className="flex flex-wrap items-center gap-3 rounded-panel border border-warn/30 bg-warn-d px-4 py-3 text-[13px] text-warn">
            <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
            <p className="min-w-[min(100%,16rem)] flex-1"><b>No escalation contact is named.</b> Until one is, a complaint about HR is read by the Super Admin alone, and a complaint about the Super Admin by HR alone.{s.canEdit ? '' : ' Only the Super Admin can name one.'}</p>
            <Button size="sm" variant="secondary" className="max-sm:h-9" onClick={() => setSettings(true)}>{s.canEdit ? 'Name a contact' : 'See the settings'}</Button>
          </div>
        )}
        {s?.needsAttention && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-panel border border-bad/30 bg-bad-d px-4 py-3 text-[13px] text-bad">
            <TriangleAlert className="h-4 w-4 shrink-0" aria-hidden />
            <p className="min-w-[min(100%,16rem)] flex-1"><b>The escalation contact can no longer open complaints.</b> {s.escalationUser?.name || 'The person named'} is no longer an active HR officer or Super Admin.</p>
            <Button size="sm" variant="secondary" className="max-sm:h-9" onClick={() => setSettings(true)}>{s.canEdit ? 'Choose another' : 'See the settings'}</Button>
          </div>
        )}

        {c && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" aria-label="The numbers">
            <Figure label="Open tickets" value={c.open} />
            <Figure label="Not assigned (open)" value={c.unassigned} tone={c.unassigned ? 'warn' : 'ok'} />
            <Figure label="Assigned to you (open)" value={c.assignedToMe} />
            <Figure label="Urgent (open)" value={c.urgent} tone={c.urgent ? 'bad' : 'ok'} />
            <Figure label="Reopening asked for" value={c.reopenRequests} tone={c.reopenRequests ? 'warn' : 'ok'} />
          </div>
        )}

        <Panel pad={false}>
          <div className="space-y-3 border-b border-line p-4 md:p-5">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show tickets that are">
              <Chip on={!f.status} onClick={() => set('status', '')} label="All" count={c?.total} />
              {statuses.map((x) => <Chip key={x.key} on={f.status === x.key} onClick={() => set('status', f.status === x.key ? '' : x.key)} label={x.label} count={c?.byStatus[x.key as Status]} />)}
            </div>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
              <Select value={f.category} onChange={(e) => set('category', e.target.value)} aria-label="Category">
                <option value="">All categories</option>
                {(d?.categories || []).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </Select>
              <Select value={f.kind} onChange={(e) => set('kind', e.target.value)} aria-label="Kind">
                <option value="">All kinds</option>
                {(d?.kinds || []).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </Select>
              <Select value={f.priority} onChange={(e) => set('priority', e.target.value)} aria-label="Priority">
                <option value="">Any priority</option>
                {(d?.priorities || []).map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
              </Select>
              <Select value={f.assignedTo} onChange={(e) => set('assignedTo', e.target.value)} aria-label="Assigned officer">
                <option value="">Anyone</option>
                <option value="me">Assigned to me</option>
                <option value="none">Not assigned</option>
                {Object.values(officers).length > 0 && (
                  <optgroup label="Officers with tickets">
                    {Object.values(officers).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </optgroup>
                )}
              </Select>
              <Select value={f.sort} onChange={(e) => set('sort', e.target.value)} aria-label="Sort by">
                {SORTS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-80">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
                <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by ticket id or subject" aria-label="Search tickets" aria-describedby="grievance-search-help" className="pl-9" />
              </div>
              {filtered && <Button size="sm" variant="ghost" className="max-sm:h-9" onClick={() => { setF({ status: '', category: '', priority: '', kind: '', assignedTo: '', sort: f.sort }); setSearch('') }}>Clear the filters</Button>}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Link to="/hrms/audit" className="inline-flex h-9 items-center rounded-lg px-2 text-xs font-bold text-accent hover:underline">See the audit history</Link>
                <Button variant="secondary" size="sm" className="max-sm:h-9" onClick={() => void exportCsv()} loading={exporting} aria-describedby="grievance-export-help"><Download className="h-4 w-4" /> Export CSV</Button>
              </div>
            </div>
            <p id="grievance-search-help" className="text-xs text-faint">Finds a ticket id, or the subject of an ordinary ticket. A confidential ticket’s subject is not searchable.</p>
            <p id="grievance-export-help" className="text-xs text-faint">The CSV has no employee names and no text: only the ticket id, kind, category, whether it is confidential, priority, status, dates and the assigned officer’s name, for the tickets you can read and the filters above. Each export, and each opening of a ticket, is recorded in the audit history.</p>
          </div>

          <div className="p-2 md:p-3">
            <p className="sr-only" role="status">{meta ? `${plural(meta.total, 'ticket')} shown` : ''}</p>
            {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
              filtered ? (
                <Empty title="No tickets match" icon={<Search className="h-6 w-6" />}>Try other filters or another word. The counts above are for every ticket you can read.</Empty>
              ) : (
                <Empty title="No tickets to read yet" icon={<Inbox className="h-6 w-6" />}>When an employee sends feedback or a complaint you may read, it appears here and you get a notification in the app.</Empty>
              )
            ) : (
              <>
                <ul className="divide-y divide-line" aria-label="Tickets">
                  {d.items.map((t) => <Row key={t.id} t={t} onOpen={() => setLinked(t.id)} />)}
                </ul>
                {meta && <div className="px-2 pb-2"><Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} /></div>}
              </>
            )}
          </div>
        </Panel>
      </div>
      {linked && <TicketSheet id={linked} latest={d?.items.find((i) => i.id === linked)?.lastActivityAt} onClose={() => setLinked(null)} />}
      {settings && <SettingsDialog onClose={() => setSettings(false)} />}
    </div>
  )
}

function Chip({ on, onClick, label, count }: { on: boolean; onClick: () => void; label: string; count?: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={cn('inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-bold transition', on ? 'border-accent bg-tint text-accent' : 'border-line bg-surface text-dim hover:bg-hover hover:text-fg')}
    >
      {label}
      {count !== undefined && <span className={cn('rounded-full px-1.5 text-[11px]', on ? 'bg-accent text-accent-fg' : 'bg-s2')}>{count}</span>}
    </button>
  )
}

function Row({ t, onOpen }: { t: InboxRow; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-label={`${t.ticketId}: ${t.subject ?? 'a confidential ticket'}, ${t.statusLabel}, ${t.priority} priority${t.sensitive ? ', confidential' : ''}${t.reopenPending ? ', reopening asked for' : ''}, ${t.submittedBy ? `from ${t.submittedBy.name}, ` : ''}${t.assignedTo ? `assigned to ${t.assignedTo.name}` : 'not assigned'}. Open it`}
        className="flex w-full flex-col gap-1.5 rounded-xl px-3 py-3.5 text-left hover:bg-hover"
      >
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono text-xs font-bold text-dim">{t.ticketId}</span>
          <Badge>{t.kindLabel}</Badge>
          <StatusBadge status={t.status} label={t.statusLabel} />
          <TicketPriorityBadge priority={t.priority} />
          {t.sensitive && <ConfidentialBadge />}
        </span>
        {t.subject !== null ? (
          <b className="break-words text-[14.5px]">{t.subject}</b>
        ) : (
          <b className="text-[14.5px] italic text-dim">Subject hidden until you open it</b>
        )}
        <span className="flex max-w-full flex-wrap items-center gap-x-4 gap-y-0.5 text-xs text-dim [&>span]:min-w-0 [&>span]:max-w-full [&>span]:[overflow-wrap:anywhere]">
          <span>{t.categoryLabel}</span>
          <span>{t.submittedBy ? `From ${t.submittedBy.name}` : 'Sender shown when opened'}</span>
          <span className={cn(!t.assignedTo && 'font-semibold text-warn')}>{t.assignedTo ? `Assigned to ${t.assignedTo.name}` : 'Not assigned'}</span>
          <span>Sent {ago(t.createdAt)}</span>
          {t.lastActivityAt !== t.createdAt && <span>Last activity {ago(t.lastActivityAt)}</span>}
          {t.messages > 0 && <span className="inline-flex items-center gap-1"><MessageSquare className="h-3.5 w-3.5" aria-hidden /> {plural(t.messages, 'message')}</span>}
          {t.attachments > 0 && <span className="inline-flex items-center gap-1"><Paperclip className="h-3.5 w-3.5" aria-hidden /> {plural(t.attachments, 'file')}</span>}
        </span>
      </button>
    </li>
  )
}

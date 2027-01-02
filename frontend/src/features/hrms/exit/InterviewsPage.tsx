import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CalendarPlus, MessagesSquare, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Figure } from '../ui'
import { fmtWhen, useDebounced, usePage } from '../util'
import { InterviewSheet, ScheduleDialog } from './InterviewSheet'
import type { InterviewList, InterviewRow, Listed } from './types'
import { Callout, SEG_TOUCH, TableOrCards } from './ui'
import { fmtDay, interviewWord, plural, useParam, useUrlId, who } from './util'

const STATUSES = ['all', 'scheduled', 'completed'] as const
type Tab = (typeof STATUSES)[number]

/** A state of an interview, with the flag for one that is today. */
function InterviewBadge({ r }: { r: InterviewRow }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <Badge tone={r.status === 'completed' ? 'ok' : 'info'}>{interviewWord(r)}</Badge>
      {r.dueToday && r.status === 'scheduled' && <Badge tone="warn">Today</Badge>}
    </span>
  )
}

/**
 * Exit Interviews (HR and the Super Admin only). The list carries no word of what was said: it holds who, when, by whom and the status. An
 * interview opens in a panel on a press, and every opening is recorded by the server.
 */
export default function InterviewsPage() {
  const [tab, setTab] = useParam<Tab>('status', STATUSES, 'all')
  const [open, setOpen] = useUrlId('case')
  const [search, setSearch] = useState('')
  const [scheduling, setScheduling] = useState(false)
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([tab, q]))
  const list = useQuery({
    queryKey: ['hrms', 'exit', 'interviews', { tab, q, page }],
    queryFn: () => api<Listed<InterviewList>>(`/hrms/exits/interviews${qs({ status: tab === 'all' ? '' : tab, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts
  // The row is what the list on this page holds; a case that is not on it (another page, another tab, a link from elsewhere) has none, and the panel
  // then takes the person and the last working day from its own answer (the interview read names its case).
  const row = d?.items.find((r) => r.caseId === open)
  const filtered = Boolean(q || tab !== 'all')

  const columns: Column<InterviewRow>[] = [
    { key: 'employee', header: 'Employee', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{r.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{[r.employee?.employeeCode, r.caseNo].filter(Boolean).join(' · ')}</small></span> },
    { key: 'status', header: 'Interview', fixed: true, cell: (r) => <InterviewBadge r={r} /> },
    { key: 'when', header: 'Scheduled for', cell: (r) => (r.scheduledFor ? fmtWhen(r.scheduledFor) : 'No day fixed') },
    { key: 'by', header: 'Interviewer', cell: (r) => r.conductedBy?.name || <span className="text-faint">Not set</span> },
    { key: 'held', header: 'Held on', cell: (r) => (r.conductedOn ? fmtDay(r.conductedOn) : '—') },
    { key: 'last', header: 'Last working day', cell: (r) => fmtDay(r.lastWorkingDay) },
  ]
  const scheduleButton = <Button onClick={() => setScheduling(true)}><CalendarPlus className="h-4 w-4" aria-hidden /> Schedule an interview</Button>
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Exit Interviews"
        subtitle="Schedule the interview, record what was said and the answer on hiring them again. Only HR and the Super Admin see this, and the employee is told nothing."
        actions={scheduleButton}
      />
      <div className="space-y-4">
        <Callout title="Confidential">This list shows who, when and by whom, never what was said. Opening an interview is recorded, and opening its private notes is recorded again.</Callout>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label="Interview counts">
          <Figure label="Not held yet" value={c ? c.scheduled : '…'} />
          <Figure label="Completed" value={c ? c.completed : '…'} tone={c?.completed ? 'ok' : undefined} />
        </div>
        <Segmented
          className={SEG_TOUCH}
          tabs
          label="Interview status"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: `All${c ? ` (${c.scheduled + c.completed})` : ''}` },
            { value: 'scheduled', label: `Not held yet${c ? ` (${c.scheduled})` : ''}` },
            { value: 'completed', label: `Completed${c ? ` (${c.completed})` : ''}` },
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee code or case number" aria-label="Search the interviews" className="pl-9" maxLength={100} />
            </div>
          </Field>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
          <Panel>
            <Empty title={filtered ? 'No interview matches' : 'No exit interview yet'} icon={<MessagesSquare className="h-6 w-6" />} action={filtered ? <Button variant="secondary" onClick={() => { setTab('all'); setSearch('') }}>Clear the filters</Button> : scheduleButton}>
              {filtered ? 'Try fewer filters or other words.' : 'Choose a resignation and fix a day and time for the interview.'}
            </Empty>
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-exit-interviews"
              label="Exit interviews"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpen(r.caseId)}
              openLabel={(r) => `${r.employee?.name || 'A former employee'}, ${r.caseNo}, ${interviewWord(r).toLowerCase()}${r.dueToday && r.status === 'scheduled' ? ', today' : ''}: open the interview`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.caseNo}</b><InterviewBadge r={r} /></span>
                  <b className="wrap-anywhere text-[14px]">{who(r.employee, 'A former employee')}</b>
                  <span className="text-xs text-dim">{r.status === 'completed' ? `Held ${fmtDay(r.conductedOn)}` : r.scheduledFor ? fmtWhen(r.scheduledFor) : 'No day fixed'}{r.conductedBy ? ` · ${r.conductedBy.name}` : ''}</span>
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'interview')} shown</p>
          </>
        )}
      </div>
      {open && <InterviewSheet key={open} id={open} row={row} onClose={() => setOpen(null)} />}
      {scheduling && <ScheduleDialog target={null} onClose={() => setScheduling(false)} onDone={(id) => { setScheduling(false); setOpen(id) }} />}
    </div>
  )
}

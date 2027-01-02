import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { CalendarClock, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useBranches } from '../../settings/Branches'
import { Figure } from '../ui'
import { useDebounced, usePage } from '../util'
import { CaseSheet } from './CaseSheet'
import type { ExitRow, Listed, NoticeList } from './types'
import { Callout, NoticeBadge, ProgressBar, SEG_TOUCH, StatusBadge, TableOrCards } from './ui'
import { KIND_WORDS, fmtDay, noticeWords, plural, useParam, useUrlId, who } from './util'

const STATES = ['open', 'serving', 'last_day', 'overdue', 'completed', 'withdrawn'] as const
type Tab = (typeof STATES)[number]
const WITHIN = [7, 14, 30]

/**
 * Notice Period Tracking (HR and the Super Admin only): who is serving notice, whose last working day is today, and whose has passed while the case
 * is still open. The days left are the server's (worked out from the last working day and today in India), never counted here. A row opens the case
 * in place (and a link with ?exit=<id> opens it too).
 */
export default function NoticePage() {
  const [tab, setTab] = useParam<Tab>('state', STATES, 'open')
  const [open, setOpen] = useUrlId('exit')
  const [search, setSearch] = useState('')
  const [branchId, setBranchId] = useState('')
  const [within, setWithin] = useState('')
  const branches = useBranches()
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([tab, q, branchId, within]))
  const list = useQuery({
    queryKey: ['hrms', 'exit', 'notice', { tab, q, branchId, within, page }],
    queryFn: () => api<Listed<NoticeList>>(`/hrms/exits/notice${qs({ state: tab === 'open' ? '' : tab, q, branchId, endingWithin: within, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts
  const filtered = Boolean(q || branchId || within || tab !== 'open')
  const clear = () => { setTab('open'); setSearch(''); setBranchId(''); setWithin('') }

  const columns: Column<ExitRow>[] = [
    { key: 'employee', header: 'Employee', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{r.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{[r.employee?.employeeCode, r.caseNo].filter(Boolean).join(' · ')}</small></span> },
    { key: 'last', header: 'Last working day', fixed: true, cell: (r) => <span className="block"><b className="block font-semibold">{fmtDay(r.lastWorkingDay)}</b><small className="text-xs text-faint">{KIND_WORDS[r.lastDayKind]}</small></span> },
    { key: 'left', header: 'Days left', cell: (r) => <NoticeBadge state={r.noticeState} daysLeft={r.daysLeft} /> },
    { key: 'days', header: 'Notice period', cell: (r) => (r.noticeWaived ? 'Waived' : plural(r.noticeDays, 'day')) },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} label={r.statusLabel} /> },
    { key: 'clearance', header: 'Clearance', cell: (r) => (r.clearance ? <ProgressBar p={r.clearance} compact /> : '—') },
  ]

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Notice Period Tracking"
        subtitle="Who is serving notice, whose last working day is today, and whose has passed. The days are counted by the server in India time."
      />
      <div className="space-y-4">
        <Callout title="How the days are counted">The last working day is the proposed one until the Super Admin confirms it when approving (or shortens it by waiving the notice). The days left are the days from today to that day.</Callout>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label="Notice counts">
          <Figure label="Open cases" value={c ? c.open : '…'} />
          <Figure label="Serving notice" value={c ? c.serving : '…'} />
          <Figure label="Last working day today" value={c ? c.lastDay : '…'} tone={c?.lastDay ? 'warn' : undefined} />
          <Figure label="Past the last working day" value={c ? c.overdue : '…'} tone={c?.overdue ? 'bad' : undefined} />
        </div>
        <Segmented
          className={SEG_TOUCH}
          tabs
          label="Notice state"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'open', label: `Open${c ? ` (${c.open})` : ''}` },
            { value: 'serving', label: `Serving notice${c ? ` (${c.serving})` : ''}` },
            { value: 'last_day', label: `Last working day today${c ? ` (${c.lastDay})` : ''}` },
            { value: 'overdue', label: `Overdue${c ? ` (${c.overdue})` : ''}` },
            { value: 'completed', label: 'Completed' },
            { value: 'withdrawn', label: 'Withdrawn' },
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee code or case number" aria-label="Search the notice list" className="pl-9" maxLength={100} />
            </div>
          </Field>
          <Field label="Branch">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches</option>
              {(branches.data || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Last working day" hint="From today, not earlier.">
            <Select value={within} onChange={(e) => setWithin(e.target.value)}>
              <option value="">Any day</option>
              {WITHIN.map((n) => <option key={n} value={n}>Within the next {n} days</option>)}
            </Select>
          </Field>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
          <Panel>
            <Empty title={filtered ? 'No case matches' : 'Nobody is serving notice'} icon={<CalendarClock className="h-6 w-6" />} action={filtered ? <Button variant="secondary" onClick={clear}>Clear the filters</Button> : undefined}>
              {filtered ? 'Try fewer filters or other words.' : 'When a resignation is recorded, it is followed here until it is completed or withdrawn.'}
            </Empty>
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-exit-notice"
              label="Notice periods"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpen(r.id)}
              openLabel={(r) => `${r.employee?.name || 'A former employee'}, ${r.caseNo}, ${noticeWords(r.noticeState, r.daysLeft)}, last working day ${fmtDay(r.lastWorkingDay)}: open`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.caseNo}</b><NoticeBadge state={r.noticeState} daysLeft={r.daysLeft} /><StatusBadge status={r.status} label={r.statusLabel} /></span>
                  <b className="wrap-anywhere text-[14px]">{who(r.employee, 'A former employee')}</b>
                  <span className="text-xs text-dim">Last working day {fmtDay(r.lastWorkingDay)} ({KIND_WORDS[r.lastDayKind]}) · {r.noticeWaived ? 'notice waived' : `${plural(r.noticeDays, 'day')} of notice`}</span>
                  {r.clearance && <ProgressBar p={r.clearance} />}
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'case')} shown</p>
          </>
        )}
      </div>
      {open && <CaseSheet key={open} id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus, Search, Settings2, UserRoundX } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Checkbox, Field, Input, Segmented, Select } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useBranches } from '../../settings/Branches'
import { Figure } from '../ui'
import { useDebounced, usePage } from '../util'
import { CaseSheet } from './CaseSheet'
import { RecordDialog } from './RecordDialog'
import { SettingsSheet } from './SettingsSheet'
import type { CaseStatus, ExitList, ExitRow, Listed } from './types'
import { Callout, NoticeBadge, ProgressBar, SEG_TOUCH, StatusBadge, TableOrCards } from './ui'
import { KIND_WORDS, STATUS_WORDS, fmtDay, noticeWords, plural, useParam, useUrlId, who } from './util'

const STATUSES = ['all', 'recorded', 'under_review', 'approved', 'completed', 'withdrawn'] as const
type Tab = (typeof STATUSES)[number]

/**
 * Resignations (HR and the Super Admin only): every resignation the company has recorded, where each stands, and who is serving notice. Recording
 * one is HR's act on the employee's behalf; the employee has no page and is told nothing. A link from a notification (?exit=<id>) opens that case.
 * Every count, date and step is the server's: this page shows them and does not work them out.
 */
export default function ResignationsPage() {
  const [tab, setTab] = useParam<Tab>('status', STATUSES, 'all')
  const [open, setOpen] = useUrlId('exit')
  const [search, setSearch] = useState('')
  const [branchId, setBranchId] = useState('')
  const [overdue, setOverdue] = useState(false)
  const [recording, setRecording] = useState(false)
  const [settings, setSettings] = useState(false)
  const branches = useBranches()
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([tab, q, branchId, overdue]))
  const list = useQuery({
    queryKey: ['hrms', 'exit', 'list', { tab, q, branchId, overdue, page }],
    queryFn: () => api<Listed<ExitList>>(`/hrms/exits${qs({ status: tab === 'all' ? '' : tab, q, branchId, overdue: overdue ? 'true' : '', page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts
  const statusLabel = (s: CaseStatus) => d?.statuses.find((x) => x.key === s)?.label || STATUS_WORDS[s]
  const filtered = Boolean(q || branchId || overdue || tab !== 'all')
  const clear = () => { setTab('all'); setSearch(''); setBranchId(''); setOverdue(false) }

  const columns: Column<ExitRow>[] = [
    { key: 'case', header: 'Case', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block whitespace-nowrap">{r.caseNo}</b>{r.sample && <small className="text-xs text-faint">Sample data</small>}</span> },
    { key: 'employee', header: 'Employee', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{r.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{[r.employee?.employeeCode, r.employee?.title].filter(Boolean).join(' · ')}</small></span> },
    { key: 'status', header: 'Status', cell: (r) => <StatusBadge status={r.status} label={r.statusLabel} /> },
    { key: 'last', header: 'Last working day', cell: (r) => <span className="block"><b className="block font-semibold">{fmtDay(r.lastWorkingDay)}</b><small className="text-xs text-faint">{KIND_WORDS[r.lastDayKind]}</small></span> },
    { key: 'notice', header: 'Notice', cell: (r) => <NoticeBadge state={r.noticeState} daysLeft={r.daysLeft} /> },
    { key: 'reason', header: 'Reason', cell: (r) => <span className="wrap-anywhere">{r.reason.label}</span> },
    { key: 'clearance', header: 'Clearance', cell: (r) => (r.clearance ? <ProgressBar p={r.clearance} compact /> : '—') },
  ]

  const recordButton = <Button onClick={() => setRecording(true)}><Plus className="h-4 w-4" aria-hidden /> Record a resignation</Button>
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Resignations"
        subtitle="Record a resignation, review it, have the Super Admin approve it, and follow the employee through notice, handover and clearance to the last day. Only HR and the Super Admin see these pages."
        actions={
          <>
            <Button variant="secondary" onClick={() => setSettings(true)}><Settings2 className="h-4 w-4" aria-hidden /> Settings</Button>
            {recordButton}
          </>
        }
      />
      <div className="space-y-4">
        <Callout title="Private to HR and the Super Admin">The employee has no page for their own exit and is not told about the resignation. Nothing here is sent by email, text or WhatsApp; HR and the Super Admin are told in the app. The one thing the employee sees is the "document is ready with HR" notice when a letter is released.</Callout>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" role="group" aria-label="Resignation counts">
          <Figure label="Open cases" value={c ? c.open : '…'} />
          <Figure label="Waiting for review" value={c ? c.recorded : '…'} tone={c?.recorded ? 'warn' : undefined} />
          <Figure label="Waiting for approval" value={c ? c.under_review : '…'} tone={c?.under_review ? 'warn' : undefined} />
          <Figure label="Serving notice" value={c ? c.approved : '…'} />
          <Figure label="Past the last working day" value={c ? c.overdue : '…'} tone={c?.overdue ? 'bad' : undefined} />
        </div>
        <Segmented
          className={SEG_TOUCH}
          tabs
          label="Status"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'all', label: `All${c ? ` (${c.all})` : ''}` },
            ...STATUSES.filter((s): s is CaseStatus => s !== 'all').map((s) => ({ value: s as Tab, label: `${statusLabel(s)}${c ? ` (${c[s]})` : ''}` })),
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee code or case number" aria-label="Search the resignations" className="pl-9" maxLength={100} />
            </div>
          </Field>
          <Field label="Branch">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches</option>
              {(branches.data || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <div className="flex items-end pb-2">
            <Checkbox checked={overdue} onChange={setOverdue} label="Only cases past their last working day" className="min-h-9" />
          </div>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
          <Panel>
            {c?.all === 0 && !filtered ? (
              <Empty title="No resignation has been recorded yet" icon={<UserRoundX className="h-6 w-6" />} action={recordButton}>
                When an employee resigns, record it here: choose the employee, the dates and the reason.
              </Empty>
            ) : (
              <Empty title="No resignation matches" icon={<Search className="h-6 w-6" />} action={filtered ? <Button variant="secondary" onClick={clear}>Clear the filters</Button> : undefined}>
                {filtered ? 'Try fewer filters or other words.' : 'Nothing is recorded in this group.'}
              </Empty>
            )}
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-exits"
              label="Resignations"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpen(r.id)}
              openLabel={(r) => `${r.caseNo}, ${r.employee?.name || 'a former employee'}, ${r.statusLabel}, ${noticeWords(r.noticeState, r.daysLeft)}: open`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.caseNo}</b><StatusBadge status={r.status} label={r.statusLabel} /><NoticeBadge state={r.noticeState} daysLeft={r.daysLeft} />{r.sample && <small className="text-xs text-faint">Sample data</small>}</span>
                  <b className="wrap-anywhere text-[14px]">{who(r.employee, 'A former employee')}</b>
                  <span className="text-xs text-dim">Last working day {fmtDay(r.lastWorkingDay)} ({KIND_WORDS[r.lastDayKind]}) · {r.reason.label}</span>
                  {r.clearance && <ProgressBar p={r.clearance} />}
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'resignation')} shown</p>
          </>
        )}
      </div>
      {open && <CaseSheet key={open} id={open} onClose={() => setOpen(null)} />}
      {recording && <RecordDialog onClose={() => setRecording(false)} onDone={(made) => { setRecording(false); setOpen(made.id) }} />}
      {settings && <SettingsSheet onClose={() => setSettings(false)} />}
    </div>
  )
}

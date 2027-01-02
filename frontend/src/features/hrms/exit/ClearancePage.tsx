import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ListChecks, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useBranches } from '../../settings/Branches'
import { Figure } from '../ui'
import { useDebounced, usePage } from '../util'
import { ClearanceSheet } from './ClearanceSheet'
import { PersonPicker, type PickedPerson } from './pickers'
import type { ClearanceList, ClearanceRow, ExitRow, Listed, NoticeList } from './types'
import { Callout, ProgressBar, SEG_TOUCH, StatusBadge, TableOrCards } from './ui'
import { fmtDay, holdingText, plural, useParam, useUrlId, who } from './util'

const VIEWS = ['items', 'cases'] as const
type View = (typeof VIEWS)[number]
type Row = ClearanceRow & { id: string }

/**
 * Exit Clearance (HR and the Super Admin only): the clearance items still pending across the open resignations, and the counted progress of each case
 * ("3 of 10 completed, 30%"). What an item is now is worked out by the server from the asset register, the CRM and the interview; the progress is
 * counted, never typed. A row opens the case's ten items (and a link with ?case=<id> does too).
 */
export default function ClearancePage() {
  const [view, setView] = useParam<View>('view', VIEWS, 'items')
  const [open, setOpen] = useUrlId('case')
  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Exit Clearance"
        subtitle="Ten things must be cleared before an exit can be completed: the work, the customers, the assets, the accounts and the interview. Only HR and the Super Admin see this page."
      />
      <div className="space-y-4">
        <Segmented
          className={SEG_TOUCH}
          tabs
          label="View"
          value={view}
          onChange={setView}
          options={[{ value: 'items', label: 'Items still pending' }, { value: 'cases', label: 'Progress by case' }]}
        />
        {view === 'items' ? <Pending onOpen={setOpen} /> : <ByCase onOpen={setOpen} />}
      </div>
      {open && <ClearanceSheet key={open} id={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function Pending({ onOpen }: { onOpen: (id: string) => void }) {
  const [key, setKey] = useState('')
  const [approver, setApprover] = useState<PickedPerson | null>(null)
  const [search, setSearch] = useState('')
  const [branchId, setBranchId] = useState('')
  const branches = useBranches()
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([key, approver?.id, q, branchId]))
  const list = useQuery({
    queryKey: ['hrms', 'exit', 'clearance', { key, approverId: approver?.id, q, branchId, page }],
    queryFn: () => api<Listed<ClearanceList>>(`/hrms/exits/clearance${qs({ key, approverId: approver?.id, q, branchId, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts
  const rows: Row[] = (d?.items || []).map((r) => ({ ...r, id: `${r.caseId}:${r.key}` }))
  const filtered = Boolean(key || approver || q || branchId)
  const clear = () => { setKey(''); setApprover(null); setSearch(''); setBranchId('') }

  const held = (r: Row) => (r.how === 'handover' ? holdingText(r.counts) : r.how === 'assets' ? (r.outstanding ? `${plural(r.outstanding, 'asset')} still held` : '') : '')
  const columns: Column<Row>[] = [
    { key: 'employee', header: 'Employee', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{r.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{[r.employee?.employeeCode, r.caseNo].filter(Boolean).join(' · ')}</small></span> },
    { key: 'item', header: 'Item', fixed: true, cell: (r) => <span className="block"><b className="block font-semibold">{r.label}</b><small className="text-xs text-faint">{held(r)}</small></span> },
    { key: 'approver', header: 'Responsible', cell: (r) => (r.approver ? r.approver.name : <span className="text-faint">No one is set</span>) },
    { key: 'last', header: 'Last working day', cell: (r) => fmtDay(r.lastWorkingDay) },
    { key: 'status', header: 'Case', cell: (r) => <StatusBadge status={r.status} label={r.status === 'approved' ? 'Serving notice' : r.status === 'under_review' ? 'Awaiting approval' : 'Recorded'} /> },
  ]
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3" role="group" aria-label="Clearance counts">
        <Figure label="Items still pending" value={c ? c.pending : '…'} tone={c?.pending ? 'warn' : undefined} />
        <Figure label="Cases with something pending" value={c ? c.cases : '…'} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="Item">
          <Select value={key} onChange={(e) => setKey(e.target.value)}>
            <option value="">All items</option>
            {(d?.keys || []).map((k) => <option key={k.key} value={k.key}>{k.label}{c ? ` (${c.byItem[k.key] ?? 0})` : ''}</option>)}
          </Select>
        </Field>
        <Field label="Responsible">
          <PersonPicker label="Search for the person responsible" value={approver} onChange={setApprover} />
        </Field>
        <Field label="Words">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee code or case number" aria-label="Search the pending items" className="pl-9" maxLength={100} />
          </div>
        </Field>
        <Field label="Branch">
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {(branches.data || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      </div>
      {d?.capped && <Callout tone="warn">There are many open cases, so only the first ones are read. Narrow the list with the filters above to be sure of seeing an item.</Callout>}
      {list.error && !d ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !d ? <SkeletonRows rows={5} /> : !rows.length ? (
        <Panel>
          <Empty title={filtered ? 'No pending item matches' : 'Nothing is pending'} icon={<ListChecks className="h-6 w-6" />} action={filtered ? <Button variant="secondary" onClick={clear}>Clear the filters</Button> : undefined}>
            {filtered ? 'Try fewer filters or other words.' : 'Every item of every open resignation is cleared, waived or not applicable.'}
          </Empty>
        </Panel>
      ) : (
        <>
          <TableOrCards
            id="hrms-exit-clearance"
            label="Pending clearance items"
            rows={rows}
            columns={columns}
            onOpen={(r) => onOpen(r.caseId)}
            openLabel={(r) => `${r.label} of ${r.employee?.name || 'a former employee'}, ${r.caseNo}: open the clearance`}
            card={(r) => (
              <>
                <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.caseNo}</b><Badge tone="warn">Pending</Badge></span>
                <b className="wrap-anywhere text-[14px]">{r.label}</b>
                <span className="wrap-anywhere text-xs text-dim">{who(r.employee, 'A former employee')} · last working day {fmtDay(r.lastWorkingDay)}</span>
                <span className="text-xs text-faint">Responsible: {r.approver ? r.approver.name : 'no one is set'}{held(r) ? ` · ${held(r)}` : ''}</span>
              </>
            )}
          />
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
          <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'item')} shown</p>
        </>
      )}
    </>
  )
}

/** The open cases with the counted progress of each clearance (the notice list carries it). */
function ByCase({ onOpen }: { onOpen: (id: string) => void }) {
  const [search, setSearch] = useState('')
  const [branchId, setBranchId] = useState('')
  const branches = useBranches()
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([q, branchId]))
  const list = useQuery({
    queryKey: ['hrms', 'exit', 'clearance-cases', { q, branchId, page }],
    queryFn: () => api<Listed<NoticeList>>(`/hrms/exits/notice${qs({ q, branchId, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const columns: Column<ExitRow>[] = [
    { key: 'employee', header: 'Employee', fixed: true, cell: (r) => <span className="block min-w-0"><b className="block wrap-anywhere font-semibold">{r.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{[r.employee?.employeeCode, r.caseNo].filter(Boolean).join(' · ')}</small></span> },
    { key: 'progress', header: 'Clearance', fixed: true, cell: (r) => (r.clearance ? <ProgressBar p={r.clearance} compact /> : '—') },
    { key: 'pending', header: 'Still pending', cell: (r) => (r.clearance ? r.clearance.pending : '—') },
    { key: 'last', header: 'Last working day', cell: (r) => fmtDay(r.lastWorkingDay) },
    { key: 'status', header: 'Case', cell: (r) => <StatusBadge status={r.status} label={r.statusLabel} /> },
  ]
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="Words">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee code or case number" aria-label="Search the cases" className="pl-9" maxLength={100} />
          </div>
        </Field>
        <Field label="Branch">
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {(branches.data || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      </div>
      {list.error && !d ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
        <Panel>
          <Empty title={q || branchId ? 'No case matches' : 'No open resignation'} icon={<ListChecks className="h-6 w-6" />} action={q || branchId ? <Button variant="secondary" onClick={() => { setSearch(''); setBranchId('') }}>Clear the filters</Button> : undefined}>
            {q || branchId ? 'Try fewer filters or other words.' : 'When a resignation is recorded, its clearance is followed here.'}
          </Empty>
        </Panel>
      ) : (
        <>
          <TableOrCards
            id="hrms-exit-clearance-cases"
            label="Clearance progress by case"
            rows={d.items}
            columns={columns}
            onOpen={(r) => onOpen(r.id)}
            openLabel={(r) => `${r.employee?.name || 'A former employee'}, ${r.caseNo}, ${r.clearance ? `${r.clearance.completed} of ${r.clearance.total} completed` : 'no clearance'}: open the clearance`}
            card={(r) => (
              <>
                <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.caseNo}</b><StatusBadge status={r.status} label={r.statusLabel} /></span>
                <b className="wrap-anywhere text-[14px]">{who(r.employee, 'A former employee')}</b>
                {r.clearance && <ProgressBar p={r.clearance} />}
                <span className="text-xs text-faint">Last working day {fmtDay(r.lastWorkingDay)}</span>
              </>
            )}
          />
          {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
          <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'case')} shown</p>
        </>
      )}
    </>
  )
}

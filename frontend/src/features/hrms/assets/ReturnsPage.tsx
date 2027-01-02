import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { PackageCheck, Search, Undo2 } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Figure } from '../ui'
import { plural, useDebounced, usePage } from '../util'
import { AssignmentSheet } from './AssignmentSheet'
import { ReturnDialog } from './ReturnDialog'
import { approvalBlock, useMe } from './approval'
import { ReturnReview } from './ReturnReview'
import type { Assignment, AssignmentList, AssignmentStatus, Listed } from './types'
import { AssignmentBadge, Callout, MissingLink, SEG_TOUCH, TableOrCards } from './ui'
import { fmtDay, useOpenParam } from './util'

type Tab = Extract<AssignmentStatus, 'active' | 'return_pending' | 'closed'>
type Dlg = { kind: 'return' | 'review'; a: Assignment } | null

/**
 * Asset Returns (HR and the Super Admin): the assets to take back, the returns waiting for a second person to approve them, and the ones done.
 * Recording a return is an inspection against the condition the asset was handed over in; nothing is final until another HR person or the
 * Super Admin approves it. A link from a notification (?assignment=<id>) opens that assignment.
 */
export default function ReturnsPage() {
  const [params] = useSearchParams()
  const me = useMe()
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'done' ? 'closed' : params.get('tab') === 'waiting' || params.get('assignment') ? 'return_pending' : 'active')
  const [search, setSearch] = useState('')
  const [open, setOpenAssignment, junkLink] = useOpenParam('assignment')
  const [dialog, setDialog] = useState<Dlg>(null)
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([tab, q]))
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'returns', { tab, q, page }],
    queryFn: () => api<Listed<AssignmentList>>(`/hrms/assets/assignments${qs({ status: tab, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts
  const toTake = c ? c.holding - c.returnPending : undefined

  const columns: Column<Assignment>[] = [
    { key: 'asset', header: 'Asset', fixed: true, cell: (a) => <span className="block min-w-0"><b className="block">{a.asset.tag}</b><small className="text-xs text-faint">{a.asset.name}</small></span> },
    { key: 'employee', header: 'Employee', cell: (a) => <span className="block"><b className="block font-semibold">{a.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{a.employee?.employeeCode || ''}</small></span> },
    { key: 'given', header: 'Given on', cell: (a) => fmtDay(a.assignedOn) },
    ...(tab === 'active'
      ? [
          { key: 'expected', header: 'Expected back', cell: (a: Assignment) => (a.expectedReturn ? <span className="flex flex-wrap items-center gap-1">{fmtDay(a.expectedReturn)}{a.overdue && <Badge tone="bad">Overdue</Badge>}</span> : 'Not set') },
          { key: 'action', header: 'Action', fixed: true, cell: (a: Assignment) => a.asset.status === 'under_repair'
            ? <span className="flex flex-col items-start gap-1"><Button size="sm" className="min-h-9" disabled aria-label={`The return of ${a.asset.tag} cannot be recorded while the asset is under repair`}><Undo2 className="h-4 w-4" aria-hidden /> Record return</Button><small className="text-xs font-semibold text-warn">Under repair: finish the repair first</small></span>
            : <Button size="sm" className="min-h-9" onClick={(e) => { e.stopPropagation(); setDialog({ kind: 'return', a }) }} aria-label={`Record the return of ${a.asset.tag}`}><Undo2 className="h-4 w-4" aria-hidden /> Record return</Button> },
        ]
      : []),
    ...(tab === 'return_pending'
      ? [
          { key: 'found', header: 'Found at return', cell: (a: Assignment) => <span className="flex flex-wrap items-center gap-1">{a.return?.conditionInLabel || 'Reported missing'}{a.return?.comparison.worse && <Badge tone="bad">Worse</Badge>}</span> },
          { key: 'proposed', header: 'Proposed', cell: (a: Assignment) => a.return?.outcomeLabel },
          { key: 'by', header: 'Recorded by', cell: (a: Assignment) => <span className="block"><b className="block font-semibold">{a.return?.recordedBy?.name || '—'}</b><small className="text-xs text-faint">{fmtDateTime(a.return?.recordedAt)}</small></span> },
          { key: 'action', header: 'Action', fixed: true, cell: (a: Assignment) => <span className="flex flex-col items-start gap-1"><Button size="sm" className="min-h-9" onClick={(e) => { e.stopPropagation(); setDialog({ kind: 'review', a }) }} aria-label={`Review the return of ${a.asset.tag}`}>Review</Button>{approvalBlock(a, me) && <small className="max-w-44 text-xs text-faint">{a.return?.recordedBy?.id === me.id ? 'You recorded it: another person approves' : 'You hold it: another person approves'}</small>}</span> },
        ]
      : []),
    ...(tab === 'closed'
      ? [
          { key: 'outcome', header: 'Outcome', cell: (a: Assignment) => a.return?.outcomeLabel || '—' },
          { key: 'approved', header: 'Approved by', cell: (a: Assignment) => <span className="block"><b className="block font-semibold">{a.return?.approvedBy?.name || '—'}</b><small className="text-xs text-faint">{a.return?.approvedAt ? fmtDateTime(a.return.approvedAt) : ''}</small></span> },
          { key: 'ack', header: 'Return form', cell: (a: Assignment) => (a.return?.acknowledgement.acknowledged ? <Badge tone={a.return.acknowledgement.mode === 'signed_copy' ? 'ok' : 'neutral'}>{a.return.acknowledgement.mode === 'signed_copy' ? 'Signed copy recorded' : 'Acknowledged without a scan'}</Badge> : <Badge tone="warn">Not acknowledged</Badge>) },
        ]
      : []),
  ]

  const emptyText: Record<Tab, { title: string; text: string }> = {
    active: { title: 'Nothing to take back', text: 'No asset is with an employee right now, or every one has its return recorded.' },
    return_pending: { title: 'No returns are waiting', text: 'When HR records a return, it waits here for another HR person or the Super Admin to approve it.' },
    closed: { title: 'No returns have been approved yet', text: 'Approved returns are listed here with the outcome.' },
  }

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Asset Returns"
        subtitle="Take an asset back, inspect it against the condition it was handed over in, and have a second person approve the return."
      />
      <div className="space-y-4">
        {junkLink && <MissingLink what="a return" onDismiss={() => setOpenAssignment(null)} />}
        <Callout title="How a return works">
          The employee does not return anything in the app. HR inspects the asset with the person, records the return here, and <b>another HR person or the Super Admin</b> approves it (not the person who recorded it, and not the employee giving the asset back). The return form is printed, signed and recorded like the handover form.
        </Callout>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label="Return counts">
          <Figure label="Assets to take back" value={toTake ?? '…'} />
          <Figure label="Returns waiting for approval" value={c ? c.returnPending : '…'} tone={c?.returnPending ? 'warn' : undefined} />
          <Figure label="Overdue for return" value={c ? c.overdue : '…'} tone={c?.overdue ? 'bad' : undefined} />
          <Figure label="Handovers not acknowledged" value={c ? c.unacknowledged : '…'} tone={c?.unacknowledged ? 'warn' : undefined} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            className={SEG_TOUCH}
            tabs
            label="Returns"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'active', label: `To take back${toTake !== undefined ? ` (${toTake})` : ''}` },
              { value: 'return_pending', label: `Waiting for approval${c ? ` (${c.returnPending})` : ''}` },
              { value: 'closed', label: 'Returned' },
            ]}
          />
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Asset number or employee name" aria-label="Search the returns" className="pl-9" />
          </div>
        </div>
        <div>
          {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={4} /> : !d.items.length ? (
            <Panel>
              <Empty title={q ? 'No returns match' : emptyText[tab].title} icon={tab === 'closed' ? <PackageCheck className="h-6 w-6" /> : <Undo2 className="h-6 w-6" />}>{q ? 'Try other words.' : emptyText[tab].text}</Empty>
            </Panel>
          ) : (
            <>
              <TableOrCards
                id={`hrms-returns-${tab}`}
                label={tab === 'active' ? 'Assets to take back' : tab === 'return_pending' ? 'Returns waiting for approval' : 'Returned assets'}
                rows={d.items}
                columns={columns}
                onOpen={(r) => setOpenAssignment(r.id)}
                openLabel={(r) => `${r.asset.tag} with ${r.employee?.name || 'a former employee'}: open`}
                card={(r) => (
                  <>
                    <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.asset.tag}</b><AssignmentBadge a={r} />{r.overdue && <Badge tone="bad">Overdue</Badge>}</span>
                    <b className="wrap-anywhere text-[14px]">{r.employee?.name || 'A former employee'}</b>
                    <span className="text-xs text-dim">{r.asset.name} · given {fmtDay(r.assignedOn)}{r.expectedReturn && r.status === 'active' ? ` · expected back ${fmtDay(r.expectedReturn)}` : ''}</span>
                    {r.status === 'active' && r.asset.status === 'under_repair' && <span className="text-xs font-semibold text-warn">Under repair: finish the repair first</span>}
                    {r.return && <span className="text-xs text-dim">Found: {r.return.conditionInLabel || 'reported missing'} · proposed: {r.return.outcomeLabel}{r.status === 'return_pending' && r.return.recordedBy ? ` · recorded by ${r.return.recordedBy.name}` : ''}</span>}
                  </>
                )}
              />
              {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
              <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'assignment')} shown</p>
            </>
          )}
        </div>
      </div>
      {open && <AssignmentSheet id={open} onClose={() => setOpenAssignment(null)} />}
      {dialog?.kind === 'return' && <ReturnDialog assignment={dialog.a} onClose={() => setDialog(null)} onDone={(a) => { setDialog(null); setOpenAssignment(a.id) }} />}
      {dialog?.kind === 'review' && dialog.a.return && <ReturnReview assignment={dialog.a} onClose={() => setDialog(null)} onDone={() => setDialog(null)} />}
    </div>
  )
}

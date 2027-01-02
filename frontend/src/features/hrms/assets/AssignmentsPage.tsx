import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { HandCoins, Plus, Search } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import type { Column } from '@/components/ui/data-table'
import { Checkbox, Field, Input, Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Figure } from '../ui'
import { plural, useDebounced, usePage } from '../util'
import { AssignDialog } from './AssignDialog'
import { AssignmentSheet } from './AssignmentSheet'
import { PersonPicker } from './pickers'
import type { Assignment, AssignmentList, Listed, PickedPerson } from './types'
import { AckBadge, AssignmentBadge, Callout, MissingLink, SEG_TOUCH, TableOrCards } from './ui'
import { fmtDay, useOpenParam } from './util'

type View = 'all' | 'active' | 'return_pending' | 'closed'

const columns: Column<Assignment>[] = [
  { key: 'asset', header: 'Asset', fixed: true, cell: (a) => <span className="block min-w-0"><b className="block">{a.asset.tag}</b><small className="text-xs text-faint">{a.asset.name}</small></span> },
  { key: 'employee', header: 'Employee', cell: (a) => <span className="block"><b className="block font-semibold">{a.employee?.name || 'A former employee'}</b><small className="text-xs text-faint">{a.employee?.employeeCode || ''}</small></span> },
  { key: 'given', header: 'Given on', cell: (a) => fmtDay(a.assignedOn) },
  { key: 'expected', header: 'Expected back', cell: (a) => (a.expectedReturn ? <span className="flex flex-wrap items-center gap-1">{fmtDay(a.expectedReturn)}{a.overdue && <Badge tone="bad">Overdue</Badge>}</span> : '—') },
  { key: 'handover', header: 'Handover form', cell: (a) => <AckBadge a={a} /> },
  { key: 'status', header: 'Status', cell: (a) => <AssignmentBadge a={a} /> },
]

/**
 * Asset Assignment (HR and the Super Admin): who holds what, and the paperwork of each handover. Employees have no asset page, so HR
 * prints the handover form, gets it signed and records that here. A link from elsewhere (?assignment=<id>) opens that assignment.
 */
export default function AssignmentsPage() {
  const [params] = useSearchParams()
  const [view, setView] = useState<View>('all')
  const [unack, setUnack] = useState(params.get('unacknowledged') === '1')
  const [overdue, setOverdue] = useState(params.get('overdue') === '1')
  const [person, setPerson] = useState<PickedPerson | null>(null)
  const [search, setSearch] = useState('')
  const [open, setOpenAssignment, junkLink] = useOpenParam('assignment')
  const [assigning, setAssigning] = useState(false)
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([view, unack, overdue, person?.id, q]))
  const list = useQuery({
    queryKey: ['hrms', 'assets', 'assignments', { view, unack, overdue, userId: person?.id, q, page }],
    queryFn: () => api<Listed<AssignmentList>>(`/hrms/assets/assignments${qs({ status: view === 'all' ? '' : view, unacknowledged: unack ? 'true' : '', overdue: overdue ? 'true' : '', userId: person?.id, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const pages = list.data?.meta
  const c = d?.counts
  const filtered = Boolean(view !== 'all' || unack || overdue || person || q)
  const assignButton = <Button onClick={() => setAssigning(true)}><Plus className="h-4 w-4" aria-hidden /> Assign an asset</Button>

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Asset Assignment"
        subtitle="Give an asset to an employee, print its handover form, and record the employee’s signed acknowledgment."
        actions={assignButton}
      />
      <div className="space-y-4">
        {junkLink && <MissingLink what="an assignment" onDismiss={() => setOpenAssignment(null)} />}
        <Callout title="Employees have no asset page">
          The employee is not told anything in the app. HR prints the handover form, the employee signs it, and HR records it here: with the signed copy, or without one and a note saying why. The record says which.
        </Callout>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="group" aria-label="Assignment counts">
          <Figure label="Holding now" value={c ? c.holding : '…'} />
          <Figure label="Return waiting for approval" value={c ? c.returnPending : '…'} tone={c?.returnPending ? 'warn' : undefined} />
          <Figure label="Handover not yet acknowledged" value={c ? c.unacknowledged : '…'} tone={c?.unacknowledged ? 'warn' : undefined} />
          <Figure label="Overdue for return" value={c ? c.overdue : '…'} tone={c?.overdue ? 'bad' : undefined} />
        </div>
        <Segmented
          className={SEG_TOUCH}
          label="Show"
          value={view}
          onChange={setView}
          options={[
            { value: 'all', label: 'All' },
            { value: 'active', label: `With the employee${c ? ` (${c.holding - c.returnPending})` : ''}` },
            { value: 'return_pending', label: `Return waiting${c ? ` (${c.returnPending})` : ''}` },
            { value: 'closed', label: 'Returned' },
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Asset number or employee name" aria-label="Search the assignments" className="pl-9" />
            </div>
          </Field>
          <Field label="Employee">
            <PersonPicker label="Search for an employee to filter by" value={person} onChange={setPerson} onlyActive={false} />
          </Field>
          <div className="flex flex-col justify-end gap-1 pb-1.5">
            <Checkbox className="min-h-9" checked={unack} onChange={setUnack} label="Only handovers not yet acknowledged" />
            <Checkbox className="min-h-9" checked={overdue} onChange={setOverdue} label="Only assets overdue for return" />
          </div>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={5} /> : !d.items.length ? (
          <Panel>
            {!filtered ? (
              <Empty title="No assets have been assigned yet" icon={<HandCoins className="h-6 w-6" />} action={assignButton}>
                Choose an available asset and an employee. The handover form is made for you to print and have signed.
              </Empty>
            ) : (
              <Empty title="No assignments match" icon={<Search className="h-6 w-6" />}>Try fewer filters or other words.</Empty>
            )}
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-assignments"
              label="Assignments"
              rows={d.items}
              columns={columns}
              onOpen={(r) => setOpenAssignment(r.id)}
              openLabel={(r) => `${r.asset.tag} with ${r.employee?.name || 'a former employee'}: open, ${r.status.replace('_', ' ')}`}
              card={(r) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="text-[13px]">{r.asset.tag}</b><AssignmentBadge a={r} />{r.overdue && <Badge tone="bad">Overdue</Badge>}</span>
                  <b className="wrap-anywhere text-[14px]">{r.employee?.name || 'A former employee'}</b>
                  <span className="text-xs text-dim">{r.asset.name} · given {fmtDay(r.assignedOn)}{r.expectedReturn ? ` · expected back ${fmtDay(r.expectedReturn)}` : ''}</span>
                  <AckBadge a={r} />
                </>
              )}
            />
            {pages && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            <p className="sr-only" role="status" aria-live="polite">{plural(pages?.total || 0, 'assignment')} shown</p>
          </>
        )}
      </div>
      {open && <AssignmentSheet id={open} onClose={() => setOpenAssignment(null)} />}
      {assigning && <AssignDialog onClose={() => setAssigning(false)} onDone={(a) => { setAssigning(false); setOpenAssignment(a.id) }} />}
    </div>
  )
}

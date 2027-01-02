import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Search, UsersRound } from 'lucide-react'
import { api, qs } from '@/lib/api'
import type { Column } from '@/components/ui/data-table'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { useBranches } from '../../settings/Branches'
import { plural, useDebounced, usePage } from '../util'
import { TableOrCards } from './ui'
import type { EmployeeList, EmployeeRow, Listed } from './types'
import { fmtDay, useDocMeta } from './util'

type Status = 'active' | 'invited' | 'disabled' | 'all'

const STATUS: Record<EmployeeRow['status'], { label: string; tone: 'ok' | 'info' | 'neutral' }> = {
  active: { label: 'Active', tone: 'ok' },
  invited: { label: 'Invited', tone: 'info' },
  disabled: { label: 'Disabled', tone: 'neutral' },
}

/** What a row says about the papers: how many are held, which of the required ones are missing, and any that has run out. */
function Papers({ e, labels }: { e: EmployeeRow; labels: Map<string, string> }) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      <span className="text-[13px] font-semibold">{e.documentCount} held</span>
      {e.missingCount > 0 ? <Badge tone="warn">{e.missingCount} missing</Badge> : <Badge tone="ok">Complete</Badge>}
      {e.expiredCount > 0 && <Badge tone="bad">{e.expiredCount} expired</Badge>}
      {e.missingCount > 0 && <span className="sr-only">Missing: {e.missing.map((k) => labels.get(k) || k).join(', ')}</span>}
    </span>
  )
}

/**
 * Employee Directory (HR and the Super Admin): the people of the company with the details HR owns (employee code, department, joining date)
 * and how complete their papers are. It never shows pay: that is on the person's page, behind a button, and is recorded when opened.
 */
export default function EmployeesPage() {
  const go = useNavigate()
  const [status, setStatus] = useState<Status>('active')
  const [branchId, setBranchId] = useState('')
  const [department, setDepartment] = useState('')
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const [page, setPage] = usePage(JSON.stringify([status, branchId, department, q]))
  const branches = useBranches().data
  const labels = new Map((useDocMeta().data?.types || []).map((t) => [t.key, t.label]))
  const list = useQuery({
    queryKey: ['hrms', 'employees', 'list', { status, branchId, department, q, page }],
    queryFn: () => api<Listed<EmployeeList>>(`/hrms/employees${qs({ status: status === 'all' ? '' : status, branchId, department, q, page })}`),
    placeholderData: keepPreviousData,
  })
  const d = list.data?.data
  const meta = list.data?.meta
  const filtered = Boolean(branchId || department || q || status !== 'active')

  const columns: Column<EmployeeRow>[] = [
    { key: 'code', header: 'Code', cell: (e) => <span className="font-mono text-[12.5px]">{e.employeeCode || '—'}</span> },
    { key: 'name', header: 'Name', fixed: true, cell: (e) => <span className="block min-w-0"><b className="block">{e.name}</b><small className="text-xs text-faint">{e.title || e.email}</small></span> },
    { key: 'department', header: 'Department', cell: (e) => e.department || '—' },
    { key: 'branch', header: 'Branch', cell: (e) => e.branch?.name || '—' },
    { key: 'joined', header: 'Joined', hidden: true, added: true, cell: (e) => fmtDay(e.joinDate) },
    { key: 'status', header: 'Status', cell: (e) => <Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge> },
    { key: 'papers', header: 'Documents', cell: (e) => <Papers e={e} labels={labels} /> },
  ]

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Employee Directory"
        subtitle={meta ? `${plural(meta.total, 'person', 'people')} match. Open one to edit the details HR owns and to see their documents. Only HR and the Super Admin can see this page.` : 'The people of the company and how complete their documents are. Only HR and the Super Admin can see this page.'}
      />
      <div className="space-y-4">
        <Segmented
          label="Status"
          value={status}
          onChange={setStatus}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'invited', label: 'Invited' },
            { value: 'disabled', label: 'Disabled' },
            { value: 'all', label: 'Everyone' },
          ]}
        />
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Branch">
            <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              <option value="">All branches</option>
              {(branches || []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Department">
            <Select value={department} onChange={(e) => setDepartment(e.target.value)}>
              <option value="">All departments</option>
              {(d?.filters.departments || (department ? [department] : [])).map((x) => <option key={x} value={x}>{x}</option>)}
            </Select>
          </Field>
          <Field label="Words">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, employee code or email" aria-label="Search the directory" className="pl-9" />
            </div>
          </Field>
        </div>
        {list.error && !d ? <ErrorState error={list.error} onRetry={list.refetch} /> : !d ? <SkeletonRows rows={6} /> : !d.items.length ? (
          <Panel>
            <Empty title={filtered ? 'Nobody matches' : 'No employees yet'} icon={<UsersRound className="h-6 w-6" />}>
              {filtered ? 'Try another status, branch, department or name.' : 'People appear here once they are added under Team.'}
            </Empty>
          </Panel>
        ) : (
          <>
            <TableOrCards
              id="hrms-directory"
              label="Employees"
              rows={d.items}
              columns={columns}
              onOpen={(e) => go(`/hrms/employees/${e.id}`)}
              openLabel={(e) => `${e.name}${e.employeeCode ? `, ${e.employeeCode}` : ''}: open the employee page`}
              card={(e) => (
                <>
                  <span className="flex flex-wrap items-center gap-1.5"><b className="min-w-0 break-words text-[14.5px]">{e.name}</b><Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge></span>
                  <span className="text-xs text-dim">{[e.employeeCode, e.title, e.department, e.branch?.name].filter(Boolean).join(' · ') || e.email}</span>
                  <Papers e={e} labels={labels} />
                </>
              )}
            />
            {meta && <Pagination page={meta.page} pages={meta.pages} total={meta.total} onPage={setPage} />}
          </>
        )}
      </div>
    </div>
  )
}

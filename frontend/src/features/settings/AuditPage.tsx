import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, qs } from '@/lib/api'
import type { AuditEntry, Page } from '@/lib/types'
import { fmtDateTime } from '@/lib/utils'
import { Input, Select } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'

const ENTITIES = ['Lead', 'Customer', 'Service', 'BillingDoc', 'Payment', 'Product', 'Task', 'User', 'Role', 'Tenant']

export default function AuditPage() {
  const [q, setQ] = useState('')
  const [entity, setEntity] = useState('')
  const [page, setPage] = useState(1)
  const { data, error, refetch, isLoading } = useQuery({ queryKey: ['audit', q, entity, page], queryFn: () => api<Page<AuditEntry>>(`/audit-logs${qs({ q, entity, page })}`), placeholderData: keepPreviousData })
  return (
    <div className="page-in">
      <PageHeader kicker="Security" title="Audit log" subtitle="Every create, update, delete, export and permission change in your organization" />
      <Panel>
        <div className="mb-3 flex flex-wrap gap-2">
          <Input type="search" className="max-w-sm" placeholder="Search…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} />
          <Select className="w-auto" value={entity} onChange={(e) => { setEntity(e.target.value); setPage(1) }} aria-label="Record type"><option value="">All records</option>{ENTITIES.map((x) => <option key={x}>{x}</option>)}</Select>
        </div>
        {error ? <ErrorState error={error} onRetry={refetch} /> : isLoading && !data ? <SkeletonRows /> : !data?.data.length ? <Empty title="No audit entries" /> : (
          <>
            <ul className="divide-y divide-line">
              {data.data.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13px]">
                  <span className="w-40 shrink-0 text-xs text-faint">{fmtDateTime(a.createdAt)}</span>
                  <Badge tone={a.action.includes('delete') ? 'bad' : a.action.includes('export') ? 'warn' : 'neutral'}>{a.action}</Badge>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{a.summary}</span>
                  <span className="text-xs font-semibold text-dim">{a.userName}</span>
                </li>
              ))}
            </ul>
            <Pagination page={data.meta.page} pages={data.meta.pages} total={data.meta.total} onPage={setPage} />
          </>
        )}
      </Panel>
    </div>
  )
}

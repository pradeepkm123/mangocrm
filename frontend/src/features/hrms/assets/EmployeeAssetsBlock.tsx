import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Boxes } from 'lucide-react'
import { api, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Badge, ErrorState, Pagination, Panel, Skeleton } from '@/components/ui/misc'
import { asId } from '../util'
import type { EmployeeAssets, Listed } from './types'
import { AckBadge, AssignmentBadge } from './ui'
import { fmtDay } from './util'

/**
 * The "Assets" block of an employee's page (HR and the Super Admin): what they hold now, what is reported missing against them, and what they
 * gave back. The purchase value is left out on purpose: it is never an amount to recover from anyone.
 */
export function EmployeeAssetsBlock({ id }: { id: string }) {
  const user = asId(id)
  const [page, setPage] = useState(1)
  const q = useQuery({
    queryKey: ['hrms', 'employee', user, 'assets', page],
    queryFn: () => api<Listed<EmployeeAssets>>(`/hrms/employees/${user}/assets${qs({ page, limit: 10 })}`),
    enabled: Boolean(user),
    placeholderData: keepPreviousData,
    retry: false,
  })
  const d = q.data?.data
  const pages = q.data?.meta
  return (
    <Panel
      title={<span className="flex items-center gap-2"><Boxes className="h-4 w-4 text-faint" aria-hidden /> Assets</span>}
      actions={d ? <Link to="/hrms/assets/assignments" className="text-xs font-bold text-accent hover:underline max-md:inline-flex max-md:min-h-9 max-md:items-center">Open Asset Assignment</Link> : undefined}
    >
      {q.error && !d ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <Skeleton className="h-24" aria-busy="true" /> : (
        <div className="space-y-4">
          <p className="text-[13px] text-dim">
            {d.counts.holding ? `Holding ${d.counts.holding} ${d.counts.holding === 1 ? 'asset' : 'assets'}` : 'Holding no asset'}
            {d.counts.missing ? `, with ${d.counts.missing} reported missing` : ''}. {d.counts.returned ? `${d.counts.returned} given back so far.` : 'Nothing given back yet.'}
          </p>
          {d.current.length > 0 && (
            <ul className="divide-y divide-line rounded-2xl border border-line" aria-label="Assets held now">
              {d.current.map((a) => (
                <li key={a.id} className="space-y-1 px-3.5 py-2.5 text-[13px] wrap-anywhere">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link className="font-bold text-accent hover:underline max-md:inline-flex max-md:min-h-9 max-md:items-center" to={`/hrms/assets/assignments?assignment=${a.id}`}>{a.asset.tag}</Link>
                    <b className="wrap-anywhere">{a.asset.name}</b>
                    <AssignmentBadge a={a} />
                    {a.overdue && <Badge tone="bad">Overdue</Badge>}
                  </div>
                  <p className="text-xs text-dim">
                    {a.asset.serial ? `Serial ${a.asset.serial} · ` : ''}since {fmtDay(a.assignedOn)}{a.expectedReturn ? ` · expected back ${fmtDay(a.expectedReturn)}` : ''}
                  </p>
                  {a.accessoriesOut.length > 0 && <p className="wrap-anywhere text-xs text-dim">With: {a.accessoriesOut.join(', ')}</p>}
                  <AckBadge a={a} />
                </li>
              ))}
            </ul>
          )}
          {d.missing.length > 0 && (
            <div>
              <h4 className="mb-1.5 text-xs font-extrabold uppercase tracking-wider text-faint">Reported missing, last held by them</h4>
              <ul className="divide-y divide-line rounded-2xl border border-line" aria-label="Assets reported missing">
                {d.missing.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-center gap-1.5 px-3.5 py-2.5 text-[13px] wrap-anywhere">
                    <Link className="font-bold text-accent hover:underline max-md:inline-flex max-md:min-h-9 max-md:items-center" to={`/hrms/assets/inventory?asset=${a.id}`}>{a.tag}</Link>
                    <b className="wrap-anywhere">{a.name}</b>
                    <span className="text-xs text-dim">reported missing {fmtDay(a.missingAt)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {d.history.length > 0 && (
            <details className="rounded-2xl border border-line px-3.5 py-2.5 text-[13px] max-md:py-0">
              <summary className="cursor-pointer font-bold max-md:py-2.5">Given back ({d.counts.returned})</summary>
              <ul className="mt-2 space-y-1.5" aria-label="Assets given back">
                {d.history.map((a) => (
                  <li key={a.id} className="wrap-anywhere">
                    <Link className="font-bold text-accent hover:underline max-md:inline-flex max-md:min-h-9 max-md:items-center" to={`/hrms/assets/assignments?assignment=${a.id}`}>{a.asset.tag}</Link> {a.asset.name}
                    <span className="block text-xs text-dim">{fmtDay(a.assignedOn)} to {a.closedAt ? fmtDate(a.closedAt) : '—'}{a.return?.outcomeLabel ? ` · ${a.return.outcomeLabel}` : ''}</span>
                  </li>
                ))}
              </ul>
              {pages && pages.pages > 1 && <Pagination page={pages.page} pages={pages.pages} total={pages.total} onPage={setPage} />}
            </details>
          )}
          {!d.current.length && !d.missing.length && !d.history.length && <p className="text-[13.5px]">No asset has been given to this employee.</p>}
        </div>
      )}
    </Panel>
  )
}

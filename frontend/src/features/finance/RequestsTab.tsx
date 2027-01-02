import { useState } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { Owed, Table, money, th } from '@/features/portal/ui'
import { DecideCredit } from './Decide'
import { asked } from './kit'
import { REQ_STATE, type CreditReq, type RequestList, type RequestState } from './types'

const LIMIT = 25
type Side = 'all' | 'company' | 'network'

/**
 * Requests for more credit (G1): a distributor's or dealer's to the company, decided here by those
 * with billing.approve; and a dealer's to its distributor, shown here and decided by the distributor
 * in its portal. The limit changes only when it is approved, and only from the limit asked against.
 */
export default function RequestsTab() {
  const qc = useQueryClient()
  const [state, setState] = useState<RequestState | 'all'>('pending')
  const [side, setSide] = useState<Side>('all')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const q = useQuery({
    queryKey: ['finance', 'requests', state, side, page],
    queryFn: () => get<RequestList>(`/finance/credit-requests${qs({ state: state === 'all' ? undefined : state, side: side === 'all' ? undefined : side, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  // The one opened, with the account as it is now.
  const one = useQuery({ queryKey: ['finance', 'request', open], queryFn: () => get<CreditReq>(`/finance/credit-requests/${open}`), enabled: !!open })
  const p = q.data?.pending
  return (
    <Panel title="Credit requests">
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Segmented
          label="State"
          value={state}
          onChange={(s) => { setState(s); setPage(1) }}
          options={[{ value: 'pending', label: `Waiting${p ? ` (${p.company + p.network})` : ''}` }, { value: 'approved', label: 'Approved' }, { value: 'partly_approved', label: 'Part approved' }, { value: 'rejected', label: 'Rejected' }, { value: 'withdrawn', label: 'Withdrawn' }, { value: 'all', label: 'All' }]}
        />
        <Segmented
          label="To whom"
          value={side}
          onChange={(s) => { setSide(s); setPage(1) }}
          options={[{ value: 'all', label: 'All' }, { value: 'company', label: `To the company${p?.company ? ` (${p.company})` : ''}` }, { value: 'network', label: 'Dealers to distributors' }]}
        />
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? (
        <Empty title={state === 'pending' ? 'Nothing waiting' : 'No requests here'}>Distributors and dealers ask for more credit from their portal’s Credit page, with the reason and any documents.</Empty>
      ) : (
        <>
          <Table
            min={820}
            head={
              <tr>
                <th className={th}>Request</th>
                <th className={th}>From → to</th>
                <th className={th}>Limit asked</th>
                <th className={`${th} text-right`}>Owed when asked</th>
                <th className={th}>State</th>
                <th className={th}><span className="sr-only">Actions</span></th>
              </tr>
            }
          >
            {q.data.items.map((r) => {
              const [label, tone] = REQ_STATE[r.state]
              return (
                <tr key={r.id} className="border-t border-line align-top">
                  <td className={th}>
                    <b className="text-[13px]">{r.number}</b>
                    <span className="block text-xs text-faint">{fmtDate(r.date)}{r.files.length ? ` · ${r.files.length} document${r.files.length === 1 ? '' : 's'}` : ''}</span>
                  </td>
                  <td className={th}>
                    <b className="text-[13px]">{r.buyer.name}</b> <span className="text-xs capitalize text-faint">{r.buyer.kind}</span>
                    <span className="block text-xs text-dim">to {r.provider.name}</span>
                    <span className="block max-w-72 truncate text-xs text-faint" title={r.reason}>“{r.reason}”</span>
                  </td>
                  <td className={`${th} tabular-nums`}>{asked(r)}</td>
                  <td className={`${th} text-right tabular-nums`}>
                    <Owed p={r.outstanding} />
                    {r.overdue > 0 && <span className="block text-xs text-bad">{money(r.overdue)} overdue</span>}
                  </td>
                  <td className={th}>
                    <Badge tone={tone}>{label}</Badge>
                    {r.approvedLimit != null && r.state !== 'rejected' && <span className="block text-xs tabular-nums text-dim">Limit {money(r.approvedLimit)}</span>}
                    {r.decisionNote && <span className="block max-w-56 truncate text-xs text-dim" title={r.decisionNote}>{r.decisionNote}</span>}
                    {r.decidedAt && r.decidedByName && <span className="block text-xs text-faint">{fmtDate(r.decidedAt)} · {r.decidedByName}</span>}
                  </td>
                  <td className={`${th} text-right`}>
                    {r.canDecide ? (
                      <Button size="sm" onClick={() => setOpen(r.id)}>Decide</Button>
                    ) : r.state === 'pending' && r.provider.kind === 'distributor' ? (
                      <span className="text-xs text-faint">The distributor decides</span>
                    ) : null}
                  </td>
                </tr>
              )
            })}
          </Table>
          <Pagination page={page} pages={Math.max(1, Math.ceil(q.data.total / LIMIT))} total={q.data.total} onPage={setPage} />
        </>
      )}
      <DecideCredit
        r={open ? one.data || null : null}
        path={`/finance/credit-requests/${open}/decide`}
        onClose={() => setOpen(null)}
        onDone={() => qc.invalidateQueries({ queryKey: ['finance'] })}
      />
    </Panel>
  )
}

import { useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ShieldPlus } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { RequestCard, type CustomerRequest, type RequestState } from '@/features/mypages/kit'
import { CloseDialog } from '@/features/mypages/RequestsPage'
import { Can, usePage, type List } from '../ui'

const fail = (e: unknown) => toast.error((e as Error).message)

/**
 * Service requests customers sent from their own pages about what this dealer sold them: raise the
 * warranty claim from one (the customer's words, name and phone go on it), or close it here when
 * the shop dealt with it itself. The claim's own steps then tell the customer.
 */
export function DealerCustomerRequests() {
  const qc = useQueryClient()
  const { page, setPage } = usePage()
  const [state, setState] = useState<'open' | RequestState | ''>('open')
  const [closing, setClosing] = useState<CustomerRequest | null>(null)
  const q = useQuery({ queryKey: ['portal', 'trade', 'customer-requests', state, page], queryFn: () => get<List<CustomerRequest>>(`/portal/trade/customer-requests${qs({ state, page })}`), placeholderData: keepPreviousData })
  const claim = useMutation({
    mutationFn: (r: CustomerRequest) => post<CustomerRequest>(`/portal/trade/customer-requests/${r.id}/claim`, {}),
    onSuccess: (r) => { toast.success(`Claim ${r.claim?.number} raised: the customer is told`); qc.invalidateQueries({ queryKey: ['portal', 'trade'] }) },
    onError: fail,
  })
  return (
    <>
      <div className="mb-3 flex justify-end">
        <Select aria-label="State" className="w-auto" value={state} onChange={(e) => { setState(e.target.value as typeof state); setPage(1) }}>
          <option value="open">Open</option>
          <option value="">All</option>
          <option value="resolved">Done</option>
          <option value="rejected">Turned down</option>
        </Select>
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? (
        <Panel><Empty title={state === 'open' ? 'No open requests' : 'No requests here'}>When a customer you sold to asks for service from their own pages, it comes here.</Empty></Panel>
      ) : (
        <div className="grid gap-3">
          {q.data.items.map((r) => (
            <RequestCard
              key={r.id}
              r={r}
              actions={r.state === 'open' && (
                <Can perm="warranty.manage">
                  <Button size="sm" variant="ghost" onClick={() => setClosing(r)}>Close</Button>
                  <Button size="sm" loading={claim.isPending && claim.variables?.id === r.id} onClick={() => claim.mutate(r)}><ShieldPlus className="h-4 w-4" />Raise a warranty claim</Button>
                </Can>
              )}
            />
          ))}
          <Pagination page={q.data.page} pages={Math.ceil(q.data.total / q.data.limit)} total={q.data.total} onPage={setPage} />
        </div>
      )}
      {closing && <CloseDialog r={closing} path={`/portal/trade/customer-requests/${closing.id}/close`} onClose={() => setClosing(null)} onDone={() => { setClosing(null); qc.invalidateQueries({ queryKey: ['portal', 'trade', 'customer-requests'] }) }} />}
    </>
  )
}

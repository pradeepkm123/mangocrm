import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { useCan } from '@/store/auth'
import { Segmented } from '@/components/ui/form'
import { Empty, ErrorState, Pagination, Panel, SkeletonRows } from '@/components/ui/misc'
import { ChangeRow } from './kit'
import type { AccountKind, Change } from './types'

const LIMIT = 30

/**
 * The history of every credit account (G1): each change of a limit or of the days, by hand (billing
 * terms, a vendor, a distributor's terms for its dealer) or by an approved request, with who, when,
 * before and after, and why.
 */
export default function HistoryTab() {
  const can = useCan()
  const [kind, setKind] = useState<'all' | AccountKind>('all')
  const [page, setPage] = useState(1)
  const q = useQuery({
    queryKey: ['finance', 'history', 'all', kind, page],
    queryFn: () => get<{ items: Change[]; total: number }>(`/finance/credit-history${qs({ kind: kind === 'all' ? undefined : kind, page, limit: LIMIT })}`),
    placeholderData: keepPreviousData,
  })
  return (
    <Panel title="Credit history">
      <div className="mb-3">
        <Segmented
          label="Kind of account"
          value={kind}
          onChange={(k) => { setKind(k); setPage(1) }}
          options={[{ value: 'all', label: 'All' }, { value: 'company', label: 'Company → partners' }, { value: 'network', label: 'Distributors → dealers' }, ...(can('vendors.view') ? [{ value: 'vendor' as const, label: 'Vendors → company' }] : [])]}
        />
      </div>
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? (
        <Empty title="No changes yet">Every change of a credit limit or of the days to pay shows here, with who made it and why.</Empty>
      ) : (
        <>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {q.data.items.map((c) => <ChangeRow key={c.id} c={c} account={`${c.providerName} → ${c.partyName}`} />)}
          </ul>
          <Pagination page={page} pages={Math.max(1, Math.ceil(q.data.total / LIMIT))} total={q.data.total} onPage={setPage} />
        </>
      )}
    </Panel>
  )
}

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDateTime } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { portalCatalog } from '@/features/partners/trade'
import { ListEditor, ListSummary } from '@/features/pricing/ListEditor'
import type { PriceList } from '@/features/pricing/types'
import { Can, Table, th } from '../ui'

type DealerRow = { dealer: { id: string; name: string }; active: boolean }

/**
 * A distributor's own prices for its dealers (docs/CHANNEL_NETWORK_PLAN.md H1): for all of them or
 * for one, with quantity slabs and campaigns. Its sale to a dealer takes the lowest that applies; the
 * dealer sees only its own price in its catalogue. The company sees these lists and does not change them.
 */
export function TradeDealerPrices() {
  const q = useQuery({ queryKey: ['pricing', 'portal', 'lists'], queryFn: () => get<{ items: PriceList[] }>('/portal/pricing/lists') })
  const dealers = useQuery({ queryKey: ['portal', 'trade', 'dealers'], queryFn: () => get<{ items: DealerRow[] }>('/portal/trade/dealers') })
  const [open, setOpen] = useState<string | null | undefined>(undefined)
  const mine = (dealers.data?.items || []).filter((d) => d.active).map((d) => ({ id: d.dealer.id, name: d.dealer.name }))
  return (
    <div className="page-in">
      <PageHeader
        kicker="Selling"
        title="Dealer prices"
        subtitle="Your prices for your dealers: for all of them or for one, with quantity slabs and campaigns. A bill to a dealer takes the lowest that applies; you can still type another price."
        actions={<Can perm="selling.manage"><Button onClick={() => setOpen(null)}><Plus className="h-4 w-4" />New price list</Button></Can>}
      />
      <Panel pad={false}>
        {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows /> : !q.data.items.length ? (
          <Empty title="No dealer prices yet">Without a list, you type the price on each bill to a dealer.</Empty>
        ) : (
          <Table min={560} head={<tr><th className={th}>List</th><th className={th}>Last changed</th><th className={th} /></tr>}>
            {q.data.items.map((l) => (
              <tr key={l.id} className="border-t border-line">
                <td className={th}><ListSummary l={l} portal /></td>
                <td className={`${th} text-xs text-dim`}>{fmtDateTime(l.updatedAt)}{l.updatedByName ? ` · ${l.updatedByName}` : ''}</td>
                <td className={`${th} text-right`}><Button size="sm" variant="secondary" onClick={() => setOpen(l.id)}>Change</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>
      <ListEditor base="/portal/pricing" portal id={open || null} open={open !== undefined} onClose={() => setOpen(undefined)} partners={mine} search={portalCatalog} />
    </div>
  )
}

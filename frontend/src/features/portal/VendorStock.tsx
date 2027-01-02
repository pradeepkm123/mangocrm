import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { get, qs } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Segmented } from '@/components/ui/form'
import { Empty, ErrorState, PageHeader, SkeletonRows } from '@/components/ui/misc'
import { Table, th } from './ui'
import { Figures, LevelBadge, SearchInput, levelText, useDebounced, type Level } from './stock-bits'

/**
 * Stock (a vendor's page): the company's stock of the goods this vendor supplies: what it has supplied so far, what the company holds
 * (balance), what is free to sell (available), what is still on order, and whether each is in stock, low or out. It is also told, in
 * its notices, when one runs low or out. The server sends quantities only: never costs, prices, customers or other vendors.
 */
type Row = { productId: string; name: string; sku: string; unit: string; supplied: number; balance: number; held: number; available: number; lowAt: number; onOrder: number; level: Level }
type Reply = { items: Row[]; totals: { products: number; out: number; low: number; balance: number; available: number; onOrder: number } }

export function PortalVendorStock() {
  const [level, setLevel] = useState<'all' | Level>('all')
  const [q, setQ] = useState('')
  const dq = useDebounced(q)
  const r = useQuery({
    queryKey: ['portal', 'vendor', 'stock', level, dq],
    queryFn: () => get<Reply>(`/portal/vendor/stock${qs({ level: level === 'all' ? undefined : level, q: dq || undefined })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
  const t = r.data?.totals
  // The totals count every product; the rows are the first of them (the worst first). How many this level holds, to say what is not listed.
  const held = !t || r.isPlaceholderData ? 0 : level === 'all' ? t.products : level === 'ok' ? t.products - t.out - t.low : t[level]
  return (
    <div className="page-in">
      <PageHeader kicker="Partner portal" title="Stock" subtitle="How much of your goods we hold: the balance, what is free to sell, and what is still on order. You are told here when one runs low or out." />
      {t && (
        <Figures
          className="mb-4"
          items={[['Products', t.products], ['Out of stock', t.out, 'bad'], ['Running low', t.low, 'warn'], ['Balance', t.balance], ['Available', t.available], ['On order', t.onOrder]]}
          note="Balance is what we hold on the shelf, including units already packed for a customer. Available is what is free to sell now."
        />
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={level}
          onChange={setLevel}
          options={[{ value: 'all', label: 'All' }, { value: 'out', label: 'Out of stock' }, { value: 'low', label: 'Running low' }, { value: 'ok', label: 'In stock' }]}
        />
        <SearchInput value={q} onChange={setQ} placeholder="Search a product" />
      </div>
      {r.error ? <ErrorState error={r.error} onRetry={r.refetch} /> : !r.data ? <SkeletonRows /> : !r.data.items.length ? (
        <Empty title={level === 'all' && !dq ? 'No stock of yours yet' : 'Nothing matches'}>
          {level === 'all' && !dq ? 'When we order your goods, their stock with us is shown here.' : 'Try another level or another search.'}
        </Empty>
      ) : (
        <Table
          min={760}
          stack
          head={
            <tr>
              <th className={th}>Product</th>
              <th className={`${th} text-right`}>Supplied by you</th>
              <th className={`${th} text-right`}>Balance</th>
              <th className={`${th} text-right`}>Available</th>
              <th className={`${th} text-right`} title="You are told when the available stock is down to this.">Low at</th>
              <th className={`${th} text-right`}>On order</th>
              <th className={th}>Status</th>
            </tr>
          }
        >
          {r.data.items.map((s) => (
            <tr key={s.productId} className="border-t border-line">
              <td className={th}>
                <b>{s.name}</b>
                {s.sku && <span className="block text-xs text-faint">{s.sku}</span>}
              </td>
              <td className={`${th} text-right tabular-nums text-dim`} data-label="Supplied by you">{s.supplied || '—'}</td>
              <td className={`${th} text-right tabular-nums`} data-label="Balance">
                {s.balance}
                {s.held > 0 && <span className="block text-xs text-faint">{s.held} packed for customers</span>}
              </td>
              <td className={cn(th, 'text-right font-bold tabular-nums', levelText(s.level))} data-label="Available">{s.available}</td>
              <td className={`${th} text-right tabular-nums text-dim`} data-label="Low at">{s.lowAt || '—'}</td>
              <td className={`${th} text-right tabular-nums text-dim`} data-label="On order">{s.onOrder || '—'}</td>
              <td className={th} data-label="Status"><LevelBadge level={s.level} showOk /></td>
            </tr>
          ))}
        </Table>
      )}
      {!r.error && !!r.data?.items.length && held > r.data.items.length && (
        <p className="mt-2 text-xs text-dim">The first {r.data.items.length.toLocaleString('en-IN')} of {held.toLocaleString('en-IN')}; search for a product to find the others.</p>
      )}
    </div>
  )
}

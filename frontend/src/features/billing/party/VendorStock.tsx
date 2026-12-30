import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { cn } from '@/lib/utils'

/**
 * A vendor's units received on purchase orders, per product (backend procure/sales.js
 * vendorStockFlow; VENDOR_SCM_PLAN phase 6): waiting for inspection, in quarantine, sent back on a
 * claim, in the company's stock, in the market with distributors and dealers, and sold to end
 * customers. Units with serial numbers only: goods without serials are one stock figure per product.
 */
type Row = { productId: string | null; name: string; received: number; inspection: number; quarantined: number; sentBack: number; inStock: number; market: number; sold: number }
type Flow = { vendorId: string; vendor: string; products: Row[]; totals: Omit<Row, 'productId' | 'name'> }

const COLS: { key: keyof Flow['totals']; label: string; tone?: string }[] = [
  { key: 'received', label: 'Received' },
  { key: 'inspection', label: 'Waiting for inspection', tone: 'text-warn' },
  { key: 'quarantined', label: 'In quarantine', tone: 'text-bad' },
  { key: 'sentBack', label: 'Sent back' },
  { key: 'inStock', label: 'In our stock' },
  { key: 'market', label: 'With partners' },
  { key: 'sold', label: 'Sold to customers', tone: 'text-ok' },
]

export function VendorStock({ vendorId }: { vendorId: string }) {
  const q = useQuery({ queryKey: ['procure', 'stock-flow', vendorId], queryFn: () => get<Flow>(`/procure/vendors/${vendorId}/stock-flow`) })
  if (!q.data?.products.length) return null
  const f = q.data
  return (
    <section className="mt-5">
      <h3 className="text-sm font-extrabold">Their goods, from the receipt to the customer</h3>
      <p className="mb-2 text-xs text-dim">Units with serial numbers received on purchase orders, by where they are now.</p>
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[640px] text-[13px]">
          <thead className="bg-s2 text-left text-xs text-dim">
            <tr>
              <th className="px-3 py-2 font-bold">Product</th>
              {COLS.map((c) => <th key={c.key} className="px-3 py-2 text-right font-bold">{c.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {f.products.map((p) => (
              <tr key={p.productId || p.name} className="border-t border-line">
                <td className="px-3 py-2 font-semibold">{p.name || 'Product'}</td>
                {COLS.map((c) => <td key={c.key} className={cn('px-3 py-2 text-right tabular-nums', p[c.key] > 0 && c.tone)}>{p[c.key] || '—'}</td>)}
              </tr>
            ))}
            {f.products.length > 1 && (
              <tr className="border-t border-line font-bold">
                <td className="px-3 py-2">All</td>
                {COLS.map((c) => <td key={c.key} className="px-3 py-2 text-right tabular-nums">{f.totals[c.key] || '—'}</td>)}
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

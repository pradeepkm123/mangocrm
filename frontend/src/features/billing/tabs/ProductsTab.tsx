import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, Package, Plus } from 'lucide-react'
import { api, del, get, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { cn, inr, inrShort } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { ExportButton, ImportButton, SearchBox, StockBadge, refreshBilling } from '../kit'
import { ProductForm } from '../product/ProductForm'
import { ProductDetailDialog } from '../product/ProductDetail'
import { isService, withGst, type ProductFacets, type ProductX } from '../product/lib'

// The document editor imports the form from here.
export { ProductForm }

type Filters = { q: string; active: string; category: string; stock: '' | 'low' | 'out'; page: number }

function Chip({ on, onClick, children, tone }: { on: boolean; onClick: () => void; children: React.ReactNode; tone?: 'warn' | 'bad' }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[12.5px] font-bold transition',
        on ? 'border-accent bg-accent text-accent-fg' : 'border-line bg-surface text-dim hover:border-accent/50 hover:text-fg',
        !on && tone === 'warn' && 'text-warn',
        !on && tone === 'bad' && 'text-bad',
      )}
    >
      {children}
    </button>
  )
}

/** Product & service catalogue: category chips, prices with and without GST, stock, the product window and the product form. */
export default function ProductsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [params, setParams] = useSearchParams()
  const [f, setF] = useState<Filters>({ q: '', active: '', category: '', stock: '', page: 1 })
  const [adding, setAdding] = useState(false)
  const [detail, setDetail] = useState<string | null>(null)
  const set = (patch: Partial<Filters>) => setF((x) => ({ ...x, ...patch, page: patch.page ?? 1 }))
  // /billing?tab=products&add=1 (Create new, Overview) opens the new-product form once.
  useEffect(() => {
    if (params.get('add') !== '1') return
    if (can('products.create')) setAdding(true)
    const next = new URLSearchParams(params)
    next.delete('add')
    setParams(next, { replace: true })
  }, [params, setParams, can])
  const list = useQuery({ queryKey: ['products', 'list', f], queryFn: () => api<Page<ProductX>>(`/products${qs({ ...f, limit: 50 })}`), placeholderData: keepPreviousData })
  const facets = useQuery({ queryKey: ['billing', 'product-facets', f.active], queryFn: () => get<ProductFacets>(`/billing/products/facets${qs({ active: f.active })}`) })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/products/${id}`),
    onSuccess: () => {
      toast.success('Product archived')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const fc = facets.data
  const columns: Column<ProductX>[] = [
    {
      key: 'name',
      header: 'Product',
      fixed: true,
      cell: (p) => (
        <div className="flex min-w-0 items-center gap-3">
          {p.photo ? <img src={p.photo.url} alt="" className="h-10 w-10 shrink-0 rounded-xl border border-line object-cover" /> : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-s2 text-faint"><Package className="h-4 w-4" aria-hidden /></span>}
          <div className="min-w-0">
            <b className="block truncate">{p.name}</b>
            <span className="block truncate text-xs text-dim">{[p.brand, p.category, p.sku].filter(Boolean).join(' · ')}</span>
          </div>
          {!p.active && <Badge>Inactive</Badge>}
        </div>
      ),
    },
    { key: 'type', header: 'Type', cell: (p) => (isService(p) ? <Badge tone="info">Service</Badge> : <Badge tone="accent">Product</Badge>) },
    { key: 'hsn', header: 'HSN/SAC', cell: (p) => p.hsn || '—', hidden: true },
    { key: 'barcode', header: 'Barcode', cell: (p) => (p.barcode ? <span className="whitespace-nowrap font-mono text-xs">{p.barcode}</span> : '—'), hidden: true, added: true },
    {
      key: 'price',
      header: 'Sale price',
      className: 'text-right',
      cell: (p) => (
        <div>
          <b className="block tabular-nums">{inr(withGst(p.price, p.gstRate, p.priceInclGst ? p.priceGross : null), { decimals: true })}</b>
          <span className="block text-[11px] tabular-nums text-faint">{inr(p.price, { decimals: true })} without GST</span>
        </div>
      ),
    },
    { key: 'cost', header: 'Purchase price', className: 'text-right', cell: (p) => <span className="tabular-nums text-dim">{p.purchasePrice ? inr(p.purchasePrice, { decimals: true }) : '—'}</span> },
    { key: 'gst', header: 'GST', cell: (p) => `${p.gstRate}%` },
    { key: 'stock', header: 'Stock', cell: (p) => (isService(p) ? <span className="text-xs text-faint">No stock</span> : <StockBadge state={p.trackStock ? p.stockState : null} stock={p.stock} unit={p.unit} />) },
    ...(can('products.delete')
      ? [
          {
            key: 'x',
            header: '',
            fixed: true,
            cell: (p: ProductX) => (
              <Button
                size="sm"
                variant="ghost"
                onClick={async (e) => {
                  e.stopPropagation()
                  if ((await confirm({ title: `Archive ${p.name}?`, body: 'It disappears from pickers; past documents are unchanged.', confirm: 'Archive', danger: true })).ok) remove.mutate(p.id)
                }}
              >
                Archive
              </Button>
            ),
          },
        ]
      : []),
  ]
  const all = !f.category && !f.stock
  return (
    <Panel>
      {fc && (
        <div className="mb-3 space-y-2">
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="group" aria-label="Filter by category or stock">
            <Chip on={all} onClick={() => set({ category: '', stock: '' })}>
              All · {fc.total}
            </Chip>
            <Chip on={f.stock === 'low'} tone="warn" onClick={() => set({ category: '', stock: f.stock === 'low' ? '' : 'low' })}>
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Low stock · {fc.low}
            </Chip>
            {fc.out > 0 && (
              <Chip on={f.stock === 'out'} tone="bad" onClick={() => set({ category: '', stock: f.stock === 'out' ? '' : 'out' })}>
                Out of stock · {fc.out}
              </Chip>
            )}
            {fc.categories.map((c) => {
              const key = c.name || '__none'
              return (
                <Chip key={key} on={f.category === key} onClick={() => set({ stock: '', category: f.category === key ? '' : key })}>
                  {c.name || 'No category'} · {c.count}
                </Chip>
              )
            })}
          </div>
          {fc.stock && (
            <p className="text-xs text-dim">
              Stock value <b className="text-fg">{inrShort(fc.stock.value)}</b> at purchase price · <b className="text-fg">{inrShort(fc.stock.saleValue)}</b> at sale price (without GST) · {fc.stock.inStock} of {fc.stock.tracked} stock-tracked items on hand
            </p>
          )}
        </div>
      )}
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : (
        <>
          <DataTable
            id="billing-products"
            rows={list.data?.data}
            columns={columns}
            loading={list.isLoading}
            onRowClick={(p) => setDetail(p.id)}
            toolbar={
              <div className="flex w-full flex-wrap items-end gap-2">
                <SearchBox value={f.q} onChange={(q) => set({ q })} placeholder="Search or scan: name, SKU, brand, HSN, barcode…" />
                <Field label="Show" className="w-36">
                  <Select value={f.active} onChange={(e) => set({ active: e.target.value })}>
                    <option value="">All</option>
                    <option value="true">Active only</option>
                  </Select>
                </Field>
                {can('products.create') && <ImportButton kind="products" />}
                {can('billing.export') && <ExportButton path="/billing/products/export" filename="products.csv" />}
                {can('products.create') && (
                  <Button onClick={() => setAdding(true)}>
                    <Plus className="h-4 w-4" /> Product
                  </Button>
                )}
              </div>
            }
            empty={
              f.q || f.category || f.stock ? (
                <Empty title="Nothing matches these filters">
                  <button type="button" className="text-accent underline" onClick={() => set({ q: '', category: '', stock: '' })}>
                    Show all products
                  </button>
                </Empty>
              ) : (
                <Empty title="No products yet">Add products and services to pick them on quotations, invoices and purchases.</Empty>
              )
            }
          />
          {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => set({ page })} />}
        </>
      )}
      <ProductForm product={null} open={adding} onOpenChange={setAdding} />
      <ProductDetailDialog productId={detail} onClose={() => setDetail(null)} />
    </Panel>
  )
}

import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, ChevronRight, ClipboardList, IndianRupee, Minus, PackageCheck, Plus, Tags } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { cn, fmtDate, inr, inrShort, initials } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { SearchBox, refreshBilling, rupeeInput } from '../kit'
import { ProductDetailDialog } from '../product/ProductDetail'
import { StockMoveDialog } from '../product/StockMoveDialog'
import { StockTimeline } from '../product/StockTimeline'
import { qtyText, withGst, type ProductX } from '../product/lib'

type Stock = '' | 'in' | 'low' | 'out' | 'positive'
type Sort = 'name' | 'qty' | 'updated' | 'value' | 'saleValue'
type Inv = {
  data: ProductX[]
  summary: { products: number; units: number; value: number; saleValue: number; out: number; low: number; in: number; lowUnits: number; positive: number }
  categories: { name: string; count: number }[]
  meta: { total: number; page: number; limit: number; pages: number }
}
type Filters = { q: string; category: string; stock: Stock; sort: Sort; page: number }

const STOCKS: Stock[] = ['in', 'low', 'out', 'positive']
const money = (p?: number | null) => inr(p || 0, { decimals: true })
const STATE: Record<string, { label: string; tone: 'ok' | 'warn' | 'bad' }> = { in: { label: 'In stock', tone: 'ok' }, low: { label: 'Low stock', tone: 'warn' }, out: { label: 'Out of stock', tone: 'bad' } }

/** A summary tile that also filters the list; pressed while its filter is on. */
function FilterTile({ label, value, sub, icon: Icon, active, tone, onClick }: { label: string; value: string; sub: string; icon: typeof Tags; active: boolean; tone?: 'warn'; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'min-w-0 rounded-2xl border bg-surface p-4 text-left transition-colors hover:border-accent/50 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]',
        active ? 'border-accent bg-tint shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_16%,transparent)]' : 'border-line',
      )}
    >
      <div className="flex items-center gap-2">
        <span className={cn('grid h-8 w-8 shrink-0 place-items-center rounded-xl', tone === 'warn' ? 'bg-warn-d text-warn' : 'bg-tint text-accent', active && 'bg-accent text-accent-fg')}>
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <span className="truncate text-[11.5px] font-bold uppercase tracking-wider text-faint">{label}</span>
      </div>
      <div className={cn('mt-2 truncate text-[22px] font-extrabold tabular-nums tracking-tight', tone === 'warn' && 'text-warn')}>{value}</div>
      <div className="mt-0.5 truncate text-xs text-dim">{sub}</div>
    </button>
  )
}

/** Price with GST on top and without GST below (paise). */
const PriceCell = ({ net, rate, typed }: { net?: number; rate: number; typed?: number | null }) =>
  net ? (
    <div className="text-right">
      <b className="block tabular-nums">{money(withGst(net, rate, typed))}</b>
      <span className="block text-[11px] tabular-nums text-faint">{money(net)} without GST</span>
    </div>
  ) : (
    <span className="block text-right text-faint">—</span>
  )

/** Stock levels (tiles that filter, search, category, stock state, paging, stock in / out, stock count) and the stock timeline. */
export default function InventoryTab() {
  const can = useCan()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const urlStock = params.get('stock') as Stock | null
  const [view, setView] = useState<'stock' | 'timeline'>('stock')
  const [f, setF] = useState<Filters>(() => ({ q: '', category: '', stock: urlStock && STOCKS.includes(urlStock) ? urlStock : '', sort: 'name', page: 1 }))
  const [detail, setDetail] = useState<string | null>(null)
  const [move, setMove] = useState<{ p: ProductX; mode: 'in' | 'out' } | null>(null)
  const [counting, setCounting] = useState(false)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  // A link such as /billing?tab=inventory&stock=low (Overview's low-stock list) sets the stock filter.
  const [linked, setLinked] = useState(urlStock)
  if (linked !== urlStock) {
    setLinked(urlStock)
    if (urlStock && STOCKS.includes(urlStock)) {
      setView('stock')
      setF((x) => ({ ...x, stock: urlStock, sort: 'name', page: 1 }))
    }
  }
  const set = (patch: Partial<Filters>) => {
    setF((x) => ({ ...x, ...patch, page: patch.page ?? 1 }))
    if (params.has('stock') && ('stock' in patch || 'sort' in patch)) {
      const next = new URLSearchParams(params)
      next.delete('stock')
      setParams(next, { replace: true })
    }
  }
  const inv = useQuery({ queryKey: ['billing', 'inventory', f], queryFn: () => get<Inv>(`/billing/inventory${qs({ ...f, limit: 25 })}`), placeholderData: keepPreviousData, enabled: view === 'stock' })
  const rows = inv.data?.data
  const s = inv.data?.summary
  const changed = (rows || []).filter((p) => counts[p.id] !== undefined && counts[p.id] !== '' && Number(counts[p.id]) !== p.stock)
  const bulk = useMutation({
    mutationFn: () => post<{ changed: number; unchanged: number }>('/billing/inventory/bulk', { reason, items: changed.map((p) => ({ productId: p.id, stock: Number(counts[p.id]) })) }),
    onSuccess: (r) => {
      toast.success(`Stock count saved: ${r.changed} product${r.changed === 1 ? '' : 's'} updated`)
      setCounting(false)
      setCounts({})
      setReason('')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const tile = f.stock === 'low' && f.sort === 'name' ? 'low' : f.stock === 'positive' ? (f.sort === 'saleValue' ? 'sale' : f.sort === 'value' ? 'cost' : 'positive') : ''
  const pick = (t: 'low' | 'positive' | 'sale' | 'cost') =>
    tile === t ? set({ stock: '', sort: 'name' }) : set(t === 'low' ? { stock: 'low', sort: 'name' } : { stock: 'positive', sort: t === 'sale' ? 'saleValue' : t === 'cost' ? 'value' : 'name' })
  const adjust = can('inventory.adjust')

  const columns = useMemo<Column<ProductX>[]>(
    () => [
      {
        key: 'item',
        header: 'Item',
        fixed: true,
        cell: (p) => (
          <div className="flex min-w-0 items-center gap-3">
            {p.photo ? (
              <img src={p.photo.url} alt="" className="h-10 w-10 shrink-0 rounded-xl border border-line object-cover" />
            ) : (
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-tint text-xs font-extrabold text-accent" aria-hidden>
                {initials(p.name)}
              </span>
            )}
            <div className="min-w-0">
              <b className="block truncate">{p.name}</b>
              <span className="block truncate text-xs text-dim">{[p.category, p.brand, p.sku].filter(Boolean).join(' · ') || 'No category'}</span>
            </div>
          </div>
        ),
      },
      {
        key: 'qty',
        header: 'Qty',
        className: 'text-right',
        cell: (p) => (
          <span className={cn('whitespace-nowrap font-extrabold tabular-nums', p.stock <= 0 && 'text-bad')}>
            {qtyText(p.stock)} <span className="text-xs font-semibold text-faint">{p.unit}</span>
          </span>
        ),
      },
      ...(counting
        ? [
            {
              key: 'count',
              header: 'Counted',
              fixed: true,
              cell: (p: ProductX) => (
                <Input
                  className="h-9 w-24"
                  inputMode="decimal"
                  aria-label={`Counted stock of ${p.name}`}
                  placeholder={String(p.stock)}
                  value={counts[p.id] ?? ''}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setCounts({ ...counts, [p.id]: rupeeInput(e.target.value) })}
                />
              ),
            },
          ]
        : []),
      { key: 'status', header: 'Status', cell: (p) => (p.stockState ? <Badge tone={STATE[p.stockState].tone}>{STATE[p.stockState].label}</Badge> : null) },
      { key: 'buy', header: 'Purchase price', className: 'text-right', cell: (p) => <PriceCell net={p.purchasePrice} rate={p.gstRate} typed={p.purchaseInclGst ? p.purchaseGross : null} /> },
      { key: 'sale', header: 'Sale price', className: 'text-right', cell: (p) => <PriceCell net={p.price} rate={p.gstRate} typed={p.priceInclGst ? p.priceGross : null} /> },
      { key: 'barcode', header: 'Barcode', hidden: true, added: true, cell: (p) => (p.barcode ? <span className="whitespace-nowrap font-mono text-xs">{p.barcode}</span> : '—') },
      { key: 'alert', header: 'Alert at', className: 'text-right', hidden: true, cell: (p) => <span className="tabular-nums text-dim">{p.lowStockAt || 0}</span> },
      { key: 'value', header: 'Value at cost', className: 'text-right', hidden: true, cell: (p) => <span className="tabular-nums">{money(p.value)}</span> },
      { key: 'updated', header: 'Last updated', cell: (p) => <span className="whitespace-nowrap text-xs text-dim">{p.updatedAt ? fmtDate(p.updatedAt) : '—'}</span> },
      ...(!counting
        ? [
            {
              key: 'x',
              header: '',
              fixed: true,
              cell: (p: ProductX) => (
                <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                  {adjust && (
                    <>
                      <Button size="sm" variant="soft" onClick={() => setMove({ p, mode: 'in' })} aria-label={`Stock in ${p.name}`}>
                        <Plus className="h-3.5 w-3.5" /> Stock in
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setMove({ p, mode: 'out' })} disabled={p.stock <= 0} aria-label={`Stock out ${p.name}`}>
                        <Minus className="h-3.5 w-3.5" /> Stock out
                      </Button>
                    </>
                  )}
                  <Button size="sm" variant="ghost" className="w-8 px-0" onClick={() => setDetail(p.id)} aria-label={`Open ${p.name}`}>
                    <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              ),
            },
          ]
        : []),
    ],
    [adjust, counting, counts],
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented
          label="Inventory view"
          value={view}
          onChange={(v) => {
            setView(v)
            setCounting(false)
          }}
          options={[
            { value: 'stock', label: 'Stock' },
            { value: 'timeline', label: 'Timeline' },
          ]}
        />
        {view === 'stock' && s && (
          <p className="text-xs text-dim">
            {s.products} stock-tracked item{s.products === 1 ? '' : 's'} · {s.out} out of stock
          </p>
        )}
      </div>
      {view === 'timeline' ? (
        <Panel>
          <StockTimeline onProduct={setDetail} />
        </Panel>
      ) : (
        <>
          {s && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <FilterTile label="Low stock" icon={AlertTriangle} tone={s.low ? 'warn' : undefined} value={`${s.low} item${s.low === 1 ? '' : 's'}`} sub={`${qtyText(s.lowUnits)} qty in all · at or below alert`} active={tile === 'low'} onClick={() => pick('low')} />
              <FilterTile label="Positive stock" icon={PackageCheck} value={`${s.positive} item${s.positive === 1 ? '' : 's'}`} sub={`${qtyText(s.units)} qty on hand`} active={tile === 'positive'} onClick={() => pick('positive')} />
              <FilterTile label="Stock value · sale price" icon={Tags} value={inrShort(s.saleValue)} sub="Without GST · highest first" active={tile === 'sale'} onClick={() => pick('sale')} />
              <FilterTile label="Stock value · purchase price" icon={IndianRupee} value={inrShort(s.value)} sub="Without GST · highest first" active={tile === 'cost'} onClick={() => pick('cost')} />
            </div>
          )}
          <Panel>
            {inv.error ? (
              <ErrorState error={inv.error} onRetry={inv.refetch} />
            ) : (
              <>
                <DataTable
                  id="billing-inventory-stock"
                  rows={rows}
                  columns={columns}
                  loading={inv.isLoading}
                  onRowClick={counting ? undefined : (p) => setDetail(p.id)}
                  toolbar={
                    <div className="flex w-full flex-wrap items-end gap-2">
                      <SearchBox value={f.q} onChange={(q) => set({ q })} placeholder="Search or scan: item, SKU, brand, barcode…" />
                      <Field label="Category" className="w-48">
                        <Select value={f.category} onChange={(e) => set({ category: e.target.value })} aria-label="Category">
                          <option value="">All categories</option>
                          {inv.data?.categories.map((c) => (
                            <option key={c.name || '__none'} value={c.name || '__none'}>
                              {c.name || 'No category'} · {c.count}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="Stock" className="w-40">
                        <Select value={f.stock} onChange={(e) => set({ stock: e.target.value as Stock })} aria-label="Stock">
                          <option value="">All{s ? ` · ${s.products}` : ''}</option>
                          <option value="in">In stock{s ? ` · ${s.in}` : ''}</option>
                          <option value="low">Low{s ? ` · ${s.low}` : ''}</option>
                          <option value="out">Out{s ? ` · ${s.out}` : ''}</option>
                          <option value="positive">Any on hand{s ? ` · ${s.positive}` : ''}</option>
                        </Select>
                      </Field>
                      <Field label="Sort" className="w-44">
                        <Select value={f.sort} onChange={(e) => set({ sort: e.target.value as Sort })} aria-label="Sort">
                          <option value="name">Name</option>
                          <option value="qty">Most stock</option>
                          <option value="updated">Recently updated</option>
                          <option value="saleValue">Value at sale price</option>
                          <option value="value">Value at purchase price</option>
                        </Select>
                      </Field>
                      {adjust &&
                        (counting ? (
                          <>
                            <Field className="min-w-48 flex-1">
                              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason, e.g. March stock count" aria-label="Reason for the stock count" maxLength={300} />
                            </Field>
                            <Button variant="secondary" onClick={() => { setCounting(false); setCounts({}) }}>
                              Cancel
                            </Button>
                            <Button disabled={!changed.length || reason.trim().length < 2} loading={bulk.isPending} onClick={() => bulk.mutate()}>
                              Save {changed.length || ''} change{changed.length === 1 ? '' : 's'}
                            </Button>
                          </>
                        ) : (
                          <Button variant="secondary" onClick={() => setCounting(true)} disabled={!rows?.length}>
                            <ClipboardList className="h-4 w-4" /> Stock count
                          </Button>
                        ))}
                    </div>
                  }
                  empty={
                    f.q || f.category || f.stock ? (
                      <Empty title="Nothing matches these filters">
                        <button type="button" className="text-accent underline" onClick={() => set({ q: '', category: '', stock: '', sort: 'name' })}>
                          Clear the filters
                        </button>
                      </Empty>
                    ) : (
                      <Empty title="No stock-tracked products yet">
                        Turn on “Track stock” for a product in the <Link className="text-accent underline" to="/billing?tab=products">Products</Link> tab.
                      </Empty>
                    )
                  }
                />
                {inv.data?.meta && <Pagination page={inv.data.meta.page} pages={inv.data.meta.pages} total={inv.data.meta.total} onPage={(page) => set({ page })} />}
              </>
            )}
            {counting && <p className="mt-2 text-xs text-faint">Enter the counted quantity for the products on this page you checked; leave the rest empty. Each change is logged as an adjustment.</p>}
          </Panel>
        </>
      )}
      <ProductDetailDialog productId={detail} onClose={() => setDetail(null)} />
      <StockMoveDialog key={move ? `${move.p.id}-${move.mode}` : 'none'} product={move?.p || null} mode={move?.mode || 'in'} onClose={() => setMove(null)} />
    </div>
  )
}

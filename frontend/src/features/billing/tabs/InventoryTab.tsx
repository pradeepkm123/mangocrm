import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ClipboardList, SlidersHorizontal } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDateTime, inrShort, toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { Dialog } from '@/components/ui/dialog'
import { errMsg } from '../../shared'
import { SearchBox, Stat, StockBadge, money, refreshBilling, rupeeInput } from '../kit'
import type { BProduct, StockMove } from '../types'

type Inv = { data: BProduct[]; summary: { products: number; units: number; value: number; saleValue: number; out: number; low: number; in: number } }
const KIND: Record<string, string> = { opening: 'Opening stock', purchase: 'Purchase', sale: 'Sale', sale_return: 'Sales return', purchase_return: 'Purchase return', job_issue: 'Issued to job', job_return: 'Returned from job', adjustment: 'Adjustment', transfer: 'Transfer' }

/** Stock levels with In stock / Low / Out filters, valuation, stock log, adjustments and stock count. */
export default function InventoryTab() {
  const can = useCan()
  const qc = useQueryClient()
  const [f, setF] = useState<{ q: string; stock: '' | 'in' | 'low' | 'out' }>({ q: '', stock: '' })
  const [log, setLog] = useState<BProduct | null>(null)
  const [adjust, setAdjust] = useState<BProduct | null>(null)
  const [counting, setCounting] = useState(false)
  const [counts, setCounts] = useState<Record<string, string>>({})
  const [reason, setReason] = useState('')
  const inv = useQuery({ queryKey: ['billing', 'inventory', f], queryFn: () => get<Inv>(`/billing/inventory${qs(f)}`), placeholderData: keepPreviousData })
  const rows = inv.data?.data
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

  const columns = useMemo<Column<BProduct>[]>(
    () => [
      { key: 'name', header: 'Product', fixed: true, cell: (p) => <div className="min-w-0"><b className="block truncate">{p.name}</b><span className="block truncate text-xs text-dim">{[p.brand, p.sku].filter(Boolean).join(' · ')}</span></div> },
      { key: 'stock', header: 'Stock', cell: (p) => <StockBadge state={p.stockState} stock={p.stock} unit={p.unit} /> },
      ...(counting
        ? [
            {
              key: 'count',
              header: 'Counted',
              fixed: true,
              cell: (p: BProduct) => (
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
      { key: 'low', header: 'Alert at', className: 'text-right', cell: (p) => <span className="tabular-nums text-dim">{p.lowStockAt || 0}</span> },
      { key: 'cost', header: 'Cost', className: 'text-right', cell: (p) => <span className="tabular-nums text-dim">{money(p.purchasePrice)}</span>, hidden: true },
      { key: 'value', header: 'Value at cost', className: 'text-right', cell: (p) => <b className="tabular-nums">{money(p.value)}</b> },
      ...(can('inventory.adjust') && !counting
        ? [
            {
              key: 'x',
              header: '',
              fixed: true,
              cell: (p: BProduct) => (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={(e) => {
                    e.stopPropagation()
                    setAdjust(p)
                  }}
                >
                  <SlidersHorizontal className="h-4 w-4" /> Adjust
                </Button>
              ),
            },
          ]
        : []),
    ],
    [can, counting, counts],
  )
  const s = inv.data?.summary
  return (
    <div className="space-y-3">
      {s && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Stock value (cost)" value={inrShort(s.value)} sub={`${s.units} units in ${s.products} products`} />
          <Stat label="Stock value (sale price)" value={inrShort(s.saleValue)} sub="Excluding GST" />
          <Stat label="Low stock" value={s.low} tone={s.low ? 'warn' : undefined} sub="At or below the alert level" />
          <Stat label="Out of stock" value={s.out} tone={s.out ? 'bad' : undefined} sub={`${s.in} products well stocked`} />
        </div>
      )}
      <Panel>
        {inv.error ? (
          <ErrorState error={inv.error} onRetry={inv.refetch} />
        ) : (
          <DataTable
            id="billing-inventory"
            rows={rows}
            columns={columns}
            loading={inv.isLoading}
            onRowClick={counting ? undefined : (p) => setLog(p)}
            toolbar={
              <div className="flex w-full flex-wrap items-center gap-2">
                <Segmented
                  value={f.stock || 'all'}
                  onChange={(v) => setF({ ...f, stock: v === 'all' ? '' : (v as 'in' | 'low' | 'out') })}
                  options={[
                    { value: 'all', label: `All${s ? ` ${s.products}` : ''}` },
                    { value: 'in', label: `In stock${s ? ` ${s.in}` : ''}` },
                    { value: 'low', label: `Low${s ? ` ${s.low}` : ''}` },
                    { value: 'out', label: `Out${s ? ` ${s.out}` : ''}` },
                  ]}
                />
                <SearchBox value={f.q} onChange={(q) => setF({ ...f, q })} placeholder="Search product, SKU, brand…" />
                {can('inventory.adjust') &&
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
              <Empty title="No stock-tracked products here">
                Turn on “Track stock” for a product in the <Link className="text-accent underline" to="/billing?tab=products">Products</Link> tab.
              </Empty>
            }
          />
        )}
        {counting && <p className="mt-2 text-xs text-faint">Enter the counted quantity for the products you checked; leave the rest empty. Each change is logged as an adjustment.</p>}
      </Panel>
      <StockLog product={log} onOpenChange={(o) => !o && setLog(null)} />
      <AdjustDialog product={adjust} onOpenChange={(o) => !o && setAdjust(null)} />
    </div>
  )
}

function StockLog({ product, onOpenChange }: { product: BProduct | null; onOpenChange: (o: boolean) => void }) {
  const q = useQuery({ queryKey: ['billing', 'stock-log', product?.id], queryFn: () => get<{ product: BProduct; moves: StockMove[] }>(`/billing/inventory/${product!.id}/log`), enabled: !!product })
  return (
    <Dialog open={!!product} onOpenChange={onOpenChange} title={`Stock log · ${product?.name || ''}`} description={q.data ? `Now ${q.data.product.stock} ${q.data.product.unit || ''}` : undefined} className="max-w-2xl">
      {q.isLoading ? (
        <SkeletonRows rows={4} />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : !q.data?.moves.length ? (
        <Empty title="No stock movements yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-[13px]">
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2">When</th>
                <th className="py-2">What</th>
                <th className="py-2 text-right">Change</th>
                <th className="py-2 text-right">Balance</th>
              </tr>
            </thead>
            <tbody>
              {q.data.moves.map((m) => (
                <tr key={m.id} className="border-t border-line align-top">
                  <td className="py-2 text-dim">{fmtDateTime(m.at)}</td>
                  <td className="py-2">
                    <b>{KIND[m.kind] || m.kind}</b>
                    {m.ref?.label && m.ref.kind === 'BillingDoc' ? (
                      <Link className="ml-1 text-accent hover:underline" to={`/billing/${m.ref.id}`}>
                        {m.ref.label}
                      </Link>
                    ) : m.ref?.label && m.ref.kind === 'Purchase' ? (
                      <Link className="ml-1 text-accent hover:underline" to={`/billing/purchases/${m.ref.id}`}>
                        {m.ref.label}
                      </Link>
                    ) : null}
                    {m.note && <span className="block text-xs text-dim">{m.note}</span>}
                    {m.by?.name && <span className="block text-xs text-faint">by {m.by.name}</span>}
                  </td>
                  <td className="py-2 text-right">
                    <Badge tone={m.qty > 0 ? 'ok' : 'bad'}>
                      {m.qty > 0 ? '+' : ''}
                      {m.qty}
                    </Badge>
                  </td>
                  <td className="py-2 text-right font-semibold tabular-nums">{m.balance}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  )
}

function AdjustDialog({ product, onOpenChange }: { product: BProduct | null; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const [mode, setMode] = useState<'add' | 'remove' | 'set'>('add')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [cost, setCost] = useState('')
  useEffect(() => {
    if (product) {
      setMode('add')
      setQty('')
      setReason('')
      setCost(product.purchasePrice ? toRupees(product.purchasePrice) : '')
    }
  }, [product])
  const n = Number(qty || 0)
  const after = product ? (mode === 'add' ? product.stock + n : mode === 'remove' ? product.stock - n : n) : 0
  const m = useMutation({
    mutationFn: () => post('/billing/inventory/adjust', { productId: product!.id, mode, qty: n, reason, ...(mode === 'add' && cost ? { unitCost: Number(cost) } : {}) }),
    onSuccess: () => {
      toast.success(`Stock of ${product!.name} is now ${after}`)
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  return (
    <Dialog
      open={!!product}
      onOpenChange={onOpenChange}
      title={`Adjust stock · ${product?.name || ''}`}
      description={product ? `Current stock: ${product.stock} ${product.unit || ''}` : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={qty === '' || (mode !== 'set' && !(n > 0)) || reason.trim().length < 2 || after < 0} loading={m.isPending} onClick={() => m.mutate()}>
            Save · new stock {after}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Change" className="sm:col-span-2">
          <Select value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="add">Add stock (found, received without a bill)</option>
            <option value="remove">Remove stock (damaged, lost, used internally)</option>
            <option value="set">Set to counted quantity</option>
          </Select>
        </Field>
        <Field label={mode === 'set' ? 'Counted quantity' : 'Quantity'} error={after < 0 ? 'Stock cannot go below zero' : undefined}>
          <Input inputMode="decimal" value={qty} onChange={(e) => setQty(rupeeInput(e.target.value))} autoFocus />
        </Field>
        {mode === 'add' && (
          <Field label="Unit cost (₹)" hint="For stock valuation">
            <Input inputMode="decimal" value={cost} onChange={(e) => setCost(rupeeInput(e.target.value))} />
          </Field>
        )}
        <Field label="Reason" className="sm:col-span-2" hint="Kept in the stock log and audit trail">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </Field>
      </div>
    </Dialog>
  )
}

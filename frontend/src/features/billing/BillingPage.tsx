import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Download, Plus, Search } from 'lucide-react'
import { api, del, download, get, patch, post, qs } from '@/lib/api'
import { DOC_LABEL, DOC_TYPES, type BillingDoc, type DocType, type Page, type Product } from '@/lib/types'
import { fmtDate, inr, inrShort, toRupees, ymd } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, PageHeader, Pagination, Panel, StatTabs, type Tone } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { applyServerErrors, errMsg } from '../shared'

export const statusTone = (s: string): Tone => (s === 'Paid' || s === 'Approved' || s === 'Converted' ? 'ok' : s === 'Unpaid' || s === 'Rejected' ? 'bad' : s === 'Partially Paid' || s === 'Sent' ? 'warn' : s === 'Cancelled' ? 'neutral' : 'info')
const COLORS: Record<string, string> = { quotation: '#8a63d2', proforma: '#2f6fe4', invoice: '#2e9e6a', challan: '#b07d0e', credit_note: '#d9363e', products: '#4a6fd1' }
const STATUSES: Record<DocType, string[]> = {
  quotation: ['Draft', 'Sent', 'Approved', 'Rejected', 'Converted', 'Cancelled'],
  proforma: ['Draft', 'Sent', 'Converted', 'Cancelled'],
  invoice: ['Unpaid', 'Partially Paid', 'Paid', 'Cancelled'],
  challan: ['Draft', 'Sent', 'Cancelled'],
  credit_note: ['Draft', 'Sent', 'Cancelled'],
}

export default function BillingPage() {
  const [sp, setSp] = useSearchParams()
  const navigate = useNavigate()
  const can = useCan()
  const tab = (sp.get('tab') || 'invoice') as DocType | 'products'
  const f = { q: sp.get('q') || '', status: sp.get('status') || '', page: Number(sp.get('page') || 1) }
  const [q, setQ] = useState(f.q)
  useEffect(() => setQ(f.q), [tab]) // eslint-disable-line react-hooks/exhaustive-deps
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  const set = (p: Record<string, string | number>) => {
    const n = new URLSearchParams(sp)
    for (const [k, v] of Object.entries(p)) v ? n.set(k, String(v)) : n.delete(k)
    if (!('page' in p)) n.delete('page')
    setSp(n, { replace: true })
  }
  const counts = useQuery({ queryKey: ['billing', 'counts'], queryFn: () => get<Record<string, { n: number; total: number; paid: number }>>('/billing/counts') })
  const docs = useQuery({ queryKey: ['billing', 'docs', tab, f], queryFn: () => api<Page<BillingDoc>>(`/billing/docs${qs({ type: tab, ...f, limit: 25 })}`), enabled: tab !== 'products', placeholderData: keepPreviousData })
  const inv = counts.data?.invoice

  const columns = useMemo<Column<BillingDoc>[]>(
    () => [
      { key: 'number', header: 'Number', fixed: true, cell: (d) => <b>{d.number}</b> },
      { key: 'date', header: 'Date', cell: (d) => fmtDate(d.date) },
      { key: 'customer', header: 'Customer', fixed: true, cell: (d) => <div className="min-w-0"><b className="block truncate">{d.customerSnapshot?.name}</b><span className="block truncate text-xs text-dim">{d.customerSnapshot?.gstin || d.customerSnapshot?.phone}</span></div> },
      { key: 'status', header: 'Status', cell: (d) => <Badge tone={statusTone(d.status)}>{d.status}</Badge> },
      { key: 'tax', header: 'GST', className: 'text-right', cell: (d) => <span className="tabular-nums text-dim">{inr(d.totals.cgst + d.totals.sgst + d.totals.igst)}</span>, hidden: true },
      { key: 'total', header: 'Total', className: 'text-right', cell: (d) => <b className="tabular-nums">{inr(d.totals.grandTotal)}</b> },
      { key: 'balance', header: 'Balance', className: 'text-right', cell: (d) => (d.type === 'invoice' && d.totals.grandTotal - d.amountPaid > 0 && d.status !== 'Cancelled' ? <b className="tabular-nums text-bad">{inr(d.totals.grandTotal - d.amountPaid)}</b> : <span className="text-faint">—</span>) },
      { key: 'due', header: 'Due / valid till', cell: (d) => fmtDate(d.dueDate || d.validUntil), hidden: true },
    ],
    [],
  )

  return (
    <div className="page-in">
      <PageHeader
        kicker="Accounts"
        title="Billing Desk"
        subtitle={inv ? `${inrShort(inv.total)} invoiced · ${inrShort(inv.total - inv.paid)} outstanding` : 'Quotations, GST invoices, payments and products'}
        actions={
          <>
            {can('billing.export') && tab !== 'products' && <Button variant="secondary" onClick={() => download(`/billing/export${qs({ type: tab, ...f, page: undefined })}`, `${tab}-${ymd()}.csv`).catch(errMsg)}><Download className="h-4 w-4" /> Export</Button>}
            {can('billing.create') && <Button onClick={() => navigate(`/billing/new?type=${tab === 'products' ? 'quotation' : tab}`)}><Plus className="h-4 w-4" /> New {tab === 'products' ? 'quotation' : DOC_LABEL[tab].toLowerCase()}</Button>}
          </>
        }
      />
      <StatTabs
        items={[...DOC_TYPES.map((d) => ({ key: d, label: DOC_LABEL[d] + 's', value: counts.data?.[d]?.n ?? 0, color: COLORS[d] })), ...(can('products.view') ? [{ key: 'products', label: 'Products', value: '📦', color: COLORS.products }] : [])]}
        active={tab}
        onSelect={(k) => setSp(new URLSearchParams({ tab: k }), { replace: true })}
      />
      {tab === 'products' ? (
        <ProductsPanel />
      ) : (
        <Panel>
          {docs.error ? (
            <ErrorState error={docs.error} onRetry={docs.refetch} />
          ) : (
            <>
              <DataTable
                id={`billing-${tab}`}
                rows={docs.data?.data}
                columns={columns}
                loading={docs.isLoading}
                onRowClick={(d) => navigate(`/billing/${d.id}`)}
                toolbar={
                  <>
                    <div className="relative min-w-52 flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
                      <Input type="search" className="pl-9" value={q} placeholder="Search number or customer…" onChange={(e) => { setQ(e.target.value); clearTimeout(t.current); t.current = setTimeout(() => set({ q: e.target.value }), 300) }} />
                    </div>
                    <Select className="w-auto" value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Status">
                      <option value="">Any status</option>
                      {STATUSES[tab].map((s) => <option key={s}>{s}</option>)}
                    </Select>
                  </>
                }
                empty={<Empty title={`No ${DOC_LABEL[tab].toLowerCase()}s yet`} action={can('billing.create') ? <Button onClick={() => navigate(`/billing/new?type=${tab}`)}><Plus className="h-4 w-4" /> Create one</Button> : undefined} />}
              />
              {docs.data && <Pagination page={docs.data.meta.page} pages={docs.data.meta.pages} total={docs.data.meta.total} onPage={(p) => set({ page: p })} />}
            </>
          )}
        </Panel>
      )}
    </div>
  )
}

function ProductsPanel() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<Product | null | 'new'>(null)
  const { data, isLoading } = useQuery({ queryKey: ['products', q], queryFn: () => api<Page<Product>>(`/products${qs({ q, limit: 200 })}`), placeholderData: keepPreviousData })
  const remove = useMutation({ mutationFn: (id: string) => del(`/products/${id}`), onSuccess: () => { toast.success('Product archived'); qc.invalidateQueries({ queryKey: ['products'] }) }, onError: errMsg })
  const columns: Column<Product>[] = [
    { key: 'name', header: 'Product', fixed: true, cell: (p) => <div><b>{p.name}</b>{!p.active && <Badge className="ml-2">Inactive</Badge>}<span className="block text-xs text-dim">{p.category}</span></div> },
    { key: 'sku', header: 'SKU', cell: (p) => p.sku || '—' },
    { key: 'hsn', header: 'HSN/SAC', cell: (p) => p.hsn || '—' },
    { key: 'price', header: 'Price (excl. GST)', className: 'text-right', cell: (p) => <b className="tabular-nums">{inr(p.price, { decimals: true })}</b> },
    { key: 'gst', header: 'GST', cell: (p) => `${p.gstRate}%` },
    { key: 'unit', header: 'Unit', cell: (p) => p.unit, hidden: true },
    ...(can('products.delete') ? [{ key: 'x', header: '', fixed: true, cell: (p: Product) => <Button size="sm" variant="ghost" onClick={async (e) => { e.stopPropagation(); if ((await confirm({ title: `Archive ${p.name}?`, confirm: 'Archive', danger: true })).ok) remove.mutate(p.id) }}>Archive</Button> }] : []),
  ]
  return (
    <Panel>
      <DataTable
        id="products"
        rows={data?.data}
        columns={columns}
        loading={isLoading}
        onRowClick={can('products.edit') ? (p) => setEdit(p) : undefined}
        toolbar={<>
          <Input type="search" className="max-w-sm" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products…" />
          {can('products.create') && <Button size="sm" onClick={() => setEdit('new')}><Plus className="h-4 w-4" /> Product</Button>}
        </>}
        empty={<Empty title="No products yet">Add products and services to pick them on quotations and invoices.</Empty>}
      />
      <ProductForm product={edit === 'new' ? null : edit} open={edit !== null} onOpenChange={(o) => !o && setEdit(null)} />
    </Panel>
  )
}

function ProductForm({ product, open, onOpenChange }: { product: Product | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient()
  const blank = { name: '', sku: '', hsn: '', category: '', unit: 'Nos', price: '', gstRate: '18', active: true }
  const [v, setV] = useState(blank)
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (open) {
      setErrors({})
      setV(product ? { name: product.name, sku: product.sku || '', hsn: product.hsn || '', category: product.category || '', unit: product.unit || 'Nos', price: toRupees(product.price), gstRate: String(product.gstRate), active: product.active } : blank)
    }
  }, [open, product]) // eslint-disable-line react-hooks/exhaustive-deps
  const m = useMutation({
    mutationFn: () => {
      const body = { ...v, price: Number(v.price), gstRate: Number(v.gstRate), sku: v.sku || undefined, hsn: v.hsn || undefined, category: v.category || undefined }
      return product ? patch(`/products/${product.id}`, body) : post('/products', body)
    },
    onSuccess: () => { toast.success('Product saved'); qc.invalidateQueries({ queryKey: ['products'] }); onOpenChange(false) },
    onError: (e) => applyServerErrors(e, ((k: string, o: { message?: string }) => setErrors((x) => ({ ...x, [k]: o.message || '' }))) as never),
  })
  const s = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value })
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={product ? 'Edit product' : 'New product'} footer={<><Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={!v.name.trim() || !(Number(v.price) >= 0) || v.price === ''} loading={m.isPending} onClick={() => m.mutate()}>Save</Button></>}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Name" error={errors.name} className="col-span-2"><Input value={v.name} onChange={s('name')} autoFocus /></Field>
        <Field label="SKU" error={errors.sku}><Input value={v.sku} onChange={s('sku')} /></Field>
        <Field label="HSN / SAC" error={errors.hsn}><Input value={v.hsn} onChange={s('hsn')} /></Field>
        <Field label="Price excl. GST (₹)" error={errors.price}><Input inputMode="decimal" value={v.price} onChange={s('price')} /></Field>
        <Field label="GST rate"><Select value={v.gstRate} onChange={s('gstRate')}>{[0, 0.25, 3, 5, 12, 18, 28].map((r) => <option key={r} value={r}>{r}%</option>)}</Select></Field>
        <Field label="Category"><Input value={v.category} onChange={s('category')} /></Field>
        <Field label="Unit"><Input value={v.unit} onChange={s('unit')} /></Field>
        <label className="col-span-2 flex items-center gap-2 text-[13px]"><input type="checkbox" className="accent-[var(--accent)]" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Active (shown when creating documents)</label>
      </div>
    </Dialog>
  )
}

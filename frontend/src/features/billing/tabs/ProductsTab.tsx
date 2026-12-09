import { useEffect, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Package, Plus } from 'lucide-react'
import { ApiError, api, del, patch, post, qs } from '@/lib/api'
import type { FileRef, Page } from '@/lib/types'
import { inr, toRupees } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { PhotoPicker } from '@/components/media'
import { errMsg } from '../../shared'
import { ExportButton, GST_RATES, ImportButton, SearchBox, StockBadge, refreshBilling, rupeeInput } from '../kit'
import type { BProduct } from '../types'

/** Product & service catalogue: prices, GST, brand, cost, stock tracking and photo. */
export default function ProductsTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [f, setF] = useState({ q: '', active: '', page: 1 })
  const [edit, setEdit] = useState<BProduct | 'new' | null>(null)
  const list = useQuery({ queryKey: ['products', 'list', f], queryFn: () => api<Page<BProduct>>(`/products${qs({ ...f, limit: 50 })}`), placeholderData: keepPreviousData })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/products/${id}`),
    onSuccess: () => {
      toast.success('Product archived')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const columns: Column<BProduct>[] = [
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
    { key: 'hsn', header: 'HSN/SAC', cell: (p) => p.hsn || '—', hidden: true },
    { key: 'price', header: 'Sale price', className: 'text-right', cell: (p) => <b className="tabular-nums">{inr(p.price, { decimals: true })}</b> },
    { key: 'cost', header: 'Purchase price', className: 'text-right', cell: (p) => <span className="tabular-nums text-dim">{p.purchasePrice ? inr(p.purchasePrice, { decimals: true }) : '—'}</span> },
    { key: 'gst', header: 'GST', cell: (p) => `${p.gstRate}%` },
    { key: 'stock', header: 'Stock', cell: (p) => <StockBadge state={p.trackStock ? p.stockState : null} stock={p.stock} unit={p.unit} /> },
    ...(can('products.delete')
      ? [
          {
            key: 'x',
            header: '',
            fixed: true,
            cell: (p: BProduct) => (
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
  return (
    <Panel>
      {list.error ? (
        <ErrorState error={list.error} onRetry={list.refetch} />
      ) : (
        <>
          <DataTable
            id="billing-products"
            rows={list.data?.data}
            columns={columns}
            loading={list.isLoading}
            onRowClick={can('products.edit') ? (p) => setEdit(p) : undefined}
            toolbar={
              <div className="flex w-full flex-wrap items-end gap-2">
                <SearchBox value={f.q} onChange={(q) => setF({ ...f, q, page: 1 })} placeholder="Search name, SKU, brand, HSN…" />
                <Field label="Show" className="w-36">
                  <Select value={f.active} onChange={(e) => setF({ ...f, active: e.target.value, page: 1 })}>
                    <option value="">All</option>
                    <option value="true">Active only</option>
                  </Select>
                </Field>
                {can('products.create') && <ImportButton kind="products" />}
                {can('billing.export') && <ExportButton path="/billing/products/export" filename="products.csv" />}
                {can('products.create') && (
                  <Button onClick={() => setEdit('new')}>
                    <Plus className="h-4 w-4" /> Product
                  </Button>
                )}
              </div>
            }
            empty={<Empty title="No products yet">Add products and services to pick them on quotations, invoices and purchases.</Empty>}
          />
          {list.data && <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => setF({ ...f, page })} />}
        </>
      )}
      <ProductForm product={edit === 'new' ? null : edit} open={edit !== null} onOpenChange={(o) => !o && setEdit(null)} />
    </Panel>
  )
}

const blank = { name: '', sku: '', hsn: '', category: '', brand: '', unit: 'Nos', price: '', purchasePrice: '', gstRate: '18', description: '', trackStock: false, openingStock: '', lowStockAt: '', active: true }

/** New / edit product dialog. onSaved gets the saved product (the document editor adds it to the bill); initialName pre-fills a new one. */
export function ProductForm({ product, open, onOpenChange, onSaved, initialName }: { product: BProduct | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved?: (p: BProduct) => void; initialName?: string }) {
  const qc = useQueryClient()
  const [v, setV] = useState(blank)
  const [photo, setPhoto] = useState<FileRef[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!open) return
    setErrors({})
    setV(
      product
        ? {
            name: product.name,
            sku: product.sku || '',
            hsn: product.hsn || '',
            category: product.category || '',
            brand: product.brand || '',
            unit: product.unit || 'Nos',
            price: toRupees(product.price),
            purchasePrice: product.purchasePrice ? toRupees(product.purchasePrice) : '',
            gstRate: String(product.gstRate),
            description: product.description || '',
            trackStock: !!product.trackStock,
            openingStock: '',
            lowStockAt: product.lowStockAt ? String(product.lowStockAt) : '',
            active: product.active,
          }
        : { ...blank, name: initialName || '' },
    )
    setPhoto(product?.photo ? [{ id: product.photo.id, url: product.photo.url, name: product.name, mime: 'image/jpeg', size: 0 }] : [])
  }, [open, product]) // eslint-disable-line react-hooks/exhaustive-deps -- initialName is read when the dialog opens
  const m = useMutation({
    mutationFn: () => {
      const body = {
        name: v.name,
        sku: v.sku || undefined,
        hsn: v.hsn || undefined,
        category: v.category || undefined,
        brand: v.brand || undefined,
        unit: v.unit || 'Nos',
        price: Number(v.price),
        purchasePrice: v.purchasePrice === '' ? 0 : Number(v.purchasePrice),
        gstRate: Number(v.gstRate),
        description: v.description || undefined,
        trackStock: v.trackStock,
        lowStockAt: Number(v.lowStockAt || 0),
        active: v.active,
        photoId: photo[0]?.id || null,
        ...(!product && v.trackStock && v.openingStock ? { openingStock: Number(v.openingStock) } : {}),
      }
      return product ? patch<BProduct>(`/products/${product.id}`, body) : post<BProduct>('/products', body)
    },
    onSuccess: (p) => {
      toast.success('Product saved')
      refreshBilling(qc)
      onSaved?.(p)
      onOpenChange(false)
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      errMsg(e)
    },
  })
  const s = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={product ? 'Edit product' : 'New product'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!v.name.trim() || v.price === '' || !(Number(v.price) >= 0)} loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={errors.name} className="sm:col-span-2">
          <Input value={v.name} onChange={s("name")} autoFocus maxLength={160} />
        </Field>
        <Field label="SKU / code" error={errors.sku}>
          <Input value={v.sku} onChange={s('sku')} />
        </Field>
        <Field label="HSN / SAC" error={errors.hsn}>
          <Input value={v.hsn} onChange={s('hsn')} />
        </Field>
        <Field label="Brand" error={errors.brand}>
          <Input value={v.brand} onChange={s('brand')} maxLength={80} />
        </Field>
        <Field label="Category" error={errors.category}>
          <Input value={v.category} onChange={s('category')} />
        </Field>
        <Field label="Sale price excl. GST (₹)" error={errors.price}>
          <Input inputMode="decimal" value={v.price} onChange={(e) => setV({ ...v, price: rupeeInput(e.target.value) })} />
        </Field>
        <Field label="Purchase price excl. GST (₹)" error={errors.purchasePrice} hint="Used for stock value and profit">
          <Input inputMode="decimal" value={v.purchasePrice} onChange={(e) => setV({ ...v, purchasePrice: rupeeInput(e.target.value) })} />
        </Field>
        <Field label="GST rate" error={errors.gstRate}>
          <Select value={v.gstRate} onChange={s('gstRate')}>
            {GST_RATES.map((r) => (
              <option key={r} value={r}>
                {r}%
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Unit" error={errors.unit}>
          <Input value={v.unit} onChange={s('unit')} maxLength={12} />
        </Field>
        <Field label="Description" error={errors.description} className="sm:col-span-2">
          <Textarea value={v.description} onChange={s('description')} maxLength={1000} />
        </Field>
        <Field className="sm:col-span-2" hint={product?.trackStock ? `Current stock: ${product.stock} ${product.unit || ''}. Change it from the Inventory tab.` : 'Stock moves automatically with invoices, challans, credit notes and purchases.'}>
          <Checkbox checked={v.trackStock} onChange={(x) => setV({ ...v, trackStock: x })} label="Track stock for this product" />
        </Field>
        {v.trackStock && !product && (
          <Field label="Opening stock" error={errors.openingStock}>
            <Input inputMode="decimal" value={v.openingStock} onChange={(e) => setV({ ...v, openingStock: rupeeInput(e.target.value) })} />
          </Field>
        )}
        {v.trackStock && (
          <Field label="Low-stock alert at" error={errors.lowStockAt} hint="Shown as low when stock is at or below this">
            <Input inputMode="numeric" value={v.lowStockAt} onChange={(e) => setV({ ...v, lowStockAt: e.target.value.replace(/[^0-9]/g, '') })} />
          </Field>
        )}
        <Field label="Photo" className="sm:col-span-2">
          <PhotoPicker value={photo} onChange={setPhoto} purpose="product.photo" max={1} camera={false} label="Add photo" />
        </Field>
        {product && (
          <Field className="sm:col-span-2">
            <Checkbox checked={v.active} onChange={(x) => setV({ ...v, active: x })} label="Active (shown when creating documents)" />
          </Field>
        )}
      </div>
    </Dialog>
  )
}

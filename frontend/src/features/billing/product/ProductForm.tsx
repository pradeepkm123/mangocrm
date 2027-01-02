import { useEffect, useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Plus, X } from 'lucide-react'
import { ApiError, api, get, patch, post, qs } from '@/lib/api'
import type { FileRef, Page } from '@/lib/types'
import { useCan } from '@/store/auth'
import { inr, toRupees } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Switch, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { PhotoPicker } from '@/components/media'
import { errMsg } from '../../shared'
import { GST_RATES, refreshBilling, rupeeInput } from '../kit'
import type { BProduct } from '../types'
import { pickLabel, type VendorProfile } from '../vendor/types'
import { isService, withGst, type ProductFacets, type ProductX } from './lib'
import { barcodeProblem, isGtin, sameCode } from './scan'
import { PageFields, blankPage, type PageValue } from './PageFields'

const MAX_SPECS = 30
/** What an empty value means: the product page shows it as "Yes" (a feature the product simply has). */
const SPEC_HINT = 'Leave the value empty for a feature the product simply has (shown as Yes).'
type SpecRow = { key: number; name: string; value: string; group: string }
let specKey = 0
const specRow = (name = '', value = '', group = ''): SpecRow => ({ key: ++specKey, name, value, group })

/**
 * Two whole codes in one box: digits that split into two GTINs (EAN-13, UPC-A or EAN-8), each with a right
 * check digit, as when a scan lands after the code that was already there. [the first, the second], or null.
 */
function joinedCodes(raw: string): [string, string] | null {
  const s = raw.trim()
  if (!/^\d{16,26}$/.test(s)) return null
  for (const n of [13, 12, 8]) {
    const a = s.slice(0, n)
    const b = s.slice(n)
    if (isGtin(a) && isGtin(b)) return [a, b]
  }
  return null
}

/** What is wrong with the specifications as typed (the server's rules), or null: the message, and the rows whose name or value it is about. */
type SpecProblem = { message: string; name: Set<number>; value: Set<number> }
function specsProblem(rows: SpecRow[]): SpecProblem | null {
  const used = rows.filter((r) => r.name.trim() || r.value.trim())
  const keys = (list: SpecRow[]) => new Set(list.map((r) => r.key))
  const none = new Set<number>()
  const noName = used.filter((r) => !r.name.trim())
  if (noName.length) return { message: 'Give each specification a name', name: keys(noName), value: none }
  const badName = used.filter((r) => /[:;]/.test(r.name))
  if (badName.length) return { message: 'A specification name cannot have : or ;', name: keys(badName), value: none }
  const badValue = used.filter((r) => r.value.includes(';'))
  if (badValue.length) return { message: 'Use a comma, not ;, in a specification', name: none, value: keys(badValue) }
  const nameOf = (r: SpecRow) => r.name.trim().toLowerCase()
  const repeated = used.filter((r) => used.filter((o) => nameOf(o) === nameOf(r)).length > 1)
  if (repeated.length) return { message: 'Each specification name only once', name: keys(repeated), value: none }
  return null
}

const blank = {
  kind: 'product' as 'product' | 'service',
  name: '',
  sku: '',
  barcode: '',
  hsn: '',
  category: '',
  brand: '',
  unit: 'Nos',
  price: '',
  priceIncl: false,
  purchasePrice: '',
  purchaseIncl: false,
  gstRate: '18',
  description: '',
  trackStock: false,
  openingStock: '',
  lowStockAt: '',
  reorderQty: '',
  vendorId: '',
  active: true,
}

const rupees = (paise: number) => toRupees(Math.round(paise))

/** Split of a typed price into without GST + GST (paise), the same way the server stores it. */
function split(typed: string, incl: boolean, rate: number) {
  const p = Math.round(Number(typed || 0) * 100)
  const net = incl ? Math.round((p * 100) / (100 + rate)) : p
  const gross = incl ? p : Math.round((net * (100 + rate)) / 100)
  return { net, gst: gross - net, gross }
}

/** New / edit product dialog. onSaved gets the saved product (the document editor adds it to the bill); initialName pre-fills a new one. */
export function ProductForm({ product, open, onOpenChange, onSaved, initialName }: { product: BProduct | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved?: (p: BProduct) => void; initialName?: string }) {
  const qc = useQueryClient()
  const [v, setV] = useState(blank)
  const [specs, setSpecs] = useState<SpecRow[]>([])
  const [photo, setPhoto] = useState<FileRef[]>([])
  const [page, setPage] = useState<PageValue>(blankPage)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [newCat, setNewCat] = useState<string | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const facets = useQuery({ queryKey: ['billing', 'product-facets', 'names'], queryFn: () => get<ProductFacets>('/billing/products/facets'), enabled: open, staleTime: 30_000 })
  const seesVendors = useCan()('vendors.view')
  // The product's own default vendor stays in the list even when it has since been put on hold or blocked.
  const ownVendor = (product as { vendorId?: unknown } | null)?.vendorId
  const vendors = useQuery({ queryKey: ['billing', 'vendors', 'pick', ownVendor ? String(ownVendor) : ''], queryFn: () => api<Page<VendorProfile>>(`/billing/vendors${qs({ status: 'active', limit: 200, include: ownVendor ? String(ownVendor) : undefined })}`), enabled: open && seesVendors, staleTime: 60_000 })
  useEffect(() => {
    if (!open) return
    setErrors({})
    setNewCat(null)
    setAdded([])
    const p = product as ProductX | null
    setV(
      p
        ? {
            kind: isService(p) ? 'service' : 'product',
            name: p.name,
            sku: p.sku || '',
            barcode: p.barcode || '',
            hsn: p.hsn || '',
            category: p.category || '',
            brand: p.brand || '',
            unit: p.unit || 'Nos',
            price: rupees(p.priceInclGst ? withGst(p.price, p.gstRate, p.priceGross) : p.price),
            priceIncl: !!p.priceInclGst,
            purchasePrice: p.purchasePrice ? rupees(p.purchaseInclGst ? withGst(p.purchasePrice, p.gstRate, p.purchaseGross) : p.purchasePrice) : '',
            purchaseIncl: !!p.purchaseInclGst,
            gstRate: String(p.gstRate),
            description: p.description || '',
            trackStock: !!p.trackStock,
            openingStock: '',
            lowStockAt: p.lowStockAt ? String(p.lowStockAt) : '',
            reorderQty: p.reorderQty ? String(p.reorderQty) : '',
            vendorId: p.vendorId ? String(p.vendorId) : '',
            active: p.active,
          }
        : { ...blank, name: initialName || '' },
    )
    setSpecs((p?.specs || []).map((x) => specRow(x.name, x.value || '', x.group || '')))
    setPhoto((p?.photos || (p?.photo ? [p.photo] : [])).map((x, i) => ({ id: x.id, url: x.url, name: `${p?.name} ${i + 1}`, mime: 'image/jpeg', size: 0 })))
    setPage(p ? { series: p.series || '', sellingPoints: p.sellingPoints || '', manuals: (p.manuals || []).map(({ fileId, name }) => ({ fileId, name })), installDocs: (p.installDocs || []).map(({ fileId, name }) => ({ fileId, name })), accessories: p.accessories || [] } : blankPage)
  }, [open, product]) // eslint-disable-line react-hooks/exhaustive-deps -- initialName is read when the dialog opens
  const service = v.kind === 'service'
  const tracked = !service && v.trackStock
  const holdsStock = !!product?.trackStock && product.stock !== 0 && !isService(product as ProductX)
  const m = useMutation({
    mutationFn: () => {
      const body = {
        kind: v.kind,
        name: v.name,
        sku: v.sku || undefined,
        // '' clears it on an edit; the server checks the check digit and that no other product has it.
        barcode: v.barcode.trim() || null,
        specs: specs.filter((x) => x.name.trim() || x.value.trim()).map((x) => ({ name: x.name.trim(), value: x.value.trim(), group: x.group.trim() })),
        series: page.series.trim(),
        sellingPoints: page.sellingPoints,
        manuals: page.manuals,
        installDocs: page.installDocs,
        accessoryIds: page.accessories.map((a) => a.id),
        hsn: v.hsn || undefined,
        category: v.category || undefined,
        brand: v.brand || undefined,
        unit: v.unit || 'Nos',
        price: Number(v.price),
        priceInclGst: v.priceIncl,
        purchasePrice: v.purchasePrice === '' ? 0 : Number(v.purchasePrice),
        purchaseInclGst: v.purchaseIncl,
        gstRate: Number(v.gstRate),
        description: v.description || undefined,
        trackStock: tracked,
        lowStockAt: tracked ? Number(v.lowStockAt || 0) : 0,
        ...(tracked ? { reorderQty: Number(v.reorderQty || 0) } : {}),
        ...(!service && (v.vendorId || product?.vendorId) ? { vendorId: v.vendorId || null } : {}),
        active: v.active,
        photoId: photo[0]?.id || null,
        photoIds: photo.slice(1).map((f) => f.id),
        ...(!product && tracked && v.openingStock ? { openingStock: Number(v.openingStock) } : {}),
      }
      return product ? patch<ProductX>(`/products/${product.id}`, body) : post<ProductX>('/products', body)
    },
    onSuccess: (p) => {
      toast.success(service ? 'Service saved' : 'Product saved')
      // The save never fails for it: it says the barcode was kept in another form than typed (hyphens taken out) and how to keep them.
      if (p.warning) toast.warning(p.warning, { duration: 15000 })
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
  const rate = Number(v.gstRate)
  const sale = split(v.price, v.priceIncl, rate)
  const buy = split(v.purchasePrice, v.purchaseIncl, rate)
  const names = [...new Set([...(facets.data?.categoryNames || []), ...added, ...(v.category ? [v.category] : [])])].sort((a, b) => a.localeCompare(b))
  const addCategory = () => {
    const name = (newCat || '').trim()
    if (!name) return
    setAdded([...added, name])
    setV({ ...v, category: name })
    setNewCat(null)
  }
  // The product's own saved code is never called two joined (a long numeric label can split by chance); only a code changed here is.
  const savedCode = (product as ProductX | null)?.barcode
  const joined = sameCode(savedCode, v.barcode) ? null : joinedCodes(v.barcode)
  const barcodeErr = barcodeProblem(v.barcode) || (joined ? `This is two barcodes joined (${joined[0]} and ${joined[1]}): keep one of them` : '')
  const specErr = specsProblem(specs)
  // One message under the list; only the boxes it is about are marked, and the "n of 30" counter stays.
  const specMsg = specErr?.message || errors.specs
  const specMsgId = useId()
  const setSpec = (key: number, p: Partial<SpecRow>) => setSpecs((rows) => rows.map((r) => (r.key === key ? { ...r, ...p } : r)))
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={product ? `Edit ${service ? 'service' : 'product'}` : `New ${service ? 'service' : 'product'}`}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!v.name.trim() || v.price === '' || !(Number(v.price) >= 0) || !!barcodeErr || !!specErr} loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="Type"
          className="sm:col-span-2"
          hint={holdsStock ? `${product?.stock} ${product?.unit || ''} in stock: bring the stock to zero before making it a service.` : service ? 'Labour, visits, AMC and other work: no stock is kept.' : 'Goods you sell or fit; stock can be tracked.'}
        >
          <Segmented
            label="Product or service"
            value={v.kind}
            onChange={(kind) => setV({ ...v, kind, ...(kind === 'service' ? { trackStock: false } : {}) })}
            options={[
              { value: 'product', label: 'Product' },
              { value: 'service', label: 'Service', disabled: holdsStock },
            ]}
          />
        </Field>
        <Field label="Name" error={errors.name} className="sm:col-span-2">
          <Input value={v.name} onChange={s('name')} autoFocus maxLength={160} />
        </Field>
        <Field label="SKU / code" error={errors.sku}>
          <Input value={v.sku} onChange={s('sku')} />
        </Field>
        <Field label={service ? 'SAC' : 'HSN / SAC'} error={errors.hsn}>
          <Input value={v.hsn} onChange={s('hsn')} />
        </Field>
        <Field label="Barcode" error={barcodeErr || errors.barcode} hint="EAN-13, UPC-A, EAN-8 or the code printed on the label. Click here and scan it." className="sm:col-span-2">
          <Input
            value={v.barcode}
            onChange={(e) => {
              setV({ ...v, barcode: e.target.value })
              if (errors.barcode) setErrors({ ...errors, barcode: '' })
            }}
            // Clicking in selects the code, so a scan replaces it. A scanner ends with Enter: keep that from doing anything else here, and
            // when the scan still landed after the product's saved code (the caret was at its end), the new code alone is kept. Any other
            // number that happens to split in two is left as typed: the message above says what it looks like.
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              if (joined && sameCode(savedCode, joined[0])) setV({ ...v, barcode: joined[1] })
            }}
            maxLength={48}
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            className="font-mono"
          />
        </Field>
        <Field label="Brand" error={errors.brand}>
          <Input value={v.brand} onChange={s('brand')} maxLength={80} />
        </Field>
        <Field label="Category" error={errors.category}>
          {newCat !== null ? (
            <div className="flex gap-1.5">
              <Input
                value={newCat}
                onChange={(e) => setNewCat(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    addCategory()
                  }
                }}
                placeholder="New category name"
                aria-label="New category name"
                maxLength={80}
                autoFocus
              />
              <Button variant="secondary" onClick={addCategory} disabled={!newCat.trim()}>
                Add
              </Button>
              <Button variant="ghost" size="icon" onClick={() => setNewCat(null)} aria-label="Cancel new category">
                <X className="h-4 w-4" />
              </Button>
            </div>
          ) : (
            <div className="flex gap-1.5">
              <Select value={v.category} onChange={s('category')} aria-label="Category">
                <option value="">No category</option>
                {names.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
              <Button variant="soft" className="shrink-0" onClick={() => setNewCat('')}>
                <Plus className="h-4 w-4" /> New category
              </Button>
            </div>
          )}
        </Field>
        <div className="space-y-2">
          <Field label="Selling price (₹)" error={errors.price}>
            <Input inputMode="decimal" value={v.price} onChange={(e) => setV({ ...v, price: rupeeInput(e.target.value) })} />
          </Field>
          <Switch checked={v.priceIncl} onChange={(priceIncl) => setV({ ...v, priceIncl })} label="Selling price includes GST" hint="Turn on if ₹ above is the final price the customer pays" />
          {v.price !== '' && (
            <p className="text-xs text-dim">
              {inr(sale.net, { decimals: true })} without GST + GST {inr(sale.gst, { decimals: true })} = <b className="text-fg">{inr(sale.gross, { decimals: true })}</b>
            </p>
          )}
        </div>
        <div className="space-y-2">
          <Field label="Purchase price (₹)" error={errors.purchasePrice} hint="Used for stock value and margin">
            <Input inputMode="decimal" value={v.purchasePrice} onChange={(e) => setV({ ...v, purchasePrice: rupeeInput(e.target.value) })} />
          </Field>
          <Segmented
            label="Purchase price is"
            value={v.purchaseIncl ? 'with' : 'without'}
            onChange={(x) => setV({ ...v, purchaseIncl: x === 'with' })}
            options={[
              { value: 'without', label: 'Without GST' },
              { value: 'with', label: 'With GST' },
            ]}
          />
          {v.purchasePrice !== '' && Number(v.purchasePrice) > 0 && (
            <p className="text-xs text-dim">
              {inr(buy.net, { decimals: true })} without GST + GST {inr(buy.gst, { decimals: true })} = <b className="text-fg">{inr(buy.gross, { decimals: true })}</b>
            </p>
          )}
        </div>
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
          <Textarea value={v.description} onChange={s('description')} maxLength={4000} />
        </Field>
        <Field label="Specifications" hint={specs.length ? `${specs.length} of ${MAX_SPECS}. ${SPEC_HINT}` : `Resolution, lens, capacity… shown on the product and in the product CSV. ${SPEC_HINT}`} className="sm:col-span-2">
          <div className="grid gap-1.5">
            {specs.map((r, i) => (
              <div key={r.key} className="flex gap-1.5">
                <Input className="w-1/4 min-w-0" value={r.group} onChange={(e) => setSpec(r.key, { group: e.target.value })} placeholder="Group" aria-label={`Specification ${i + 1} group`} maxLength={60} />
                <Input
                  className="w-1/3 min-w-0"
                  value={r.name}
                  onChange={(e) => setSpec(r.key, { name: e.target.value })}
                  placeholder="Name"
                  aria-label={`Specification ${i + 1} name`}
                  aria-invalid={specErr?.name.has(r.key) || undefined}
                  aria-describedby={specErr?.name.has(r.key) ? specMsgId : undefined}
                  maxLength={60}
                />
                <Input
                  className="min-w-0 flex-1"
                  value={r.value}
                  onChange={(e) => setSpec(r.key, { value: e.target.value })}
                  placeholder="Value (optional)"
                  aria-label={`Specification ${i + 1} value`}
                  aria-invalid={specErr?.value.has(r.key) || undefined}
                  aria-describedby={specErr?.value.has(r.key) ? specMsgId : undefined}
                  maxLength={200}
                />
                <Button variant="ghost" size="icon" className="shrink-0" onClick={() => setSpecs(specs.filter((x) => x.key !== r.key))} aria-label={`Remove specification ${i + 1}`}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
            {specs.length < MAX_SPECS && (
              <Button variant="soft" size="sm" className="w-fit" onClick={() => setSpecs([...specs, specRow('', '', specs[specs.length - 1]?.group || '')])}>
                <Plus className="h-4 w-4" /> Add a specification
              </Button>
            )}
            {specMsg && (
              <p id={specMsgId} role="alert" className="text-xs font-semibold text-bad">
                {specMsg}
              </p>
            )}
          </div>
        </Field>
        {!service && (
          <Field className="sm:col-span-2" hint={product?.trackStock ? `Current stock: ${product.stock} ${product.unit || ''}. Change it from the Inventory tab.` : 'Stock moves automatically with invoices, challans, credit notes, purchases and materials given to engineers.'}>
            <Checkbox checked={v.trackStock} onChange={(x) => setV({ ...v, trackStock: x })} label="Track stock for this product" />
          </Field>
        )}
        {tracked && !product && (
          <Field label="Opening stock" error={errors.openingStock}>
            <Input inputMode="decimal" value={v.openingStock} onChange={(e) => setV({ ...v, openingStock: rupeeInput(e.target.value) })} />
          </Field>
        )}
        {tracked && (
          <Field label="Low-stock alert at" error={errors.lowStockAt} hint="Shown as low when stock is at or below this">
            <Input inputMode="numeric" value={v.lowStockAt} onChange={(e) => setV({ ...v, lowStockAt: e.target.value.replace(/[^0-9]/g, '') })} />
          </Field>
        )}
        {tracked && (
          <Field label="Reorder quantity" hint="Asked for when it runs low; blank = enough to reach twice the alert level">
            <Input inputMode="numeric" value={v.reorderQty} onChange={(e) => setV({ ...v, reorderQty: e.target.value.replace(/[^0-9]/g, '') })} />
          </Field>
        )}
        {!service && seesVendors && (
          <Field label="Usually bought from">
            <Select value={v.vendorId} onChange={(e) => setV({ ...v, vendorId: e.target.value })}>
              <option value="">No usual vendor</option>
              {(vendors.data?.data || []).map((x) => <option key={x.id} value={x.id}>{pickLabel(x)}</option>)}
            </Select>
          </Field>
        )}
        <Field label="Photos" hint="Up to 8. The first one is shown in the product list." className="sm:col-span-2">
          <PhotoPicker value={photo} onChange={setPhoto} purpose="product.photo" max={8} camera={false} label="Add photo" />
        </Field>
        {!service && <PageFields value={page} onChange={setPage} selfId={product?.id} />}
        {product && (
          <Field className="sm:col-span-2">
            <Checkbox checked={v.active} onChange={(x) => setV({ ...v, active: x })} label="Active (shown when creating documents)" />
          </Field>
        )}
      </div>
    </Dialog>
  )
}

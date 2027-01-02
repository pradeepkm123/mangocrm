import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Plus, ScanBarcode, Trash2 } from 'lucide-react'
import { ApiError, api, get, patch, post, qs } from '@/lib/api'
import type { FileRef, Page } from '@/lib/types'
import { previewTotals } from '@/lib/money'
import { inr, toRupees, ymd } from '@/lib/utils'
import { MAX_CREDIT_DAYS } from '@/lib/credit'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { AttachButton, FileList } from '@/components/media'
import { GST_RATES, isoOf, money, refreshBilling, rupeeInput, ymdOf } from './kit'
import { VendorForm } from './VendorForm'
import { CreditRoom } from './vendor/CreditRoom'
import { useCreditGate } from './vendor/creditGate'
import type { BProduct, Purchase, Vendor } from './types'
import type { ProductX } from './product/lib'
import { productByBarcode, sameCode } from './product/scan'

type Row = { key: number; productId?: string; name: string; hsn: string; qty: string; unit: string; unitPrice: string; discountPct: string; gstRate: string }
let k = 0
const blankRow = (): Row => ({ key: ++k, name: '', hsn: '', qty: '1', unit: 'Nos', unitPrice: '', discountPct: '', gstRate: '18' })

/** Record or edit a purchase bill: stock comes in for tracked products, input GST by vendor state. */
export default function PurchaseEditor() {
  const { id } = useParams()
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const org = useAuth((s) => s.profile?.tenant.settings)
  const editing = !!id
  const existing = useQuery({ queryKey: ['billing', 'purchase', id], queryFn: () => get<Purchase>(`/billing/purchases/${id}`), enabled: editing })
  // Blocked vendors are left out of the picker, except the one an edited bill is already from, or the one
  // a new bill was started for (?vendor=<id>, the vendor page's Purchase button), so its state and credit days apply.
  const asked = !id ? sp.get('vendor') || '' : ''
  const linked = /^[a-f\d]{24}$/i.test(asked) ? asked : ''
  const keepVendor = existing.data?.vendorId || linked
  const vendors = useQuery({ queryKey: ['billing', 'vendors', 'pick', keepVendor], queryFn: () => api<Page<Vendor>>(`/billing/vendors${qs({ status: 'active', limit: 200, include: keepVendor || undefined })}`) })
  const products = useQuery({ queryKey: ['products', 'active'], queryFn: () => api<Page<BProduct>>(`/products${qs({ active: 'true', limit: 200 })}`) })

  // ?vendor=<id>: a new purchase started from the vendor's window (only a vendor's id: anything else chooses none)
  const [vendorId, setVendorId] = useState(linked)
  const [extraVendor, setExtraVendor] = useState<Vendor | null>(null)
  const [newVendor, setNewVendor] = useState(false)
  const [billNo, setBillNo] = useState('')
  const [date, setDate] = useState(ymd())
  const [due, setDue] = useState('')
  const [rows, setRows] = useState<Row[]>([blankRow()])
  const [extra, setExtra] = useState('')
  const [notes, setNotes] = useState('')
  const [files, setFiles] = useState<FileRef[]>([])
  const [updateCost, setUpdateCost] = useState(true)
  const [interOverride, setInterOverride] = useState<boolean | null>(null)

  useEffect(() => {
    const p = existing.data
    if (!p) return
    setVendorId(p.vendorId)
    setBillNo(p.billNo || '')
    setDate(ymdOf(p.date))
    setDue(ymdOf(p.dueDate))
    setRows(p.items.map((i) => ({ key: ++k, productId: i.productId || undefined, name: i.name, hsn: i.hsn || '', qty: String(i.qty), unit: i.unit || 'Nos', unitPrice: toRupees(i.unitPrice), discountPct: i.discountPct ? String(i.discountPct) : '', gstRate: String(i.gstRate) })))
    setExtra(p.extraDiscount ? toRupees(p.extraDiscount) : '')
    setNotes(p.notes || '')
    setFiles(p.attachments || [])
    setInterOverride(p.interState)
  }, [existing.data])

  const vendorList = useMemo(() => {
    const l = vendors.data?.data || []
    return extraVendor && !l.some((v) => v.id === extraVendor.id) ? [extraVendor, ...l] : l
  }, [vendors.data, extraVendor])
  const vendor = vendorList.find((v) => v.id === vendorId) || (existing.data && existing.data.vendorId === vendorId ? ({ id: vendorId, ...existing.data.vendorSnapshot } as Vendor) : null)
  // The link's vendor is not in the list even though it was asked for (gone, or not this company's): none is chosen.
  const linkedGone = !editing && !!linked && vendorId === linked && vendors.isSuccess && !vendorList.some((v) => v.id === linked)
  useEffect(() => {
    if (linkedGone) setVendorId('')
  }, [linkedGone])
  // A new bill's pay-by date follows the vendor's credit days until it is typed in by hand.
  const [dueTyped, setDueTyped] = useState(false)
  // The days a vendor gives are 30 at most (lib/credit.ts): a larger number kept from before never gives a later date.
  const creditDays = Math.min(MAX_CREDIT_DAYS, vendor?.creditDays || 0)
  useEffect(() => {
    if (editing || dueTyped || !date) return
    setDue(creditDays > 0 ? ymd(new Date(new Date(`${date}T12:00:00+05:30`).getTime() + creditDays * 864e5)) : '')
  }, [editing, dueTyped, date, creditDays])
  const autoInter = !!(vendor?.state && org?.state && vendor.state.trim().toLowerCase() !== org.state.trim().toLowerCase())
  const interState = interOverride ?? autoInter
  const items = rows.filter((r) => r.name.trim())
  const preview = useMemo(
    () => previewTotals(items.map((r) => ({ name: r.name, qty: Number(r.qty) || 0, unitPrice: Math.round(Number(r.unitPrice || 0) * 100), discountPct: Number(r.discountPct) || 0, gstRate: Number(r.gstRate) || 0 })), interState, Math.round(Number(extra || 0) * 100)),
    [items, interState, extra],
  )
  const upd = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)))

  // A scanned barcode (the scanner types it and presses Enter): 1 more on the product's line, else
  // a line for it (in the empty line when there is one), at its purchase price.
  const [scan, setScan] = useState('')
  const scanIn = async () => {
    const code = scan.trim()
    if (!code) return
    setScan('') // ready for the next scan at once
    const p = products.data?.data.find((x) => sameCode((x as ProductX).barcode, code)) || (await productByBarcode(code).catch(() => null))
    if (!p) return void toast.error(`No product has the barcode ${code}`)
    if (!p.active) return void toast.error(`${p.name} is switched off: make it active in Products to buy it`)
    setRows((rs) => {
      const same = rs.find((r) => r.productId === p.id)
      if (same) return rs.map((r) => (r === same ? { ...r, qty: String(Math.round(((Number(r.qty) || 0) + 1) * 1000) / 1000) } : r))
      const line: Row = { key: ++k, productId: p.id, name: p.name, hsn: p.hsn || '', qty: '1', unit: p.unit || 'Nos', unitPrice: toRupees(p.purchasePrice || 0), discountPct: '', gstRate: String(p.gstRate) }
      const empty = rs.findIndex((r) => !r.name.trim())
      return empty >= 0 ? rs.map((r, i) => (i === empty ? line : r)) : [...rs, line]
    })
  }

  const gate = useCreditGate()
  const save = useMutation({
    mutationFn: () => {
      const body = {
        vendorId,
        billNo: billNo || undefined,
        date: isoOf(date),
        dueDate: due ? isoOf(due) : null,
        items: items.map((r) => ({ productId: r.productId, name: r.name.trim(), hsn: r.hsn || undefined, qty: Number(r.qty), unit: r.unit || undefined, unitPrice: Number(r.unitPrice || 0), discountPct: Number(r.discountPct) || 0, gstRate: Number(r.gstRate) })),
        extraDiscount: Number(extra || 0),
        notes: notes || undefined,
        interState,
        attachmentIds: files.map((f) => f.id),
        updateCost,
      }
      return editing ? patch<Purchase>(`/billing/purchases/${id}`, body) : post<Purchase>('/billing/purchases', body)
    },
    onSuccess: (p: Purchase & { creditAlert?: { limit: number; after: number; usedPct: number | null } }) => {
      refreshBilling(qc)
      toast.success(`Purchase ${p.number} saved`)
      // At 80% of the vendor's credit limit now (a bill past the limit is refused, backend procure/credit.js).
      if (p.creditAlert) toast.warning(`${p.creditAlert.usedPct ?? ''}% of ${p.vendorSnapshot?.name || 'the vendor'}'s credit limit is used`, { description: `${money(p.creditAlert.after)} owed and ordered on credit against ${money(p.creditAlert.limit)}.`, duration: 12000 })
      navigate(`/billing/purchases/${p.id}`, { replace: true })
    },
    // A bill made from an order has no credit card on this page (its goods were counted with the order), but the server still refuses one
    // made bigger than the order counted when that passes the limit: the refusal is not shown by the card, so its sentence (the amounts
    // and the two ways out) is shown as it is, and nothing is left silent.
    onError: (e) => (existing.data?.orderId && e instanceof ApiError && e.code === 'CREDIT_LIMIT' ? void toast.error(e.message) : gate.onError(e)),
  })

  if (editing && existing.error) return <ErrorState error={existing.error} onRetry={existing.refetch} />
  if (editing && existing.isLoading) return <SkeletonRows rows={8} />
  const invalidRow = items.find((r) => !(Number(r.qty) > 0) || r.unitPrice === '' || !(Number(r.unitPrice) >= 0))
  const canSave = vendorId && items.length > 0 && !invalidRow

  return (
    <div className="page-in">
      <Link to={editing ? `/billing/purchases/${id}` : '/billing?tab=purchases'} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> {editing ? 'Back to purchase' : 'Purchases'}
      </Link>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="kick">Billing desk</div>
          <h1 className="text-[28px] font-extrabold tracking-tight">{editing ? `Edit ${existing.data?.number}` : 'New purchase'}</h1>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          <Button disabled={!canSave} loading={save.isPending} onClick={() => save.mutate()}>
            Save purchase
          </Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Vendor" className="lg:col-span-2">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Bought from" className="min-w-60 flex-1">
              <Select value={vendorId} onChange={(e) => { setVendorId(e.target.value); setInterOverride(null) }}>
                <option value="">Choose a vendor…</option>
                {vendorList.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                    {v.state ? ` · ${v.state}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Button variant="secondary" onClick={() => setNewVendor(true)}>
              <Plus className="h-4 w-4" /> New vendor
            </Button>
          </div>
          {vendor && (
            <p className="mt-2 text-xs text-dim">
              {[vendor.gstin && `GSTIN ${vendor.gstin}`, vendor.state, vendor.phone].filter(Boolean).join(' · ') || 'No GSTIN or state on this vendor'}
            </p>
          )}
          {/* A bill typed in is owed to the vendor: its credit limit holds (a bill made from an order was counted with the order). */}
          {vendorId && !existing.data?.orderId && (
            <div className="mt-3">
              <CreditRoom vendorId={vendorId} terms="credit" adding={Math.max(0, preview.totals.grandTotal - (editing && existing.data?.vendorId === vendorId ? existing.data.totals.grandTotal : 0))} gate={gate} />
            </div>
          )}
        </Panel>
        <Panel title="Bill">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Vendor bill no." className="col-span-2">
              <Input value={billNo} onChange={(e) => setBillNo(e.target.value)} maxLength={60} />
            </Field>
            <Field label="Bill date">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            {/* The bill is the vendor's own paper: the date it states is kept as typed, not held to 30 days (only the vendor's default days are). */}
            <Field label="Pay by" hint={!editing && !dueTyped && creditDays > 0 ? `${creditDays} days credit from this vendor` : undefined}>
              <Input type="date" value={due} min={date} onChange={(e) => { setDueTyped(true); setDue(e.target.value) }} />
            </Field>
            <Field className="col-span-2">
              <Checkbox checked={interState} onChange={(v) => setInterOverride(v)} label={<span>Inter-state purchase (IGST) <span className="text-xs text-faint">{interOverride === null ? '· auto from vendor state' : ''}</span></span>} />
            </Field>
          </div>
        </Panel>
      </div>

      <Panel
        title="Items"
        className="mt-4"
        pad={false}
        actions={
          <div className="relative ml-auto w-full sm:w-64">
            <ScanBarcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input
              className="h-9 pl-9 font-mono text-[13px]"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return
                e.preventDefault()
                void scanIn()
              }}
              placeholder="Scan a barcode"
              aria-label="Scan a barcode to add the product"
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        }
      >
        <div className="overflow-x-auto px-5 pb-2">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2 pr-2">Item</th>
                <th className="w-24 py-2 pr-2">HSN</th>
                <th className="w-20 py-2 pr-2">Qty</th>
                <th className="w-28 py-2 pr-2">Cost (₹)</th>
                <th className="w-20 py-2 pr-2">Disc %</th>
                <th className="w-24 py-2 pr-2">GST</th>
                <th className="w-28 py-2 text-right">Amount</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key} className="border-t border-line align-top">
                  <td className="py-2 pr-2">
                    <Input
                      list="purchase-product-list"
                      value={r.name}
                      placeholder="Product or item"
                      aria-label={`Item ${i + 1}`}
                      onChange={(e) => {
                        const p = products.data?.data.find((x) => x.name === e.target.value)
                        if (p) upd(r.key, { productId: p.id, name: p.name, hsn: p.hsn || '', unit: p.unit || 'Nos', unitPrice: toRupees(p.purchasePrice || 0), gstRate: String(p.gstRate) })
                        else upd(r.key, { name: e.target.value, productId: undefined })
                      }}
                    />
                    {r.productId && <span className="mt-1 block text-[11px] text-faint">{products.data?.data.find((x) => x.id === r.productId)?.trackStock ? 'Stock will increase' : 'Stock not tracked'}</span>}
                  </td>
                  <td className="py-2 pr-2">
                    <Input value={r.hsn} aria-label={`HSN of item ${i + 1}`} onChange={(e) => upd(r.key, { hsn: e.target.value })} />
                  </td>
                  <td className="py-2 pr-2">
                    <Input inputMode="decimal" value={r.qty} aria-label={`Quantity of item ${i + 1}`} onChange={(e) => upd(r.key, { qty: e.target.value })} aria-invalid={!!r.name && !(Number(r.qty) > 0)} />
                  </td>
                  <td className="py-2 pr-2">
                    <Input inputMode="decimal" value={r.unitPrice} aria-label={`Cost of item ${i + 1}`} onChange={(e) => upd(r.key, { unitPrice: rupeeInput(e.target.value) })} aria-invalid={!!r.name && r.unitPrice === ''} />
                  </td>
                  <td className="py-2 pr-2">
                    <Input inputMode="decimal" value={r.discountPct} aria-label={`Discount % of item ${i + 1}`} onChange={(e) => upd(r.key, { discountPct: e.target.value })} />
                  </td>
                  <td className="py-2 pr-2">
                    <Select value={r.gstRate} aria-label={`GST rate of item ${i + 1}`} onChange={(e) => upd(r.key, { gstRate: e.target.value })}>
                      {GST_RATES.map((g) => (
                        <option key={g} value={g}>
                          {g}%
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="py-2 text-right font-semibold leading-10 tabular-nums">{r.name ? inr(preview.lines[items.indexOf(r)]?.total, { decimals: true }) : '—'}</td>
                  <td className="py-2 text-right">
                    <Button size="icon" variant="ghost" disabled={rows.length === 1} onClick={() => setRows(rows.filter((x) => x.key !== r.key))} aria-label={`Remove line ${i + 1}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <datalist id="purchase-product-list">
            {products.data?.data.map((p) => (
              <option key={p.id} value={p.name}>
                {p.trackStock ? `${p.stock} in stock` : 'not tracked'}
              </option>
            ))}
          </datalist>
          <Button variant="soft" size="sm" className="my-3" onClick={() => setRows([...rows, blankRow()])}>
            <Plus className="h-4 w-4" /> Add line
          </Button>
        </div>
      </Panel>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="Notes & bill copy" className="lg:col-span-2">
          <div className="grid gap-3">
            <Field label="Notes">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
            </Field>
            <div>
              <FileList files={files} onRemove={(f) => setFiles(files.filter((x) => x.id !== f.id))} className="mb-2" />
              {files.length < 5 && <AttachButton purpose="purchase.bill" label="Attach bill copy" accept="image/*,application/pdf" onUploaded={(f) => setFiles([...files, f])} />}
            </div>
            <Field hint="The product's purchase price is used for stock value and profit reports.">
              <Checkbox checked={updateCost} onChange={setUpdateCost} label="Update each product's purchase price to the cost on this bill" />
            </Field>
          </div>
        </Panel>
        <Panel title="Summary">
          <dl className="space-y-2 text-[13.5px]">
            <Line k="Taxable value" v={preview.totals.taxable} />
            {interState ? <Line k="IGST (input)" v={preview.totals.igst} /> : <><Line k="CGST (input)" v={preview.totals.cgst} /><Line k="SGST (input)" v={preview.totals.sgst} /></>}
            <div className="flex items-center justify-between gap-2">
              <dt className="text-dim">Extra discount (₹)</dt>
              <dd>
                <Input className="h-8 w-28 text-right" inputMode="decimal" aria-label="Extra discount in rupees" value={extra} onChange={(e) => setExtra(rupeeInput(e.target.value))} />
              </dd>
            </div>
            <Line k="Round off" v={preview.totals.roundOff} />
            <div className="flex justify-between border-t border-line pt-2 text-lg font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums">{inr(preview.totals.grandTotal, { decimals: true })}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-faint">The server recalculates totals when you save.</p>
        </Panel>
      </div>
      <VendorForm vendor={null} open={newVendor} onOpenChange={setNewVendor} onSaved={(v) => { setExtraVendor(v); setVendorId(v.id); setInterOverride(null) }} />
    </div>
  )
}

const Line = ({ k: label, v }: { k: string; v: number }) => (
  <div className="flex justify-between">
    <dt className="text-dim">{label}</dt>
    <dd className="tabular-nums">{inr(v, { decimals: true })}</dd>
  </div>
)

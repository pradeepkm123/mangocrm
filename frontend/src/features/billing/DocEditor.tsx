import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Plus, Trash2 } from 'lucide-react'
import { api, get, patch, post, qs } from '@/lib/api'
import { DOC_LABEL, DOC_TYPES, type BillingDoc, type Customer, type DocType, type Page, type Product } from '@/lib/types'
import { previewTotals } from '@/lib/money'
import { inr, toRupees, ymd } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea, Checkbox } from '@/components/ui/form'
import { Panel, SkeletonRows } from '@/components/ui/misc'
import { CustomerPicker, errMsg } from '../shared'

type Row = { key: number; productId?: string; name: string; hsn: string; qty: string; unit: string; unitPrice: string; discountPct: string; gstRate: string }
let k = 0
const blankRow = (): Row => ({ key: ++k, name: '', hsn: '', qty: '1', unit: 'Nos', unitPrice: '', discountPct: '', gstRate: '18' })

export default function DocEditor() {
  const { id } = useParams()
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const org = useAuth((s) => s.profile?.tenant.settings)
  const editing = !!id
  const existing = useQuery({ queryKey: ['doc', id], queryFn: () => get<BillingDoc>(`/billing/docs/${id}`), enabled: editing })
  const preCustomer = useQuery({ queryKey: ['customer-lite', sp.get('customer')], queryFn: () => get<Customer>(`/customers/${sp.get('customer')}`), enabled: !editing && !!sp.get('customer') })
  const products = useQuery({ queryKey: ['products', 'active'], queryFn: () => api<Page<Product>>(`/products${qs({ active: 'true', limit: 200 })}`) })

  const [type, setType] = useState<DocType>((sp.get('type') as DocType) || 'quotation')
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [rows, setRows] = useState<Row[]>([blankRow()])
  const [date, setDate] = useState(ymd())
  const [due, setDue] = useState('')
  const [extra, setExtra] = useState('')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState('')
  const [interOverride, setInterOverride] = useState<boolean | null>(null)

  useEffect(() => {
    if (preCustomer.data) setCustomer(preCustomer.data)
  }, [preCustomer.data])
  useEffect(() => {
    const d = existing.data
    if (!d) return
    setType(d.type)
    setCustomer({ id: d.customerId, ...d.customerSnapshot } as Customer)
    setRows(d.items.map((i) => ({ key: ++k, productId: i.productId || undefined, name: i.name, hsn: i.hsn || '', qty: String(i.qty), unit: i.unit || 'Nos', unitPrice: toRupees(i.unitPrice), discountPct: i.discountPct ? String(i.discountPct) : '', gstRate: String(i.gstRate) })))
    setDate(d.date.slice(0, 10))
    setDue((d.dueDate || d.validUntil || '').slice(0, 10))
    setExtra(d.extraDiscount ? toRupees(d.extraDiscount) : '')
    setNotes(d.notes || '')
    setTerms(d.terms || '')
    setInterOverride(d.interState)
  }, [existing.data])

  const autoInter = !!(customer?.state && org?.state && customer.state.trim().toLowerCase() !== org.state.trim().toLowerCase())
  const interState = interOverride ?? autoInter
  const items = rows.filter((r) => r.name.trim())
  const preview = useMemo(
    () => previewTotals(items.map((r) => ({ name: r.name, qty: Number(r.qty) || 0, unitPrice: Math.round(Number(r.unitPrice || 0) * 100), discountPct: Number(r.discountPct) || 0, gstRate: Number(r.gstRate) || 0 })), interState, Math.round(Number(extra || 0) * 100)),
    [items, interState, extra],
  )
  const upd = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)))
  const pickProduct = (key: number, pid: string) => {
    const p = products.data?.data.find((x) => x.id === pid)
    if (p) upd(key, { productId: p.id, name: p.name, hsn: p.hsn || '', unit: p.unit || 'Nos', unitPrice: toRupees(p.price), gstRate: String(p.gstRate) })
  }

  const save = useMutation({
    mutationFn: () => {
      const body = {
        customerId: customer!.id,
        date: new Date(`${date}T12:00:00+05:30`).toISOString(),
        ...(type === 'quotation' ? { validUntil: due ? new Date(`${due}T12:00:00+05:30`).toISOString() : null } : { dueDate: due ? new Date(`${due}T12:00:00+05:30`).toISOString() : null }),
        serviceId: sp.get('service') || undefined,
        items: items.map((r) => ({ productId: r.productId, name: r.name.trim(), hsn: r.hsn || undefined, qty: Number(r.qty), unit: r.unit || undefined, unitPrice: Number(r.unitPrice || 0), discountPct: Number(r.discountPct) || 0, gstRate: Number(r.gstRate) })),
        extraDiscount: Number(extra || 0),
        notes: notes || undefined,
        terms: terms || undefined,
        interState,
      }
      return editing ? patch<BillingDoc>(`/billing/docs/${id}`, body) : post<BillingDoc>('/billing/docs', { ...body, type })
    },
    onSuccess: (d) => {
      qc.invalidateQueries({ queryKey: ['billing'] })
      qc.invalidateQueries({ queryKey: ['doc', d.id] })
      toast.success(`${DOC_LABEL[d.type]} ${d.number} saved`)
      navigate(`/billing/${d.id}`, { replace: true })
    },
    onError: errMsg,
  })

  if (editing && existing.isLoading) return <SkeletonRows rows={8} />
  const invalidRow = items.find((r) => !(Number(r.qty) > 0) || r.unitPrice === '' || !(Number(r.unitPrice) >= 0))
  const canSave = customer && items.length > 0 && !invalidRow

  return (
    <div className="page-in">
      <Link to={editing ? `/billing/${id}` : '/billing'} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> {editing ? 'Back to document' : 'Billing'}
      </Link>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="kick">Billing desk</div>
          <h1 className="text-[28px] font-extrabold tracking-tight">{editing ? `Edit ${existing.data?.number}` : `New ${DOC_LABEL[type].toLowerCase()}`}</h1>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => navigate(-1)}>Cancel</Button>
          <Button disabled={!canSave} loading={save.isPending} onClick={() => save.mutate()}>Save {DOC_LABEL[type].toLowerCase()}</Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Bill to" className="lg:col-span-2">
          <CustomerPicker value={customer} onChange={(c) => { setCustomer(c); setInterOverride(null) }} />
          {customer && !customer.gstin && type === 'invoice' && <p className="mt-2 text-xs text-warn">No GSTIN on this customer — this will be a B2C invoice.</p>}
        </Panel>
        <Panel title="Document">
          <div className="grid grid-cols-2 gap-3">
            {!editing && (
              <Field label="Type" className="col-span-2">
                <Select value={type} onChange={(e) => setType(e.target.value as DocType)}>{DOC_TYPES.map((t) => <option key={t} value={t}>{DOC_LABEL[t]}</option>)}</Select>
              </Field>
            )}
            <Field label="Date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label={type === 'quotation' ? 'Valid until' : 'Due date'}><Input type="date" value={due} min={date} onChange={(e) => setDue(e.target.value)} /></Field>
            <div className="col-span-2">
              <Checkbox checked={interState} onChange={(v) => setInterOverride(v)} label={<span>Inter-state supply (IGST) <span className="text-xs text-faint">{interOverride === null ? '· auto from state' : ''}</span></span>} />
            </div>
          </div>
        </Panel>
      </div>

      <Panel title="Items" className="mt-4" pad={false}>
        <div className="overflow-x-auto px-5 pb-2">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2 pr-2">Item</th><th className="w-24 py-2 pr-2">HSN</th><th className="w-20 py-2 pr-2">Qty</th><th className="w-28 py-2 pr-2">Rate (₹)</th><th className="w-20 py-2 pr-2">Disc %</th><th className="w-24 py-2 pr-2">GST</th><th className="w-28 py-2 text-right">Amount</th><th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.key} className="border-t border-line align-top">
                  <td className="py-2 pr-2">
                    <Input list="product-list" value={r.name} placeholder="Product or service" onChange={(e) => {
                      const p = products.data?.data.find((x) => x.name === e.target.value)
                      if (p) pickProduct(r.key, p.id)
                      else upd(r.key, { name: e.target.value, productId: undefined })
                    }} />
                  </td>
                  <td className="py-2 pr-2"><Input value={r.hsn} onChange={(e) => upd(r.key, { hsn: e.target.value })} /></td>
                  <td className="py-2 pr-2"><Input inputMode="decimal" value={r.qty} onChange={(e) => upd(r.key, { qty: e.target.value })} aria-invalid={!!r.name && !(Number(r.qty) > 0)} /></td>
                  <td className="py-2 pr-2"><Input inputMode="decimal" value={r.unitPrice} onChange={(e) => upd(r.key, { unitPrice: e.target.value })} aria-invalid={!!r.name && r.unitPrice === ''} /></td>
                  <td className="py-2 pr-2"><Input inputMode="decimal" value={r.discountPct} onChange={(e) => upd(r.key, { discountPct: e.target.value })} /></td>
                  <td className="py-2 pr-2"><Select value={r.gstRate} onChange={(e) => upd(r.key, { gstRate: e.target.value })}>{[0, 0.25, 3, 5, 12, 18, 28].map((g) => <option key={g} value={g}>{g}%</option>)}</Select></td>
                  <td className="py-2 text-right font-semibold tabular-nums leading-10">{r.name ? inr(preview.lines[items.indexOf(r)]?.total, { decimals: true }) : '—'}</td>
                  <td className="py-2 text-right">
                    <button className="rounded-lg p-2 text-faint hover:bg-hover hover:text-bad disabled:opacity-30" disabled={rows.length === 1} onClick={() => setRows(rows.filter((x) => x.key !== r.key))} aria-label={`Remove line ${i + 1}`}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <datalist id="product-list">{products.data?.data.map((p) => <option key={p.id} value={p.name}>{inr(p.price)} · {p.gstRate}%</option>)}</datalist>
          <Button variant="soft" size="sm" className="my-3" onClick={() => setRows([...rows, blankRow()])}><Plus className="h-4 w-4" /> Add line</Button>
        </div>
      </Panel>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="Notes & terms" className="lg:col-span-2">
          <div className="grid gap-3">
            <Field label="Notes (shown on the document)"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
            <Field label="Terms" hint={!terms && org?.invoiceTerms ? 'Leave empty to use your organization’s default terms' : undefined}><Textarea value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={org?.invoiceTerms} /></Field>
          </div>
        </Panel>
        <Panel title="Summary">
          <dl className="space-y-2 text-[13.5px]">
            <Line k="Sub-total" v={preview.totals.subTotal} />
            <Line k="Discount" v={-preview.totals.discount} />
            <Line k="Taxable value" v={preview.totals.taxable} />
            {interState ? <Line k="IGST" v={preview.totals.igst} /> : <><Line k="CGST" v={preview.totals.cgst} /><Line k="SGST" v={preview.totals.sgst} /></>}
            <div className="flex items-center justify-between gap-2"><dt className="text-dim">Extra discount (₹)</dt><dd><Input className="h-8 w-28 text-right" inputMode="decimal" value={extra} onChange={(e) => setExtra(e.target.value)} /></dd></div>
            <Line k="Round off" v={preview.totals.roundOff} />
            <div className="flex justify-between border-t border-line pt-2 text-lg font-extrabold"><dt>Total</dt><dd className="tabular-nums">{inr(preview.totals.grandTotal, { decimals: true })}</dd></div>
          </dl>
          <p className="mt-3 text-xs text-faint">Totals are recalculated by the server when you save.</p>
        </Panel>
      </div>
    </div>
  )
}

const Line = ({ k, v }: { k: string; v: number }) => (
  <div className="flex justify-between"><dt className="text-dim">{k}</dt><dd className="tabular-nums">{v < 0 ? `− ${inr(-v, { decimals: true })}` : inr(v, { decimals: true })}</dd></div>
)

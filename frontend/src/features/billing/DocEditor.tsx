import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Plus, ShieldAlert, Trash2 } from 'lucide-react'
import { ApiError, api, get, patch, post, qs } from '@/lib/api'
import { DOC_LABEL, DOC_TYPES, type Customer, type DocType, type Page } from '@/lib/types'
import { previewTotals } from '@/lib/money'
import { fmtDate, fmtDateTime, inr, toRupees, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Select, Textarea, Checkbox } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { CustomerPicker, errMsg } from '../shared'
import { GST_RATES, isoOf, money, refreshBilling, rupeeInput, useBillingSettings, ymdOf } from './kit'
import type { BDoc, BProduct, CreditCheck } from './types'

type Row = { key: number; productId?: string; name: string; hsn: string; qty: string; unit: string; unitPrice: string; discountPct: string; gstRate: string }
let k = 0
const blankRow = (): Row => ({ key: ++k, name: '', hsn: '', qty: '1', unit: 'Nos', unitPrice: '', discountPct: '', gstRate: '18' })
const STOCK_TYPES: DocType[] = ['invoice', 'challan', 'credit_note']

export default function DocEditor() {
  const { id } = useParams()
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const can = useCan()
  const org = useAuth((s) => s.profile?.tenant.settings)
  const settings = useBillingSettings()
  const editing = !!id
  const existing = useQuery({ queryKey: ['doc', id], queryFn: () => get<BDoc>(`/billing/docs/${id}`), enabled: editing })
  const againstParam = !editing ? sp.get('against') : null
  const against = useQuery({ queryKey: ['doc', againstParam], queryFn: () => get<BDoc>(`/billing/docs/${againstParam}`), enabled: !!againstParam })
  const preCustomer = useQuery({ queryKey: ['customer-lite', sp.get('customer')], queryFn: () => get<Customer>(`/customers/${sp.get('customer')}`), enabled: !editing && !againstParam && !!sp.get('customer') })
  const products = useQuery({ queryKey: ['products', 'active'], queryFn: () => api<Page<BProduct>>(`/products${qs({ active: 'true', limit: 200 })}`) })

  const [type, setType] = useState<DocType>(againstParam ? 'credit_note' : (sp.get('type') as DocType) || 'quotation')
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [rows, setRows] = useState<Row[]>([blankRow()])
  const [date, setDate] = useState(ymd())
  const [due, setDue] = useState('')
  const [extra, setExtra] = useState('')
  const [notes, setNotes] = useState('')
  const [terms, setTerms] = useState('')
  const [interOverride, setInterOverride] = useState<boolean | null>(null)
  const [issue, setIssue] = useState(false)
  const [moveStock, setMoveStock] = useState(true)
  const [againstId, setAgainstId] = useState('')

  useEffect(() => {
    if (preCustomer.data) setCustomer(preCustomer.data)
  }, [preCustomer.data])
  const fromDoc = (d: BDoc) => d.items.map((i) => ({ key: ++k, productId: i.productId || undefined, name: i.name, hsn: i.hsn || '', qty: String(i.qty), unit: i.unit || 'Nos', unitPrice: toRupees(i.unitPrice), discountPct: i.discountPct ? String(i.discountPct) : '', gstRate: String(i.gstRate) }))
  useEffect(() => {
    const d = existing.data
    if (!d) return
    setType(d.type)
    setCustomer({ id: d.customerId, ...d.customerSnapshot } as Customer)
    setRows(fromDoc(d))
    setDate(ymdOf(d.date))
    setDue(ymdOf(d.dueDate || d.validUntil))
    setExtra(d.extraDiscount ? toRupees(d.extraDiscount) : '')
    setNotes(d.notes || '')
    setTerms(d.terms || '')
    setInterOverride(d.interState)
    setMoveStock(d.stockMode !== 'none')
    setAgainstId(d.againstDocId || '')
  }, [existing.data])
  useEffect(() => {
    const d = against.data
    if (!d) return
    // Credit note against an invoice: same customer, copy of the lines to trim down.
    setType('credit_note')
    setCustomer({ id: d.customerId, ...d.customerSnapshot } as Customer)
    setRows(fromDoc(d))
    setAgainstId(d.id)
    setInterOverride(d.interState)
    setNotes(`Against invoice ${d.number}`)
  }, [against.data])

  const invoices = useQuery({
    queryKey: ['billing', 'docs', 'against', customer?.id],
    queryFn: () => api<Page<BDoc>>(`/billing/docs${qs({ type: 'invoice', customerId: customer!.id, limit: 50 })}`),
    enabled: type === 'credit_note' && !!customer?.id && !editing,
  })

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
  const productOf = (r: Row) => (r.productId ? products.data?.data.find((x) => x.id === r.productId) : undefined)

  // Credit control preview for new invoices (the server enforces it on save).
  const [amountKey, setAmountKey] = useState(0)
  useEffect(() => {
    const t = setTimeout(() => setAmountKey(preview.totals.grandTotal), 400)
    return () => clearTimeout(t)
  }, [preview.totals.grandTotal])
  const credit = useQuery({
    queryKey: ['billing', 'credit-check', customer?.id, amountKey],
    queryFn: () => get<CreditCheck>(`/billing/credit-check${qs({ customerId: customer!.id, amount: amountKey / 100 })}`),
    enabled: type === 'invoice' && !editing && !!customer?.id && can('billing.create'),
  })
  const [reqNote, setReqNote] = useState('')
  const request = useMutation({
    mutationFn: () => post<{ notNeeded?: boolean; already?: boolean }>('/billing/credit-approvals', { customerId: customer!.id, amount: preview.totals.grandTotal / 100, note: reqNote || undefined }),
    onSuccess: (r) => {
      toast.success(r.notNeeded ? 'No approval needed' : r.already ? 'A request is already waiting' : 'Approval requested; approvers have been notified')
      credit.refetch()
    },
    onError: errMsg,
  })

  const save = useMutation({
    mutationFn: () => {
      const body = {
        customerId: customer!.id,
        date: isoOf(date),
        ...(type === 'quotation' ? { validUntil: due ? isoOf(due) : null } : { dueDate: due ? isoOf(due) : null }),
        serviceId: sp.get('service') || undefined,
        items: items.map((r) => ({ productId: r.productId, name: r.name.trim(), hsn: r.hsn || undefined, qty: Number(r.qty), unit: r.unit || undefined, unitPrice: Number(r.unitPrice || 0), discountPct: Number(r.discountPct) || 0, gstRate: Number(r.gstRate) })),
        extraDiscount: Number(extra || 0),
        notes: notes || undefined,
        terms: terms || undefined,
        interState,
        ...(STOCK_TYPES.includes(type) ? { stockMode: moveStock ? 'auto' : 'none' } : {}),
      }
      return editing
        ? patch<BDoc>(`/billing/docs/${id}`, body)
        : post<BDoc>('/billing/docs', { ...body, type, ...(type === 'challan' || type === 'credit_note' ? { issue } : {}), ...(type === 'credit_note' && againstId ? { againstDocId: againstId } : {}) })
    },
    onSuccess: (d) => {
      refreshBilling(qc)
      toast.success(`${DOC_LABEL[d.type]} ${d.number} saved`)
      navigate(`/billing/${d.id}`, { replace: true })
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'CREDIT_LIMIT') credit.refetch()
      errMsg(e)
    },
  })

  if (editing && existing.error) return <ErrorState error={existing.error} onRetry={existing.refetch} />
  if ((editing && existing.isLoading) || (againstParam && against.isLoading)) return <SkeletonRows rows={8} />
  const invalidRow = items.find((r) => !(Number(r.qty) > 0) || r.unitPrice === '' || !(Number(r.unitPrice) >= 0))
  const canSave = customer && items.length > 0 && !invalidRow
  const defaultTerms = settings.data?.terms?.[type] || org?.invoiceTerms
  const c = credit.data
  const againstDoc = invoices.data?.data.find((d) => d.id === againstId) || against.data

  return (
    <div className="page-in">
      <Link to={editing ? `/billing/${id}` : `/billing?tab=${type}`} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> {editing ? 'Back to document' : 'Billing'}
      </Link>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="kick">Billing desk</div>
          <h1 className="text-[28px] font-extrabold tracking-tight">{editing ? `Edit ${existing.data?.number}` : `New ${DOC_LABEL[type].toLowerCase()}`}</h1>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => navigate(-1)}>
            Cancel
          </Button>
          <Button disabled={!canSave} loading={save.isPending} onClick={() => save.mutate()}>
            {(type === 'challan' || type === 'credit_note') && !editing && issue ? 'Save & issue' : `Save ${DOC_LABEL[type].toLowerCase()}`}
          </Button>
        </div>
      </div>

      {c?.blocked && (
        <div className="mb-4 rounded-2xl border border-warn/30 bg-warn-d p-4 text-[13.5px]">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warn" />
            <div className="min-w-0 flex-1">
              <p className="font-bold">{c.overLimit ? `This invoice takes ${c.customerName} over the credit limit` : `${c.customerName} has overdue invoices`}</p>
              <p className="text-dim">
                Outstanding {money(c.outstanding)}
                {c.creditLimit ? ` · limit ${money(c.creditLimit)} · available ${money(Math.max(0, c.available || 0))}` : ''}
                {c.overdue.n ? ` · ${c.overdue.n} overdue (${money(c.overdue.amount)})` : ''}
              </p>
              {c.overdue.bills.length > 0 && <p className="mt-1 text-xs text-dim">{c.overdue.bills.map((b) => `${b.number} (due ${fmtDate(b.dueDate)}, ${money(b.balance)})`).join(' · ')}</p>}
              {can('billing.approve') ? (
                <p className="mt-2 font-semibold">You can approve credit, so saving will go ahead and be recorded in the audit log.</p>
              ) : c.approved ? (
                <p className="mt-2 font-semibold text-ok">
                  Approved by {c.approved.decidedByName || 'an approver'} until {fmtDateTime(c.approved.expiresAt)}. You can save this invoice.
                </p>
              ) : c.pending ? (
                <p className="mt-2 font-semibold">
                  Approval requested {c.pending.requestedByName ? `by ${c.pending.requestedByName} ` : ''}
                  {fmtDateTime(c.pending.createdAt)} — waiting for a decision.
                </p>
              ) : (
                <div className="mt-3 flex flex-wrap items-end gap-2">
                  <Field label="Reason for the approver" className="min-w-52 flex-1">
                    <Input value={reqNote} maxLength={500} onChange={(e) => setReqNote(e.target.value)} placeholder="e.g. Regular customer, payment promised Friday" />
                  </Field>
                  <Button loading={request.isPending} onClick={() => request.mutate()}>
                    Request approval
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Bill to" className="lg:col-span-2">
          <CustomerPicker
            value={customer}
            onChange={(cu) => {
              setCustomer(cu)
              setInterOverride(null)
              setAgainstId('')
            }}
          />
          {customer && !customer.gstin && type === 'invoice' && <p className="mt-2 text-xs text-warn">No GSTIN on this customer — this will be a B2C invoice.</p>}
          {type === 'credit_note' && customer && (
            <Field label="Against invoice" className="mt-4" hint={againstDoc ? `Invoice total ${money(againstDoc.totals.grandTotal)} · balance ${money(againstDoc.balance)}` : 'Optional. Linking reduces that invoice’s balance.'}>
              {editing ? (
                <Input readOnly value={existing.data?.againstDoc?.number || 'Not linked'} />
              ) : (
                <Select value={againstId} onChange={(e) => setAgainstId(e.target.value)}>
                  <option value="">Not linked to an invoice</option>
                  {againstDoc && !invoices.data?.data.some((d) => d.id === againstDoc.id) && <option value={againstDoc.id}>{againstDoc.number}</option>}
                  {invoices.data?.data
                    .filter((d) => d.status !== 'Cancelled')
                    .map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.number} · {fmtDate(d.date)} · {inr(d.totals.grandTotal)}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          )}
        </Panel>
        <Panel title="Document">
          <div className="grid grid-cols-2 gap-3">
            {!editing && (
              <Field label="Type" className="col-span-2">
                <Select value={type} onChange={(e) => setType(e.target.value as DocType)}>
                  {DOC_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {DOC_LABEL[t]}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label="Date">
              <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label={type === 'quotation' ? 'Valid until' : 'Due date'} hint={type === 'invoice' && !due && !editing ? 'Empty = customer’s credit days' : undefined}>
              <Input type="date" value={due} min={date} onChange={(e) => setDue(e.target.value)} />
            </Field>
            <Field className="col-span-2">
              <Checkbox checked={interState} onChange={(v) => setInterOverride(v)} label={<span>Inter-state supply (IGST) <span className="text-xs text-faint">{interOverride === null ? '· auto from state' : ''}</span></span>} />
            </Field>
            {STOCK_TYPES.includes(type) && (
              <Field className="col-span-2" hint={type === 'credit_note' ? 'Turn off for a price correction where no goods come back.' : 'Turn off when the goods already left through a challan or a service job.'}>
                <Checkbox checked={moveStock} onChange={setMoveStock} label={type === 'credit_note' ? 'Returned goods go back into stock' : 'Take products out of stock'} />
              </Field>
            )}
            {!editing && (type === 'challan' || type === 'credit_note') && (
              <Field className="col-span-2" hint="Drafts do not move stock or change balances until issued.">
                <Checkbox checked={issue} onChange={setIssue} label="Issue now" />
              </Field>
            )}
          </div>
        </Panel>
      </div>

      <Panel title="Items" className="mt-4" pad={false}>
        <div className="overflow-x-auto px-5 pb-2">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2 pr-2">Item</th>
                <th className="w-24 py-2 pr-2">HSN</th>
                <th className="w-20 py-2 pr-2">Qty</th>
                <th className="w-28 py-2 pr-2">Rate (₹)</th>
                <th className="w-20 py-2 pr-2">Disc %</th>
                <th className="w-24 py-2 pr-2">GST</th>
                <th className="w-28 py-2 text-right">Amount</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const p = productOf(r)
                const short = !editing && !!p?.trackStock && moveStock && (type === 'invoice' || type === 'challan') && Number(r.qty) > p.stock
                return (
                  <tr key={r.key} className="border-t border-line align-top">
                    <td className="py-2 pr-2">
                      <Input
                        list="product-list"
                        value={r.name}
                        placeholder="Product or service"
                        aria-label={`Item ${i + 1}`}
                        onChange={(e) => {
                          const found = products.data?.data.find((x) => x.name === e.target.value)
                          if (found) pickProduct(r.key, found.id)
                          else upd(r.key, { name: e.target.value, productId: undefined })
                        }}
                      />
                      {p?.trackStock && (
                        <span className={`mt-1 block text-[11px] ${short ? 'font-bold text-bad' : 'text-faint'}`}>
                          {p.stock} {p.unit} in stock{short ? ' — not enough' : ''}
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-2">
                      <Input value={r.hsn} aria-label={`HSN of item ${i + 1}`} onChange={(e) => upd(r.key, { hsn: e.target.value })} />
                    </td>
                    <td className="py-2 pr-2">
                      <Input inputMode="decimal" value={r.qty} aria-label={`Quantity of item ${i + 1}`} onChange={(e) => upd(r.key, { qty: e.target.value })} aria-invalid={(!!r.name && !(Number(r.qty) > 0)) || short} />
                    </td>
                    <td className="py-2 pr-2">
                      <Input inputMode="decimal" value={r.unitPrice} aria-label={`Rate of item ${i + 1}`} onChange={(e) => upd(r.key, { unitPrice: rupeeInput(e.target.value) })} aria-invalid={!!r.name && r.unitPrice === ''} />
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
                )
              })}
            </tbody>
          </table>
          <datalist id="product-list">
            {products.data?.data.map((p) => (
              <option key={p.id} value={p.name}>
                {inr(p.price)} · {p.gstRate}%{p.trackStock ? ` · ${p.stock} in stock` : ''}
              </option>
            ))}
          </datalist>
          <Button variant="soft" size="sm" className="my-3" onClick={() => setRows([...rows, blankRow()])}>
            <Plus className="h-4 w-4" /> Add line
          </Button>
        </div>
      </Panel>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="Notes & terms" className="lg:col-span-2">
          <div className="grid gap-3">
            <Field label="Notes (shown on the document)">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
            <Field label="Terms" hint={!terms && defaultTerms ? 'Leave empty to use the default terms shown' : undefined}>
              <Textarea value={terms} onChange={(e) => setTerms(e.target.value)} placeholder={defaultTerms} />
            </Field>
          </div>
        </Panel>
        <Panel title="Summary">
          <dl className="space-y-2 text-[13.5px]">
            <Line k="Sub-total" v={preview.totals.subTotal} />
            <Line k="Discount" v={-preview.totals.discount} />
            <Line k="Taxable value" v={preview.totals.taxable} />
            {interState ? <Line k="IGST" v={preview.totals.igst} /> : <><Line k="CGST" v={preview.totals.cgst} /><Line k="SGST" v={preview.totals.sgst} /></>}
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
          <p className="mt-3 text-xs text-faint">Totals are recalculated by the server when you save.</p>
        </Panel>
      </div>
    </div>
  )
}

const Line = ({ k: label, v }: { k: string; v: number }) => (
  <div className="flex justify-between">
    <dt className="text-dim">{label}</dt>
    <dd className="tabular-nums">{v < 0 ? `− ${inr(-v, { decimals: true })}` : inr(v, { decimals: true })}</dd>
  </div>
)

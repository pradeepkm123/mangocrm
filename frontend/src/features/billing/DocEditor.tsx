import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Link2, Printer, TextCursorInput, X } from 'lucide-react'
import { ApiError, api, get, patch, post, qs } from '@/lib/api'
import { DOC_LABEL, DOC_TYPES, type Customer, type DocType, type Lead, type Page } from '@/lib/types'
import { previewTotals } from '@/lib/money'
import { addDays, cn, inr } from '@/lib/utils'
import { DUE_DATE_HINT, latestDueDate } from '@/lib/credit'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Segmented, Select, Switch, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { refreshBilling, rupeeInput, useBillingSettings } from './kit'
import { ProductForm } from './tabs/ProductsTab'
import type { BDoc, BProduct, CreditCheck, DocBank, TaxMode } from './types'
import { blankForm, docBody, docName, docTypeOf, filledRows, formFromDoc, missing, newRow, rowFromProduct, rowsFromDoc, snapshot, STOCK_TYPES, type EditorForm, type Row } from './editor/form'
import { DISPATCH_TYPES } from './editor/dispatch'
import { DispatchPanel } from './editor/DispatchPanel'
import { useLeaveGuard } from './editor/useLeaveGuard'
import { UnsavedDialog } from './editor/UnsavedDialog'
import { ProductAdder } from './editor/ProductAdder'
import { LineTools, LinesEditor } from './editor/LinesEditor'
import { CustomerCard } from './editor/CustomerCard'
import { TotalsCard } from './editor/TotalsCard'
import { CreditBanner } from './editor/CreditBanner'

const QUICK_DAYS: [string, number][] = [
  ['Today', 0],
  ['7 days', 7],
  ['15 days', 15],
  ['30 days', 30],
]

/** A fresh editor for every document / query string (e.g. "New invoice" while a quotation is open). */
export default function DocEditorPage() {
  const { pathname, search } = useLocation()
  return <DocEditor key={pathname + search} />
}

function DocEditor() {
  const { id } = useParams()
  const [sp] = useSearchParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const can = useCan()
  const tenant = useAuth((s) => s.profile?.tenant)
  const org = tenant?.settings
  const settings = useBillingSettings()
  const editing = !!id
  const againstParam = !editing ? sp.get('against') : null
  // "Duplicate" (the document quick view's More menu): a new document with a copy of another's customer, lines and terms.
  const copyParam = !editing && !againstParam ? sp.get('copy') : null
  const customerParam = !editing && !againstParam && !copyParam ? sp.get('customer') : null
  const leadParam = !editing ? sp.get('lead') : null

  const existing = useQuery({ queryKey: ['doc', id], queryFn: () => get<BDoc>(`/billing/docs/${id}`), enabled: editing })
  const against = useQuery({ queryKey: ['doc', againstParam], queryFn: () => get<BDoc>(`/billing/docs/${againstParam}`), enabled: !!againstParam })
  const copyOf = useQuery({ queryKey: ['doc', copyParam], queryFn: () => get<BDoc>(`/billing/docs/${copyParam}`), enabled: !!copyParam })
  const preCustomer = useQuery({ queryKey: ['customer-lite', customerParam], queryFn: () => get<Customer>(`/customers/${customerParam}`), enabled: !!customerParam })
  const lead = useQuery({ queryKey: ['lead', leadParam], queryFn: () => get<Lead>(`/leads/${leadParam}`), enabled: !!leadParam && can('leads.view'), retry: false })
  const banks = useQuery({ queryKey: ['billing', 'doc-banks'], queryFn: () => get<DocBank[]>('/billing/doc-banks'), staleTime: 60_000 })
  const products = useQuery({ queryKey: ['products', 'active'], queryFn: () => api<Page<BProduct>>(`/products${qs({ active: 'true', limit: 200 })}`), enabled: can('products.view') })

  // The form, and the copy it started from (programmatic loads change both, so they are not "unsaved changes").
  const [init] = useState<EditorForm>(() => ({ ...blankForm(againstParam ? 'credit_note' : docTypeOf(sp.get('type'))), leadId: leadParam || '' }))
  const [form, setForm] = useState<EditorForm>(init)
  const [base, setBase] = useState<EditorForm>(init)
  // The lines as they are now, also between one scan and the next screen (a scanner can be quicker than it): the quantity a scan says.
  const rowsNow = useRef(form.rows)
  useEffect(() => { rowsNow.current = form.rows }, [form.rows])
  const set = (p: Partial<EditorForm>) => setForm((f) => ({ ...f, ...p }))
  const load = (p: Partial<EditorForm>) => {
    setForm((f) => ({ ...f, ...p }))
    setBase((b) => ({ ...b, ...p }))
  }
  const loaded = useRef<Record<string, boolean>>({})
  const once = (k: string, fn: () => void) => {
    if (loaded.current[k]) return
    loaded.current[k] = true
    fn()
  }
  useEffect(() => {
    const d = existing.data
    if (d) once('doc', () => load(formFromDoc(d)))
  }, [existing.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const d = against.data
    // Credit note against an invoice: same customer and tax mode, a copy of the lines to trim down.
    if (d)
      once('against', () =>
        load({ type: 'credit_note', taxMode: d.taxMode || 'gst', customer: { id: d.customerId, ...d.customerSnapshot } as Customer, rows: rowsFromDoc(d), againstId: d.id, interOverride: d.interState, notes: `Against invoice ${d.number}` }),
      )
  }, [against.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const d = copyOf.data
    // Today's date, its own number and the default bank; no due date, reference, lead or credit-note link from the original.
    // The dispatch details are carried over (the date of the reference goes with the reference).
    if (d && d.type !== 'credit_note') {
      once('copy', () => {
        const { bankId: _b, ...copy } = formFromDoc(d)
        load({ ...copy, date: blankForm(d.type).date, due: '', reference: '', leadId: '', againstId: '', dispatch: { ...copy.dispatch, referenceDate: '' } })
      })
    }
  }, [copyOf.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const c = preCustomer.data
    if (c) once('customer', () => load({ customer: c }))
  }, [preCustomer.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // New documents show the default bank account (or none when no account is marked default).
    if (banks.data && !editing) once('bank', () => load({ bankId: banks.data.find((b) => b.isDefault)?.id || 'none' }))
  }, [banks.data]) // eslint-disable-line react-hooks/exhaustive-deps

  const [known, setKnown] = useState<Map<string, BProduct>>(() => new Map())
  const [showErrors, setShowErrors] = useState(false)
  // The server's words when it refused the due date typed beyond 30 days after the invoice date, with the two dates it was about:
  // they show under the box until either date changes (a date the person typed is never changed for them).
  const [refusedDue, setRefusedDue] = useState<{ date: string; due: string; text: string } | null>(null)
  /** Which button is saving: 'print' = Save and print. */
  const [saving, setSaving] = useState<'final' | 'draft' | 'print' | null>(null)
  const [done, setDone] = useState(false)
  const [ask, setAsk] = useState<(() => void) | null>(null)
  const [newProduct, setNewProduct] = useState<{ open: boolean; name: string; qty: string }>({ open: false, name: '', qty: '1' })
  const [focusKey, setFocusKey] = useState(0)

  const type = form.type
  const bos = form.taxMode === 'bos'
  const name = docName(type)
  const autoInter = !!(form.customer?.state && org?.state && form.customer.state.trim().toLowerCase() !== org.state.trim().toLowerCase())
  const interState = form.interOverride ?? autoInter
  // Editing an unrounded document the server gave its own round-off (a credit note against an
  // invoice): the preview keeps it as the server does, so it shows what will be saved.
  const savedTotals = editing && existing.data?.roundOff === false ? existing.data.totals : null
  const preview = useMemo(() => {
    const items = filledRows(form.rows).map((r) => ({ name: r.name, qty: Number(r.qty) || 0, unitPrice: Math.round(Number(r.unitPrice || 0) * 100), discountPct: Number(r.discountPct) || 0, gstRate: bos ? 0 : Number(r.gstRate) || 0 }))
    return previewTotals(items, interState, Math.round(Number(form.extra || 0) * 100), { charges: Math.round(Number(form.chargeAmount || 0) * 100), roundOff: form.roundOff, keep: savedTotals })
  }, [form.rows, form.extra, form.chargeAmount, form.roundOff, bos, interState, savedTotals])
  const total = preview.totals.grandTotal
  const dirty = !done && (!editing || !!existing.data) && snapshot(form) !== snapshot(base)
  const status = existing.data?.status
  const canDraft = !editing || status === 'Draft'

  const nextNo = useQuery({
    queryKey: ['billing', 'next-number', type, form.taxMode, form.date],
    queryFn: () => get<{ number: string }>(`/billing/next-number${qs({ type, taxMode: form.taxMode, date: form.date || undefined })}`),
    enabled: !editing && can('billing.create'),
  })

  // Credit control preview for invoices that will be owed when saved (the server enforces it).
  const [amountKey, setAmountKey] = useState(0)
  useEffect(() => {
    const t = setTimeout(() => setAmountKey(total), 400)
    return () => clearTimeout(t)
  }, [total])
  const credit = useQuery({
    queryKey: ['billing', 'credit-check', form.customer?.id, amountKey],
    queryFn: () => get<CreditCheck>(`/billing/credit-check${qs({ customerId: form.customer!.id, amount: amountKey / 100 })}`),
    enabled: type === 'invoice' && (!editing || status === 'Draft') && !!form.customer?.id && can('billing.create'),
  })

  // A new invoice starts with the company's default "Terms of Delivery" (Billing → Settings); a saved, copied or credit document keeps
  // its own, and what is typed is never replaced. Both copies get it, so it is not an unsaved change.
  const defaultDelivery = settings.data?.termsOfDelivery?.trim() || ''
  useEffect(() => {
    if (editing || copyParam || againstParam || type !== 'invoice' || !defaultDelivery) return
    once('terms-of-delivery', () => {
      const fill = (f: EditorForm): EditorForm => (f.dispatch.termsOfDelivery ? f : { ...f, dispatch: { ...f.dispatch, termsOfDelivery: defaultDelivery } })
      setForm(fill)
      setBase(fill)
    })
  }, [editing, copyParam, againstParam, type, defaultDelivery]) // eslint-disable-line react-hooks/exhaustive-deps

  const { leave } = useLeaveGuard(dirty, (proceed) => setAsk(() => proceed))
  const backTo = editing ? `/billing/${id}` : againstParam ? `/billing/${againstParam}` : copyParam ? `/billing/${copyParam}` : `/billing?tab=${type}`
  const goBack = () => leave(() => ((window.history.state?.idx ?? 0) > 0 ? navigate(-1) : navigate(backTo)))

  async function submit(saveAs: 'final' | 'draft', then: 'view' | 'print' | (() => void)) {
    const why = missing(form)
    if (why) {
      setShowErrors(true)
      setAsk(null)
      toast.error(why)
      return
    }
    setSaving(then === 'print' ? 'print' : saveAs)
    try {
      const body = docBody(form, { editing, saveAs, interState, serviceId: sp.get('service') })
      const d = editing ? await patch<BDoc>(`/billing/docs/${id}`, body) : await post<BDoc>('/billing/docs', body)
      refreshBilling(qc)
      toast.success(`${DOC_LABEL[d.type]} ${d.number} ${d.status === 'Draft' ? 'saved as draft' : 'saved'}`)
      setDone(true)
      setAsk(null)
      if (typeof then === 'function') then()
      else leave(() => navigate(`/billing/${d.id}${then === 'print' ? '?print=1' : ''}`, { replace: true }), { force: true })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CREDIT_LIMIT') credit.refetch()
      const refused = e instanceof ApiError ? e.fieldErrors().dueDate : undefined
      setRefusedDue(refused ? { date: form.date, due: form.due, text: refused } : null)
      errMsg(e)
    } finally {
      setSaving(null)
    }
  }

  const productOf = (r: Row) => (r.productId ? known.get(r.productId) || products.data?.data.find((p) => p.id === r.productId) : undefined)
  const addProduct = (p: BProduct, qty: string) => {
    setKnown((m) => new Map(m).set(p.id, p))
    setForm((f) => {
      const same = f.rows.find((r) => r.productId === p.id)
      if (same) return { ...f, rows: f.rows.map((r) => (r === same ? { ...r, qty: String(Math.round(((Number(r.qty) || 0) + Number(qty)) * 1000) / 1000) } : r)) }
      return { ...f, rows: [...f.rows, rowFromProduct(p, qty)] }
    })
  }
  // A scanned barcode is one unit: 1 more on the product's line, unless serial numbers are typed under
  // it (its description), when the unit gets a line of its own for its serial.
  const withScan = (rows: Row[], p: BProduct) => {
    const same = rows.find((r) => r.productId === p.id && !r.description.trim())
    if (!same) return { rows: [...rows, rowFromProduct(p, '1')], qty: 1 }
    const qty = Math.round(((Number(same.qty) || 0) + 1) * 1000) / 1000
    return { rows: rows.map((r) => (r === same ? { ...r, qty: String(qty) } : r)), qty }
  }
  const scanProduct = (p: BProduct) => {
    setKnown((m) => new Map(m).set(p.id, p))
    setForm((f) => ({ ...f, rows: withScan(f.rows, p).rows }))
    // Said on the screen: the line itself may be below the fold, and a repeat scan only changes its quantity.
    const seen = withScan(rowsNow.current, p)
    rowsNow.current = seen.rows
    toast.success(`${p.name} · qty ${seen.qty}`, { duration: 1500 })
  }
  const updRow = (key: number, p: Partial<Row>) => setForm((f) => ({ ...f, rows: f.rows.map((r) => (r.key === key ? { ...r, ...p } : r)) }))
  const addRow = (r: Row) => {
    setForm((f) => ({ ...f, rows: [...f.rows, r] }))
    setFocusKey(r.key)
  }

  if (editing && existing.error) return <ErrorState error={existing.error} onRetry={existing.refetch} />
  if (againstParam && against.error) return <ErrorState error={against.error} onRetry={against.refetch} />
  if ((editing && !existing.data) || (againstParam && !against.data)) return <SkeletonRows rows={8} />

  const number = editing ? existing.data?.number : nextNo.data?.number
  const lockedMode = editing || !!againstParam || (type === 'credit_note' && !!form.againstId)
  const defaultTerms = settings.data?.terms?.[type] || org?.invoiceTerms
  const c = credit.data
  const staleBank = !!form.bankId && form.bankId !== 'none' && !!banks.data && !banks.data.some((b) => b.id === form.bankId)
  const hasSeal = !!(settings.data?.seal || settings.data?.signature)
  const settingsLink = can('settings.manage') ? (
    <Link to="/billing?tab=settings" className="font-bold text-accent hover:underline">
      Billing → Settings
    </Link>
  ) : (
    'Billing → Settings'
  )
  const leadLabel = lead.data ? `Lead #${lead.data.leadNo} · ${lead.data.name || [lead.data.firstName, lead.data.lastName].filter(Boolean).join(' ')}` : lead.isError ? 'Lead not found' : 'Linked to a lead'
  const busy = !!saving

  return (
    <div className="page-in">
      {/* Header bar */}
      <div className="mb-4 mt-2 flex items-center gap-2 sm:gap-3">
        <Button variant="ghost" size="icon" className="-ml-2 shrink-0" onClick={goBack} aria-label="Back">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[22px] font-extrabold tracking-tight sm:text-[26px]">{editing ? `Edit ${name}` : `Create ${name}`}</h1>
          <p className="truncate text-[13px] text-dim">{tenant?.name}</p>
          {copyOf.data && <p className="truncate text-xs font-bold text-accent">Copy of {copyOf.data.number} · saved as a new {name}</p>}
          {number && <p className="truncate text-xs font-bold tabular-nums text-dim sm:hidden">No. {number}</p>}
        </div>
        {number && (
          <span className="hidden shrink-0 items-center gap-1.5 rounded-xl border border-line bg-s2 px-3 py-1.5 text-[13px] font-bold sm:inline-flex" title={editing ? undefined : 'Next number in this series; it is given when you save'}>
            <span className="text-dim">No.</span> <span className="tabular-nums">{number}</span>
          </span>
        )}
        <Button variant="ghost" className="hidden md:inline-flex" onClick={goBack} disabled={busy}>
          Cancel
        </Button>
        <Button className="shrink-0" loading={saving === 'final'} disabled={busy} onClick={() => submit('final', 'view')}>
          Save
        </Button>
      </div>

      {/* Type */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {!editing && !againstParam && (
          <Select className="h-10 w-auto min-w-40" aria-label="Document type" value={type} onChange={(e) => set({ type: e.target.value as DocType, againstId: '' })}>
            {DOC_TYPES.map((t) => (
              <option key={t} value={t}>
                {DOC_LABEL[t]}
              </option>
            ))}
          </Select>
        )}
        {lockedMode ? (
          <Badge tone={bos ? 'info' : 'accent'} className="py-1.5">
            {bos ? 'Bill of Supply' : 'Regular · GST'}
          </Badge>
        ) : (
          <Segmented<TaxMode>
            value={form.taxMode}
            onChange={(v) => set({ taxMode: v })}
            options={[
              { value: 'gst', label: 'Regular · GST' },
              { value: 'bos', label: 'Bill of Supply' },
            ]}
          />
        )}
        {!editing && form.leadId && (
          <span className={cn('inline-flex max-w-full items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold', lead.isError ? 'bg-bad-d text-bad' : 'bg-tint text-accent')}>
            <Link2 className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{leadLabel}</span>
            <button type="button" className="-mr-1 rounded p-0.5 hover:bg-hover" aria-label="Unlink lead" onClick={() => set({ leadId: '' })}>
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        )}
        {editing && existing.data?.leadId && (
          <Badge tone="accent" className="py-1.5">
            <Link2 className="h-3.5 w-3.5" /> From a lead
          </Badge>
        )}
        {editing && status && <Badge className="py-1.5">{status}</Badge>}
      </div>
      {bos && <p className="-mt-2 mb-4 text-xs text-dim">A bill of supply charges no GST (exempt goods or services, or a composition dealer). It has its own number series.</p>}

      {c?.blocked && form.customer && <CreditBanner c={c} customerId={form.customer.id} amount={total} onChanged={() => credit.refetch()} />}

      {/* grid-cols-1: one column that may be narrower than its widest box; without it a long customer name (which is cut short with an ellipsis) widened the page past a phone's edge. */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <CustomerCard
          customer={form.customer}
          onChange={(cu) => set({ customer: cu, interOverride: null, againstId: '' })}
          onUpdated={(cu) => set({ customer: cu })}
          type={type}
          editing={editing}
          invalid={showErrors && !form.customer}
          againstId={form.againstId}
          onAgainst={(d) => set({ againstId: d?.id || '', ...(d ? { taxMode: d.taxMode || 'gst', interOverride: d.interState } : {}) })}
          againstDoc={against.data}
          lockedAgainst={editing ? existing.data?.againstDoc || null : against.data ? { number: against.data.number } : null}
        />
        <Panel title="Dates & reference">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={`${DOC_LABEL[type]} date`}>
              <Input type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} />
            </Field>
            {/* An invoice's or a pro forma's due date is at most 30 days after its date (the server refuses more): the calendar stops there, and a longer date typed by hand is refused on Save (never changed here). */}
            <Field
              label={type === 'quotation' ? 'Valid until' : 'Due date'}
              error={refusedDue && refusedDue.date === form.date && refusedDue.due === form.due ? refusedDue.text : undefined}
              hint={type === 'invoice' || type === 'proforma' ? `${type === 'invoice' && !form.due && !editing ? 'Empty = customer’s credit days. ' : ''}${DUE_DATE_HINT}` : undefined}
            >
              <Input type="date" value={form.due} min={form.date} max={type === 'invoice' || type === 'proforma' ? latestDueDate(form.date) : undefined} onChange={(e) => set({ due: e.target.value })} />
            </Field>
            <div className="flex flex-wrap items-center gap-1.5 sm:col-span-2" role="group" aria-label={type === 'quotation' ? 'Valid for' : 'Due in'}>
              {QUICK_DAYS.map(([label, n]) => {
                const v = form.date ? addDays(form.date, n) : ''
                return (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={!!v && form.due === v}
                    disabled={!form.date}
                    onClick={() => set({ due: v })}
                    className="min-h-9 rounded-lg border border-line px-2.5 py-1 text-xs font-bold text-dim transition sm:min-h-0 hover:border-accent hover:text-accent aria-pressed:border-accent aria-pressed:bg-tint aria-pressed:text-accent"
                  >
                    {label}
                  </button>
                )
              })}
              {form.due && (
                <button type="button" onClick={() => set({ due: '' })} className="min-h-9 px-2.5 py-1 text-xs font-bold text-dim hover:text-fg sm:min-h-0 sm:px-1.5">
                  Clear
                </button>
              )}
            </div>
            <Field label="Reference" className="sm:col-span-2" hint="PO number, enquiry number or any reference to print on the document">
              <Input value={form.reference} maxLength={120} placeholder="e.g. PO 4512" onChange={(e) => set({ reference: e.target.value })} />
            </Field>
          </div>
        </Panel>
      </div>

      <Panel
        title="Products & Services"
        className="mt-4"
        actions={
          can('products.create') ? (
            <button type="button" className="text-[13px] font-bold text-accent hover:underline" onClick={() => setNewProduct({ open: true, name: '', qty: '1' })}>
              Add new product
            </button>
          ) : undefined
        }
      >
        <ProductAdder
          bos={bos}
          onAdd={addProduct}
          onScan={scanProduct}
          onAddText={(n, qty) => setForm((f) => ({ ...f, rows: [...f.rows, newRow({ name: n, qty })] }))}
          onCreate={can('products.create') ? (n, qty) => setNewProduct({ open: true, name: n, qty }) : undefined}
        />
        <div className="mt-4">
          <LinesEditor
            rows={form.rows}
            lines={preview.lines}
            bos={bos}
            showErrors={showErrors}
            productOf={productOf}
            stockShort={(r, p) => !editing && !!p?.trackStock && form.moveStock && (type === 'invoice' || type === 'challan') && Number(r.qty) > p.stock}
            onChange={updRow}
            focusKey={focusKey}
            onRemove={(key) => setForm((f) => ({ ...f, rows: f.rows.filter((r) => r.key !== key) }))}
          />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="soft" size="sm" onClick={() => addRow(newRow())}>
            <TextCursorInput className="h-4 w-4" /> Type a line
          </Button>
          {showErrors && !filledRows(form.rows).length && <span className="text-xs font-semibold text-bad">Add at least one product or line</span>}
        </div>
        <div className="mt-3 border-t border-line pt-3 empty:hidden">
          <LineTools rows={form.rows} bos={bos} onApplyAll={(p) => setForm((f) => ({ ...f, rows: f.rows.map((r) => (r.name.trim() ? { ...r, ...p } : r)) }))} />
        </div>
      </Panel>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 gap-4">
          {DISPATCH_TYPES.includes(type) && <DispatchPanel value={form.dispatch} onChange={(p) => setForm((f) => ({ ...f, dispatch: { ...f.dispatch, ...p } }))} type={type} hasDefault={!!defaultDelivery} />}
          <Panel title="Charges & options">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Other charges" hint={bos ? 'No GST on a bill of supply' : 'Taxed at the highest GST rate among the items'} className="sm:col-span-2">
                <div className="flex gap-2">
                  <Input className="min-w-0 flex-1" aria-label="Other charges name" placeholder="e.g. Delivery & packing" maxLength={60} value={form.chargeLabel} onChange={(e) => set({ chargeLabel: e.target.value })} />
                  <Input className="w-28 shrink-0 text-right sm:w-36" aria-label="Other charges amount in rupees" inputMode="decimal" placeholder="₹ 0" value={form.chargeAmount} onChange={(e) => set({ chargeAmount: rupeeInput(e.target.value) })} />
                </div>
              </Field>
              <Field label="Discount on total (₹)">
                <Input inputMode="decimal" placeholder="0" value={form.extra} onChange={(e) => set({ extra: rupeeInput(e.target.value) })} />
              </Field>
              <Switch className="self-end pb-2" checked={form.roundOff} onChange={(v) => set({ roundOff: v })} label="Round off total" hint="To the nearest rupee" />
              <Field
                label={`Bank account shown on this ${name}`}
                className="sm:col-span-2"
                hint={banks.data && !banks.data.length ? (can('accounts.view') ? <>No bank accounts yet — add one under <Link to="/billing/accounts" className="font-bold text-accent hover:underline">Billing → Accounts</Link></> : 'No bank accounts yet') : undefined}
              >
                <Select value={form.bankId} onChange={(e) => set({ bankId: e.target.value })}>
                  {form.bankId === '' && <option value="">{editing ? 'Bank from billing settings' : 'Default bank account'}</option>}
                  {banks.data?.map((b) => (
                    <option key={b.id} value={b.id}>
                      {[b.name, b.bankName, b.last4 && `ending ${b.last4}`].filter(Boolean).join(' · ')}
                      {b.isDefault ? ' (default)' : ''}
                    </option>
                  ))}
                  {staleBank && <option value={form.bankId}>Current account (no longer active)</option>}
                  <option value="none">Don’t show a bank account</option>
                </Select>
              </Field>
              <Switch
                className="sm:col-span-2"
                checked={form.showSeal}
                onChange={(v) => set({ showSeal: v })}
                label="Show round seal & signature"
                hint={hasSeal ? <>Uses the seal and signature from {settingsLink}</> : <>Upload them in {settingsLink}</>}
              />
              {!bos && (
                <Checkbox className="sm:col-span-2" checked={interState} onChange={(v) => set({ interOverride: v })} label={<span>Inter-state supply (IGST) <span className="text-xs text-faint">{form.interOverride === null ? '· auto from state' : ''}</span></span>} />
              )}
              {STOCK_TYPES.includes(type) && (
                <Field className="sm:col-span-2" hint={type === 'credit_note' ? 'Turn off for a price correction where no goods come back.' : 'Turn off when the goods already left through a challan or a service job.'}>
                  <Checkbox checked={form.moveStock} onChange={(v) => set({ moveStock: v })} label={type === 'credit_note' ? 'Returned goods go back into stock' : 'Take products out of stock'} />
                </Field>
              )}
            </div>
          </Panel>
          <Panel title="Notes & terms">
            <div className="grid gap-3">
              <Field label="Notes (shown on the document)">
                <Textarea value={form.notes} maxLength={2000} onChange={(e) => set({ notes: e.target.value })} />
              </Field>
              <Field label="Terms & conditions" hint={!editing && !form.terms && defaultTerms ? 'Leave empty to use the default terms shown' : undefined}>
                <Textarea value={form.terms} maxLength={4000} onChange={(e) => set({ terms: e.target.value })} placeholder={defaultTerms} />
              </Field>
            </div>
          </Panel>
        </div>
        <TotalsCard
          className="lg:sticky lg:top-4"
          lines={preview.lines}
          totals={preview.totals}
          charges={preview.charges}
          chargeLabel={form.chargeLabel}
          bos={bos}
          interState={interState}
          roundOff={form.roundOff}
          orgState={org?.state}
        />
      </div>

      {/* Sticky actions (above the phone bottom bar; on wider screens clear of the help button in the corner) */}
      <div className="sticky bottom-20 z-10 mt-4 md:bottom-4 md:mr-16">
        <div className="rounded-2xl border border-card-line bg-surface p-2 shadow-pop sm:flex sm:items-center sm:gap-2">
          <div className="flex items-baseline justify-between gap-3 px-2 pb-1.5 sm:block sm:min-w-0 sm:flex-1 sm:pb-0">
            <span className="text-[11px] font-bold uppercase tracking-wider text-faint sm:block">Total</span>
            <b className="truncate text-base tabular-nums sm:block sm:text-lg">{inr(total, { decimals: true })}</b>
          </div>
          <div className="flex gap-2">
          {canDraft && (
            <Button variant="secondary" className="flex-1 sm:flex-none" loading={saving === 'draft'} disabled={busy} onClick={() => submit('draft', 'view')}>
              <span className="sm:hidden">Draft</span>
              <span className="hidden sm:inline">Save as draft</span>
            </Button>
          )}
          <Button variant="secondary" className="flex-1 sm:flex-none" loading={saving === 'print'} disabled={busy} onClick={() => submit('final', 'print')}>
            {saving !== 'print' && <Printer className="h-4 w-4" />}
            <span className="sm:hidden">Print</span>
            <span className="hidden sm:inline">Save and print</span>
          </Button>
          <Button className="flex-1 sm:flex-none" loading={saving === 'final'} disabled={busy} onClick={() => submit('final', 'view')}>
            Save
          </Button>
          </div>
        </div>
      </div>

      <ProductForm
        product={null}
        open={newProduct.open}
        onOpenChange={(o) => setNewProduct((p) => ({ ...p, open: o }))}
        initialName={newProduct.name}
        onSaved={(p) => addProduct(p, newProduct.qty)}
      />
      <UnsavedDialog
        open={!!ask}
        docName={name}
        canDraft={canDraft}
        saving={saving === 'print' ? 'final' : saving}
        onSave={() => ask && submit('final', ask)}
        onDraft={() => ask && submit('draft', ask)}
        onDiscard={() => {
          const go = ask
          setAsk(null)
          setDone(true)
          go?.()
        }}
        onKeep={() => setAsk(null)}
      />
    </div>
  )
}

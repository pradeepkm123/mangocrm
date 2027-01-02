import { useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { AlertTriangle, ChevronDown, ImagePlus, X } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { cn, ymd } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Switch, Textarea } from '@/components/ui/form'
import { Panel } from '@/components/ui/misc'
import { rupeeInput } from '@/features/billing/kit'
import { money, usePortalCan } from '../ui'
import { QR_MAX_BYTES, QR_TYPES, putVendorInvoice, uploadQr, type Party, type VendorInvoiceView } from './api'
import { changed, differs, fromDraft, interStateOf, lineKey, previewOf, problemsOf, serverProblems, toBody, type InvoiceForm, type LineForm, type Problems } from './form'

/**
 * The form where a vendor makes its own tax invoice for a dispatch, or changes it until the company bills it. The lines and their quantities
 * are the dispatch's (shown, never typed); the vendor confirms the HSN, BOX, price and GST % of each line and says why when the price or the
 * GST is not the order's. The totals under the form are a preview worked out here for comfort: the server works every amount out again when
 * the invoice is saved, and the page then shows the paper it made, which is what is printed.
 */

const idOf = (key: string) => `vi-${key.replace(/[^A-Za-z0-9]+/g, '-')}`
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`

/** A plain block of the form with a heading the screen readers can jump to. */
function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <Panel title={title}>
      {hint && <p className="-mt-2 mb-3 text-[13px] text-dim">{hint}</p>}
      {children}
    </Panel>
  )
}

function PartyBlock({ title, p }: { title: string; p: Party & { pan?: string; cin?: string; udyam?: string } }) {
  const ids = [p.pan && `PAN ${p.pan}`, p.cin && `CIN ${p.cin}`, p.udyam && `Udyam ${p.udyam}`].filter(Boolean).join(' · ')
  return (
    <div className="min-w-0 text-[13px]">
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{title}</p>
      <p className="mt-1 break-words font-bold">{p.name}</p>
      {p.addressLines.map((l, i) => <p key={i} className="break-words text-dim">{l}</p>)}
      <p className="mt-1 break-words text-dim">
        {[p.gstin && `GSTIN ${p.gstin}`, p.stateName && `${p.stateName}${p.stateCode ? ` (${p.stateCode})` : ''}`].filter(Boolean).join(' · ')}
      </p>
      {ids && <p className="break-words text-dim">{ids}</p>}
    </div>
  )
}

export function VendorInvoiceEditor({ orderId, shipmentId, view, onDone, onCancel, onReload }: {
  orderId: string
  shipmentId: string
  view: VendorInvoiceView
  /** The server's answer after a save: the page shows the paper it made. */
  onDone: (v: VendorInvoiceView) => void
  onCancel: () => void
  /** Reads the invoice again (another tab changed it, or the company billed it). */
  onReload: () => void
}) {
  const can = usePortalCan()
  const made = view.state === 'made'
  const today = ymd()
  const opened = useMemo(() => fromDraft(view.draft), [view])
  const [f, setF] = useState<InvoiceForm>(opened)
  const [refresh, setRefresh] = useState(false)
  const [tried, setTried] = useState(false)
  const [touched, setTouched] = useState<Record<string, true>>({})
  const [server, setServer] = useState<{ status: number; text: string; boxes: Problems } | null>(null)
  const [qrError, setQrError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [irnOpen, setIrnOpen] = useState(Boolean(opened.irn || opened.ackNo || opened.ackDate || opened.qr))
  const irnPanel = useId()
  const qrFile = useRef<HTMLInputElement>(null)
  const alertRef = useRef<HTMLDivElement>(null)

  const set = (patch: Partial<InvoiceForm>) => setF((x) => ({ ...x, ...patch }))
  const setTransport = (patch: Partial<InvoiceForm['transport']>) => setF((x) => ({ ...x, transport: { ...x.transport, ...patch } }))
  const setLine = (lineId: string, patch: Partial<LineForm>) => setF((x) => ({ ...x, lines: x.lines.map((l) => (l.lineId === lineId ? { ...l, ...patch } : l)) }))

  const problems = useMemo(() => problemsOf(f, today), [f, today])
  /** The words under a box: after a try to save, or once the box has been left; the server's own words for it until the box is changed. */
  const said = (key: string) => (tried || touched[key] ? problems[key] : undefined) ?? server?.boxes[key]
  const touch = (key: string) => () => setTouched((t) => (t[key] ? t : { ...t, [key]: true }))
  const clearServer = (key: string) => setServer((s) => (s && s.boxes[key] ? { ...s, boxes: Object.fromEntries(Object.entries(s.boxes).filter(([k]) => k !== key)) } : s))

  const interState = interStateOf(view.issuer, view.billedTo)
  const totals = useMemo(() => (interState === null ? null : previewOf(f, interState)), [f, interState])
  const dirty = changed(f, opened, refresh)

  // "always": with no connection the save fails at once in plain words; the default would wait (a spinner with no words) and send it later on its own.
  const save = useMutation({
    networkMode: 'always',
    mutationFn: () => putVendorInvoice(orderId, shipmentId, toBody(f, { rev: made ? view.invoice?.rev : undefined, refresh })),
    onSuccess: (v) => {
      toast.success(made ? `Invoice ${v.invoice?.number ?? ''} saved` : `Invoice ${v.invoice?.number ?? ''} made`)
      onDone(v)
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        const { boxes, notes } = serverProblems(e.fieldErrors())
        // "You already used this invoice number" is the server's sentence for the number box.
        if (e.status === 409 && boxes.number) boxes.number = e.message
        // A refusal that belongs to a box is said under the box (once) and the cursor goes there; the note above only points to it.
        const first = Object.keys(boxes)[0]
        setServer({ status: e.status, text: notes.length ? notes.join('. ') : first ? 'A box needs a change: it is marked below.' : e.message, boxes })
        if (first) {
          requestAnimationFrame(() => (document.getElementById(idOf(first)) ?? alertRef.current)?.focus())
          return
        }
      } else {
        setServer({ status: 0, text: (e as Error)?.message || 'Something went wrong.', boxes: {} })
      }
      requestAnimationFrame(() => alertRef.current?.focus())
    },
  })

  const submit = () => {
    setServer(null)
    const bad = Object.keys(problems)
    if (bad.length) {
      setTried(true)
      // The first wrong box in the order of the form takes the cursor.
      const order = ['number', 'date', 'time', 'ewayBillNo', 'irn', 'ackNo', 'ackDate', ...f.lines.flatMap((l) => (['hsn', 'box', 'price', 'gst', 'why'] as const).map((b) => lineKey(l.lineId, b)))]
      const first = order.find((k) => problems[k])
      if (first === 'irn' || first === 'ackNo' || first === 'ackDate') setIrnOpen(true)
      requestAnimationFrame(() => document.getElementById(idOf(first ?? bad[0]))?.focus())
      return
    }
    save.mutate()
  }

  const pickQr = async (file: File | undefined) => {
    if (qrFile.current) qrFile.current.value = ''
    if (!file) return
    if (!QR_TYPES.includes(file.type)) return setQrError('The QR code must be a PNG or JPG picture (a PDF or a WebP is not accepted)')
    if (file.size > QR_MAX_BYTES) return setQrError(`This QR picture is too large (${mb(file.size)}). Use a picture of up to ${mb(QR_MAX_BYTES)}`)
    setQrError('')
    setUploading(true)
    try {
      const up = await uploadQr(file)
      set({ qr: { id: up.id, name: up.name } })
    } catch (e) {
      setQrError((e as Error).message)
    } finally {
      setUploading(false)
    }
  }
  const qrPreview = view.sheet?.einvoice?.qr?.dataUrl

  const issuerChanged = Boolean(view.issuerStale)
  const isAdmin = can('users.manage')

  return (
    <form
      className="grid gap-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      {server && (
        <div ref={alertRef} tabIndex={-1} role="alert" className="flex flex-wrap items-start gap-3 rounded-xl border border-bad bg-bad-d px-4 py-3 text-[13.5px] text-bad outline-none">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p className="min-w-0 flex-1 break-words">
            <b>Nothing was saved.</b> {server.text}
          </p>
          {server.status === 409 && !server.boxes.number && (
            <Button size="sm" variant="secondary" className="h-11 sm:h-9" onClick={onReload}>Open the invoice again</Button>
          )}
        </div>
      )}

      {view.state === 'file' && (
        <p className="rounded-xl border border-line bg-s2 px-4 py-3 text-[13.5px]">
          You uploaded an invoice file with this dispatch. The file stays attached. Its number and date are filled in below; making the invoice here puts it in the tax-invoice format.
        </p>
      )}

      <Section title="Who it is from and to">
        <div className="grid gap-4 md:grid-cols-3">
          <PartyBlock title="From (you)" p={view.issuer} />
          <PartyBlock title="Billed to" p={view.billedTo} />
          <PartyBlock title="Shipped to" p={view.shippedTo} />
        </div>
        <p className="mt-3 text-xs text-dim">
          {isAdmin ? (
            <>Your own details come from your profile: <Link to="/portal/profile" className="font-bold text-accent hover:underline">change them on the Profile page</Link>. The GSTIN, PAN and state are saved by the company.</>
          ) : (
            <>Your own details come from your profile. Your business administrator can change them on the Profile page; the GSTIN, PAN and state are saved by the company.</>
          )}
        </p>
        {made && (
          <div className="mt-3">
            {issuerChanged && (
              <p className="mb-2 flex items-start gap-2 text-[13px] font-semibold text-warn">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                Your GSTIN or state on the company's record is not the one this invoice was made with. It cannot be saved until you use your current details.
              </p>
            )}
            <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-[13.5px] font-bold">
              <input type="checkbox" className="h-4 w-4 cursor-pointer accent-[var(--accent)]" checked={refresh} onChange={(e) => setRefresh(e.target.checked)} />
              Use my current details on this invoice
            </label>
            <p className="text-xs text-dim">Your name, address, phones, GSTIN, CIN and Udyam number are read again from your profile when you save.</p>
          </div>
        )}
      </Section>

      <Section title="The invoice">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Invoice number" htmlFor={idOf('number')} error={said('number')} hint="Each number can be used once.">
            <Input id={idOf('number')} value={f.number} maxLength={32} autoComplete="off" onBlur={touch('number')} onChange={(e) => { set({ number: e.target.value }); clearServer('number') }} aria-invalid={said('number') ? true : undefined} />
          </Field>
          <Field label="Invoice date" htmlFor={idOf('date')} error={said('date')}>
            <Input id={idOf('date')} type="date" value={f.date} max={today} onBlur={touch('date')} onChange={(e) => { set({ date: e.target.value }); clearServer('date') }} aria-invalid={said('date') ? true : undefined} />
          </Field>
          <Field label="Time" htmlFor={idOf('time')} error={said('time')}>
            <Input id={idOf('time')} type="time" value={f.time} onBlur={touch('time')} onChange={(e) => { set({ time: e.target.value }); clearServer('time') }} aria-invalid={said('time') ? true : undefined} />
          </Field>
          <Field label="Order number" htmlFor={idOf('orderNo')}>
            <Input id={idOf('orderNo')} value={f.orderNo} maxLength={60} onChange={(e) => set({ orderNo: e.target.value })} />
          </Field>
          <Field label="Order date" htmlFor={idOf('orderDate')}>
            <Input id={idOf('orderDate')} type="date" value={f.orderDate} onChange={(e) => set({ orderDate: e.target.value })} />
          </Field>
          <Field label="Reverse charge">
            <Segmented<'Y' | 'N'>
              label="Reverse charge"
              // 36 px high at every width (the shared strip is 32 px from 640 px up): a tablet is touched.
              className="[&>button]:!h-9"
              value={f.reverseCharge}
              onChange={(v) => set({ reverseCharge: v })}
              options={[{ value: 'N', label: 'No' }, { value: 'Y', label: 'Yes' }]}
            />
          </Field>
        </div>
      </Section>

      <Section title="Transport" hint="The courier and the tracking number of the dispatch are filled in. Change them if the invoice should say something else.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Field label="Transport" htmlFor={idOf('transport')}>
            <Input id={idOf('transport')} value={f.transport.name} maxLength={80} onChange={(e) => setTransport({ name: e.target.value })} />
          </Field>
          <Field label="Vehicle number" htmlFor={idOf('vehicle')}>
            <Input id={idOf('vehicle')} value={f.transport.vehicleNo} maxLength={30} onChange={(e) => setTransport({ vehicleNo: e.target.value })} />
          </Field>
          <Field label="Station (where it goes)" htmlFor={idOf('station')}>
            <Input id={idOf('station')} value={f.transport.station} maxLength={80} onChange={(e) => setTransport({ station: e.target.value })} />
          </Field>
          <Field label="GR/RR number" htmlFor={idOf('grrr')}>
            <Input id={idOf('grrr')} value={f.transport.grRrNo} maxLength={60} onChange={(e) => setTransport({ grRrNo: e.target.value })} />
          </Field>
          <Field label="GR/RR date" htmlFor={idOf('grrrdate')}>
            <Input id={idOf('grrrdate')} type="date" value={f.transport.grRrDate} onChange={(e) => setTransport({ grRrDate: e.target.value })} />
          </Field>
          <Field label="E-way bill number" htmlFor={idOf('ewayBillNo')} error={said('ewayBillNo')}>
            <Input
              id={idOf('ewayBillNo')}
              inputMode="numeric"
              value={f.transport.ewayBillNo}
              maxLength={12}
              onBlur={touch('ewayBillNo')}
              onChange={(e) => { setTransport({ ewayBillNo: e.target.value.replace(/\D/g, '') }); clearServer('ewayBillNo') }}
              aria-invalid={said('ewayBillNo') ? true : undefined}
            />
          </Field>
        </div>
      </Section>

      <Section title="Items" hint="The items and their quantities are the ones you dispatched. Check the HSN code, BOX, price and GST % of each. If the price or the GST is not the one on the order, say why.">
        <div className="grid gap-3">
          {f.lines.map((l) => {
            const wrong = differs(l)
            return (
              <fieldset key={l.lineId} className="min-w-0 rounded-xl border border-line p-3 md:p-4">
                <legend className="max-w-full break-words px-1 text-[13.5px] font-bold">{l.name}</legend>
                <p className="mb-3 text-xs text-dim">
                  <b className="text-fg">{l.qty} {l.unit}</b> dispatched. On the order: {money(l.orderPrice)} a {l.unit}, GST {l.orderGstRate}%.
                </p>
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Field label="HSN code" htmlFor={idOf(lineKey(l.lineId, 'hsn'))} error={said(lineKey(l.lineId, 'hsn'))}>
                    <Input id={idOf(lineKey(l.lineId, 'hsn'))} inputMode="numeric" value={l.hsn} maxLength={8} onBlur={touch(lineKey(l.lineId, 'hsn'))} onChange={(e) => setLine(l.lineId, { hsn: e.target.value.replace(/\D/g, '') })} aria-invalid={said(lineKey(l.lineId, 'hsn')) ? true : undefined} />
                  </Field>
                  <Field label="BOX" htmlFor={idOf(lineKey(l.lineId, 'box'))} error={said(lineKey(l.lineId, 'box'))}>
                    <Input id={idOf(lineKey(l.lineId, 'box'))} value={l.box} maxLength={20} onBlur={touch(lineKey(l.lineId, 'box'))} onChange={(e) => setLine(l.lineId, { box: e.target.value })} aria-invalid={said(lineKey(l.lineId, 'box')) ? true : undefined} />
                  </Field>
                  <Field label="Price (₹)" htmlFor={idOf(lineKey(l.lineId, 'price'))} error={said(lineKey(l.lineId, 'price'))}>
                    <Input id={idOf(lineKey(l.lineId, 'price'))} inputMode="decimal" value={l.price} onBlur={touch(lineKey(l.lineId, 'price'))} onChange={(e) => setLine(l.lineId, { price: rupeeInput(e.target.value) })} aria-invalid={said(lineKey(l.lineId, 'price')) ? true : undefined} />
                  </Field>
                  <Field label="GST %" htmlFor={idOf(lineKey(l.lineId, 'gst'))} error={said(lineKey(l.lineId, 'gst'))}>
                    <Input id={idOf(lineKey(l.lineId, 'gst'))} inputMode="decimal" value={l.gst} onBlur={touch(lineKey(l.lineId, 'gst'))} onChange={(e) => setLine(l.lineId, { gst: rupeeInput(e.target.value) })} aria-invalid={said(lineKey(l.lineId, 'gst')) ? true : undefined} />
                  </Field>
                </div>
                {wrong && (
                  <Field className="mt-3" label="Why is this different from the order?" htmlFor={idOf(lineKey(l.lineId, 'why'))} error={said(lineKey(l.lineId, 'why'))}>
                    <Input
                      id={idOf(lineKey(l.lineId, 'why'))}
                      value={l.why}
                      maxLength={200}
                      onBlur={touch(lineKey(l.lineId, 'why'))}
                      onChange={(e) => { setLine(l.lineId, { why: e.target.value }); clearServer(lineKey(l.lineId, 'why')) }}
                      aria-invalid={said(lineKey(l.lineId, 'why')) ? true : undefined}
                    />
                  </Field>
                )}
              </fieldset>
            )
          })}
        </div>
      </Section>

      <Panel>
        <button
          type="button"
          className="flex min-h-10 w-full items-center gap-2 rounded-lg text-left text-[15px] font-extrabold outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
          aria-expanded={irnOpen}
          aria-controls={irnPanel}
          onClick={() => setIrnOpen((o) => !o)}
        >
          <ChevronDown className={cn('h-4 w-4 shrink-0 transition', irnOpen && 'rotate-180')} aria-hidden />
          I have an IRN
        </button>
        <div id={irnPanel} hidden={!irnOpen} className="mt-3 grid gap-3">
          <p className="text-[13px] text-dim">Fill this only if you have already made the e-invoice on the government portal. Nothing is printed here that you did not type or upload.</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="IRN" htmlFor={idOf('irn')} error={said('irn')} className="sm:col-span-2 lg:col-span-3">
              <Input id={idOf('irn')} value={f.irn} maxLength={64} autoComplete="off" spellCheck={false} onBlur={touch('irn')} onChange={(e) => set({ irn: e.target.value.replace(/\s/g, '') })} aria-invalid={said('irn') ? true : undefined} />
            </Field>
            <Field label="Ack. no." htmlFor={idOf('ackNo')} error={said('ackNo')}>
              <Input id={idOf('ackNo')} value={f.ackNo} maxLength={30} onBlur={touch('ackNo')} onChange={(e) => set({ ackNo: e.target.value })} aria-invalid={said('ackNo') ? true : undefined} />
            </Field>
            <Field label="Ack. date" htmlFor={idOf('ackDate')} error={said('ackDate')}>
              <Input id={idOf('ackDate')} type="date" value={f.ackDate} max={today} onBlur={touch('ackDate')} onChange={(e) => set({ ackDate: e.target.value })} aria-invalid={said('ackDate') ? true : undefined} />
            </Field>
          </div>
          <div>
            <p className="mb-1.5 text-xs font-bold text-dim">QR code picture</p>
            <div className="flex flex-wrap items-center gap-3">
              {f.qr && !f.qr.name && qrPreview && <img src={qrPreview} alt="The QR code saved on this invoice" className="h-16 w-16 rounded-lg border border-line bg-white object-contain p-1" />}
              {f.qr ? (
                <span className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-s2 px-2.5 py-1 text-xs">
                  <ImagePlus className="h-3.5 w-3.5" aria-hidden /> {f.qr.name || 'A QR picture is saved on this invoice'}
                  <button type="button" aria-label="Remove the QR picture" className="grid h-9 w-9 place-items-center rounded-lg hover:bg-hover" onClick={() => set({ qr: null })}>
                    <X className="h-3.5 w-3.5" aria-hidden />
                  </button>
                </span>
              ) : null}
              <Button size="sm" variant="secondary" className="sm:h-9" loading={uploading} onClick={() => qrFile.current?.click()}>
                <ImagePlus className="h-4 w-4" aria-hidden /> {f.qr ? 'Use another picture' : 'Upload the QR picture'}
              </Button>
              <input ref={qrFile} type="file" accept="image/png,image/jpeg" className="sr-only" tabIndex={-1} aria-label="QR code picture file" onChange={(e) => void pickQr(e.target.files?.[0])} />
            </div>
            <p className={cn('mt-1 text-xs', qrError ? 'font-semibold text-bad' : 'text-faint')} role={qrError ? 'alert' : undefined}>
              {qrError || `A PNG or JPG picture of up to ${mb(QR_MAX_BYTES)}.`}
            </p>
          </div>
        </div>
      </Panel>

      <Section title="Printed at the bottom" hint="These are filled in from your profile. Change them here for this invoice only; to change them for every invoice, use the Profile page.">
        <div className="grid gap-3">
          <Field label="Bank line" htmlFor={idOf('bankLine')} hint="The bank name, account number and IFSC as you want them printed. The company tells its staff when this changes.">
            <Textarea id={idOf('bankLine')} rows={2} maxLength={200} value={f.bankLine} onChange={(e) => set({ bankLine: e.target.value })} />
          </Field>
          <Field label="Terms and conditions" htmlFor={idOf('terms')}>
            <Textarea id={idOf('terms')} rows={3} maxLength={1000} value={f.terms} onChange={(e) => set({ terms: e.target.value })} />
          </Field>
          <Field label="Jurisdiction (city or state)" htmlFor={idOf('jurisdiction')}>
            <Input id={idOf('jurisdiction')} maxLength={80} value={f.jurisdiction} onChange={(e) => set({ jurisdiction: e.target.value })} />
          </Field>
        </div>
      </Section>

      <Panel title="What it comes to">
        <Switch checked={f.roundOff} onChange={(v) => set({ roundOff: v })} label="Round the total to the rupee" />
        {totals ? (
          <dl className="mt-3 max-w-md space-y-1.5 text-[13.5px]" aria-label="Preview of the totals">
            <Row k="Taxable value" v={totals.taxable} />
            {interState ? <Row k="IGST" v={totals.igst} /> : <><Row k="CGST" v={totals.cgst} /><Row k="SGST" v={totals.sgst} /></>}
            {f.roundOff && <Row k="Rounded off" v={totals.roundOff} signed />}
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums" data-testid="preview-total">{money(totals.grandTotal)}</dd>
            </div>
          </dl>
        ) : (
          <p className="mt-3 text-[13px] text-dim">The kind of tax (IGST or CGST and SGST) comes from the two GSTINs; the amounts are worked out when you save.</p>
        )}
        <p className="mt-3 text-xs text-dim">This is a preview. The server works the invoice out again when you save it, and the page then shows the invoice it made.</p>
      </Panel>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" className="h-11 sm:h-10" loading={save.isPending} disabled={made && !dirty}>{made ? 'Save changes' : 'Make the invoice'}</Button>
        <Button variant="ghost" className="h-11 sm:h-10" onClick={onCancel} disabled={save.isPending}>Cancel</Button>
        {made && !dirty && <span className="text-xs text-dim">Nothing has been changed yet.</span>}
        {!made && Object.keys(problems).length > 0 && tried && <span className="text-xs font-semibold text-bad" role="status">Some boxes need a change: they are marked above.</span>}
      </div>
    </form>
  )
}

/** A line of the preview: rupees with the Indian grouping; a round-off carries its sign. */
function Row({ k, v, signed }: { k: string; v: number; signed?: boolean }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-dim">{k}</dt>
      <dd className="tabular-nums">{signed && v > 0 ? '+' : ''}{money(v)}</dd>
    </div>
  )
}

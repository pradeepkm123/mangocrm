import { useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileText, FileUp, Paperclip, Truck, X } from 'lucide-react'
import { api, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { Badge, Panel } from '@/components/ui/misc'
import { SerialTextarea, sameCode } from '@/features/billing/product/scan'
import { money, serialsOf } from './ui'

/**
 * How the goods are coming (docs/VENDOR_SCM_PLAN.md, phase 3): one row per dispatch, and the next
 * one with its transport, what is in it (quantity and serial numbers per line, typed, scanned with
 * a barcode scanner or read from a file) and the vendor's invoice (number, date, amount, the file).
 * The server refuses a serial or an invoice number that is already taken.
 */
export type ShipmentLine = { lineId: string; name: string; unit: string; qty: number; serials: { serial: string; status: string }[] }
export type ShipmentInvoice = { id: string; number: string; date: string | null; amount: number | null; billed: boolean; files: { id: string; name: string; mime: string; url: string }[] }
export type Shipment = { id: string; carrier: string; trackingNo: string; dispatchedOn: string | null; expectedOn: string | null; note: string; at: string; byName: string; lines: ShipmentLine[]; invoice: ShipmentInvoice | null }
/** barcode: the company's barcode of the item's product (a vendor cannot search the company's products). */
type Item = { id: string; name: string; unit: string; qty: number; received: number; dispatched?: number; barcode?: string }
type Order = { id: string; number: string; status: string; vendorState: string; shipments: Shipment[]; items: Item[] }

const ymd = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10)
/** How many serials in the text are typed more than once. */
const repeats = (text: string) => text.split(/[\s,;]+/).filter(Boolean).length - serialsOf(text).length
const STILL_OPEN = ['open', 'partly_received']
type Draft = { carrier: string; trackingNo: string; dispatchedOn: string; expectedOn: string; note: string; lines: Record<string, { qty: string; serials: string }>; invoiceNo: string; invoiceDate: string; invoiceAmount: string; file: { id: string; name: string } | null }

/** The serials and invoice of one dispatch, as both sides see them. */
export function ShipmentDocs({ s }: { s: Shipment }) {
  const [open, setOpen] = useState(false)
  if (!s.lines.length && !s.invoice) return null
  const units = s.lines.reduce((a, l) => a + l.serials.length, 0)
  return (
    <div className="mt-1.5 text-xs text-dim">
      {s.lines.length > 0 && (
        <p>
          {s.lines.map((l) => `${l.name} × ${l.qty}`).join(' · ')}
          {units > 0 && (
            <button type="button" className="ml-1.5 font-bold text-accent hover:underline" onClick={() => setOpen(!open)}>
              {open ? 'Hide' : 'Show'} {units} serial{units === 1 ? '' : 's'}
            </button>
          )}
        </p>
      )}
      {open && (
        <div className="mt-1 grid gap-1">
          {s.lines.filter((l) => l.serials.length).map((l) => (
            <p key={l.lineId} className="break-words font-mono text-[11px]">
              <b className="font-sans">{l.name}:</b> {l.serials.map((x) => x.serial).join(', ')}
            </p>
          ))}
        </div>
      )}
      {s.invoice && (
        <p className="mt-0.5 flex flex-wrap items-center gap-1.5">
          <FileText className="h-3.5 w-3.5" aria-hidden /> Invoice <b className="text-ink">{s.invoice.number}</b>
          {s.invoice.date && <span>{fmtDate(s.invoice.date)}</span>}
          {s.invoice.amount != null && <span className="tabular-nums">{money(s.invoice.amount)}</span>}
          {s.invoice.billed && <Badge tone="ok">Billed</Badge>}
          {s.invoice.files.map((f) => (
            <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-accent hover:underline">
              <Paperclip className="h-3.5 w-3.5" /> {f.name}
            </a>
          ))}
        </p>
      )}
    </div>
  )
}

export function OrderDispatches<T extends Order>({ o, onFail, onDone }: { o: T; onFail: (e: unknown) => void; onDone: (msg: string) => (r: T) => void }) {
  const left = (i: Item) => Math.max(0, Math.round((i.qty - (i.dispatched || 0)) * 1000) / 1000)
  const open = o.items.filter((i) => left(i) > 0)
  const blank = (): Draft => ({ carrier: '', trackingNo: '', dispatchedOn: ymd(), expectedOn: '', note: '', lines: {}, invoiceNo: '', invoiceDate: ymd(), invoiceAmount: '', file: null })
  const [f, setF] = useState<Draft | null>(null)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const canDispatch = STILL_OPEN.includes(o.status) && (o.vendorState === 'accepted' || o.vendorState === 'dispatched') && o.shipments.length < 50
  const send = useMutation({
    mutationFn: (v: Draft) => {
      const lines = Object.entries(v.lines)
        .map(([lineId, l]) => ({ lineId, qty: Number(l.qty), serials: serialsOf(l.serials) }))
        .filter((l) => l.qty > 0)
        .map((l) => ({ ...l, serials: l.serials.length ? l.serials : undefined }))
      return post<T>(`/portal/vendor/orders/${o.id}/dispatch`, {
        carrier: v.carrier.trim(), trackingNo: v.trackingNo.trim() || undefined, dispatchedOn: v.dispatchedOn || undefined, expectedOn: v.expectedOn || undefined, note: v.note.trim() || undefined,
        lines: lines.length ? lines : undefined,
        invoiceNo: v.invoiceNo.trim() || undefined, invoiceDate: v.invoiceNo.trim() && v.invoiceDate ? v.invoiceDate : undefined,
        invoiceAmount: v.invoiceNo.trim() && v.invoiceAmount ? Number(v.invoiceAmount) : undefined, fileIds: v.file ? [v.file.id] : undefined,
      })
    },
    onSuccess: (r) => { setF(null); onDone(`${o.number} marked dispatched`)(r) },
    onError: onFail,
  })
  /** A product's barcode scanned into a serial box: the order's own items say which (no lookup needed). */
  const barcodeOf = async (code: string) => {
    const i = o.items.find((x) => sameCode(x.barcode, code))
    return i ? { id: i.id, name: i.name, barcode: i.barcode } : null
  }
  const setLine = (id: string, patch: Partial<{ qty: string; serials: string }>) => f && setF({ ...f, lines: { ...f.lines, [id]: { qty: f.lines[id]?.qty ?? '', serials: f.lines[id]?.serials ?? '', ...patch } } })
  const fromFile = async (id: string, file: File | undefined) => {
    if (!file) return
    if (file.size > 2_000_000) return toast.error('Use a list file under 2 MB')
    const text = await file.text()
    // A CSV or text list: the first column of each row.
    const found = serialsOf(text.split(/\r?\n/).map((row) => row.split(/[,;\t]/)[0]).join('\n')).filter((s) => !/^SERIAL/i.test(s))
    setLine(id, { serials: found.join('\n'), qty: String(found.length) })
    toast.success(`${found.length} serial number${found.length === 1 ? '' : 's'} read from ${file.name}`)
  }
  const upload = async (file: File | undefined) => {
    if (!file || !f) return
    const fd = new FormData()
    fd.append('file', file)
    setUploading(true)
    try {
      const r = await api<{ data: { id: string; name: string } }>('/portal/vendor/files', { form: fd })
      setF({ ...f, file: { id: r.data.id, name: r.data.name } })
    } catch (e) {
      onFail(e)
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }
  const bad = f ? open.find((i) => {
    const l = f.lines[i.id]
    const n = Number(l?.qty || 0)
    const s = serialsOf(l?.serials || '').length
    return n > left(i) || (s > 0 && s !== n)
  }) : undefined
  return (
    <Panel
      title="Dispatches"
      actions={canDispatch && !f ? <Button size="sm" variant="secondary" onClick={() => setF(blank())}><Truck className="h-4 w-4" /> {o.shipments.length ? 'Add a dispatch' : 'Mark dispatched'}</Button> : undefined}
    >
      {o.shipments.length ? (
        <ul className="divide-y divide-line">
          {o.shipments.map((s) => (
            <li key={s.id} className="flex gap-2 py-2.5 text-[13.5px]">
              <Truck className="mt-0.5 h-4 w-4 shrink-0 text-faint" aria-hidden />
              <span className="min-w-0 flex-1">
                <b>{s.carrier}</b>{s.trackingNo && <> · tracking <b className="tabular-nums">{s.trackingNo}</b></>}
                <span className="block text-xs text-dim">
                  {[s.dispatchedOn && `Dispatched ${fmtDate(s.dispatchedOn)}`, s.expectedOn && `expected ${fmtDate(s.expectedOn)}`, s.byName && `by ${s.byName}`].filter(Boolean).join(' · ')}{s.note ? ` · ${s.note}` : ''}
                </span>
                <ShipmentDocs s={s} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-dim">{o.vendorState === 'sent' && o.status === 'open' ? 'Accept the order first, then mark it dispatched here.' : 'Nothing dispatched on this order yet.'}</p>
      )}
      {f && (
        <form className="mt-3 grid gap-3" onSubmit={(e) => { e.preventDefault(); send.mutate(f) }}>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Transport or courier"><Input value={f.carrier} onChange={(e) => setF({ ...f, carrier: e.target.value })} minLength={2} maxLength={80} required autoFocus /></Field>
            <Field label="Tracking or LR no. (optional)"><Input value={f.trackingNo} onChange={(e) => setF({ ...f, trackingNo: e.target.value })} maxLength={80} /></Field>
            <Field label="Dispatched on"><Input type="date" value={f.dispatchedOn} max={ymd()} onChange={(e) => setF({ ...f, dispatchedOn: e.target.value })} /></Field>
            <Field label="Expected delivery (optional)"><Input type="date" value={f.expectedOn} min={f.dispatchedOn || undefined} onChange={(e) => setF({ ...f, expectedOn: e.target.value })} /></Field>
            <Field label="Note (optional)" className="sm:col-span-2"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={300} /></Field>
          </div>

          {open.length > 0 && (
            <fieldset className="rounded-xl border border-line p-3">
              <legend className="px-1 text-xs font-bold text-dim">What is in it (optional)</legend>
              <p className="mb-2 text-xs text-dim">The quantity of each item, and its serial numbers if it has them: one per line, scanned with a barcode scanner, pasted from a sheet, or read from a .csv or .txt file.</p>
              <div className="grid gap-3">
                {open.map((i) => {
                  const l = f.lines[i.id] || { qty: '', serials: '' }
                  const n = serialsOf(l.serials).length
                  const q = Number(l.qty || 0)
                  return (
                    <div key={i.id} className="grid gap-2 sm:grid-cols-[1fr_7rem]">
                      <div>
                        <p className="text-[13px] font-bold">{i.name}</p>
                        <p className="text-xs text-faint">{left(i)} {i.unit} left to send of {i.qty}</p>
                      </div>
                      <Field label="Quantity">
                        <Input inputMode="decimal" value={l.qty} onChange={(e) => setLine(i.id, { qty: e.target.value.replace(/[^0-9.]/g, '') })} aria-invalid={q > left(i) || undefined} />
                      </Field>
                      <Field
                        className="sm:col-span-2"
                        label={`Serial numbers${n ? ` (${n}${q ? ` of ${q}` : ''})` : ''}`}
                        error={n > 0 && q > 0 && n !== q ? `${q} units need ${q} serial numbers` : q > left(i) ? `Up to ${left(i)}` : undefined}
                      >
                        <div className="grid gap-1.5">
                          <SerialTextarea
                            rows={2}
                            value={l.serials}
                            placeholder="Scan or paste, one per line"
                            className="font-mono text-[12px]"
                            lookup={barcodeOf}
                            // The quantity follows the serials while it was empty or matched them.
                            onValue={(v) => setLine(i.id, { serials: v, ...(l.qty === '' || q === n ? { qty: String(serialsOf(v).length || '') } : {}) })}
                          />
                          {repeats(l.serials) > 0 && <p className="text-xs text-warn">{repeats(l.serials)} repeated serial number{repeats(l.serials) === 1 ? '' : 's'} counted once</p>}
                          <label className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-bold text-accent hover:underline">
                            <FileUp className="h-3.5 w-3.5" /> Read from a file
                            <input type="file" accept=".csv,.txt,text/csv,text/plain" className="sr-only" onChange={(e) => fromFile(i.id, e.target.files?.[0])} />
                          </label>
                        </div>
                      </Field>
                    </div>
                  )
                })}
              </div>
            </fieldset>
          )}

          <fieldset className="grid gap-2 rounded-xl border border-line p-3 sm:grid-cols-3">
            <legend className="px-1 text-xs font-bold text-dim">Your invoice (optional)</legend>
            <Field label="Invoice no."><Input value={f.invoiceNo} onChange={(e) => setF({ ...f, invoiceNo: e.target.value })} maxLength={60} /></Field>
            <Field label="Invoice date"><Input type="date" value={f.invoiceDate} max={ymd()} onChange={(e) => setF({ ...f, invoiceDate: e.target.value })} disabled={!f.invoiceNo.trim()} /></Field>
            <Field label="Amount with GST (₹)"><Input inputMode="decimal" value={f.invoiceAmount} onChange={(e) => setF({ ...f, invoiceAmount: e.target.value.replace(/[^0-9.]/g, '') })} disabled={!f.invoiceNo.trim()} /></Field>
            <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
              {f.file ? (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-s2 px-2 py-1 text-xs">
                  <Paperclip className="h-3.5 w-3.5" /> {f.file.name}
                  <button type="button" aria-label="Remove the file" onClick={() => setF({ ...f, file: null })}><X className="h-3.5 w-3.5" /></button>
                </span>
              ) : (
                <Button size="sm" variant="secondary" loading={uploading} disabled={!f.invoiceNo.trim()} onClick={() => fileRef.current?.click()}>
                  <Paperclip className="h-4 w-4" /> Attach the invoice (PDF or photo)
                </Button>
              )}
              <input ref={fileRef} type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="sr-only" onChange={(e) => upload(e.target.files?.[0])} />
            </div>
          </fieldset>

          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={f.carrier.trim().length < 2 || !!bad || uploading} loading={send.isPending}>Save dispatch</Button>
            <Button size="sm" variant="ghost" onClick={() => setF(null)}>Cancel</Button>
          </div>
        </form>
      )}
    </Panel>
  )
}

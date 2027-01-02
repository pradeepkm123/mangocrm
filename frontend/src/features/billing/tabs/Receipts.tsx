import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Link } from 'react-router-dom'
import { Camera, ClipboardCheck, FileUp, ImagePlus, PackageCheck, PackageOpen, PackageX, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { uploadPhoto } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import type { Shipment } from '@/features/portal/dispatch'
import { errMsg } from '../../shared'
import { refreshBilling } from '../kit'
import { xlsxToCsv } from '../xlsx'
import { useSerialGuard, type KnownSerials } from '../product/scan'
import { SerialCheck } from './ReceiveCheck'
import { clearDraft, compareSerials, loadDraft, scanTokens, useDraftSaver, usePressOnce } from './serialCompare'
import { ReportToVendor, UnitsBrowser } from './ReceiptUnits'

/**
 * Goods receipts with serial numbers and inspection (backend procure/inspect.js; VENDOR_SCM_PLAN
 * phase 4). Receiving: the serials that arrived are scanned (a handheld scanner types one per line),
 * typed, pasted, read from a CSV, Excel or text file, or read by the phone's camera where the browser
 * can, and compared with the vendor's dispatch list. With inspection nothing goes into stock until
 * each unit passes; damaged units go to quarantine with the reason and photos.
 */

export type FileLink = { id: string; name: string; mime: string; url: string }
type Result = 'pending' | 'passed' | 'damaged'
type RowItem = { lineId: string; productId: string | null; name: string; qty: number; batch: string; serialCount: number; passed: number | null; damaged: number | null }
type ReceiptRow = {
  id: string; number: string; orderId: string; orderNumber: string; vendor: string; receivedAt: string; receivedByName: string; challanNo: string; note: string
  inspection: boolean; state: 'inspecting' | 'done'; inspectedAt: string | null; inspectedByName: string
  qty: number; passed: number | null; damaged: number | null; pending: number; missing: number; unexpected: number; items: RowItem[]
}
type Unit = { serial: string; status: string | null; result: Result | null; reason: string; files: FileLink[]; at: string | null; byName: string; withUs: boolean; notListed: boolean }
/** A claim raised on a receipt (backend procure/claims.js): what of it is claimed already. */
export type ClaimKind = 'shortage' | 'damage'
type ReceiptClaim = { id: string; number: string; kind: ClaimKind; state: string; lines: { lineId: string; qty: number; serials: string[] }[] }
type Receipt = Omit<ReceiptRow, 'items'> & {
  shipmentId: string | null; missingSerials: string[]; unexpectedSerials: string[]
  // The whole receipt against the vendor's list and inspection (its own lists carry only a page of each).
  check: { serials: number; correct: number; wrong: number; missing: number; waiting: number; waitingWrong: number; passed: number; damaged: number }
  claimId: string | null; claims: ReceiptClaim[]
  dispatch: { lineId: string; name: string; qty: number; serialCount: number }[]
  missingByLine: { lineId: string; name: string; serials: string[] }[]
  inspections: { at: string; byName: string; passed: number; damaged: number; note: string }[]
  items: (RowItem & { reason: string; files: FileLink[]; units: Unit[] })[]
}
type ReceiptPage = { items: ReceiptRow[]; total: number; page: number; limit: number; waiting: number }

/** Serials as the server matches them: capitals, no spaces; one per line (or comma, semicolon, tab). */
export const scanList = (text: string) => text.split(/[\r\n,;\t]+/).map((s) => s.trim().toUpperCase().replace(/\s+/g, '')).filter(Boolean)
const unique = (xs: string[]) => [...new Set(xs)]
export const few = (xs: string[], n = 8) => `${xs.slice(0, n).join(', ')}${xs.length > n ? ` and ${xs.length - n} more` : ''}`
export const num = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** The first column of a CSV, Excel (.xlsx) or text file, without a "Serial" heading. */
async function readList(file: File) {
  const text = /\.xlsx$/i.test(file.name) ? await xlsxToCsv(file) : await file.text()
  return scanList(text.split(/\r?\n/).map((row) => row.split(/[,;\t]/)[0].replace(/^"|"$/g, '')).join('\n')).filter((s) => !/^SERIAL/.test(s))
}

// ------------------------------------------------------------------ camera scanning

type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> }
const detectorClass = () => (window as unknown as { BarcodeDetector?: new () => Detector }).BarcodeDetector
/** The browser reads barcodes from the camera itself (Chrome on Android, for one): no app to install. */
export const cameraScans = () => typeof window !== 'undefined' && Boolean(detectorClass()) && Boolean(navigator.mediaDevices?.getUserMedia)

/** The back camera, reading each new barcode it sees into the list until stopped. */
export function CameraScan({ onCode, onClose }: { onCode: (code: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const latest = useRef(onCode)
  latest.current = onCode
  const [error, setError] = useState('')
  const [last, setLast] = useState('')
  useEffect(() => {
    let stream: MediaStream | null = null
    let timer = 0
    let stopped = false
    const seen = new Set<string>()
    ;(async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
        if (stopped || !video.current) return
        video.current.srcObject = stream
        await video.current.play()
        const Ctor = detectorClass()
        if (!Ctor) return
        const detector = new Ctor()
        const tick = async () => {
          if (stopped || !video.current) return
          try {
            for (const c of await detector.detect(video.current)) {
              const s = c.rawValue.trim().toUpperCase().replace(/\s+/g, '')
              if (s && !seen.has(s)) { seen.add(s); setLast(s); latest.current(s) }
            }
          } catch {
            // a frame it could not read: the next one is tried
          }
          timer = window.setTimeout(tick, 250)
        }
        tick()
      } catch (e) {
        setError(e instanceof Error && e.name === 'NotAllowedError' ? 'Allow the camera for this site to scan with it.' : 'The camera could not be opened.')
      }
    })()
    return () => { stopped = true; window.clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()) }
  }, [])
  return (
    <div className="grid gap-2 rounded-xl border border-line p-2">
      {error ? <p className="text-[12.5px] text-bad">{error}</p> : <video ref={video} className="aspect-video w-full rounded-lg bg-black object-cover" muted playsInline aria-label="Camera" />}
      <div className="flex items-center gap-2 text-[12.5px]">
        <span className="min-w-0 flex-1 truncate text-dim">{last ? <>Read <b className="font-mono text-fg">{last}</b></> : 'Hold a barcode in front of the camera.'}</span>
        <Button size="sm" variant="secondary" onClick={onClose}>Stop</Button>
      </div>
    </div>
  )
}

/**
 * Serial numbers for one line or one decision: scanned, typed, pasted, from a file or the camera.
 * A product's barcode scanned in by mistake is taken back out (product/scan.tsx); `known` are the
 * serials expected here, kept without a lookup.
 */
export function SerialBox({ value, onChange, label, hint, known }: { value: string; onChange: (v: string) => void; label: string; hint?: string; known?: KnownSerials }) {
  const file = useRef<HTMLInputElement>(null)
  const [camera, setCamera] = useState(false)
  const guard = useSerialGuard({ value, onChange, known })
  const latest = useRef(value)
  latest.current = value
  const list = scanList(value)
  const twice = list.length - unique(list).length
  const add = (codes: string[]) => {
    const have = new Set(scanList(latest.current))
    const fresh = codes.filter((c) => !have.has(c))
    if (fresh.length) onChange([latest.current.trim(), ...fresh].filter(Boolean).join('\n'))
  }
  return (
    <div className="grid gap-1.5">
      <Field label={label} hint={twice ? `${twice} typed twice: counted once` : hint}>
        <Textarea value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={guard.onKeyDown} rows={3} className="font-mono text-[12.5px]" placeholder="One per line: scan, type or paste" spellCheck={false} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-dim">{unique(list).length} serial number{unique(list).length === 1 ? '' : 's'}</span>
        <span className="flex-1" />
        <input
          ref={file}
          type="file"
          accept=".csv,.txt,.xlsx,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (!f) return
            try {
              const found = await readList(f)
              if (!found.length) toast.error('No serial numbers in that file: put them in the first column')
              else add(found)
            } catch {
              toast.error('That file could not be read: use CSV, Excel (.xlsx) or a text file')
            }
          }}
        />
        <Button size="sm" variant="ghost" onClick={() => file.current?.click()}><FileUp className="h-4 w-4" /> From a file</Button>
        {cameraScans() && !camera && <Button size="sm" variant="ghost" onClick={() => setCamera(true)}><Camera className="h-4 w-4" /> Camera</Button>}
      </div>
      {camera && <CameraScan onCode={(c) => void guard.check(c).then((barcode) => barcode || add([c]))} onClose={() => setCamera(false)} />}
    </div>
  )
}

// ------------------------------------------------------------------ receiving

/** `notComing`: of what is missing, what is closed with the vendor as not coming; `toCome`: what is still expected (backend orderView). */
export type ReceiveOrder = { id: string; number: string; items: { id: string; name: string; unit?: string; qty: number; received: number; notComing?: number; toCome?: number }[]; shipments: Shipment[] }

/** The serial numbers typed in a box, without the ones in `gone`. */
const without = (text: string, gone: Set<string>) => text.split(/\r?\n/).filter((l) => !scanList(l).some((s) => gone.has(s))).join('\n')

/**
 * What arrived on an order: the quantity per line, optionally its serials and batch, the vendor's
 * dispatch it came with (the serials are compared with its list, with the counts as filters), and
 * whether it is inspected first. Goods closed as not coming are not counted as to come, yet can be entered
 * here: they may arrive after all. What is typed is kept on this device until it is received, so a big
 * delivery can be scanned in several sittings; a sitting can say more is still to come.
 */
export function ReceiveForm({ order, onDone }: { order: ReceiveOrder; onDone: (msg: string) => void }) {
  const toCome = useMemo(() => order.items.filter((i) => i.received < i.qty), [order.items])
  const withList = order.shipments.filter((s) => s.lines.some((l) => l.serials.length))
  const [draft] = useState(() => loadDraft(order.id))
  const [shipmentId, setShipmentId] = useState(draft?.shipmentId && order.shipments.some((s) => s.id === draft.shipmentId) ? draft.shipmentId : '')
  const [qty, setQty] = useState<Record<string, string>>(draft?.qty ?? {})
  const [serials, setSerials] = useState<Record<string, string>>(draft?.serials ?? {})
  const [batch, setBatch] = useState<Record<string, string>>(draft?.batch ?? {})
  const [open, setOpen] = useState<Record<string, boolean>>(draft?.open ?? {})
  // With the vendor's serial numbers on the dispatch, inspecting first is the safe way to bring them in.
  const [inspection, setInspection] = useState(draft?.inspection ?? withList.length > 0)
  const [more, setMore] = useState(draft?.more ?? false)
  const [challanNo, setChallanNo] = useState(draft?.challanNo ?? '')
  const [kept, setKept] = useState(Boolean(draft))
  useDraftSaver(order.id, { shipmentId, qty, serials, batch, open, inspection, more, challanNo }, kept)
  const ship = order.shipments.find((s) => s.id === shipmentId)
  // `left`: the most the order takes; `rest`: what is still expected of it, less what is closed as not coming.
  const lines = toCome.map((i) => { const left = Math.round((i.qty - i.received) * 1000) / 1000; return { i, left, rest: i.toCome ?? left, closed: i.notComing || 0, list: unique(scanList(serials[i.id] || '')), n: Number(qty[i.id] || 0) } })
  // Scanned against the vendor's list: one pass over Sets, whatever the size of the delivery.
  const check = useMemo(
    () => compareSerials(order.shipments, shipmentId, toCome.map((i) => ({ lineId: i.id, name: i.name, tokens: scanTokens(serials[i.id] || '') }))),
    [order.shipments, shipmentId, toCome, serials],
  )
  const listedSet = useMemo(() => new Set(order.shipments.flatMap((s) => s.lines.flatMap((l) => l.serials.map((x) => x.serial.toUpperCase())))), [order.shipments])
  const wrong = lines.filter((x) => x.list.length > 0 && x.list.length !== x.n)
  const over = lines.filter((x) => x.n > x.left + 1e-9)
  const pick = (id: string) => {
    setShipmentId(id)
    const s = order.shipments.find((x) => x.id === id)
    if (!s) return
    // The dispatch's quantities, and a serial box for each line it listed serials on.
    const q = { ...qty }
    const o = { ...open }
    for (const l of s.lines) {
      const line = lines.find((x) => x.i.id === l.lineId)
      if (!line) continue
      // Not over what was scanned already: the box may be filled before the dispatch is chosen.
      if (!line.list.length) q[l.lineId] = String(Math.min(l.qty, line.left))
      if (l.serials.length) o[l.lineId] = true
    }
    setQty(q)
    setOpen(o)
  }
  const once = usePressOnce()
  const receive = useMutation({
    mutationFn: () => post<{ receipts?: { number: string }[] }>(`/procure/orders/${order.id}/receive`, {
      items: lines.filter((x) => x.n > 0).map((x) => ({ lineId: x.i.id, qty: x.n, serials: x.list.length ? x.list : undefined, batch: batch[x.i.id]?.trim() || undefined })),
      challanNo: challanNo.trim() || undefined,
      inspection: inspection || undefined,
      shipmentId: shipmentId || undefined,
      partial: more && Boolean(shipmentId) ? true : undefined,
    }),
    onSuccess: (r) => { clearDraft(order.id); setKept(false); onDone(`${inspection ? 'Received for inspection' : 'Goods received'}: ${r.receipts?.at(-1)?.number || ''}`) },
    onError: errMsg,
  })
  if (!toCome.length) return null
  const comparing = check.scanned > 0 || (Boolean(ship) && check.counts.missing > 0)
  return (
    <section aria-label="Receive goods" className="grid gap-3 rounded-[18px] border border-card-line p-3">
      <b className="text-[13.5px]">Goods that arrived</b>
      {withList.length > 0 && (
        <Field label="The vendor’s dispatch they came with" hint={ship ? 'Serials it listed that you do not scan are counted missing.' : 'Choose it to check the serials against its list.'}>
          <Select value={shipmentId} onChange={(e) => pick(e.target.value)}>
            <option value="">Not chosen</option>
            {order.shipments.map((s) => (
              <option key={s.id} value={s.id}>
                {[s.carrier, s.trackingNo && `tracking ${s.trackingNo}`, s.dispatchedOn && fmtDate(s.dispatchedOn)].filter(Boolean).join(' · ')}
                {s.lines.length ? ` · ${s.lines.reduce((a, l) => a + l.serials.length, 0)} serials` : ''}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {lines.map(({ i, left, rest, closed, list, n }) => (
        <div key={i.id} className="grid gap-2 border-t border-line pt-2 first:border-0 first:pt-0">
          <div className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-2">
            <span className="text-[13px]">
              {i.name} <span className="text-dim">({rest > 0 ? `${num(rest)} to come` : 'none to come'}{closed > 0 ? `, ${num(closed)} closed as not coming` : ''})</span>
              {!open[i.id] && <button type="button" className="ml-2 text-xs font-semibold text-accent hover:underline" onClick={() => setOpen({ ...open, [i.id]: true })}>Serial numbers</button>}
            </span>
            <Input type="number" min={0} max={left} value={qty[i.id] ?? ''} onChange={(e) => setQty({ ...qty, [i.id]: e.target.value })} aria-label={`Received of ${i.name}`} aria-invalid={n > left + 1e-9 || undefined} />
          </div>
          {n > left + 1e-9 && <p role="alert" className="text-xs font-semibold text-bad">At most {num(left)} can be received</p>}
          {open[i.id] && (
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_140px]">
              <SerialBox
                label={`Serials of ${i.name}`}
                value={serials[i.id] || ''}
                onChange={(v) => {
                  setKept(true)
                  setSerials({ ...serials, [i.id]: v })
                  const c = unique(scanList(v)).length
                  if (c) setQty((q) => ({ ...q, [i.id]: String(c) }))
                }}
                hint={list.length && list.length !== n ? `${n} received but ${list.length} serials: one per unit` : undefined}
                known={(s) => listedSet.has(s.toUpperCase())}
              />
              <Field label="Batch or lot"><Input value={batch[i.id] || ''} onChange={(e) => setBatch({ ...batch, [i.id]: e.target.value })} maxLength={60} /></Field>
            </div>
          )}
        </div>
      ))}
      {lines.some((x) => x.closed > 0) && <p className="-mt-1 text-xs text-dim">Goods closed with the vendor as not coming are not expected. Enter them only if they arrive after all.</p>}
      {comparing && (
        <SerialCheck
          result={check}
          more={more}
          onTakeOut={(gone) => {
            const set = new Set(gone)
            setSerials(Object.fromEntries(Object.entries(serials).map(([k, v]) => [k, without(v, set)])))
            setQty((q) => Object.fromEntries(Object.entries(q).map(([k, v]) => [k, serials[k] ? String(unique(scanList(without(serials[k], set))).length) : v])))
          }}
        />
      )}
      {ship && check.counts.missing > 0 && (
        <div role="radiogroup" aria-label="Is this all that arrived" className="grid gap-1.5 rounded-xl bg-warn/10 px-3 py-2 text-[12.5px]">
          <label className="flex items-start gap-2"><input type="radio" name="all-arrived" className="mt-0.5 accent-[var(--accent)]" checked={!more} onChange={() => setMore(false)} /><span><b>This is all that arrived.</b> The {check.counts.missing.toLocaleString('en-IN')} the vendor listed and you did not scan are counted missing.</span></label>
          <label className="flex items-start gap-2"><input type="radio" name="all-arrived" className="mt-0.5 accent-[var(--accent)]" checked={more} onChange={() => setMore(true)} /><span><b>More is still to be scanned.</b> Save this part now and scan the rest another time: nothing is counted missing yet.</span></label>
        </div>
      )}
      <Input value={challanNo} onChange={(e) => { setKept(true); setChallanNo(e.target.value) }} placeholder="Vendor’s delivery note no. (optional)" aria-label="Vendor’s delivery note number" />
      <Checkbox checked={inspection} onChange={setInspection} label="Inspect before it goes into stock" />
      {inspection && <p className="-mt-1 text-xs text-dim">Nothing goes into stock until it passes. Damaged goods go to quarantine. Inspect it from Goods receipts.</p>}
      {!inspection && check.counts.wrong > 0 && <p className="-mt-1 text-xs text-warn">{check.counts.wrong} serial number{check.counts.wrong === 1 ? ' is' : 's are'} not on the vendor’s list and would go straight into stock. Inspect first to send them back.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          className="w-full sm:w-fit"
          disabled={!lines.some((x) => x.n > 0) || wrong.length > 0 || over.length > 0 || check.received.length > 0}
          loading={receive.isPending}
          onClick={() => once((done) => receive.mutate(undefined, { onSettled: done }))}
        >
          {inspection ? <ClipboardCheck className="h-4 w-4" /> : <PackageCheck className="h-4 w-4" />} {more && shipmentId ? 'Save this part' : inspection ? 'Receive for inspection' : 'Receive into stock'}
        </Button>
        {kept && draft && (
          <button
            type="button"
            className="text-xs font-semibold text-dim hover:text-bad hover:underline"
            onClick={() => { clearDraft(order.id); setKept(false); setSerials({}); setQty({}); setBatch({}); setOpen({}); setChallanNo(''); setShipmentId(''); setMore(false) }}
          >
            Discard what was kept from last time
          </button>
        )}
        {kept && <span className="text-xs text-faint">What you type here is kept on this device until it is received.</span>}
      </div>
    </section>
  )
}

// ------------------------------------------------------------------ the receipts

const STATE: Record<string, [string, Tone]> = { inspecting: ['Being inspected', 'warn'], inspected: ['Inspected', 'ok'], received: ['Received', 'info'] }
const stateOf = (r: Pick<ReceiptRow, 'inspection' | 'state'>) => STATE[r.state === 'inspecting' ? 'inspecting' : r.inspection ? 'inspected' : 'received']

/** Goods receipts: those waiting for inspection first, or all of them. */
export function ReceiptsView({ focus }: { focus: string | null }) {
  const [state, setState] = useState<'inspecting' | 'all'>('inspecting')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(focus)
  useEffect(() => { if (focus) setOpen(focus) }, [focus])
  const q = useQuery({ queryKey: ['procure', 'receipts', state, page], queryFn: () => get<ReceiptPage>(`/procure/receipts${qs({ state: state === 'all' ? undefined : state, page })}`) })
  const d = q.data
  return (
    <Panel
      title="Goods receipts"
      pad={false}
      actions={
        <Segmented
          label="Which receipts"
          value={state}
          onChange={(v) => { setState(v); setPage(1) }}
          options={[{ value: 'inspecting', label: `Waiting for inspection${d?.waiting ? ` (${d.waiting})` : ''}` }, { value: 'all', label: 'All' }]}
        />
      }
    >
      {q.error ? <div className="p-5"><ErrorState error={q.error} onRetry={q.refetch} /></div> : !d ? <div className="p-5"><SkeletonRows rows={4} /></div> : d.items.length ? (
        <>
          <ul className="divide-y divide-line" aria-label="Goods receipts">
            {d.items.map((r) => {
              const [label, tone] = stateOf(r)
              return (
                <li key={r.id}>
                  <button type="button" onClick={() => setOpen(r.id)} className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-hover" aria-label={`Open ${r.number}`}>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <b className="text-[14px]">{r.number}</b>
                        <Badge tone={tone}>{label}</Badge>
                        {r.missing > 0 && <Badge tone="bad">{r.missing} missing</Badge>}
                        {r.unexpected > 0 && <Badge tone="warn">{r.unexpected} not listed</Badge>}
                      </span>
                      <span className="block text-[12.5px] text-dim">
                        {[r.vendor, r.orderNumber, `${fmtDate(r.receivedAt)}${r.receivedByName ? ` by ${r.receivedByName}` : ''}`, r.items.map((i) => `${num(i.qty)} ${i.name}`).join(', ')].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {r.inspection && (
                      <span className="text-right text-[12.5px]">
                        <b className="block tabular-nums">{r.state === 'inspecting' ? `${num(r.pending)} to inspect` : `${num(r.passed || 0)} passed`}</b>
                        {(r.damaged || 0) > 0 && <span className="block text-bad">{num(r.damaged || 0)} damaged</span>}
                      </span>
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="px-5 pb-4"><Pagination page={d.page} pages={Math.max(1, Math.ceil(d.total / d.limit))} total={d.total} onPage={setPage} /></div>
        </>
      ) : (
        <Empty title={state === 'inspecting' ? 'Nothing waiting for inspection' : 'No goods received yet'} icon={<PackageOpen className="h-6 w-6" />}>
          {state === 'inspecting' ? 'Goods received with “Inspect before it goes into stock” wait here until each unit is passed or marked damaged.' : 'Goods are received on a purchase order.'}
        </Empty>
      )}
      <ReceiptSheet id={open} onClose={() => setOpen(null)} />
    </Panel>
  )
}

export function Files({ files }: { files: FileLink[] }) {
  if (!files.length) return null
  return (
    <span className="flex flex-wrap gap-2">
      {files.map((f) => <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="text-xs font-semibold text-accent hover:underline">{f.name}</a>)}
    </span>
  )
}

/** One receipt: what came, each unit's result, what the vendor's list did not agree with, and inspecting it. */
function ReceiptSheet({ id, onClose }: { id: string | null; onClose: () => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['procure', 'receipt', id], queryFn: () => get<Receipt>(`/procure/receipts/${id}`), enabled: Boolean(id) })
  const r = q.data
  const mayInspect = ['purchases.create', 'inventory.adjust'].some(can)
  const mayReport = ['purchases.edit', 'purchases.create', 'inventory.adjust'].some(can)
  const [raising, setRaising] = useState(false)
  useEffect(() => setRaising(false), [id])
  const claimable = r ? claimOptions(r) : null
  const mayClaim = can('purchases.edit') && claimable && (claimable.shortage.length > 0 || claimable.damage.length > 0)
  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(x) => !x && onClose()}
      className="max-w-2xl"
      title={r ? `${r.number} · ${r.vendor}` : 'Goods receipt'}
      description={r ? [r.orderNumber, `received ${fmtDate(r.receivedAt)}${r.receivedByName ? ` by ${r.receivedByName}` : ''}`, r.challanNo && `delivery note ${r.challanNo}`].filter(Boolean).join(' · ') : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !r ? <SkeletonRows rows={4} /> : (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={stateOf(r)[1]}>{stateOf(r)[0]}</Badge>
            {r.inspection && <span className="text-[12.5px] text-dim">{num(r.passed || 0)} passed · {num(r.damaged || 0)} damaged · {num(r.pending)} to inspect{r.inspectedAt ? ` · done ${fmtDate(r.inspectedAt)}${r.inspectedByName ? ` by ${r.inspectedByName}` : ''}` : ''}</span>}
          </div>
          {r.missingSerials.length > 0 && <p className="rounded-xl bg-bad/10 px-3 py-2 text-[12.5px] text-bad">Listed by the vendor and not in the goods ({num(r.check.missing)}): <span className="break-all font-mono">{few(r.missingSerials, 20)}</span></p>}
          {r.unexpectedSerials.length > 0 && <p className="rounded-xl bg-warn/10 px-3 py-2 text-[12.5px] text-warn">In the goods and not on the vendor’s list ({num(r.check.wrong)}): <span className="break-all font-mono">{few(r.unexpectedSerials, 20)}</span></p>}
          <ReportToVendor key={`report-${r.id}`} id={r.id} allowed={mayReport} />
          {(r.claimId || r.claims.length > 0 || mayClaim) && (
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              {r.claimId && <Link className="font-semibold text-accent hover:underline" to={`/billing?tab=buying&claim=${r.claimId}`} onClick={onClose}>The replacement for a claim</Link>}
              {r.claims.map((c) => (
                <Link key={c.id} className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-1 font-semibold hover:text-accent" to={`/billing?tab=buying&claim=${c.id}`} onClick={onClose}>
                  {c.number} <span className="font-normal text-dim">{c.kind === 'damage' ? 'damage' : 'shortage'} · {c.state === 'settled' ? 'settled' : 'open'}</span>
                </Link>
              ))}
              <span className="flex-1" />
              {mayClaim && !raising && <Button size="sm" variant="secondary" onClick={() => setRaising(true)}><PackageX className="h-4 w-4" /> Claim from the vendor</Button>}
            </div>
          )}
          {raising && claimable && <RaiseClaim r={r} options={claimable} onClose={() => setRaising(false)} onDone={() => { setRaising(false); qc.invalidateQueries({ queryKey: ['procure'] }) }} />}
          {r.items.map((i) => (
            <section key={i.lineId} aria-label={i.name} className="grid gap-2 rounded-[18px] border border-card-line p-3">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <b>{i.name}</b>
                <span className="text-dim">{num(i.qty)} received{i.batch ? ` · batch ${i.batch}` : ''}{i.serialCount ? ` · ${i.serialCount} serials` : ''}</span>
                <span className="flex-1" />
                {i.passed !== null && <span className="tabular-nums">{num(i.passed)} passed{i.damaged ? <> · <span className="text-bad">{num(i.damaged)} damaged</span></> : null}</span>}
              </div>
              {i.reason && <p className="text-[12.5px] text-bad">Damage: {i.reason}</p>}
              <Files files={i.files} />
            </section>
          ))}
          <UnitsBrowser key={`units-${r.id}`} id={r.id} total={r.check.serials} />
          {r.state === 'inspecting' && mayInspect && (
            <InspectForm key={r.inspections.length} r={r} onDone={() => { qc.invalidateQueries({ queryKey: ['procure'] }); refreshBilling(qc) }} />
          )}
          {r.inspections.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-bold uppercase tracking-wider text-faint">Inspection</p>
              <ul className="grid gap-1 text-[12.5px]">
                {r.inspections.map((s, k) => (
                  <li key={k}>{fmtDate(s.at)}{s.byName ? ` · ${s.byName}` : ''}: {num(s.passed)} passed{s.damaged ? `, ${num(s.damaged)} damaged` : ''}{s.note ? ` · ${s.note}` : ''}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}

/**
 * One step of the inspection: units passed and damaged (by serial), quantities for goods without
 * serials, the reason for the damage and its photos. What is decided here stays decided.
 */
function InspectForm({ r, onDone }: { r: Receipt; onDone: () => void }) {
  // How many units wait comes from the whole receipt: its own lists carry only a page of each line.
  const waiting = r.check.waiting
  const [passRest, setPassRest] = useState(false)
  const qtyLines = r.items.filter((i) => !i.serialCount && i.qty - (i.passed || 0) - (i.damaged || 0) > 1e-9)
  const [passed, setPassed] = useState('')
  const [damaged, setDamaged] = useState('')
  const [lines, setLines] = useState<Record<string, { passed: string; damaged: string; reason: string }>>({})
  const [reason, setReason] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const [note, setNote] = useState('')
  const photo = useRef<HTMLInputElement>(null)
  const ok = unique(scanList(passed))
  const bad = unique(scanList(damaged))
  // What one tick passes: the units waiting, less those marked damaged here and those not on the vendor’s list (decided by the report).
  const restCount = Math.max(0, waiting - r.check.waitingWrong - bad.length)
  const both = ok.filter((s) => bad.includes(s))
  const line = (id: string) => lines[id] || { passed: '', damaged: '', reason: '' }
  const setLine = (id: string, patch: Partial<{ passed: string; damaged: string; reason: string }>) => setLines({ ...lines, [id]: { ...line(id), ...patch } })
  const qtyOut = qtyLines.map((i) => ({ i, p: Number(line(i.lineId).passed || 0), d: Number(line(i.lineId).damaged || 0), why: line(i.lineId).reason.trim() }))
  const tooMany = qtyOut.filter((x) => x.p + x.d > x.i.qty - (x.i.passed || 0) - (x.i.damaged || 0) + 1e-9)
  const needsReason = (bad.length > 0 || qtyOut.some((x) => x.d > 0 && !x.why)) && !reason.trim()
  const passing = passRest && restCount > 0
  const anything = ok.length + bad.length > 0 || passing || qtyOut.some((x) => x.p > 0 || x.d > 0)
  const once = usePressOnce()
  const m = useMutation({
    mutationFn: () => post<Receipt>(`/procure/receipts/${r.id}/inspect`, {
      units: [...ok.map((serial) => ({ serial, result: 'passed' })), ...bad.map((serial) => ({ serial, result: 'damaged' }))],
      passRest: passing || undefined,
      lines: qtyOut.filter((x) => x.p > 0 || x.d > 0).map((x) => ({ lineId: x.i.lineId, passed: x.p || undefined, damaged: x.d || undefined, reason: x.why || undefined })),
      reason: reason.trim() || undefined,
      fileIds: photos.length ? photos.map((p) => p.id) : undefined,
      note: note.trim() || undefined,
    }),
    onSuccess: (x) => { toast.success(x.state === 'done' ? `${x.number} inspected: ${num(x.passed || 0)} passed, ${num(x.damaged || 0)} damaged` : 'Inspection recorded'); onDone() },
    onError: errMsg,
  })
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return
    setUploading(true)
    try {
      const up: FileRef[] = []
      for (const f of Array.from(files).slice(0, 10 - photos.length)) up.push(await uploadPhoto(f, 'grn.photo'))
      setPhotos((p) => [...p, ...up])
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
    }
  }
  return (
    <section aria-label="Inspect" className="grid gap-3 rounded-[18px] border border-accent/40 p-3">
      <b className="text-[13.5px]">Inspect</b>
      {waiting > 0 && (
        <div className="grid gap-3">
          <p className="text-[12.5px] text-dim">
            {restCount === 0 && r.check.waitingWrong > 0
              ? `Only the ${num(r.check.waitingWrong)} serial number${r.check.waitingWrong === 1 ? '' : 's'} that ${r.check.waitingWrong === 1 ? 'is' : 'are'} not on the vendor’s list ${r.check.waitingWrong === 1 ? 'is' : 'are'} still waiting. “Report to vendor now” above sends ${r.check.waitingWrong === 1 ? 'it' : 'them'} back; or decide ${r.check.waitingWrong === 1 ? 'it' : 'them'} here.`
              : `${num(waiting)} unit${waiting === 1 ? '' : 's'} waiting. Mark the damaged ones, then pass all the rest with one tick${r.check.waitingWrong > 0 ? `; the ${num(r.check.waitingWrong)} serial number${r.check.waitingWrong === 1 ? '' : 's'} not on the vendor’s list wait for you to decide them` : ''}.`}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <SerialBox label="Damaged: scan or paste their serial numbers" value={damaged} onChange={setDamaged} hint="These go to quarantine" />
            <div className="grid content-start gap-2">
              {restCount > 0 && <Checkbox checked={passRest} onChange={setPassRest} label={`Pass all the other ${num(restCount)} waiting units`} />}
              <SerialBox label="Or pass only these: scan or paste their serial numbers" value={passed} onChange={setPassed} hint={passing ? 'Not needed: all the rest pass' : undefined} />
            </div>
          </div>
        </div>
      )}
      {qtyLines.map((i) => (
        <div key={i.lineId} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_88px_88px]">
          <span className="self-center text-[13px]">{i.name} <span className="text-dim">({num(i.qty - (i.passed || 0) - (i.damaged || 0))} to inspect)</span></span>
          <Field label="Passed"><Input type="number" min={0} value={line(i.lineId).passed} onChange={(e) => setLine(i.lineId, { passed: e.target.value })} /></Field>
          <Field label="Damaged"><Input type="number" min={0} value={line(i.lineId).damaged} onChange={(e) => setLine(i.lineId, { damaged: e.target.value })} /></Field>
          {Number(line(i.lineId).damaged || 0) > 0 && <Field label={`What is wrong with the damaged ${i.name}`} className="sm:col-span-3"><Input value={line(i.lineId).reason} onChange={(e) => setLine(i.lineId, { reason: e.target.value })} maxLength={300} /></Field>}
        </div>
      ))}
      {(bad.length > 0 || qtyOut.some((x) => x.d > 0)) && (
        <>
          <Field label="What is wrong" hint={bad.length ? 'For the damaged units above' : 'For damage without its own reason'}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Cracked casing, wet carton, missing parts…" />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <input ref={photo} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={(e) => { addPhotos(e.target.files); e.target.value = '' }} />
            <Button size="sm" variant="secondary" loading={uploading} disabled={photos.length >= 10} onClick={() => photo.current?.click()}><ImagePlus className="h-4 w-4" /> Photos of the damage</Button>
            {photos.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-xs">
                {p.name}
                <button type="button" aria-label={`Remove ${p.name}`} onClick={() => setPhotos(photos.filter((x) => x.id !== p.id))}><X className="h-3.5 w-3.5" /></button>
              </span>
            ))}
          </div>
        </>
      )}
      <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      {both.length > 0 && <p className="text-[12.5px] text-bad">In both lists: <span className="font-mono">{few(both)}</span></p>}
      {tooMany.length > 0 && <p className="text-[12.5px] text-bad">More than is left to inspect: {tooMany.map((x) => x.i.name).join(', ')}</p>}
      {needsReason && <p className="text-[12.5px] text-warn">Say what is wrong with the damaged goods.</p>}
      <Button
        size="sm"
        className="w-fit"
        disabled={!anything || both.length > 0 || tooMany.length > 0 || needsReason || uploading}
        loading={m.isPending}
        onClick={() => once((done) => m.mutate(undefined, { onSettled: done }))}
      >
        <ClipboardCheck className="h-4 w-4" /> Record inspection
      </Button>
    </section>
  )
}

// ------------------------------------------------------------------ claims to the vendor

type ClaimOption = { lineId: string; name: string; serials: string[]; left: number }
type ClaimOptions = Record<ClaimKind, ClaimOption[]>

/**
 * What of a receipt can still be claimed, as the server checks it (procure/claims.js): a shortage of
 * the serials the vendor listed and that did not come, or less than its dispatch said of goods without
 * serials; damage of the units in quarantine, or a damaged quantity of goods without serials.
 */
function claimOptions(r: Receipt): ClaimOptions {
  const live = r.claims.filter((c) => c.state !== 'cancelled')
  const claimed = (kind: ClaimKind) => new Set(live.filter((c) => c.kind === kind).flatMap((c) => c.lines.flatMap((l) => l.serials)))
  const qtyClaimed = (kind: ClaimKind, lineId: string) => live.filter((c) => c.kind === kind).flatMap((c) => c.lines).filter((l) => l.lineId === lineId && !l.serials.length).reduce((a, l) => a + l.qty, 0)
  const round = (n: number) => Math.round(n * 1000) / 1000
  const shortSerials = claimed('shortage')
  const damagedSerials = claimed('damage')
  const shortage: ClaimOption[] = [
    ...r.missingByLine.map((m) => ({ lineId: m.lineId, name: m.name, serials: m.serials.filter((s) => !shortSerials.has(s)), left: 0 })).filter((o) => o.serials.length),
    ...r.dispatch.filter((d) => !d.serialCount).map((d) => ({ lineId: d.lineId, name: d.name, serials: [], left: round(d.qty - (r.items.find((i) => i.lineId === d.lineId)?.qty || 0) - qtyClaimed('shortage', d.lineId)) })).filter((o) => o.left > 0),
  ]
  const damage: ClaimOption[] = [
    ...r.items.map((i) => ({ lineId: i.lineId, name: i.name, serials: i.units.filter((u) => u.status === 'quarantined' && !damagedSerials.has(u.serial)).map((u) => u.serial), left: 0 })).filter((o) => o.serials.length),
    ...(r.inspection ? r.items.filter((i) => !i.serialCount).map((i) => ({ lineId: i.lineId, name: i.name, serials: [], left: round((i.damaged || 0) - qtyClaimed('damage', i.lineId)) })).filter((o) => o.left > 0) : []),
  ]
  return { shortage, damage }
}

/** Raises a shortage or damage claim on this receipt: the vendor sees it in its portal and answers it. */
function RaiseClaim({ r, options, onClose, onDone }: { r: Receipt; options: ClaimOptions; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<ClaimKind>(options.damage.length && !options.shortage.length ? 'damage' : 'shortage')
  const [picked, setPicked] = useState<Record<string, boolean>>({})
  const [qty, setQty] = useState<Record<string, string>>({})
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const photo = useRef<HTMLInputElement>(null)
  const list = options[kind]
  // Every serial and the whole quantity unless taken off.
  const on = (s: string) => picked[`${kind}:${s}`] !== false
  const lines = list.map((o) => (o.serials.length
    ? { o, serials: o.serials.filter(on), qty: o.serials.filter(on).length }
    : { o, serials: [] as string[], qty: Number(qty[`${kind}:${o.lineId}`] ?? o.left) }))
  const send = lines.filter((l) => l.qty > 0)
  const over = lines.filter((l) => !l.o.serials.length && l.qty > l.o.left + 1e-9)
  const m = useMutation({
    mutationFn: () => post<{ number: string }>('/procure/claims', {
      receiptId: r.id, kind, note: note.trim() || undefined, fileIds: photos.length ? photos.map((p) => p.id) : undefined,
      lines: send.map((l) => (l.serials.length ? { lineId: l.o.lineId, serials: l.serials } : { lineId: l.o.lineId, qty: l.qty })),
    }),
    onSuccess: (c) => { toast.success(`Claim ${c.number} raised: the vendor is told`); onDone() },
    onError: errMsg,
  })
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return
    setUploading(true)
    try {
      const up: FileRef[] = []
      for (const f of Array.from(files).slice(0, 10 - photos.length)) up.push(await uploadPhoto(f, 'grn.photo'))
      setPhotos((p) => [...p, ...up])
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
    }
  }
  return (
    <section aria-label="Claim from the vendor" className="grid gap-3 rounded-[18px] border border-accent/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <b className="text-[13.5px]">Claim from the vendor</b>
        <span className="flex-1" />
        <Segmented
          label="What is claimed"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'shortage', label: 'Did not come', disabled: !options.shortage.length },
            { value: 'damage', label: 'Damaged', disabled: !options.damage.length },
          ]}
        />
      </div>
      <p className="text-xs text-dim">
        {kind === 'shortage'
          ? 'Goods the vendor sent word of that did not arrive. They are not billed: settle it when the vendor sends them, or as not coming.'
          : 'Goods that failed inspection. Settle it by the vendor’s replacement or a debit note, and record sending the goods back.'}
      </p>
      {list.map((o) => (
        <div key={`${o.lineId}:${o.serials.length ? 's' : 'q'}`} className="grid gap-1.5 border-t border-line pt-2 first:border-0 first:pt-0">
          {o.serials.length ? (
            <>
              <span className="text-[13px]">{o.name} <span className="text-dim">({o.serials.filter(on).length} of {o.serials.length})</span></span>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {o.serials.map((s) => (
                  <Checkbox key={s} checked={on(s)} onChange={(v) => setPicked({ ...picked, [`${kind}:${s}`]: v })} label={<span className="font-mono text-[12.5px]">{s}</span>} />
                ))}
              </div>
            </>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-2">
              <span className="text-[13px]">{o.name} <span className="text-dim">(up to {num(o.left)})</span></span>
              <Input type="number" min={0} max={o.left} step="any" value={qty[`${kind}:${o.lineId}`] ?? String(o.left)} onChange={(e) => setQty({ ...qty, [`${kind}:${o.lineId}`]: e.target.value })} aria-label={`${kind === 'damage' ? 'Damaged' : 'Short'} of ${o.name}`} />
            </div>
          )}
        </div>
      ))}
      <Field label="Note to the vendor (optional)"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
      {kind === 'damage' && (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={photo} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={(e) => { addPhotos(e.target.files); e.target.value = '' }} />
          <Button size="sm" variant="ghost" loading={uploading} disabled={photos.length >= 10} onClick={() => photo.current?.click()}><ImagePlus className="h-4 w-4" /> More photos</Button>
          <span className="text-xs text-dim">The inspection’s photos go with it.</span>
          {photos.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-xs">
              {p.name}
              <button type="button" aria-label={`Remove ${p.name}`} onClick={() => setPhotos(photos.filter((x) => x.id !== p.id))}><X className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}
      {over.length > 0 && <p className="text-[12.5px] text-bad">More than can be claimed: {over.map((l) => l.o.name).join(', ')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!send.length || over.length > 0 || uploading} loading={m.isPending} onClick={() => m.mutate()}><PackageX className="h-4 w-4" /> Raise the claim</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </section>
  )
}

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ImagePlus, Search, Send, X } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { uploadPhoto } from '@/lib/files'
import type { FileRef } from '@/lib/types'
import { cn, fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/form'
import { Badge, ErrorState, Pagination, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { usePressOnce } from './serialCompare'
import { money, refreshBilling } from '../kit'

/**
 * A goods receipt's serial numbers a page at a time, by what became of each (backend procure/receiving.js unitsPage),
 * and "Report to vendor now": one press that claims what is damaged, wrong or missing, sends the damaged and wrong
 * units back, and tells the vendor in its portal. The receipt's own reply never carries thousands of units.
 */

type Photo = { id: string; name: string; mime: string; url: string }
type UnitRow = { serial: string; lineId: string | null; name: string; status: string | null; result: 'pending' | 'passed' | 'damaged' | null; reason: string; files: Photo[]; at: string | null; byName: string; withUs: boolean; notListed: boolean }
type Counts = { all: number; waiting: number; passed: number; damaged: number; wrong: number; missing: number }
type UnitsPage = { counts: Counts; total: number; page: number; limit: number; items: UnitRow[] }
type Filter = 'all' | 'waiting' | 'passed' | 'damaged' | 'wrong' | 'missing'
const FILTERS: [Filter, string, string][] = [['all', 'All', 'text-fg'], ['waiting', 'Waiting', 'text-warn'], ['passed', 'Passed', 'text-ok'], ['damaged', 'Damaged', 'text-bad'], ['wrong', 'Not on the list', 'text-bad'], ['missing', 'Missing', 'text-warn']]
const RESULT: Record<string, [string, Tone]> = { pending: ['Waiting', 'warn'], passed: ['Passed', 'ok'], damaged: ['Damaged', 'bad'] }
const num = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 3 })
const few = (xs: string[], n = 8) => `${xs.slice(0, n).join(', ')}${xs.length > n ? ` and ${xs.length - n} more` : ''}`
const PAGE = 25

/** The receipt's serial numbers: counts as filters, a search box, and 25 to a page. Give it a key of its own with the id in it (not the bare id, which a sibling may use): another receipt starts afresh. */
export function UnitsBrowser({ id, total }: { id: string; total: number }) {
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(1)
  // The search goes out a moment after the last key, so typing in a receipt of thousands is one request, not one a letter.
  useEffect(() => { const t = window.setTimeout(() => { setTerm(q.trim()); setPage(1) }, 300); return () => window.clearTimeout(t) }, [q])
  const query = useQuery({
    queryKey: ['procure', 'units', id, filter, term, page],
    queryFn: () => get<UnitsPage>(`/procure/receipts/${id}/units${qs({ filter, q: term || undefined, page, limit: PAGE })}`),
    placeholderData: keepPreviousData,
    enabled: total > 0,
  })
  const d = query.data
  if (!total) return null
  return (
    <section aria-label="Serial numbers of this receipt" className="grid gap-2">
      <p className="text-xs font-bold uppercase tracking-wider text-faint">Serial numbers</p>
      <div className="flex flex-wrap gap-2">
        {FILTERS.filter(([f]) => f === 'all' || f === filter || (d?.counts[f] ?? 0) > 0).map(([f, label, tone]) => (
          <button
            key={f}
            type="button"
            aria-pressed={filter === f}
            onClick={() => { setFilter(f); setPage(1) }}
            className={cn('rounded-xl border px-3 py-1.5 text-[12.5px] font-semibold transition-colors', filter === f ? 'border-accent bg-tint text-accent' : 'border-line hover:bg-hover')}
          >
            <span className={cn('mr-1.5 text-[15px] font-extrabold tabular-nums', tone)}>{num(d?.counts[f] ?? (f === 'all' ? total : 0))}</span>
            {label}
          </button>
        ))}
      </div>
      <label className="relative block">
        <span className="sr-only">Find a serial number in this receipt</span>
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a serial number" className="pl-9" />
      </label>
      {query.error ? <ErrorState error={query.error} onRetry={query.refetch} /> : !d ? <SkeletonRows rows={3} /> : d.items.length ? (
        <>
          <ul className="grid gap-1 sm:grid-cols-2" aria-label="Serial numbers">
            {d.items.map((u) => (
              <li key={u.serial} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg bg-s2 px-2 py-1 text-[12.5px]">
                <span className="break-all font-mono">{u.serial}</span>
                {u.status === 'missing' ? <Badge tone="warn">Missing</Badge> : u.result && <Badge tone={RESULT[u.result][1]}>{RESULT[u.result][0]}</Badge>}
                {u.notListed && <Badge tone="bad">Not on the list</Badge>}
                {u.status === 'vendor_returned' && <span className="text-xs text-faint">sent back</span>}
                {u.result && u.status !== 'vendor_returned' && !u.withUs && <span className="text-xs text-faint">sent on</span>}
                {u.name && <span className="text-xs text-dim">{u.name}</span>}
                {u.reason && <span className="w-full text-xs text-bad">{u.reason}</span>}
                {u.files.length > 0 && <span className="flex flex-wrap gap-2">{u.files.map((f) => <a key={f.id} href={f.url} target="_blank" rel="noreferrer" className="text-xs font-semibold text-accent hover:underline">{f.name}</a>)}</span>}
              </li>
            ))}
          </ul>
          <Pagination page={d.page} pages={Math.max(1, Math.ceil(d.total / d.limit))} total={d.total} onPage={setPage} />
        </>
      ) : <p className="text-[12.5px] text-dim">{term ? 'No serial number like that here.' : 'Nothing in this view.'}</p>}
    </section>
  )
}

// ------------------------------------------------------------------ report to vendor now

type Preview = {
  receiptId: string; number: string; orderNumber: string; vendor: string; state: 'inspecting' | 'done'; inspection: boolean; shipmentId: string | null
  dispatches: { id: string; carrier: string; trackingNo: string; dispatchedOn: string | null; listed: number; notReceived: number }[]
  damaged: { lineId: string; name: string; count: number; serials: string[]; reasons: { reason: string; count: number }[] }[]
  damagedQty: { lineId: string; name: string; qty: number; reason: string }[]
  wrong: { count: number; serials: string[]; kept: number }
  missing: { lineId: string; name: string; count: number; serials: string[] }[]
  shortQty: { lineId: string; name: string; qty: number }[]
  totals: { damaged: number; wrong: number; missing: number }
  waiting: number
  scanning: boolean
  reported: { id: string; number: string; kind: 'shortage' | 'damage'; state: string }[]
  canReport: boolean
}
type Reported = { reportId: string; receipt: string; order: string; told: number; sentBack: number; missing: number; damaged: number; wrong: number; claims: { id: string; number: string; kind: 'shortage' | 'damage'; amount: number; units: number }[] }

/** What is wrong with a delivery, and the one button that reports it: claims, units sent back, the vendor told. Give it a key of its own with the id in it. */
export function ReportToVendor({ id, allowed }: { id: string; allowed: boolean }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['procure', 'report', id], queryFn: () => get<Preview>(`/procure/receipts/${id}/report`) })
  const [done, setDone] = useState<Reported | null>(null)
  const p = q.data
  if (done) return <ReportDone r={done} />
  if (!p || (!p.canReport && !p.reported.length)) return null
  const bits = [
    p.totals.damaged > 0 && `${num(p.totals.damaged)} damaged`,
    p.totals.wrong > 0 && `${num(p.totals.wrong)} serial number${p.totals.wrong === 1 ? '' : 's'} not on the vendor’s list`,
    p.totals.missing > 0 && `${num(p.totals.missing)} did not arrive`,
  ].filter(Boolean)
  return (
    <section aria-label="Report to the vendor" className={cn('grid gap-2 rounded-[18px] border p-3', p.canReport ? 'border-bad/40 bg-bad/5' : 'border-card-line')}>
      {p.canReport ? (
        <>
          <b className="text-[13.5px]">Something is wrong with this delivery</b>
          <p className="text-[13px]">{bits.join(' · ')}.</p>
          {p.scanning && <p className="text-xs text-dim">More of this delivery is still to be scanned, so what the vendor listed and you have not scanned yet is not counted missing. Save the last part with “This is all that arrived” to count it.</p>}
          {allowed
            ? <p className="text-xs text-dim">One press of “Report to vendor now” claims it, records the damaged and wrong units as sent back, and tells {p.vendor || 'the vendor'} at once.</p>
            : <p className="text-xs text-dim">Ask someone who buys or inspects goods to report it to the vendor.</p>}
        </>
      ) : <b className="text-[13.5px]">Reported to the vendor</b>}
      {p.reported.length > 0 && (
        <p className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="text-dim">Claims on this receipt:</span>
          {p.reported.map((c) => <Link key={c.id} to={`/billing?tab=buying&claim=${c.id}`} className="rounded-lg bg-s2 px-2 py-0.5 font-semibold hover:text-accent">{c.number} <span className="font-normal text-dim">{c.kind === 'damage' ? 'damage' : 'did not arrive'} · {c.state === 'settled' ? 'settled' : 'open'}</span></Link>)}
        </p>
      )}
      {p.canReport && allowed && <ReportForm p={p} onDone={(r) => { setDone(r); void qc.invalidateQueries({ queryKey: ['procure'] }); refreshBilling(qc) }} />}
    </section>
  )
}

function ReportDone({ r }: { r: Reported }) {
  return (
    <section aria-label="Reported to the vendor" className="grid gap-1.5 rounded-[18px] border border-ok/40 bg-ok/5 p-3" role="status">
      <b className="text-[13.5px]">Reported to the vendor</b>
      <ul className="grid gap-1 text-[13px]">
        {r.claims.map((c) => (
          <li key={c.id}>
            <Link to={`/billing?tab=buying&claim=${c.id}`} className="font-bold text-accent hover:underline">{c.number}</Link>{' '}
            {c.kind === 'damage' ? `${num(c.units)} damaged or wrong, recorded as sent back` : `${num(c.units)} did not arrive`} · {money(c.amount)} with GST
          </li>
        ))}
      </ul>
      <p className="text-[12.5px] text-dim">
        {r.told > 0
          ? `The vendor was told in its portal just now (${r.told} login${r.told === 1 ? '' : 's'}) and sees the claim, the serial numbers and the photos in its Claims page. No email was sent.`
          : 'The vendor has no portal login yet, so nobody was told. Give them the claim numbers.'}
      </p>
    </section>
  )
}

function ReportForm({ p, onDone }: { p: Preview; onDone: (r: Reported) => void }) {
  const [rejectWrong, setRejectWrong] = useState(true)
  const [shipmentId, setShipmentId] = useState('')
  const [carrier, setCarrier] = useState('')
  const [trackingNo, setTrackingNo] = useState('')
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<FileRef[]>([])
  const [uploading, setUploading] = useState(false)
  const photo = useRef<HTMLInputElement>(null)
  const goingBack = p.totals.damaged + (rejectWrong ? p.totals.wrong : 0) > 0
  const once = usePressOnce()
  const m = useMutation({
    mutationFn: () => post<Reported>(`/procure/receipts/${p.receiptId}/report`, {
      rejectWrong, shipmentId: shipmentId || undefined, carrier: carrier.trim() || undefined, trackingNo: trackingNo.trim() || undefined,
      note: note.trim() || undefined, fileIds: photos.length ? photos.map((x) => x.id) : undefined,
    }),
    onSuccess: (r) => { toast.success(`Reported to the vendor: ${r.claims.map((c) => c.number).join(', ')}`); onDone(r) },
    onError: errMsg,
  })
  const addPhotos = async (files: FileList | null) => {
    if (!files?.length) return
    setUploading(true)
    try {
      const up: FileRef[] = []
      for (const f of Array.from(files).slice(0, 10 - photos.length)) up.push(await uploadPhoto(f, 'grn.photo'))
      setPhotos((x) => [...x, ...up])
    } catch (e) {
      errMsg(e)
    } finally {
      setUploading(false)
    }
  }
  return (
    <div className="grid gap-3 border-t border-line pt-3">
      <ul className="grid gap-2 text-[13px]" aria-label="What is reported">
        {p.damaged.map((d) => (
          <li key={`d${d.lineId}`}><b>{num(d.count)} × {d.name}</b> damaged: {d.reasons.map((r) => `${r.reason}${d.reasons.length > 1 ? ` (${r.count})` : ''}`).join('; ')}<span className="block break-all font-mono text-[12px] text-dim">{few(d.serials)}</span></li>
        ))}
        {p.damagedQty.map((d) => <li key={`q${d.lineId}`}><b>{num(d.qty)} × {d.name}</b> damaged{d.reason ? `: ${d.reason}` : ''}</li>)}
        {p.wrong.count > 0 && (
          <li>
            <b>{num(p.wrong.count)} serial number{p.wrong.count === 1 ? '' : 's'}</b> not on the vendor’s list
            <span className="block break-all font-mono text-[12px] text-dim">{few(p.wrong.serials)}</span>
          </li>
        )}
        {p.missing.map((m2) => <li key={`m${m2.lineId}`}><b>{num(m2.count)} × {m2.name}</b> listed by the vendor and did not arrive<span className="block break-all font-mono text-[12px] text-dim">{few(m2.serials)}</span></li>)}
        {p.shortQty.map((m2) => <li key={`s${m2.lineId}`}><b>{num(m2.qty)} × {m2.name}</b> fewer than the vendor’s dispatch said</li>)}
      </ul>
      {p.waiting > 0 && <p className="rounded-xl bg-warn/10 px-3 py-2 text-[12.5px] text-warn">{num(p.waiting)} unit{p.waiting === 1 ? ' is' : 's are'} still waiting for inspection and not in this report. Inspect them first, or report again later.</p>}
      {p.dispatches.length > 0 && (
        <Field label="Which dispatch did these goods come with?" hint="Choose it to report what the vendor listed and did not send. Leave it empty to report only the damage.">
          <Select value={shipmentId} onChange={(e) => setShipmentId(e.target.value)}>
            <option value="">Not chosen</option>
            {p.dispatches.map((s) => <option key={s.id} value={s.id}>{[s.carrier, s.trackingNo && `tracking ${s.trackingNo}`, s.dispatchedOn && fmtDate(s.dispatchedOn)].filter(Boolean).join(' · ')} · {num(s.notReceived)} of {num(s.listed)} not received</option>)}
          </Select>
        </Field>
      )}
      {p.wrong.count > 0 && <Checkbox checked={rejectWrong} onChange={setRejectWrong} label={`Send the ${num(p.wrong.count)} serial number${p.wrong.count === 1 ? ' that is' : 's that are'} not on the vendor’s list back too`} />}
      {goingBack && (
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="How are they going back? (optional)" hint="You can add the courier later."><Input value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={80} placeholder="Courier, transport, handed over" /></Field>
          <Field label="Tracking no. (optional)"><Input value={trackingNo} onChange={(e) => setTrackingNo(e.target.value)} maxLength={80} /></Field>
        </div>
      )}
      <Field label="Note to the vendor (optional)"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>
      <div className="flex flex-wrap items-center gap-2">
        <input ref={photo} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={(e) => { void addPhotos(e.target.files); e.target.value = '' }} />
        <Button size="sm" variant="ghost" loading={uploading} disabled={photos.length >= 10} onClick={() => photo.current?.click()}><ImagePlus className="h-4 w-4" /> More photos</Button>
        <span className="text-xs text-dim">The inspection’s photos go with it.</span>
        {photos.map((x) => (
          <span key={x.id} className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-xs">
            {x.name}
            <button type="button" aria-label={`Remove ${x.name}`} onClick={() => setPhotos(photos.filter((y) => y.id !== x.id))}><X className="h-3.5 w-3.5" /></button>
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="danger" disabled={uploading} loading={m.isPending} onClick={() => once((done) => m.mutate(undefined, { onSettled: done }))} className="w-full sm:w-auto"><Send className="h-4 w-4" /> Report to vendor now</Button>
      </div>
    </div>
  )
}

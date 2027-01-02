import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Ban, ClipboardCheck, FileMinus, PackageCheck, PackageX, Truck } from 'lucide-react'
import { get, post, qs } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, Pagination, Panel, SkeletonRows, type Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { money, refreshBilling } from '../kit'
import { Files, SerialBox, few, num, scanList, type ClaimKind, type FileLink } from './Receipts'

/**
 * Shortage and damage claims to vendors (backend procure/claims.js; VENDOR_SCM_PLAN phase 5): raised
 * from a goods receipt, answered by the vendor in its portal, and settled by the vendor's replacement
 * (received here, inspected like any receipt), a debit note (damage: it settles when approved), or as
 * not coming (a shortage: bills are made from what arrived, so it was never billed). Damaged goods sent
 * back are recorded; those units can never be sent to a partner. Money is integer paise.
 */
type State = 'open' | 'acknowledged' | 'disputed' | 'settled' | 'cancelled'
type SettledBy = 'replacement' | 'debit_note' | 'short' | null
type ClaimRow = {
  id: string; number: string; kind: ClaimKind; state: State; answer: 'acknowledged' | 'disputed' | null; amount: number; createdAt: string
  orderNumber: string; receiptNumber: string; vendor: string; units: number; lines: { name: string; qty: number }[]
  settledBy: SettledBy; waitingNote: boolean; returnedAt: string | null
}
type ClaimPage = { items: ClaimRow[]; total: number; page: number; limit: number; active: number }
type ClaimLine = { lineId: string; name: string; qty: number; serials: string[]; reason?: string; unitPrice: number; gstRate: number; replaced: number; returned: number }
type Claim = {
  id: string; number: string; kind: ClaimKind; state: State; answer: 'acknowledged' | 'disputed' | null; vendorNote: string; answeredAt: string | null
  orderId: string; orderNumber: string; receiptId: string; receiptNumber: string; receivedAt: string | null; vendorId: string; vendor: string
  lines: ClaimLine[]; amount: number; note: string; files: FileLink[]; settledBy: SettledBy; settledAt: string | null
  debitNote: { id: string; number: string; status: 'pending' | 'approved' | 'cancelled'; amount: number } | null
  replacements: { id: string; number: string; receivedAt: string; state: 'inspecting' | 'done'; inspection: boolean }[]
  returnedAt: string | null; returnInfo: { carrier: string; trackingNo: string; note: string } | null
  /** The other claim(s) raised by the same "Report to vendor now" (or on the same receipt). */
  together?: { id: string; number: string; kind: ClaimKind }[]
  history: { at: string; by: 'company' | 'vendor'; byName: string; action: string; note: string }[]
  createdAt: string; createdByName: string
}

const ACTIVE: State[] = ['open', 'acknowledged', 'disputed']
export const CLAIM_STATE: Record<State, [string, Tone]> = {
  open: ['Waiting for the vendor', 'warn'], acknowledged: ['Vendor agrees', 'info'], disputed: ['Vendor disputes', 'bad'], settled: ['Settled', 'ok'], cancelled: ['Withdrawn', 'neutral'],
}
const SETTLED: Record<Exclude<SettledBy, null>, string> = { replacement: 'by the replacement', debit_note: 'by debit note', short: 'as not coming (not billed)' }
const KIND: Record<ClaimKind, string> = { shortage: 'Did not come', damage: 'Damaged' }
const lineText = (ls: { name: string; qty: number }[]) => ls.map((l) => `${num(l.qty)} ${l.name}`).join(', ')

function ClaimBadges({ c }: { c: Pick<ClaimRow, 'kind' | 'state' | 'settledBy' | 'waitingNote' | 'returnedAt'> }) {
  return (
    <>
      <Badge tone={c.kind === 'damage' ? 'bad' : 'warn'}>{KIND[c.kind]}</Badge>
      <Badge tone={CLAIM_STATE[c.state][1]}>{CLAIM_STATE[c.state][0]}{c.state === 'settled' && c.settledBy ? ` ${SETTLED[c.settledBy]}` : ''}</Badge>
      {c.waitingNote && <Badge tone="info">Debit note waiting for approval</Badge>}
      {c.returnedAt && <Badge tone="neutral">Sent back</Badge>}
    </>
  )
}

/** The claims: those still open first, or settled, or all. */
export function ClaimsView({ focus }: { focus: string | null }) {
  const [state, setState] = useState<'active' | 'settled' | 'all'>('active')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(focus)
  useEffect(() => { if (focus) setOpen(focus) }, [focus])
  const q = useQuery({ queryKey: ['procure', 'claims', state, page], queryFn: () => get<ClaimPage>(`/procure/claims${qs({ state: state === 'all' ? undefined : state, page })}`) })
  const d = q.data
  return (
    <Panel
      title="Claims to vendors"
      pad={false}
      actions={
        <Segmented
          label="Which claims"
          value={state}
          onChange={(v) => { setState(v); setPage(1) }}
          options={[{ value: 'active', label: `Open${d?.active ? ` (${d.active})` : ''}` }, { value: 'settled', label: 'Settled' }, { value: 'all', label: 'All' }]}
        />
      }
    >
      {q.error ? <div className="p-5"><ErrorState error={q.error} onRetry={q.refetch} /></div> : !d ? <div className="p-5"><SkeletonRows rows={4} /></div> : d.items.length ? (
        <>
          <ul className="divide-y divide-line" aria-label="Claims">
            {d.items.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => setOpen(c.id)} className="flex w-full flex-wrap items-center gap-3 px-5 py-3 text-left hover:bg-hover" aria-label={`Open ${c.number}`}>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <b className="text-[14px]">{c.number}</b>
                      <ClaimBadges c={c} />
                    </span>
                    <span className="block text-[12.5px] text-dim">{[c.vendor, c.orderNumber, c.receiptNumber, fmtDate(c.createdAt), lineText(c.lines)].filter(Boolean).join(' · ')}</span>
                  </span>
                  <b className="tabular-nums text-[13.5px]">{money(c.amount)}</b>
                </button>
              </li>
            ))}
          </ul>
          <div className="px-5 pb-4"><Pagination page={d.page} pages={Math.max(1, Math.ceil(d.total / d.limit))} total={d.total} onPage={setPage} /></div>
        </>
      ) : (
        <Empty title={state === 'active' ? 'No open claims' : 'No claims yet'} icon={<PackageX className="h-6 w-6" />}>
          Claims are raised from a goods receipt: goods that did not come, or failed inspection.
        </Empty>
      )}
      <ClaimSheet id={open} onClose={() => setOpen(null)} onOpen={setOpen} />
    </Panel>
  )
}

type Mode = null | 'replace' | 'note' | 'short' | 'return' | 'cancel'

/** One claim: what is claimed, the vendor's answer, and settling it. */
function ClaimSheet({ id, onClose, onOpen }: { id: string | null; onClose: () => void; onOpen: (id: string) => void }) {
  const can = useCan()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['procure', 'claim', id], queryFn: () => get<Claim>(`/procure/claims/${id}`), enabled: Boolean(id) })
  const [mode, setMode] = useState<Mode>(null)
  useEffect(() => setMode(null), [id])
  const c = q.data
  const done = (msg: string) => (x: Claim) => {
    toast.success(msg)
    qc.setQueryData(['procure', 'claim', id], x)
    qc.invalidateQueries({ queryKey: ['procure'] })
    refreshBilling(qc)
    setMode(null)
  }
  const active = c ? ACTIVE.includes(c.state) : false
  const pending = c?.debitNote?.status === 'pending'
  const edit = can('purchases.edit')
  const receiver = ['purchases.create', 'inventory.adjust'].some(can)
  const actions = c ? {
    replace: active && !pending && receiver,
    note: active && c.kind === 'damage' && !c.debitNote && !c.replacements.length && edit,
    short: active && c.kind === 'shortage' && edit,
    // Also when it was sent back at the report, without a courier: the courier can be added once.
    return: c.kind === 'damage' && c.state !== 'cancelled' && (!c.returnedAt || !c.returnInfo?.carrier) && (edit || can('inventory.adjust')),
    cancel: active && !c.debitNote && !c.replacements.length && !c.returnedAt && edit,
  } : null
  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(x) => !x && onClose()}
      className="max-w-2xl"
      title={c ? `${c.number} · ${c.vendor}` : 'Claim'}
      description={c ? [`raised ${fmtDate(c.createdAt)}${c.createdByName ? ` by ${c.createdByName}` : ''}`, `on ${c.receiptNumber}`, c.orderNumber].filter(Boolean).join(' · ') : undefined}
      footer={<Button variant="secondary" onClick={onClose}>Close</Button>}
    >
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !c || !actions ? <SkeletonRows rows={4} /> : (
        <div className="grid gap-4">
          <div className="flex flex-wrap items-center gap-2">
            <ClaimBadges c={{ ...c, waitingNote: pending, returnedAt: c.returnedAt }} />
            <span className="flex-1" />
            <b className="tabular-nums">{money(c.amount)}</b>
            <span className="text-xs text-dim">with GST, at the order’s prices</span>
          </div>
          <div className="flex flex-wrap gap-3 text-[12.5px]">
            <Link className="font-semibold text-accent hover:underline" to={`/billing?tab=buying&po=${c.orderId}`} onClick={onClose}>Order {c.orderNumber}</Link>
            <Link className="font-semibold text-accent hover:underline" to={`/billing?tab=buying&grn=${c.receiptId}`} onClick={onClose}>Receipt {c.receiptNumber}</Link>
          </div>
          {c.together && c.together.length > 0 && (
            <p className="text-[12.5px]">
              <span className="text-dim">Reported together with </span>
              {c.together.map((x, k) => (
                <span key={x.id}>{k > 0 ? ', ' : ''}<button type="button" className="font-semibold text-accent hover:underline" onClick={() => onOpen(x.id)}>{x.number}</button> <span className="text-dim">({KIND[x.kind].toLowerCase()})</span></span>
              ))}
            </p>
          )}
          {c.note && <p className="text-[13px]"><span className="text-dim">Our note: </span>{c.note}</p>}
          {c.answer && (
            <p className={`rounded-xl px-3 py-2 text-[12.5px] ${c.answer === 'disputed' ? 'bg-bad/10 text-bad' : 'bg-ok/10 text-ok'}`}>
              {c.vendor} {c.answer === 'disputed' ? 'disputes it' : 'agrees'}{c.answeredAt ? ` (${fmtDate(c.answeredAt)})` : ''}{c.vendorNote ? `: ${c.vendorNote}` : ''}
            </p>
          )}
          {!c.answer && active && <p className="text-[12.5px] text-dim">The vendor has not answered yet. It sees this claim in its portal.</p>}
          <ul className="grid gap-2" aria-label="Claimed">
            {c.lines.map((l) => (
              <li key={l.lineId} className="grid gap-1 rounded-[14px] border border-card-line px-3 py-2 text-[13px]">
                <span className="flex flex-wrap items-center gap-2">
                  <b>{l.name}</b>
                  <span className="text-dim">{num(l.qty)} × {money(l.unitPrice)} + {l.gstRate}% GST</span>
                  <span className="flex-1" />
                  {l.replaced > 0 && <span className="text-ok">{num(l.replaced)} replaced</span>}
                  {l.returned > 0 && <span className="text-dim">{num(l.returned)} sent back</span>}
                </span>
                {l.reason && <span className="text-[12.5px] text-bad">{l.reason}</span>}
                {l.serials.length > 0 && <span className="break-all font-mono text-[12px] text-dim">{few(l.serials, 30)}</span>}
              </li>
            ))}
          </ul>
          <Files files={c.files} />
          {c.debitNote && (
            <p className="text-[12.5px]">
              Debit note <b>{c.debitNote.number}</b> of {money(c.debitNote.amount)}: {c.debitNote.status === 'pending' ? 'waiting for the Super Admin to approve it (Vendors › the vendor › Notes). It settles the claim when approved.' : c.debitNote.status}
            </p>
          )}
          {c.replacements.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
              <span className="text-dim">Replacements:</span>
              {c.replacements.map((x) => (
                <Link key={x.id} className="font-semibold text-accent hover:underline" to={`/billing?tab=buying&grn=${x.id}`} onClick={onClose}>
                  {x.number} <span className="font-normal text-dim">{fmtDate(x.receivedAt)}{x.state === 'inspecting' ? ', being inspected' : ''}</span>
                </Link>
              ))}
            </div>
          )}
          {c.returnedAt && (
            <p className="text-[12.5px]">
              {c.returnInfo?.carrier
                ? <>Sent back {fmtDate(c.returnedAt)} by {c.returnInfo.carrier}{c.returnInfo.trackingNo ? `, tracking ${c.returnInfo.trackingNo}` : ''}{c.returnInfo.note ? ` · ${c.returnInfo.note}` : ''}</>
                : <>Recorded as sent back {fmtDate(c.returnedAt)}. No courier is recorded yet: add it when the parcel goes, so {c.vendor} can follow it.</>}
            </p>
          )}

          {mode === null && Object.values(actions).some(Boolean) && (
            <div className="flex flex-wrap gap-2">
              {actions.replace && <Button size="sm" onClick={() => setMode('replace')}><PackageCheck className="h-4 w-4" /> Receive the replacement</Button>}
              {actions.note && <Button size="sm" variant="secondary" onClick={() => setMode('note')}><FileMinus className="h-4 w-4" /> Debit note</Button>}
              {actions.short && <Button size="sm" variant="secondary" onClick={() => setMode('short')}><Ban className="h-4 w-4" /> Not coming</Button>}
              {actions.return && <Button size="sm" variant="secondary" onClick={() => setMode('return')}><Truck className="h-4 w-4" /> {c.returnedAt ? 'Add the courier' : 'Sent back to the vendor'}</Button>}
              {actions.cancel && <Button size="sm" variant="ghost" onClick={() => setMode('cancel')}>Withdraw</Button>}
            </div>
          )}
          {mode === 'replace' && <ReplacementForm c={c} onDone={done('Replacement received')} onClose={() => setMode(null)} />}
          {mode === 'note' && <NoteForm c={c} onDone={(x) => done(x.debitNote?.status === 'approved' ? `Settled by debit note ${x.debitNote.number}` : 'Debit note recorded: waiting for approval')(x)} onClose={() => setMode(null)} />}
          {mode === 'short' && (
            <ReasonForm
              label="What was agreed with the vendor"
              hint="It is settled, and the goods are not billed."
              action="Close as not coming"
              placeholder="Out of stock with the vendor: not sending it"
              path={`/procure/claims/${c.id}/short`}
              onDone={done('Closed as not coming')}
              onClose={() => setMode(null)}
            />
          )}
          {mode === 'cancel' && <ReasonForm label="Why is it withdrawn" action="Withdraw the claim" danger path={`/procure/claims/${c.id}/cancel`} onDone={done('Claim withdrawn')} onClose={() => setMode(null)} />}
          {mode === 'return' && <ReturnForm c={c} onDone={done(c.returnedAt ? 'Courier recorded' : 'Recorded as sent back')} onClose={() => setMode(null)} />}

          {c.history.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-bold uppercase tracking-wider text-faint">History</p>
              <ul className="grid gap-1 text-[12.5px]">
                {c.history.map((h, k) => (
                  <li key={k}>
                    {fmtDate(h.at)} · <span className={h.by === 'vendor' ? 'font-semibold' : ''}>{h.byName || (h.by === 'vendor' ? c.vendor : 'us')}</span>: {h.action}{h.note ? <span className="text-dim"> · {h.note}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}

/** The vendor's replacement, received against the claim: quantities, serials, and inspection if chosen. */
function ReplacementForm({ c, onDone, onClose }: { c: Claim; onDone: (x: Claim) => void; onClose: () => void }) {
  const left = c.lines.map((l) => ({ l, left: Math.round((l.qty - l.replaced) * 1000) / 1000 })).filter((x) => x.left > 0)
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(left.map((x) => [x.l.lineId, String(x.left)])))
  const [serials, setSerials] = useState<Record<string, string>>({})
  const [inspection, setInspection] = useState(c.kind === 'damage')
  const [challanNo, setChallanNo] = useState('')
  const lines = left.map((x) => ({ ...x, n: Number(qty[x.l.lineId] || 0), list: [...new Set(scanList(serials[x.l.lineId] || ''))] }))
  const wrong = lines.filter((x) => x.list.length > 0 && x.list.length !== x.n)
  const over = lines.filter((x) => x.n > x.left + 1e-9)
  const m = useMutation({
    mutationFn: () => post<Claim>(`/procure/claims/${c.id}/replacement`, {
      items: lines.filter((x) => x.n > 0).map((x) => ({ lineId: x.l.lineId, qty: x.n, serials: x.list.length ? x.list : undefined })),
      inspection: inspection || undefined,
      challanNo: challanNo.trim() || undefined,
    }),
    onSuccess: onDone,
    onError: errMsg,
  })
  return (
    <section aria-label="Receive the replacement" className="grid gap-3 rounded-[18px] border border-accent/40 p-3">
      <b className="text-[13.5px]">Receive the replacement</b>
      <p className="text-xs text-dim">
        {c.kind === 'damage' ? 'It comes in free: the damaged goods were received and billed already.' : 'The goods that did not come: they count on the order and are billed with it.'}
      </p>
      {lines.map((x) => (
        <div key={x.l.lineId} className="grid gap-2 border-t border-line pt-2 first:border-0 first:pt-0">
          <div className="grid grid-cols-[minmax(0,1fr)_96px] items-center gap-2">
            <span className="text-[13px]">{x.l.name} <span className="text-dim">({num(x.left)} to replace)</span></span>
            <Input type="number" min={0} max={x.left} step="any" value={qty[x.l.lineId] ?? ''} onChange={(e) => setQty({ ...qty, [x.l.lineId]: e.target.value })} aria-label={`Replacement of ${x.l.name}`} />
          </div>
          {(x.l.serials.length > 0 || serials[x.l.lineId] !== undefined) ? (
            <SerialBox
              label={`Serials of ${x.l.name}`}
              value={serials[x.l.lineId] || ''}
              onChange={(v) => {
                setSerials({ ...serials, [x.l.lineId]: v })
                const k = new Set(scanList(v)).size
                if (k) setQty((p) => ({ ...p, [x.l.lineId]: String(k) }))
              }}
              hint={x.list.length && x.list.length !== x.n ? `${x.n} received but ${x.list.length} serials: one per unit` : x.l.serials.length ? `Claimed: ${few(x.l.serials, 4)}` : undefined}
            />
          ) : (
            <button type="button" className="w-fit text-xs font-semibold text-accent hover:underline" onClick={() => setSerials({ ...serials, [x.l.lineId]: '' })}>Serial numbers</button>
          )}
        </div>
      ))}
      <Input value={challanNo} onChange={(e) => setChallanNo(e.target.value)} placeholder="Vendor’s delivery note no. (optional)" aria-label="Vendor’s delivery note number" />
      <Checkbox checked={inspection} onChange={setInspection} label="Inspect before it goes into stock" />
      {over.length > 0 && <p className="text-[12.5px] text-bad">More than is left to replace: {over.map((x) => x.l.name).join(', ')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!lines.some((x) => x.n > 0) || wrong.length > 0 || over.length > 0} loading={m.isPending} onClick={() => m.mutate()}>
          {inspection ? <ClipboardCheck className="h-4 w-4" /> : <PackageCheck className="h-4 w-4" />} {inspection ? 'Receive for inspection' : 'Receive into stock'}
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </section>
  )
}

/** A debit note for the claim's value (or the amount agreed): approved by the Super Admin, it settles the claim. */
function NoteForm({ c, onDone, onClose }: { c: Claim; onDone: (x: Claim) => void; onClose: () => void }) {
  const can = useCan()
  const [amount, setAmount] = useState(String(c.amount / 100))
  const [reason, setReason] = useState('')
  const rupees = Number(amount || 0)
  const m = useMutation({
    mutationFn: () => post<Claim>(`/procure/claims/${c.id}/debit-note`, { amount: Math.round(rupees * 100) !== c.amount ? rupees : undefined, reason: reason.trim() || undefined }),
    onSuccess: onDone,
    onError: errMsg,
  })
  return (
    <section aria-label="Debit note" className="grid gap-3 rounded-[18px] border border-accent/40 p-3">
      <b className="text-[13.5px]">Debit note to {c.vendor}</b>
      <p className="text-xs text-dim">
        It comes off the order’s bill (or stays on account with the vendor).{' '}
        {can('settings.manage') ? 'Yours is approved as you record it, and settles the claim.' : 'The Super Admin approves it; the claim is settled then.'}
      </p>
      <div className="grid gap-2 sm:grid-cols-[160px_minmax(0,1fr)]">
        <Field label="Amount ₹ with GST" hint={`Claimed ${money(c.amount)}`}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
        <Field label="Reason (optional)"><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={`Damage claim ${c.number}`} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!(rupees > 0)} loading={m.isPending} onClick={() => m.mutate()}><FileMinus className="h-4 w-4" /> Record the debit note</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </section>
  )
}

/** Damaged goods sent back to the vendor: they leave quarantine and are never sent to a partner. */
function ReturnForm({ c, onDone, onClose }: { c: Claim; onDone: (x: Claim) => void; onClose: () => void }) {
  const [carrier, setCarrier] = useState('')
  const [trackingNo, setTrackingNo] = useState('')
  const [note, setNote] = useState('')
  const m = useMutation({
    mutationFn: () => post<Claim>(`/procure/claims/${c.id}/return`, { carrier: carrier.trim(), trackingNo: trackingNo.trim() || undefined, note: note.trim() || undefined }),
    onSuccess: onDone,
    onError: errMsg,
  })
  return (
    <section aria-label="Sent back to the vendor" className="grid gap-3 rounded-[18px] border border-accent/40 p-3">
      <b className="text-[13.5px]">{c.returnedAt ? `Courier of the goods sent back to ${c.vendor}` : `Sent back to ${c.vendor}`}</b>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="How it was sent"><Input value={carrier} onChange={(e) => setCarrier(e.target.value)} maxLength={80} placeholder="Courier, transport, handed over" /></Field>
        <Field label="Tracking no. (optional)"><Input value={trackingNo} onChange={(e) => setTrackingNo(e.target.value)} maxLength={80} /></Field>
        <Field label="Note (optional)" className="sm:col-span-2"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!carrier.trim()} loading={m.isPending} onClick={() => m.mutate()}><Truck className="h-4 w-4" /> {c.returnedAt ? 'Record the courier' : 'Record as sent back'}</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </section>
  )
}

function ReasonForm({ label, hint, action, placeholder, danger, path, onDone, onClose }: { label: string; hint?: string; action: string; placeholder?: string; danger?: boolean; path: string; onDone: (x: Claim) => void; onClose: () => void }) {
  const [note, setNote] = useState('')
  const m = useMutation({ mutationFn: () => post<Claim>(path, { note: note.trim() }), onSuccess: onDone, onError: errMsg })
  return (
    <section aria-label={action} className="grid gap-2 rounded-[18px] border border-accent/40 p-3">
      <Field label={label} hint={hint}><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder={placeholder} autoFocus /></Field>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={danger ? 'danger' : 'primary'} disabled={note.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>{action}</Button>
        <Button size="sm" variant="ghost" onClick={onClose}>Back</Button>
      </div>
    </section>
  )
}

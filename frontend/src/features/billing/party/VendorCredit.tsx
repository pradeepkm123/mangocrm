import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowUpCircle, Check, FileMinus, Undo2, X } from 'lucide-react'
import { ApiError, get, post } from '@/lib/api'
import { cn, figureSize, fmtDate } from '@/lib/utils'
import { useOpenerFocus } from '@/lib/useOpenerFocus'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { daysToPay } from '@/features/finance/words'
import { money, refreshBilling, rupeeInput } from '../kit'

export type CreditRequest = {
  id: string
  number: string
  date: string
  currentLimit: number
  additional: number
  requestedLimit: number
  outstanding: number
  reason: string
  status: 'pending' | 'approved' | 'partly_approved' | 'rejected' | 'withdrawn'
  approvedLimit: number | null
  vendorNote: string
  decidedAt: string | null
  decidedByName: string
  raisedByName?: string
}
export type VendorNoteRow = {
  id: string
  number: string
  kind: 'debit_note' | 'credit_note'
  label: string
  date: string
  reason: string
  vendorRef: string
  purchaseId: string | null
  billNumber: string | null
  taxable: number
  gstRate: number
  tax: number
  amount: number
  status: 'pending' | 'approved' | 'cancelled'
  approvedAt: string | null
  approvedByName?: string
  createdByName?: string
}
export type OpenBill = { id: string; number: string; billNo: string; date: string; dueDate: string | null; status: string; total: number; paid: number; balance: number; overdue: boolean }
export type CreditAccount = {
  vendorId: string
  vendorName: string
  /** The limit in force: the vendor's own, else the company's default for a new vendor (Billing settings). */
  limit: number
  /** The vendor's own limit (0: none, so the default is the limit) and the default. */
  ownLimit: number
  defaultLimit: number
  isDefault: boolean
  days: number
  outstanding: number
  used: number
  committed: number
  after: number
  available: number | null
  usedPct: number | null
  over: boolean
  near: boolean
  advance: { onAccount: number; onOrders: number }
  pending: { count: number; amount: number }
  overdue: { count: number; amount: number }
  nextDue: string | null
  bills: OpenBill[]
  portal: boolean
  pendingRequest: CreditRequest | null
  requests: CreditRequest[]
  notes: VendorNoteRow[]
}

export const REQUEST_STATUS: Record<CreditRequest['status'], [string, 'ok' | 'warn' | 'bad' | 'neutral' | 'info']> = {
  pending: ['Waiting', 'warn'],
  approved: ['Approved', 'ok'],
  partly_approved: ['Part approved', 'info'],
  rejected: ['Rejected', 'bad'],
  withdrawn: ['Withdrawn', 'neutral'],
}
const NOTE_STATUS: Record<VendorNoteRow['status'], [string, 'ok' | 'warn' | 'neutral']> = { pending: ['To approve', 'warn'], approved: ['Approved', 'ok'], cancelled: ['Cancelled', 'neutral'] }

/** How much of the limit is used: owed on bills, and ordered on credit but not billed yet. */
export function CreditMeter({ c }: { c: Pick<CreditAccount, 'limit' | 'used' | 'committed' | 'after' | 'over' | 'near'> }) {
  if (!c.limit) return null
  const scale = Math.max(c.limit, c.after)
  const pct = (n: number) => `${Math.min(100, (n / scale) * 100)}%`
  return (
    <div className="mt-3">
      <div className="relative flex h-2.5 overflow-hidden rounded-full bg-s2" role="img" aria-label={`${money(c.after)} of ${money(c.limit)} used`}>
        <div className={cn('h-full', c.over ? 'bg-bad' : c.near ? 'bg-warn' : 'bg-accent')} style={{ width: pct(c.used) }} />
        {c.committed > 0 && <div className={cn('h-full border-l-2 border-surface opacity-50', c.over ? 'bg-bad' : c.near ? 'bg-warn' : 'bg-accent')} style={{ width: pct(c.committed) }} />}
        {c.after > c.limit && <div className="absolute inset-y-0 w-0.5 bg-ink" style={{ left: pct(c.limit) }} />}
      </div>
      <p className="mt-1.5 text-xs text-dim">
        {money(c.used)} owed{c.committed > 0 ? ` + ${money(c.committed)} ordered on credit` : ''} of {money(c.limit)}
        {c.over ? <b className="text-bad"> · {money(c.after - c.limit)} over the limit</b> : c.near ? <b className="text-warn"> · nearly used</b> : null}
      </p>
    </div>
  )
}

function Tile({ label, value, tone, sub }: { label: string; value: React.ReactNode; tone?: 'bad' | 'ok' | 'warn'; sub?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-s2 px-3 py-2.5">
      <p className="text-[11px] font-bold uppercase tracking-wider text-faint">{label}</p>
      <p className={cn('mt-0.5 break-words text-lg font-extrabold tabular-nums', figureSize(value), tone === 'bad' && 'text-bad', tone === 'ok' && 'text-ok', tone === 'warn' && 'text-warn')}>{value}</p>
      {sub && <p className="break-words text-xs text-dim">{sub}</p>}
    </div>
  )
}

/**
 * The credit this vendor gives the company (backend modules/procure/credit.js): limit, used,
 * available, overdue and advances; requests for more credit (the vendor decides them in its
 * portal); and debit and credit notes (the Super Admin approves them).
 */
export function VendorCredit({ vendorId }: { vendorId: string }) {
  const can = useCan()
  const qc = useQueryClient()
  const key = ['billing', 'vendor-credit', vendorId]
  const q = useQuery({ queryKey: key, queryFn: () => get<CreditAccount>(`/procure/vendors/${vendorId}/credit`) })
  const [asking, setAsking] = useState(false)
  const [noting, setNoting] = useState(false)
  const [cancelling, setCancelling] = useState<VendorNoteRow | null>(null)
  const done = () => refreshBilling(qc)
  const withdraw = useMutation({ mutationFn: (id: string) => post(`/procure/credit-requests/${id}/withdraw`), onSuccess: () => { toast.success('Request withdrawn'); done() }, onError: errMsg })
  const approve = useMutation({ mutationFn: (id: string) => post(`/procure/vendor-notes/${id}/approve`), onSuccess: () => { toast.success('Note approved: the bill is settled by it'); done() }, onError: errMsg })
  const apply = useMutation({
    mutationFn: () => post<{ moved: number }>(`/procure/vendors/${vendorId}/apply-credit`, {}),
    onSuccess: (r) => { toast.success(r.moved ? `${money(r.moved)} put on open bills` : 'Nothing to put on bills'); done() },
    onError: errMsg,
  })
  if (!q.data) return null
  const c = q.data
  const r = c.pendingRequest
  return (
    <section className="mt-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-sm font-extrabold">Credit from this vendor</h3>
        {c.over && <Badge tone="bad">Over the limit</Badge>}
        {can('vendors.edit') && c.portal && !r && (
          <Button size="sm" variant="secondary" onClick={() => setAsking(true)}>
            <ArrowUpCircle className="h-4 w-4" /> Ask for more credit
          </Button>
        )}
        {can('purchases.edit') && c.advance.onAccount > 0 && c.bills.length > 0 && (
          <Button size="sm" variant="secondary" loading={apply.isPending} onClick={() => apply.mutate()}>
            Put {money(c.advance.onAccount)} on bills
          </Button>
        )}
        {can('purchases.edit') && (
          <Button size="sm" variant="secondary" onClick={() => setNoting(true)}>
            <FileMinus className="h-4 w-4" /> Debit / credit note
          </Button>
        )}
      </div>
      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Credit limit" value={c.limit ? money(c.limit) : 'No limit'} sub={[c.isDefault && 'The company default, until it sets its own', daysToPay(c.days)].filter(Boolean).join(' · ')} />
        <Tile label="Available" value={c.available == null ? '–' : money(c.available)} tone={c.available != null && c.available < 0 ? 'bad' : c.near ? 'warn' : undefined} sub={c.usedPct != null ? `${c.usedPct}% used` : undefined} />
        <Tile label="Overdue" value={money(c.overdue.amount)} tone={c.overdue.amount > 0 ? 'bad' : undefined} sub={c.overdue.count ? `${c.overdue.count} bill${c.overdue.count === 1 ? '' : 's'}` : 'None'} />
        <Tile label="Not due yet" value={money(c.pending.amount)} sub={c.nextDue ? `Next due ${fmtDate(c.nextDue)}` : c.pending.count ? `${c.pending.count} bill${c.pending.count === 1 ? '' : 's'}` : 'None'} />
      </div>
      <CreditMeter c={c} />
      {(c.advance.onAccount > 0 || c.advance.onOrders > 0) && (
        <p className="mt-1 text-xs text-dim">
          Paid ahead: {[c.advance.onAccount > 0 && `${money(c.advance.onAccount)} on account`, c.advance.onOrders > 0 && `${money(c.advance.onOrders)} against orders not billed yet`].filter(Boolean).join(' · ')}
        </p>
      )}
      {c.limit > 0 && <p className="mt-1 text-xs text-dim">The limit holds: an order on credit, or a bill, that would take what you owe {c.vendorName} past {money(c.limit)} is refused. Paying in full is never refused.</p>}
      {!c.portal && <p className="mt-1 text-xs text-dim">This vendor has no portal login, so you set its credit limit yourself (Edit). With a login, the vendor approves any change.</p>}
      {r && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-s2 p-3 text-[13px]">
          <Badge tone="warn">Waiting for {c.vendorName}</Badge>
          <span className="flex-1">
            <b>{r.number}</b>: {money(r.additional)} more, to {money(r.requestedLimit)} · asked {fmtDate(r.date)}{r.raisedByName ? ` by ${r.raisedByName}` : ''}
            {r.reason && <span className="block text-xs text-dim">{r.reason}</span>}
          </span>
          {can('vendors.edit') && (
            <Button size="sm" variant="ghost" loading={withdraw.isPending} onClick={() => withdraw.mutate(r.id)}>
              <Undo2 className="h-4 w-4" /> Withdraw
            </Button>
          )}
        </div>
      )}
      {c.requests.filter((x) => x.status !== 'pending').length > 0 && (
        <ul className="mt-3 space-y-1 text-[13px]">
          {c.requests.filter((x) => x.status !== 'pending').slice(0, 5).map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={REQUEST_STATUS[x.status][1]}>{REQUEST_STATUS[x.status][0]}</Badge>
              <span className="text-dim">
                {x.number}: asked {money(x.requestedLimit)}
                {x.approvedLimit != null && x.status !== 'rejected' ? `, now ${money(x.approvedLimit)}` : ''}
                {x.decidedAt ? ` · ${fmtDate(x.decidedAt)}` : ''}
                {x.vendorNote ? ` · “${x.vendorNote}”` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      {c.notes.length > 0 && (
        <div className="mt-3 overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[560px] text-[13px]">
            <thead className="bg-s2 text-left text-xs font-bold text-dim">
              <tr>
                <th className="px-3 py-2">Note</th>
                <th className="px-3 py-2">Against</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2 text-right">Amount</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {c.notes.map((n) => (
                <tr key={n.id} className="border-t border-line">
                  <td className="px-3 py-2">
                    <b>{n.number}</b> <span className="text-xs text-faint">{n.label}{n.vendorRef ? ` ${n.vendorRef}` : ''}</span>
                    <span className="block text-xs text-dim">{fmtDate(n.date)} · {n.reason}</span>
                  </td>
                  <td className="px-3 py-2 text-dim">{n.billNumber || 'On account'}</td>
                  <td className="px-3 py-2"><Badge tone={NOTE_STATUS[n.status][1]}>{NOTE_STATUS[n.status][0]}</Badge></td>
                  <td className="px-3 py-2 text-right tabular-nums">{money(n.amount)}</td>
                  <td className="px-3 py-2 text-right">
                    <span className="inline-flex gap-1">
                      {n.status === 'pending' && can('settings.manage') && (
                        <Button size="sm" variant="secondary" loading={approve.isPending && approve.variables === n.id} onClick={() => approve.mutate(n.id)}>
                          <Check className="h-4 w-4" /> Approve
                        </Button>
                      )}
                      {((n.status === 'pending' && can('purchases.edit')) || (n.status === 'approved' && can('settings.manage'))) && (
                        <Button size="sm" variant="ghost" aria-label={`Cancel ${n.number}`} onClick={() => setCancelling(n)}>
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AskCreditDialog open={asking} c={c} onClose={() => setAsking(false)} onDone={done} />
      <NoteDialog open={noting} c={c} onClose={() => setNoting(false)} onDone={done} />
      <CancelNoteDialog note={cancelling} onClose={() => setCancelling(null)} onDone={done} />
    </section>
  )
}

/**
 * Ask the vendor for a higher limit. `initial`: what to fill in when it is first shown (the amount a refused order needs, and why); give it a new `key` to fill it in again.
 * When it closes the keyboard goes back to the button that opened it, or wherever `onCloseAutoFocus` says (a dialog that opens this one and closes first).
 */
export function AskCreditDialog({ open, c, onClose, onDone, initial, onCloseAutoFocus }: { open: boolean; c: Pick<CreditAccount, 'vendorId' | 'vendorName' | 'limit' | 'used'>; onClose: () => void; onDone: () => void; initial?: { additional: string; reason: string }; onCloseAutoFocus?: (e: Event) => void }) {
  const back = useOpenerFocus(open)
  const [f, setF] = useState(initial || { additional: '', reason: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const add = Math.round(Number(f.additional || 0) * 100)
  const m = useMutation({
    mutationFn: () => post<CreditRequest & { told: number }>(`/procure/vendors/${c.vendorId}/credit-requests`, { additional: Number(f.additional), reason: f.reason.trim() || undefined }),
    onSuccess: (r) => {
      if (r.told) toast.success(`Sent to ${c.vendorName}: the limit changes when they approve`)
      else toast.warning(`Request ${r.number} saved, but nobody at ${c.vendorName} could be told: their portal logins are off`)
      setF(initial || { additional: '', reason: '' })
      onDone()
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      errMsg(e)
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Ask ${c.vendorName} for more credit`}
      description={`Now ${c.limit ? money(c.limit) : 'no limit'}; owed ${money(c.used)}. ${c.vendorName} approves, approves part of it or rejects it in their portal.`}
      className="wrap-anywhere"
      onCloseAutoFocus={onCloseAutoFocus ?? back}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="ask-credit-form" disabled={add <= 0} loading={m.isPending}>Send request</Button>
        </>
      }
    >
      <form id="ask-credit-form" noValidate onSubmit={(e) => { e.preventDefault(); if (add > 0 && !m.isPending) m.mutate() }} className="grid gap-4">
        <Field label="How much more (₹)" error={errors.additional} hint={add > 0 ? `New limit ${money(c.limit + add)}` : undefined}>
          <Input inputMode="decimal" autoFocus value={f.additional} onChange={(e) => setF({ ...f, additional: rupeeInput(e.target.value) })} />
        </Field>
        <Field label="Why (they see this)" error={errors.reason}>
          <Textarea value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Season stock, a large project order…" />
        </Field>
      </form>
    </Dialog>
  )
}

const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10)

function NoteDialog({ open, c, onClose, onDone }: { open: boolean; c: CreditAccount; onClose: () => void; onDone: () => void }) {
  const can = useCan()
  const blank = { kind: 'debit_note' as VendorNoteRow['kind'], purchaseId: '', taxable: '', gstRate: '18', reason: '', vendorRef: '', date: today() }
  const [f, setF] = useState(blank)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const taxable = Math.round(Number(f.taxable || 0) * 100)
  const total = taxable + Math.round((taxable * Number(f.gstRate)) / 100)
  const m = useMutation({
    mutationFn: () =>
      post<VendorNoteRow>('/procure/vendor-notes', {
        kind: f.kind, vendorId: c.vendorId, purchaseId: f.purchaseId || undefined, taxable: Number(f.taxable), gstRate: Number(f.gstRate),
        reason: f.reason.trim(), vendorRef: f.kind === 'credit_note' ? f.vendorRef.trim() || undefined : undefined, date: f.date || undefined,
      }),
    onSuccess: (n) => {
      toast.success(n.status === 'approved' ? `${n.label} ${n.number} recorded and approved` : `${n.label} ${n.number} recorded: the Super Admin approves it`)
      setF(blank)
      onDone()
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      errMsg(e)
    },
  })
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`Debit or credit note · ${c.vendorName}`}
      description={can('settings.manage') ? 'It lowers what you owe this vendor. Yours is approved as you save it.' : 'It lowers what you owe this vendor once the Super Admin approves it.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={taxable <= 0 || f.reason.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>Save note</Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Kind" className="sm:col-span-2">
          <Segmented
            label="Kind"
            value={f.kind}
            onChange={(kind) => setF({ ...f, kind })}
            options={[
              { value: 'debit_note', label: 'Our debit note (returned, short, damaged)' },
              { value: 'credit_note', label: "Vendor's credit note" },
            ]}
          />
        </Field>
        <Field label="Against bill" error={errors.purchaseId} hint="Or on account: put it on bills later">
          <Select value={f.purchaseId} onChange={(e) => setF({ ...f, purchaseId: e.target.value })}>
            <option value="">On account (no bill)</option>
            {c.bills.map((b) => (
              <option key={b.id} value={b.id}>
                {b.number}{b.billNo ? ` · ${b.billNo}` : ''} · {money(b.balance)} left
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Date" error={errors.date}>
          <Input type="date" value={f.date} max={today()} onChange={(e) => setF({ ...f, date: e.target.value })} />
        </Field>
        <Field label="Taxable value (₹)" error={errors.taxable}>
          <Input inputMode="decimal" value={f.taxable} onChange={(e) => setF({ ...f, taxable: rupeeInput(e.target.value) })} />
        </Field>
        <Field label="GST" error={errors.gstRate} hint={taxable > 0 ? `Total ${money(total)}` : undefined}>
          <Select value={f.gstRate} onChange={(e) => setF({ ...f, gstRate: e.target.value })}>
            {['0', '5', '12', '18', '28'].map((g) => <option key={g} value={g}>{g}%</option>)}
          </Select>
        </Field>
        {f.kind === 'credit_note' && (
          <Field label="Vendor's note number" error={errors.vendorRef} className="sm:col-span-2">
            <Input value={f.vendorRef} maxLength={60} onChange={(e) => setF({ ...f, vendorRef: e.target.value })} />
          </Field>
        )}
        <Field label="Reason (the vendor sees this)" error={errors.reason} className="sm:col-span-2">
          <Textarea value={f.reason} maxLength={500} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="2 units damaged in transit, rate difference…" />
        </Field>
      </div>
    </Dialog>
  )
}

function CancelNoteDialog({ note, onClose, onDone }: { note: VendorNoteRow | null; onClose: () => void; onDone: () => void }) {
  const [why, setWhy] = useState('')
  const m = useMutation({
    mutationFn: () => post(`/procure/vendor-notes/${note!.id}/cancel`, { note: why.trim() }),
    onSuccess: () => { toast.success(`${note?.number} cancelled`); setWhy(''); onDone(); onClose() },
    onError: errMsg,
  })
  return (
    <Dialog
      open={!!note}
      onOpenChange={(o) => !o && onClose()}
      title={`Cancel ${note?.number || ''}?`}
      description={note?.status === 'approved' ? 'It comes off its bill again, so the bill is owed as before.' : 'It is dropped before anyone approves it.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Keep it</Button>
          <Button variant="danger" disabled={why.trim().length < 3} loading={m.isPending} onClick={() => m.mutate()}>Cancel note</Button>
        </>
      }
    >
      <Field label="Why">
        <Input autoFocus value={why} maxLength={500} onChange={(e) => setWhy(e.target.value)} />
      </Field>
    </Dialog>
  )
}

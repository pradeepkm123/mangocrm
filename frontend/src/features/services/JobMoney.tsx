import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FileText, IndianRupee, Pencil, Percent, Plus, Receipt, Trash2 } from 'lucide-react'
import { del, patch, post } from '@/lib/api'
import { fmtDateTime, inr, toRupees } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Field, Input, Segmented, Select, Textarea } from '@/components/ui/form'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/misc'
import { useJobAction } from './JobWorkflow'
import { JobFrame } from './JobBits'
import { ReceivedInto } from './AccountPick'
import { PAY_MODES, due as dueOf, type Job, type JobDetail } from './ops'
import { ProofFields, emptyProof, proofBody, useProofRule, type Proof } from '../payproof/ProofFields'

const clean = (v: string) => v.replace(/[^0-9.]/g, '')
const valid = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim()) && Number(v) > 0
const paise = (v: string) => Math.round(Number(v || 0) * 100)

/** Charges breakdown, extras, discount request/decision, collection and the work bill. `bare`: inside the ticket panel. */
export function MoneyPanel({ s, job, bare }: { s: Job; job?: JobDetail; bare?: boolean }) {
  const can = useCan()
  const me = useAuth((st) => st.profile?.user.id)
  const billing = useAuth((st) => st.profile?.features.includes('billing') || st.profile?.platformRole === 'superadmin')
  const confirm = useConfirm()
  const [dialog, setDialog] = useState<null | 'extra' | 'base' | 'discount' | 'decide' | 'collect' | 'bill'>(null)
  const removeExtra = useJobAction(s.id, (eid: string) => del(`/services/${s.id}/extras/${eid}`), 'Charge removed')
  const withdraw = useJobAction(s.id, () => del(`/services/${s.id}/discount-request`), 'Discount request withdrawn')
  const decline = useJobAction(s.id, (note?: string) => post(`/services/${s.id}/discount-decision`, { approve: false, note }), 'Discount declined')
  const due = dueOf(s)
  const open = !['Resolved', 'Cancelled'].includes(s.status)
  const parts = job?.parts
  const dr = s.discountRequest
  // Once the office has made the bill, its lines are the price: charges are locked.
  const billed = !!s.bill?.no
  const editable = open && !billed
  // Money in: what the office holds, what the crew collected, and what is still with them.
  const cols = job?.collections || []
  const collected = cols.reduce((a, c) => a + c.amount, 0)
  const withCrew = cols.filter((c) => c.status === 'with_collector')
  const toReceive = withCrew.reduce((a, c) => a + c.amount, 0)
  const holders = [...new Set(withCrew.map((c) => c.userId?.name).filter(Boolean))].join(', ')
  const handOver = useJobAction(s.id, () => post<{ total: number }>('/collections/confirm', { ids: withCrew.map((c) => c.id) }), (r) => `${inr(r.total)} received from ${holders || 'the technician'}`)
  const row = (k: string, v: ReactNode, cls = '') => (
    <div className={`flex items-center justify-between gap-2 ${cls}`}>
      <dt className="text-dim">{k}</dt>
      <dd className="tabular-nums">{v}</dd>
    </div>
  )
  return (
    <JobFrame bare={bare} title="Charges" label="Charges" icon={IndianRupee}>
      {job && (
        <div className="mb-4 grid grid-cols-2 gap-2" data-testid="payment-tiles">
          <Tile label="Charges" value={inr(s.charges - s.discount)} />
          <Tile label="Paid to office" value={inr(s.paid - toReceive)} tone="ok" />
          <Tile label="Collected by tech" value={inr(collected)} />
          <Tile label="To receive from tech" value={inr(toReceive)} tone={toReceive > 0 ? 'warn' : undefined} />
        </div>
      )}
      {job && toReceive > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-warn/30 bg-warn-d px-3 py-2.5 text-[13px] text-warn">
          <span className="min-w-0 flex-1">{inr(toReceive)} is still with {holders || 'the technician'}.</span>
          {job.can.confirmCollection && (
            <Button size="sm" loading={handOver.isPending} onClick={async () => (await confirm({ title: `Received ${inr(toReceive)} from ${holders || 'the technician'}?`, body: 'Confirms the hand-over of the cash or payment collected on this ticket.', confirm: 'Payment received' })).ok && handOver.mutate(undefined)}>
              Payment received
            </Button>
          )}
        </div>
      )}
      <dl className="space-y-2 text-[13.5px]">
        {billed ? (
          <div className="flex items-center justify-between gap-2">
            <dt className="text-dim">Bill #{s.bill!.no}</dt>
            <dd className="tabular-nums font-semibold">{inr(s.bill!.total)}</dd>
          </div>
        ) : (
        <>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-dim">Service charge</dt>
          <dd className="flex items-center gap-1 tabular-nums font-semibold">
            {inr(parts?.base ?? s.charges)}
            {editable && can('services.edit') && job && (
              <Button size="icon" variant="ghost" className="h-7 w-7" aria-label="Edit service charge" onClick={() => setDialog('base')}><Pencil className="h-3.5 w-3.5" /></Button>
            )}
          </dd>
        </div>
        {s.extras?.map((e) => (
          <div key={e.id} className="flex items-center justify-between gap-2">
            <dt className="min-w-0 truncate text-dim">+ {e.label}</dt>
            <dd className="flex items-center gap-1 tabular-nums">
              {inr(e.amount)}
              {editable && (e.by === me || job?.can.decide) && (
                <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={`Remove charge ${e.label}`} loading={removeExtra.isPending && removeExtra.variables === e.id} onClick={async () => (await confirm({ title: `Remove “${e.label}”?`, confirm: 'Remove', danger: true })).ok && removeExtra.mutate(e.id)}>
                  {!(removeExtra.isPending && removeExtra.variables === e.id) && <Trash2 className="h-3.5 w-3.5" />}
                </Button>
              )}
            </dd>
          </div>
        ))}
        {!!parts?.materials && row('Material used', inr(parts.materials))}
        </>
        )}
        {row('Total', inr(s.charges), 'border-t border-line pt-2 font-semibold')}
        {row('Discount', `− ${inr(s.discount)}`)}
        {row('Paid', <span className="text-ok">{inr(s.paid)}</span>)}
        <div className="flex justify-between border-t border-line pt-2 font-extrabold"><dt>Balance due</dt><dd className={due > 0 ? 'tabular-nums text-bad' : 'tabular-nums'}>{inr(due)}</dd></div>
      </dl>

      {dr?.status === 'pending' ? (
        <div className="mt-3 rounded-xl border border-warn/30 bg-warn-d p-3 text-[13px]">
          <p className="font-bold text-warn"><Percent className="mr-1 inline h-3.5 w-3.5" />Discount of {inr(dr.amount)} requested</p>
          <p className="mt-0.5 text-dim">{dr.requestedByName}: {dr.reason}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {job?.can.decide && <Button size="sm" onClick={() => setDialog('decide')}>Approve</Button>}
            {job?.can.decide && <Button size="sm" variant="secondary" loading={decline.isPending} onClick={async () => { const r = await confirm({ title: 'Decline the discount?', reason: { label: 'Note to the technician' }, confirm: 'Decline', danger: true }); if (r.ok) decline.mutate(r.reason) }}>Decline</Button>}
            {dr.requestedBy === me && <Button size="sm" variant="ghost" loading={withdraw.isPending} onClick={() => withdraw.mutate(undefined)}>Withdraw</Button>}
            {!job?.can.decide && dr.requestedBy !== me && <span className="text-xs text-dim">Waiting for a decision.</span>}
          </div>
        </div>
      ) : dr?.status === 'approved' ? (
        <div className="mt-3 rounded-xl border border-ok/30 bg-ok-d px-3 py-2.5 text-[13px]" data-testid="discount-approved">
          <p className="font-bold text-ok"><Percent className="mr-1 inline h-3.5 w-3.5" aria-hidden />Discount {inr(dr.approvedAmount)} approved by {dr.decidedByName || '—'}</p>
          <p className="mt-0.5 text-dim">Total {inr(s.charges - s.discount)}, paid {inr(s.paid)}{dr.note ? ` · ${dr.note}` : ''}</p>
        </div>
      ) : dr?.status === 'rejected' ? (
        <p className="mt-3 text-xs text-dim">Discount declined by {dr.decidedByName || '—'}{dr.note ? ` — ${dr.note}` : ''}</p>
      ) : null}

      {!!s.payments?.length && (
        <ul className="mt-3 space-y-1.5 border-t border-line pt-3 text-xs">
          {s.payments.map((p) => {
            const fc = job?.collections.find((c) => c.paymentId === p.id)
            const account = p.accountId && typeof p.accountId === 'object' ? p.accountId.name : null
            return (
              <li key={p.id} className="flex items-center justify-between gap-2">
                <span className="text-dim">{p.mode}{account && <> · <b className="font-bold uppercase tracking-wide">{account}</b></>} · {fmtDateTime(p.receivedAt)}{fc && <> · <Badge tone={fc.status === 'confirmed' ? 'ok' : 'warn'}>{fc.status === 'confirmed' ? 'Handed over' : `With ${fc.userId?.name || 'technician'}`}</Badge></>}</span>
                <b className="tabular-nums">{inr(p.amount)}</b>
              </li>
            )
          })}
        </ul>
      )}

      {job && (
        <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
          {job.can.collect && due > 0 && !['New', 'Cancelled'].includes(s.status) && (
            <Button size="sm" onClick={() => setDialog('collect')}><IndianRupee className="h-4 w-4" /> {can('payments.create') ? 'Record payment' : 'Collect payment'}</Button>
          )}
          {editable && job.can.work && <Button size="sm" variant="secondary" onClick={() => setDialog('extra')}><Plus className="h-4 w-4" /> Extra charge</Button>}
          {open && job.can.crew && due > 0 && dr?.status !== 'pending' && <Button size="sm" variant="secondary" onClick={() => setDialog('discount')}><Percent className="h-4 w-4" /> Ask for discount</Button>}
          {s.billDocId ? (
            can('billing.view') ? (
              <Link to={`/billing/${s.billDocId.id}`} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-bold text-accent hover:bg-hover"><Receipt className="h-4 w-4" /> Invoice {s.billDocId.number} · {s.billDocId.status}</Link>
            ) : (
              <span className="inline-flex h-8 items-center gap-1.5 text-xs font-bold text-dim"><Receipt className="h-4 w-4" /> Invoice {s.billDocId.number}</span>
            )
          ) : (
            // With an office bill, the GST invoice is made from its lines in Bill & quotation.
            job.can.bill && billing && !billed && s.billing !== 'office' && s.status !== 'Cancelled' && s.charges > 0 && (
              <Button size="sm" variant="secondary" onClick={() => setDialog('bill')}><FileText className="h-4 w-4" /> Create work bill</Button>
            )
          )}
        </div>
      )}

      {dialog === 'extra' && <ExtraDialog s={s} onClose={() => setDialog(null)} />}
      {dialog === 'base' && <BaseDialog s={s} base={parts?.base ?? s.charges} onClose={() => setDialog(null)} />}
      {dialog === 'discount' && <DiscountDialog s={s} onClose={() => setDialog(null)} />}
      {dialog === 'decide' && <DecideDialog s={s} onClose={() => setDialog(null)} />}
      {dialog === 'collect' && (
        <CollectDialog
          s={s}
          office={can('payments.create')}
          // Paying the rest closes finished work when no office bill or material issue holds it.
          completes={s.status === 'Awaiting Payment' && !job?.awaitingBill && !job?.issues.some((i) => i.status !== 'closed')}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'bill' && <WorkBillDialog s={s} onClose={() => setDialog(null)} />}
    </JobFrame>
  )
}

function Tile({ label, value, tone }: { label: string; value: ReactNode; tone?: 'ok' | 'warn' }) {
  return (
    <div className="rounded-xl border border-line bg-s2/60 px-3 py-2">
      <p className="truncate text-[11px] font-bold uppercase tracking-wide text-faint">{label}</p>
      <p className={`text-[15px] font-extrabold tabular-nums ${tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : ''}`}>{value}</p>
    </div>
  )
}

function Footer({ onClose, label, ok, loading, onClick }: { onClose: () => void; label: string; ok: boolean; loading: boolean; onClick: () => void }) {
  return <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button disabled={!ok} loading={loading} onClick={onClick}>{label}</Button></>
}

function ExtraDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const [label, setLabel] = useState('')
  const [amount, setAmount] = useState('')
  const m = useJobAction(s.id, () => post(`/services/${s.id}/extras`, { label: label.trim(), amount: Number(amount) }), 'Charge added')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Add extra charge" description="Added to what the customer pays." footer={<Footer onClose={onClose} label="Add charge" ok={!!label.trim() && valid(amount)} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })} />}>
      <div className="space-y-4">
        <Field label="What is it for?"><Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={160} placeholder="e.g. Extra cabling, ladder hire" autoFocus /></Field>
        <Field label="Amount (₹)"><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(clean(e.target.value))} /></Field>
      </div>
    </Dialog>
  )
}

function BaseDialog({ s, base, onClose }: { s: Job; base: number; onClose: () => void }) {
  const can = useCan()
  const [amount, setAmount] = useState(toRupees(base))
  const m = useJobAction(s.id, () => patch(`/services/${s.id}`, { charges: Number(amount || 0) }), 'Service charge updated')
  const lower = paise(amount) < base && !can('services.assign')
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Service charge" description="Labour / visit charge. Extras and material are added on top." footer={<Footer onClose={onClose} label="Save" ok={/^\d+(\.\d{1,2})?$/.test(amount) && !lower} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })} />}>
      <Field label="Amount (₹)" error={lower ? 'Lowering the charge needs approval — ask for a discount instead' : undefined}>
        <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(clean(e.target.value))} autoFocus />
      </Field>
    </Dialog>
  )
}

function DiscountDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const max = dueOf(s)
  const m = useJobAction(s.id, () => post(`/services/${s.id}/discount-request`, { amount: Number(amount), reason: reason.trim() }), 'Discount request sent for approval')
  const over = paise(amount) > max
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Ask for a discount" description={`Balance due ${inr(max)}. The amount applies only if it is approved.`} footer={<Footer onClose={onClose} label="Send request" ok={valid(amount) && !over && reason.trim().length >= 3} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })} />}>
      <div className="space-y-4">
        <Field label="Discount (₹)" error={over ? 'More than the balance due' : undefined}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(clean(e.target.value))} autoFocus /></Field>
        <Field label="Reason"><Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} className="min-h-16" /></Field>
      </div>
    </Dialog>
  )
}

function DecideDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const dr = s.discountRequest!
  const [amount, setAmount] = useState(toRupees(dr.amount))
  const [note, setNote] = useState('')
  const max = dueOf(s)
  const m = useJobAction(s.id, () => post(`/services/${s.id}/discount-decision`, { approve: true, amount: Number(amount), note: note.trim() || undefined }), 'Discount approved')
  const over = paise(amount) > max
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Approve discount" description={`${dr.requestedByName}: ${dr.reason}`} footer={<Footer onClose={onClose} label={`Approve ${valid(amount) ? inr(paise(amount)) : ''}`} ok={valid(amount) && !over} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })} />}>
      <div className="space-y-4">
        <Field label="Approved amount (₹)" hint={`Requested ${inr(dr.amount)} · balance due ${inr(max)}`} error={over ? 'More than the balance due' : undefined}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(clean(e.target.value))} /></Field>
        <Field label="Note to the technician"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
      </div>
    </Dialog>
  )
}

function CollectDialog({ s, office, completes, onClose }: { s: Job; office: boolean; completes: boolean; onClose: () => void }) {
  const max = dueOf(s)
  const [amount, setAmount] = useState(toRupees(max))
  const [mode, setMode] = useState<string>(office ? 'UPI' : 'Cash')
  const [proof, setProof] = useState<Proof>(emptyProof)
  const [accountId, setAccountId] = useState('')
  const rule = useProofRule(mode)
  const m = useJobAction(s.id, () => post<{ resolved: boolean; message?: string }>(`/services/${s.id}/settle`, { amount: Number(amount), mode, ...proofBody(proof), accountId: accountId || undefined }), (r) =>
    r.resolved ? 'Payment recorded — ticket resolved' : r.message || 'Payment recorded',
  )
  const over = paise(amount) > max
  const label = completes && valid(amount) && paise(amount) === max ? 'Payment received & complete work' : `Save ${valid(amount) && !over ? inr(paise(amount), { decimals: true }) : ''}`
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={office ? 'Record payment' : 'Collect payment'} description={`Balance due ${inr(max, { decimals: true })}${completes ? '. Receiving all of it resolves the ticket.' : ''}`} footer={<Footer onClose={onClose} label={label} ok={valid(amount) && !over && !(rule.required && !proof.files.length)} loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: onClose })} />}>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Amount (₹)" className="col-span-2" error={over ? 'More than the balance due' : undefined}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(clean(e.target.value))} autoFocus /></Field>
        <Field label="Mode"><Select value={mode} onChange={(e) => setMode(e.target.value)}>{PAY_MODES.map((x) => <option key={x}>{x}</option>)}</Select></Field>
        <ReceivedInto value={accountId} onChange={setAccountId} mode={mode} />
        <ProofFields mode={mode} value={proof} onChange={setProof} partyId={typeof s.customerId === 'object' ? s.customerId?.id : undefined} className="col-span-2" />
      </div>
      {!office && <p className="mt-4 rounded-xl bg-s2 px-3 py-2 text-xs text-dim">This amount stays with you until accounts confirm the hand-over. It shows on your My Jobs page.</p>}
    </Dialog>
  )
}

export function WorkBillDialog({ s, onClose }: { s: Job; onClose: () => void }) {
  const [gst, setGst] = useState<'yes' | 'no'>('yes')
  const [notes, setNotes] = useState('')
  const [doc, setDoc] = useState<{ id: string; number: string; total: number } | null>(null)
  const m = useJobAction(s.id, () => post<{ doc: { id: string; number: string; total: number } }>(`/services/${s.id}/workbill`, { gst: gst === 'yes', notes: notes.trim() || undefined }), (r) => `Invoice ${r.doc.number} created`)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={s.bill?.no ? 'GST invoice' : 'Create work bill'}
      description={s.bill?.no ? `A GST invoice from the lines of Bill #${s.bill.no}. Payments already received are linked to it.` : 'A GST invoice from this ticket: service charge, extra charges and charged material. Payments already received are linked to it.'}
      footer={doc ? <Button onClick={onClose}>Close</Button> : <Footer onClose={onClose} label="Create invoice" ok loading={m.isPending} onClick={() => m.mutate(undefined, { onSuccess: (r) => setDoc(r.doc) })} />}
    >
      {doc ? (
        <p className="text-[13.5px]">Invoice <Link className="font-bold text-accent" to={`/billing/${doc.id}`}>{doc.number}</Link> for {inr(doc.total)} is ready.</p>
      ) : (
        <div className="space-y-4">
          <Field label="Tax">
            <Segmented value={gst} onChange={setGst} options={[{ value: 'yes', label: 'GST invoice (amounts include GST)' }, { value: 'no', label: 'Without GST' }]} />
          </Field>
          <Field label="Notes on the invoice"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} className="min-h-14" placeholder={`Work bill for ${s.kind.toLowerCase()} #${s.ticketNo}`} /></Field>
          <p className="text-xs text-dim">Total {inr(s.charges)} · discount {inr(s.discount)} · paid {inr(s.paid)}. The invoice total is rounded to the rupee.</p>
        </div>
      )}
    </Dialog>
  )
}

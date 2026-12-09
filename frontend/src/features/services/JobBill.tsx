import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FilePlus2, FileText, Plus, Printer, Receipt, ReceiptText, Save, Trash2 } from 'lucide-react'
import { post, put } from '@/lib/api'
import { fmtDate, fmtDateTime, inr, toRupees } from '@/lib/utils'
import { Button, buttonClass } from '@/components/ui/button'
import { Input, Select, Textarea } from '@/components/ui/form'
import { useConfirm } from '@/components/ui/dialog'
import { Badge } from '@/components/ui/misc'
import { useAuth, useCan } from '@/store/auth'
import { useJobAction } from './JobWorkflow'
import { WorkBillDialog } from './JobMoney'
import { JobFrame } from './JobBits'
import { due, lineAmount, type BillLine, type Job, type JobDetail } from './ops'

const GST = [0, 5, 12, 18, 28]
type Row = { label: string; qty: string; unit: string; rate: string; gstRate: number; productId?: string }
const toRow = (l: BillLine): Row => ({ label: l.label, qty: String(l.qty), unit: l.unit || '', rate: toRupees(l.rate), gstRate: l.gstRate ?? 18, productId: l.productId })
const money = (v: string) => /^\d+(\.\d{1,2})?$/.test(v.trim())
const qtyOk = (v: string) => /^\d+(\.\d{1,3})?$/.test(v.trim()) && Number(v) > 0
const rowAmount = (r: Row) => (qtyOk(r.qty) && money(r.rate) ? lineAmount({ qty: Number(r.qty), rate: Math.round(Number(r.rate) * 100) }) : 0)
const payload = (rows: Row[], notes: string) => ({
  lines: rows.map((r) => ({ label: r.label.trim(), qty: Number(r.qty), unit: r.unit.trim() || undefined, rate: Number(r.rate), gstRate: r.gstRate, productId: r.productId })),
  notes: notes.trim() || undefined,
})

/**
 * Office billing on a ticket: the quotation the office prepares from the work done, converted into
 * the ticket's numbered bill (its total becomes the charges, then payment). Shown when the ticket
 * was sent for office billing, or once a quotation or bill exists. `bare`: inside the ticket panel.
 */
export function BillPanel({ s, job, bare }: { s: Job; job: JobDetail; bare?: boolean }) {
  if (!(s.billing === 'office' || s.bill?.no || s.quote?.lines?.length)) return null
  return (
    <JobFrame bare={bare} title="Bill & quotation" label="Bill & quotation" icon={ReceiptText}>
      {s.bill?.no ? <BillView s={s} job={job} /> : job.can.quote ? <QuoteEditor s={s} job={job} /> : <QuoteReadOnly s={s} job={job} />}
    </JobFrame>
  )
}

function Lines({ lines }: { lines: BillLine[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-wide text-faint">
            <th className="pb-1.5 font-bold">Item</th>
            <th className="pb-1.5 text-right font-bold">Qty</th>
            <th className="pb-1.5 text-right font-bold">Rate</th>
            <th className="pb-1.5 text-right font-bold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i} className="border-t border-line">
              <td className="py-1.5 pr-2">{l.label}{l.gstRate != null && <span className="ml-1 text-[11px] text-faint">GST {l.gstRate}%</span>}</td>
              <td className="py-1.5 text-right tabular-nums">{l.qty}{l.unit ? ` ${l.unit}` : ''}</td>
              <td className="py-1.5 text-right tabular-nums">{inr(l.rate, { decimals: true })}</td>
              <td className="py-1.5 text-right font-semibold tabular-nums">{inr(lineAmount(l), { decimals: true })}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function BillView({ s, job }: { s: Job; job: JobDetail }) {
  const b = s.bill!
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="info">Bill #{b.no}</Badge>
        <span className="text-xs text-dim">by {b.byName || '—'} · {fmtDateTime(b.at)}</span>
        <Link to={`/services/${s.id}/print?doc=bill`} target="_blank" className={buttonClass({ variant: 'secondary', size: 'sm', className: 'ml-auto' })}><Printer className="h-4 w-4" /> Print bill</Link>
      </div>
      <Lines lines={b.lines} />
      <div className="flex justify-between border-t border-line pt-2 text-[13.5px] font-extrabold"><span>Bill total</span><span className="tabular-nums">{inr(b.total, { decimals: true })}</span></div>
      {b.notes && <p className="text-xs text-dim">{b.notes}</p>}
      <p data-testid="bill-status" className={`rounded-xl px-3 py-2 text-[13px] ${due(s) > 0 ? 'bg-warn-d text-warn' : 'bg-ok-d text-ok'}`}>
        Billed on {fmtDate(b.at)} · {due(s) > 0
          ? <>waiting for the customer’s payment of <b className="tabular-nums">{inr(due(s), { decimals: true })}</b>. Record it under Charges{s.status === 'Awaiting Payment' ? '; receiving all of it completes the work' : ''}.</>
          : 'paid in full.'}
      </p>
      <GstInvoice s={s} job={job} />
    </div>
  )
}

/** The GST invoice made from the bill's lines; the ticket's later payments are recorded against it. */
function GstInvoice({ s, job }: { s: Job; job: JobDetail }) {
  const can = useCan()
  const billingOn = useAuth((st) => st.profile?.features.includes('billing') || st.profile?.platformRole === 'superadmin')
  const [open, setOpen] = useState(false)
  if (!billingOn) return null
  const inv = s.billDocId
  if (!inv && !(job.can.bill && s.status !== 'Cancelled')) return null
  return (
    <div className="rounded-xl border border-line bg-s2/50 p-3">
      <p className="text-[11px] font-extrabold uppercase tracking-wider text-faint">GST invoice</p>
      {inv ? (
        <p className="mt-1 flex flex-wrap items-center gap-2 text-[13px]">
          {can('billing.view') ? (
            <Link to={`/billing/${inv.id}`} className="inline-flex items-center gap-1.5 font-bold text-accent hover:underline"><Receipt className="h-4 w-4" /> Invoice {inv.number}</Link>
          ) : (
            <span className="inline-flex items-center gap-1.5 font-bold"><Receipt className="h-4 w-4" /> Invoice {inv.number}</span>
          )}
          <Badge tone={inv.status === 'Paid' ? 'ok' : inv.status === 'Partially Paid' ? 'warn' : 'neutral'}>{inv.status}</Badge>
        </p>
      ) : (
        <>
          <p className="mt-1 text-xs text-dim">Uses the lines above (rates treated as including GST), links it to this ticket, and marks it paid when the ticket’s payment is received.</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => setOpen(true)}><FileText className="h-4 w-4" /> Make GST invoice from these lines</Button>
        </>
      )}
      {open && <WorkBillDialog s={s} onClose={() => setOpen(false)} />}
    </div>
  )
}

function QuoteReadOnly({ s, job }: { s: Job; job: JobDetail }) {
  const q = s.quote
  if (!q?.lines?.length) return <p className="text-[13px] text-dim">{job.awaitingBill ? 'Work is done. The office will price it and make the bill.' : 'The office makes the bill once the work is done.'}</p>
  return (
    <div className="space-y-3">
      <p className="text-xs text-dim">Quotation saved by {q.savedByName || '—'}{q.savedAt ? ` · ${fmtDateTime(q.savedAt)}` : ''}</p>
      <Lines lines={q.lines} />
      <div className="flex justify-between border-t border-line pt-2 text-[13.5px] font-extrabold"><span>Quotation total</span><span className="tabular-nums">{inr(q.lines.reduce((a, l) => a + lineAmount(l), 0), { decimals: true })}</span></div>
    </div>
  )
}

function QuoteEditor({ s, job }: { s: Job; job: JobDetail }) {
  const confirm = useConfirm()
  const start = s.quote?.lines?.length ? s.quote.lines : job.quoteSuggest
  const [rows, setRows] = useState<Row[]>(() => start.map(toRow))
  const [notes, setNotes] = useState(s.quote?.notes || '')
  const save = useJobAction(s.id, () => put(`/services/${s.id}/quote`, payload(rows, notes)), 'Quotation saved')
  const bill = useJobAction(s.id, () => post<{ bill: { no: number }; status: string }>(`/services/${s.id}/bill`, payload(rows, notes)), (r) => (r.status === 'Resolved' ? `Bill #${r.bill.no} made — nothing due, ticket resolved` : `Bill #${r.bill.no} made — ready for payment`))
  const total = rows.reduce((a, r) => a + rowAmount(r), 0)
  const bad = rows.some((r) => !r.label.trim() || !qtyOk(r.qty) || !money(r.rate))
  const ok = rows.length > 0 && !bad
  const floor = (s.discount || 0) + (s.paid || 0)
  const belowPaid = total < floor
  const workDone = s.status === 'Awaiting Payment'
  const setRow = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...p } : r)))
  const saved = s.quote?.savedAt
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {job.awaitingBill ? <Badge tone="info">Waiting for the office bill</Badge> : <Badge>Quotation</Badge>}
        {saved && <span className="text-xs text-dim">Saved by {s.quote?.savedByName || '—'} · {fmtDateTime(saved)}</span>}
      </div>
      <ul className="space-y-2" aria-label="Quotation lines">
        {rows.map((r, i) => (
          <li key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-xl border border-line bg-s2/50 p-2.5">
            <Input value={r.label} onChange={(e) => setRow(i, { label: e.target.value })} maxLength={200} placeholder="Item or work" aria-label={`Line ${i + 1} item`} className="h-9" />
            <Button size="icon" variant="ghost" className="h-9 w-9" aria-label={`Remove line ${i + 1}`} onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}><Trash2 className="h-4 w-4" /></Button>
            <div className="col-span-2 grid grid-cols-[4.5rem_4.5rem_1fr_5rem] items-center gap-2">
              <Input inputMode="decimal" value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value.replace(/[^0-9.]/g, '') })} aria-label={`Line ${i + 1} quantity`} className="h-9" placeholder="Qty" />
              <Input value={r.unit} onChange={(e) => setRow(i, { unit: e.target.value })} maxLength={20} aria-label={`Line ${i + 1} unit`} className="h-9" placeholder="Unit" />
              <Input inputMode="decimal" value={r.rate} onChange={(e) => setRow(i, { rate: e.target.value.replace(/[^0-9.]/g, '') })} aria-label={`Line ${i + 1} rate in rupees, GST included`} className="h-9" placeholder="Rate ₹ (incl. GST)" />
              <Select value={String(r.gstRate)} onChange={(e) => setRow(i, { gstRate: Number(e.target.value) })} aria-label={`Line ${i + 1} GST`} className="h-9">
                {GST.map((g) => <option key={g} value={g}>{g}%</option>)}
              </Select>
            </div>
            <p className="col-span-2 text-right text-xs font-bold tabular-nums text-dim">{inr(rowAmount(r), { decimals: true })}</p>
          </li>
        ))}
      </ul>
      <Button size="sm" variant="ghost" onClick={() => setRows((rs) => [...rs, { label: '', qty: '1', unit: 'Nos', rate: '', gstRate: 18 }])}><Plus className="h-4 w-4" /> Add line</Button>
      <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} className="min-h-14" placeholder="Notes on the bill (warranty, terms…)" aria-label="Notes" />
      <div className="flex justify-between border-t border-line pt-2 text-[13.5px] font-extrabold"><span>Total (incl. GST)</span><span className="tabular-nums">{inr(total, { decimals: true })}</span></div>
      {belowPaid && ok && <p className="text-xs text-bad">The total is less than the {inr(floor)} already paid or discounted.</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={!ok} loading={save.isPending} onClick={() => save.mutate(undefined)}><Save className="h-4 w-4" /> Save quotation</Button>
        <Button
          size="sm"
          disabled={!ok || belowPaid || !workDone}
          loading={bill.isPending}
          title={workDone ? undefined : 'Available once the work is done'}
          onClick={async () => (await confirm({ title: `Make the bill for ${inr(total, { decimals: true })}?`, body: 'It gets the next bill number and its total becomes the ticket’s charges. It cannot be changed afterwards.', confirm: 'Convert to bill' })).ok && bill.mutate(undefined)}
        >
          <FilePlus2 className="h-4 w-4" /> Convert to bill
        </Button>
        {s.quote?.lines?.length ? <Link to={`/services/${s.id}/print?doc=quote`} target="_blank" className={buttonClass({ variant: 'ghost', size: 'sm' })}><Printer className="h-4 w-4" /> Print quotation</Link> : null}
      </div>
      {!workDone && <p className="text-xs text-dim">The bill is made once the work is done. You can save the quotation now.</p>}
    </div>
  )
}

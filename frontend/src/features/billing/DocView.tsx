import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Ban, Check, FileOutput, IndianRupee, Pencil, Printer, Send, Trash2, X } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { DOC_LABEL, type BillingDoc } from '@/lib/types'
import { rupeesInWords } from '@/lib/money'
import { fmtDate, fmtDateTime, inr } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { statusTone } from './BillingPage'
import { PaymentDialog } from './PaymentDialog'

export default function DocView() {
  const { id = '' } = useParams()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const can = useCan()
  const confirm = useConfirm()
  const tenant = useAuth((s) => s.profile?.tenant)
  const [pay, setPay] = useState(false)
  const { data: d, isLoading, error, refetch } = useQuery({ queryKey: ['doc', id], queryFn: () => get<BillingDoc>(`/billing/docs/${id}`) })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['doc', id] })
    qc.invalidateQueries({ queryKey: ['billing'] })
  }
  const status = useMutation({ mutationFn: (s: string) => post(`/billing/docs/${id}/status`, { status: s }), onSuccess: (_r, s) => { toast.success(`Marked ${s.toLowerCase()}`); refresh() }, onError: errMsg })
  const convert = useMutation({ mutationFn: (to: string) => post<BillingDoc>(`/billing/docs/${id}/convert`, { to }), onSuccess: (n) => { toast.success(`Created ${n.number}`); refresh(); navigate(`/billing/${n.id}`) }, onError: errMsg })
  const removePayment = useMutation({ mutationFn: (pid: string) => del(`/payments/${pid}`), onSuccess: () => { toast.success('Payment removed'); refresh() }, onError: errMsg })
  const remove = useMutation({ mutationFn: () => del(`/billing/docs/${id}`), onSuccess: () => { toast.success('Deleted'); qc.invalidateQueries({ queryKey: ['billing'] }); navigate('/billing') }, onError: errMsg })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !d) return <SkeletonRows rows={10} />
  const s = tenant?.settings
  const closed = ['Cancelled', 'Converted'].includes(d.status)
  const editable = !closed && d.status !== 'Paid' && d.amountPaid === 0
  const balance = d.totals.grandTotal - d.amountPaid

  return (
    <div className="page-in">
      <div className="no-print">
        <Link to={`/billing?tab=${d.type}`} className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
          <ArrowLeft className="h-4 w-4" /> {DOC_LABEL[d.type]}s
        </Link>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{d.number}</h1>
          <Badge tone={statusTone(d.status)}>{d.status}</Badge>
          <span className="flex-1" />
          <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / PDF</Button>
          {can('billing.edit') && editable && <Button variant="secondary" onClick={() => navigate(`/billing/${id}/edit`)}><Pencil className="h-4 w-4" /> Edit</Button>}
          {can('billing.edit') && d.type !== 'invoice' && d.status === 'Draft' && <Button variant="secondary" onClick={() => status.mutate('Sent')}><Send className="h-4 w-4" /> Mark sent</Button>}
          {can('billing.approve') && d.type === 'quotation' && ['Draft', 'Sent'].includes(d.status) && (
            <>
              <Button variant="secondary" onClick={() => status.mutate('Rejected')}><X className="h-4 w-4" /> Reject</Button>
              <Button onClick={() => status.mutate('Approved')}><Check className="h-4 w-4" /> Approve</Button>
            </>
          )}
          {can('billing.create') && ((d.type === 'quotation' && d.status === 'Approved') || (d.type === 'proforma' && !closed)) && (
            <Button onClick={() => convert.mutate('invoice')} loading={convert.isPending}><FileOutput className="h-4 w-4" /> Convert to invoice</Button>
          )}
          {can('payments.create') && d.type === 'invoice' && balance > 0 && d.status !== 'Cancelled' && <Button onClick={() => setPay(true)}><IndianRupee className="h-4 w-4" /> Record payment</Button>}
          {can('billing.edit') && !closed && d.amountPaid === 0 && (
            <Button variant="ghost" onClick={async () => (await confirm({ title: `Cancel ${d.number}?`, body: 'Cancelled documents stay in the numbering sequence.', confirm: 'Cancel document', danger: true })).ok && status.mutate('Cancelled')}>
              <Ban className="h-4 w-4" /> Cancel
            </Button>
          )}
          {can('billing.delete') && d.amountPaid === 0 && (d.type !== 'invoice' || d.status === 'Cancelled') && (
            <Button variant="ghost" aria-label="Delete" onClick={async () => (await confirm({ title: `Delete ${d.number}?`, confirm: 'Delete', danger: true })).ok && remove.mutate()}><Trash2 className="h-4 w-4" /></Button>
          )}
        </div>
      </div>

      {/* Printable document */}
      <article className="mx-auto max-w-4xl rounded-panel border border-line bg-white p-8 text-[13px] text-[#15141f] shadow-panel print:border-0 print:p-0 print:shadow-none">
        <header className="flex flex-wrap justify-between gap-6 border-b border-[#e7e5f1] pb-5">
          <div>
            <h2 className="text-xl font-extrabold">{s?.legalName || tenant?.name}</h2>
            {s?.address && <p className="max-w-xs whitespace-pre-line text-[#5f5d73]">{s.address}</p>}
            <p className="text-[#5f5d73]">{[s?.state, s?.phone, s?.email].filter(Boolean).join(' · ')}</p>
            {s?.gstin && <p className="mt-1 font-bold">GSTIN: {s.gstin}</p>}
          </div>
          <div className="text-right">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6d4aff]">{d.type === 'invoice' ? (d.customerSnapshot.gstin ? 'Tax invoice' : 'Invoice') : DOC_LABEL[d.type]}</p>
            <p className="text-lg font-extrabold">{d.number}</p>
            <p className="text-[#5f5d73]">Date: {fmtDate(d.date)}</p>
            {d.dueDate && <p className="text-[#5f5d73]">Due: {fmtDate(d.dueDate)}</p>}
            {d.validUntil && <p className="text-[#5f5d73]">Valid until: {fmtDate(d.validUntil)}</p>}
          </div>
        </header>
        <section className="grid gap-4 border-b border-[#e7e5f1] py-4 sm:grid-cols-2">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Bill to</p>
            <p className="font-bold">{d.customerSnapshot.name}</p>
            {d.customerSnapshot.company && <p>{d.customerSnapshot.company}</p>}
            {d.customerSnapshot.address && <p className="whitespace-pre-line text-[#5f5d73]">{d.customerSnapshot.address}</p>}
            <p className="text-[#5f5d73]">{[d.customerSnapshot.state, d.customerSnapshot.phone].filter(Boolean).join(' · ')}</p>
            {d.customerSnapshot.gstin && <p className="font-bold">GSTIN: {d.customerSnapshot.gstin}</p>}
          </div>
          <div className="sm:text-right">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Place of supply</p>
            <p>{d.customerSnapshot.state || s?.state || '—'} {d.interState ? '(Inter-state · IGST)' : '(Intra-state · CGST + SGST)'}</p>
          </div>
        </section>
        <div className="overflow-x-auto">
          <table className="mt-4 w-full min-w-[640px]">
            <thead>
              <tr className="border-b border-[#e7e5f1] text-left text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">
                <th className="py-2">#</th><th className="py-2">Item</th><th className="py-2">HSN/SAC</th><th className="py-2 text-right">Qty</th><th className="py-2 text-right">Rate</th><th className="py-2 text-right">Disc</th><th className="py-2 text-right">Taxable</th><th className="py-2 text-right">GST</th><th className="py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {d.items.map((i, n) => (
                <tr key={n} className="border-b border-[#f1f0f8]">
                  <td className="py-2 text-[#9a98ad]">{n + 1}</td>
                  <td className="py-2 font-semibold">{i.name}</td>
                  <td className="py-2">{i.hsn || '—'}</td>
                  <td className="py-2 text-right tabular-nums">{i.qty} {i.unit}</td>
                  <td className="py-2 text-right tabular-nums">{inr(i.unitPrice, { decimals: true })}</td>
                  <td className="py-2 text-right tabular-nums">{i.discountPct ? `${i.discountPct}%` : '—'}</td>
                  <td className="py-2 text-right tabular-nums">{inr(i.taxable, { decimals: true })}</td>
                  <td className="py-2 text-right tabular-nums">{i.gstRate}%</td>
                  <td className="py-2 text-right font-semibold tabular-nums">{inr(i.total, { decimals: true })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <section className="mt-4 grid gap-6 sm:grid-cols-2">
          <div className="space-y-3">
            <p className="font-semibold">{rupeesInWords(d.totals.grandTotal)}</p>
            {d.notes && <div><p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Notes</p><p className="whitespace-pre-line">{d.notes}</p></div>}
            {d.terms && <div><p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Terms</p><p className="whitespace-pre-line text-[#5f5d73]">{d.terms}</p></div>}
          </div>
          <dl className="space-y-1.5">
            {[
              ['Taxable value', d.totals.taxable],
              ...(d.interState ? [['IGST', d.totals.igst]] : [['CGST', d.totals.cgst], ['SGST', d.totals.sgst]]),
              ...(d.extraDiscount ? [['Extra discount', -d.extraDiscount]] : []),
              ['Round off', d.totals.roundOff],
            ].map(([k, v]) => (
              <div key={k as string} className="flex justify-between"><dt className="text-[#5f5d73]">{k}</dt><dd className="tabular-nums">{inr(v as number, { decimals: true })}</dd></div>
            ))}
            <div className="flex justify-between border-t border-[#e7e5f1] pt-2 text-lg font-extrabold"><dt>Total</dt><dd className="tabular-nums">{inr(d.totals.grandTotal, { decimals: true })}</dd></div>
            {d.type === 'invoice' && (
              <>
                <div className="flex justify-between text-[#12a36b]"><dt>Paid</dt><dd className="tabular-nums">{inr(d.amountPaid, { decimals: true })}</dd></div>
                <div className="flex justify-between font-bold"><dt>Balance</dt><dd className="tabular-nums">{inr(balance, { decimals: true })}</dd></div>
              </>
            )}
          </dl>
        </section>
        <footer className="mt-10 flex justify-end">
          <div className="text-center">
            <div className="mb-1 h-12" />
            <p className="border-t border-[#e7e5f1] pt-1 text-xs text-[#5f5d73]">Authorised signatory · {s?.legalName || tenant?.name}</p>
          </div>
        </footer>
      </article>

      {d.type === 'invoice' && !!d.payments?.length && (
        <Panel title="Payment history" className="no-print mx-auto mt-4 max-w-4xl">
          <ul className="divide-y divide-line">
            {d.payments.map((p) => (
              <li key={p.id} className="flex items-center gap-3 py-2.5 text-[13.5px]">
                <b className="tabular-nums">{inr(p.amount, { decimals: true })}</b>
                <span className="flex-1 text-dim">{p.mode}{p.reference ? ` · ${p.reference}` : ''} · {fmtDateTime(p.receivedAt)}</span>
                {can('payments.delete') && <Button size="sm" variant="ghost" onClick={async () => (await confirm({ title: 'Remove this payment?', body: 'The invoice balance will be restored.', confirm: 'Remove', danger: true })).ok && removePayment.mutate(p.id)}>Remove</Button>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <PaymentDialog open={pay} onOpenChange={setPay} docId={d.id} max={balance} onDone={refresh} />
    </div>
  )
}

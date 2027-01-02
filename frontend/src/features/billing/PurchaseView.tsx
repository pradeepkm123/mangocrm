import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Ban, FileDown, IndianRupee, Pencil, Trash2 } from 'lucide-react'
import { del, get, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, ErrorState, KV, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { FileList } from '@/components/media'
import { errMsg } from '../shared'
import { statusTone } from './BillingPage'
import { money, openPdf, refName, refreshBilling } from './kit'
import { VendorPayDialog } from './VendorPayDialog'
import type { Purchase } from './types'

export default function PurchaseView() {
  const { id = '' } = useParams()
  const can = useCan()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const confirm = useConfirm()
  const [pay, setPay] = useState(false)
  const { data: p, isLoading, error, refetch } = useQuery({ queryKey: ['billing', 'purchase', id], queryFn: () => get<Purchase>(`/billing/purchases/${id}`) })
  const done = (msg: string) => () => {
    toast.success(msg)
    refreshBilling(qc)
  }
  const cancel = useMutation({ mutationFn: () => post(`/billing/purchases/${id}/cancel`), onSuccess: done('Purchase cancelled; stock taken back'), onError: errMsg })
  const remove = useMutation({
    mutationFn: () => del(`/billing/purchases/${id}`),
    onSuccess: () => {
      done('Purchase deleted')()
      navigate('/billing?tab=purchases')
    },
    onError: errMsg,
  })
  const removePay = useMutation({ mutationFn: (pid: string) => del(`/billing/vendor-payments/${pid}`), onSuccess: done('Payment deleted'), onError: errMsg })

  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !p) return <SkeletonRows rows={10} />
  const cancelled = p.status === 'Cancelled'
  const v = p.vendorSnapshot

  return (
    <div className="page-in">
      <Link to="/billing?tab=purchases" className="mb-3 mt-2 inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent">
        <ArrowLeft className="h-4 w-4" /> Purchases
      </Link>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-[26px] font-extrabold tracking-tight">{p.number}</h1>
        <Badge tone={statusTone(p.status)}>{p.status}</Badge>
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => openPdf(`/billing/purchases/${id}/pdf`)}>
          <FileDown className="h-4 w-4" /> PDF
        </Button>
        {can('purchases.edit') && !cancelled && (
          <Button variant="secondary" onClick={() => navigate(`/billing/purchases/${id}/edit`)}>
            <Pencil className="h-4 w-4" /> Edit
          </Button>
        )}
        {can('purchases.edit') && !cancelled && p.balance > 0 && (
          <Button onClick={() => setPay(true)}>
            <IndianRupee className="h-4 w-4" /> Pay
          </Button>
        )}
        {can('purchases.edit') && !cancelled && p.amountPaid === 0 && (
          <Button variant="ghost" onClick={async () => (await confirm({ title: `Cancel ${p.number}?`, body: 'Stock that came in with this bill is taken back out.', confirm: 'Cancel purchase', danger: true })).ok && cancel.mutate()}>
            <Ban className="h-4 w-4" /> Cancel
          </Button>
        )}
        {can('purchases.delete') && p.amountPaid === 0 && (
          <Button variant="ghost" size="icon" aria-label="Delete purchase" onClick={async () => (await confirm({ title: `Delete ${p.number}?`, body: 'Any stock it brought in is reversed.', confirm: 'Delete', danger: true })).ok && remove.mutate()}>
            <Trash2 className="h-4 w-4" />
          </Button>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Vendor" className="lg:col-span-2">
          <dl className="grid gap-4 sm:grid-cols-3">
            <KV k="Name" v={can('vendors.view') ? <Link className="hover:text-accent" to={`/billing/ledger/vendor/${p.vendorId}`}>{v.name}</Link> : v.name} />
            <KV k="GSTIN" v={v.gstin} />
            <KV k="State" v={v.state} />
            <KV k="Vendor bill no." v={p.billNo} />
            <KV k="Bill date" v={fmtDate(p.date)} />
            <KV k="Pay by" v={fmtDate(p.dueDate)} />
          </dl>
        </Panel>
        <Panel title="Amounts">
          <dl className="space-y-1.5 text-[13.5px]">
            <Row k="Taxable value" v={p.totals.taxable} />
            {p.interState ? <Row k="IGST (input)" v={p.totals.igst} /> : <><Row k="CGST (input)" v={p.totals.cgst} /><Row k="SGST (input)" v={p.totals.sgst} /></>}
            {!!p.extraDiscount && <Row k="Extra discount" v={-p.extraDiscount} />}
            <Row k="Round off" v={p.totals.roundOff} />
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold">
              <dt>Total</dt>
              <dd className="tabular-nums">{money(p.totals.grandTotal)}</dd>
            </div>
            <Row k="Paid" v={p.amountPaid} />
            <div className="flex justify-between font-bold">
              <dt>Balance</dt>
              <dd className={`tabular-nums ${p.balance > 0 && !cancelled ? 'text-warn' : ''}`}>{money(cancelled ? 0 : p.balance)}</dd>
            </div>
          </dl>
        </Panel>
      </div>

      <Panel title="Items" className="mt-4" pad={false}>
        <div className="overflow-x-auto px-5 pb-4">
          <table className="w-full min-w-[640px] text-[13px]">
            <thead>
              <tr className="text-left text-[11px] font-bold uppercase tracking-wider text-faint">
                <th className="py-2">#</th>
                <th className="py-2">Item</th>
                <th className="py-2">HSN</th>
                <th className="py-2 text-right">Qty</th>
                <th className="py-2 text-right">Cost</th>
                <th className="py-2 text-right">Taxable</th>
                <th className="py-2 text-right">GST</th>
                <th className="py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {p.items.map((i, n) => (
                <tr key={n} className="border-t border-line">
                  <td className="py-2 text-faint">{n + 1}</td>
                  <td className="py-2 font-semibold">{i.name}</td>
                  <td className="py-2">{i.hsn || '—'}</td>
                  <td className="py-2 text-right tabular-nums">
                    {i.qty} {i.unit}
                  </td>
                  <td className="py-2 text-right tabular-nums">{money(i.unitPrice)}</td>
                  <td className="py-2 text-right tabular-nums">{money(i.taxable)}</td>
                  <td className="py-2 text-right tabular-nums">{i.gstRate}%</td>
                  <td className="py-2 text-right font-semibold tabular-nums">{money(i.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title="Payments made">
          {p.payments?.length ? (
            <ul className="divide-y divide-line">
              {p.payments.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13.5px]">
                  <b className="tabular-nums">{money(x.amount)}</b>
                  <span className="min-w-0 flex-1 text-dim">
                    {[x.mode, x.reference, refName(x.accountId), fmtDate(x.paidAt)].filter(Boolean).join(' · ')}
                  </span>
                  {can('purchases.edit') && x.kind !== 'note' && (
                    <Button size="sm" variant="ghost" onClick={async () => (await confirm({ title: 'Delete this payment?', body: 'The bill balance is restored.', confirm: 'Delete', danger: true })).ok && removePay.mutate(x.id)}>
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[13px] text-dim">No payments yet.</p>
          )}
        </Panel>
        <Panel title="Notes & bill copy">
          {p.notes ? <p className="whitespace-pre-line text-[13.5px]">{p.notes}</p> : <p className="text-[13px] text-dim">No notes.</p>}
          <FileList files={p.attachments || []} className="mt-3" />
        </Panel>
      </div>
      <VendorPayDialog open={pay} onOpenChange={setPay} purchaseId={p.id} max={p.balance} />
    </div>
  )
}

const Row = ({ k, v }: { k: string; v: number }) => (
  <div className="flex justify-between">
    <dt className="text-dim">{k}</dt>
    <dd className="tabular-nums">{money(v)}</dd>
  </div>
)

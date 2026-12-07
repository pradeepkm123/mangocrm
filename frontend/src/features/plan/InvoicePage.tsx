import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate, inr } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { fmtDay, monthsLabel, type Invoice } from './plan'

/** Printable GST invoice for a plan payment. The platform owner opens it from the owner console. */
export function SubscriptionInvoice({ platform = false }: { platform?: boolean }) {
  const { id } = useParams()
  const { data: d, error, refetch, isLoading } = useQuery({ queryKey: ['plan-invoice', platform, id], queryFn: () => get<Invoice>(platform ? `/platform/invoices/${id}` : `/subscription/invoices/${id}`) })
  if (error) return <ErrorState error={error} onRetry={refetch} />
  if (isLoading || !d) return <SkeletonRows />
  const s = d.seller
  const q = d.quote!
  const intra = d.tax.igst === 0 && q.gst > 0
  return (
    <div className="page-in">
      <div className="no-print mb-4 mt-2 flex flex-wrap items-center gap-2">
        <Link to={platform ? '/companies' : '/plan'} className="inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent"><ArrowLeft className="h-4 w-4" /> {platform ? 'Companies' : 'Plan & billing'}</Link>
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / PDF</Button>
      </div>
      <article className="mx-auto max-w-3xl rounded-panel border border-line bg-white p-8 text-[13px] text-[#15141f] shadow-panel print:border-0 print:p-0 print:shadow-none">
        <header className="flex flex-wrap justify-between gap-6 border-b border-[#e7e5f1] pb-5">
          <div>
            <h2 className="text-xl font-extrabold">{s.name || '—'}</h2>
            {s.address && <p className="max-w-xs whitespace-pre-line text-[#5f5d73]">{s.address}</p>}
            <p className="text-[#5f5d73]">{[s.state, s.phone, s.email].filter(Boolean).join(' · ')}</p>
            {s.gstin && <p className="mt-1 font-bold">GSTIN: {s.gstin}</p>}
          </div>
          <div className="text-right">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6d4aff]">{s.gstin ? 'Tax invoice' : 'Invoice'}</p>
            <p className="text-lg font-extrabold">{d.invoiceNo}</p>
            <p className="text-[#5f5d73]">Date: {fmtDate(d.paidAt)}</p>
          </div>
        </header>
        <section className="border-b border-[#e7e5f1] py-4">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Bill to</p>
          <p className="font-bold">{d.buyer.name}</p>
          {d.buyer.address && <p className="whitespace-pre-line text-[#5f5d73]">{d.buyer.address}</p>}
          {d.buyer.gstin && <p className="font-bold">GSTIN: {d.buyer.gstin}</p>}
        </section>
        <table className="mt-4 w-full">
          <thead>
            <tr className="border-b border-[#e7e5f1] text-left text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">
              <th className="py-2">Description</th><th className="py-2 text-right">Users</th><th className="py-2 text-right">Rate / user / month</th><th className="py-2 text-right">Months</th><th className="py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-[#f1f0f8] align-top">
              <td className="py-2"><b>CRM subscription — {d.label}</b><small className="block text-[#5f5d73]">{fmtDay(d.periodFrom)} to {fmtDay(d.paidUntil)} · {monthsLabel(d.months)}</small></td>
              <td className="py-2 text-right tabular-nums">{d.seats}</td>
              <td className="py-2 text-right tabular-nums">{inr(q.perUser, { decimals: true })}</td>
              <td className="py-2 text-right tabular-nums">{d.months}</td>
              <td className="py-2 text-right tabular-nums">{inr(q.subtotal, { decimals: true })}</td>
            </tr>
          </tbody>
        </table>
        <dl className="ml-auto mt-4 grid max-w-xs gap-1.5 tabular-nums">
          <div className="flex justify-between"><dt>Taxable value</dt><dd>{inr(q.subtotal, { decimals: true })}</dd></div>
          {intra ? (
            <>
              <div className="flex justify-between"><dt>CGST {q.gstRate / 2}%</dt><dd>{inr(d.tax.cgst, { decimals: true })}</dd></div>
              <div className="flex justify-between"><dt>SGST {q.gstRate / 2}%</dt><dd>{inr(d.tax.sgst, { decimals: true })}</dd></div>
            </>
          ) : (
            <div className="flex justify-between"><dt>IGST {q.gstRate}%</dt><dd>{inr(d.tax.igst, { decimals: true })}</dd></div>
          )}
          <div className="flex justify-between border-t border-[#e7e5f1] pt-1.5 text-[15px] font-extrabold"><dt>Total paid</dt><dd>{inr(q.total, { decimals: true })}</dd></div>
        </dl>
        <p className="mt-6 text-xs text-[#5f5d73]">Paid {d.method === 'razorpay' ? 'online via Razorpay' : 'offline, recorded by the platform owner'}.</p>
      </article>
    </div>
  )
}

export default function InvoicePage() {
  return <SubscriptionInvoice />
}

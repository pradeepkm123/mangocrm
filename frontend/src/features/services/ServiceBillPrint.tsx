import { useEffect, useRef } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Printer } from 'lucide-react'
import { get } from '@/lib/api'
import { fmtDate, inr } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Empty, ErrorState, SkeletonRows } from '@/components/ui/misc'
import { lineAmount, type Job } from './ops'

/**
 * Printable bill or quotation of a ticket (office billing): the company header, the customer, the
 * lines with GST included, the total, what is paid and what is due. Opens the print dialog once.
 */
export default function ServiceBillPrint() {
  const { id = '' } = useParams()
  const [sp] = useSearchParams()
  const doc = sp.get('doc') === 'quote' ? 'quote' : 'bill'
  const org = useAuth((s) => s.profile?.tenant)
  const q = useQuery({ queryKey: ['service', id], queryFn: () => get<Job>(`/services/${id}`), refetchOnWindowFocus: false })
  const s = q.data
  const lines = doc === 'bill' ? s?.bill?.lines : s?.quote?.lines
  const printed = useRef(false)
  useEffect(() => {
    if (!lines?.length || printed.current) return
    printed.current = true
    const t = window.setTimeout(() => window.print(), 300)
    return () => window.clearTimeout(t)
  }, [lines])
  if (q.error) return <ErrorState error={q.error} onRetry={q.refetch} />
  if (!s) return <SkeletonRows rows={10} />
  if (!lines?.length) return <Empty title={doc === 'bill' ? 'No bill yet' : 'No quotation yet'}>Make it on the ticket first.</Empty>
  const total = lines.reduce((a, l) => a + lineAmount(l), 0)
  const due = s.charges - s.discount - s.paid
  const title = doc === 'bill' ? `Bill #${s.bill!.no}` : 'Quotation'
  const date = doc === 'bill' ? s.bill!.at : s.quote?.savedAt
  const notes = doc === 'bill' ? s.bill?.notes : s.quote?.notes
  const set = org?.settings || {}
  return (
    <div className="page-in">
      <div className="no-print mb-4 mt-2 flex flex-wrap items-center gap-2">
        <Link to={`/services/${s.id}`} className="inline-flex items-center gap-1.5 text-[13px] font-bold text-dim hover:text-accent"><ArrowLeft className="h-4 w-4" /> Ticket #{s.ticketNo}</Link>
        <span className="flex-1" />
        <Button variant="secondary" onClick={() => window.print()}><Printer className="h-4 w-4" /> Print / PDF</Button>
      </div>
      <article className="mx-auto max-w-3xl rounded-panel border border-line bg-white p-5 text-[13px] text-[#15141f] shadow-panel sm:p-8 print:border-0 print:p-0 print:shadow-none">
        <header className="mb-5 flex flex-wrap items-start justify-between gap-4 border-b border-[#e7e5f1] pb-4">
          <div>
            <h1 className="text-xl font-extrabold">{set.legalName || org?.name}</h1>
            {set.address && <p className="max-w-sm whitespace-pre-line text-[#5f5d73]">{set.address}</p>}
            <p className="text-[#5f5d73]">{[set.phone, set.email].filter(Boolean).join(' · ')}</p>
            {set.gstin && <p className="text-[#5f5d73]">GSTIN {set.gstin}</p>}
          </div>
          <div className="text-right">
            <h2 className="text-lg font-extrabold">{title}</h2>
            <p className="text-[#5f5d73]">{date ? fmtDate(date) : ''}</p>
            <p className="text-[#5f5d73]">{s.kind} #{s.ticketNo}{s.issueType ? ` · ${s.issueType}` : ''}</p>
          </div>
        </header>
        <section className="mb-5">
          <p className="text-[11px] font-bold uppercase tracking-wide text-[#8d8ba3]">{doc === 'bill' ? 'Billed to' : 'Prepared for'}</p>
          <p className="font-bold">{s.customerId?.name}</p>
          {s.customerId?.company && <p>{s.customerId.company}</p>}
          <p className="text-[#5f5d73]">{[s.customerId?.phone, s.address || s.customerId?.address].filter(Boolean).join(' · ')}</p>
        </section>
        <table className="w-full">
          <thead>
            <tr className="border-b border-[#e7e5f1] text-left text-[11px] uppercase tracking-wide text-[#8d8ba3]">
              <th className="py-2 pr-2 font-bold">#</th>
              <th className="py-2 pr-2 font-bold">Item</th>
              <th className="py-2 pr-2 text-right font-bold">Qty</th>
              <th className="py-2 pr-2 text-right font-bold">Rate</th>
              <th className="py-2 pr-2 text-right font-bold">GST</th>
              <th className="py-2 text-right font-bold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={i} className="border-b border-[#f0eef7]">
                <td className="py-2 pr-2 text-[#8d8ba3]">{i + 1}</td>
                <td className="py-2 pr-2">{l.label}</td>
                <td className="py-2 pr-2 text-right tabular-nums">{l.qty}{l.unit ? ` ${l.unit}` : ''}</td>
                <td className="py-2 pr-2 text-right tabular-nums">{inr(l.rate, { decimals: true })}</td>
                <td className="py-2 pr-2 text-right tabular-nums">{l.gstRate ?? 18}%</td>
                <td className="py-2 text-right font-semibold tabular-nums">{inr(lineAmount(l), { decimals: true })}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="ml-auto mt-4 w-full max-w-xs space-y-1">
          <div className="flex justify-between font-extrabold"><dt>Total (incl. GST)</dt><dd className="tabular-nums">{inr(total, { decimals: true })}</dd></div>
          {doc === 'bill' && s.discount > 0 && <div className="flex justify-between"><dt>Discount</dt><dd className="tabular-nums">− {inr(s.discount, { decimals: true })}</dd></div>}
          {doc === 'bill' && s.paid > 0 && <div className="flex justify-between"><dt>Paid</dt><dd className="tabular-nums">− {inr(s.paid, { decimals: true })}</dd></div>}
          {doc === 'bill' && <div className="flex justify-between border-t border-[#e7e5f1] pt-1 font-extrabold"><dt>Balance due</dt><dd className="tabular-nums">{inr(Math.max(0, due), { decimals: true })}</dd></div>}
        </dl>
        {notes && <p className="mt-5 whitespace-pre-line text-[#5f5d73]">{notes}</p>}
        <p className="mt-8 text-[11px] text-[#8d8ba3]">{doc === 'bill' ? 'Amounts include GST. This is a service bill; ask for a GST invoice if you need one.' : 'Amounts include GST. Prices are valid for 15 days.'}</p>
      </article>
    </div>
  )
}

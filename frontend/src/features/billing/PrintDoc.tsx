import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { DOC_LABEL } from '@/lib/types'
import { rupeesInWords } from '@/lib/money'
import { cn, fmtDate } from '@/lib/utils'
import { useAuth } from '@/store/auth'
import { ErrorState, SkeletonRows } from '@/components/ui/misc'
import { money } from './kit'
import { PrintGst } from './PrintGst'
import { SupplierInvoice } from './supplier/SupplierInvoice'
import type { InvoiceSheet } from './supplier/types'
import type { BDoc, PrintData, Template } from './types'

const SUPPLIER_DOCS: string[] = ['invoice', 'challan', 'credit_note']

/** The supplier paper of one document: the sheet the server makes (the same one its PDF draws), so the screen and the print say the same. */
function SupplierPaper({ d }: { d: BDoc }) {
  const sheet = useQuery({ queryKey: ['billing', 'doc-sheet', d.id], queryFn: () => get<InvoiceSheet>(`/billing/docs/${d.id}/sheet`) })
  if (sheet.error) return <ErrorState error={sheet.error} onRetry={() => sheet.refetch()} />
  if (!sheet.data) return <SkeletonRows rows={10} />
  return <SupplierInvoice sheet={sheet.data} className="mx-auto max-w-4xl" />
}

/**
 * Browser view of a billing document in the chosen template. Mirrors the server PDF:
 * the GST format, the default (boxed tax invoice; quotations and proformas as a price sheet, see PrintGst),
 * classic (bordered A4), modern (colour header band) and thermal (80 mm roll).
 * The supplier format (invoices, challans and credit notes) shows the server's sheet on the supplier paper; a quotation or a proforma in it is
 * the GST price sheet, as in the PDF. The Print button prints this view in classic, modern and thermal; in the GST and supplier formats it opens the PDF.
 */
export function PrintDoc({ d, p, template: chosen }: { d: BDoc; p?: PrintData; template: Template }) {
  // A format this screen does not know (a newer server's) is shown as the tax invoice, the default.
  const template: Template = chosen === 'classic' || chosen === 'modern' || chosen === 'thermal' || chosen === 'supplier' ? chosen : 'gst'
  const tenant = useAuth((s) => s.profile?.tenant)
  const s = tenant?.settings
  const bos = d.taxMode === 'bos'
  const title = d.type === 'invoice' ? (bos ? 'Bill of supply' : d.customerSnapshot.gstin ? 'Tax invoice' : 'Invoice') : DOC_LABEL[d.type]
  // The bank chosen on the document (null = none); print data from older servers only has the settings banks.
  const bank = p && 'bank' in p ? p.bank : p?.banks?.[0]
  const showSeal = p?.showSeal ?? d.showSeal !== false
  const charges = d.otherCharges?.amount ? d.otherCharges : null
  const linesTaxable = d.totals.taxable - (charges?.amount || 0)
  const showRound = d.roundOff !== false || !!d.totals.roundOff
  const accent = p?.color || '#1f6f5c'
  const credited = d.amountCredited || 0
  const showBalance = d.type === 'invoice' && d.status !== 'Cancelled'

  if (template === 'supplier' && SUPPLIER_DOCS.includes(d.type)) return <SupplierPaper d={d} />
  if (template === 'gst' || template === 'supplier')
    return <PrintGst d={d} p={p} org={{ name: s?.legalName || tenant?.name || '', address: s?.address, state: s?.state, phone: s?.phone, email: s?.email, gstin: s?.gstin, pan: s?.pan }} />

  if (template === 'thermal') {
    return (
      <article className="mx-auto w-[302px] rounded-panel border border-line bg-white p-4 font-mono text-[11.5px] leading-snug text-[#111] shadow-panel print:w-[72mm] print:border-0 print:p-0 print:shadow-none">
        <div className="text-center">
          {p?.logo && <img src={p.logo.url} alt="" className="mx-auto mb-1 h-10 object-contain" />}
          <p className="text-[13px] font-bold">{s?.legalName || tenant?.name}</p>
          {s?.address && <p className="whitespace-pre-line">{s.address}</p>}
          {s?.phone && <p>Ph: {s.phone}</p>}
          {s?.gstin && <p>GSTIN: {s.gstin}</p>}
        </div>
        <p className="my-2 border-y border-dashed border-[#999] py-1 text-center font-bold uppercase">{title}</p>
        {bos && d.type !== 'invoice' && <p className="-mt-1 mb-1 text-center">Bill of supply</p>}
        <p>
          No: {d.number} · {fmtDate(d.date)}
        </p>
        {d.reference && <p>Ref: {d.reference}</p>}
        <p>To: {d.customerSnapshot.name}</p>
        {d.customerSnapshot.gstin && <p>GSTIN: {d.customerSnapshot.gstin}</p>}
        <div className="my-2 border-t border-dashed border-[#999]" />
        {d.items.map((i, n) => (
          <div key={n} className="mb-1">
            <p className="font-bold">{i.name}</p>
            {i.description && <p className="whitespace-pre-line text-[10.5px]">{i.description}</p>}
            <p className="flex justify-between">
              <span>
                {i.qty} x {money(i.unitPrice)} {!bos && i.gstRate ? `+${i.gstRate}%` : ''}
              </span>
              <span>{money(i.total)}</span>
            </p>
          </div>
        ))}
        <div className="my-2 border-t border-dashed border-[#999]" />
        <TRow k={bos ? 'Sub total' : 'Taxable'} v={linesTaxable} />
        {charges && <TRow k={charges.label || 'Other charges'} v={charges.amount} />}
        {!bos && (d.interState ? <TRow k="IGST" v={d.totals.igst} /> : <><TRow k="CGST" v={d.totals.cgst} /><TRow k="SGST" v={d.totals.sgst} /></>)}
        {!!d.extraDiscount && <TRow k="Discount" v={-d.extraDiscount} />}
        {!!d.totals.roundOff && <TRow k="Round off" v={d.totals.roundOff} />}
        <p className="mt-1 flex justify-between text-[13px] font-bold">
          <span>TOTAL</span>
          <span>{money(d.totals.grandTotal)}</span>
        </p>
        {showBalance && (d.amountPaid > 0 || credited > 0) && (
          <>
            {d.amountPaid > 0 && <TRow k="Paid" v={d.amountPaid} />}
            {credited > 0 && <TRow k="Credit notes" v={credited} />}
            <TRow k="Balance" v={d.balance} />
          </>
        )}
        {p?.upi && (
          <div className="mt-3 text-center">
            <img src={p.upi.qr} alt={`UPI QR code to pay ${money(p.upi.amount)}`} className="mx-auto h-32 w-32" />
            <p>Scan to pay {money(p.upi.amount)} · {p.upiId}</p>
          </div>
        )}
        {bos && <p className="mt-2 text-center text-[10.5px]">Bill of supply · no GST charged</p>}
        <p className="mt-3 text-center">Thank you!</p>
      </article>
    )
  }

  const modern = template === 'modern'
  return (
    <article className={cn('mx-auto max-w-4xl rounded-panel border border-line bg-white text-[13px] text-[#15141f] shadow-panel print:border-0 print:shadow-none', modern ? 'overflow-hidden' : 'p-4 sm:p-8 print:p-0')}>
      <header className={cn('flex flex-wrap justify-between gap-6', modern ? 'px-4 py-5 text-white sm:px-8 sm:py-6' : 'border-2 border-[#15141f] p-4')} style={modern ? { background: accent } : undefined}>
        <div className="flex gap-4">
          {p?.logo && <img src={p.logo.url} alt="" className={cn('h-16 w-16 rounded-lg object-contain', modern && 'bg-white p-1')} />}
          <div>
            <h2 className="text-xl font-extrabold">{s?.legalName || tenant?.name}</h2>
            {s?.address && <p className={cn('max-w-xs whitespace-pre-line', modern ? 'text-white/85' : 'text-[#5f5d73]')}>{s.address}</p>}
            <p className={modern ? 'text-white/85' : 'text-[#5f5d73]'}>{[s?.state, s?.phone, s?.email].filter(Boolean).join(' · ')}</p>
            {s?.gstin && <p className="mt-1 font-bold">GSTIN: {s.gstin}</p>}
          </div>
        </div>
        <div className="text-right">
          <p className={cn('text-xs font-bold uppercase tracking-[0.16em]', modern ? 'text-white/85' : '')}>{title}</p>
          {bos && d.type !== 'invoice' && <p className={cn('text-[11px] font-semibold', modern ? 'text-white/85' : 'text-[#5f5d73]')}>Bill of supply</p>}
          <p className="text-lg font-extrabold">{d.number}</p>
          <p>Date: {fmtDate(d.date)}</p>
          {d.dueDate && <p>Due: {fmtDate(d.dueDate)}</p>}
          {d.validUntil && <p>Valid until: {fmtDate(d.validUntil)}</p>}
          {d.reference && <p className="max-w-xs break-words">Reference: {d.reference}</p>}
          {d.againstDoc && <p>Against: {d.againstDoc.number}</p>}
        </div>
      </header>
      <div className={modern ? 'px-4 pb-6 sm:px-8 sm:pb-8' : ''}>
        <section className={cn('grid gap-4 py-4 sm:grid-cols-2', modern ? 'border-b border-[#e7e5f1]' : 'border-x-2 border-b-2 border-[#15141f] px-4')}>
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
            <p>
              {d.customerSnapshot.state || s?.state || '—'} {bos ? '' : d.interState ? '(Inter-state · IGST)' : '(Intra-state · CGST + SGST)'}
            </p>
            {d.delivery?.vehicle && <p className="mt-1 text-[#5f5d73]">Vehicle: {d.delivery.vehicle}</p>}
          </div>
        </section>
        <div className="overflow-x-auto">
          <table className={cn('mt-4 w-full min-w-[640px]', !modern && 'border-2 border-[#15141f]')}>
            <thead>
              <tr className={cn('text-left text-[11px] font-bold uppercase tracking-wider', modern ? 'text-white' : 'border-b-2 border-[#15141f] text-[#15141f]')} style={modern ? { background: accent } : undefined}>
                {(bos ? ['#', 'Item', 'HSN/SAC', 'Qty', 'Rate', 'Disc', 'Amount'] : ['#', 'Item', 'HSN/SAC', 'Qty', 'Rate', 'Disc', 'Taxable', 'GST', 'Amount']).map((h, i) => (
                  <th key={h} className={cn('px-2 py-2', i >= 3 && 'text-right', !modern && i > 0 && 'border-l border-[#15141f]')}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.items.map((i, n) => (
                <tr key={n} className={modern ? 'border-b border-[#f1f0f8]' : 'border-b border-[#15141f]/30'}>
                  <td className="px-2 py-2 text-[#9a98ad]">{n + 1}</td>
                  <td className={cn('px-2 py-2 font-semibold', !modern && 'border-l border-[#15141f]')}>
                    {i.name}
                    {i.description && <span className="mt-0.5 block whitespace-pre-line text-[11.5px] font-normal italic text-[#5f5d73]">{i.description}</span>}
                  </td>
                  <td className={cn('px-2 py-2', !modern && 'border-l border-[#15141f]')}>{i.hsn || '—'}</td>
                  <td className={cn('px-2 py-2 text-right tabular-nums', !modern && 'border-l border-[#15141f]')}>
                    {i.qty} {i.unit}
                  </td>
                  <td className={cn('px-2 py-2 text-right tabular-nums', !modern && 'border-l border-[#15141f]')}>{money(i.unitPrice)}</td>
                  <td className={cn('px-2 py-2 text-right tabular-nums', !modern && 'border-l border-[#15141f]')}>{i.discountPct ? `${i.discountPct}%` : '—'}</td>
                  {!bos && (
                    <>
                      <td className={cn('px-2 py-2 text-right tabular-nums', !modern && 'border-l border-[#15141f]')}>{money(i.taxable)}</td>
                      <td className={cn('px-2 py-2 text-right tabular-nums', !modern && 'border-l border-[#15141f]')}>{i.gstRate}%</td>
                    </>
                  )}
                  <td className={cn('px-2 py-2 text-right font-semibold tabular-nums', !modern && 'border-l border-[#15141f]')}>{money(i.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <section className="mt-4 grid gap-6 sm:grid-cols-2">
          <div className="space-y-3">
            <p className="font-semibold">{rupeesInWords(d.totals.grandTotal)}</p>
            {bos && <p className="text-xs text-[#5f5d73]">Bill of supply · no GST charged</p>}
            {bank && (bank.accountNo || bank.bankName) && (
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Bank details</p>
                {bank.holder && <p>{bank.holder}</p>}
                <p>{[bank.bankName, bank.branch].filter(Boolean).join(', ')}</p>
                {bank.accountNo && <p>A/c no: {bank.accountNo}</p>}
                {bank.ifsc && <p>IFSC: {bank.ifsc}</p>}
              </div>
            )}
            {d.notes && (
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Notes</p>
                <p className="whitespace-pre-line">{d.notes}</p>
              </div>
            )}
            {d.terms && (
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#9a98ad]">Terms & conditions</p>
                <p className="whitespace-pre-line text-[#5f5d73]">{d.terms}</p>
              </div>
            )}
          </div>
          <div>
            <dl className="space-y-1.5">
              <Row k={bos ? 'Sub total' : 'Taxable value'} v={linesTaxable} />
              {charges && <Row k={charges.label || 'Other charges'} v={charges.amount} />}
              {!bos && (d.interState ? <Row k="IGST" v={d.totals.igst} /> : <><Row k="CGST" v={d.totals.cgst} /><Row k="SGST" v={d.totals.sgst} /></>)}
              {!!d.extraDiscount && <Row k="Discount" v={-d.extraDiscount} />}
              {showRound && <Row k="Round off" v={d.totals.roundOff} />}
              <div className="flex justify-between border-t border-[#e7e5f1] pt-2 text-lg font-extrabold">
                <dt>Total</dt>
                <dd className="tabular-nums">{money(d.totals.grandTotal)}</dd>
              </div>
              {showBalance && (
                <>
                  <div className="flex justify-between text-[#12a36b]">
                    <dt>Paid</dt>
                    <dd className="tabular-nums">{money(d.amountPaid)}</dd>
                  </div>
                  {credited > 0 && <Row k="Credit notes" v={credited} />}
                  <div className="flex justify-between font-bold">
                    <dt>Balance</dt>
                    <dd className="tabular-nums">{money(d.balance)}</dd>
                  </div>
                </>
              )}
            </dl>
            {p?.upi && (
              <div className="mt-4 flex items-center justify-end gap-3">
                <div className="text-right text-xs text-[#5f5d73]">
                  <p className="font-bold text-[#15141f]">Scan to pay {money(p.upi.amount)}</p>
                  <p>UPI: {p.upiId}</p>
                </div>
                <img src={p.upi.qr} alt={`UPI QR code to pay ${money(p.upi.amount)}`} className="h-28 w-28" />
              </div>
            )}
          </div>
        </section>
        <footer className="mt-10 flex items-end justify-end gap-4">
          {showSeal && p?.seal && <img src={p.seal.url} alt="Seal" className="h-20 w-20 rounded-full object-contain" />}
          <div className="text-center">
            {showSeal && p?.signature ? <img src={p.signature.url} alt="Signature" className="mx-auto mb-1 h-14 object-contain" /> : <div className="mb-1 h-12" />}
            <p className="border-t border-[#e7e5f1] pt-1 text-xs text-[#5f5d73]">
              {p?.signName ? `${p.signName} · ` : ''}Authorised signatory · {s?.legalName || tenant?.name}
            </p>
          </div>
        </footer>
      </div>
    </article>
  )
}

const Row = ({ k, v }: { k: string; v: number }) => (
  <div className="flex justify-between">
    <dt className="text-[#5f5d73]">{k}</dt>
    <dd className="tabular-nums">{money(v)}</dd>
  </div>
)

const TRow = ({ k, v }: { k: string; v: number }) => (
  <p className="flex justify-between">
    <span>{k}</span>
    <span>{money(v)}</span>
  </p>
)

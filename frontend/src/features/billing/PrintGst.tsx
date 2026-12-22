import type { ReactNode } from 'react'
import { amountWords, inrWords } from '@/lib/money'
import { cn } from '@/lib/utils'
import { money } from './kit'
import { declarationOf, dmy, num, oneLine, panOf, qtyText, slashDate, stateCode, taxByRate, taxSummary } from './gst-print'
import type { BDoc, PrintData } from './types'

/**
 * The "GST format" print design in the browser; the server PDF (pdf-gst.js) draws the same.
 * Invoices, delivery challans and credit notes print as a boxed tax invoice; quotations and proformas
 * as a price sheet. Boxes with nothing to show stay empty, as on paper.
 */
export type Org = { name: string; address?: string; state?: string; phone?: string; email?: string; gstin?: string }
type Props = { d: BDoc; p?: PrintData; org: Org }

export function PrintGst(props: Props) {
  return props.d.type === 'quotation' || props.d.type === 'proforma' ? <PriceSheet {...props} /> : <TaxInvoice {...props} />
}

const Page = ({ children }: { children: ReactNode }) => (
  <article
    className="mx-auto max-w-4xl rounded-panel border border-line bg-white p-3 text-[11px] leading-snug text-black shadow-panel sm:p-6 print:max-w-none print:border-0 print:p-0 print:shadow-none"
    style={{ fontFamily: 'Arial, Helvetica, sans-serif' }}
  >
    <div className="overflow-x-auto print:overflow-visible">
      <div className="min-w-[720px] print:min-w-0">{children}</div>
    </div>
  </article>
)

type Party = BDoc['customerSnapshot'] & { shippingAddress?: string }

// ---------------------------------------------------------------------------------------------
// Tax invoice
// ---------------------------------------------------------------------------------------------
function TaxInvoice({ d, p, org }: Props) {
  const bos = d.taxMode === 'bos'
  const party = d.customerSnapshot as Party
  const t = d.totals
  const title =
    d.type === 'invoice' ? (bos ? 'Bill of Supply' : party.gstin ? 'Tax Invoice' : 'Invoice') : d.type === 'challan' ? 'Delivery Challan' : 'Credit Note'
  const charges = d.otherCharges?.amount ? d.otherCharges : null
  const bank = p && 'bank' in p ? p.bank : p?.banks?.[0]
  const showSeal = p?.showSeal ?? d.showSeal !== false
  const orgCode = stateCode(org.gstin, org.state)
  const pan = panOf(org.gstin)
  const fromChallan = d.sourceDoc?.type === 'challan'
  const docNo = d.type === 'challan' ? 'Challan No.' : d.type === 'credit_note' ? 'Credit Note No.' : 'Invoice No.'
  const grid: [string, string][][] = [
    [
      [docNo, d.number],
      ['Dated', dmy(d.date)],
    ],
    [
      ['Delivery Note', fromChallan ? d.sourceDoc!.number : ''],
      ['Mode/Terms of Payment', d.dueDate ? `Due ${dmy(d.dueDate)}` : ''],
    ],
    [
      ['Reference No. & Date.', d.reference || ''],
      ['Other References', d.againstDoc ? `Against ${d.againstDoc.number}${d.againstDoc.date ? ` dt. ${dmy(d.againstDoc.date)}` : ''}` : ''],
    ],
    [
      ["Buyer's Order No.", ''],
      ['Dated', ''],
    ],
    [
      ['Dispatch Doc No.', ''],
      ['Delivery Note Date', fromChallan ? dmy(d.sourceDoc!.date) : ''],
    ],
    [
      ['Dispatched through', d.delivery?.vehicle ? `Vehicle ${d.delivery.vehicle}` : ''],
      ['Destination', ''],
    ],
  ]
  const extra: [string, number][] = [
    ...(charges ? [[charges.label || 'Other charges', charges.amount] as [string, number]] : []),
    ...(bos ? [] : d.interState ? [['IGST', t.igst] as [string, number]] : [['CGST', t.cgst] as [string, number], ['SGST', t.sgst] as [string, number]]),
    ...(d.extraDiscount ? [['Less : Discount', -d.extraDiscount] as [string, number]] : []),
    ...(t.roundOff ? [['Round Off', t.roundOff] as [string, number]] : []),
  ]
  const units = [...new Set(d.items.map((i) => i.unit || ''))]
  const qtySum = d.items.reduce((a, i) => a + (Number(i.qty) || 0), 0)
  const summary = bos ? [] : taxSummary(d)
  const totalTax = (t.cgst || 0) + (t.sgst || 0) + (t.igst || 0)
  const declaration = (d.terms || '').trim() || declarationOf(d.type)
  const bankRows =
    bank && (bank.accountNo || bank.bankName)
      ? (
          [
            ["A/c Holder's Name", bank.holder],
            ['Bank Name', bank.bankName],
            ['A/c No.', bank.accountNo],
            ['Branch & IFS Code', [bank.branch, bank.ifsc].filter(Boolean).join(' & ')],
          ] as [string, string | undefined][]
        ).filter(([, v]) => v)
      : []
  const widths = [4, 40, 10, 10, 10, 5, 7, 14]
  const td = 'border-l border-black px-1.5 py-1 align-top first:border-l-0'

  const partyBlock = (heading: string, address?: string) => (
    <div className="border-t border-black p-1.5">
      <p className="text-[10px]">{heading}</p>
      <p className="text-[12px] font-bold">{party.name}</p>
      {party.company && party.company !== party.name && <p>{party.company}</p>}
      {address && <p className="whitespace-pre-line">{address}</p>}
      <dl className="grid grid-cols-[64px_1fr]">
        {party.phone && <KV k="Mob" v={party.phone} />}
        {party.gstin && <KV k="GSTIN/UIN" v={party.gstin} />}
        {party.state && (
          <KV k="State Name" v={`${party.state}${stateCode(party.gstin, party.state) ? `, Code : ${stateCode(party.gstin, party.state)}` : ''}`} />
        )}
      </dl>
    </div>
  )

  return (
    <Page>
      <h2 className="mb-1 text-center text-[15px] font-bold">{title}</h2>
      <div className="border border-black">
        <div className="grid grid-cols-[52fr_48fr] border-b border-black">
          <div className="border-r border-black">
            <div className="flex gap-2 p-1.5">
              {p?.logo && <img src={p.logo.url} alt="" className="h-12 w-12 shrink-0 object-contain" />}
              <div>
                <p className="text-[12.5px] font-bold">{org.name}</p>
                {org.address && <p className="whitespace-pre-line">{org.address}</p>}
                {org.gstin && <p>GSTIN/UIN: {org.gstin}</p>}
                {org.state && (
                  <p>
                    State Name : {org.state}
                    {orgCode && `, Code : ${orgCode}`}
                  </p>
                )}
                {org.phone && <p>Contact : {org.phone}</p>}
                {org.email && <p>E-Mail : {org.email}</p>}
              </div>
            </div>
            {partyBlock('Consignee (Ship to)', party.shippingAddress || party.address)}
            {partyBlock('Buyer (Bill to)', party.address)}
          </div>
          <div className="flex flex-col">
            {grid.map((row, i) => (
              <div key={i} className="grid grid-cols-2 border-b border-black">
                {row.map(([k, v], j) => (
                  <div key={j} className={cn('min-h-[34px] px-1.5 py-0.5', j === 0 && 'border-r border-black')}>
                    <p className="text-[10px]">{k}</p>
                    {v && <p className="font-bold">{v}</p>}
                  </div>
                ))}
              </div>
            ))}
            <div className="min-h-[40px] flex-1 px-1.5 py-0.5 text-[10px]">Terms of Delivery</div>
          </div>
        </div>

        <table className="w-full border-collapse">
          <colgroup>
            {widths.map((w, i) => (
              <col key={i} style={{ width: `${w}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-black text-[10.5px]">
              {['Sl No.', 'Description of Goods', 'HSN/SAC', 'Quantity', 'Rate', 'per', 'Disc. %', 'Amount'].map((h) => (
                <th key={h} className={cn(td, 'text-center font-normal')}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.items.map((it, n) => (
              <tr key={n}>
                <td className={cn(td, 'text-center')}>{n + 1}</td>
                <td className={td}>
                  <p className="font-bold">{it.name}</p>
                  {it.description && <p className="whitespace-pre-line text-[10px] italic">{it.description}</p>}
                </td>
                <td className={td}>{it.hsn}</td>
                <td className={cn(td, 'text-right font-bold tabular-nums')}>
                  {qtyText(it.qty)} {it.unit}
                </td>
                <td className={cn(td, 'text-right tabular-nums')}>{num(it.unitPrice)}</td>
                <td className={td}>{it.unit}</td>
                <td className={cn(td, 'text-right')}>{it.discountPct ? `${it.discountPct} %` : ''}</td>
                <td className={cn(td, 'text-right font-bold tabular-nums')}>{num(it.taxable ?? it.total)}</td>
              </tr>
            ))}
            {extra.map(([label, v], i) => (
              <tr key={label}>
                <td className={td} />
                <td className={cn(td, 'text-right font-bold italic', i === 0 && 'pt-3')}>{label}</td>
                <td className={td} />
                <td className={td} />
                <td className={td} />
                <td className={td} />
                <td className={td} />
                <td className={cn(td, 'text-right font-bold tabular-nums', i === 0 && 'pt-3')}>{num(v)}</td>
              </tr>
            ))}
            <tr aria-hidden>
              {widths.map((_, i) => (
                <td key={i} className={cn(td, 'h-12')} />
              ))}
            </tr>
            <tr className="border-y border-black">
              <td className={td} />
              <td className={cn(td, 'text-right')}>Total</td>
              <td className={td} />
              <td className={cn(td, 'text-right font-bold tabular-nums')}>{units.length === 1 ? `${qtyText(qtySum)} ${units[0]}`.trim() : ''}</td>
              <td className={td} />
              <td className={td} />
              <td className={td} />
              <td className={cn(td, 'text-right text-[12.5px] font-bold tabular-nums')}>₹ {num(t.grandTotal)}</td>
            </tr>
          </tbody>
        </table>

        <div className="px-1.5 py-1">
          <p className="flex justify-between text-[10px]">
            <span>Amount Chargeable (in words)</span>
            <span className="italic">E. & O.E</span>
          </p>
          <p className="text-[12px] font-bold">{inrWords(t.grandTotal)}</p>
        </div>

        {summary.length > 0 && <HsnTable rows={summary} inter={d.interState} totalTax={totalTax} />}
        {!bos && (
          <p className="border-b border-black px-1.5 py-1">
            Tax Amount (in words) : <b>{inrWords(totalTax)}</b>
          </p>
        )}

        <div className="grid grid-cols-[52fr_48fr]">
          <div className="space-y-1.5 p-1.5">
            {pan && (
              <p>
                Company&apos;s PAN : <b>{pan}</b>
              </p>
            )}
            {p?.upi && (
              <div className="flex items-center gap-2">
                <img src={p.upi.qr} alt={`UPI QR code to pay ${money(p.upi.amount)}`} className="h-20 w-20" />
                <div>
                  <p className="font-bold">Scan to pay with UPI</p>
                  <p>{p.upiId}</p>
                  <p>{money(p.upi.amount)}</p>
                </div>
              </div>
            )}
            {d.notes && <p className="whitespace-pre-line">Remarks: {d.notes}</p>}
            <div>
              <p className="underline">Declaration</p>
              <p className="whitespace-pre-line text-[10px]">{declaration}</p>
            </div>
          </div>
          <div className="flex flex-col">
            {bankRows.length > 0 && (
              <div className="p-1.5">
                <p>Company&apos;s Bank Details</p>
                <dl className="grid grid-cols-[112px_1fr]">
                  {bankRows.map(([k, v]) => (
                    <KV key={k} k={k} v={v!} bold />
                  ))}
                </dl>
              </div>
            )}
            <div className="mt-auto flex min-h-[96px] flex-col border-l border-t border-black p-1.5">
              <p className="text-right font-bold">for {org.name}</p>
              <div className="flex flex-1 items-center justify-end gap-3 py-1">
                {showSeal && p?.seal && <img src={p.seal.url} alt="Seal" className="h-14 w-14 rounded-full object-contain" />}
                {showSeal && p?.signature && <img src={p.signature.url} alt="Signature" className="h-11 object-contain" />}
              </div>
              <p className="text-right">{p?.signName ? `${p.signName} · ` : ''}Authorised Signatory</p>
            </div>
          </div>
        </div>
      </div>
      {p?.jurisdiction && <p className="mt-1 text-center text-[10px]">SUBJECT TO {p.jurisdiction.toUpperCase()} JURISDICTION</p>}
      <p className={cn('text-center text-[10px]', !p?.jurisdiction && 'mt-1')}>This is a Computer Generated {d.type === 'invoice' ? 'Invoice' : 'Document'}</p>
    </Page>
  )
}

function KV({ k, v, bold }: { k: string; v: string; bold?: boolean }) {
  return (
    <>
      <dt>{k}</dt>
      <dd className={cn('min-w-0 break-words', bold && 'font-bold')}>: {v}</dd>
    </>
  )
}

function HsnTable({ rows, inter, totalTax }: { rows: ReturnType<typeof taxSummary>; inter: boolean; totalTax: number }) {
  const c = 'border-l border-black px-1.5 py-0.5'
  const sums = rows.reduce((a, r) => ({ taxable: a.taxable + r.taxable, cgst: a.cgst + r.cgst, sgst: a.sgst + r.sgst, igst: a.igst + r.igst }), {
    taxable: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
  })
  const groups = inter ? ['IGST'] : ['CGST', 'SGST/UTGST']
  return (
    <table className="w-full border-collapse border-y border-black text-[10.5px]">
      <thead>
        <tr className="border-b border-black">
          <th rowSpan={2} className="px-1.5 py-0.5 text-center font-normal">
            HSN/SAC
          </th>
          <th rowSpan={2} className={cn(c, 'text-center font-normal')}>
            Taxable Value
          </th>
          {groups.map((g) => (
            <th key={g} colSpan={2} className={cn(c, 'text-center font-normal')}>
              {g}
            </th>
          ))}
          <th rowSpan={2} className={cn(c, 'text-center font-normal')}>
            Total Tax Amount
          </th>
        </tr>
        <tr className="border-b border-black">
          {groups.map((g) => (
            <GroupHead key={g} c={c} />
          ))}
        </tr>
      </thead>
      <tbody className="tabular-nums">
        {rows.map((r, i) => (
          <tr key={i}>
            <td className="px-1.5 py-0.5">{r.hsn}</td>
            <td className={cn(c, 'text-right')}>{num(r.taxable)}</td>
            {inter ? (
              <>
                <td className={cn(c, 'text-center')}>{r.rate}%</td>
                <td className={cn(c, 'text-right')}>{num(r.igst)}</td>
              </>
            ) : (
              <>
                <td className={cn(c, 'text-center')}>{r.rate / 2}%</td>
                <td className={cn(c, 'text-right')}>{num(r.cgst)}</td>
                <td className={cn(c, 'text-center')}>{r.rate / 2}%</td>
                <td className={cn(c, 'text-right')}>{num(r.sgst)}</td>
              </>
            )}
            <td className={cn(c, 'text-right')}>{num(r.cgst + r.sgst + r.igst)}</td>
          </tr>
        ))}
        <tr className="border-t border-black font-bold">
          <td className="px-1.5 py-0.5 text-right">Total</td>
          <td className={cn(c, 'text-right')}>{num(sums.taxable)}</td>
          {inter ? (
            <>
              <td className={c} />
              <td className={cn(c, 'text-right')}>{num(sums.igst)}</td>
            </>
          ) : (
            <>
              <td className={c} />
              <td className={cn(c, 'text-right')}>{num(sums.cgst)}</td>
              <td className={c} />
              <td className={cn(c, 'text-right')}>{num(sums.sgst)}</td>
            </>
          )}
          <td className={cn(c, 'text-right')}>{num(totalTax)}</td>
        </tr>
      </tbody>
    </table>
  )
}

const GroupHead = ({ c }: { c: string }) => (
  <>
    <th className={cn(c, 'text-center font-normal')}>Rate</th>
    <th className={cn(c, 'text-center font-normal')}>Amount</th>
  </>
)

// ---------------------------------------------------------------------------------------------
// Price sheet (quotations, proforma invoices)
// ---------------------------------------------------------------------------------------------
function PriceSheet({ d, p, org }: Props) {
  const isPI = d.type === 'proforma'
  const short = isPI ? 'PI' : 'QUOTATION'
  const bos = d.taxMode === 'bos'
  const party = d.customerSnapshot as Party
  const t = d.totals
  const charges = d.otherCharges?.amount ? d.otherCharges : null
  const bank = p && 'bank' in p ? p.bank : p?.banks?.[0]
  const showSeal = p?.showSeal ?? d.showSeal !== false
  const pan = panOf(org.gstin)
  const contact = [org.phone && `Phone: ${org.phone}`, org.email && `E-Mail: ${org.email}`].filter(Boolean).join('   ')
  const meta: [string, string][] = [
    [`${short} NUMBER`, d.number],
    [`${short} DATE`, slashDate(d.date)],
    ...(d.validUntil ? [['VALID UNTIL', slashDate(d.validUntil)] as [string, string]] : []),
  ]
  const bankLines =
    bank && (bank.accountNo || bank.bankName)
      ? (
          [
            ['Beneficiary bank Account No', bank.accountNo],
            ['Beneficiary bank Name', bank.bankName],
            ['Beneficiary Name', bank.holder],
            ['Beneficiary Bank IFSC code', bank.ifsc],
            ['Beneficiary Branch', bank.branch],
          ] as [string, string | undefined][]
        )
          .filter(([, v]) => v)
          .map(([k, v]) => `${k} : ${v}`)
      : []
  const disc = d.items.some((i) => i.discountPct)
  const cols: [string, number][] = [
    ['SNO', 7],
    ['DESCRIPTION OF GOODS', disc ? 28 : 35],
    ['HSN CODE /SAC CODE', 12],
    ['Quantity', 9],
    ['UQC', 8],
    ...(disc ? [['Disc %', 7] as [string, number]] : []),
    ['Unit price', 13],
    ['Total', 16],
  ]
  const rows: [string, number][] = [
    ['TAXABLE', t.taxable - (charges?.amount || 0)],
    ...(charges ? [[(charges.label || 'Other charges').toUpperCase(), charges.amount] as [string, number]] : []),
    ...(bos ? [] : taxByRate(d).map((r) => [`TAX ${r.rate} %`, r.tax] as [string, number])),
    ...(d.extraDiscount ? [['DISCOUNT', -d.extraDiscount] as [string, number]] : []),
    ...(t.roundOff ? [['ROUND OFF', t.roundOff] as [string, number]] : []),
    ['Total Amount', t.grandTotal],
  ]
  const terms = String(d.terms || '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean)
  const band = 'border-b border-black px-1.5 py-1'
  const tc = 'border-l border-black px-1.5 py-2 first:border-l-0'

  return (
    <Page>
      <div className="border border-black [&>*:last-child]:border-b-0">
        <div className="flex items-center border-b border-black px-2 py-2">
          {p?.logo ? <img src={p.logo.url} alt="" className="h-12 w-12 shrink-0 object-contain" /> : null}
          <h2 className="flex-1 text-center text-[22px] uppercase">{org.name}</h2>
          {p?.logo ? <span className="w-12 shrink-0" /> : null}
        </div>
        {org.address && <p className={cn(band, 'text-center font-bold')}>Reg Off: {oneLine(org.address)}</p>}
        {contact && <p className={cn(band, 'text-center')}>{contact}</p>}
        {org.gstin && <p className={cn(band, 'text-center font-bold')}>GST NO- {org.gstin}</p>}
        <p className={cn(band, 'text-center font-bold')}>{isPI ? 'PROFORMA INVOICE' : 'QUOTATION'}</p>

        <div className="grid grid-cols-[46fr_54fr] border-b border-black">
          <div className="space-y-0.5 border-r border-black p-1.5 font-bold">
            <p className="underline">Bill To Address:</p>
            <p>{party.name}</p>
            {party.company && party.company !== party.name && <p>{party.company}</p>}
            {party.address && <p className="whitespace-pre-line">{party.address}</p>}
            {party.phone && <p>MOB : {party.phone}</p>}
            {party.gstin && <p>GSTIN : {party.gstin}</p>}
            <p className="pt-1.5 underline">Ship To Address/ Delivery Address:</p>
            <p>{party.name}</p>
            <p>
              {[oneLine(party.shippingAddress || party.address), party.phone && `MOB : ${party.phone}`, party.gstin && `GSTIN : ${party.gstin}`]
                .filter(Boolean)
                .join('  ')}
            </p>
          </div>
          <div>
            {meta.map(([k, v]) => (
              <div key={k} className="grid grid-cols-[42fr_58fr] border-b border-black">
                <p className="flex min-h-[44px] items-center justify-center border-r border-black px-1 text-center font-bold">{k}</p>
                <p className="flex items-center justify-center px-1">{v}</p>
              </div>
            ))}
            {bankLines.length > 0 && (
              <>
                <p className="border-b border-black py-0.5 text-center font-bold">Bank Details</p>
                <div className="space-y-0.5 py-1.5 text-center font-bold">
                  {bankLines.map((l) => (
                    <p key={l}>{l}</p>
                  ))}
                </div>
              </>
            )}
            {p?.upi && (
              <div className="flex items-center justify-center gap-2 pb-1.5">
                <img src={p.upi.qr} alt={`UPI QR code to pay ${money(p.upi.amount)}`} className="h-16 w-16" />
                <div>
                  <p className="font-bold">Scan to pay with UPI</p>
                  <p>{p.upiId}</p>
                </div>
              </div>
            )}
          </div>
        </div>

        <table className="w-full border-collapse border-b border-black">
          <colgroup>
            {cols.map(([k, w]) => (
              <col key={k} style={{ width: `${w}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-black">
              {cols.map(([k]) => (
                <th key={k} className={cn(tc, 'text-center font-bold')}>
                  {k}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.items.map((it, n) => (
              <tr key={n} className="border-b border-black last:border-b-0">
                <td className={cn(tc, 'text-center')}>{n + 1}</td>
                <td className={cn(tc, 'text-center')}>
                  <p className="font-bold">{it.name}</p>
                  {it.description && <p className="whitespace-pre-line text-[10px] italic">{it.description}</p>}
                </td>
                <td className={cn(tc, 'text-center font-bold')}>{it.hsn}</td>
                <td className={cn(tc, 'text-center font-bold tabular-nums')}>{qtyText(it.qty)}</td>
                <td className={cn(tc, 'text-center font-bold')}>{(it.unit || '').toUpperCase()}</td>
                {disc && <td className={cn(tc, 'text-center font-bold')}>{it.discountPct ? `${it.discountPct}%` : ''}</td>}
                <td className={cn(tc, 'text-right tabular-nums')}>{num(it.unitPrice)}</td>
                <td className={cn(tc, 'text-right tabular-nums')}>{num(it.taxable ?? it.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <div className="flex justify-end border-b border-black">
          <table className="border-collapse font-bold tabular-nums" style={{ width: '29%' }}>
            <tbody>
              {rows.map(([k, v]) => (
                <tr key={k} className="border-b border-black last:border-b-0">
                  <td className="border-l border-black px-1.5 py-px text-right" style={{ width: '45%' }}>
                    {k}
                  </td>
                  <td className="border-l border-black px-1.5 py-px text-right">{num(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className={cn(band, 'font-bold')}>TOTAL : {amountWords(t.grandTotal)} only</p>
        {terms.map((x, i) => (
          <p key={i} className={cn(band, 'font-bold')}>
            {x}
          </p>
        ))}
        {d.notes && <p className={cn(band, 'whitespace-pre-line')}>Note : {d.notes}</p>}
        {pan && <p className={cn(band, 'font-bold')}>Company&apos;s PAN No: {pan}</p>}
        <div className={band}>
          <p className="font-bold underline">Declaration</p>
          <p className="text-[10px]">{declarationOf(d.type)}</p>
        </div>
        <div className={cn(band, 'flex min-h-[72px] flex-col items-end')}>
          <p className="font-bold">for {org.name}</p>
          <div className="flex flex-1 items-center gap-3 py-1">
            {showSeal && p?.seal && <img src={p.seal.url} alt="Seal" className="h-12 w-12 rounded-full object-contain" />}
            {showSeal && p?.signature && <img src={p.signature.url} alt="Signature" className="h-10 object-contain" />}
          </div>
          <p className="text-[10px] text-[#555]">{p?.signName ? `${p.signName} · ` : ''}Authorised Signatory</p>
        </div>
        {p?.jurisdiction && <p className={cn(band, 'text-center font-bold')}>SUBJECT TO {p.jurisdiction.toUpperCase()} JURISDICTION</p>}
      </div>
    </Page>
  )
}

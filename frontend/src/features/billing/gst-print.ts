import { GST_STATES } from '@/features/services/ops'
import type { BDoc } from './types'

/**
 * Helpers for the "GST format" print design (PrintGst.tsx); the server PDF
 * (backend/src/modules/billing-plus/pdf-tax-invoice.js and pdf-gst.js) does the same.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ist = (v: string | Date) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-')

/** 15-Dec-26 */
export const dmy = (v?: string | Date | null) => {
  if (!v) return ''
  const [y, m, d] = ist(v)
  return `${d}-${MONTHS[Number(m) - 1]}-${y.padStart(4, '0').slice(2)}`
}

/** 15/12/2026 */
export const slashDate = (v?: string | Date | null) => {
  if (!v) return ''
  const [y, m, d] = ist(v)
  return `${d}/${m}/${y}`
}

const DAY_MS = 86_400_000
/** The calendar day (IST) of a date, as a number of days, for counting the days between two dates. */
const dayNo = (v: string | Date) => {
  const [y, m, d] = ist(v)
  return Date.UTC(Number(y), Number(m) - 1, Number(d)) / DAY_MS
}

/**
 * The days to pay, worked out from the invoice date and the due date: "30 Days", "1 Day", or "Immediate" when it is due on the
 * invoice date (or before it). '' when there is no due date.
 */
export function paymentDays(date?: string | null, due?: string | null) {
  if (!date || !due) return ''
  const days = Math.round(dayNo(due) - dayNo(date))
  return days <= 0 ? 'Immediate' : `${days} ${days === 1 ? 'Day' : 'Days'}`
}

/** One box of the details grid: its label as printed, what goes in it, and a lighter second part after it (the due date). */
export type GridBox = { label: string; value: string; note?: string }

/**
 * The boxes of the tax invoice's details grid, row by row (left box, right box). The server PDF (pdf-tax-invoice.js) prints the same: a box
 * shows what was typed in "Dispatch and reference details", else what the document already knows (the challan an invoice was made
 * from, the vehicle of the delivery window, the days to pay, the invoice a credit note is against), else nothing. "Terms of Delivery"
 * is the big box under the grid (termsOfDelivery).
 */
export function detailsGrid(d: BDoc): GridBox[][] {
  const x = d.dispatch || {}
  const typed = (v?: string | null) => String(v || '').trim()
  const day = (v?: string | null) => (typed(v) ? dmy(typed(v)) : '')
  const challan = d.sourceDoc?.type === 'challan' ? d.sourceDoc : null
  const docNo = d.type === 'challan' ? 'Challan No.' : d.type === 'credit_note' ? 'Credit Note No.' : 'Invoice No.'
  // "PO 4512 dt. 10-Jan-27": the reference as typed in "Dates & reference", with its date.
  const refDate = day(x.referenceDate)
  const reference = [typed(d.reference), refDate && (typed(d.reference) ? `dt. ${refDate}` : refDate)].filter(Boolean).join(' ')
  const payment = typed(x.paymentTerms)
  const days = payment ? '' : paymentDays(d.date, d.dueDate)
  return [
    [{ label: docNo, value: d.number }, { label: 'Dated', value: dmy(d.date) }],
    [
      { label: 'Delivery Note', value: typed(x.deliveryNote) || challan?.number || '' },
      { label: 'Mode/Terms of Payment', value: payment || days, note: days && d.dueDate ? `(Due ${dmy(d.dueDate)})` : '' },
    ],
    [
      { label: 'Reference No. & Date.', value: reference },
      { label: 'Other References', value: typed(x.otherReferences) || (d.againstDoc ? `Against ${d.againstDoc.number}${d.againstDoc.date ? ` dt. ${dmy(d.againstDoc.date)}` : ''}` : '') },
    ],
    [
      { label: "Buyer's Order No.", value: typed(x.buyerOrderNo) },
      { label: 'Dated', value: day(x.buyerOrderDate) },
    ],
    [
      { label: 'Dispatch Doc No.', value: typed(x.dispatchDocNo) },
      { label: 'Delivery Note Date', value: day(x.deliveryNoteDate) || (!typed(x.deliveryNote) && challan?.date ? dmy(challan.date) : '') },
    ],
    [
      { label: 'Dispatched through', value: typed(x.dispatchedThrough) || (d.delivery?.vehicle ? `Vehicle ${d.delivery.vehicle}` : '') },
      { label: 'Destination', value: typed(x.destination) },
    ],
  ]
}

/** The "Terms of Delivery" box: what was typed on the document (a new invoice starts with the company's default, copied when it is made). */
export const termsOfDelivery = (d: BDoc) => String(d.dispatch?.termsOfDelivery || '').trim()

/** 2,500.00 (no currency sign); negatives as (-)100.00. */
export const num = (p?: number | null) => {
  const v = Number(p) || 0
  const s = (Math.abs(v) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return v < 0 ? `(-)${s}` : s
}

export const qtyText = (q: number) => Number(q || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })

/** Address lines on one line: "No 12,\nMain Road" → "No 12, Main Road". */
export const oneLine = (s?: string) =>
  String(s || '')
    .split('\n')
    .map((l) => l.trim().replace(/,+$/, '').trim())
    .filter(Boolean)
    .join(', ')

/** GST state code: the GSTIN's first two digits, else from the state name (the current code where a state has two). */
export function stateCode(gstin?: string, state?: string) {
  const g = String(gstin || '').trim()
  if (GST_STATES[g.slice(0, 2)]) return g.slice(0, 2)
  const name = String(state || '')
    .trim()
    .toLowerCase()
  if (!name) return ''
  return (
    Object.keys(GST_STATES)
      .filter((c) => GST_STATES[c].toLowerCase() === name)
      .sort()
      .pop() || ''
  )
}

/** The PAN inside a GSTIN (characters 3 to 12), or '' when it does not have the PAN pattern. */
export function panOf(gstin?: string) {
  const g = String(gstin || '')
    .trim()
    .toUpperCase()
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$/.test(g) ? g.slice(2, 12) : ''
}

/** The company's PAN for the paper: the one typed in Settings, else the PAN inside its GSTIN ('' when neither). */
export const companyPan = (org: { pan?: string; gstin?: string }) =>
  String(org.pan || '')
    .trim()
    .toUpperCase() || panOf(org.gstin)

/**
 * The billed-to address lines of a document's customer snapshot: the address as typed, then one "City - PIN" line when the snapshot has a PIN
 * (or a city the typed text does not name). The same rule as the server's (identity.js addressLines), so the screen and the PDF agree; a document
 * made before the snapshot kept city and PIN prints as typed.
 */
export function billedAddress(c: { address?: string; city?: string; state?: string; pincode?: string }): string[] {
  const text = (v?: string) => String(v ?? '').trim()
  const lines = text(c.address)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const all = lines.join(' ').toLowerCase()
  const pin = text(c.pincode)
  const city = text(c.city)
  const place = city || text(c.state)
  if (pin) {
    if (!all.includes(pin.toLowerCase())) {
      // An address whose last line is just the city gets that line turned into "City - PIN", not the city twice.
      if (place && lines.length && lines[lines.length - 1].toLowerCase() === place.toLowerCase()) lines.pop()
      lines.push(place ? `${place} - ${pin}` : pin)
    }
  } else if (city && !all.includes(city.toLowerCase())) {
    lines.push(city)
  }
  return lines
}

export type TaxRow = { hsn: string; rate: number; taxable: number; cgst: number; sgst: number; igst: number }

/** Tax by HSN/SAC and rate, other charges as their own row. */
export function taxSummary(d: BDoc): TaxRow[] {
  const rows = new Map<string, TaxRow>()
  for (const it of d.items) {
    const key = `${it.hsn || ''}|${it.gstRate || 0}`
    const r = rows.get(key) || { hsn: it.hsn || '', rate: it.gstRate || 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 }
    r.taxable += it.taxable || 0
    r.cgst += it.cgst || 0
    r.sgst += it.sgst || 0
    r.igst += it.igst || 0
    rows.set(key, r)
  }
  const out = [...rows.values()]
  const ch = d.otherCharges
  if (ch?.amount)
    out.push({ hsn: ch.label || 'Other charges', rate: ch.gstRate || 0, taxable: ch.amount, cgst: ch.cgst || 0, sgst: ch.sgst || 0, igst: ch.igst || 0 })
  return out
}

/** GST by rate, highest first: the "TAX 18 %" lines of a price sheet. */
export function taxByRate(d: BDoc) {
  const m = new Map<number, number>()
  const add = (rate: number, v: number) => m.set(rate, (m.get(rate) || 0) + v)
  for (const it of d.items) add(it.gstRate || 0, (it.cgst || 0) + (it.sgst || 0) + (it.igst || 0))
  const ch = d.otherCharges
  if (ch?.amount) add(ch.gstRate || 0, (ch.cgst || 0) + (ch.sgst || 0) + (ch.igst || 0))
  return [...m.entries()]
    .filter(([, tax]) => tax)
    .sort((a, b) => b[0] - a[0])
    .map(([rate, tax]) => ({ rate, tax }))
}

const NOUN: Record<string, string> = {
  invoice: 'invoice',
  challan: 'delivery challan',
  credit_note: 'credit note',
  quotation: 'quotation',
  proforma: 'proforma invoice',
}
export const declarationOf = (type: string) =>
  `We declare that this ${NOUN[type] || 'document'} shows the actual price of the goods described and that all particulars are true and correct.`

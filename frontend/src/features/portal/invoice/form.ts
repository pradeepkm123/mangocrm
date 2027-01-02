import { previewTotals } from '@/lib/money'
import type { Totals } from '@/lib/types'
import { toRupees } from '@/lib/utils'
import type { Draft, InvoiceBody, Party } from './api'

/**
 * The form of the vendor's own tax invoice, without React: what the boxes hold (the text as typed, money in RUPEES), how it becomes the
 * PUT body, what is wrong with it before anything is sent (the same rules as backend vendor-invoices/validators.js, so the words are
 * said under the box instead of after a round trip), whether anything changed, and the preview of the totals.
 *
 * The server works every amount out again from the dispatch and what is typed here; nothing this file calculates is sent or printed.
 */

export type LineForm = {
  lineId: string; name: string; unit: string
  /** The quantity of the dispatch: shown, never typed. */
  qty: number
  hsn: string; box: string
  /** Rupees as typed ('100', '333.33'). */
  price: string
  /** GST % as typed ('18', '2.5'). */
  gst: string
  /** What the order says, in paise and %: a line that differs needs its reason. */
  orderPrice: number; orderGstRate: number
  why: string
}
export type InvoiceForm = {
  number: string; date: string; time: string; reverseCharge: 'Y' | 'N'; orderNo: string; orderDate: string
  transport: Draft['transport']
  irn: string; ackNo: string; ackDate: string
  /** The QR picture: the file's id, and its name when it was uploaded on this screen. */
  qr: { id: string; name: string } | null
  roundOff: boolean
  lines: LineForm[]
  bankLine: string; terms: string; jurisdiction: string
}

/** The form's own boxes from what the server prefilled (paise become rupees here, once). */
export function fromDraft(d: Draft): InvoiceForm {
  return {
    number: d.number, date: d.date, time: d.time, reverseCharge: d.reverseCharge, orderNo: d.orderNo, orderDate: d.orderDate,
    transport: { ...d.transport },
    irn: d.eInvoice.irn, ackNo: d.eInvoice.ackNo, ackDate: d.eInvoice.ackDate,
    qr: d.eInvoice.qrFileId ? { id: d.eInvoice.qrFileId, name: '' } : null,
    roundOff: d.roundOff,
    lines: d.lines.map((l) => ({
      lineId: l.lineId, name: l.name, unit: l.unit, qty: l.qty, hsn: l.hsn, box: l.box, price: toRupees(l.unitPrice), gst: String(l.gstRate),
      orderPrice: l.orderPrice, orderGstRate: l.orderGstRate, why: l.why,
    })),
    bankLine: d.issuerOverride.bankLine, terms: d.issuerOverride.terms, jurisdiction: d.issuerOverride.jurisdiction,
  }
}

/** Rupees as typed ('333.33') into paise; null for anything that is not an amount with at most two decimals. */
export function paiseOf(text: string): number | null {
  const t = text.trim()
  return /^\d+(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : null
}
const rateOf = (text: string): number | null => (/^\d{1,2}(\.\d{1,2})?$/.test(text.trim()) ? Number(text) : null)

/** The price or the GST rate of this line is not the order's: the server asks why. */
export const differs = (l: LineForm) => paiseOf(l.price) !== l.orderPrice || rateOf(l.gst) !== l.orderGstRate

/** What PUT takes (rupees). `rev`: the version opened, for an invoice that was made before; `refresh`: print it with the vendor's current details. */
export function toBody(f: InvoiceForm, opts: { rev?: number; refresh?: boolean } = {}): InvoiceBody {
  const body: InvoiceBody = {
    number: f.number.trim(), date: f.date, time: f.time, reverseCharge: f.reverseCharge, orderNo: f.orderNo.trim(), orderDate: f.orderDate,
    transport: {
      name: f.transport.name.trim(), vehicleNo: f.transport.vehicleNo.trim(), station: f.transport.station.trim(), grRrNo: f.transport.grRrNo.trim(),
      grRrDate: f.transport.grRrDate, ewayBillNo: f.transport.ewayBillNo.trim(),
    },
    eInvoice: { irn: f.irn.trim(), ackNo: f.ackNo.trim(), ackDate: f.ackDate, qrFileId: f.qr?.id || '' },
    roundOff: f.roundOff,
    lines: f.lines.map((l) => ({
      lineId: l.lineId, hsn: l.hsn.trim(), box: l.box.trim(), unitPrice: (paiseOf(l.price) ?? 0) / 100, gstRate: rateOf(l.gst) ?? 0, why: differs(l) ? l.why.trim() : '',
    })),
    issuerOverride: { bankLine: f.bankLine.trim(), terms: f.terms.trim(), jurisdiction: f.jurisdiction.trim() },
  }
  if (opts.rev !== undefined) body.rev = opts.rev
  if (opts.refresh) body.refreshIssuer = true
  return body
}

/** Has anything been changed since the form was opened (or last saved)? */
export const changed = (now: InvoiceForm, opened: InvoiceForm, refresh = false) => refresh || JSON.stringify(toBody(now)) !== JSON.stringify(toBody(opened))

/** Problems by box: 'number', 'date', 'time', 'ewayBillNo', 'irn', 'ackNo', 'ackDate', 'qr', 'lines.<lineId>.hsn|box|price|gst|why'. */
export type Problems = Record<string, string>
export const lineKey = (lineId: string, box: 'hsn' | 'box' | 'price' | 'gst' | 'why') => `lines.${lineId}.${box}`

/** What is wrong with the form, in the words the server uses (backend vendor-invoices/validators.js). `today`: yyyy-mm-dd in India. */
export function problemsOf(f: InvoiceForm, today: string): Problems {
  const p: Problems = {}
  const n = f.number.trim()
  if (!n) p.number = 'Enter the invoice number'
  else if (n.length > 32) p.number = 'At most 32 characters'
  else if (!/^[A-Za-z0-9/\-. ]+$/.test(n)) p.number = 'Use letters, digits and / - . only in the invoice number'
  else if (!/[A-Za-z0-9]/.test(n)) p.number = 'The invoice number needs a letter or a digit'
  if (!f.date) p.date = 'Enter the invoice date'
  else if (f.date > today) p.date = 'The invoice date cannot be in the future'
  if (f.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time)) p.time = 'Use 24-hour time like 16:45'
  if (f.transport.ewayBillNo.trim() && !/^[0-9]{12}$/.test(f.transport.ewayBillNo.trim())) p.ewayBillNo = 'The e-way bill number has 12 digits'
  const irn = f.irn.trim()
  if (irn && !/^[0-9a-fA-F]{64}$/.test(irn)) p.irn = 'The IRN has 64 letters and digits (0-9, a-f)'
  const given = [irn, f.ackNo.trim(), f.ackDate].filter(Boolean).length
  if (given > 0 && given < 3) {
    const together = 'Give the IRN, the Ack. no. and the Ack. date together, or none of them'
    if (!irn) p.irn ||= together
    if (!f.ackNo.trim()) p.ackNo = together
    if (!f.ackDate) p.ackDate = together
  }
  for (const l of f.lines) {
    const h = l.hsn.trim()
    if (h && !/^\d{4,8}$/.test(h)) p[lineKey(l.lineId, 'hsn')] = 'The HSN code has 4 to 8 digits'
    if (l.box.trim().length > 20) p[lineKey(l.lineId, 'box')] = 'At most 20 characters'
    const price = paiseOf(l.price)
    if (!l.price.trim()) p[lineKey(l.lineId, 'price')] = 'Enter the price'
    else if (price === null) p[lineKey(l.lineId, 'price')] = 'Enter rupees with at most 2 decimals'
    else if (price > 1e9 * 100) p[lineKey(l.lineId, 'price')] = 'That price is too large'
    const rate = rateOf(l.gst)
    if (!l.gst.trim()) p[lineKey(l.lineId, 'gst')] = 'Enter the GST %'
    else if (rate === null || rate > 28) p[lineKey(l.lineId, 'gst')] = 'GST is 0 to 28'
    if (differs(l) && price !== null && rate !== null) {
      const w = l.why.trim()
      if (w.length < 3) p[lineKey(l.lineId, 'why')] = 'Say why it differs from the order'
      else if (w.length > 200) p[lineKey(l.lineId, 'why')] = 'At most 200 characters'
    }
  }
  return p
}

/**
 * The server's refusal sorted onto the boxes it names. Its keys are 'number', 'date', 'time', 'orderNo', 'orderDate' and
 * 'lines.<lineId>.why'; a nested problem of the zod checker arrives under its first name ('lines', 'transport', 'eInvoice', ...), with
 * the words of the first one, and is shown as a note above the form.
 */
export function serverProblems(fieldErrors: Record<string, string>): { boxes: Problems; notes: string[] } {
  const boxes: Problems = {}
  const notes: string[] = []
  for (const [k, v] of Object.entries(fieldErrors)) {
    if (['number', 'date', 'time', 'orderNo', 'orderDate'].includes(k) || /^lines\.[^.]+\.(why|hsn|box|price|gst)$/.test(k)) boxes[k] = v
    else if (!notes.includes(v)) notes.push(v)
  }
  return { boxes, notes }
}

/** Is the tax of this invoice IGST (true) or CGST + SGST (false)? From the two GSTINs' states as the server names them; null when a GSTIN or its state is missing. */
export function interStateOf(issuer: Pick<Party, 'gstin' | 'stateName'>, billedTo: Pick<Party, 'gstin' | 'stateName'>): boolean | null {
  if (!issuer.gstin || !billedTo.gstin || !issuer.stateName || !billedTo.stateName) return null
  return issuer.stateName !== billedTo.stateName
}

/** The totals the lines come to, for the preview under the form. Uses the one function the company's own editor uses (lib/money.ts previewTotals). */
export function previewOf(f: InvoiceForm, interState: boolean): Totals | null {
  if (!f.lines.length) return null
  const items = f.lines.map((l) => ({ name: l.name, qty: l.qty, unitPrice: paiseOf(l.price) ?? 0, gstRate: rateOf(l.gst) ?? 0 }))
  return previewTotals(items, interState, 0, { roundOff: f.roundOff }).totals
}

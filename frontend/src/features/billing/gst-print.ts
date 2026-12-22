import { GST_STATES } from '@/features/services/ops'
import type { BDoc } from './types'

/**
 * Helpers for the "GST format" print design (PrintGst.tsx); the server PDF
 * (backend/src/modules/billing-plus/pdf-gst.js) does the same.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ist = (v: string | Date) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-')

/** 15-Dec-26 */
export const dmy = (v?: string | Date | null) => {
  if (!v) return ''
  const [y, m, d] = ist(v)
  return `${d}-${MONTHS[Number(m) - 1]}-${y.slice(2)}`
}

/** 15/12/2026 */
export const slashDate = (v?: string | Date | null) => {
  if (!v) return ''
  const [y, m, d] = ist(v)
  return `${d}/${m}/${y}`
}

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

import type { LineItem, Totals } from './types'

const split = (tax: number, interState: boolean) => {
  if (interState) return { cgst: 0, sgst: 0, igst: tax }
  const cgst = Math.round(tax / 2)
  return { cgst, sgst: tax - cgst, igst: 0 }
}

export type ChargesTotals = { amount: number; gstRate: number; cgst: number; sgst: number; igst: number; total: number }

/**
 * Client-side preview of GST totals, mirroring backend/src/utils/money.js computeTotals exactly.
 * Amounts are integer paise. Other charges are taxed at the highest GST rate among the lines;
 * roundOff (default on) rounds the total to the rupee. The server recomputes on save.
 * `keep`: the saved totals of the document being edited. A credit note the server made against an
 * invoice is not rounded but carries its own round-off (under ₹2); like billing.service.js buildDoc,
 * the preview keeps it while the document stays unrounded and the goods still come to the same.
 */
export function previewTotals(
  items: LineItem[],
  interState: boolean,
  extraDiscount = 0,
  opts: { charges?: number; roundOff?: boolean; keep?: Pick<Totals, 'roundOff' | 'grandTotal'> | null } = {},
): { lines: LineItem[]; totals: Totals; charges: ChargesTotals } {
  let subTotal = 0, discount = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0
  const lines = items.map((it) => {
    const gross = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0))
    const disc = Math.round((gross * (Number(it.discountPct) || 0)) / 100)
    const t = gross - disc
    const tax = Math.round((t * (Number(it.gstRate) || 0)) / 100)
    const x = split(tax, interState)
    subTotal += gross; discount += disc; taxable += t; cgst += x.cgst; sgst += x.sgst; igst += x.igst
    return { ...it, amount: gross, taxable: t, cgst: x.cgst, sgst: x.sgst, igst: x.igst, total: t + tax }
  })
  const amount = Math.max(0, Math.round(Number(opts.charges) || 0))
  const gstRate = amount ? lines.reduce((m, l) => Math.max(m, Number(l.gstRate) || 0), 0) : 0
  const chargeTax = Math.round((amount * gstRate) / 100)
  const c = split(chargeTax, interState)
  taxable += amount; cgst += c.cgst; sgst += c.sgst; igst += c.igst
  const extra = Math.min(Math.round(extraDiscount), taxable + cgst + sgst + igst)
  const before = taxable + cgst + sgst + igst - extra
  let grandTotal = opts.roundOff === false ? before : Math.round(before / 100) * 100
  const had = opts.roundOff === false ? opts.keep?.roundOff || 0 : 0
  if (had && Math.abs(had) < 200 && before === (opts.keep?.grandTotal || 0) - had) grandTotal = before + had
  return {
    lines,
    charges: { amount, gstRate, ...c, total: amount + chargeTax },
    totals: { subTotal, discount: discount + extra, taxable, cgst, sgst, igst, charges: amount, roundOff: grandTotal - before, grandTotal },
  }
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
const two = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`)
const three = (n: number) => `${n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' : '') : ''}${n % 100 ? two(n % 100) : ''}`

/** Indian-system amount in words, e.g. "Rupees One Lakh Twenty Thousand Only". */
export function rupeesInWords(paise: number) {
  return `Rupees ${rupeeWords(paise)} Only`
}

/** Rupees and paise in words: "Fifty Nine Thousand", "Fifty Nine Thousand and Twenty Paise". */
export function amountWords(paise: number) {
  const p = Math.abs(Math.round(paise || 0)) % 100
  return p ? `${rupeeWords(paise)} and ${two(p)} Paise` : rupeeWords(paise)
}

/** Tax-invoice style: "INR Fifty Nine Thousand Only". */
export const inrWords = (paise: number) => `INR ${amountWords(paise)} Only`

/**
 * The price sheet's style (quotations and proformas), with "and" before the last two digits as in speech and on cheques:
 * 38881000 paise → "Three Lakh Eighty Eight Thousand Eight Hundred and Ten"; 10500 → "One Hundred and Five"; 1000000 → "Ten Thousand".
 * Every other amount in words (amountWords, inrWords) stays as it was; the server PDF uses the same words (billing-plus/words.js).
 */
export function priceSheetWords(paise: number) {
  const rupees = Math.floor(Math.abs(paise || 0) / 100)
  const low = rupees % 100
  const high = rupees - low
  const p = Math.abs(Math.round(paise || 0)) % 100
  const words = high && low ? `${rupeeWords(high * 100)} and ${two(low)}` : rupeeWords(rupees * 100)
  return p ? `${words} and ${two(p)} Paise` : words
}

/** Whole rupees in words ("Zero" for nothing). */
function rupeeWords(paise: number) {
  let n = Math.floor(Math.abs(paise || 0) / 100)
  if (n === 0) return 'Zero'
  const parts: string[] = []
  const crore = Math.floor(n / 1e7); n %= 1e7
  const lakh = Math.floor(n / 1e5); n %= 1e5
  const thousand = Math.floor(n / 1e3); n %= 1e3
  if (crore) parts.push(`${three(crore)} Crore`)
  if (lakh) parts.push(`${two(lakh)} Lakh`)
  if (thousand) parts.push(`${two(thousand)} Thousand`)
  if (n) parts.push(three(n))
  return parts.join(' ')
}

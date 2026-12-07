import type { LineItem, Totals } from './types'

/**
 * Client-side preview of GST totals, mirroring backend/src/utils/money.js.
 * Amounts are integer paise. The server recomputes on save and is the source of truth.
 */
export function previewTotals(items: LineItem[], interState: boolean, extraDiscount = 0): { lines: LineItem[]; totals: Totals } {
  let subTotal = 0, discount = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0
  const lines = items.map((it) => {
    const gross = Math.round((Number(it.qty) || 0) * (Number(it.unitPrice) || 0))
    const disc = Math.round((gross * (Number(it.discountPct) || 0)) / 100)
    const t = gross - disc
    const tax = Math.round((t * (Number(it.gstRate) || 0)) / 100)
    const c = interState ? 0 : Math.round(tax / 2)
    const s = interState ? 0 : tax - c
    const i = interState ? tax : 0
    subTotal += gross; discount += disc; taxable += t; cgst += c; sgst += s; igst += i
    return { ...it, amount: gross, taxable: t, cgst: c, sgst: s, igst: i, total: t + tax }
  })
  const extra = Math.min(Math.round(extraDiscount), taxable + cgst + sgst + igst)
  const before = taxable + cgst + sgst + igst - extra
  const grandTotal = Math.round(before / 100) * 100
  return { lines, totals: { subTotal, discount: discount + extra, taxable, cgst, sgst, igst, roundOff: grandTotal - before, grandTotal } }
}

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
const two = (n: number) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}`)
const three = (n: number) => `${n >= 100 ? ONES[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' ' : '') : ''}${n % 100 ? two(n % 100) : ''}`

/** Indian-system amount in words, e.g. "Rupees One Lakh Twenty Thousand Only". */
export function rupeesInWords(paise: number) {
  let n = Math.floor(Math.abs(paise) / 100)
  if (n === 0) return 'Rupees Zero Only'
  const parts: string[] = []
  const crore = Math.floor(n / 1e7); n %= 1e7
  const lakh = Math.floor(n / 1e5); n %= 1e5
  const thousand = Math.floor(n / 1e3); n %= 1e3
  if (crore) parts.push(`${three(crore)} Crore`)
  if (lakh) parts.push(`${two(lakh)} Lakh`)
  if (thousand) parts.push(`${two(thousand)} Thousand`)
  if (n) parts.push(three(n))
  return `Rupees ${parts.join(' ')} Only`
}

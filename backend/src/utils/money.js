// All money is stored as integer minor units (paise for INR). Never use floats for stored amounts.

export const toMinor = (rupees) => Math.round(Number(rupees || 0) * 100);
export const fromMinor = (paise) => Number(paise || 0) / 100;

/** Round half-up to an integer number of paise. */
const r = (n) => Math.round(n);

/**
 * Compute GST line + document totals.
 * items: [{ qty, unitPrice (paise), discountPct, gstRate }]
 * interState: true → IGST, false → CGST + SGST split equally.
 */
export function computeTotals(items, { interState = false, extraDiscount = 0 } = {}) {
  let subTotal = 0, discount = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0;
  const lines = items.map((it) => {
    const qty = Number(it.qty) || 0;
    const gross = r(qty * (Number(it.unitPrice) || 0));
    const disc = r((gross * (Number(it.discountPct) || 0)) / 100);
    const lineTaxable = gross - disc;
    const rate = Number(it.gstRate) || 0;
    const tax = r((lineTaxable * rate) / 100);
    let lc = 0, ls = 0, li = 0;
    if (interState) li = tax;
    else { lc = r(tax / 2); ls = tax - lc; }
    subTotal += gross; discount += disc; taxable += lineTaxable; cgst += lc; sgst += ls; igst += li;
    return { ...it, qty, amount: gross, discount: disc, taxable: lineTaxable, cgst: lc, sgst: ls, igst: li, total: lineTaxable + tax };
  });
  const extra = Math.min(r(Number(extraDiscount) || 0), taxable + cgst + sgst + igst);
  const beforeRound = taxable + cgst + sgst + igst - extra;
  // Round grand total to the nearest rupee, as is customary on Indian invoices.
  const grandTotal = Math.round(beforeRound / 100) * 100;
  return {
    lines,
    totals: { subTotal, discount: discount + extra, taxable, cgst, sgst, igst, roundOff: grandTotal - beforeRound, grandTotal },
  };
}

// All money is stored as integer minor units (paise for INR). Never use floats for stored amounts.

export const toMinor = (rupees) => Math.round(Number(rupees || 0) * 100);
export const fromMinor = (paise) => Number(paise || 0) / 100;

/** Round half-up to an integer number of paise. */
const r = (n) => Math.round(n);

/** Split a tax amount into CGST + SGST (intra-state) or IGST (inter-state). */
const split = (tax, interState) => {
  if (interState) return { cgst: 0, sgst: 0, igst: tax };
  const cgst = r(tax / 2);
  return { cgst, sgst: tax - cgst, igst: 0 };
};

/**
 * Compute GST line + document totals.
 * items: [{ qty, unitPrice (paise), discountPct, gstRate }]
 * interState: true → IGST, false → CGST + SGST split equally.
 * extraDiscount: discount on the total (paise), taken off after tax.
 * charges: other charges such as delivery or packing (paise, excl. GST). They follow the
 *   principal supply, so they are taxed at the highest GST rate among the lines (0 when every
 *   line is 0%, e.g. a bill of supply) and add to the taxable value.
 * roundOff: round the grand total to the nearest rupee (the default, customary on Indian
 *   invoices); false keeps the exact paise.
 * The browser preview (frontend/src/lib/money.ts previewTotals) mirrors this function exactly.
 */
export function computeTotals(items, { interState = false, extraDiscount = 0, charges = 0, roundOff = true } = {}) {
  let subTotal = 0, discount = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0;
  const lines = items.map((it) => {
    const qty = Number(it.qty) || 0;
    const gross = r(qty * (Number(it.unitPrice) || 0));
    const disc = r((gross * (Number(it.discountPct) || 0)) / 100);
    const lineTaxable = gross - disc;
    const rate = Number(it.gstRate) || 0;
    const tax = r((lineTaxable * rate) / 100);
    const t = split(tax, interState);
    subTotal += gross; discount += disc; taxable += lineTaxable; cgst += t.cgst; sgst += t.sgst; igst += t.igst;
    return { ...it, qty, amount: gross, discount: disc, taxable: lineTaxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst, total: lineTaxable + tax };
  });
  const chargeAmount = Math.max(0, r(Number(charges) || 0));
  const chargeRate = chargeAmount ? lines.reduce((m, l) => Math.max(m, Number(l.gstRate) || 0), 0) : 0;
  const chargeTax = r((chargeAmount * chargeRate) / 100);
  const ct = split(chargeTax, interState);
  taxable += chargeAmount; cgst += ct.cgst; sgst += ct.sgst; igst += ct.igst;
  const extra = Math.min(r(Number(extraDiscount) || 0), taxable + cgst + sgst + igst);
  const beforeRound = taxable + cgst + sgst + igst - extra;
  const grandTotal = roundOff ? Math.round(beforeRound / 100) * 100 : beforeRound;
  return {
    lines,
    charges: { amount: chargeAmount, gstRate: chargeRate, ...ct, total: chargeAmount + chargeTax },
    totals: { subTotal, discount: discount + extra, taxable, cgst, sgst, igst, charges: chargeAmount, roundOff: grandTotal - beforeRound, grandTotal },
  };
}

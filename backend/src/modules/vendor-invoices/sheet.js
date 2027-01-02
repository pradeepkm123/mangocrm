import { assembleSheet, dmy } from '../billing-plus/invoice-sheet.js';
import { clockText } from './build.js';

/**
 * Source B of the supplier-format invoice (design B.4): a vendor's own invoice, as the neutral sheet the PDF and the screen both draw.
 * Everything comes from the stored invoice: the vendor as it printed itself (`issuer`, a snapshot), the company and the place it ships to
 * (`billedTo`, `shippedTo`, snapshots), the lines and totals calculated when it was saved (`computeTotals`). Nothing is recomputed here:
 * `assembleSheet` checks that the lines, the tax rows and the grand total add up to the paisa (SheetMismatch otherwise).
 *
 * Printed only when somebody typed it: the time, the transport boxes, the e-way bill, the IRN, Ack. no. and Ack. date, the QR picture,
 * the bank line. The company's internal details (PAN, CIN, Udyam) are not on the vendor's copy of "Billed to": it carries what a tax
 * invoice needs of its buyer.
 */

const text = (v) => (v == null ? '' : String(v).trim());
const paragraphs = (t) => text(t).split(/\r?\n[ \t]*\r?\n/).map((p) => p.trim()).filter(Boolean);
const party = (p = {}) => ({
  name: text(p.name), addressLines: [...(p.addressLines || [])], stateName: text(p.stateName), stateCode: text(p.stateCode), gstin: text(p.gstin),
  phones: [...(p.phones || [])], ...(text(p.email) ? { email: text(p.email) } : {}),
});

/**
 * @param {object} invoice a VendorInvoice made in the portal (`lines` not empty), as a plain object
 * @returns {import('../billing-plus/invoice-sheet.js').InvoiceSheet} with `fileId` for the QR picture: pass it through forPortal (the vendor), forBrowser (staff) or forPdf
 */
export function sheetFromVendorInvoice(invoice) {
  const i = typeof invoice.toObject === 'function' ? invoice.toObject() : invoice;
  const t = i.totals || {};
  const isr = i.issuer || {};
  const e = i.eInvoice || {};
  const tr = i.transport || {};
  const qr = e.qrFileId ? { fileId: String(e.qrFileId) } : undefined;
  const place = i.placeOfSupply?.state ? (i.placeOfSupply.code ? `${i.placeOfSupply.state} (${i.placeOfSupply.code})` : i.placeOfSupply.state) : '';
  const einvoice = text(e.irn) || text(e.ackNo) || text(e.ackDate) || qr
    ? { irn: text(e.irn), ackNo: text(e.ackNo), ackDate: dmy(e.ackDate), ...(qr ? { qr } : {}) }
    : null;
  return assembleSheet({
    kind: 'invoice',
    bos: false,
    interState: i.interState === true,
    seller: {
      name: text(isr.name), addressLines: [...(isr.addressLines || [])], stateName: text(isr.stateName), stateCode: text(isr.stateCode), gstin: text(isr.gstin),
      pan: text(isr.pan), phones: [...(isr.phones || [])], email: text(isr.email), cin: text(isr.cin), udyam: text(isr.udyam),
    },
    billedTo: party(i.billedTo),
    shippedTo: party(i.shippedTo),
    meta: {
      number: i.number,
      date: dmy(i.date),
      time: clockText(i.time),
      placeOfSupply: place,
      reverseCharge: i.reverseCharge === 'Y' ? 'Y' : 'N',
      grRrNo: tr.grRrNo,
      grRrDate: dmy(tr.grRrDate),
      transport: tr.name,
      vehicleNo: tr.vehicleNo,
      station: tr.station,
      eWayBillNo: tr.ewayBillNo,
      paymentTerms: i.paymentTerms,
      orderNo: i.orderNo,
      orderDate: dmy(i.orderDate),
    },
    einvoice,
    lines: (i.lines || []).map((l) => ({
      name: l.desc, hsn: l.hsn, box: l.box, qty: l.qty, unit: l.unit, price: l.unitPrice, amount: l.taxable, gstRate: l.gstRate, cgst: l.cgst, sgst: l.sgst, igst: l.igst,
    })),
    subtotal: (t.taxable || 0) - (t.charges || 0),
    charges: [],
    extraDiscount: 0,
    roundOff: t.roundOff || 0,
    grand: t.grandTotal || 0,
    bankLine: isr.bankLine,
    terms: paragraphs(isr.terms),
    jurisdiction: isr.jurisdiction,
    signatory: { forName: text(isr.name) },
  });
}

import { BillingDoc, Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany, currentPartner } from '../../utils/tenantContext.js';
import { BillingAccount } from './model.js';
import { getBillingSettings, termsFor } from './settings.js';
import { customerIdentity, tenantIdentity } from './identity.js';
import { assembleSheet, daysBetween, dmy, istDay, timeText } from './invoice-sheet.js';

/**
 * Source A of the supplier-format invoice (design B.4): the company's own document (a BillingDoc of type invoice, challan or
 * credit note) turned into an InvoiceSheet. The stored lines and totals are used as they are (they were calculated when the document
 * was saved); nothing is recomputed here, and `assembleSheet` checks that they add up.
 *
 * Never printed: the document's `notes`, a line's `costPrice`, credit approvals, the customer's other details. The sheet is built
 * from an allow-list (the fields below), so the partner's copy (`{ partnerCopy: true }`, which reads the company's records as the
 * company) and the staff copy are the same sheet.
 */

export const SHEET_TYPES = ['invoice', 'challan', 'credit_note'];
export const SHEET_TYPES_MESSAGE = 'This format is for invoices, challans and credit notes';

const text = (v) => (v == null ? '' : String(v).trim());
const paragraphs = (t) => text(t).split(/\r?\n[ \t]*\r?\n/).map((p) => p.trim()).filter(Boolean);
/** 'Tamil Nadu (33)'; the name alone when the state has no code; '' when unknown. */
const placeText = (p) => (p?.stateName ? (p.stateCode ? `${p.stateName} (${p.stateCode})` : p.stateName) : '');

/** The bank line of the document: "<bank>[, <branch>], A/C NO. <number>, IFSC <ifsc>". It is the company's own paper, so the number is printed. */
async function bankLine(ctx, d, s) {
  if (d.bankAccountId === null) return ''; // the document says: no bank details
  let b;
  if (d.bankAccountId === undefined) b = (s.banks || [])[0]; // made before the choice existed: the first bank of the billing settings
  else {
    const a = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: d.bankAccountId }).setOptions({ withDeleted: true }).select('name bankName accountNo ifsc').lean();
    if (a) {
      const digits = (v) => String(v || '').replace(/\s+/g, '');
      const same = (s.banks || []).find((x) => digits(x.accountNo) && digits(x.accountNo) === digits(a.accountNo)) || {};
      b = { bankName: a.bankName || a.name, accountNo: a.accountNo, ifsc: a.ifsc, branch: same.branch };
    }
  }
  if (!b || (!text(b.accountNo) && !text(b.ifsc))) return ''; // a cash account is not a bank line
  return [[text(b.bankName) || text(b.label), text(b.branch)].filter(Boolean).join(', '), text(b.accountNo) && `A/C NO. ${text(b.accountNo)}`, text(b.ifsc) && `IFSC ${text(b.ifsc)}`].filter(Boolean).join(', ');
}

/** "30 Days" from the due date when the dispatch boxes do not say how it is paid. */
function paymentTerms(d) {
  const typed = text(d.dispatch?.paymentTerms);
  if (typed) return typed;
  if (!d.dueDate) return '';
  const n = daysBetween(d.date || new Date(), d.dueDate);
  return n <= 0 ? 'Immediate' : n === 1 ? '1 Day' : `${n} Days`;
}

/**
 * The InvoiceSheet of a company document.
 * @param {object} ctx the request's context (tenant)
 * @param {object} doc a BillingDoc (read by the caller, who has proved it may be read)
 * @param {{ partnerCopy?: boolean }} [opts] the partner's copy of a company sale: the company's records are read as the company
 * @returns {Promise<import('./invoice-sheet.js').InvoiceSheet>} with `fileId` pictures: pass it through forBrowser, forPortal or forPdf
 * @throws {ApiError} 409 for a quotation or a pro forma; SheetMismatch when the stored amounts do not add up
 */
export async function sheetFromBillingDoc(ctx, doc, { partnerCopy = false } = {}) {
  if (!SHEET_TYPES.includes(doc.type)) throw ApiError.conflict(SHEET_TYPES_MESSAGE);
  const d = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  // A partner's request may touch nothing of the company's (settings, bank accounts, the company itself): the caller has proved the
  // document is the partner's own, so the rest is read as the company. A staff request reads in its own context.
  const read = partnerCopy || currentPartner() ? asCompany : (fn) => fn();
  return read(async () => {
    const s = await getBillingSettings(ctx);
    const seller = await tenantIdentity(ctx);
    const snap = d.customerSnapshot || {};
    const billedTo = customerIdentity(snap).sheet;
    const shippedTo = text(snap.shippingAddress) ? customerIdentity(snap, { ship: true }).sheet : customerIdentity(snap).sheet;
    const against = d.type === 'credit_note' && d.againstDocId
      ? await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: d.againstDocId }).select('number date').setOptions({ allBranches: true }).lean()
      : null;
    const bos = d.taxMode === 'bos';
    const t = d.totals || {};
    const taxed = d.type !== 'challan' && !bos;
    const disp = d.dispatch || {};

    // The place of supply: the ship-to state of an inter-state sale, the company's own state when the sale is within it (never guessed).
    const place = d.interState === true ? placeText(shippedTo.stateName ? shippedTo : billedTo) : placeText(seller.sheet);
    // The entry time prints only when the document was entered on the day it is dated (else "time of entry" would be a made-up time of the invoice).
    const time = d.createdAt && istDay(d.createdAt) === istDay(d.date) ? timeText(d.createdAt) : '';
    const charge = d.otherCharges?.amount > 0 ? d.otherCharges : null;
    const orgTerms = text(d.terms) ? '' : text((await Tenant.findById(ctx.tenantId).select('settings.invoiceTerms').lean())?.settings?.invoiceTerms);
    const images = {};
    if (s.logoId) images.logo = { fileId: String(s.logoId) };
    if (d.showSeal !== false) {
      if (s.signatureId) images.sign = { fileId: String(s.signatureId) };
      if (s.sealId) images.seal = { fileId: String(s.sealId) };
    }

    return assembleSheet({
      kind: d.type,
      bos,
      interState: d.interState === true,
      seller: { ...seller.sheet, ...(images.logo ? { logo: images.logo } : {}) },
      billedTo,
      shippedTo,
      meta: {
        number: d.number,
        date: dmy(d.date),
        time,
        placeOfSupply: place,
        reverseCharge: taxed ? 'N' : '', // the CRM has no reverse-charge feature; a challan or a bill of supply prints none
        grRrNo: disp.dispatchDocNo,
        grRrDate: '',
        transport: disp.dispatchedThrough,
        vehicleNo: d.delivery?.vehicle,
        station: disp.destination,
        eWayBillNo: '',
        paymentTerms: paymentTerms(d),
        orderNo: disp.buyerOrderNo,
        orderDate: dmy(disp.buyerOrderDate),
        againstNote: against ? `Against ${against.number}${against.date ? ` dt. ${dmy(against.date)}` : ''}` : '',
      },
      einvoice: null, // there is no e-invoicing on the company's own documents: no IRN, no Ack., no QR
      lines: (d.items || []).map((it) => ({
        name: it.name, description: it.description, hsn: it.hsn, qty: it.qty, unit: it.unit, price: it.unitPrice, discountPct: it.discountPct,
        amount: it.taxable ?? (it.amount || 0) - (it.discount || 0), gstRate: it.gstRate, cgst: it.cgst, sgst: it.sgst, igst: it.igst,
      })),
      subtotal: (t.taxable || 0) - (t.charges || 0),
      charges: charge ? [{ label: charge.label, amount: charge.amount, cgst: charge.cgst, sgst: charge.sgst, igst: charge.igst }] : [],
      // computeTotals takes the extra discount off after tax and never more than the whole (taxable + GST, charges included).
      extraDiscount: Math.min(Math.round(d.extraDiscount || 0), (t.taxable || 0) + (t.cgst || 0) + (t.sgst || 0) + (t.igst || 0)),
      roundOff: t.roundOff || 0,
      grand: t.grandTotal || 0,
      bankLine: await bankLine(ctx, d, s),
      terms: paragraphs(text(d.terms) || termsFor(s, d.type, orgTerms)),
      jurisdiction: s.jurisdiction,
      signatory: { forName: seller.sheet.name, ...(images.sign ? { sign: images.sign } : {}), ...(images.seal ? { seal: images.seal } : {}) },
    });
  });
}

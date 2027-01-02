/**
 * The partner's copy of a company sale: what a distributor or a dealer (or the company's staff, looking at "the partner's copy") may
 * be shown of an InvoiceSheet (design B.8, U7).
 *
 * `sheetForPartner(sheet)` is an ALLOW-LIST: it builds a new sheet key by key from the keys of the InvoiceSheet contract (B.2) and
 * copies nothing else. A key that some later builder adds to a sheet (a cost, a note, a record id, a credit approval, a signed link)
 * is therefore dropped here, not sent. Every value is copied as its own type (text, whole number, list), so a nested record cannot
 * travel inside a field either. The company's identity, the partner's own details as billed-to and shipped-to, the lines, the tax
 * rows, the totals, the HSN summary, the bank line of the document, the terms and the signature block are all part of the invoice
 * paper and are kept; the pictures are kept only as data URLs of a PNG or a JPEG (a stored `fileId` or a signed `url` is a
 * capability that names a record of the company: it never reaches a partner's browser).
 *
 * What is never in the result, by construction: `costPrice`, `notes`, `createdBy`, `approvedBy`, `creditOverride`,
 * `creditApprovalId`, `priceList`, reward internals, the company's bank accounts (ids, internal names, UPI id), any other customer,
 * and any key that is the id of a record of the company. (The bank line is the one line of text the company typed for its paper:
 * "<bank>, A/C NO. ..., IFSC ..." of the bank chosen on the document, as its own invoices print it, so the partner can pay.)
 */

import { dmy } from '../billing-plus/invoice-sheet.js';

/**
 * The boxes of the invoice's dispatch row (Transport, Vehicle No., GR/RR No. and its date) the invoice itself left empty, filled from the
 * shipment the company typed when it dispatched the sale: the courier, the docket, the vehicle and the day it went. A box the invoice
 * already has is never changed; a shipment with nothing typed changes nothing. The shipment has no station and no e-way bill number, so
 * those two stay as the invoice has them (nothing is guessed). Returns a new sheet; reads only these four fields of the shipment.
 */
export function withShipment(sheet, shipment) {
  const s = shipment || {};
  const clean = (v) => (typeof v === 'string' ? v.trim() : '');
  const meta = { ...(sheet?.meta || {}) };
  if (!clean(meta.transport) && clean(s.courier)) meta.transport = clean(s.courier);
  if (!clean(meta.vehicleNo) && clean(s.vehicle)) meta.vehicleNo = clean(s.vehicle);
  // The docket is the consignment number: the GR/RR No. of the paper, dated the day the parcel went.
  if (!clean(meta.grRrNo) && clean(s.docket)) {
    meta.grRrNo = clean(s.docket);
    if (!clean(meta.grRrDate) && s.dispatchedAt) meta.grRrDate = dmy(s.dispatchedAt);
  }
  return { ...sheet, meta };
}

const DATA_URL = /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/;
const TITLES = new Set(['TAX INVOICE', 'BILL OF SUPPLY', 'CREDIT NOTE', 'DELIVERY CHALLAN']);
const NUMBER_LABELS = new Set(['Invoice No.', 'Credit Note No.', 'Challan No.']);

/** A text as text: a number is written out, anything else (a record, a list, nothing) is empty, never "[object Object]". */
const text = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const texts = (v) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
const set = (o, k, v) => {
  if (v !== undefined && v !== '') o[k] = v;
  return o;
};
/** A picture: only a data URL of a PNG or a JPEG. */
const picture = (img) => (img && typeof img.dataUrl === 'string' && DATA_URL.test(img.dataUrl) ? { dataUrl: img.dataUrl } : undefined);

function party(p, { seller = false } = {}) {
  const x = p || {};
  const out = { name: text(x.name), addressLines: texts(x.addressLines), stateName: text(x.stateName), stateCode: text(x.stateCode), gstin: text(x.gstin) };
  set(out, 'pan', text(x.pan));
  out.phones = texts(x.phones);
  set(out, 'email', text(x.email));
  if (seller) {
    set(out, 'cin', text(x.cin));
    set(out, 'udyam', text(x.udyam));
    set(out, 'logo', picture(x.logo));
  }
  return out;
}

const META_TEXT = ['number', 'date', 'time', 'placeOfSupply', 'reverseCharge', 'grRrNo', 'grRrDate', 'transport', 'vehicleNo', 'station', 'eWayBillNo', 'paymentTerms', 'orderNo', 'orderDate'];

function hsnRow(r) {
  return { hsn: text(r.hsn), rate: num(r.rate), taxable: num(r.taxable), igst: num(r.igst), cgst: num(r.cgst), sgst: num(r.sgst), totalTax: num(r.totalTax) };
}

/**
 * @param {import('../billing-plus/invoice-sheet.js').InvoiceSheet} sheet a sheet of the company's own document (any picture form)
 * @returns {import('../billing-plus/invoice-sheet.js').InvoiceSheet} the partner's copy: the same paper, built from the allow-list
 */
export function sheetForPartner(sheet) {
  const s = sheet || {};
  const m = s.meta || {};
  const meta = { numberLabel: NUMBER_LABELS.has(m.numberLabel) ? m.numberLabel : 'Invoice No.' };
  for (const k of META_TEXT) meta[k] = text(m[k]);
  set(meta, 'againstNote', text(m.againstNote));

  const e = s.einvoice;
  let einvoice = null;
  if (e && typeof e === 'object') {
    einvoice = { irn: text(e.irn), ackNo: text(e.ackNo), ackDate: text(e.ackDate) };
    set(einvoice, 'qr', picture(e.qr));
  }

  const sig = s.signatory || {};
  const signatory = { forName: text(sig.forName), label: 'Authorised Signatory' };
  set(signatory, 'sign', picture(sig.sign));
  set(signatory, 'seal', picture(sig.seal));

  const h = s.hsn;
  return {
    version: 1,
    layout: 'supplier',
    title: TITLES.has(s.title) ? s.title : 'TAX INVOICE',
    copyLabel: 'Original Copy',
    itcNote: typeof s.itcNote === 'string' && s.itcNote ? s.itcNote : null,
    seller: party(s.seller, { seller: true }),
    billedTo: party(s.billedTo),
    shippedTo: party(s.shippedTo),
    meta,
    einvoice,
    columns: { box: Boolean(s.columns?.box), discount: Boolean(s.columns?.discount) },
    lines: (Array.isArray(s.lines) ? s.lines : []).map((l) => {
      const o = { sn: num(l.sn), name: text(l.name) };
      set(o, 'description', text(l.description));
      o.hsn = text(l.hsn);
      set(o, 'box', text(l.box));
      Object.assign(o, { qty: num(l.qty), unit: text(l.unit), price: num(l.price) });
      if (num(l.discountPct) > 0) o.discountPct = num(l.discountPct);
      return Object.assign(o, { amount: num(l.amount), gstRate: num(l.gstRate) });
    }),
    subtotal: num(s.subtotal),
    taxRows: (Array.isArray(s.taxRows) ? s.taxRows : []).map((r) => {
      const o = { kind: text(r.kind), op: r.op === 'less' ? 'less' : 'add', label: text(r.label) };
      if (r.rate !== undefined && r.rate !== null) o.rate = num(r.rate);
      o.amount = num(r.amount);
      return o;
    }),
    totals: { grand: num(s.totals?.grand), qtyTotal: num(s.totals?.qtyTotal), qtyUnit: text(s.totals?.qtyUnit), words: text(s.totals?.words) },
    hsn: h && typeof h === 'object'
      ? { mode: h.mode === 'igst' ? 'igst' : 'cgst_sgst', rows: (Array.isArray(h.rows) ? h.rows : []).map(hsnRow), total: (({ taxable, igst, cgst, sgst, totalTax }) => ({ taxable: num(taxable), igst: num(igst), cgst: num(cgst), sgst: num(sgst), totalTax: num(totalTax) }))(h.total || {}) }
      : null,
    bankLine: text(s.bankLine),
    terms: texts(s.terms),
    jurisdiction: text(s.jurisdiction),
    signatory,
  };
}

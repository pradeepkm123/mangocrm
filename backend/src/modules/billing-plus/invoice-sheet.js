import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { amountWords, rupeesInWords } from './words.js';

/**
 * The supplier-format invoice as ONE neutral, server-made sheet (design B.2). The PDF renderer (pdf-supplier.js) and the React paper
 * (features/billing/supplier) only draw it and calculate nothing; every source (a document of the company, a vendor's own invoice,
 * the partner's copy of a company sale) hands `assembleSheet` lines and totals it has ALREADY calculated (utils/money.js computeTotals)
 * and gets the sheet back, or a SheetMismatch when the books do not add up to the paisa.
 *
 * Money is integer paise everywhere. Every string is exactly what is printed: dates `dd-mm-yyyy` in India time, the state as
 * `Tamil Nadu (33)`, the words. `taxRows[].label` is the WHOLE printed text with its prefix ("Add : IGST @ 18.00 %", "Less : Discount"):
 * a renderer prints it as it is; `op` is for arithmetic and tests. Keys avoid `buyer`, `customer*`, `dealer*`, `distributor*`, `margin`,
 * `sellerId`, `transferId`, `saleId` so that a vendor's confidential-JSON walk never fires (`seller`, `billedTo`, `shippedTo`).
 *
 * @typedef {{ fileId?: string, url?: string, dataUrl?: string }} SheetImage  exactly one key: server side fileId or dataUrl; staff browser url or dataUrl; partner/vendor browser dataUrl only
 * @typedef {{ name: string, addressLines: string[], stateName: string, stateCode: string, gstin: string, pan?: string, phones?: string[], email?: string }} SheetParty
 * @typedef {SheetParty & { cin?: string, udyam?: string, logo?: SheetImage }} SheetSeller
 * @typedef {{ sn: number, name: string, description?: string, hsn: string, box?: string, qty: number, unit: string, price: number, discountPct?: number, amount: number, gstRate: number }} SheetLine
 *   amount = the line's taxable value (after the line's own discount, before charges, the discount taken after tax and GST); gstRate is not printed in the table
 * @typedef {{ kind: 'charge' | 'tax' | 'discount' | 'roundoff', op: 'add' | 'less', label: string, rate?: number, amount: number }} SheetTaxRow
 *   kind 'charge' = an "other charge" (taxed at the highest line rate); 'tax' = a GST row (rate = the printed percentage, 9 for the CGST row of an 18 % line);
 *   'discount' = the extra discount (taken off AFTER tax, as computeTotals does); 'roundoff'. `amount` is never negative.
 * @typedef {{ hsn: string, rate: number, taxable: number, igst: number, cgst: number, sgst: number, totalTax: number }} SheetHsnRow
 * @typedef {Object} InvoiceSheet
 * @property {1} version
 * @property {'supplier'} layout
 * @property {'TAX INVOICE' | 'BILL OF SUPPLY' | 'CREDIT NOTE' | 'DELIVERY CHALLAN'} title
 * @property {'Original Copy'} copyLabel
 * @property {string | null} itcNote  the Input Tax Credit sentence: only for a TAX INVOICE when the seller AND the billed-to both have a GSTIN
 * @property {SheetSeller} seller
 * @property {SheetParty} billedTo
 * @property {SheetParty} shippedTo  the same content as billedTo when there is no other address
 * @property {{ numberLabel: string, number: string, date: string, time: string, placeOfSupply: string, reverseCharge: 'Y' | 'N' | '', grRrNo: string, grRrDate: string, transport: string, vehicleNo: string, station: string, eWayBillNo: string, paymentTerms: string, orderNo: string, orderDate: string, againstNote?: string }} meta
 * @property {{ irn: string, ackNo: string, ackDate: string, qr?: SheetImage } | null} einvoice  null = no IRN row and no QR box
 * @property {{ box: boolean, discount: boolean }} columns  decided here so both renderers agree
 * @property {SheetLine[]} lines
 * @property {number} subtotal  the bold amount above the tax rows = the sum of lines[].amount (charges are NOT in it)
 * @property {SheetTaxRow[]} taxRows  print order: 'Add : <charge>' rows, then per rate (ascending) the GST rows (IGST, or CGST then SGST), then 'Less : Discount', then the round-off
 * @property {{ grand: number, qtyTotal: number, qtyUnit: string, words: string }} totals  qtyUnit '' when the units differ
 * @property {null | { mode: 'igst' | 'cgst_sgst', rows: SheetHsnRow[], total: Omit<SheetHsnRow, 'hsn' | 'rate'> }} hsn  null for a bill of supply
 * @property {string} bankLine  '' = no bank row
 * @property {string[]} terms  typed paragraphs
 * @property {string} jurisdiction  '' or a city/state, printed as "Subject to '<x>' Jurisdiction only."
 * @property {{ forName: string, label: 'Authorised Signatory', sign?: SheetImage, seal?: SheetImage }} signatory
 */

/** The books of a sheet do not add up (a wrong line, a tampered total). The route answers 500 and logs the detail: a wrong PDF is never made. */
export class SheetMismatch extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = 'SheetMismatch';
    this.detail = detail;
  }
}

/** The plain 500 a route answers for a SheetMismatch (the detail goes to the log, not to the person). */
export function sheetFailure(err, context = {}) {
  logger.error({ err, detail: err.detail, ...context }, 'supplier-format sheet: the amounts do not add up');
  return new ApiError(500, 'SHEET_MISMATCH', 'This document could not be laid out because its amounts do not add up, so nothing was printed. Please tell support the document number.');
}

// ---------------------------------------------------------------- dates and times (India time)

const IST = 'Asia/Kolkata';
const PLAIN_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'yyyy-mm-dd' of a moment as the calendar shows it in India ('' for nothing or an invalid date). A plain day is returned as it is. */
export function istDay(v) {
  if (!v) return '';
  if (typeof v === 'string' && PLAIN_DAY.test(v)) return v;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA', { timeZone: IST });
}

/** 'dd-mm-yyyy' in India time ('15-11-2026'); '' for nothing. A plain 'yyyy-mm-dd' day prints as typed, in any time zone. */
export function dmy(v) {
  const m = PLAIN_DAY.exec(istDay(v));
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
}

/** '10:25 AM' in India time ('' for nothing). */
export function timeText(v) {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: IST, hour: '2-digit', minute: '2-digit', hourCycle: 'h12' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.hour}:${p.minute} ${String(p.dayPeriod).toUpperCase()}`;
}

/** Whole days from one day to another as the calendar shows them in India. */
export function daysBetween(from, to) {
  const a = PLAIN_DAY.exec(istDay(from));
  const b = PLAIN_DAY.exec(istDay(to));
  return a && b ? Math.round((Date.UTC(+b[1], +b[2] - 1, +b[3]) - Date.UTC(+a[1], +a[2] - 1, +a[3])) / 86400000) : 0;
}

// ---------------------------------------------------------------- the sheet

const TITLES = { invoice: 'TAX INVOICE', credit_note: 'CREDIT NOTE', challan: 'DELIVERY CHALLAN' };
const NUMBER_LABELS = { invoice: 'Invoice No.', credit_note: 'Credit Note No.', challan: 'Challan No.' };
const ITC_NOTE = '( Input Tax Credit is available to a taxable person against this copy )';

const str = (v) => (v == null ? '' : String(v).trim());
/** A tax percentage as printed: two decimals ("9.00"), three when it needs them (the CGST of a 0.25 % rate is "0.125"). */
const rate2 = (n) => (Math.round(Number(n) * 1000) % 10 === 0 ? Number(n).toFixed(2) : Number(n).toFixed(3));
const whole = (v, what) => {
  if (!Number.isInteger(v)) throw new SheetMismatch(`${what} is not a whole number of paise`, { what, value: v });
  return v;
};
const sum = (rows, pick) => rows.reduce((t, r) => t + pick(r), 0);

/** A picture slot: only the key that is set, and only the keys of SheetImage. */
const image = (img) => {
  if (!img || typeof img !== 'object') return undefined;
  if (img.fileId) return { fileId: String(img.fileId) };
  if (img.dataUrl) return { dataUrl: String(img.dataUrl) };
  if (img.url) return { url: String(img.url) };
  return undefined;
};
const withImage = (o, key, img) => { const i = image(img); if (i) o[key] = i; return o; };

/** A party, copied key by key (an allow-list: nothing else of a record can slip into a sheet). */
function party(p, { seller = false } = {}) {
  const x = p || {};
  const out = { name: str(x.name), addressLines: (x.addressLines || []).map(str).filter(Boolean), stateName: str(x.stateName), stateCode: str(x.stateCode), gstin: str(x.gstin).toUpperCase() };
  if (str(x.pan)) out.pan = str(x.pan).toUpperCase();
  out.phones = (x.phones || []).map(str).filter(Boolean);
  if (str(x.email)) out.email = str(x.email);
  if (seller) {
    if (str(x.cin)) out.cin = str(x.cin);
    if (str(x.udyam)) out.udyam = str(x.udyam);
    withImage(out, 'logo', x.logo);
  }
  return out;
}

/**
 * Builds the InvoiceSheet from lines and totals that are already calculated, and checks the books to the paisa.
 *
 * @param {Object} input
 * @param {'invoice' | 'credit_note' | 'challan'} input.kind
 * @param {boolean} [input.bos]  a bill of supply: no tax rows, no HSN summary, no ITC sentence (title BILL OF SUPPLY for an invoice)
 * @param {boolean} [input.interState]  true = IGST rows, false = CGST + SGST rows
 * @param {SheetSeller} input.seller
 * @param {SheetParty} input.billedTo
 * @param {SheetParty} [input.shippedTo]  default: the billed-to
 * @param {Object} input.meta  number, date, time, placeOfSupply, reverseCharge, grRrNo, grRrDate, transport, vehicleNo, station, eWayBillNo, paymentTerms, orderNo, orderDate, againstNote (all strings; what is missing prints empty)
 * @param {{ irn?: string, ackNo?: string, ackDate?: string, qr?: SheetImage } | null} [input.einvoice]
 * @param {Array<{ name: string, description?: string, hsn?: string, box?: string, qty: number, unit?: string, price: number, discountPct?: number, amount: number, gstRate: number, cgst?: number, sgst?: number, igst?: number }>} input.lines
 *   the lines as calculated: `price` per unit before discount, `amount` the taxable value, and the line's tax in `cgst` / `sgst` / `igst` (all paise)
 * @param {number} input.subtotal  the sum of the lines' taxable values (charges not included): checked against the lines
 * @param {Array<{ label?: string, amount: number, cgst?: number, sgst?: number, igst?: number }>} [input.charges]  other charges (excl. GST) and the tax on them
 * @param {number} [input.extraDiscount]  the discount taken off after tax, as applied (paise)
 * @param {number} [input.roundOff]  signed paise
 * @param {number} input.grand  the grand total as calculated (utils/money.js computeTotals): checked against the rows
 * @param {string} [input.bankLine] @param {string[]} [input.terms] @param {string} [input.jurisdiction]
 * @param {{ forName?: string, sign?: SheetImage, seal?: SheetImage }} [input.signatory]
 * @returns {InvoiceSheet}
 * @throws {SheetMismatch} when the lines do not add up to `subtotal`, or the rows and charges do not add up to `grand`, or the HSN summary disagrees with the tax rows
 */
export function assembleSheet(input) {
  const kind = input.kind;
  if (!TITLES[kind]) throw new TypeError(`assembleSheet: unknown kind ${kind}`);
  const bos = Boolean(input.bos);
  const interState = Boolean(input.interState);
  const seller = party(input.seller, { seller: true });
  const billedTo = party(input.billedTo);
  const shippedTo = input.shippedTo ? party(input.shippedTo) : party(input.billedTo);

  // ----- lines (what is printed) and their tax (what the rows are built from)
  const src = (input.lines || []).map((l, i) => ({
    sn: i + 1, name: str(l.name), description: str(l.description), hsn: str(l.hsn), box: str(l.box), qty: Number(l.qty) || 0, unit: str(l.unit), price: Number(l.price) || 0,
    discountPct: Number(l.discountPct) || 0, amount: whole(l.amount, `the amount of line ${i + 1}`), gstRate: Number(l.gstRate) || 0,
    cgst: whole(l.cgst || 0, `the CGST of line ${i + 1}`), sgst: whole(l.sgst || 0, `the SGST of line ${i + 1}`), igst: whole(l.igst || 0, `the IGST of line ${i + 1}`),
  }));
  const lines = src.map((l) => {
    const o = { sn: l.sn, name: l.name };
    if (l.description) o.description = l.description;
    o.hsn = l.hsn;
    if (l.box) o.box = l.box;
    Object.assign(o, { qty: l.qty, unit: l.unit, price: l.price });
    if (l.discountPct > 0) o.discountPct = l.discountPct;
    return Object.assign(o, { amount: l.amount, gstRate: l.gstRate });
  });
  const charges = (input.charges || []).filter((c) => Number(c.amount) > 0).map((c, i) => ({
    label: str(c.label) || 'Other charges', amount: whole(c.amount, `the other charge ${i + 1}`), cgst: whole(c.cgst || 0, 'the CGST of a charge'), sgst: whole(c.sgst || 0, 'the SGST of a charge'), igst: whole(c.igst || 0, 'the IGST of a charge'),
  }));
  const subtotal = whole(input.subtotal, 'the subtotal');
  const grand = whole(input.grand, 'the grand total');
  const extraDiscount = whole(input.extraDiscount || 0, 'the discount');
  const roundOff = whole(input.roundOff || 0, 'the round-off');
  const maxRate = src.reduce((m, l) => Math.max(m, l.gstRate), 0);

  // 1. the lines add up to the subtotal
  const linesTotal = sum(src, (l) => l.amount);
  if (linesTotal !== subtotal) throw new SheetMismatch('The lines do not add up to the subtotal', { check: 'lines', lines: linesTotal, subtotal });

  // 4. a bill of supply carries no tax at all
  const anyTax = sum(src, (l) => l.cgst + l.sgst + l.igst) + sum(charges, (c) => c.cgst + c.sgst + c.igst);
  if (bos && anyTax !== 0) throw new SheetMismatch('A bill of supply carries tax', { check: 'bill-of-supply', tax: anyTax });

  // ----- the tax rows, in print order
  /** @type {SheetTaxRow[]} */
  const taxRows = [];
  for (const c of charges) taxRows.push({ kind: 'charge', op: 'add', label: `Add : ${c.label}`, amount: c.amount });
  const shown = { igst: 0, cgst: 0, sgst: 0 };
  if (!bos) {
    const rates = [...new Set(src.map((l) => l.gstRate))].sort((a, b) => a - b);
    for (const rate of rates) {
      const mine = src.filter((l) => l.gstRate === rate);
      const extra = (k) => (rate === maxRate ? sum(charges, (c) => c[k]) : 0); // the tax of an other charge belongs to the row of the highest line rate
      const push = (k, label, printed) => {
        const amount = sum(mine, (l) => l[k]) + extra(k);
        if (amount > 0) taxRows.push({ kind: 'tax', op: 'add', label: `Add : ${label} @ ${rate2(printed)} %`, rate: printed, amount });
        shown[k] += amount;
      };
      if (interState) push('igst', 'IGST', rate);
      else { push('cgst', 'CGST', rate / 2); push('sgst', 'SGST', rate / 2); }
    }
  }
  if (extraDiscount > 0) taxRows.push({ kind: 'discount', op: 'less', label: 'Less : Discount', amount: extraDiscount });
  if (roundOff > 0) taxRows.push({ kind: 'roundoff', op: 'add', label: 'Add : Rounded Off (+)', amount: roundOff });
  if (roundOff < 0) taxRows.push({ kind: 'roundoff', op: 'less', label: 'Less : Rounded Off (-)', amount: -roundOff });

  // 2. the rows carry the subtotal to the grand total
  const added = sum(taxRows.filter((r) => r.op === 'add'), (r) => r.amount);
  const taken = sum(taxRows.filter((r) => r.op === 'less'), (r) => r.amount);
  if (subtotal + added - taken !== grand) throw new SheetMismatch('The rows do not add up to the grand total', { check: 'grand', subtotal, added, taken, grand });

  // ----- the HSN summary (by HSN and rate; an other charge as a row named after the charge)
  let hsn = null;
  if (!bos) {
    const groups = new Map();
    for (const l of src) {
      const k = `${l.hsn}|${l.gstRate}`;
      const g = groups.get(k) || { hsn: l.hsn, rate: l.gstRate, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      g.taxable += l.amount; g.igst += l.igst; g.cgst += l.cgst; g.sgst += l.sgst;
      groups.set(k, g);
    }
    const rows = [...groups.values()];
    for (const c of charges) rows.push({ hsn: c.label, rate: maxRate, taxable: c.amount, igst: c.igst, cgst: c.cgst, sgst: c.sgst });
    for (const r of rows) r.totalTax = r.igst + r.cgst + r.sgst;
    const total = { taxable: sum(rows, (r) => r.taxable), igst: sum(rows, (r) => r.igst), cgst: sum(rows, (r) => r.cgst), sgst: sum(rows, (r) => r.sgst), totalTax: sum(rows, (r) => r.totalTax) };
    // 3. the HSN summary agrees with the lines, the charges and the tax rows
    if (total.taxable !== subtotal + sum(charges, (c) => c.amount)) throw new SheetMismatch('The HSN summary does not add up to the taxable value', { check: 'hsn-taxable', hsn: total.taxable, subtotal, charges: sum(charges, (c) => c.amount) });
    if (total.igst !== shown.igst || total.cgst !== shown.cgst || total.sgst !== shown.sgst || total.totalTax !== shown.igst + shown.cgst + shown.sgst) {
      throw new SheetMismatch('The HSN summary does not add up to the tax rows', { check: 'hsn-tax', hsn: total, rows: shown });
    }
    hsn = { mode: interState ? 'igst' : 'cgst_sgst', rows: rows.map(({ hsn: h, rate, taxable, igst, cgst, sgst, totalTax }) => ({ hsn: h, rate, taxable, igst, cgst, sgst, totalTax })), total };
  }

  // ----- the rest of the sheet
  const units = new Set(src.map((l) => l.unit));
  const title = bos && kind === 'invoice' ? 'BILL OF SUPPLY' : TITLES[kind];
  const m = input.meta || {};
  const noReverse = kind === 'challan' || bos;
  const meta = {
    numberLabel: NUMBER_LABELS[kind], number: str(m.number), date: str(m.date), time: str(m.time), placeOfSupply: str(m.placeOfSupply),
    reverseCharge: noReverse ? '' : m.reverseCharge === 'Y' || m.reverseCharge === 'N' ? m.reverseCharge : '',
    grRrNo: str(m.grRrNo), grRrDate: str(m.grRrDate), transport: str(m.transport), vehicleNo: str(m.vehicleNo), station: str(m.station), eWayBillNo: str(m.eWayBillNo),
    paymentTerms: str(m.paymentTerms), orderNo: str(m.orderNo), orderDate: str(m.orderDate),
  };
  if (str(m.againstNote)) meta.againstNote = str(m.againstNote);
  const e = input.einvoice;
  let einvoice = null;
  if (e && (str(e.irn) || str(e.ackNo) || str(e.ackDate) || image(e.qr))) {
    einvoice = { irn: str(e.irn), ackNo: str(e.ackNo), ackDate: str(e.ackDate) };
    withImage(einvoice, 'qr', e.qr);
  }
  const sig = input.signatory || {};
  const signatory = { forName: str(sig.forName) || seller.name, label: 'Authorised Signatory' };
  withImage(signatory, 'sign', sig.sign);
  withImage(signatory, 'seal', sig.seal);

  return {
    version: 1,
    layout: 'supplier',
    title,
    copyLabel: 'Original Copy',
    itcNote: title === 'TAX INVOICE' && seller.gstin && billedTo.gstin ? ITC_NOTE : null,
    seller,
    billedTo,
    shippedTo,
    meta,
    einvoice,
    columns: { box: lines.some((l) => l.box), discount: lines.some((l) => l.discountPct > 0) },
    lines,
    subtotal,
    taxRows,
    totals: {
      grand,
      qtyTotal: Math.round(sum(src, (l) => l.qty) * 1000) / 1000,
      qtyUnit: units.size === 1 ? [...units][0] : '',
      words: grand % 100 === 0 ? rupeesInWords(grand) : `Rupees ${amountWords(grand)} Only`,
    },
    hsn,
    bankLine: str(input.bankLine),
    terms: (input.terms || []).map(str).filter(Boolean),
    jurisdiction: str(input.jurisdiction),
    signatory,
  };
}

import { GST_STATES } from '../serviceops/gstin.js';
import { addressLines } from './identity.js';

/**
 * What the two GST-format layouts (pdf-gst.js: the price sheet; pdf-tax-invoice.js: the tax invoice) share: the four fonts, money and date
 * text, the GST state code, the PAN, the tax summary by HSN and rate, the standard declaration, and the two small PDF helpers.
 */
export const F = { r: 'Helvetica', b: 'Helvetica-Bold', i: 'Helvetica-Oblique', bi: 'Helvetica-BoldOblique' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const num = (p) => ((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const signed = (p) => (p < 0 ? `(-)${num(-p)}` : num(p));
export const qtyText = (q) => Number(q || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
/** [yyyy, mm, dd] of a moment (or a plain yyyy-mm-dd day) as the calendar shows it in India. */
export const ist = (v) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-');
/** 15-Dec-26 */
export const dmy = (v) => { if (!v) return ''; const [y, m, d] = ist(v); return `${d}-${MONTHS[Number(m) - 1]}-${y.padStart(4, '0').slice(2)}`; };
/** 15/12/2026 */
export const slashDate = (v) => { if (!v) return ''; const [y, m, d] = ist(v); return `${d}/${m}/${y}`; };
/** Address lines on one line: 'No 12,\nMain Road' → 'No 12, Main Road'. */
export const oneLine = (s) => String(s || '').split(/\n/).map((l) => l.trim().replace(/,+$/, '').trim()).filter(Boolean).join(', ');

/** GST state code: the GSTIN's first two digits, else from the state name (the current code where a state has two). */
export function stateCode(gstin, state) {
  const g = String(gstin || '').trim();
  if (GST_STATES[g.slice(0, 2)]) return g.slice(0, 2);
  const name = String(state || '').trim().toLowerCase();
  if (!name) return '';
  return Object.keys(GST_STATES).filter((c) => GST_STATES[c].toLowerCase() === name).sort().pop() || '';
}

/**
 * The billed-to address lines of a document's customer snapshot: the address as typed, then one "City - PIN" line when the snapshot has a
 * PIN (or a city the typed text does not name), by the rule of the supplier format (identity.js addressLines), so the company's own
 * prints in every layout say the same as the partner's copy. A document made before the snapshot kept city and PIN prints as typed.
 */
export const billedAddress = (party) => addressLines({ address: party?.address, city: party?.city, state: party?.state, pincode: party?.pincode });

/** The PAN inside a GSTIN (characters 3 to 12), or '' when the GSTIN does not have the PAN pattern. */
export function panOf(gstin) {
  const g = String(gstin || '').trim().toUpperCase();
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$/.test(g) ? g.slice(2, 12) : '';
}

/** Tax by HSN/SAC and rate (other charges as their own row), for the summary under a tax invoice. */
export function taxSummary(d) {
  const rows = new Map();
  for (const it of d.items) {
    const key = `${it.hsn || ''}|${it.gstRate || 0}`;
    const r = rows.get(key) || { hsn: it.hsn || '', rate: it.gstRate || 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    r.taxable += it.taxable || 0; r.cgst += it.cgst || 0; r.sgst += it.sgst || 0; r.igst += it.igst || 0;
    rows.set(key, r);
  }
  const out = [...rows.values()];
  const ch = d.otherCharges;
  if (ch?.amount) out.push({ hsn: ch.label || 'Other charges', rate: ch.gstRate || 0, taxable: ch.amount, cgst: ch.cgst || 0, sgst: ch.sgst || 0, igst: ch.igst || 0 });
  return out;
}

/** GST by rate, highest first (other charges count at their rate): the "TAX 18 %" lines of a price sheet. */
export function taxByRate(d) {
  const m = new Map();
  const add = (rate, v) => m.set(rate, (m.get(rate) || 0) + v);
  for (const it of d.items) add(it.gstRate || 0, (it.cgst || 0) + (it.sgst || 0) + (it.igst || 0));
  const ch = d.otherCharges;
  if (ch?.amount) add(ch.gstRate || 0, (ch.cgst || 0) + (ch.sgst || 0) + (ch.igst || 0));
  return [...m.entries()].filter(([, tax]) => tax).sort((a, b) => b[0] - a[0]).map(([rate, tax]) => ({ rate, tax }));
}

const NOUN = { invoice: 'invoice', challan: 'delivery challan', credit_note: 'credit note', quotation: 'quotation', proforma: 'proforma invoice' };
/** The standard declaration, when the document has no terms of its own. */
export const declarationOf = (type) => `We declare that this ${NOUN[type] || 'document'} shows the actual price of the goods described and that all particulars are true and correct.`;

/** Ends the document and gives back the whole PDF as one buffer. */
export function collect(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

/** A picture on the page; one that the PDF library cannot read is left out rather than failing the whole document. */
export function img(doc, buf, x, y, opts) {
  if (!buf) return;
  try { doc.image(buf, x, y, opts); } catch { /* an image pdfkit cannot read is left out */ }
}

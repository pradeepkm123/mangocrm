import { ApiError } from '../../utils/errors.js';
import { computeTotals } from '../../utils/money.js';
import { gstinProblem } from '../serviceops/gstin.js';
import { addressLines, interStateOf, vendorIdentity } from '../billing-plus/identity.js';
import { istDay } from '../billing-plus/invoice-sheet.js';
import { rupees as money } from '../procure/words.js';

/**
 * How the vendor's own tax invoice is worked out from the dispatch (design B.6): the lines are the dispatch's lines, the quantities are the
 * dispatch's, the price, GST rate, HSN and BOX are the vendor's to confirm, the totals are `computeTotals` (the one rounding of the CRM), and
 * the type of GST comes from the two GSTINs' states. Nothing here reads the database: the service hands in what it has read.
 * Money is integer paise.
 */

const text = (v) => (v == null ? '' : String(v).trim());

/** The largest invoice the portal makes: ₹10,000 crore. Far above any real one, and far below where whole paise stop being exact in a JavaScript number (about ₹9 x 10^13). */
export const MAX_INVOICE_PAISE = 1e13;

/** Today in India, as yyyy-mm-dd. */
export const todayIst = () => istDay(new Date());
/** The time now in India as HH:MM (24 hours). */
export const nowClock = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());

/** "04:49 PM" from "16:49" ('' for nothing): how the sheet prints the time. */
export function clockText(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text(hhmm));
  if (!m) return '';
  const h = Number(m[1]);
  return `${String(h % 12 || 12).padStart(2, '0')}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

/** How the order says it is paid, as printed in the "Payment Terms" box: "30 Days", "Advance", "On delivery". */
export function paymentTermsOf(order) {
  if (order.terms === 'advance') return 'Advance';
  if (order.terms === 'on_delivery') return 'On delivery';
  return order.creditDays > 0 ? `${order.creditDays} Days` : 'Credit';
}

/**
 * Why this invoice cannot be made or changed now, in plain words, the most important first (the GET lists them so the screen explains
 * instead of failing; the PUT refuses with the first). `invoice` is the stored row of the dispatch, if any.
 */
export function blockersOf({ order, shipment, invoice, vendorGstin, companyGstin }) {
  const out = [];
  if (invoice?.purchaseId) out.push('The company has already billed this invoice');
  if (order.vendorState === 'declined') out.push('You declined this order');
  else if (order.status === 'cancelled') out.push('This order was cancelled');
  if (!(shipment.lines || []).length) out.push('This dispatch has no item lines');
  const v = text(vendorGstin);
  if (!v) out.push('Ask the company to save your GSTIN: a tax invoice needs it. Until then you can still upload your own invoice file with the dispatch');
  else if (gstinProblem(v)) out.push(`Your GSTIN on the company's record is not valid (${gstinProblem(v)}): ask the company to correct it`);
  const c = text(companyGstin);
  if (!c) out.push('The company has not saved its own GSTIN yet, so the tax on your invoice cannot be worked out: ask the company');
  else if (gstinProblem(c)) out.push(`The company's GSTIN is not valid (${gstinProblem(c)}), so the tax on your invoice cannot be worked out: ask the company`);
  return out;
}

/** true = IGST (another state), false = CGST + SGST; null when a GSTIN is missing or invalid (blockersOf says so first). */
export const gstTypeOf = (vendorGstin, companyGstin) => interStateOf(vendorGstin, companyGstin);

/** The vendor as it prints itself on this invoice: its identity now, with the bank line, terms and jurisdiction of its profile unless overridden. */
export function issuerOf(vendor, override = {}) {
  const s = vendorIdentity(vendor).sheet;
  const pick = (over, own) => text(over !== undefined ? over : own);
  return {
    name: s.name, addressLines: s.addressLines || [], stateName: s.stateName || '', stateCode: s.stateCode || '', gstin: s.gstin || '', pan: s.pan || '',
    phones: s.phones || [], email: s.email || '', cin: s.cin || '', udyam: s.udyam || '',
    bankLine: pick(override.bankLine, vendor.invoiceBankLine), terms: pick(override.terms, vendor.invoiceTerms), jurisdiction: pick(override.jurisdiction, vendor.jurisdiction),
  };
}

/** The vendor's GSTIN or state is not the one the stored invoice was made with: a changed identity is never slipped into an old invoice. */
export const issuerStale = (stored, now) => text(stored?.gstin).toUpperCase() !== text(now.gstin).toUpperCase() || text(stored?.stateName) !== text(now.stateName);

/** The company as "Billed to" and the ship-to: the company's own details (name, address, state and code, GSTIN, phone, e-mail) and the order's branch when it has an address. */
export function partiesOf(company, branch) {
  const billedTo = {
    name: company.name, addressLines: company.addressLines || [], stateName: company.stateName || '', stateCode: company.stateCode || '', gstin: company.gstin || '',
    phones: company.phones || [], email: company.email || '',
  };
  const place = branch && text(branch.address)
    ? { ...billedTo, addressLines: [text(branch.name), ...addressLines({ address: branch.address })].filter(Boolean), phones: text(branch.phone) ? [text(branch.phone)] : billedTo.phones }
    : { ...billedTo, addressLines: [...billedTo.addressLines], phones: [...billedTo.phones] };
  return { billedTo, shippedTo: place };
}

/** The place of supply: the company's state (design B.6-5). */
export const placeOf = (company) => ({ state: company.stateName || '', code: company.stateCode || '' });

/**
 * The lines of the invoice from the dispatch and the vendor's answers, and the totals.
 * `given`: the body's lines ({ lineId, hsn?, box?, unitPrice (paise), gstRate, why? }); exactly the dispatch's lines, each once.
 * A line whose price or GST rate is not the order's needs a reason (3 to 200 characters), or the save is a 400 naming the line.
 * @returns {{ lines: object[], totals: object }} lines as stored (see procure/models.js VendorInvoice), totals from computeTotals
 */
export function buildFromDispatch(order, shipment, given, { interState, roundOff = true }) {
  const orderLines = new Map(order.items.map((i) => [String(i._id), i]));
  const sent = shipment.lines || [];
  const answers = new Map();
  for (const g of given) {
    const k = String(g.lineId);
    if (answers.has(k)) throw ApiError.badRequest('A line of the dispatch was sent twice: send each line once');
    if (g.qty != null) throw ApiError.badRequest('The quantities are the ones you dispatched: do not send them');
    answers.set(k, g);
  }
  const sentIds = new Set(sent.map((l) => String(l.lineId)));
  for (const k of answers.keys()) {
    if (!sentIds.has(k)) throw ApiError.badRequest('A line that is not on this dispatch was sent: send exactly the lines of the dispatch');
  }
  const picked = sent.map((l) => {
    const k = String(l.lineId);
    const o = orderLines.get(k);
    if (!o) throw ApiError.badRequest('A line of this dispatch is no longer on the order');
    const g = answers.get(k);
    if (!g) throw ApiError.badRequest(`${o.name} is on this dispatch but not on the invoice: send every line of the dispatch`, { fieldErrors: { [`lines.${k}`]: 'Missing' } });
    const orderPrice = Math.round(o.unitPrice || 0);
    const orderGstRate = o.gstRate ?? 18;
    const differs = g.unitPrice !== orderPrice || Number(g.gstRate) !== Number(orderGstRate);
    const why = text(g.why);
    if (differs && why.length < 3) {
      throw ApiError.badRequest(
        `${o.name}: the price or GST is not the one on the order (${money(orderPrice)}, ${orderGstRate}% GST): say why in a few words`,
        { fieldErrors: { [`lines.${k}.why`]: 'Say why it differs from the order' } },
      );
    }
    const ownHsn = /^\d{4,8}$/.test(text(o.hsn)) ? text(o.hsn) : '';
    return {
      k, o, qty: l.qty, unitPrice: g.unitPrice, gstRate: Number(g.gstRate), orderPrice, orderGstRate, why: differs ? why : '',
      hsn: g.hsn !== undefined ? text(g.hsn) : ownHsn, box: text(g.box),
    };
  });
  const c = computeTotals(picked.map((p) => ({ qty: p.qty, unitPrice: p.unitPrice, gstRate: p.gstRate })), { interState, roundOff });
  // A price typed with a slip of the finger (an extra few zeros) must not end as a paper whose paise are wrong, or as a 500 after the save.
  if (!(c.totals.grandTotal <= MAX_INVOICE_PAISE)) throw ApiError.badRequest('This invoice comes to more than ₹10,000 crore: check the prices you typed');
  const lines = picked.map((p, i) => ({
    lineId: p.o._id, poLineId: p.o._id, desc: p.o.name, hsn: p.hsn, box: p.box, qty: p.qty, unit: p.o.unit || 'Nos',
    unitPrice: p.unitPrice, gstRate: p.gstRate, taxable: c.lines[i].taxable, cgst: c.lines[i].cgst, sgst: c.lines[i].sgst, igst: c.lines[i].igst, total: c.lines[i].total,
    orderPrice: p.orderPrice, orderGstRate: p.orderGstRate, why: p.why,
  }));
  return { lines, totals: c.totals };
}

const ymdOf = (v) => istDay(v);

/**
 * The form the screen fills in (what PUT takes, with the money in paise as every answer of the API): from the stored invoice when it was
 * made in the portal, else prefilled from the dispatch and the order: the transport from the carrier, the GR/RR number from the tracking number, its
 * date from the dispatch date, each line's HSN, price and GST rate from the order line.
 */
export function formOf({ order, shipment, invoice, issuer, suggested, suggestedTime }) {
  const made = Boolean(invoice && (invoice.lines || []).length);
  const orderLines = new Map(order.items.map((i) => [String(i._id), i]));
  const sent = shipment.lines || [];
  const stored = new Map((invoice?.lines || []).map((l) => [String(l.lineId), l]));
  const lines = sent.map((l) => {
    const o = orderLines.get(String(l.lineId)) || {};
    const s = stored.get(String(l.lineId));
    return {
      lineId: String(l.lineId), name: o.name || '', unit: o.unit || 'Nos', qty: l.qty,
      hsn: s ? s.hsn || '' : /^\d{4,8}$/.test(text(o.hsn)) ? text(o.hsn) : '',
      box: s?.box || '',
      unitPrice: s ? s.unitPrice : Math.round(o.unitPrice || 0),
      gstRate: s ? s.gstRate : o.gstRate ?? 18,
      orderPrice: Math.round(o.unitPrice || 0), orderGstRate: o.gstRate ?? 18,
      why: s?.why || '',
    };
  });
  const t = invoice?.transport || {};
  const e = invoice?.eInvoice || {};
  return {
    number: made ? invoice.number : invoice?.number || suggested || '',
    date: made ? invoice.date || '' : invoice?.date || todayIst(),
    time: made ? invoice.time || '' : suggestedTime ?? '',
    reverseCharge: made ? invoice.reverseCharge || 'N' : 'N',
    orderNo: made ? invoice.orderNo ?? order.number : order.number,
    orderDate: made ? invoice.orderDate ?? '' : ymdOf(order.date),
    transport: made
      ? { name: t.name || '', vehicleNo: t.vehicleNo || '', station: t.station || '', grRrNo: t.grRrNo || '', grRrDate: t.grRrDate || '', ewayBillNo: t.ewayBillNo || '' }
      : { name: shipment.carrier || '', vehicleNo: '', station: '', grRrNo: shipment.trackingNo || '', grRrDate: shipment.dispatchedOn || '', ewayBillNo: '' },
    eInvoice: made
      ? { irn: e.irn || '', ackNo: e.ackNo || '', ackDate: e.ackDate || '', qrFileId: e.qrFileId ? String(e.qrFileId) : '' }
      : { irn: '', ackNo: '', ackDate: '', qrFileId: '' },
    roundOff: made ? invoice.roundOff !== false : true,
    lines,
    issuerOverride: { bankLine: issuer.bankLine || '', terms: issuer.terms || '', jurisdiction: issuer.jurisdiction || '' },
  };
}

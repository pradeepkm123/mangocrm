import { z } from 'zod';
import { fields } from '../../validators/index.js';
import mongoose from 'mongoose';
import { DispatchSerial, VendorInvoice } from './models.js';
import { Purchase, Vendor } from '../billing-plus/model.js';
import { SerialUnit } from '../partners/model.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { localDate } from '../../services/helpers.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { savePortalFile, partnerOrigin } from '../../services/portal-uploads.js';
import { stillToCome } from './payments.js';
import { rupees as money } from './words.js';

/**
 * What comes with a dispatch (docs/VENDOR_SCM_PLAN.md, phase 3): the quantity per order line, the
 * serial numbers of the units (typed, scanned or pasted from a sheet), and the vendor's invoice (its
 * number, date, amount and the file). Checked before anything is saved: no serial twice, none already
 * in the company's register or listed on another dispatch, and no invoice number the vendor used
 * before; unique indexes hold the same when two dispatches come in at once. Money is integer paise.
 */

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.ymd;
const serial = z.string().trim().min(1).max(80);
const r3 = (n) => Math.round(n * 1000) / 1000;

/** Added to the vendor's dispatch form (partners/service.js VS.dispatch). */
export const dispatchDocs = {
  invoiceNo: z.string().trim().max(60).optional(),
  invoiceDate: ymd.optional(),
  invoiceAmount: z.coerce.number().min(0).max(1e9).transform((v) => Math.round(v * 100)).optional(),
  fileIds: z.array(id).max(5).optional(),
  lines: z.array(z.object({ lineId: id, qty: z.coerce.number().positive().max(1e6), serials: z.array(serial).max(2000).optional() })).max(100).optional(),
};

/** A serial as it is matched: upper case, no spaces. */
export const serialKey = (s) => String(s || '').trim().toUpperCase().replace(/\s+/g, '');
/** An invoice number as it is matched: upper case letters and digits only ("inv 77" is INV-77 retyped). */
export const invoiceKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const list = (arr, n = 10) => `${arr.slice(0, n).join(', ')}${arr.length > n ? ` and ${arr.length - n} more` : ''}`;

/** What has been dispatched of each order line, over all its dispatches. */
export function dispatchedOf(o) {
  const m = new Map();
  for (const s of o.shipments || []) for (const l of s.lines || []) m.set(String(l.lineId), r3((m.get(String(l.lineId)) || 0) + l.qty));
  return m;
}

/** Checks the dispatch's lines, serials and invoice against the vendor's own order. Returns what to save. */
export async function checkDispatch(ctx, o, input) {
  const byLine = new Map(o.items.map((i) => [String(i._id), i]));
  const sent = dispatchedOf(o);
  const lines = [];
  const where = new Map();
  const twice = new Set();
  for (const l of input.lines || []) {
    const line = byLine.get(String(l.lineId));
    if (!line) throw ApiError.badRequest('That line is not on this order');
    if (lines.some((x) => String(x.lineId) === String(line._id))) throw ApiError.badRequest(`${line.name} is listed twice: put it on one line`);
    const left = r3(line.qty - (sent.get(String(line._id)) || 0));
    if (l.qty > left + 1e-9) throw ApiError.badRequest(left > 0 ? `${line.name}: only ${left} left to dispatch on this order` : `${line.name} is all dispatched already`, { fieldErrors: { [`lines.${line._id}.qty`]: `Up to ${left}` } });
    const serials = [...(l.serials || []).map(serialKey).filter(Boolean)];
    if (serials.length && serials.length !== l.qty) {
      throw ApiError.badRequest(`${line.name}: ${l.qty} units but ${serials.length} serial number${serials.length === 1 ? '' : 's'}`, { fieldErrors: { [`lines.${line._id}.serials`]: `One per unit: ${l.qty}` } });
    }
    for (const s of serials) { if (where.has(s)) twice.add(s); where.set(s, line); }
    lines.push({ lineId: line._id, productId: line.productId || null, name: line.name, qty: r3(l.qty), serials });
  }
  if (twice.size) throw ApiError.badRequest(`Listed twice in this dispatch: ${list([...twice])}`);
  const all = [...where.keys()];
  if (all.length > 5000) throw ApiError.badRequest('Up to 5,000 serial numbers in one dispatch: send the rest in another');
  if (all.length) {
    // Across the company (any vendor): the reply names the serials only, never where they are.
    const [held, listed] = await asCompany(() => Promise.all([
      SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: all } }).select('serial').lean(),
      DispatchSerial.find({ tenantId: ctx.tenantId, serial: { $in: all }, live: true }).select('serial').lean(),
    ]));
    if (held.length) throw ApiError.conflict(`Already in ${ctx.tenantName}'s serial register: ${list(held.map((x) => x.serial))}`);
    if (listed.length) throw ApiError.conflict(`Already listed on a dispatch: ${list(listed.map((x) => x.serial))}`);
  }
  let invoice = null;
  if (input.fileIds?.length && !input.invoiceNo) throw ApiError.badRequest('Enter the invoice number for the file', { fieldErrors: { invoiceNo: 'The invoice number' } });
  if (input.invoiceNo) {
    const key = invoiceKey(input.invoiceNo);
    if (await VendorInvoice.exists({ tenantId: ctx.tenantId, vendorId: o.vendorId, key })) {
      throw ApiError.conflict(`You sent invoice ${input.invoiceNo} before: each invoice number once`, { fieldErrors: { invoiceNo: 'Already used' } });
    }
    if (input.invoiceDate && input.invoiceDate > localDate('Asia/Kolkata')) throw ApiError.badRequest('The invoice date cannot be in the future', { fieldErrors: { invoiceDate: 'Not in the future' } });
    const files = input.fileIds?.length ? await assertFiles(ctx, input.fileIds, { purpose: 'portal.invoice' }) : [];
    invoice = { number: input.invoiceNo, key, date: input.invoiceDate, amount: input.invoiceAmount ?? null, fileIds: files.map((f) => f._id) };
  }
  if (!lines.length && !invoice) return { lines: undefined, invoice: null };
  return { lines, invoice };
}

/** Saves what checkDispatch returned with the dispatch (inside its transaction). Returns the shipment's added fields. */
export async function saveDispatch(ctx, o, shipmentId, docs, session) {
  const out = {};
  if (docs.lines) out.lines = docs.lines.map((l) => ({ lineId: l.lineId, qty: l.qty, serialCount: l.serials.length }));
  const rows = (docs.lines || []).flatMap((l) => l.serials.map((s) => ({
    tenantId: ctx.tenantId, serial: s, vendorId: o.vendorId, orderId: o._id, shipmentId, lineId: l.lineId, productId: l.productId, name: l.name,
  })));
  try {
    // One bulk insert: a thousand serials are one round trip to the database, not a thousand (a remote database makes that the whole wait).
    // A partner's request may not bulk write (the partner guard), so it is made as the company: every row is built here from the
    // vendor's own order (checked by the caller), never from the request.
    if (rows.length) await asCompany(() => DispatchSerial.insertMany(rows, { session, ordered: true }));
    if (docs.invoice) {
      const [inv] = await VendorInvoice.create([{ tenantId: ctx.tenantId, vendorId: o.vendorId, orderId: o._id, shipmentId, ...docs.invoice, byName: ctx.userName }], { session });
      out.invoiceId = inv._id;
    }
  } catch (e) {
    if (e?.code === 11000) {
      throw ApiError.conflict(e.keyPattern?.key ? `You sent invoice ${docs.invoice?.number} before: each invoice number once` : 'One of these serial numbers was listed on another dispatch a moment ago: check them and send again');
    }
    throw e;
  }
  return out;
}

/** After the transaction: the invoice files belong to the order now. */
export async function linkInvoiceFiles(ctx, o, docs) {
  if (docs.invoice?.fileIds?.length) await asCompany(() => linkFiles(ctx, docs.invoice.fileIds, { kind: 'PurchaseOrder', id: o._id }));
}

/** A file the vendor uploads for an invoice (PDF or a photo, 10 MB at most), kept in GridFS. */
const INVOICE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
export async function uploadInvoiceFile(ctx, file) {
  if (!file) throw ApiError.badRequest('Attach the invoice in the "file" field');
  if (!INVOICE_TYPES.includes(String(file.mimetype).split(';')[0].trim().toLowerCase())) throw ApiError.badRequest('Upload the invoice as a PDF or a photo (JPEG, PNG or WebP)');
  const f = await savePortalFile(ctx, partnerOrigin(ctx), { buffer: file.buffer, name: file.originalname, mime: file.mimetype, purpose: 'portal.invoice' });
  return { id: String(f._id), name: f.name, mime: f.mime, size: f.size };
}

/**
 * The bank line a vendor typed on its own invoice shows an account number (9 to 18 digits) that does not end in the last four digits the
 * company saved for the vendor (or the company saved none): staff look at it before paying, because a changed bank line is how payment
 * fraud happens. A line with no account number has nothing to compare: false.
 */
export function bankLineDiffers(bankLine, last4) {
  const numbers = String(bankLine || '').match(/\d(?:[ -]?\d){8,17}/g) || [];
  if (!numbers.length) return false;
  const saved = String(last4 || '');
  return !saved || !numbers.some((n) => n.replace(/\D/g, '').endsWith(saved));
}

/**
 * Per shipment of these orders: its lines (with the serials listed) and its invoice (with its files).
 * Read as the company for the files, once the caller has checked the orders are the reader's own.
 */
export async function shipmentDocs(ctx, orders) {
  const ids = orders.map((o) => o._id);
  const out = new Map();
  if (!ids.length || !orders.some((o) => (o.shipments || []).some((s) => s.lines?.length || s.invoiceId))) return out;
  const [serials, invoices] = await Promise.all([
    DispatchSerial.find({ tenantId: ctx.tenantId, orderId: { $in: ids } }).select('serial shipmentId lineId status').sort({ _id: 1 }).lean(),
    VendorInvoice.find({ tenantId: ctx.tenantId, orderId: { $in: ids } }).lean(),
  ]);
  const files = await asCompany(() => loadFiles(ctx, invoices.flatMap((i) => i.fileIds || [])));
  const fileById = new Map(files.map((f) => [f.id, f]));
  const invBy = new Map(invoices.map((i) => [String(i.shipmentId), i]));
  // The typed bank line of an invoice made in the portal against the bank saved for its vendor (see bankLineDiffers).
  const typed = invoices.filter((i) => i.lines?.length && i.issuer?.bankLine);
  const saved = typed.length ? await asCompany(() => Vendor.find({ tenantId: ctx.tenantId, _id: { $in: typed.map((i) => i.vendorId) } }).select('bank.last4').lean()) : [];
  const last4Of = new Map(saved.map((v) => [String(v._id), v.bank?.last4 || '']));
  for (const o of orders) {
    const names = new Map(o.items.map((i) => [String(i._id), i]));
    for (const s of o.shipments || []) {
      const k = String(s._id);
      const inv = invBy.get(k);
      out.set(k, {
        lines: (s.lines || []).map((l) => ({
          lineId: String(l.lineId), name: names.get(String(l.lineId))?.name || '', unit: names.get(String(l.lineId))?.unit || '', qty: l.qty,
          serials: serials.filter((x) => String(x.shipmentId) === k && String(x.lineId) === String(l.lineId)).map((x) => ({ serial: x.serial, status: x.status })),
        })),
        invoice: inv ? {
          id: String(inv._id), number: inv.number, date: inv.date || null, amount: inv.amount ?? null, billed: Boolean(inv.purchaseId),
          // Made in the vendor's portal (it has lines: modules/vendor-invoices) rather than a file only; the vendor may change it until the company bills it.
          made: Boolean(inv.lines?.length), editable: !inv.purchaseId && o.status !== 'cancelled' && o.vendorState !== 'declined', rev: inv.rev || 0,
          // The company's own check of the typed bank line against the bank it saved: for the company's staff only (a vendor's own login is not told
          // whether its line passes, so it cannot tune the line until it does).
          ...(ctx.partner ? {} : { bankLineDiffers: Boolean(inv.lines?.length && inv.issuer?.bankLine) && bankLineDiffers(inv.issuer.bankLine, last4Of.get(String(inv.vendorId))) }),
          // How the order says it is paid: credit (the days after the bill), or in full (in advance or on delivery).
          terms: o.terms || 'credit', creditDays: o.creditDays || 0,
          files: (inv.fileIds || []).map((f) => fileById.get(String(f))).filter(Boolean).map((f) => ({ id: f.id, name: f.name, mime: f.mime, url: f.url })),
        } : null,
      });
    }
  }
  return out;
}

/** The order's invoices from the vendor not billed yet, newest first (the bill starts from one). */
export async function openInvoices(ctx, orderId) {
  const rows = await VendorInvoice.find({ tenantId: ctx.tenantId, orderId, purchaseId: null }).sort({ createdAt: -1 }).lean();
  return rows.map((i) => ({ id: String(i._id), number: i.number, date: i.date || null, amount: i.amount ?? null }));
}

/** The bill was recorded with the vendor's invoice number: the invoice is billed by it. */
export async function linkBillToInvoice(ctx, po, bill) {
  if (!bill.billNo) return;
  await VendorInvoice.updateOne({ tenantId: ctx.tenantId, orderId: po._id, key: invoiceKey(bill.billNo), purchaseId: null }, { $set: { purchaseId: bill._id } });
}

/**
 * Another bill of this vendor already has this bill number (not cancelled): it is not taken twice. In
 * every branch: a vendor's bill numbers are its own across the company, whichever branch filed them.
 */
export async function billNoTaken(ctx, vendorId, billNo) {
  if (!billNo) return null;
  const key = invoiceKey(billNo);
  const bills = await Purchase.find({ tenantId: ctx.tenantId, vendorId, status: { $ne: 'Cancelled' }, billNo: { $exists: true, $ne: '' } }).setOptions({ allBranches: true }).select('number billNo').lean();
  return bills.find((b) => invoiceKey(b.billNo) === key) || null;
}

const valueOf = (items) => items.reduce((a, i) => {
  const t = Math.round(i.qty * i.unitPrice);
  return a + t + Math.round((t * (i.gstRate ?? 18)) / 100);
}, 0);

/**
 * Order against dispatch, receipt, the vendor's invoices and the bills (the three-way match), per line
 * and in money, with what does not agree. Null for an order with no dispatch lines and no invoice.
 * `bills`: the ones the reader is shown (named in the issues); `allBills`: every branch's, for the
 * amount billed. `notComing`: the goods closed as not coming (payments.js notComingOf): they are not on
 * the way, whatever the dispatches listed.
 */
export function matchOf(o, { billed, invoices, bills, allBills = bills, notComing = new Map() }) {
  const sent = dispatchedOf(o);
  const listed = (o.shipments || []).some((s) => s.lines?.length);
  if (!listed && !invoices.length) return null;
  const issues = [];
  const lines = o.items.map((i) => {
    const k = String(i._id);
    const d = sent.get(k) || 0;
    const rcv = i.received || 0;
    const b = billed.get(k) || 0;
    if (listed && rcv > d + 1e-9) issues.push(`${i.name}: ${rcv} received but ${d} dispatched by the vendor`);
    if (b > rcv + 1e-9) issues.push(`${i.name}: ${b} billed but ${rcv} received`);
    return { lineId: k, name: i.name, unit: i.unit || '', ordered: i.qty, dispatched: d, received: rcv, billed: b, inTransit: Math.min(Math.max(0, r3(d - rcv)), stillToCome(i, notComing)) };
  });
  const dispatched = valueOf(o.items.map((i) => ({ qty: sent.get(String(i._id)) || 0, unitPrice: i.unitPrice, gstRate: i.gstRate })));
  const invoiced = invoices.reduce((a, x) => a + (x.amount || 0), 0);
  const billedTotal = allBills.filter((x) => x.status !== 'Cancelled').reduce((a, x) => a + (x.totals?.grandTotal || 0), 0);
  // Each invoice against its own dispatch, at the order's prices (up to a rupee apart is rounding).
  const byLine = new Map(o.items.map((i) => [String(i._id), i]));
  for (const x of invoices) {
    const s = (o.shipments || []).find((sh) => String(sh._id) === String(x.shipmentId));
    if (x.amount == null || !s?.lines?.length) continue;
    // An invoice made in the vendor's portal (modules/vendor-invoices) names each line whose price or GST rate is not the order's, with the
    // vendor's reason. The amount then differs for that reason, not by a slip, so it is not reported a second time.
    const apart = (x.lines || []).filter((l) => l.unitPrice !== l.orderPrice || l.gstRate !== l.orderGstRate);
    for (const l of apart) {
      const what = [l.unitPrice !== l.orderPrice ? `price ${money(l.unitPrice)}, order price ${money(l.orderPrice)}` : '', l.gstRate !== l.orderGstRate ? `GST ${l.gstRate}%, order GST ${l.orderGstRate}%` : ''].filter(Boolean).join('; ');
      issues.push(`Line "${l.desc}" of invoice ${x.number}: ${what}${String(l.why || '').trim() ? ` (${String(l.why).trim()})` : ''}`);
    }
    if (apart.length && apart.every((l) => String(l.why || '').trim())) continue;
    const worth = valueOf(s.lines.map((l) => ({ qty: l.qty, unitPrice: byLine.get(String(l.lineId))?.unitPrice || 0, gstRate: byLine.get(String(l.lineId))?.gstRate })));
    if (Math.abs(worth - x.amount) > 100) issues.push(`Invoice ${x.number} is ${money(x.amount)}; its dispatch comes to ${money(worth)} at the order's prices`);
  }
  for (const x of invoices) {
    if (!x.purchaseId || x.amount == null) continue;
    const of = (list) => list.find((b) => String(b._id) === String(x.purchaseId));
    const bill = of(bills);
    // A bill the reader is not shown (filed under another branch): the issue still stands, without its number.
    const other = bill ? null : of(allBills);
    const apart = (b) => Math.abs((b.totals?.grandTotal || 0) - x.amount) > 100;
    if (bill && apart(bill)) issues.push(`Bill ${bill.number} is ${money(bill.totals.grandTotal)}; the vendor's invoice ${x.number} is ${money(x.amount)}`);
    else if (other && apart(other)) issues.push(`A bill filed under another branch does not agree with the vendor's invoice ${x.number} (${money(x.amount)})`);
  }
  return { lines, amounts: { ordered: o.totals?.grandTotal || 0, dispatched, invoiced, billed: billedTotal }, issues, ok: !issues.length };
}

export const newShipmentId = () => new mongoose.Types.ObjectId();

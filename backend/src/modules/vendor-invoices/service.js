import { PurchaseOrder, VendorInvoice } from '../procure/models.js';
import { Vendor } from '../billing-plus/model.js';
import { Branch } from '../branches/index.js';
import { invoiceKey } from '../procure/dispatch.js';
import { assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { linkFiles } from '../../services/files.service.js';
import { withTxn, fyLabel } from '../../services/billing.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { me, tellStaff } from '../partners/common.js';
import { rs } from '../partners/notices.js';
import { tenantIdentity } from '../billing-plus/identity.js';
import { SheetMismatch, sheetFailure } from '../billing-plus/invoice-sheet.js';
import { forPdf, forPortal } from '../billing-plus/invoice-sheet-images.js';
import { sendPdf } from '../../utils/pdf-reply.js';
import { blockersOf, buildFromDispatch, formOf, gstTypeOf, issuerOf, issuerStale, nowClock, partiesOf, paymentTermsOf, placeOf, todayIst } from './build.js';
import { sheetFromVendorInvoice } from './sheet.js';
import { checkQr } from './qr.js';

/**
 * The vendor's own tax invoice for a dispatch (design B.6, B.9): made in the vendor's portal from the dispatch, printed in the supplier
 * format, changed until the company bills it.
 *
 *   GET /portal/vendor/orders/:id/shipments/:shipmentId/invoice       what there is (none, a file only, or made), the form, who prints and to whom, why it cannot be made
 *   PUT /portal/vendor/orders/:id/shipments/:shipmentId/invoice       the one write path: makes the invoice, or changes it (with `rev`)
 *   GET .../invoice/pdf                                               the vendor's printout
 *   GET /procure/orders/:id/shipments/:shipmentId/invoice/pdf         the company's buyers' printout (purchases.view)
 *
 * "Made in the portal" means the row has lines; a row without lines is the file the vendor uploaded with the dispatch, as it always was
 * (its GET says `state: 'file'`, its PDF route is a 404 "open its file"). Making the invoice of such a row keeps the row and its file.
 * The vendor sees the company only as "Billed to" and "Shipped to" (the details a tax invoice needs of its buyer). Money: a request
 * carries rupees, every answer carries integer paise.
 */

const ORDER_LINK = (o) => `/billing?tab=buying&po=${o._id}`;
/** Tells the company's buyers of the order's branch, and refreshes their Buying page (the same five lines as partners/service.js tellBuyers). */
const tellBuyers = (ctx, o, title, body) => {
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return tellStaff(ctx.tenantId, 'purchases.view', { type: 'purchase.order', title, body, link: ORDER_LINK(o), ...(o.branchId ? { branchId: o.branchId } : {}) });
};

const text = (v) => (v == null ? '' : String(v).trim());
const isMade = (inv) => Boolean(inv && (inv.lines || []).length);
const VENDOR_FIELDS = 'name company gstin pan state address city pincode phone phone2 email cin udyam invoiceTerms jurisdiction invoiceBankLine';

/** The vendor's own order and the dispatch on it (another vendor's order, or a dispatch that is not on it, is a 404). */
async function ownDispatch(ctx, orderId, shipmentId) {
  const p = me(ctx, 'vendor');
  const order = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(orderId), vendorId: p.vendorId }).lean();
  if (!order) throw ApiError.notFound('Purchase order not found');
  const shipment = (order.shipments || []).find((s) => String(s._id) === String(assertId(shipmentId)));
  if (!shipment) throw ApiError.notFound('Dispatch not found');
  return { p, order, shipment };
}

/** Everything the screen and the write need, read once. */
async function load(ctx, orderId, shipmentId) {
  const { p, order, shipment } = await ownDispatch(ctx, orderId, shipmentId);
  const [vendor, company, invoice, branch] = await Promise.all([
    Vendor.findOne({ tenantId: ctx.tenantId, _id: p.vendorId }).select(VENDOR_FIELDS).lean(),
    tenantIdentity(ctx),
    VendorInvoice.findOne({ tenantId: ctx.tenantId, vendorId: p.vendorId, shipmentId: shipment._id }).lean(),
    order.branchId ? asCompany(() => Branch.findOne({ tenantId: ctx.tenantId, _id: order.branchId }).select('name phone address').lean()) : null,
  ]);
  if (!vendor) throw ApiError.notFound('Your record was not found. Ask the company.');
  return { p, order, shipment, vendor, company: company.sheet, invoice, branch };
}

/** The next number of the vendor's own series with the financial-year suffix ("12/2026-27"), never one it used before. */
async function suggestNumber(ctx, vendorId) {
  const fy = fyLabel(new Date());
  const mine = await VendorInvoice.find({ tenantId: ctx.tenantId, vendorId, number: new RegExp(`^\\d+/${fy}$`) }).select('number').lean();
  let n = mine.reduce((m, x) => Math.max(m, parseInt(x.number, 10) || 0), 0) + 1;
  for (let tries = 0; tries < 50; tries += 1, n += 1) {
    const candidate = `${n}/${fy}`;
    if (!(await VendorInvoice.exists({ tenantId: ctx.tenantId, vendorId, key: invoiceKey(candidate) }))) return candidate;
  }
  return '';
}

/** What a request for the invoice of a dispatch answers. */
async function view(ctx, L) {
  const { order, shipment, vendor, company, invoice, branch } = L;
  const made = isMade(invoice);
  const state = !invoice ? 'none' : made ? 'made' : 'file';
  const now = issuerOf(vendor);
  const parties = partiesOf(company, branch);
  const blockers = blockersOf({ order, shipment, invoice, vendorGstin: made ? invoice.issuer?.gstin : vendor.gstin, companyGstin: company.gstin });
  const issuer = made ? { ...now, ...invoice.issuer } : now;
  const out = {
    state,
    issuer,
    billedTo: made ? invoice.billedTo : parties.billedTo,
    shippedTo: made ? invoice.shippedTo : parties.shippedTo,
    blockers,
  };
  if (invoice) {
    out.invoice = { id: String(invoice._id), number: invoice.number, date: invoice.date || null, amount: invoice.amount ?? null, rev: invoice.rev || 0, editable: blockers.length === 0, madeAt: invoice.madeAt || null };
  }
  if (made) out.issuerStale = issuerStale(invoice.issuer, now);
  out.draft = formOf({
    order, shipment, invoice, issuer,
    suggested: invoice ? '' : await suggestNumber(ctx, vendor._id), suggestedTime: nowClock(),
  });
  if (made) {
    try {
      out.sheet = await forPortal(sheetFromVendorInvoice(invoice), ctx);
    } catch (err) {
      if (err instanceof SheetMismatch) throw sheetFailure(err, { invoiceId: String(invoice._id) });
      throw err;
    }
  }
  return out;
}

export async function getInvoice(ctx, orderId, shipmentId) {
  return view(ctx, await load(ctx, orderId, shipmentId));
}

const taken = () => ApiError.conflict('You already used this invoice number', { fieldErrors: { number: 'Already used' } });
/** A unique index refused the write (two people at the same moment, or a number used before). */
const dupOf = (e) => (e?.keyPattern?.key || /one_invoice_number/.test(String(e?.message)) ? taken() : ApiError.conflict('An invoice exists for this dispatch: open the page again'));

/**
 * Makes the invoice of a dispatch, or changes it. Everything is worked out here from the dispatch, the order and the vendor's own record:
 * the lines and quantities, the GST type (the two GSTINs' states), the totals (`computeTotals`); nothing the screen calculated is trusted.
 * An edit is one conditional update (`rev`, not billed, still made), a create relies on the unique indexes, so two people at the same
 * moment leave one invoice and the other is told to reload.
 */
export async function saveInvoice(ctx, orderId, shipmentId, input) {
  const L = await load(ctx, orderId, shipmentId);
  const { p, order, shipment, vendor, company, invoice: existing, branch } = L;
  if (input.amount != null) throw ApiError.badRequest('The amount is worked out from the lines of the dispatch: do not type it');
  const made = isMade(existing);
  // A made invoice keeps the GSTIN it was made with, unless the vendor asks for its current details.
  const blockers = blockersOf({ order, shipment, invoice: existing, vendorGstin: made && !input.refreshIssuer ? existing.issuer?.gstin : vendor.gstin, companyGstin: company.gstin });
  if (blockers.length) throw ApiError.conflict(blockers[0]);

  // An edit names the version it opened; a second maker of the same invoice is told to reload.
  const openedRev = input.rev ?? (made ? null : 0);
  if (made && openedRev == null) throw ApiError.conflict('An invoice exists for this dispatch: open it again and change it there');
  if (openedRev !== (existing?.rev || 0) && existing) throw ApiError.conflict('This invoice was changed after you opened it: open it again');

  const today = todayIst();
  if (input.date > today) throw ApiError.badRequest('The invoice date cannot be in the future', { fieldErrors: { date: 'Not in the future' } });
  const key = invoiceKey(input.number);
  if (!key) throw ApiError.badRequest('The invoice number needs a letter or a digit', { fieldErrors: { number: 'Enter the invoice number' } });
  if (await VendorInvoice.exists({ tenantId: ctx.tenantId, vendorId: p.vendorId, key, ...(existing ? { _id: { $ne: existing._id } } : {}) })) throw taken();

  // The vendor as it prints itself: snapshotted the first time, kept afterwards (a changed GSTIN or state asks for a refresh).
  const override = input.issuerOverride || {};
  const current = issuerOf(vendor, override);
  let issuer = current;
  if (made && !input.refreshIssuer) {
    if (issuerStale(existing.issuer, current)) throw ApiError.conflict('Your GSTIN or state changed since this invoice was made: choose "Use my current details" to print it with the new ones');
    issuer = { ...existing.issuer };
    for (const k of ['bankLine', 'terms', 'jurisdiction']) if (override[k] !== undefined) issuer[k] = text(override[k]);
  }
  const interState = gstTypeOf(issuer.gstin, company.gstin);
  if (interState === null) throw ApiError.conflict('The tax on your invoice cannot be worked out from the two GSTINs: ask the company');

  const qrNew = text(input.eInvoice?.qrFileId);
  if (qrNew && qrNew !== text(existing?.eInvoice?.qrFileId)) await checkQr(ctx, qrNew);

  const roundOff = input.roundOff ?? (made ? existing.roundOff !== false : true);
  const { lines, totals } = buildFromDispatch(order, shipment, input.lines, { interState, roundOff });
  const defaults = formOf({ order, shipment, invoice: made ? existing : null, issuer, suggested: '', suggestedTime: '' });
  const pick = (mine, fallback) => (mine !== undefined ? mine : fallback);
  const t = { ...defaults.transport, ...Object.fromEntries(Object.entries(input.transport || {}).filter(([, v]) => v !== undefined)) };
  const e = { ...defaults.eInvoice, ...Object.fromEntries(Object.entries(input.eInvoice || {}).filter(([, v]) => v !== undefined)) };
  const parties = partiesOf(company, branch);
  const doc = {
    number: input.number, key, date: input.date,
    time: pick(input.time, made ? existing.time || '' : input.date === today ? nowClock() : ''),
    reverseCharge: input.reverseCharge || (made ? existing.reverseCharge : 'N') || 'N',
    interState, placeOfSupply: placeOf(company),
    orderNo: pick(input.orderNo, defaults.orderNo), orderDate: pick(input.orderDate, defaults.orderDate), paymentTerms: paymentTermsOf(order),
    issuer, billedTo: parties.billedTo, shippedTo: parties.shippedTo,
    transport: { name: t.name, vehicleNo: t.vehicleNo, station: t.station, grRrNo: t.grRrNo, grRrDate: t.grRrDate, ewayBillNo: t.ewayBillNo },
    eInvoice: { irn: e.irn, ackNo: e.ackNo, ackDate: e.ackDate, ...(e.qrFileId ? { qrFileId: e.qrFileId } : {}) },
    lines, roundOff, totals, amount: totals.grandTotal,
  };
  if (!doc.eInvoice.irn && !doc.eInvoice.ackNo && !doc.eInvoice.ackDate && !doc.eInvoice.qrFileId) doc.eInvoice = { irn: '', ackNo: '', ackDate: '' };

  const now = new Date();
  const NOT_NOW = Symbol('not now');
  try {
    if (existing) {
      // An edit of a made invoice, or the first making of a file row: one conditional update. Not billed, not changed since it was opened.
      const r = await VendorInvoice.updateOne(
        {
          tenantId: ctx.tenantId, _id: existing._id, vendorId: p.vendorId, purchaseId: null,
          rev: (existing.rev || 0) === 0 ? { $in: [0, null] } : existing.rev,
          'lines.0': { $exists: made },
        },
        { $set: { ...doc, ...(made ? {} : { madeAt: now, madeByName: ctx.userName }) }, $inc: { rev: 1 } },
      );
      if (!r.modifiedCount) {
        const cur = await VendorInvoice.findOne({ tenantId: ctx.tenantId, _id: existing._id }).select('purchaseId').lean();
        if (!cur) throw ApiError.notFound('Invoice not found');
        if (cur.purchaseId) throw ApiError.conflict('The company has already billed this invoice');
        throw ApiError.conflict('This invoice was changed after you opened it: open it again');
      }
    } else {
      await withTxn(async (session) => {
        const [inv] = await VendorInvoice.create([{ tenantId: ctx.tenantId, vendorId: p.vendorId, orderId: order._id, shipmentId: shipment._id, ...doc, rev: 1, byName: ctx.userName, madeAt: now, madeByName: ctx.userName }], { session });
        const r = await PurchaseOrder.updateOne(
          // Unchanged since it was read, and this dispatch still without an invoice (as dispatchVendorOrder holds its own update).
          { tenantId: ctx.tenantId, _id: order._id, vendorId: p.vendorId, updatedAt: order.updatedAt, shipments: { $elemMatch: { _id: shipment._id, invoiceId: null } } },
          { $set: { 'shipments.$.invoiceId': inv._id } },
          { session },
        );
        if (!r.modifiedCount) throw NOT_NOW;
      });
    }
  } catch (err) {
    if (err === NOT_NOW) throw ApiError.conflict('This order changed a moment ago: open the page again');
    if (err?.code === 11000) throw dupOf(err);
    throw err;
  }

  // After the write: the QR picture belongs to the order now (so the company's buyers may open it), then the audit and the notice.
  if (doc.eInvoice.qrFileId) await asCompany(() => linkFiles(ctx, [doc.eInvoice.qrFileId], { kind: 'PurchaseOrder', id: order._id }));
  const edit = made;
  await audit(ctx, edit ? 'portal.invoice.edit' : 'portal.invoice.make', {
    entity: 'PurchaseOrder', entityId: order._id,
    summary: `${ctx.partner.name} ${edit ? 'changed' : 'made'} invoice ${doc.number} (${rs(doc.amount)}) for ${order.number}`,
  });
  // A changed bank line is how payment fraud happens: the buyers are told in so many words.
  const bankChanged = edit && text(existing.issuer?.bankLine) !== text(doc.issuer.bankLine);
  await tellBuyers(ctx, order, `${ctx.partner.name} ${edit ? 'changed' : 'made'} invoice ${doc.number}`, `For ${order.number}: ${rs(doc.amount)} with GST, dated ${doc.date}. It can be printed from the order.${bankChanged ? ' The bank line on the invoice was changed: check it before paying.' : ''}`);
  return getInvoice(ctx, orderId, shipmentId);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The printouts
// ---------------------------------------------------------------------------------------------------------------------------------

/** The PDF of a made invoice (a 404 for a dispatch with no invoice or only a file). */
async function printout(ctx, invoice) {
  if (!invoice) throw ApiError.notFound('No invoice has been made for this dispatch');
  if (!isMade(invoice)) throw ApiError.notFound('This invoice was uploaded as a file: open its file');
  try {
    const sheet = sheetFromVendorInvoice(invoice);
    const images = await forPdf(sheet, ctx);
    // Loaded here, not at the top: a renderer that is being written elsewhere must not stop the module from loading.
    const { supplierPdf } = await import('../billing-plus/pdf-supplier.js');
    return { name: invoice.number, buf: await supplierPdf(sheet, images) };
  } catch (err) {
    if (err instanceof SheetMismatch) throw sheetFailure(err, { invoiceId: String(invoice._id) });
    throw err;
  }
}

/** The vendor's PDF of its own invoice. */
export async function vendorInvoicePdf(ctx, orderId, shipmentId) {
  const { p, shipment } = await ownDispatch(ctx, orderId, shipmentId);
  const invoice = await VendorInvoice.findOne({ tenantId: ctx.tenantId, vendorId: p.vendorId, shipmentId: shipment._id }).lean();
  return printout(ctx, invoice);
}

/** The company's buyers' PDF of a vendor's invoice on one of the company's orders (purchases.view, held to its branch as the order is). */
export async function staffInvoicePdf(ctx, orderId, shipmentId) {
  const order = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(orderId) }).lean();
  if (!order) throw ApiError.notFound('Purchase order not found');
  const shipment = (order.shipments || []).find((s) => String(s._id) === String(assertId(shipmentId)));
  if (!shipment) throw ApiError.notFound('Dispatch not found');
  const invoice = await VendorInvoice.findOne({ tenantId: ctx.tenantId, orderId: order._id, shipmentId: shipment._id }).lean();
  return printout(ctx, invoice);
}

export const sendInvoicePdf = (res, { name, buf }, download) => sendPdf(res, buf, name, { download });

import { BillingDoc } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { me, sameId } from '../partners/common.js';
import { TradeTransfer } from '../partners/model.js';
import { sheetFromBillingDoc } from '../billing-plus/invoice-sheet-doc.js';
import { forPdf, forPortal } from '../billing-plus/invoice-sheet-images.js';
import { SheetMismatch, sheetFailure } from '../billing-plus/invoice-sheet.js';
import { supplierPdf } from '../billing-plus/pdf-supplier.js';
import { sheetForPartner, withShipment } from './sheet.js';

/**
 * The partner's copy of a company sale (design B.8): the company's invoice to a distributor or a dealer, as the same supplier-format
 * paper (pictures 88/89) whatever print template the company chose for its own papers. The seller is the company (its legal name,
 * address, PIN, state and code, phones, e-mail, GSTIN, PAN, CIN, Udyam, the bank line of the document, terms, logo, signature and seal); the
 * billed-to is the partner's own details as the invoice holds them (its snapshot: name, address, city and PIN, state, GSTIN, phone, e-mail),
 * so the company's own print of the invoice says the same. The dispatch row's boxes the invoice itself leaves empty (Transport, Vehicle
 * No., GR/RR No. and its date) are filled from the shipment typed when the company dispatched the sale (`withShipment`).
 *
 * Where it comes from (B.4 source C): the BillingDoc behind a company sale (a TradeTransfer with no seller: `sellerId` null) or any invoice or
 * credit note the company made to the partner's own customer (a bill with no transfer). The document is found FIRST as the partner (the
 * partner guard holds the query to its own customer, types invoice and credit note, and not Draft or Cancelled) and proved again here;
 * only then the company's settings, bank, identity and pictures are read as the company. The sheet that leaves is the allow-list of
 * `sheetForPartner`; its pictures are data URLs; nothing here reads the document's notes.
 *
 * A sale between two partners (a distributor's sale to its dealer, `sellerId` set) has no tax invoice in this build (U11): 404.
 */

export const NO_INVOICE = 'This sale has no tax invoice';
const NOT_ISSUED = ['Draft', 'Cancelled'];

/**
 * The company's invoice behind a sale that is a company sale (no seller partner, an invoice made), not cancelled. `buyerId` is given for a
 * partner's request: the sale must be that partner's own purchase. A cancelled sale, a sale between two partners and a sale with no invoice
 * are all "not found". Returns the invoice and the shipment the company typed when it dispatched the sale (its courier, docket and vehicle).
 */
async function invoiceOf(t, read, buyerId) {
  if (t.state === 'cancelled') throw ApiError.notFound('This sale was cancelled, so it has no invoice');
  if (t.sellerId || !t.invoiceId || (buyerId && !sameId(t.buyerId, buyerId))) throw ApiError.notFound(NO_INVOICE);
  const d = await read(t.invoiceId);
  if (!d || NOT_ISSUED.includes(d.status)) throw ApiError.notFound(NO_INVOICE);
  return { d, shipment: t.shipment };
}

/** A company sale of this partner (it is the buyer), and the company's invoice of it. */
async function partnerTransferDoc(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  // The partner guard holds the query to the sales this partner is a side of; the buyer test is the second lock (a company sale has no seller).
  const t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: assertId(id), $or: [{ sellerId: p.id }, { buyerId: p.id }] }).select('sellerId buyerId invoiceId state number shipment').lean();
  if (!t) throw ApiError.notFound('Sale not found');
  return invoiceOf(t, (invoiceId) => (p.customerId ? BillingDoc.findOne({ tenantId: ctx.tenantId, _id: invoiceId, customerId: p.customerId }).lean() : null), p.id);
}

/** An invoice or credit note the company made to this partner's own customer (with or without a sale behind it). */
async function partnerBillDoc(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  const d = p.customerId
    ? await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: assertId(id), customerId: p.customerId, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: NOT_ISSUED } }).lean()
    : null;
  if (!d) throw ApiError.notFound('Bill not found');
  // The shipment of the company's sale this invoice was made for (none for a credit note or a bill with no sale behind it).
  const t = d.type === 'invoice'
    ? await TradeTransfer.findOne({ tenantId: ctx.tenantId, invoiceId: d._id, sellerId: null, buyerId: p.id, state: { $ne: 'cancelled' } }).select('shipment').lean()
    : null;
  return { d, shipment: t?.shipment };
}

/** The company's invoice behind a company sale, for the company's staff (the "Partner's copy" button). */
async function staffTransferDoc(ctx, id) {
  const t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).select('sellerId invoiceId state number shipment').lean();
  if (!t) throw ApiError.notFound('Sale not found');
  return invoiceOf(t, (invoiceId) => BillingDoc.findOne({ tenantId: ctx.tenantId, _id: invoiceId }).lean());
}

/** The sheet of a document with its pictures as `fileId` (for the two readers below). A sheet whose amounts do not add up is never sent. */
async function rawSheet(ctx, { d, shipment }) {
  try {
    return withShipment(await sheetFromBillingDoc(ctx, d, { partnerCopy: true }), shipment);
  } catch (err) {
    if (err instanceof SheetMismatch) throw sheetFailure(err, { docId: String(d._id) });
    throw err;
  }
}

/** For a browser: the allow-listed sheet, every picture a data URL. */
const browserSheet = async (ctx, found) => sheetForPartner(await forPortal(await rawSheet(ctx, found), ctx));
/** For the PDF: the same allow-listed sheet, the pictures as bytes. */
async function pdfOf(ctx, found) {
  const raw = await rawSheet(ctx, found);
  return supplierPdf(sheetForPartner(raw), await forPdf(raw, ctx));
}

// ------------------------------------------------------------------ the partner's routes

/** GET /portal/trade/transfers/:id/invoice */
export async function transferInvoice(ctx, id) {
  const found = await partnerTransferDoc(ctx, id);
  return { sheet: await browserSheet(ctx, found), pdf: `/portal/trade/transfers/${String(id)}/pdf` };
}

/** GET /portal/trade/transfers/:id/pdf */
export async function transferPdf(ctx, id) {
  const found = await partnerTransferDoc(ctx, id);
  return { name: found.d.number, buf: await pdfOf(ctx, found) };
}

/** GET /portal/trade/bills/:id/invoice */
export async function billInvoice(ctx, id) {
  const found = await partnerBillDoc(ctx, id);
  return { sheet: await browserSheet(ctx, found), pdf: `/portal/trade/bills/${String(found.d._id)}/pdf` };
}

/** The PDF of one of the company's bills to this partner (GET /portal/trade/bills/:id/pdf, partners/portal.js companyBillPdf). */
export async function partnerBillPdf(ctx, id) {
  return pdfOf(ctx, await partnerBillDoc(ctx, id));
}

// ------------------------------------------------------------------ the company's staff: "the partner's copy" of a sale

/** GET /partners/transfers/:id/invoice: the invoice as the distributor or dealer sees it. */
export async function staffTransferInvoice(ctx, id) {
  const found = await staffTransferDoc(ctx, id);
  return { sheet: await browserSheet(ctx, found), pdf: `/partners/transfers/${String(id)}/pdf` };
}

/** GET /partners/transfers/:id/pdf */
export async function staffTransferPdf(ctx, id) {
  const found = await staffTransferDoc(ctx, id);
  return { name: found.d.number, buf: await pdfOf(ctx, found) };
}

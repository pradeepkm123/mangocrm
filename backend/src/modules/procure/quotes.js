import { z } from 'zod';
import { fields } from '../../validators/index.js';
import mongoose from 'mongoose';
import { PurchaseRequest, PurchaseOrder, VendorQuote } from './models.js';
import { Product } from '../../models/index.js';
import { Vendor, vendorStatus } from '../billing-plus/model.js';
import { ApiError } from '../../utils/errors.js';
import { creditDaysField } from '../../utils/creditDays.js';
import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { localDate } from '../../services/helpers.js';
import { escapeRegex } from '../../utils/query.js';
import { asCompany } from '../../utils/tenantContext.js';
import { emitToTenant } from '../../realtime/socket.js';
import { tellPartner, rs } from '../partners/notices.js';
import { tellStaff } from '../partners/common.js';
import { TERMS } from './payments.js';
import { HELD, changed, createOrder, decideRequest, lineTotals, number, productsOf, vendorOf } from './service.js';

/**
 * Requests for quotation (docs/VENDOR_SCM_PLAN.md, phase 1). Staff ask one or more vendors for a
 * price on the lines of an approved purchase request, or directly; each vendor answers in its
 * partner portal (quantity it can supply, price, GST, delivery, payment terms) or declines; staff
 * accept one quote, and the purchase order is made from it. Money is integer paise.
 */

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.ymd;
const qty = z.coerce.number().positive().max(1e6);
const rupees = z.coerce.number().min(0).max(1e9).transform((v) => Math.round(v * 100));
const r3 = (n) => Math.round(n * 1000) / 1000;
const today = () => localDate('Asia/Kolkata');
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const OPEN = ['sent', 'quoted'];

export const QS = {
  ask: z.object({
    vendorIds: z.array(id).min(1, 'Pick at least one vendor').max(10),
    requestId: id.optional(),
    items: z.array(z.object({ productId: id.optional(), name: z.string().trim().min(1).max(200).optional(), qty, note: z.string().trim().max(300).optional() })
      .refine((v) => v.productId || v.name, { message: 'Pick a product or type what is needed', path: ['name'] })).max(50).optional(),
    neededBy: ymd.optional(),
    note: z.string().trim().max(1000).optional(),
  }).refine((v) => v.requestId || v.items?.length, { message: 'Add the items to ask for', path: ['items'] }),
  list: z.object({ requestId: id.optional(), status: z.string().max(20).optional(), vendorId: id.optional() }),
  // The vendors to ask, for a request or for products picked (ids joined by commas).
  vendors: z.object({ requestId: id.optional(), productIds: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(id).max(50)).optional() }),
  accept: z.object({ expectedAt: ymd.optional(), notes: z.string().trim().max(2000).optional() }),
  close: z.object({ note: z.string().trim().min(3, 'Say why').max(500) }),
  // The vendor's answer.
  answer: z.object({
    items: z.array(z.object({
      lineId: id,
      available: z.coerce.number().min(0).max(1e6),
      unitPrice: rupees.optional(),
      gstRate: z.coerce.number().min(0).max(28).optional(),
      leadDays: z.coerce.number().int().min(0).max(365).optional(),
      warrantyMonths: z.coerce.number().int().min(0).max(120).optional(),
      remark: z.string().trim().max(200).optional(),
    })).min(1).max(50),
    terms: z.enum(TERMS),
    creditDays: creditDaysField.optional(),
    validUntil: ymd.optional(),
    deliveryDays: z.coerce.number().int().min(0).max(365).optional(),
    note: z.string().trim().max(1000).optional(),
  }),
  decline: z.object({ reason: z.string().trim().min(3, 'Say why you cannot quote').max(500) }),
  page: z.object({ page: z.coerce.number().int().min(1).max(10000).default(1), limit: z.coerce.number().int().min(1).max(100).default(25), status: z.string().max(20).optional() }),
};

const plainLines = (items) => items.map((i) => ({ id: String(i._id), productId: i.productId ? String(i.productId) : null, name: i.name, unit: i.unit || '', qty: i.qty, note: i.note || '', available: i.available ?? null, unitPrice: i.unitPrice ?? null, gstRate: i.gstRate ?? null, leadDays: i.leadDays ?? null, warrantyMonths: i.warrantyMonths ?? null, remark: i.remark || '' }));
/** The quote's total over what the vendor can supply. */
const quotedTotals = (items) => lineTotals(items.filter((i) => i.available > 0).map((i) => ({ qty: i.available, unitPrice: i.unitPrice || 0, gstRate: i.gstRate ?? 18 })));
/** A quote past its valid-until day can no longer be accepted (the vendor is asked again). */
const expired = (q) => q.status === 'quoted' && q.validUntil && q.validUntil < today();

/** Staff view: everything on the quote. */
function staffView(q, extra = {}) {
  return {
    id: String(q._id), number: q.number, vendorId: String(q.vendorId), vendorName: q.vendorSnapshot?.name || '', requestId: q.requestId ? String(q.requestId) : null,
    group: String(q.requestId || q.batchId || q._id),
    items: plainLines(q.items), neededBy: q.neededBy || null, note: q.note || '', status: q.status, expired: Boolean(expired(q)),
    terms: q.terms || null, creditDays: q.creditDays ?? null, validUntil: q.validUntil || null, deliveryDays: q.deliveryDays ?? null, vendorNote: q.vendorNote || '',
    totals: q.totals || null, quotedAt: q.quotedAt || null, quotedByName: q.quotedByName || '', revision: q.revision || 0, declineReason: q.declineReason || '',
    decidedAt: q.decidedAt || null, decidedByName: q.decidedByName || '', decisionNote: q.decisionNote || '', orderId: q.orderId ? String(q.orderId) : null,
    createdAt: q.createdAt, createdByName: q.createdByName || '', ...extra,
  };
}

// ------------------------------------------------------------------------------------------------
// Staff

/** Asks each vendor for a quote on the same lines. Returns the quotes, with whether each vendor could be told. */
export async function askQuotes(ctx, input) {
  let pr = null;
  let lines;
  if (input.requestId) {
    pr = await PurchaseRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(input.requestId) }).lean();
    if (!pr) throw ApiError.notFound('Purchase request not found');
    if (pr.status !== 'approved') throw ApiError.conflict(`${pr.number} is ${pr.status}; quotes are asked for approved requests`);
    lines = pr.items.map((i) => ({ productId: i.productId, name: i.name, unit: i.unit, qty: i.qty, note: i.note }));
  } else {
    const prods = await productsOf(ctx, input.items.map((i) => i.productId).filter(Boolean));
    lines = input.items.map((i) => {
      const p = i.productId ? prods.get(String(i.productId)) : null;
      return { productId: p?._id, name: p?.name || i.name, unit: p?.unit, qty: r3(i.qty), note: i.note };
    });
  }
  const vendorIds = [...new Set(input.vendorIds.map(String))];
  const vendors = [];
  // On hold or blocked: no new request for quotation goes to it (409 with the reason).
  for (const v of vendorIds) vendors.push(await vendorOf(ctx, v, { refuse: HELD }));
  if (pr) {
    const open = await VendorQuote.find({ tenantId: ctx.tenantId, requestId: pr._id, vendorId: { $in: vendors.map((v) => v._id) }, status: { $in: OPEN } }).select('vendorSnapshot').lean();
    if (open.length) throw ApiError.conflict(`${open.map((o) => o.vendorSnapshot?.name).join(', ')} already ${open.length === 1 ? 'has' : 'have'} this request open`);
  }
  const out = [];
  const batchId = new mongoose.Types.ObjectId();
  for (const v of vendors) {
    const { seq, number: num } = await number(ctx.tenantId, 'RFQ');
    const q = await VendorQuote.create({
      tenantId: ctx.tenantId, number: num, seq, vendorId: v._id, vendorSnapshot: { name: v.name }, requestId: pr?._id || null, batchId,
      items: lines, neededBy: input.neededBy || pr?.neededBy, note: input.note, createdBy: ctx.userId, createdByName: ctx.userName,
    });
    const told = await tellPartner(ctx.tenantId, { vendorId: v._id }, {
      type: 'portal.quote', title: `Request for quotation ${num}`,
      body: `${ctx.tenantName} asks your price for ${lines.length} item${lines.length === 1 ? '' : 's'}${q.neededBy ? `, needed by ${q.neededBy}` : ''}.`,
      link: `/portal/requests/${q._id}`,
    });
    await audit(ctx, 'purchase.quote.ask', { entity: 'VendorQuote', entityId: q._id, summary: `Asked ${v.name} for a quote (${num}${pr ? `, for ${pr.number}` : ''})` });
    out.push(staffView(q.toObject(), { told }));
  }
  changed(ctx.tenantId);
  return out;
}

/**
 * The vendors a request for quotation can go to: blocked ones are left out, one on hold is listed with
 * its reason (asking it is refused), and those that carry a brand of the products asked for come first,
 * marked with the brands they carry (spelt as the products spell them).
 */
export async function quoteVendors(ctx, q = {}) {
  let productIds = q.productIds || [];
  if (q.requestId) {
    const pr = await PurchaseRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(q.requestId) }).select('items.productId').lean();
    if (!pr) throw ApiError.notFound('Purchase request not found');
    productIds = pr.items.map((i) => i.productId).filter(Boolean);
  }
  const prods = productIds.length ? await Product.find({ tenantId: ctx.tenantId, _id: { $in: productIds.map((x) => assertId(String(x))) } }).select('brand').lean() : [];
  const brands = [...new Map(prods.map((x) => String(x.brand || '').trim()).filter(Boolean).map((b) => [b.toLowerCase(), b])).values()];
  const wanted = new Set(brands.map((b) => b.toLowerCase()));
  // The carriers are read first, so the cut at 500 never leaves one out for a vendor that does not carry them.
  const FIELDS = 'name company city state status statusReason active brands';
  const LIMIT = 500;
  const inUse = { tenantId: ctx.tenantId, active: true };
  const carriers = brands.length ? await Vendor.find({ ...inUse, brands: { $in: brands.map((b) => new RegExp(`^${escapeRegex(b)}$`, 'i')) } }).sort({ name: 1 }).limit(LIMIT).select(FIELDS).lean() : [];
  const rest = carriers.length < LIMIT ? await Vendor.find({ ...inUse, _id: { $nin: carriers.map((v) => v._id) } }).sort({ name: 1 }).limit(LIMIT - carriers.length).select(FIELDS).lean() : [];
  const list = [...carriers, ...rest];
  const vendors = list.map((v) => {
    const status = vendorStatus(v);
    return {
      id: String(v._id), name: v.name, company: v.company || '', city: v.city || '', state: v.state || '', status, statusReason: status === 'active' ? '' : v.statusReason || '',
      brands: v.brands || [], carries: (v.brands || []).filter((b) => wanted.has(b.toLowerCase())),
    };
  });
  // Carriers first (more of the brands first), then the rest; each group by name.
  vendors.sort((a, b) => b.carries.length - a.carries.length || a.name.localeCompare(b.name));
  return { brands, vendors };
}

export async function listQuotes(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId, ...(q.requestId ? { requestId: q.requestId } : {}), ...(q.vendorId ? { vendorId: q.vendorId } : {}), ...(q.status ? { status: q.status } : {}) };
  const rows = await VendorQuote.find(f).sort({ createdAt: -1 }).limit(200).lean();
  const reqIds = [...new Set(rows.filter((r) => r.requestId).map((r) => String(r.requestId)))];
  const reqs = reqIds.length ? await PurchaseRequest.find({ tenantId: ctx.tenantId, _id: { $in: reqIds } }).select('number').lean() : [];
  const numberOf = new Map(reqs.map((r) => [String(r._id), r.number]));
  // An order raised in another branch is not one this screen can open.
  const orderIds = rows.map((r) => r.orderId).filter(Boolean);
  const orders = new Set(orderIds.length ? (await PurchaseOrder.find({ tenantId: ctx.tenantId, _id: { $in: orderIds } }).select('_id').lean()).map((o) => String(o._id)) : []);
  return rows.map((r) => ({
    ...staffView(r, { requestNumber: r.requestId ? numberOf.get(String(r.requestId)) || null : null }),
    ...(r.orderId && !orders.has(String(r.orderId)) ? { orderId: null } : {}),
  }));
}

export async function getQuote(ctx, quoteId) {
  const q = await VendorQuote.findOne({ tenantId: ctx.tenantId, _id: assertId(quoteId) }).lean();
  if (!q) throw ApiError.notFound('Quote not found');
  const order = q.orderId ? await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: q.orderId }).select('number').lean() : null;
  return staffView(q, { orderNumber: order?.number || null });
}

/**
 * Accepts the vendor's quote: a purchase order is made from it (the vendor's quantities, prices and
 * terms) and sent to the vendor to confirm. The other open quotes for the same request are closed as
 * not chosen. Taken once: two accepts at once (of this quote, or of two quotes for one request)
 * cannot both make an order.
 */
export async function acceptQuote(ctx, quoteId, input) {
  const q = await VendorQuote.findOne({ tenantId: ctx.tenantId, _id: assertId(quoteId) }).lean();
  if (!q) throw ApiError.notFound('Quote not found');
  if (q.status !== 'quoted') throw ApiError.conflict(q.status === 'sent' ? 'The vendor has not quoted yet' : `This quote is already ${q.status.replace('_', ' ')}`);
  if (expired(q)) throw ApiError.conflict(`This quote was valid until ${q.validUntil}: ask the vendor again`);
  const lines = q.items.filter((i) => i.available > 0);
  if (!lines.length) throw ApiError.conflict('The vendor cannot supply any of these items');
  const claim = await VendorQuote.updateOne(
    { tenantId: ctx.tenantId, _id: q._id, status: 'quoted', revision: q.revision },
    { $set: { status: 'accepted', decidedAt: new Date(), decidedByName: ctx.userName } },
  );
  if (!claim.modifiedCount) throw ApiError.conflict('This quote changed a moment ago: open it again');
  let po;
  try {
    po = await createOrder(ctx, {
      vendorId: q.vendorId, requestIds: q.requestId ? [q.requestId] : [], quoteId: q._id,
      items: lines.map((i) => ({ productId: i.productId || undefined, name: i.productId ? undefined : i.name, qty: i.available, unitPrice: i.unitPrice || 0, gstRate: i.gstRate ?? 18, warrantyMonths: i.warrantyMonths ?? undefined })),
      terms: q.terms || 'credit', creditDays: q.terms === 'credit' ? q.creditDays ?? undefined : undefined,
      expectedAt: input.expectedAt || (q.deliveryDays != null ? addDays(today(), q.deliveryDays) : q.neededBy),
      notes: [`From quote ${q.number}`, input.notes].filter(Boolean).join('. '),
    });
  } catch (e) {
    // No order was made: the quote is open again.
    await VendorQuote.updateOne({ tenantId: ctx.tenantId, _id: q._id, status: 'accepted', orderId: null }, { $set: { status: 'quoted' }, $unset: { decidedAt: 1, decidedByName: 1 } });
    throw e;
  }
  await VendorQuote.updateOne({ tenantId: ctx.tenantId, _id: q._id }, { $set: { orderId: po.id } });
  const others = q.requestId ? await VendorQuote.find({ tenantId: ctx.tenantId, requestId: q.requestId, _id: { $ne: q._id }, status: { $in: OPEN } }).select('vendorId number').lean() : [];
  if (others.length) {
    await VendorQuote.updateMany({ tenantId: ctx.tenantId, _id: { $in: others.map((o) => o._id) }, status: { $in: OPEN } }, { $set: { status: 'not_chosen', decidedAt: new Date(), decidedByName: ctx.userName } });
    for (const o of others) {
      await tellPartner(ctx.tenantId, { vendorId: o.vendorId }, { type: 'portal.quote', title: `${o.number} closed`, body: `${ctx.tenantName} ordered these items elsewhere this time. Thank you for quoting.`, link: `/portal/requests/${o._id}` });
    }
  }
  await audit(ctx, 'purchase.quote.accept', { entity: 'VendorQuote', entityId: q._id, summary: `Accepted ${q.vendorSnapshot?.name}'s quote ${q.number}: order ${po.number}` });
  changed(ctx.tenantId);
  return getQuote(ctx, q._id);
}

/** Closes a quote: withdrawn before the vendor answered, or not accepted after. */
export async function closeQuote(ctx, quoteId, { note }) {
  const q = await VendorQuote.findOne({ tenantId: ctx.tenantId, _id: assertId(quoteId) }).lean();
  if (!q) throw ApiError.notFound('Quote not found');
  if (!OPEN.includes(q.status)) throw ApiError.conflict(`This quote is already ${q.status.replace('_', ' ')}`);
  const to = q.status === 'sent' ? 'cancelled' : 'rejected';
  const r = await VendorQuote.updateOne({ tenantId: ctx.tenantId, _id: q._id, status: q.status }, { $set: { status: to, decidedAt: new Date(), decidedByName: ctx.userName, decisionNote: note } });
  if (!r.modifiedCount) throw ApiError.conflict('This quote changed a moment ago: open it again');
  await tellPartner(ctx.tenantId, { vendorId: q.vendorId }, {
    type: 'portal.quote', title: `${q.number} ${to === 'cancelled' ? 'withdrawn' : 'not accepted'}`, body: `${ctx.tenantName}: ${note}`, link: `/portal/requests/${q._id}`,
  });
  await audit(ctx, 'purchase.quote.close', { entity: 'VendorQuote', entityId: q._id, summary: `${to === 'cancelled' ? 'Withdrew' : 'Did not accept'} ${q.vendorSnapshot?.name}'s quote ${q.number}: ${note}` });
  changed(ctx.tenantId);
  return getQuote(ctx, q._id);
}

/**
 * A purchase request the Super Admin raised with a vendor chosen goes straight to that vendor: it is
 * approved (they approve their own requests) and a request for quotation is sent.
 */
export async function sendRequestToVendor(ctx, pr) {
  if (!pr.vendorId) throw ApiError.badRequest('Choose the vendor to send it to');
  const decided = await decideRequest(ctx, pr._id, { approve: true, note: 'Sent to the vendor for a quote' });
  const [quote] = await askQuotes(ctx, { vendorIds: [String(pr.vendorId)], requestId: String(pr._id) });
  return { ...decided.toJSON(), quote };
}

// ------------------------------------------------------------------------------------------------
// The vendor's portal: its own requests only (the partner guard holds every query to its vendorId).

const vendorIdOf = (ctx) => ctx.partner.vendorId;

/** What the vendor sees: the lines asked for and its own answer; never the company's purchase request or who asked. */
function portalView(q, extra = {}) {
  return {
    id: String(q._id), number: q.number, date: q.createdAt, neededBy: q.neededBy || null, note: q.note || '', status: q.status, expired: Boolean(expired(q)),
    items: plainLines(q.items).map(({ productId: _p, ...l }) => l),
    terms: q.terms || null, creditDays: q.creditDays ?? null, validUntil: q.validUntil || null, deliveryDays: q.deliveryDays ?? null, vendorNote: q.vendorNote || '',
    totals: q.totals || null, quotedAt: q.quotedAt || null, quotedByName: q.quotedByName || '', revision: q.revision || 0, declineReason: q.declineReason || '',
    decidedAt: q.decidedAt || null, decisionNote: q.decisionNote || '', orderId: q.orderId ? String(q.orderId) : null, ...extra,
  };
}

async function ownQuote(ctx, quoteId) {
  const q = await VendorQuote.findOne({ tenantId: ctx.tenantId, _id: assertId(quoteId), vendorId: vendorIdOf(ctx) }).lean();
  if (!q) throw ApiError.notFound('Request not found');
  return q;
}

export async function vendorQuotes(ctx, q) {
  const f = { tenantId: ctx.tenantId, vendorId: vendorIdOf(ctx), ...(q.status ? { status: q.status } : {}) };
  const skip = (q.page - 1) * q.limit;
  const [rows, total] = await Promise.all([VendorQuote.find(f).sort({ createdAt: -1 }).skip(skip).limit(q.limit).lean(), VendorQuote.countDocuments(f)]);
  return {
    items: rows.map((r) => ({ id: String(r._id), number: r.number, date: r.createdAt, neededBy: r.neededBy || null, status: r.status, expired: Boolean(expired(r)), lines: r.items.length, total: r.totals?.grandTotal ?? null, validUntil: r.validUntil || null })),
    total, page: q.page, limit: q.limit,
  };
}

export async function vendorQuote(ctx, quoteId) {
  const q = await ownQuote(ctx, quoteId);
  const order = q.orderId ? await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: q.orderId, vendorId: vendorIdOf(ctx) }).select('number').lean() : null;
  return portalView(q, { orderNumber: order?.number || null });
}

/** The vendor's quote (or a revised one): every line answered, until the company decides. */
export async function answerQuote(ctx, quoteId, input) {
  const q = await ownQuote(ctx, quoteId);
  if (!OPEN.includes(q.status)) throw ApiError.conflict(q.status === 'declined' ? 'You declined this request' : `This request is ${q.status.replace('_', ' ')}`);
  const byId = new Map(input.items.map((i) => [String(i.lineId), i]));
  if (byId.size !== input.items.length || q.items.some((l) => !byId.has(String(l._id))) || byId.size !== q.items.length) throw ApiError.badRequest('Answer every line of the request once');
  const items = q.items.map((l) => {
    const a = byId.get(String(l._id));
    if (a.available > l.qty) throw ApiError.badRequest(`${l.name}: you can quote up to the ${l.qty} asked for`, { fieldErrors: { [`items.${l._id}.available`]: 'Not more than asked' } });
    if (a.available > 0 && a.unitPrice == null) throw ApiError.badRequest(`${l.name}: enter your price`, { fieldErrors: { [`items.${l._id}.unitPrice`]: 'Enter your price' } });
    return { ...l, available: r3(a.available), unitPrice: a.available > 0 ? a.unitPrice : a.unitPrice ?? undefined, gstRate: a.gstRate ?? 18, leadDays: a.leadDays, warrantyMonths: a.warrantyMonths, remark: a.remark };
  });
  if (!items.some((i) => i.available > 0)) throw ApiError.badRequest('You can supply none of it: decline the request instead');
  if (input.validUntil && input.validUntil < today()) throw ApiError.badRequest('Valid until cannot be in the past', { fieldErrors: { validUntil: 'Today or later' } });
  const totals = quotedTotals(items);
  const r = await VendorQuote.updateOne(
    { tenantId: ctx.tenantId, _id: q._id, vendorId: vendorIdOf(ctx), status: { $in: OPEN }, revision: q.revision || 0 },
    {
      $set: {
        items, totals, terms: input.terms, creditDays: input.terms === 'credit' ? input.creditDays ?? 0 : 0, validUntil: input.validUntil, deliveryDays: input.deliveryDays,
        vendorNote: input.note, status: 'quoted', quotedAt: new Date(), quotedByName: ctx.userName,
      },
      $inc: { revision: 1 },
    },
  );
  if (!r.modifiedCount) throw ApiError.conflict('This request changed a moment ago: open it again');
  const again = q.status === 'quoted';
  await audit(ctx, 'portal.quote.answer', { entity: 'VendorQuote', entityId: q._id, summary: `${ctx.partner.name} ${again ? 'revised' : 'sent'} quote ${q.number}: ${rs(totals.grandTotal)}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  await tellStaff(ctx.tenantId, 'purchases.view', {
    type: 'purchase.quote', title: `${ctx.partner.name} ${again ? 'revised its' : 'sent a'} quote: ${q.number}`,
    body: `${rs(totals.grandTotal)} for ${items.filter((i) => i.available > 0).length} of ${items.length} item${items.length === 1 ? '' : 's'}${input.deliveryDays != null ? `, delivery in ${input.deliveryDays} days` : ''}.`,
    link: `/billing?tab=buying&view=quotes&rfq=${q._id}`,
    ...(await quoteBranch(ctx, q)),
  });
  return vendorQuote(ctx, q._id);
}

/**
 * The branch of the purchase request a quote answers, as a notice field: the buyers of another branch are not told of a quote for a request
 * they cannot open. A quote asked without a request belongs to no branch: every buyer may hear of it. The request is the company's record,
 * out of the partner's reach, so it is read as the company.
 */
async function quoteBranch(ctx, q) {
  if (!q.requestId) return {};
  const pr = await asCompany(() => PurchaseRequest.findOne({ tenantId: ctx.tenantId, _id: q.requestId }).select('branchId').lean());
  return pr?.branchId ? { branchId: pr.branchId } : {};
}

/** The vendor cannot supply: the request is closed on its side with its reason. */
export async function declineQuote(ctx, quoteId, { reason }) {
  const q = await ownQuote(ctx, quoteId);
  if (!OPEN.includes(q.status)) throw ApiError.conflict(`This request is ${q.status.replace('_', ' ')}`);
  const r = await VendorQuote.updateOne({ tenantId: ctx.tenantId, _id: q._id, vendorId: vendorIdOf(ctx), status: { $in: OPEN } }, { $set: { status: 'declined', declineReason: reason } });
  if (!r.modifiedCount) throw ApiError.conflict('This request changed a moment ago: open it again');
  await audit(ctx, 'portal.quote.decline', { entity: 'VendorQuote', entityId: q._id, summary: `${ctx.partner.name} declined request ${q.number}: ${reason}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  await tellStaff(ctx.tenantId, 'purchases.view', { type: 'purchase.quote', title: `${ctx.partner.name} cannot quote ${q.number}`, body: `Reason: ${reason}.`, link: `/billing?tab=buying&view=quotes&rfq=${q._id}`, ...(await quoteBranch(ctx, q)) });
  return vendorQuote(ctx, q._id);
}

/** Requests waiting for this vendor's answer (its overview). */
export const quotesWaiting = (ctx) => VendorQuote.countDocuments({ tenantId: ctx.tenantId, vendorId: vendorIdOf(ctx), status: 'sent' });

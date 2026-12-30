import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { TradePartner, TradeLink } from '../partners/model.js';
import { me, partnerNames } from '../partners/common.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { localDate } from '../../services/helpers.js';
import { escapeRegex, parsePaging } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { PriceList } from './model.js';
import { quoteLines } from './engine.js';

/**
 * Partner prices (docs/CHANNEL_NETWORK_PLAN.md H1): the company's price lists (staff, pricing.view to
 * see, pricing.manage to change) and each distributor's own lists for its dealers (its portal; staff
 * see them and do not change them).
 */

const oid = (id) => new mongoose.Types.ObjectId(String(id));
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'pricing' });

/** on (in use), scheduled (a campaign not started), ended (a campaign over), off (switched off). */
export function stateOf(l, day = localDate()) {
  if (!l.active) return 'off';
  if (l.kind === 'campaign') {
    if (l.from && l.from > day) return 'scheduled';
    if (l.to && l.to < day) return 'ended';
  }
  return 'on';
}
const STATE_FILTER = (day) => ({
  on: { active: true, $or: [{ kind: 'standard' }, { from: { $lte: day }, to: { $gte: day } }] },
  scheduled: { active: true, kind: 'campaign', from: { $gt: day } },
  ended: { active: true, kind: 'campaign', to: { $lt: day } },
  off: { active: false },
});

const lineView = (l) => ({
  target: l.target, productId: l.productId ? String(l.productId) : null, name: l.name || null, brand: l.brand || null, category: l.category || null,
  price: l.price ?? null, discountPct: l.discountPct ?? null, slabs: (l.slabs || []).map((s) => ({ minQty: s.minQty, price: s.price ?? null, discountPct: s.discountPct ?? null })),
});
function listView(l, names, { lines = true } = {}) {
  const nameOf = (id) => (id ? { id: String(id), name: names.get(String(id))?.name || '—' } : null);
  return {
    id: String(l._id), name: l.name, owner: nameOf(l.ownerId), audience: l.audience, partner: nameOf(l.partnerId),
    kind: l.kind, from: l.from || null, to: l.to || null, active: l.active, state: stateOf(l), note: l.note || '',
    lineCount: (l.lines || []).length, ...(lines ? { lines: (l.lines || []).map(lineView) } : {}),
    createdByName: l.createdByName || null, updatedByName: l.updatedByName || null, updatedAt: l.updatedAt,
  };
}
async function namesFor(ctx, lists) {
  const ids = lists.flatMap((l) => [l.ownerId, l.partnerId]).filter(Boolean).map(String);
  return ids.length ? partnerNames(ctx.tenantId, [...new Set(ids)]) : new Map();
}

/** The whole list as it would be saved: the people it is for, the dates, and every line's product. */
async function checked(ctx, ownerId, v) {
  if (v.audience === 'partner') {
    if (!v.partnerId) throw new ApiError(422, 'VALIDATION', 'Pick the partner', { fieldErrors: { partnerId: ['Pick the partner'] } });
    if (ownerId) {
      // A distributor's list for one dealer: one of its own.
      const link = await asCompany(() => TradeLink.exists({ tenantId: ctx.tenantId, distributorId: oid(ownerId), dealerId: oid(v.partnerId), active: true }));
      if (!link) throw ApiError.badRequest('This dealer is not one of yours');
    } else {
      const p = await TradePartner.exists({ tenantId: ctx.tenantId, _id: assertId(v.partnerId), kind: { $in: ['distributor', 'dealer'] } });
      if (!p) throw ApiError.badRequest('Pick a distributor or a dealer');
    }
  } else v.partnerId = null;
  if (ownerId && v.audience === 'distributors') throw ApiError.badRequest('A distributor’s prices are for its dealers');
  if (v.kind === 'campaign') {
    if (!v.from || !v.to) throw new ApiError(422, 'VALIDATION', 'A campaign has a first and a last day', { fieldErrors: { from: ['Pick the first day'], to: ['Pick the last day'] } });
    if (v.from > v.to) throw new ApiError(422, 'VALIDATION', 'The last day is before the first', { fieldErrors: { to: ['The last day is before the first'] } });
  } else { v.from = null; v.to = null; }
  const keyOf = (l) => (l.target === 'product' ? `p:${l.productId}` : `${l.target}:${String(l[l.target]).trim().toLowerCase()}`);
  const seen = new Set();
  for (const l of v.lines || []) {
    const k = keyOf(l);
    if (seen.has(k)) throw ApiError.badRequest(`${l.target === 'product' ? 'A product' : `The ${l.target} ${l[l.target]}`} is on the list twice`);
    seen.add(k);
    const mins = (l.slabs || []).map((s) => s.minQty);
    if (new Set(mins).size !== mins.length) throw ApiError.badRequest('Two slabs start at the same quantity');
    l.slabs = [...(l.slabs || [])].sort((a, b) => a.minQty - b.minQty);
  }
  const ids = (v.lines || []).filter((l) => l.target === 'product').map((l) => l.productId);
  const products = ids.length ? await asCompany(() => Product.find({ tenantId: ctx.tenantId, _id: { $in: ids.map(oid) } }).select('name').lean()) : [];
  const byId = new Map(products.map((p) => [String(p._id), p]));
  for (const l of v.lines || []) {
    if (l.target !== 'product') { l.productId = null; continue; }
    const p = byId.get(String(l.productId));
    if (!p) throw ApiError.badRequest('One of the products was not found');
    l.name = p.name;
  }
  return v;
}

const plainOf = (l) => ({
  name: l.name, audience: l.audience, partnerId: l.partnerId ? String(l.partnerId) : null, kind: l.kind, from: l.from, to: l.to,
  active: l.active, note: l.note, lines: (l.lines || []).map((x) => ({ ...lineView(x), slabs: lineView(x).slabs.map((s) => ({ minQty: s.minQty, ...(s.price != null ? { price: s.price } : { discountPct: s.discountPct }) })) })),
});
const summaryOf = (l) => `${l.name} (${l.kind === 'campaign' ? `campaign ${l.from} to ${l.to}` : 'standard'}, ${(l.lines || []).length} line${(l.lines || []).length === 1 ? '' : 's'})`;

// ------------------------------------------------------------------------------------------------ staff

export async function listLists(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId };
  if (q.owner === 'company') f.ownerId = null;
  else if (q.owner === 'network') f.ownerId = { $ne: null };
  else if (q.owner) f.ownerId = assertId(q.owner);
  if (q.audience) f.audience = q.audience;
  if (q.kind) f.kind = q.kind;
  if (q.partnerId) f.partnerId = assertId(q.partnerId);
  if (q.q) f.name = { $regex: escapeRegex(q.q), $options: 'i' };
  if (q.state) Object.assign(f, STATE_FILTER(localDate())[q.state]);
  const paging = parsePaging(q);
  const [rows, total] = await Promise.all([
    PriceList.find(f).sort({ ownerId: 1, active: -1, updatedAt: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    PriceList.countDocuments(f),
  ]);
  const names = await namesFor(ctx, rows);
  return { items: rows.map((l) => listView(l, names, { lines: false })), total, page: paging.page, limit: paging.limit };
}

async function staffList(ctx, id) {
  const l = await PriceList.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!l) throw ApiError.notFound('Price list not found');
  return l;
}

export async function getList(ctx, id) {
  const l = await staffList(ctx, id);
  return listView(l.toObject(), await namesFor(ctx, [l]));
}

export async function createList(ctx, input) {
  const v = await checked(ctx, null, { kind: 'standard', active: true, lines: [], ...input });
  const l = await PriceList.create({ tenantId: ctx.tenantId, ownerId: null, ...v, createdBy: ctx.userId, createdByName: ctx.userName, updatedByName: ctx.userName });
  await audit(ctx, 'pricing.list_create', { entity: 'PriceList', entityId: l._id, summary: `Added the price list ${summaryOf(l)}` });
  changed(ctx);
  return getList(ctx, l._id);
}

function companyOnly(l) {
  if (l.ownerId) throw ApiError.forbidden('A distributor keeps its own dealer prices: it changes them in its portal');
}

export async function updateList(ctx, id, input) {
  const l = await staffList(ctx, id);
  companyOnly(l);
  const v = await checked(ctx, null, { ...plainOf(l), ...input });
  l.set({ ...v, updatedByName: ctx.userName });
  await l.save();
  await audit(ctx, 'pricing.list_update', { entity: 'PriceList', entityId: l._id, summary: `Changed the price list ${summaryOf(l)}` });
  changed(ctx);
  return getList(ctx, l._id);
}

export async function deleteList(ctx, id) {
  const l = await staffList(ctx, id);
  companyOnly(l);
  await PriceList.deleteOne({ tenantId: ctx.tenantId, _id: l._id });
  await audit(ctx, 'pricing.list_delete', { entity: 'PriceList', entityId: l._id, summary: `Deleted the price list ${l.name} (sales already made keep their prices)` });
  changed(ctx);
  return { deleted: true };
}

/** The distributors and dealers a list can be for, or a price checked for (the page's pickers). */
export async function partnerChoices(ctx) {
  const rows = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: ['distributor', 'dealer'] } }).sort({ kind: 1, name: 1 }).select('name kind code status').limit(2000).lean();
  return { items: rows.map((p) => ({ id: String(p._id), name: p.name, kind: p.kind, code: p.code || '', status: p.status })) };
}

/** The buyer, and the seller when it is a distributor: the dealer must be its own. */
async function parties(ctx, sellerId, buyerId) {
  const buyer = await asCompany(() => TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(buyerId), kind: { $in: ['distributor', 'dealer'] } }).select('name kind').lean());
  if (!buyer) throw ApiError.notFound('Partner not found');
  if (sellerId) {
    if (buyer.kind !== 'dealer') throw ApiError.badRequest('A distributor sells to its dealers');
    const link = await asCompany(() => TradeLink.exists({ tenantId: ctx.tenantId, distributorId: oid(sellerId), dealerId: buyer._id, active: true }));
    if (!link) throw ApiError.badRequest('This dealer is not one of the distributor’s');
  }
  return { id: String(buyer._id), kind: buyer.kind, name: buyer.name };
}

/** The price each line gets from the company (or, to check one, a distributor) for a buyer. */
export async function quote(ctx, { sellerId, buyerId, lines }) {
  if (sellerId) {
    const s = await TradePartner.exists({ tenantId: ctx.tenantId, _id: assertId(sellerId), kind: 'distributor' });
    if (!s) throw ApiError.badRequest('Pick a distributor');
  }
  const buyer = await parties(ctx, sellerId || null, buyerId);
  return { buyer: { id: buyer.id, name: buyer.name, kind: buyer.kind }, lines: await quoteLines(ctx.tenantId, { sellerId: sellerId || null, buyer, lines }) };
}

// ------------------------------------------------------------------------------------------------ portal (distributor)

async function ownList(ctx, id) {
  const p = me(ctx, 'distributor');
  const l = await PriceList.findOne({ tenantId: ctx.tenantId, _id: assertId(id), ownerId: p.id });
  if (!l) throw ApiError.notFound('Price list not found');
  return l;
}

export async function portalLists(ctx, q = {}) {
  const p = me(ctx, 'distributor');
  const f = { tenantId: ctx.tenantId, ownerId: p.id };
  if (q.state) Object.assign(f, STATE_FILTER(localDate())[q.state]);
  const rows = await PriceList.find(f).sort({ active: -1, updatedAt: -1 }).limit(200).lean();
  const names = await namesFor(ctx, rows);
  return { items: rows.map((l) => listView(l, names, { lines: false })) };
}

export async function portalGetList(ctx, id) {
  const l = await ownList(ctx, id);
  return listView(l.toObject(), await namesFor(ctx, [l]));
}

export async function portalCreateList(ctx, input) {
  const p = me(ctx, 'distributor');
  const v = await checked(ctx, p.id, { kind: 'standard', active: true, lines: [], ...input });
  const l = await PriceList.create({ tenantId: ctx.tenantId, ownerId: p.id, ...v, createdBy: ctx.userId, createdByName: ctx.userName, updatedByName: ctx.userName });
  await audit(ctx, 'pricing.list_create', { entity: 'PriceList', entityId: l._id, summary: `${p.name} added its dealer price list ${summaryOf(l)}` });
  changed(ctx);
  return portalGetList(ctx, l._id);
}

export async function portalUpdateList(ctx, id, input) {
  const p = me(ctx, 'distributor');
  const l = await ownList(ctx, id);
  const v = await checked(ctx, p.id, { ...plainOf(l), ...input });
  l.set({ ...v, updatedByName: ctx.userName });
  await l.save();
  await audit(ctx, 'pricing.list_update', { entity: 'PriceList', entityId: l._id, summary: `${p.name} changed its dealer price list ${summaryOf(l)}` });
  changed(ctx);
  return portalGetList(ctx, l._id);
}

export async function portalDeleteList(ctx, id) {
  const p = me(ctx, 'distributor');
  const l = await ownList(ctx, id);
  await PriceList.deleteOne({ tenantId: ctx.tenantId, _id: l._id, ownerId: p.id });
  await audit(ctx, 'pricing.list_delete', { entity: 'PriceList', entityId: l._id, summary: `${p.name} deleted its dealer price list ${l.name}` });
  changed(ctx);
  return { deleted: true };
}

/** A distributor's price for its dealer, line by line (its sale form fills the rates from it). */
export async function portalQuote(ctx, { buyerId, lines }) {
  const p = me(ctx, 'distributor');
  const buyer = await parties(ctx, p.id, buyerId);
  return { buyer: { id: buyer.id, name: buyer.name, kind: buyer.kind }, lines: await quoteLines(ctx.tenantId, { sellerId: p.id, buyer, lines }) };
}

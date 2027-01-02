import mongoose from 'mongoose';
import { Customer, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { escapeRegex } from '../../utils/query.js';
import { RetailSale, ReturnNote, TradeLink, TradePartner, TradeTransfer } from '../partners/model.js';
import { CREDITED, creditedLines } from '../partners/downstream.js';
import { RewardCampaign, STAGES } from './model.js';
import { campaignFor, cancelledInvoices, dayOf, settingsOf } from './engine.js';
import { qualifyingOf, tierOf } from './tiers.js';
import { purchasesOf } from './tier-watch.js';

/**
 * Who a reward campaign reaches (docs/CHANNEL_NETWORK_PLAN.md phase F, section 8 of the brief). `who` picks the partners as
 * before; `filters` narrow them by the state and city of the partner's customer record, its membership tier, what it bought or
 * sold (rupees before GST in the last N days) and the products or brands it bought. Every filter given must match; inside one
 * list any entry matches. An empty field narrows nothing.
 *
 * `audienceOf` is the ONE function behind the "This reaches N partners" preview and the campaign itself. A campaign with filters is
 * given its partners once, on the day it starts (`fixAudiences`), and keeps that list: the people told are the people it pays.
 * A campaign without filters stays as it was: whoever `who` says, at the moment of each sale.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const same = (a, b) => a != null && b != null && String(a) === String(b);
const lc = (s) => String(s || '').trim().toLowerCase();
const DAY = 86400_000;
const SALE_STATES = ['dispatched', 'received'];
export const DEFAULT_DAYS = { bought: 90, sold: 90, product: 365 };

export function hasFilters(c) {
  const f = c?.filters;
  return Boolean(f && (f.states?.length || f.cities?.length || f.tiers?.length || f.boughtMin || f.soldMin || f.productIds?.length || f.brands?.length));
}

/** The filters as stored: only what narrows something, each history filter with its number of days; undefined when nothing is set. */
export function cleanFilters(f) {
  if (!f) return undefined;
  const list = (a) => [...new Set((a || []).map((x) => String(x).trim()).filter(Boolean))];
  const out = {};
  for (const k of ['states', 'cities', 'tiers', 'productIds', 'brands']) {
    const v = list(f[k]);
    if (v.length) out[k] = v;
  }
  if (f.boughtMin) Object.assign(out, { boughtMin: f.boughtMin, boughtDays: f.boughtDays || DEFAULT_DAYS.bought });
  if (f.soldMin) Object.assign(out, { soldMin: f.soldMin, soldDays: f.soldDays || DEFAULT_DAYS.sold });
  if (out.productIds || out.brands) out.productDays = f.productDays || DEFAULT_DAYS.product;
  return Object.keys(out).length ? out : undefined;
}

/** The tiers and products a filter names must be the company's. */
export async function checkFilters(ctx, f) {
  if (!f) return;
  if (f.tiers?.length) {
    const s = await settingsOf(ctx.tenantId);
    if (f.tiers.some((k) => !s.tiers.some((t) => t.key === k))) throw ApiError.badRequest('Choose the tiers from your list');
  }
  if (f.productIds?.length) {
    const n = await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: f.productIds } }).setOptions({ allBranches: true });
    if (n !== new Set(f.productIds.map(String)).size) throw ApiError.badRequest('One of the products was not found');
  }
}

/** Whether the campaign's fixed list holds this partner (a campaign without filters has no list: everyone `who` says). */
export const reachedBy = (c, partnerId) => !hasFilters(c) || (c.reached || []).some((id) => same(id, partnerId));

/** A campaign's audience for a buyer at a stage (`distributorId`: a dealer's distributor now): `who`, then the fixed list. */
export const reaches = (c, partnerId, stage, distributorId) => campaignFor(c, partnerId, stage, distributorId) && reachedBy(c, partnerId);

// ------------------------------------------------------------------ the filters

async function byPlace(ctx, f, list) {
  const ids = list.map((p) => p.customerId).filter(Boolean);
  const rows = ids.length ? await Customer.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).setOptions({ allBranches: true }).select('state city').lean() : [];
  const of = new Map(rows.map((c) => [String(c._id), c]));
  const states = new Set((f.states || []).map(lc));
  const cities = new Set((f.cities || []).map(lc));
  return list.filter((p) => {
    const c = of.get(String(p.customerId)) || {};
    return (!states.size || states.has(lc(c.state))) && (!cities.size || cities.has(lc(c.city)));
  });
}

async function byTier(ctx, f, list, now) {
  const s = await settingsOf(ctx.tenantId);
  const q = await qualifyingOf(ctx.tenantId, s, list.map((p) => p._id), now);
  return list.filter((p) => f.tiers.includes(tierOf(s, q.get(String(p._id)) || 0, p.kind).tier.key));
}

/** What each partner sold since `since` (paise before GST): a distributor's sales to dealers, less what came back, and every retail bill. */
async function soldSince(ctx, since) {
  const t = oid(ctx.tenantId);
  const gross = { $round: [{ $multiply: [{ $ifNull: ['$lines.qty', 0] }, { $ifNull: ['$lines.rate', 0] }] }, 0] };
  const net = { $let: { vars: { g: gross }, in: { $subtract: ['$$g', { $round: [{ $divide: [{ $multiply: ['$$g', { $ifNull: ['$lines.discountPct', 0] }] }, 100] }, 0] }] } } };
  const [sales, back, retail] = await Promise.all([
    TradeTransfer.aggregate([
      { $match: { tenantId: t, sellerId: { $ne: null }, state: { $in: SALE_STATES }, date: { $gte: since } } },
      { $unwind: '$lines' },
      { $group: { _id: '$sellerId', v: { $sum: { $ifNull: ['$lines.taxable', 0] } } } },
    ]),
    // Accepted returns and credited shortages on those sales, at the sale line's price before GST.
    ReturnNote.aggregate([
      { $match: { tenantId: t, sellerId: { $ne: null }, ...CREDITED, createdAt: { $gte: since } } },
      { $lookup: { from: TradeTransfer.collection.name, let: { sale: '$transferId' }, pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$sale'] }, state: { $in: SALE_STATES }, date: { $gte: since } } }, { $project: { _id: 1 } }], as: 'sale' } },
      { $match: { 'sale.0': { $exists: true } } },
      ...creditedLines,
      { $unwind: '$lines' },
      { $group: { _id: '$sellerId', v: { $sum: net } } },
    ]),
    RetailSale.aggregate([
      { $match: { tenantId: t, date: { $gte: since } } },
      { $group: { _id: '$dealerId', v: { $sum: { $ifNull: ['$totals.taxable', 0] } } } },
    ]),
  ]);
  const out = new Map();
  const add = (id, v) => out.set(String(id), (out.get(String(id)) || 0) + v);
  for (const r of sales) add(r._id, r.v);
  for (const r of back) add(r._id, -r.v);
  for (const r of retail) add(r._id, r.v);
  return out;
}

/** The partners of `list` that received any of the products (or products of the brands) in the last `productDays` days. */
async function byProducts(ctx, f, list, now) {
  const ids = new Set((f.productIds || []).map(String));
  if (f.brands?.length) {
    const rows = await Product.find({ tenantId: ctx.tenantId, brand: { $in: f.brands.map((b) => new RegExp(`^\\s*${escapeRegex(b.trim())}\\s*$`, 'i')) } }).setOptions({ allBranches: true }).select('_id').lean();
    for (const r of rows) ids.add(String(r._id));
  }
  if (!ids.size) return [];
  const where = {
    tenantId: ctx.tenantId, buyerId: { $in: list.map((p) => p._id) }, state: { $in: SALE_STATES },
    date: { $gte: new Date(now.getTime() - (f.productDays || DEFAULT_DAYS.product) * DAY) }, 'lines.productId': { $in: [...ids].map(oid) },
  };
  // A company sale whose invoice was cancelled delivered nothing.
  const dead = await cancelledInvoices(ctx.tenantId, await TradeTransfer.distinct('invoiceId', { ...where, sellerId: null }));
  const bought = await TradeTransfer.distinct('buyerId', { ...where, invoiceId: { $nin: dead } });
  const got = new Set(bought.map(String));
  return list.filter((p) => got.has(String(p._id)));
}

/**
 * The active distributors and dealers a campaign (or a draft of one: who, partnerId, partnerIds, filters) reaches as things stand
 * at `now`: [{ _id, name, kind, customerId }], by name.
 */
export async function audienceOf(ctx, spec, { now = new Date() } = {}) {
  return asCompany(async () => {
    const [partners, links] = await Promise.all([
      TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: STAGES }, status: 'active' }).select('name kind customerId').sort({ name: 1, _id: 1 }).lean(),
      TradeLink.find({ tenantId: ctx.tenantId, active: true }).select('dealerId distributorId').lean(),
    ]);
    const distOf = new Map(links.map((l) => [String(l.dealerId), l.distributorId]));
    let list = partners.filter((p) => campaignFor(spec, p._id, p.kind, distOf.get(String(p._id))));
    if (!hasFilters(spec)) return list;
    const f = spec.filters;
    if (list.length && (f.states?.length || f.cities?.length)) list = await byPlace(ctx, f, list);
    if (list.length && f.tiers?.length) list = await byTier(ctx, f, list, now);
    if (list.length && f.boughtMin) {
      const got = await purchasesOf(ctx, new Date(now.getTime() - (f.boughtDays || DEFAULT_DAYS.bought) * DAY));
      list = list.filter((p) => (got.get(String(p._id)) || 0) >= f.boughtMin);
    }
    if (list.length && f.soldMin) {
      const sold = await soldSince(ctx, new Date(now.getTime() - (f.soldDays || DEFAULT_DAYS.sold) * DAY));
      list = list.filter((p) => (sold.get(String(p._id)) || 0) >= f.soldMin);
    }
    if (list.length && (f.productIds?.length || f.brands?.length)) list = await byProducts(ctx, f, list, now);
    return list;
  });
}

/**
 * Gives every filtered campaign that has started its list of partners, once (the first of several callers wins), and returns the
 * campaigns with it. Others come back as they are. Called by the job, by each sale's points and by the partner's page.
 */
export async function fixAudiences(ctx, campaigns, { now = new Date() } = {}) {
  const day = dayOf(now);
  const out = [];
  for (const c of campaigns) {
    if (c.reachedAt || c.stoppedAt || c.from > day || !hasFilters(c)) {
      out.push(c);
      continue;
    }
    const people = await audienceOf(ctx, c, { now });
    const won = await asCompany(() => RewardCampaign.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: c._id, reachedAt: null },
      { $set: { reached: people.map((p) => p._id), reachedAt: now } },
      { new: true },
    ).lean());
    out.push(won || (await asCompany(() => RewardCampaign.findOne({ tenantId: ctx.tenantId, _id: c._id }).lean())) || c);
  }
  return out;
}

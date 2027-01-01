import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { TradeLink, TradePartner, TradeTransfer } from '../partners/model.js';
import { buildLines, me, partnerNames } from '../partners/common.js';
import { rs } from '../partners/notices.js';
import { RewardCoupon, RewardCouponCount, RewardCouponUse } from './model.js';
import { dayOf, qualifyingOf, settingsOf, tierOf } from './engine.js';

/**
 * Partner Rewards coupons (docs/CHANNEL_NETWORK_PLAN.md phase F3). A coupon lowers the value before
 * GST of the lines it applies to, so GST is charged on the lower value; for the company's sales the
 * discount is on its invoice lines. One coupon a sale. Its use is counted in the sale's own
 * transaction, within its limits, and given back when the sale is cancelled.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const same = (a, b) => a != null && b != null && String(a) === String(b);
const lc = (s) => String(s || '').trim().toLowerCase();
const norm = (code) => String(code || '').trim().toUpperCase();
const pageOf = (q) => ({ page: q.page || 1, limit: q.limit || 25, skip: ((q.page || 1) - 1) * (q.limit || 25) });
const sum = (a) => a.reduce((x, y) => x + y, 0);

const stateOf = (c, day = dayOf()) => (c.stoppedAt ? 'stopped' : day < c.from ? 'upcoming' : day > c.to ? 'ended' : c.limitTotal && c.used >= c.limitTotal ? 'used_up' : 'active');

/** The coupon's offer, in words: "10% off (at most ₹500)", "₹300 off", "1 × Cable roll free". */
export function offerText(c, freeName) {
  if (c.kind === 'percent') return `${c.percent}% off${c.maxDiscount ? ` (at most ${rs(c.maxDiscount)})` : ''}`;
  if (c.kind === 'amount') return `${rs(c.amount)} off`;
  return `${c.freeQty} × ${freeName || 'a product'} free${c.maxDiscount ? ` (at most ${rs(c.maxDiscount)})` : ''}`;
}
const scopeWords = (c, names) => (c.scope === 'all' ? 'any product' : c.scope === 'product' ? (c.productIds || []).map((p) => names.get(String(p)) || '—').join(', ') : `${c.scope} ${(c.values || []).join(', ')}`);

async function productNames(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await asCompany(() => Product.find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name').lean());
  return new Map(rows.map((p) => [String(p._id), p.name]));
}

// ------------------------------------------------------------------ staff: the coupons

async function couponViews(ctx, rows) {
  const ids = rows.map((c) => c._id);
  const [names, partners, uses] = await Promise.all([
    productNames(ctx, rows.flatMap((c) => [...(c.productIds || []), c.freeProductId])),
    partnerNames(ctx.tenantId, rows.flatMap((c) => [c.partnerId, ...(c.partnerIds || []), ...(c.agreed || []).map((a) => a.partnerId)])),
    ids.length ? RewardCouponUse.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), couponId: { $in: ids }, state: 'used' } },
      { $group: { _id: '$couponId', discount: { $sum: '$discount' }, partners: { $addToSet: '$partnerId' } } },
    ]) : [],
  ]);
  const by = new Map(uses.map((u) => [String(u._id), u]));
  const pn = (x) => ({ id: String(x), name: partners.get(String(x))?.name || '—' });
  return rows.map((c) => ({
    id: String(c._id), code: c.code, name: c.name, description: c.description || '', kind: c.kind,
    percent: c.percent || null, amount: c.amount || null, freeProduct: c.freeProductId ? { id: String(c.freeProductId), name: names.get(String(c.freeProductId)) || '—' } : null, freeQty: c.freeQty || null,
    maxDiscount: c.maxDiscount || null, minValue: c.minValue || 0, minQty: c.minQty || 1, firstOnly: Boolean(c.firstOnly),
    scope: c.scope, values: c.values || [], products: (c.productIds || []).map((p) => ({ id: String(p), name: names.get(String(p)) || '—' })),
    who: c.who, partner: c.partnerId ? pn(c.partnerId) : null, partners: (c.partnerIds || []).map(pn), minTier: c.minTier || null,
    where: c.where, agreed: (c.agreed || []).map((a) => ({ ...pn(a.partnerId), at: a.at })),
    from: c.from, to: c.to, limitTotal: c.limitTotal || null, limitPerPartner: c.limitPerPartner || null, used: c.used || 0,
    state: stateOf(c), stoppedAt: c.stoppedAt || null, stoppedByName: c.stoppedByName || '', createdAt: c.createdAt, createdByName: c.createdByName || '',
    offer: offerText(c, names.get(String(c.freeProductId))),
    given: { discount: by.get(String(c._id))?.discount || 0, partners: by.get(String(c._id))?.partners?.length || 0 },
  }));
}

export async function listCoupons(ctx, q) {
  const day = dayOf();
  const f = { tenantId: ctx.tenantId };
  if (q.state === 'active') Object.assign(f, { stoppedAt: null, from: { $lte: day }, to: { $gte: day } });
  else if (q.state === 'upcoming') Object.assign(f, { stoppedAt: null, from: { $gt: day } });
  else if (q.state === 'ended') f.$or = [{ to: { $lt: day } }, { stoppedAt: { $ne: null } }];
  if (q.q) f.$and = [{ $or: [{ code: new RegExp(q.q.replace(/[^A-Za-z0-9-]/g, ''), 'i') }, { name: new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }] }];
  const { page, limit, skip } = pageOf(q);
  const [rows, total] = await Promise.all([RewardCoupon.find(f).sort({ from: -1, _id: -1 }).skip(skip).limit(limit).lean(), RewardCoupon.countDocuments(f)]);
  return { items: await couponViews(ctx, rows), total, page, limit };
}

async function checkCoupon(ctx, x) {
  if (x.kind === 'percent' && !x.percent) throw ApiError.badRequest('A percentage coupon needs its percentage');
  if (x.kind === 'amount' && !x.amount) throw ApiError.badRequest('An amount coupon needs its amount');
  if (x.kind === 'free' && !(x.freeProductId && x.freeQty)) throw ApiError.badRequest('A free-units coupon needs the product and how many');
  const ids = [...(x.scope === 'product' ? x.productIds || [] : []), ...(x.kind === 'free' ? [x.freeProductId] : [])].map(String);
  if (ids.length && (await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: ids } })) !== new Set(ids).size) throw ApiError.badRequest('One of the products was not found');
  if (x.scope === 'product' && !x.productIds?.length) throw ApiError.badRequest('Choose the products it is for');
  if (['brand', 'category'].includes(x.scope) && !x.values?.length) throw ApiError.badRequest(`Choose the ${x.scope === 'brand' ? 'brands' : 'categories'} it is for`);
  if (x.who === 'dealers_of' && !(await TradePartner.exists({ tenantId: ctx.tenantId, _id: x.partnerId, kind: 'distributor' }))) throw ApiError.badRequest('Choose one of your distributors');
  if (x.who === 'partners') {
    const n = await TradePartner.countDocuments({ tenantId: ctx.tenantId, _id: { $in: x.partnerIds || [] }, kind: { $in: ['distributor', 'dealer'] } });
    if (!x.partnerIds?.length || n !== new Set(x.partnerIds.map(String)).size) throw ApiError.badRequest('Choose distributors and dealers of your network');
  }
  if (x.minTier && !(await settingsOf(ctx.tenantId)).tiers.some((t) => t.key === x.minTier)) throw ApiError.badRequest('Choose one of the tiers');
  if (x.from > x.to) throw ApiError.badRequest('The end date is before the start date');
}

const clean = (x) => ({
  ...x,
  percent: x.kind === 'percent' ? x.percent : undefined, amount: x.kind === 'amount' ? x.amount : undefined,
  freeProductId: x.kind === 'free' ? x.freeProductId : null, freeQty: x.kind === 'free' ? x.freeQty : undefined,
  partnerId: x.who === 'dealers_of' ? x.partnerId : null, partnerIds: x.who === 'partners' ? x.partnerIds : [],
  productIds: x.scope === 'product' ? x.productIds : [], values: ['brand', 'category'].includes(x.scope) ? x.values : [],
});

export async function createCoupon(ctx, input) {
  const x = clean({ ...input, code: norm(input.code) });
  await checkCoupon(ctx, x);
  if (await RewardCoupon.exists({ tenantId: ctx.tenantId, code: x.code })) throw ApiError.conflict(`There is already a coupon ${x.code}`);
  const c = await RewardCoupon.create({ ...x, tenantId: ctx.tenantId, createdBy: ctx.userId, createdByName: ctx.userName }).catch((e) => {
    if (e?.code === 11000) throw ApiError.conflict(`There is already a coupon ${x.code}`);
    throw e;
  });
  await audit(ctx, 'rewards.coupon', { entity: 'RewardCoupon', entityId: c._id, summary: `Added the coupon ${c.code} (${c.from} to ${c.to})` });
  return (await couponViews(ctx, [c.toObject()]))[0];
}

/** Before it starts, everything but its code can change; once running, its name, description, end date and limits. */
export async function updateCoupon(ctx, id, input) {
  const c = await RewardCoupon.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!c) throw ApiError.notFound('Coupon not found');
  const state = stateOf(c);
  if (['ended', 'stopped'].includes(state)) throw ApiError.conflict(`This coupon has ${state === 'stopped' ? 'been stopped' : 'ended'}`);
  if (state !== 'upcoming') {
    const locked = Object.keys(input).filter((k) => !['name', 'description', 'to', 'limitTotal', 'limitPerPartner'].includes(k));
    if (locked.length) throw ApiError.conflict('The coupon has started: only its name, description, end date and limits can change');
    if (input.to && input.to < dayOf()) throw ApiError.badRequest('The end date cannot be in the past: stop the coupon instead');
  }
  c.set(input);
  const x = clean(c.toObject());
  c.set({ partnerId: x.partnerId, partnerIds: x.partnerIds, productIds: x.productIds, values: x.values, freeProductId: x.freeProductId });
  await checkCoupon(ctx, c.toObject());
  await c.save();
  await audit(ctx, 'rewards.coupon', { entity: 'RewardCoupon', entityId: c._id, summary: `Changed the coupon ${c.code}` });
  return (await couponViews(ctx, [c.toObject()]))[0];
}

export async function stopCoupon(ctx, id) {
  const c = await RewardCoupon.findOneAndUpdate({ tenantId: ctx.tenantId, _id: assertId(id), stoppedAt: null }, { $set: { stoppedAt: new Date(), stoppedByName: ctx.userName } }, { new: true });
  if (!c) {
    if (!(await RewardCoupon.exists({ tenantId: ctx.tenantId, _id: assertId(id) }))) throw ApiError.notFound('Coupon not found');
    throw ApiError.conflict('This coupon is already stopped');
  }
  await audit(ctx, 'rewards.coupon', { entity: 'RewardCoupon', entityId: c._id, summary: `Stopped the coupon ${c.code}` });
  return (await couponViews(ctx, [c.toObject()]))[0];
}

export async function couponUses(ctx, id, q) {
  const cid = assertId(id);
  if (!(await RewardCoupon.exists({ tenantId: ctx.tenantId, _id: cid }))) throw ApiError.notFound('Coupon not found');
  const { page, limit, skip } = pageOf(q);
  const f = { tenantId: ctx.tenantId, couponId: cid };
  const [rows, total] = await Promise.all([RewardCouponUse.find(f).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(), RewardCouponUse.countDocuments(f)]);
  const names = await partnerNames(ctx.tenantId, rows.flatMap((u) => [u.partnerId, u.sellerId]));
  return {
    items: rows.map((u) => ({
      id: String(u._id), at: u.at, number: u.number, transferId: String(u.transferId), discount: u.discount, state: u.state, givenBackAt: u.givenBackAt || null,
      buyer: { id: String(u.partnerId), name: names.get(String(u.partnerId))?.name || '—' },
      seller: u.sellerId ? { id: String(u.sellerId), name: names.get(String(u.sellerId))?.name || '—' } : { id: null, name: ctx.tenantName || 'The company' },
    })),
    total, page, limit,
  };
}

// ------------------------------------------------------------------ may this buyer use it, with this seller

async function tierRank(ctx, partnerId) {
  const s = await settingsOf(ctx.tenantId);
  const tiers = [...s.tiers].sort((a, b) => a.min - b.min);
  const q = (await qualifyingOf(ctx.tenantId, s, [partnerId])).get(String(partnerId)) || 0;
  const at = tierOf(s, q).tier.key;
  return { tiers, rank: tiers.findIndex((t) => t.key === at) };
}

/** Why `buyer` may not use coupon `c` on a sale by `sellerId` (null: the company), or null when it may. */
async function refusal(ctx, c, buyer, sellerId, day) {
  if (c.stoppedAt) return `${c.code} has been stopped`;
  if (day < c.from) return `${c.code} starts on ${c.from}`;
  if (day > c.to) return `${c.code} ended on ${c.to}`;
  if (!sellerId && c.where === 'distributors') return `${c.code} is for purchases from distributors, not from the company`;
  if (sellerId && c.where === 'company') return `${c.code} is for purchases from the company only`;
  if (sellerId && !(c.agreed || []).some((a) => same(a.partnerId, sellerId))) {
    return ctx.partner && same(ctx.partner.id, sellerId) ? `You have not agreed to ${c.code} yet: agree to it in Rewards › Coupons first` : `The distributor has not agreed to ${c.code}`;
  }
  const forBuyer = c.who === 'all'
    || (c.who === 'distributors' && buyer.kind === 'distributor')
    || (c.who === 'dealers' && buyer.kind === 'dealer')
    || (c.who === 'partners' && (c.partnerIds || []).some((x) => same(x, buyer._id)))
    || (c.who === 'dealers_of' && buyer.kind === 'dealer' && Boolean(await TradeLink.exists({ tenantId: ctx.tenantId, dealerId: buyer._id, distributorId: c.partnerId, active: true })));
  if (!forBuyer) return `${c.code} is not for ${buyer.name}`;
  if (c.minTier) {
    const { tiers, rank } = await tierRank(ctx, buyer._id);
    const need = tiers.findIndex((t) => t.key === c.minTier);
    if (need >= 0 && rank < need) return `${c.code} is for ${tiers[need].name} members and above`;
  }
  if (c.limitTotal && c.used >= c.limitTotal) return `${c.code} has been used up`;
  if (c.limitPerPartner) {
    const n = (await RewardCouponCount.findOne({ tenantId: ctx.tenantId, couponId: c._id, partnerId: buyer._id }).lean())?.used || 0;
    if (n >= c.limitPerPartner) return `${buyer.name} has used ${c.code} ${n === 1 ? 'once' : `${n} times`} already, the most it may`;
  }
  if (c.firstOnly && (await TradeTransfer.exists({ tenantId: ctx.tenantId, sellerId: sellerId || null, buyerId: buyer._id, state: { $ne: 'cancelled' } }))) return `${c.code} is for a first purchase only`;
  return null;
}

async function couponAndBuyer(ctx, code, buyerId) {
  const c = await RewardCoupon.findOne({ tenantId: ctx.tenantId, code: norm(code) }).lean();
  if (!c) throw ApiError.badRequest(`There is no coupon ${norm(code)}`);
  const buyer = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(String(buyerId)), kind: { $in: ['distributor', 'dealer'] } }).select('name kind').lean();
  if (!buyer) throw ApiError.badRequest('Coupons are for distributors and dealers');
  return { c, buyer };
}

/** For an order: may the buyer pick this coupon for its supplier (before the prices are known). */
export async function checkForOrder(ctx, code, buyerId, sellerId) {
  return asCompany(async () => {
    const { c, buyer } = await couponAndBuyer(ctx, code, buyerId);
    const why = await refusal(ctx, c, buyer, sellerId, dayOf());
    if (why) throw ApiError.conflict(why);
    return c.code;
  });
}

/**
 * The coupons `buyer` may use on the company's sale now (running, for its kind, partner and tier, not used up), for the sale
 * form to offer in one click. It does not look at the sale's lines: applying one checks them (`couponFor`).
 */
export async function couponsForCompanySale(ctx, buyer) {
  return asCompany(async () => {
    const day = dayOf();
    const rows = await RewardCoupon.find({ tenantId: ctx.tenantId, stoppedAt: null, from: { $lte: day }, to: { $gte: day }, where: { $ne: 'distributors' } }).sort({ to: 1, code: 1 }).limit(40).lean();
    const names = await productNames(ctx, rows.flatMap((c) => [...(c.productIds || []), c.freeProductId]));
    const out = [];
    for (const c of rows) {
      if (await refusal(ctx, c, { _id: buyer._id, name: buyer.name, kind: buyer.kind }, null, day)) continue;
      out.push({ code: c.code, name: c.name, offer: offerText(c, names.get(String(c.freeProductId))), on: scopeWords(c, names), minValue: c.minValue || 0, minQty: c.minQty || 1, to: c.to });
    }
    return out;
  });
}

/** Split `total` paise over `weights` (largest remainder): the parts add up to it exactly. */
function spread(total, weights) {
  const all = sum(weights);
  if (!all || !total) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / all);
  const out = raw.map(Math.floor);
  let left = total - sum(out);
  for (const [, i] of raw.map((r, j) => [r - out[j], j]).sort((a, b) => b[0] - a[0])) {
    if (left-- <= 0) break;
    out[i] += 1;
  }
  return out;
}

/**
 * The discount coupon `code` gives on these sale lines (built, rates in paise), line by line, or a
 * refusal (409) that says why not. Read as the company: the distributor's portal sale asks too.
 */
export async function couponFor(ctx, { code, buyerId, sellerId, lines }) {
  return asCompany(async () => {
    const { c, buyer } = await couponAndBuyer(ctx, code, buyerId);
    const why = await refusal(ctx, c, buyer, sellerId, dayOf());
    if (why) throw ApiError.conflict(why);
    const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: lines.map((l) => l.productId) } }).select('name brand category').lean();
    const pm = new Map(products.map((p) => [String(p._id), p]));
    const fits = lines.map((l) => {
      const p = pm.get(String(l.productId));
      if (c.scope === 'all') return true;
      if (c.scope === 'product') return (c.productIds || []).some((x) => same(x, l.productId));
      return (c.values || []).map(lc).includes(lc(c.scope === 'brand' ? p?.brand : p?.category));
    });
    const gross = lines.map((l) => Math.round(l.qty * l.rate));
    const names = await productNames(ctx, [...(c.productIds || []), c.freeProductId]);
    if (c.minValue && sum(gross) < c.minValue) throw ApiError.conflict(`${c.code} needs a purchase of ${rs(c.minValue)} or more before GST`);
    if (!fits.some(Boolean)) throw ApiError.conflict(`None of these products is on ${c.code} (it is for ${scopeWords(c, names)})`);
    const units = sum(lines.map((l, i) => (fits[i] ? l.qty : 0)));
    if (units < (c.minQty || 1)) throw ApiError.conflict(`${c.code} needs ${c.minQty} or more units of ${scopeWords(c, names)}`);
    let perLine;
    if (c.kind === 'free') {
      const i = lines.findIndex((l) => same(l.productId, c.freeProductId));
      const freeName = names.get(String(c.freeProductId)) || 'the free product';
      if (i < 0) throw ApiError.conflict(`Add ${c.freeQty} × ${freeName} to the sale: ${c.freeQty === 1 ? 'it is' : 'they are'} free with ${c.code}`);
      perLine = lines.map(() => 0);
      perLine[i] = Math.round(Math.min(c.freeQty, lines[i].qty) * lines[i].rate);
      if (c.maxDiscount) perLine[i] = Math.min(perLine[i], c.maxDiscount);
    } else {
      const base = sum(gross.map((g, i) => (fits[i] ? g : 0)));
      let total = c.kind === 'percent' ? Math.round((base * c.percent) / 100) : Math.min(c.amount, base);
      if (c.maxDiscount) total = Math.min(total, c.maxDiscount);
      perLine = spread(total, gross.map((g, i) => (fits[i] ? g : 0)));
    }
    perLine = perLine.map((d, i) => Math.max(0, Math.min(d, gross[i])));
    const discount = sum(perLine);
    if (discount <= 0) throw ApiError.conflict(`${c.code} gives no discount on this purchase`);
    // The buyer's count, made before the sale's transaction so that it only has to move it.
    if (c.limitPerPartner) await RewardCouponCount.updateOne({ tenantId: ctx.tenantId, couponId: c._id, partnerId: buyer._id }, { $setOnInsert: { tenantId: ctx.tenantId, couponId: c._id, partnerId: buyer._id } }, { upsert: true });
    return { coupon: c, buyer, perLine, discount, offer: offerText(c, names.get(String(c.freeProductId))) };
  });
}

/** Sale lines with a coupon's discount: taxable = qty × rate − discount; GST on that. */
export function discountLines(lines, perLine) {
  return lines.map((l, i) => {
    const d = perLine[i] || 0;
    if (!d) return l;
    const gross = Math.round(l.qty * l.rate);
    const taxable = gross - d;
    const tax = Math.round((taxable * l.gstRate) / 100);
    return { ...l, discount: d, discountPct: pctOf(d, gross), taxable, tax, total: taxable + tax };
  });
}
/** The discount as a percentage of the line (four decimals: what the company's invoice line carries). */
export const pctOf = (d, gross) => (gross ? Math.round((d * 1e6) / gross) / 1e4 : 0);

/** In the sale's transaction: one use more, within the coupon's limits (refused if they ran out meanwhile). */
export async function useCoupon(ctx, applied, t, discount, session) {
  const c = applied.coupon;
  await asCompany(async () => {
    const upd = await RewardCoupon.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: c._id, stoppedAt: null, ...(c.limitTotal ? { used: { $lt: c.limitTotal } } : {}) },
      { $inc: { used: 1 } }, { new: true, session },
    );
    if (!upd) throw ApiError.conflict(`${c.code} has just been used up`);
    if (c.limitPerPartner) {
      const n = await RewardCouponCount.findOneAndUpdate({ tenantId: ctx.tenantId, couponId: c._id, partnerId: t.buyerId, used: { $lt: c.limitPerPartner } }, { $inc: { used: 1 } }, { new: true, session });
      if (!n) throw ApiError.conflict(`${applied.buyer.name} has used ${c.code} as often as it may`);
    } else {
      await RewardCouponCount.updateOne({ tenantId: ctx.tenantId, couponId: c._id, partnerId: t.buyerId }, { $inc: { used: 1 }, $setOnInsert: { tenantId: ctx.tenantId, couponId: c._id, partnerId: t.buyerId } }, { upsert: true, session });
    }
    await RewardCouponUse.create([{ tenantId: ctx.tenantId, couponId: c._id, code: c.code, partnerId: t.buyerId, sellerId: t.sellerId || null, transferId: t._id, number: t.number, discount }], { session });
  });
}

/** In a cancelled sale's transaction: its coupon's use comes back. */
export async function giveBackCoupon(ctx, t, session) {
  if (!t.coupon?.couponId) return;
  await asCompany(async () => {
    const u = await RewardCouponUse.findOneAndUpdate({ tenantId: ctx.tenantId, transferId: t._id, state: 'used' }, { $set: { state: 'given_back', givenBackAt: new Date() } }, { new: true, session });
    if (!u) return;
    await RewardCoupon.updateOne({ tenantId: ctx.tenantId, _id: u.couponId, used: { $gt: 0 } }, { $inc: { used: -1 } }, { session });
    await RewardCouponCount.updateOne({ tenantId: ctx.tenantId, couponId: u.couponId, partnerId: u.partnerId, used: { $gt: 0 } }, { $inc: { used: -1 } }, { session });
  });
}

/** What the coupon would give on a sale being prepared (staff for the company; a distributor in its portal). */
async function check(ctx, input, sellerId, defaultRate) {
  const { lines } = await buildLines(ctx, input.lines, { defaultRate });
  const a = await couponFor(ctx, { code: input.code, buyerId: input.buyerId, sellerId, lines });
  const after = discountLines(lines, a.perLine);
  return {
    code: a.coupon.code, name: a.coupon.name, offer: a.offer, discount: a.discount,
    lines: after.map((l) => ({ productId: String(l.productId), name: l.name, discount: l.discount || 0, taxable: l.taxable, total: l.total })),
    totals: { taxable: sum(after.map((l) => l.taxable)), grandTotal: sum(after.map((l) => l.total)), before: sum(lines.map((l) => l.total)) },
  };
}
export const checkCompanySale = (ctx, input) => check(ctx, input, null, true);
export async function checkDealerSale(ctx, input) {
  const p = me(ctx, 'distributor');
  // Only for its own dealers: never a way to learn which coupons another partner may use.
  if (!(await TradeLink.exists({ tenantId: ctx.tenantId, distributorId: p.id, dealerId: assertId(input.buyerId), active: true }))) throw ApiError.badRequest('This dealer is not one of yours');
  return check(ctx, input, p.id, false);
}

// ------------------------------------------------------------------ the portal: my coupons, and agreeing to them

/**
 * The coupons a distributor or dealer can use (active, coming, ended or used up, and the ones it has
 * used), each saying where it works; and for a distributor, the coupons its sales can take once it
 * agrees to them.
 */
export async function portalCoupons(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  return asCompany(async () => {
    const day = dayOf();
    const meP = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: p.id }).select('name kind').lean();
    const link = p.kind === 'dealer' ? await TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: p.id, active: true }).select('distributorId').lean() : null;
    const recent = new Date(Date.now() - 90 * 86400_000);
    const rows = await RewardCoupon.find({ tenantId: ctx.tenantId, $or: [{ to: { $gte: dayOf(recent) } }, { _id: { $in: await RewardCouponUse.distinct('couponId', { tenantId: ctx.tenantId, partnerId: p.id }) } }] }).sort({ to: 1 }).limit(300).lean();
    const counts = new Map((await RewardCouponCount.find({ tenantId: ctx.tenantId, partnerId: p.id, couponId: { $in: rows.map((c) => c._id) } }).lean()).map((x) => [String(x.couponId), x.used]));
    const { tiers, rank } = await tierRank(ctx, p.id);
    const names = await productNames(ctx, rows.flatMap((c) => [...(c.productIds || []), c.freeProductId]));
    const distName = link ? (await partnerNames(ctx.tenantId, [link.distributorId])).get(String(link.distributorId))?.name || 'your distributor' : null;
    const forMe = (c) => c.who === 'all' || (c.who === 'distributors' && p.kind === 'distributor') || (c.who === 'dealers' && p.kind === 'dealer')
      || (c.who === 'partners' && (c.partnerIds || []).some((x) => same(x, p.id))) || (c.who === 'dealers_of' && link && same(c.partnerId, link.distributorId));
    const mine = rows.filter(forMe).map((c) => {
      const usedByMe = counts.get(String(c._id)) || 0;
      const need = c.minTier ? tiers.findIndex((t) => t.key === c.minTier) : -1;
      let state = stateOf(c, day);
      if (state === 'active' && c.limitPerPartner && usedByMe >= c.limitPerPartner) state = 'used';
      const withDistributor = p.kind === 'dealer' && c.where !== 'company' ? (link && (c.agreed || []).some((a) => same(a.partnerId, link.distributorId)) ? distName : null) : null;
      return {
        id: String(c._id), code: c.code, name: c.name, description: c.description || '', offer: offerText(c, names.get(String(c.freeProductId))),
        on: scopeWords(c, names), minValue: c.minValue || 0, minQty: c.minQty || 1, firstOnly: Boolean(c.firstOnly), from: c.from, to: c.to,
        state, usedByMe, limitPerPartner: c.limitPerPartner || null, lockedTo: need >= 0 && rank < need ? tiers[need].name : null,
        // Where it works for this partner: with the company, and (a dealer's) with its distributor once it has agreed.
        withCompany: c.where !== 'distributors', withDistributor, distributorPending: p.kind === 'dealer' && c.where !== 'company' && !withDistributor && Boolean(link),
      };
    });
    const uses = await RewardCouponUse.find({ tenantId: ctx.tenantId, partnerId: p.id }).sort({ at: -1 }).limit(50).lean();
    const sellers = await partnerNames(ctx.tenantId, uses.map((u) => u.sellerId));
    const out = {
      kind: meP?.kind || p.kind,
      coupons: mine,
      uses: uses.map((u) => ({ id: String(u._id), code: u.code, number: u.number, transferId: String(u.transferId), discount: u.discount, state: u.state, at: u.at, seller: u.sellerId ? sellers.get(String(u.sellerId))?.name || '—' : ctx.tenantName || 'The company' })),
    };
    if (p.kind === 'distributor') {
      // Coupons its dealers can use on its sales, once it agrees: for dealers (all, its own, or chosen ones).
      out.toAgree = rows.filter((c) => c.where !== 'company' && !c.stoppedAt && c.to >= day && c.who !== 'distributors' && (c.who !== 'dealers_of' || same(c.partnerId, p.id))).map((c) => ({
        id: String(c._id), code: c.code, name: c.name, description: c.description || '', offer: offerText(c, names.get(String(c.freeProductId))), on: scopeWords(c, names),
        who: c.who, from: c.from, to: c.to, agreed: (c.agreed || []).some((a) => same(a.partnerId, p.id)), agreedAt: (c.agreed || []).find((a) => same(a.partnerId, p.id))?.at || null,
      }));
    }
    return out;
  });
}

export async function agreeCoupon(ctx, id, yes) {
  const p = me(ctx, 'distributor');
  return asCompany(async () => {
    const c = await RewardCoupon.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
    if (!c || c.where === 'company' || c.who === 'distributors' || (c.who === 'dealers_of' && !same(c.partnerId, p.id))) throw ApiError.notFound('Coupon not found');
    if (yes) {
      if (c.stoppedAt || c.to < dayOf()) throw ApiError.conflict('This coupon has ended');
      await RewardCoupon.updateOne({ tenantId: ctx.tenantId, _id: c._id, 'agreed.partnerId': { $ne: oid(p.id) } }, { $push: { agreed: { partnerId: oid(p.id), at: new Date(), byName: ctx.userName } } });
    } else {
      await RewardCoupon.updateOne({ tenantId: ctx.tenantId, _id: c._id }, { $pull: { agreed: { partnerId: oid(p.id) } } });
    }
    await audit(ctx, 'rewards.coupon_agree', { entity: 'RewardCoupon', entityId: c._id, summary: `${p.name} ${yes ? 'agreed to' : 'withdrew from'} the coupon ${c.code}` });
    return { id: String(c._id), code: c.code, agreed: yes };
  });
}


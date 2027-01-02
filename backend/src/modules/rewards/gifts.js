import mongoose from 'mongoose';
import { Customer } from '../../models/index.js';
import { nextSeq } from '../../models/core.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { withTxn } from '../../services/billing.service.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { TradePartner } from '../partners/model.js';
import { me, partnerNames, tellStaff } from '../partners/common.js';
import { tellPartner } from '../partners/notices.js';
import { courierLink } from '../partners/track.js';
import { RewardAccount, RewardEntry, RewardGift, RewardGiftMove, RewardOrder } from './model.js';
import { assertNotFrozen, dayOf, ensureAccount, qualifyingOf, settingsOf, settleQuietly, tierOf, FROZEN_PARTNER, NOT_FROZEN } from './engine.js';
import { expireQuietly } from './expiry.js';
import { added } from './announce.js';

/**
 * Partner Rewards gifts (docs/CHANNEL_NETWORK_PLAN.md phase F2): the gift catalogue and its stock log,
 * redemptions of points, and direct gifts the company sends without points. Every change of a
 * partner's points or a gift's stock is made in one transaction with the record that explains it, by
 * conditional updates, so two requests at once can never overspend either.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const fmt = (n) => Math.abs(n).toLocaleString('en-IN');
const pageOf = (q) => ({ page: q.page || 1, limit: q.limit || 25, skip: ((q.page || 1) - 1) * (q.limit || 25) });
const times = (name, qty) => `${name}${qty > 1 ? ` ×${qty}` : ''}`;
const REASON_TEXT = { festival: 'Festival gift', welcome: 'Welcome kit', achievement: 'For an achievement', appreciation: 'With appreciation', anniversary: 'Anniversary gift', purchase: 'A gift with your purchase', other: 'A gift' };

async function photoMap(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const files = await asCompany(() => loadFiles(ctx, list.map(oid)));
  return new Map(files.map((f) => [f.id, { id: f.id, url: f.url, name: f.name }]));
}

/**
 * The gifts the company can give with a sale now: the ones on in the catalogue that it has in stock. Giving is the company's own
 * decision, so the conditions a partner's redeeming is held to (its kind, tier and dates) do not apply.
 */
export async function giftsToGive(ctx) {
  const rows = await RewardGift.find({ tenantId: ctx.tenantId, active: true, stock: { $gt: 0 } }).sort({ name: 1 }).limit(200).lean();
  const photos = await photoMap(ctx, rows.map((g) => g.photoId));
  return rows.map((g) => ({ id: String(g._id), name: g.name, description: g.description || '', stock: g.stock, photo: photos.get(String(g.photoId)) || null }));
}

// ------------------------------------------------------------------ the catalogue (staff)

const giftView = (g, photos, names) => ({
  id: String(g._id), name: g.name, description: g.description || '', photo: photos.get(String(g.photoId)) || null,
  points: g.points, stock: g.stock, reserved: g.reserved, given: g.given,
  // Staff only: what one unit cost (paise; null when nobody entered it), the value of the units on hand (free and promised), and the level
  // at which the company is told the stock is low.
  purchaseCost: g.purchaseCost || null, stockValue: g.purchaseCost ? g.purchaseCost * (g.stock + g.reserved) : null, lowStockAt: g.lowStockAt ?? null,
  stages: g.stages, minTier: g.minTier || null, partners: (g.partnerIds || []).map((p) => ({ id: String(p), name: names.get(String(p))?.name || '—' })),
  from: g.from || null, to: g.to || null, active: g.active, createdAt: g.createdAt, createdByName: g.createdByName || '',
});

async function giftViews(ctx, rows) {
  const [photos, names] = await Promise.all([photoMap(ctx, rows.map((g) => g.photoId)), partnerNames(ctx.tenantId, rows.flatMap((g) => g.partnerIds || []))]);
  return rows.map((g) => giftView(g, photos, names));
}

export async function listGifts(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.active) f.active = q.active === 'true';
  if (q.q) f.name = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const { page, limit, skip } = pageOf(q);
  const [rows, total, money] = await Promise.all([RewardGift.find(f).sort({ active: -1, name: 1 }).skip(skip).limit(limit).lean(), RewardGift.countDocuments(f), stockValueOf(ctx.tenantId)]);
  return { items: await giftViews(ctx, rows), total, page, limit, stock: money };
}

/** What the units on hand (free and promised) of the whole catalogue cost, and how many gifts on hand have no cost entered. */
async function stockValueOf(tenantId) {
  const [r] = await RewardGift.aggregate([
    { $match: { tenantId: oid(tenantId) } },
    { $set: { onHand: { $add: ['$stock', '$reserved'] }, cost: { $ifNull: ['$purchaseCost', 0] } } },
    { $group: { _id: null, value: { $sum: { $multiply: ['$cost', '$onHand'] } }, withoutCost: { $sum: { $cond: [{ $and: [{ $lte: ['$cost', 0] }, { $gt: ['$onHand', 0] }] }, 1, 0] } } } },
  ]);
  return { value: r?.value || 0, withoutCost: r?.withoutCost || 0 };
}

/**
 * After the stock of a gift changed: when it is at or below the level the company asked to be told at, the people who approve gifts
 * are told once; the notice is armed again when the stock is above the level. Never fails what it is called from.
 */
export async function checkLowStock(ctx, giftId) {
  try {
    const id = oid(giftId);
    await RewardGift.updateOne({ tenantId: ctx.tenantId, _id: id, lowStockTold: true, $expr: { $or: [{ $eq: [{ $ifNull: ['$lowStockAt', null] }, null] }, { $gt: ['$stock', '$lowStockAt'] }] } }, { $set: { lowStockTold: false } });
    const g = await RewardGift.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: id, active: true, lowStockAt: { $ne: null }, lowStockTold: { $ne: true }, $expr: { $lte: ['$stock', '$lowStockAt'] } },
      { $set: { lowStockTold: true } }, { new: true },
    );
    if (!g) return false;
    await tellStaff(ctx.tenantId, 'rewards.approve', {
      type: 'rewards.gift', title: 'Gift stock is low', link: '/rewards?tab=gifts&view=catalogue',
      body: `${g.name}: ${g.stock === 0 ? 'none left to give' : `${g.stock} left to give`} (you asked to be told at ${g.lowStockAt} or fewer). Add stock under Gifts › Catalogue.`,
    });
    return true;
  } catch {
    return false;
  }
}

async function checkGift(ctx, x) {
  if (x.minTier) {
    const s = await settingsOf(ctx.tenantId);
    if (!s.tiers.some((t) => t.key === x.minTier)) throw ApiError.badRequest('Choose one of the tiers');
  }
  if (x.partnerIds?.length) {
    const n = await TradePartner.countDocuments({ tenantId: ctx.tenantId, _id: { $in: x.partnerIds }, kind: { $in: ['distributor', 'dealer'] } });
    if (n !== new Set(x.partnerIds.map(String)).size) throw ApiError.badRequest('Choose distributors and dealers of your network');
  }
  if (x.from && x.to && x.from > x.to) throw ApiError.badRequest('The end date is before the start date');
}

export async function createGift(ctx, input) {
  await checkGift(ctx, input);
  if (input.photoId) await assertFiles(ctx, [input.photoId], { purpose: 'rewards.gift' });
  const { stock = 0, ...rest } = input;
  // A gift made at or below its own low-stock level is not "running low": the notice comes when the stock falls to it from above.
  const told = rest.lowStockAt != null && stock <= rest.lowStockAt;
  const g = await withTxn(async (session) => {
    const [doc] = await RewardGift.create([{ ...rest, stock, lowStockTold: told, tenantId: ctx.tenantId, createdBy: ctx.userId, createdByName: ctx.userName }], { session });
    if (stock > 0) await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: doc._id, kind: 'added', qty: stock, stock, reserved: 0, note: 'Opening stock', by: ctx.userId, byName: ctx.userName }], { session });
    return doc;
  });
  if (input.photoId) await linkFiles(ctx, [input.photoId], { kind: 'RewardGift', id: g._id });
  await audit(ctx, 'rewards.gift', { entity: 'RewardGift', entityId: g._id, summary: `Added the gift ${g.name} (${fmt(g.points)} points, ${stock} in stock)` });
  await added(ctx, 'gift', g._id); // each partner it is available to is told once (announce.js)
  return (await giftViews(ctx, [g.toObject()]))[0];
}

export async function updateGift(ctx, id, input) {
  const g = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!g) throw ApiError.notFound('Gift not found');
  if (input.photoId && String(input.photoId) !== String(g.photoId)) await assertFiles(ctx, [input.photoId], { purpose: 'rewards.gift' });
  g.set(input);
  await checkGift(ctx, g);
  if (g.isModified('lowStockAt')) g.lowStockTold = g.lowStockAt != null && g.stock <= g.lowStockAt; // set now: told when it falls to it from above
  await g.save();
  if (input.photoId) await linkFiles(ctx, [input.photoId], { kind: 'RewardGift', id: g._id });
  // Orders already asked for keep the points they were asked at.
  await audit(ctx, 'rewards.gift', { entity: 'RewardGift', entityId: g._id, summary: `Changed the gift ${g.name}${input.active === false ? ' (switched off)' : ''}` });
  return (await giftViews(ctx, [g.toObject()]))[0];
}

/** Units added to the stock or taken out of it by hand, with why. */
export async function changeStock(ctx, id, { change, note }) {
  const gid = assertId(id);
  const g = await withTxn(async (session) => {
    const doc = await RewardGift.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: gid, ...(change < 0 ? { stock: { $gte: -change } } : {}) },
      { $inc: { stock: change } }, { new: true, session },
    );
    if (!doc) {
      const now = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: gid }).session(session).lean();
      if (!now) throw ApiError.notFound('Gift not found');
      throw ApiError.conflict(`Only ${now.stock} can be taken out: the rest is promised to gift orders`);
    }
    await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: gid, kind: change > 0 ? 'added' : 'removed', qty: Math.abs(change), stock: doc.stock, reserved: doc.reserved, note, by: ctx.userId, byName: ctx.userName }], { session });
    return doc;
  });
  await audit(ctx, 'rewards.gift_stock', { entity: 'RewardGift', entityId: g._id, summary: `${change > 0 ? 'Added' : 'Took out'} ${Math.abs(change)} of the gift ${g.name}: ${note}` });
  await checkLowStock(ctx, g._id);
  return (await giftViews(ctx, [g.toObject()]))[0];
}

export async function stockLog(ctx, id, q) {
  const gid = assertId(id);
  if (!(await RewardGift.exists({ tenantId: ctx.tenantId, _id: gid }))) throw ApiError.notFound('Gift not found');
  const { page, limit, skip } = pageOf(q);
  const f = { tenantId: ctx.tenantId, giftId: gid };
  const [rows, total] = await Promise.all([RewardGiftMove.find(f).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(), RewardGiftMove.countDocuments(f)]);
  return {
    items: rows.map((m) => ({ id: String(m._id), at: m.at, kind: m.kind, qty: m.qty, stock: m.stock, reserved: m.reserved, orderId: m.orderId ? String(m.orderId) : null, number: m.number || '', note: m.note || '', byName: m.byName || '' })),
    total, page, limit,
  };
}

// ------------------------------------------------------------------ who may ask for a gift

/** 'hidden' (not for this partner), a tier name (for that tier and above), or null (it may ask). */
function giftFor(g, p, s, tierKey, day) {
  if (!g.active) return 'hidden';
  if ((g.from && day < g.from) || (g.to && day > g.to)) return 'hidden';
  if (!(g.stages || []).includes(p.kind)) return 'hidden';
  if (g.partnerIds?.length && !g.partnerIds.some((x) => String(x) === String(p.id))) return 'hidden';
  if (g.minTier) {
    const tiers = [...s.tiers].sort((a, b) => a.min - b.min);
    const need = tiers.findIndex((t) => t.key === g.minTier);
    const at = tiers.findIndex((t) => t.key === tierKey);
    if (need >= 0 && at < need) return tiers[need].name;
  }
  return null;
}

/** Where a partner's gifts go, unless it gives another address: its customer record. */
async function addressOf(ctx, partnerId) {
  return asCompany(async () => {
    const p = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: partnerId }).select('name customerId').lean();
    const c = p?.customerId ? await Customer.findOne({ tenantId: ctx.tenantId, _id: p.customerId }).select('name phone address shippingAddress city state pincode').lean() : null;
    return { name: c?.name || p?.name || '', phone: c?.phone || '', address: c?.shippingAddress || c?.address || '', city: c?.city || '', state: c?.state || '', pincode: c?.pincode || '' };
  });
}
export const memberAddress = addressOf;

async function standing(ctx, p) {
  const s = await settingsOf(ctx.tenantId);
  const [acc, qual] = await Promise.all([RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId: p.id }).lean(), qualifyingOf(ctx.tenantId, s, [p.id])]);
  return { s, available: acc?.available || 0, tier: tierOf(s, qual.get(String(p.id)) || 0, p.kind).tier };
}

// ------------------------------------------------------------------ the portal: catalogue and asking

export async function portalGifts(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  return asCompany(async () => {
    const { s, available, tier } = await standing(ctx, p);
    const day = dayOf();
    const rows = await RewardGift.find({ tenantId: ctx.tenantId, active: true }).sort({ points: 1, name: 1 }).limit(500).lean();
    const open = rows.map((g) => ({ g, why: giftFor(g, { id: p.id, kind: p.kind }, s, tier.key, day) })).filter((x) => x.why !== 'hidden');
    const photos = await photoMap(ctx, open.map((x) => x.g.photoId));
    return {
      enabled: s.enabled, available, tier: { key: tier.key, name: tier.name },
      address: await addressOf(ctx, p.id),
      items: open.map(({ g, why }) => ({
        id: String(g._id), name: g.name, description: g.description || '', photo: photos.get(String(g.photoId)) || null,
        points: g.points, needed: Math.max(0, g.points - available), stock: g.stock, to: g.to || null,
        // For a higher tier: shown, so the partner sees what the next tier opens, but it cannot ask yet.
        lockedTo: why,
      })),
    };
  });
}

export async function redeem(ctx, giftId, { qty, address }) {
  const p = me(ctx, 'distributor', 'dealer');
  return asCompany(async () => {
    // Nor points of a sale cancelled, credited or unpaid since, even before the next run took them.
    await settleQuietly(ctx, { partnerId: p.id });
    await expireQuietly(ctx, { partnerId: p.id }); // points past their day cannot be spent, even before the daily job ran
    const { s, tier } = await standing(ctx, p);
    if (!s.enabled) throw ApiError.conflict('The rewards programme is paused: gifts cannot be asked for now');
    const g = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: assertId(giftId) }).lean();
    const why = g ? giftFor(g, { id: p.id, kind: p.kind }, s, tier.key, dayOf()) : 'hidden';
    if (why === 'hidden') throw ApiError.notFound('Gift not found');
    if (why) throw ApiError.conflict(`This gift is for ${why} members and above`);
    await assertNotFrozen(ctx.tenantId, p.id, { message: FROZEN_PARTNER });
    const points = g.points * qty;
    await ensureAccount(ctx.tenantId, p.id);
    const number = `GR-${String(await nextSeq(ctx.tenantId, 'rewards.gift_request')).padStart(5, '0')}`;
    const o = await withTxn(async (session) => {
      const gift = await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: g._id, active: true, stock: { $gte: qty } }, { $inc: { stock: -qty, reserved: qty } }, { new: true, session });
      if (!gift) {
        const now = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: g._id }).session(session).lean();
        throw ApiError.conflict(!now?.active ? 'This gift is no longer offered' : now.stock ? `Only ${now.stock} left` : 'This gift is out of stock');
      }
      // NOT_FROZEN: a freeze made while this request was running wins (nothing is reserved, neither points nor stock).
      const acc = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: p.id, available: { $gte: points }, ...NOT_FROZEN }, { $inc: { available: -points, reserved: points } }, { new: true, session });
      if (!acc) {
        await assertNotFrozen(ctx.tenantId, p.id, { session, message: FROZEN_PARTNER });
        const now = await RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId: p.id }).session(session).lean();
        throw ApiError.conflict(`You have ${fmt(now?.available || 0)} points available; this needs ${fmt(points)}`);
      }
      const [order] = await RewardOrder.create([{
        tenantId: ctx.tenantId, number, kind: 'redemption', partnerId: p.id, giftId: g._id, name: g.name, photoId: g.photoId, qty, pointsEach: g.points, points, address,
        requestedBy: ctx.userId, requestedByName: ctx.userName, history: [{ state: 'requested', text: 'Asked for', byName: ctx.userName, by: 'partner' }],
      }], { session });
      const [e] = await RewardEntry.create([{
        tenantId: ctx.tenantId, partnerId: p.id, kind: 'redeemed', points: -points, balance: acc.available, text: `Gift request ${number}: ${times(g.name, qty)}`,
        ref: { orderId: order._id, number }, items: [{ name: g.name, qty, points }], approval: { how: 'Waiting for approval' }, by: ctx.userId, byName: ctx.userName,
      }], { session });
      order.entryId = e._id;
      await order.save({ session });
      await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: g._id, kind: 'reserved', qty, stock: gift.stock, reserved: gift.reserved, orderId: order._id, number, by: ctx.userId, byName: ctx.userName }], { session });
      return order;
    });
    const who = (await partnerNames(ctx.tenantId, [p.id])).get(String(p.id))?.name || 'A partner';
    await tellStaff(ctx.tenantId, 'rewards.approve', { type: 'rewards.gift', title: 'Gift request waiting', body: `${who} asked for ${times(g.name, qty)} (${fmt(points)} points), ${number}.`, link: '/rewards?tab=gifts' });
    await checkLowStock(ctx, g._id);
    return orderView(o.toObject(), { photos: await photoMap(ctx, [o.photoId]), portal: true });
  });
}

// ------------------------------------------------------------------ direct gifts (staff)

export async function createDirect(ctx, input) {
  const partner = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(input.partnerId), kind: { $in: ['distributor', 'dealer'] } }).select('name').lean();
  if (!partner) throw ApiError.badRequest('Choose one of your distributors or dealers');
  const g = input.giftId ? await RewardGift.findOne({ tenantId: ctx.tenantId, _id: assertId(input.giftId) }).lean() : null;
  if (input.giftId && !g) throw ApiError.badRequest('Gift not found');
  const address = input.address || (await addressOf(ctx, partner._id));
  const number = `DG-${String(await nextSeq(ctx.tenantId, 'rewards.direct_gift')).padStart(5, '0')}`;
  const name = g ? g.name : input.itemName;
  const o = await withTxn(async (session) => {
    let gift = null;
    if (g) {
      // From the gift stock, even a gift no longer in the catalogue (a welcome kit kept for this).
      gift = await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: g._id, stock: { $gte: input.qty } }, { $inc: { stock: -input.qty, reserved: input.qty } }, { new: true, session });
      if (!gift) {
        const now = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: g._id }).session(session).lean();
        throw ApiError.conflict(now?.stock ? `Only ${now.stock} of ${g.name} are free to give` : `${g.name} is out of stock`);
      }
    }
    const [order] = await RewardOrder.create([{
      tenantId: ctx.tenantId, number, kind: 'direct', partnerId: partner._id, giftId: g?._id || null, name, photoId: g?.photoId || null, qty: input.qty,
      reason: input.reason, note: input.note, address, requestedBy: ctx.userId, requestedByName: ctx.userName,
      history: [{ state: 'requested', text: `${REASON_TEXT[input.reason]}: waiting for approval`, byName: ctx.userName, by: 'staff' }],
    }], { session });
    if (gift) await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: g._id, kind: 'reserved', qty: input.qty, stock: gift.stock, reserved: gift.reserved, orderId: order._id, number, by: ctx.userId, byName: ctx.userName }], { session });
    return order;
  });
  await audit(ctx, 'rewards.direct_gift', { entity: 'RewardOrder', entityId: o._id, summary: `Direct gift ${number} to ${partner.name}: ${times(name, input.qty)} (${REASON_TEXT[input.reason].toLowerCase()})` });
  await tellStaff(ctx.tenantId, 'rewards.approve', { type: 'rewards.gift', title: 'Direct gift waiting for approval', body: `${ctx.userName} would send ${partner.name} ${times(name, input.qty)}, ${number}.`, link: '/rewards?tab=gifts' }, { except: ctx.userId });
  if (g) await checkLowStock(ctx, g._id);
  return getOrder(ctx, o._id);
}

// ------------------------------------------------------------------ gift orders: views

function orderView(o, { photos, names, portal = false } = {}) {
  const v = {
    id: String(o._id), number: o.number, kind: o.kind, gift: o.giftId ? { id: String(o.giftId) } : null, name: o.name,
    photo: photos?.get(String(o.photoId)) || null, qty: o.qty, pointsEach: o.pointsEach || 0, points: o.points || 0,
    reason: o.reason || null, note: o.note || '', address: o.address || {}, state: o.state,
    carrier: o.carrier || '', tracking: o.tracking || '', packedAt: o.packedAt || null, dispatchedAt: o.dispatchedAt || null, deliveredAt: o.deliveredAt || null, deliveredBy: o.deliveredBy || null,
    // The courier's own tracking page, only for a courier known to mappable safely (partners/track.js); otherwise the number is shown as text.
    track: o.tracking ? courierLink(o.carrier, o.tracking) : null,
    decidedAt: o.decidedAt || null, decisionNote: o.decisionNote || '', createdAt: o.createdAt,
    // Partners see what happened and when; the company's people are "the company" to them.
    history: (o.history || []).map((h) => ({ at: h.at, state: h.state, text: h.text || '', by: h.by, byName: portal && h.by === 'staff' ? '' : h.byName || '' })),
  };
  if (portal) return { ...v, canCancel: o.kind === 'redemption' && o.state === 'requested', canConfirm: o.state === 'dispatched' };
  const p = names?.get(String(o.partnerId));
  return { ...v, partner: { id: String(o.partnerId), name: p?.name || '—', kind: p?.kind || '' }, decidedByName: o.decidedByName || '', requestedByName: o.requestedByName || '' };
}

export async function listOrders(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.kind) f.kind = q.kind;
  if (q.state === 'open') f.state = { $in: ['requested', 'approved', 'packed', 'dispatched'] };
  else if (q.state === 'to_dispatch') f.state = { $in: ['approved', 'packed'] };
  else if (q.state) f.state = q.state;
  if (q.partnerId) f.partnerId = assertId(q.partnerId);
  const { page, limit, skip } = pageOf(q);
  const [rows, total, counts] = await Promise.all([
    RewardOrder.find(f).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    RewardOrder.countDocuments(f),
    giftCounts(ctx.tenantId),
  ]);
  const [photos, names] = await Promise.all([photoMap(ctx, rows.map((o) => o.photoId)), partnerNames(ctx.tenantId, rows.map((o) => o.partnerId))]);
  return { items: rows.map((o) => orderView(o, { photos, names })), total, page, limit, counts };
}

export async function getOrder(ctx, id) {
  const o = await RewardOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)) }).lean();
  if (!o) throw ApiError.notFound('Gift order not found');
  const [photos, names] = await Promise.all([photoMap(ctx, [o.photoId]), partnerNames(ctx.tenantId, [o.partnerId])]);
  return orderView(o, { photos, names });
}

/** A direct gift the partner knows of: one that was approved. */
const SEEN_DIRECT = { kind: 'direct', 'history.state': 'approved' };
const seen = (o) => o.kind === 'redemption' || (o.history || []).some((h) => h.state === 'approved');

export async function portalOrders(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const { page, limit, skip } = pageOf(q);
  // Read in the partner's own scope (the guard holds it to its own orders). A direct gift shows once it
  // has been approved, and stays (also when cancelled afterwards: the partner was told).
  const f = { tenantId: ctx.tenantId, partnerId: p.id, $or: [{ kind: 'redemption' }, SEEN_DIRECT] };
  const [rows, total] = await Promise.all([RewardOrder.find(f).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(), RewardOrder.countDocuments(f)]);
  const photos = await photoMap(ctx, rows.map((o) => o.photoId));
  return { items: rows.map((o) => orderView(o, { photos, portal: true })), total, page, limit };
}

// ------------------------------------------------------------------ gift orders: each step

const STATE_TEXT = { requested: 'waiting for approval', approved: 'approved', packed: 'packed', dispatched: 'dispatched', delivered: 'delivered', rejected: 'rejected', cancelled: 'cancelled' };
async function orderOf(ctx, id, partnerId) {
  const o = await asCompany(() => RewardOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)), ...(partnerId ? { partnerId } : {}) }).lean());
  if (!o) throw ApiError.notFound('Gift order not found');
  return o;
}
const notNow = (o) => ApiError.conflict(`This gift order is ${STATE_TEXT[o.state]}`);

/** Move an order on from `from`, in the transaction: refused if someone else moved it first. */
async function step(ctx, o, from, set, text, by, session) {
  const done = await RewardOrder.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: o._id, state: from },
    { $set: set, $push: { history: { at: new Date(), state: set.state, text, byName: ctx.userName, by } } },
    { new: true, session },
  );
  if (!done) throw ApiError.conflict('This gift order was changed just now: open it again');
  return done;
}

export async function approveOrder(ctx, id, { note }) {
  const o = await orderOf(ctx, id);
  if (o.state !== 'requested') throw notNow(o);
  const now = new Date();
  // What was paid, rejected or cancelled since is worked out first: the points this request used may be gone.
  if (o.kind === 'redemption') await settleQuietly(ctx, { partnerId: o.partnerId });
  await withTxn(async (session) => {
    await step(ctx, o, 'requested', { state: 'approved', decidedAt: now, decidedBy: ctx.userId, decidedByName: ctx.userName }, note ? `Approved: ${note}` : 'Approved', 'staff', session);
    if (o.kind === 'redemption') {
      // A frozen account redeems nothing: its request waits until the account is unfrozen, or it is rejected (points come back).
      await assertNotFrozen(ctx.tenantId, o.partnerId, { session, message: 'This partner’s rewards are frozen: unfreeze the account first, or reject the request' });
      const acc = await RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId: o.partnerId }).select('available').session(session).lean();
      if (acc?.available < 0) throw ApiError.conflict(`This partner is ${Math.abs(acc.available).toLocaleString('en-IN')} points below zero: points behind this request were held or taken back since. Approve it once the payment is in, or reject it (the points go back)`);
      // The points deduction is final: reserved becomes redeemed.
      await RewardAccount.updateOne({ tenantId: ctx.tenantId, partnerId: o.partnerId }, { $inc: { reserved: -o.points, redeemed: o.points } }, { session });
      await RewardEntry.updateOne({ tenantId: ctx.tenantId, _id: o.entryId }, { $set: { approval: { byName: ctx.userName, at: now, how: 'Approved' } } }, { session });
    }
  });
  await audit(ctx, 'rewards.gift_order', { entity: 'RewardOrder', entityId: o._id, summary: `Approved ${o.kind === 'redemption' ? 'the gift request' : 'the direct gift'} ${o.number} (${times(o.name, o.qty)})` });
  if (o.kind === 'redemption') await tellPartner(ctx.tenantId, { _id: o.partnerId }, { type: 'portal.rewards', title: 'Gift request approved', body: `${o.number}: ${times(o.name, o.qty)}. You will be told when it is dispatched.`, link: '/portal/rewards?tab=orders' });
  return getOrder(ctx, o._id);
}

/** Rejected (while waiting) or cancelled: the points and the stock go back, in the same transaction. */
async function release(ctx, o, { from, state, reason, by }) {
  const now = new Date();
  const how = state === 'rejected' ? 'Rejected' : 'Cancelled';
  await withTxn(async (session) => {
    await step(ctx, o, from, { state, decidedAt: now, decidedBy: ctx.userId, decidedByName: ctx.userName, decisionNote: reason || '' }, `${how}${reason ? `: ${reason}` : ''}`, by, session);
    if (o.kind === 'redemption' && o.points) {
      const inc = from === 'requested' ? { available: o.points, reserved: -o.points } : { available: o.points, redeemed: -o.points };
      const acc = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: o.partnerId }, { $inc: inc }, { new: true, session });
      await RewardEntry.create([{
        tenantId: ctx.tenantId, partnerId: o.partnerId, kind: 'released', points: o.points, balance: acc.available,
        text: `Gift request ${o.number} ${how.toLowerCase()}: points returned`, ref: { orderId: o._id, number: o.number }, items: [{ name: o.name, qty: o.qty, points: o.points }],
        note: reason || undefined, approval: { byName: ctx.userName, at: now, how }, by: ctx.userId, byName: ctx.userName,
      }], { session });
      if (from === 'requested') await RewardEntry.updateOne({ tenantId: ctx.tenantId, _id: o.entryId }, { $set: { approval: { byName: ctx.userName, at: now, how } } }, { session });
    }
    if (o.giftId) {
      const gift = await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: o.giftId }, { $inc: { stock: o.qty, reserved: -o.qty } }, { new: true, session });
      if (gift) await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: o.giftId, kind: 'released', qty: o.qty, stock: gift.stock, reserved: gift.reserved, orderId: o._id, number: o.number, note: `${how}${reason ? `: ${reason}` : ''}`, by: ctx.userId, byName: ctx.userName }], { session });
    }
  });
}

export async function rejectOrder(ctx, id, { reason }) {
  const o = await orderOf(ctx, id);
  if (o.state !== 'requested') throw notNow(o);
  await release(ctx, o, { from: 'requested', state: 'rejected', reason, by: 'staff' });
  await audit(ctx, 'rewards.gift_order', { entity: 'RewardOrder', entityId: o._id, summary: `Rejected ${o.number} (${times(o.name, o.qty)}): ${reason}` });
  if (o.kind === 'redemption') await tellPartner(ctx.tenantId, { _id: o.partnerId }, { type: 'portal.rewards', title: 'Gift request not approved', body: `${o.number}: ${reason}. Your ${fmt(o.points)} points are back.`, link: '/portal/rewards?tab=orders' });
  return getOrder(ctx, o._id);
}

/** The company cancels an approved order before it is dispatched (the gift cannot be sent). */
export async function cancelOrder(ctx, id, { reason }) {
  const o = await orderOf(ctx, id);
  if (o.state === 'requested') throw ApiError.conflict('It is still waiting for approval: reject it instead');
  if (!['approved', 'packed'].includes(o.state)) throw notNow(o);
  await release(ctx, o, { from: o.state, state: 'cancelled', reason, by: 'staff' });
  await audit(ctx, 'rewards.gift_order', { entity: 'RewardOrder', entityId: o._id, summary: `Cancelled ${o.number} (${times(o.name, o.qty)}): ${reason}` });
  await tellPartner(ctx.tenantId, { _id: o.partnerId }, { type: 'portal.rewards', title: 'Gift order cancelled', body: `${o.number}: ${reason}.${o.points ? ` Your ${fmt(o.points)} points are back.` : ''}`, link: '/portal/rewards?tab=orders' });
  return getOrder(ctx, o._id);
}

export async function portalCancel(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  const o = await orderOf(ctx, id, p.id);
  if (o.kind !== 'redemption') throw ApiError.notFound('Gift order not found');
  if (o.state !== 'requested') throw ApiError.conflict(`It is ${STATE_TEXT[o.state]}: only a request still waiting can be cancelled`);
  await asCompany(() => release(ctx, o, { from: 'requested', state: 'cancelled', reason: '', by: 'partner' }));
  const fresh = await orderOf(ctx, o._id, p.id);
  return orderView(fresh, { photos: await photoMap(ctx, [fresh.photoId]), portal: true });
}

/** Approved → packed (optional: a gift can be dispatched straight from approved). The partner sees it as "Being packed". */
export async function packOrder(ctx, id, { note }) {
  const o = await orderOf(ctx, id);
  if (o.state !== 'approved') throw o.state === 'requested' ? ApiError.conflict('It is waiting for approval') : o.state === 'packed' ? ApiError.conflict('It is already packed') : notNow(o);
  if (o.transferId) throw ApiError.conflict(`This gift goes with ${o.saleNumber || 'a sale'}: it is packed with the shipment`);
  await withTxn((session) => step(ctx, o, 'approved', { state: 'packed', packedAt: new Date() }, note ? `Packed: ${note}` : 'Packed', 'staff', session));
  await audit(ctx, 'rewards.gift_order', { entity: 'RewardOrder', entityId: o._id, summary: `Packed ${o.number} (${times(o.name, o.qty)})` });
  if (o.kind === 'redemption') await tellPartner(ctx.tenantId, { _id: o.partnerId }, { type: 'portal.rewards', title: 'Your gift is being packed', body: `${o.number}: ${times(o.name, o.qty)}. You will be told when it is dispatched.`, link: '/portal/rewards?tab=orders' });
  return getOrder(ctx, o._id);
}

export async function dispatchOrder(ctx, id, { carrier, tracking, note }) {
  const o = await orderOf(ctx, id);
  if (!['approved', 'packed'].includes(o.state)) throw o.state === 'requested' ? ApiError.conflict('It is waiting for approval') : notNow(o);
  await withTxn(async (session) => {
    const text = ['Dispatched', carrier && `by ${carrier}`, tracking && `(tracking ${tracking})`].filter(Boolean).join(' ') + (note ? `: ${note}` : '');
    await step(ctx, o, o.state, { state: 'dispatched', carrier, tracking, dispatchedAt: new Date() }, text, 'staff', session);
    if (o.giftId) {
      const gift = await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: o.giftId }, { $inc: { reserved: -o.qty, given: o.qty } }, { new: true, session });
      if (gift) await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: o.giftId, kind: 'dispatched', qty: o.qty, stock: gift.stock, reserved: gift.reserved, orderId: o._id, number: o.number, by: ctx.userId, byName: ctx.userName }], { session });
    }
  });
  await audit(ctx, 'rewards.gift_order', { entity: 'RewardOrder', entityId: o._id, summary: `Dispatched ${o.number} (${times(o.name, o.qty)})` });
  const body = o.kind === 'direct' ? `${REASON_TEXT[o.reason] || 'A gift'} from the company: ${times(o.name, o.qty)}` : `${o.number}: ${times(o.name, o.qty)}`;
  await tellPartner(ctx.tenantId, { _id: o.partnerId }, { type: 'portal.rewards', title: 'A gift is on its way to you', body: `${body}${carrier ? `, by ${carrier}` : ''}${tracking ? ` (tracking ${tracking})` : ''}. Confirm when it arrives.`, link: '/portal/rewards?tab=orders' });
  return getOrder(ctx, o._id);
}

async function deliver(ctx, o, note, by) {
  if (o.state !== 'dispatched') throw o.state === 'delivered' ? ApiError.conflict('It is already delivered') : ApiError.conflict(`It is ${STATE_TEXT[o.state]}: only a dispatched gift can be delivered`);
  await withTxn((session) => step(ctx, o, 'dispatched', { state: 'delivered', deliveredAt: new Date(), deliveredBy: by }, by === 'partner' ? `Received${note ? `: ${note}` : ''}` : `Delivered${note ? `: ${note}` : ''}`, by, session));
}

export async function deliverOrder(ctx, id, { note }) {
  const o = await orderOf(ctx, id);
  await deliver(ctx, o, note, 'staff');
  await audit(ctx, 'rewards.gift_order', { entity: 'RewardOrder', entityId: o._id, summary: `Marked ${o.number} delivered` });
  return getOrder(ctx, o._id);
}

export async function portalDelivered(ctx, id, { note }) {
  const p = me(ctx, 'distributor', 'dealer');
  const o = await orderOf(ctx, id, p.id);
  if (!seen(o)) throw ApiError.notFound('Gift order not found');
  await asCompany(() => deliver(ctx, o, note, 'partner'));
  const fresh = await orderOf(ctx, o._id, p.id);
  return orderView(fresh, { photos: await photoMap(ctx, [fresh.photoId]), portal: true });
}

/** For the overview and the Super Admin dashboard: gift orders waiting on the company. */
export async function giftCounts(tenantId) {
  const rows = await RewardOrder.aggregate([
    { $match: { tenantId: oid(tenantId), state: { $in: ['requested', 'approved', 'packed', 'dispatched'] } } },
    { $group: { _id: { state: '$state', kind: '$kind' }, n: { $sum: 1 } } },
  ]);
  const n = (state, kind) => rows.filter((r) => r._id.state === state && (!kind || r._id.kind === kind)).reduce((a, r) => a + r.n, 0);
  // "To dispatch" is what is approved, packed or not.
  return { requests: n('requested', 'redemption'), direct: n('requested', 'direct'), toDispatch: n('approved') + n('packed'), onTheWay: n('dispatched') };
}

// The catalogue rule itself, for telling partners a gift became theirs (announce.js).
export { giftFor };

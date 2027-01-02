import mongoose from 'mongoose';
import { TradePartner } from '../partners/model.js';
import { monthKeys } from '../billing-plus/util.js';
import { RewardAccount, RewardCoupon, RewardEntry } from './model.js';
import { dayOf } from './engine.js';

/**
 * The figures Partner Rewards > Overview adds to its points figures (docs/CHANNEL_NETWORK_PLAN.md
 * phase F, package A): how many distributors and dealers there are, the points outstanding, the points
 * redeemed over all time, the coupons running now, and the monthly series of points issued against
 * points redeemed. Every figure is worked out from the records when asked; none is stored.
 *
 * "Issued" and "redeemed" mean exactly what they mean in the overview's period figures and in the
 * Loyalty points report, so the three always agree:
 *  - issued: points earned on sales, target bonuses and points added by hand (entries above zero);
 *  - redeemed: points spent on gift requests, less those given back when a request was rejected or cancelled.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const IST_OFFSET = '+05:30';
const istStart = (ymd) => new Date(`${ymd}T00:00:00+05:30`);

/** Issued and redeemed from ledger entries grouped by kind: [{ _id: kind, in, out }]. */
export function issuedRedeemed(byKind) {
  const k = (name, side) => byKind.find((x) => x._id === name)?.[side] || 0;
  return {
    // Points held (a payment that did not go through) leave what was issued: counted again, they are issued once.
    issued: k('earned', 'in') + k('target', 'in') + k('adjusted', 'in') + k('held', 'out'),
    redeemed: -(k('redeemed', 'out') + k('released', 'in')),
    // Net of what a credit note, cancelled again, gave back.
    takenBack: -(k('taken_back', 'out') + k('taken_back', 'in') + k('adjusted', 'out')),
  };
}

/**
 * What partners hold now (available, waiting and reserved), over those who hold any: one that owes points (a take after they
 * were spent) is not netted off what the others hold. The liability report counts the same accounts (netreports/rewards.js).
 */
export async function holding(tenantId) {
  const total = { $add: [{ $ifNull: ['$available', 0] }, { $ifNull: ['$waiting', 0] }, { $ifNull: ['$reserved', 0] }] };
  const [b] = await RewardAccount.aggregate([
    { $match: { tenantId: oid(tenantId), $expr: { $gt: [total, 0] } } },
    { $group: { _id: null, available: { $sum: '$available' }, waiting: { $sum: '$waiting' }, reserved: { $sum: '$reserved' } } },
  ]);
  const of = { available: b?.available || 0, waiting: b?.waiting || 0, reserved: b?.reserved || 0 };
  return { ...of, outstanding: of.available + of.waiting + of.reserved };
}
export const kindSums = { _id: '$kind', in: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } }, out: { $sum: { $cond: [{ $lt: ['$points', 0] }, '$points', 0] } } };

/** Distributors and dealers: how many there are, how many are switched on, and how many hold points. */
async function partnerFigures(tenantId) {
  const t = oid(tenantId);
  const [counts, holding] = await Promise.all([
    TradePartner.aggregate([{ $match: { tenantId: t, kind: { $in: ['distributor', 'dealer'] } } }, { $group: { _id: { kind: '$kind', status: '$status' }, n: { $sum: 1 } } }]),
    RewardAccount.aggregate([
      { $match: { tenantId: t, $or: [{ earned: { $gt: 0 } }, { waiting: { $gt: 0 } }, { available: { $gt: 0 } }] } },
      { $lookup: { from: TradePartner.collection.name, localField: 'partnerId', foreignField: '_id', as: 'p' } },
      { $unwind: '$p' },
      { $match: { 'p.kind': { $in: ['distributor', 'dealer'] } } },
      { $group: { _id: '$p.kind', n: { $sum: 1 } } },
    ]),
  ]);
  const of = (kind) => ({
    total: counts.filter((c) => c._id.kind === kind).reduce((a, c) => a + c.n, 0),
    active: counts.filter((c) => c._id.kind === kind && c._id.status === 'active').reduce((a, c) => a + c.n, 0),
    withPoints: holding.find((h) => h._id === kind)?.n || 0,
  });
  return { distributors: of('distributor'), dealers: of('dealer') };
}

/** Coupons running today: not stopped, between their dates, and not used up. */
export function activeCoupons(tenantId) {
  const day = dayOf();
  return RewardCoupon.countDocuments({
    tenantId, stoppedAt: null, from: { $lte: day }, to: { $gte: day },
    $or: [{ limitTotal: null }, { $expr: { $lt: ['$used', '$limitTotal'] } }],
  });
}

/**
 * What the overview adds to its own figures: the partners, the points outstanding (available, waiting
 * for payment and reserved for gift requests), issued and redeemed over all time, the coupons running.
 */
export async function extras(ctx) {
  const t = oid(ctx.tenantId);
  const [partners, balances, life, coupons] = await Promise.all([
    partnerFigures(ctx.tenantId),
    holding(ctx.tenantId),
    RewardEntry.aggregate([{ $match: { tenantId: t } }, { $group: kindSums }]),
    activeCoupons(ctx.tenantId),
  ]);
  const { issued, redeemed } = issuedRedeemed(life);
  return {
    partners,
    now: balances,
    allTime: { issued, redeemed },
    coupons: { active: coupons },
  };
}

/**
 * Points issued and redeemed for each of the last 6 or 12 months, the month counted by India's calendar
 * (an entry made at 11 pm on the 31st is that month's). The current month is the last one, counted so far.
 */
export async function series(ctx, months = 6) {
  const keys = monthKeys(dayOf(), months);
  const rows = await RewardEntry.aggregate([
    { $match: { tenantId: oid(ctx.tenantId), at: { $gte: istStart(`${keys[0]}-01`) } } },
    { $group: { _id: { m: { $dateToString: { format: '%Y-%m', date: '$at', timezone: IST_OFFSET } }, k: '$kind' }, in: kindSums.in, out: kindSums.out } },
  ]);
  const items = keys.map((month) => {
    const mine = rows.filter((r) => r._id.m === month).map((r) => ({ _id: r._id.k, in: r.in, out: r.out }));
    return { month, ...issuedRedeemed(mine) };
  });
  const sum = (k) => items.reduce((a, i) => a + i[k], 0);
  return { months, from: keys[0], to: keys[keys.length - 1], items, totals: { issued: sum('issued'), redeemed: sum('redeemed'), takenBack: sum('takenBack') } };
}

/** For the Super Admin's main dashboard (partners/dashboard.js): the points outstanding and the coupons running. */
export async function dashboardFigures(tenantId) {
  const [b, coupons] = await Promise.all([holding(tenantId), activeCoupons(tenantId)]);
  return { outstanding: b.outstanding, activeCoupons: coupons };
}

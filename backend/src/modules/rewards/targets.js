import { randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { Payment, Product } from '../../models/index.js';
import { nextSeq } from '../../models/core.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { withTxn } from '../../services/billing.service.js';
import { RetailSale, ReturnNote, TradeLink, TradePartner, TradePayment, TradeTransfer } from '../partners/model.js';
import { me, partnerNames, tellStaff } from '../partners/common.js';
import { CREDITED, creditedLines } from '../partners/downstream.js';
import { rs, tellPartner } from '../partners/notices.js';
import { PaymentCheck } from '../payproof/model.js';
import { dayText } from '../procure/words.js';
import { RewardAccount, RewardCoupon, RewardEntry, RewardGift, RewardGiftMove, RewardOrder, RewardTarget } from './model.js';
import { cancelledInvoices, dayOf, ensureAccount } from './engine.js';
import { offerText } from './coupons.js';
import { checkLowStock, memberAddress } from './gifts.js';

/**
 * Partner Rewards sales targets (docs/CHANNEL_NETWORK_PLAN.md phase F4). A target is for one
 * distributor or dealer over a period, on what it buys, a distributor's sales to its dealers,
 * sales to end customers, a distributor's purchases with its dealers' (a group target) or money
 * received from it (payment collection), by value before GST or by units, optionally of some
 * products. Progress is worked out when it is read; when the period has ended (the job below, and
 * on reading) a target reached gives its reward once, in the same transaction, and one not reached
 * is missed. The reward is bonus points, a coupon only that partner can use, a gift of the
 * catalogue (a direct gift order, approved and sent like any other) or a benefit the company
 * settles by hand: a benefit posts no money and no ledger entry.
 */

const IST = 5.5 * 3600_000;
const DAY = 86400_000;
const startOf = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - IST);
const endOf = (ymd) => new Date(startOf(ymd).getTime() + DAY); // the next day's start
const same = (a, b) => a != null && b != null && String(a) === String(b);
const lc = (s) => String(s || '').trim().toLowerCase();
const pageOf = (q) => ({ page: q.page || 1, limit: q.limit || 25, skip: ((q.page || 1) - 1) * (q.limit || 25) });
const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
export const amountText = (x, n) => (x.measure === 'value' ? rs(n) : `${fmtN(n)} unit${n === 1 ? '' : 's'}`);
const BASIS_WORDS = { purchases: 'what you buy', downstream: 'your sales to your dealers', end_customer: 'sales to end customers', group: 'what you and your dealers buy', collection: 'money you pay for your purchases' };
/** A collection target whose period has ended waits this many days for money recorded in it to be verified, when that could still reach it. */
export const COLLECTION_WAIT_DAYS = 15;
/** Who the automatic steps are by, in histories and the audit trail (not whoever happened to read the list that closed a target). */
const system = (ctx) => ({ tenantId: ctx.tenantId, userName: 'MangoFlo' });

const stateOf = (x, day = dayOf()) => (x.state !== 'open' ? x.state : day < x.from ? 'upcoming' : day > x.to ? 'closing' : 'active');
const typeOf = (x) => x.rewardType || 'points';

// ------------------------------------------------------------------ the reward in words

const couponOffer = (r) => offerText({ kind: r.couponKind, percent: r.percent, amount: r.amount, maxDiscount: r.maxDiscount });
/** "500 bonus points", "Coupon: 10% off on ₹5,000 or more before GST, valid 30 days", "Gift: Earbuds ×2", "Benefit: …". */
export function rewardText(x) {
  const r = x.reward || {};
  if (typeOf(x) === 'coupon') return `Coupon: ${couponOffer(r)}${r.minValue ? ` on ${rs(r.minValue)} or more before GST` : ''}, valid ${r.days || 30} days`;
  if (typeOf(x) === 'gift') return `Gift: ${r.giftName}${r.qty > 1 ? ` ×${r.qty}` : ''}`;
  if (typeOf(x) === 'benefit') return `Benefit: ${r.benefit}`;
  return `${fmtN(x.points)} bonus points`;
}

// ------------------------------------------------------------------ progress

/** The dealers of a distributor in the period, each with the time in it that it was its dealer. */
async function dealerWindows(ctx, distributorId, from, to) {
  const links = await TradeLink.find({ tenantId: ctx.tenantId, distributorId, createdAt: { $lt: to }, $or: [{ active: true }, { endedAt: { $gte: from } }] }).select('dealerId createdAt endedAt active').lean();
  return links.map((k) => ({ dealerId: k.dealerId, date: { $gte: new Date(Math.max(from, k.createdAt)), $lt: new Date(k.active || !k.endedAt ? to : Math.min(to, k.endedAt)) } }));
}

/**
 * Money received from the partner in the period: its receipts on the company's books and (a dealer's) its payments to a distributor,
 * those a payment check has verified. Money still waiting to be verified is pending: recorded on the books, or reported by the
 * partner from its portal (no money record until it is verified). Rejected or deleted money is nothing.
 */
async function moneyIn(ctx, x, from, to) {
  const tenantId = ctx.tenantId;
  const p = await TradePartner.findOne({ tenantId, _id: x.partnerId }).select('customerId').lean();
  const when = { $gte: from, $lt: to };
  const [receipts, paid, reported] = await Promise.all([
    p?.customerId ? Payment.find({ tenantId, customerId: p.customerId, receivedAt: when }).select('amount').lean() : [],
    TradePayment.find({ tenantId, buyerId: x.partnerId, reversedAt: null, paidAt: when }).select('amount').lean(),
    PaymentCheck.find({ tenantId, reportedBy: x.partnerId, applied: false, state: { $in: ['waiting', 'flagged'] }, removedAt: null, paidAt: when }).select('amount').lean(),
  ]);
  const all = [...receipts, ...paid];
  const checks = all.length ? await PaymentCheck.find({ tenantId, kind: { $in: ['receipt', 'trade'] }, paymentIds: { $in: all.map((r) => r._id) }, removedAt: null }).select('state paymentIds').lean() : [];
  const states = new Map(checks.flatMap((c) => c.paymentIds.map((id) => [String(id), c.state])));
  const line = (r) => ({ productId: null, qty: 0, value: r.amount });
  const lines = (...wanted) => all.filter((r) => wanted.includes(states.get(String(r._id)))).map(line);
  return { done: lines('verified'), pending: [...lines('waiting', 'flagged'), ...reported.map(line)] };
}

/** Lines of what counts, each { productId, qty, value } (returns below zero), and what is billed but not yet dispatched. */
async function linesOf(ctx, x) {
  const from = startOf(x.from);
  const to = endOf(x.to);
  if (x.basis === 'collection') return moneyIn(ctx, x, from, to);
  const done = [];
  const pending = [];
  if (x.basis === 'purchases' || x.basis === 'downstream' || x.basis === 'group') {
    const date = { $gte: from, $lt: to };
    let side = x.basis === 'downstream' ? { sellerId: x.partnerId, date } : { buyerId: x.partnerId, date };
    // A group target: what the distributor buys and what its dealers buy (from it or from the company), each while it was its dealer.
    if (x.basis === 'group') side = { $or: [side, ...(await dealerWindows(ctx, x.partnerId, from, to)).map((w) => ({ buyerId: w.dealerId, date: w.date }))] };
    const found = await TradeTransfer.find({ tenantId: ctx.tenantId, ...side, state: { $in: ['packed', 'dispatched', 'received'] } }).select('state sellerId invoiceId lines.productId lines.qty lines.taxable').lean();
    // A company sale whose invoice was cancelled never happened.
    const dead = new Set((await cancelledInvoices(ctx.tenantId, found.filter((t) => !t.sellerId).map((t) => t.invoiceId))).map(String));
    const sales = found.filter((t) => t.sellerId || !dead.has(String(t.invoiceId)));
    // A sale counts once dispatched; one still packed shows as pending (it may yet be cancelled).
    for (const t of sales) for (const l of t.lines) (t.state === 'packed' ? pending : done).push({ productId: l.productId, qty: l.qty, value: l.taxable || 0 });
    const counted = sales.filter((t) => t.state !== 'packed').map((t) => t._id);
    if (counted.length) {
      // What came off those sales, as the sales reports count it (CREDITED, then creditedLines): accepted
      // returns, credited shortages, and of a shortage said delivered its units a stock audit had found in
      // the company's stock first (credited, never delivered), at the sale line's price before GST.
      const back = await ReturnNote.aggregate([
        { $match: { tenantId: new mongoose.Types.ObjectId(String(ctx.tenantId)), transferId: { $in: counted }, ...CREDITED } },
        ...creditedLines,
        { $project: { lines: 1 } },
      ]);
      for (const r of back) {
        for (const l of r.lines) {
          const gross = Math.round(l.qty * l.rate);
          done.push({ productId: l.productId, qty: -l.qty, value: -(gross - Math.round((gross * (l.discountPct || 0)) / 100)) });
        }
      }
    }
  } else {
    // End customers: a dealer's own retail bills; a distributor's dealers', while each was its dealer.
    const windows = (await TradePartner.findOne({ tenantId: ctx.tenantId, _id: x.partnerId }).select('kind').lean())?.kind === 'distributor'
      ? await dealerWindows(ctx, x.partnerId, from, to)
      : [{ dealerId: x.partnerId, date: { $gte: from, $lt: to } }];
    if (windows.length) {
      const bills = await RetailSale.find({ tenantId: ctx.tenantId, $or: windows }).select('lines.productId lines.qty lines.taxable').lean();
      for (const b of bills) for (const l of b.lines) done.push({ productId: l.productId, qty: l.qty, value: l.taxable || 0 });
    }
  }
  return { done, pending };
}

async function productsFor(ctx, targets, lines) {
  if (!targets.some((x) => x.scope === 'brand' || x.scope === 'category')) return new Map();
  const ids = [...new Set(lines.map((l) => String(l.productId)))];
  if (!ids.length) return new Map();
  const rows = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('brand category').lean();
  return new Map(rows.map((p) => [String(p._id), p]));
}

const fitsTarget = (x, prod, productId) => x.scope === 'all'
  || (x.scope === 'product' ? (x.productIds || []).some((id) => same(id, productId)) : (x.values || []).map(lc).includes(lc(x.scope === 'brand' ? prod?.brand : prod?.category)));

/** How far a target has got: the figure (paise or units) and what is billed but not dispatched yet. */
async function measure(ctx, x) {
  const { done, pending } = await linesOf(ctx, x);
  const prods = await productsFor(ctx, [x], [...done, ...pending]);
  const total = (rows) => rows.filter((l) => fitsTarget(x, prods.get(String(l.productId)), l.productId)).reduce((a, l) => a + (x.measure === 'value' ? l.value : l.qty), 0);
  return { achieved: Math.max(0, total(done)), pending: total(pending) };
}

// ------------------------------------------------------------------ giving the reward

const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0, O, 1, I: a code is read out and typed
async function newCode(ctx) {
  for (let i = 0; i < 8; i += 1) {
    const code = `GOAL-${Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('')}`;
    if (!(await RewardCoupon.exists({ tenantId: ctx.tenantId, code }))) return code;
  }
  throw ApiError.conflict('Could not make a coupon code. Try again');
}

/** What giving the reward needs, worked out before the transaction: the account, a coupon code, a gift order number and address. */
async function prepareReward(ctx, x) {
  if (typeOf(x) === 'points') await ensureAccount(ctx.tenantId, x.partnerId);
  if (typeOf(x) === 'coupon') {
    const p = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: x.partnerId }).select('kind').lean();
    // A distributor buys from the company only: its coupon works there.
    return { code: await newCode(ctx), where: p?.kind === 'distributor' ? 'company' : x.reward.where || 'company' };
  }
  if (typeOf(x) === 'gift') return giftPrep(ctx, x);
  return {};
}
const giftPrep = async (ctx, x) => ({
  number: `DG-${String(await nextSeq(ctx.tenantId, 'rewards.direct_gift')).padStart(5, '0')}`,
  address: await memberAddress(ctx, x.partnerId),
});

/** The gift's direct order (waiting for approval, its units reserved), in the transaction; null when the stock does not have it. */
async function giftOrder(ctx, x, prep, session, byName) {
  const { giftId, qty = 1 } = x.reward;
  const gift = await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: giftId, stock: { $gte: qty } }, { $inc: { stock: -qty, reserved: qty } }, { returnDocument: 'after', session });
  if (!gift) return null;
  const [order] = await RewardOrder.create([{
    tenantId: ctx.tenantId, number: prep.number, kind: 'direct', partnerId: x.partnerId, giftId: gift._id, name: gift.name, photoId: gift.photoId || null, qty,
    reason: 'achievement', note: `Reward for the target ${x.name}`.slice(0, 500), address: prep.address, requestedBy: x.createdBy, requestedByName: x.createdByName,
    history: [{ state: 'requested', text: `Reward for reaching the target ${x.name}: waiting for approval`, byName, by: 'staff' }],
  }], { session });
  await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: gift._id, kind: 'reserved', qty, stock: gift.stock, reserved: gift.reserved, orderId: order._id, number: prep.number, note: `Target ${x.name}`.slice(0, 300), byName }], { session });
  return order;
}

/** In the closing transaction: the reward of a target reached. Returns what to keep on the target. */
async function giveReward(ctx, x, prep, { achieved, now }, session) {
  const type = typeOf(x);
  if (type === 'points') {
    const acc = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: x.partnerId }, { $inc: { available: x.points, earned: x.points } }, { returnDocument: 'after', session });
    const [e] = await RewardEntry.create([{
      tenantId: ctx.tenantId, partnerId: x.partnerId, kind: 'target', points: x.points, balance: acc.available, qualifying: 0,
      text: `Target reached: ${x.name}`.slice(0, 300), note: `${amountText(x, achieved)} of ${amountText(x, x.goal)}, ${x.from} to ${x.to}`,
      ref: { targetId: x._id }, approval: { how: 'Given when the target was reached', at: new Date() },
    }], { session });
    return { entryId: e._id, rewardState: 'given' };
  }
  if (type === 'coupon') {
    const r = x.reward;
    const from = dayOf(now);
    const to = dayOf(new Date(new Date(now).getTime() + (r.days || 30) * DAY));
    const [c] = await RewardCoupon.create([{
      tenantId: ctx.tenantId, code: prep.code, name: `Reward: ${x.name}`.slice(0, 120),
      description: `For reaching the target ${x.name}: ${couponOffer(r)}${r.minValue ? ` on a purchase of ${rs(r.minValue)} or more before GST` : ''}. It can be used once.`.slice(0, 1000),
      kind: r.couponKind, ...(r.couponKind === 'percent' ? { percent: r.percent, maxDiscount: r.maxDiscount || null } : { amount: r.amount }), minValue: r.minValue || 0, minQty: 1,
      who: 'partners', partnerIds: [x.partnerId], where: prep.where, from, to, limitTotal: 1, limitPerPartner: 1, createdBy: x.createdBy, createdByName: x.createdByName,
      fundedBy: 'company', // the company's reward: on a distributor's bill the company pays the discount
    }], { session });
    return { rewardState: 'given', rewardRef: { couponId: c._id, code: c.code, couponTo: to } };
  }
  if (type === 'gift') {
    const order = await giftOrder(ctx, x, prep, session, 'MangoFlo');
    return order ? { rewardState: 'given', rewardRef: { orderId: order._id, orderNumber: order.number } } : { rewardState: 'owed' };
  }
  return { rewardState: 'owed' }; // a benefit: given by hand, then marked
}

const link = '/portal/rewards?tab=targets';
/** The partner hears how its target ended and what it gets; staff what they still have to do. */
async function afterClose(ctx, x, achieved, given) {
  const done = `${amountText(x, achieved)} of ${amountText(x, x.goal)}`;
  if (!given) return tellPartner(ctx.tenantId, { _id: x.partnerId }, { type: 'portal.rewards', title: `Target missed: ${x.name}`, body: `${done} by ${x.to}.`, link });
  const reached = (body, to = link) => tellPartner(ctx.tenantId, { _id: x.partnerId }, { type: 'portal.rewards', title: `Target reached: ${x.name}`, body: `${done}. ${body}`, link: to });
  const type = typeOf(x);
  if (type === 'points') return reached(`${fmtN(x.points)} bonus points are yours.`);
  if (type === 'coupon') {
    await audit(system(ctx), 'rewards.target_reward', { entity: 'RewardTarget', entityId: x._id, summary: `Coupon ${given.rewardRef.code} made for the target ${x.name}` });
    return reached(`Your coupon ${given.rewardRef.code}: ${couponOffer(x.reward)}, until ${dayText(given.rewardRef.couponTo)}. It can be used once.`, '/portal/rewards?tab=coupons');
  }
  const who = (await partnerNames(ctx.tenantId, [x.partnerId])).get(String(x.partnerId))?.name || 'A partner';
  const staff = (title, body) => tellStaff(ctx.tenantId, 'rewards.approve', { type: 'rewards.gift', title, body, link: '/rewards?tab=targets' });
  if (type === 'gift' && given.rewardState === 'given') {
    await audit(system(ctx), 'rewards.direct_gift', { entity: 'RewardOrder', entityId: given.rewardRef.orderId, summary: `Direct gift ${given.rewardRef.orderNumber} for the target ${x.name}, waiting for approval` });
    await checkLowStock(ctx, x.reward.giftId);
    await tellStaff(ctx.tenantId, 'rewards.approve', { type: 'rewards.gift', title: 'Direct gift waiting for approval', body: `${who} reached ${x.name}: ${x.reward.giftName}, ${given.rewardRef.orderNumber}.`, link: '/rewards?tab=gifts' });
    return reached(`Your gift (${x.reward.giftName}) is sent once the company approves it.`);
  }
  if (type === 'gift') {
    await staff('Target reward: gift out of stock', `${who} reached ${x.name}, but ${x.reward.giftName} is out of stock. Add stock, then create the gift order under Sales targets.`);
    return reached(`Your gift (${x.reward.giftName}) is to be arranged by the company.`);
  }
  await staff('Target reward to settle by hand', `${who} reached ${x.name}: ${x.reward.benefit}. Mark it under Sales targets once it is given.`);
  return reached(`Your reward: ${x.reward.benefit}. The company settles it by hand.`);
}

// ------------------------------------------------------------------ closing

/**
 * Targets whose period has ended: reached (the reward given once, in the same transaction as the
 * target's closing) or missed. Run by the job, and before targets are read.
 */
export async function closeTargets(ctx, { now = new Date(), partnerId } = {}) {
  return asCompany(async () => {
    const day = dayOf(now);
    const due = await RewardTarget.find({ tenantId: ctx.tenantId, state: 'open', to: { $lt: day }, ...(partnerId ? { partnerId } : {}) }).sort({ to: 1 }).limit(200).lean();
    const closed = [];
    for (const x of due) {
      const { achieved, pending } = await measure(ctx, x);
      const reached = achieved >= x.goal;
      // Money recorded in the period and not yet verified could still reach a collection target: it waits a while for the check.
      if (!reached && x.basis === 'collection' && achieved + pending >= x.goal && day <= dayOf(new Date(endOf(x.to).getTime() + (COLLECTION_WAIT_DAYS - 1) * DAY))) continue;
      const prep = reached ? await prepareReward(ctx, x) : null;
      const done = await withTxn(async (session) => {
        // Closed once: a second run at the same time finds it closed and leaves it.
        const t = await RewardTarget.findOneAndUpdate({ tenantId: ctx.tenantId, _id: x._id, state: 'open' }, { $set: { state: reached ? 'reached' : 'missed', achieved, closedAt: new Date() } }, { returnDocument: 'after', session });
        if (!t) return null;
        if (!reached) return { state: 'missed' };
        const given = await giveReward(ctx, x, prep, { achieved, now }, session);
        await RewardTarget.updateOne({ tenantId: ctx.tenantId, _id: x._id }, { $set: given }, { session });
        return { state: 'reached', given };
      });
      if (!done) continue;
      closed.push({ id: String(x._id), state: done.state, achieved });
      await afterClose(ctx, x, achieved, done.given);
    }
    return closed;
  });
}
const closeQuietly = async (ctx, opts) => {
  try {
    await closeTargets(ctx, opts);
  } catch {
    // Reading the targets goes on; the job closes them on its next run.
  }
};

// ------------------------------------------------------------------ views

export async function targetViews(ctx, rows) {
  const day = dayOf();
  const [partners, names, measures, orders] = await Promise.all([
    partnerNames(ctx.tenantId, rows.map((x) => x.partnerId)),
    (async () => {
      const ids = [...new Set(rows.flatMap((x) => (x.productIds || []).map(String)))];
      if (!ids.length) return new Map();
      const ps = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name').lean();
      return new Map(ps.map((p) => [String(p._id), p.name]));
    })(),
    Promise.all(rows.map((x) => (x.state === 'open' && day >= x.from ? measure(ctx, x) : null))),
    // The state of the gift orders made for reached targets (one rejected or cancelled can be made again).
    (async () => {
      const ids = rows.map((x) => x.rewardRef?.orderId).filter(Boolean);
      if (!ids.length) return new Map();
      const os = await RewardOrder.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('state').lean();
      return new Map(os.map((o) => [String(o._id), o.state]));
    })(),
  ]);
  return rows.map((x, i) => {
    const m = measures[i];
    const achieved = x.state === 'open' ? m?.achieved || 0 : x.achieved || 0;
    const state = stateOf(x, day);
    return {
      id: String(x._id), name: x.name, description: x.description || '',
      partner: { id: String(x.partnerId), name: partners.get(String(x.partnerId))?.name || '—', kind: partners.get(String(x.partnerId))?.kind || null },
      basis: x.basis, measure: x.measure, scope: x.scope, values: x.values || [], products: (x.productIds || []).map((p) => ({ id: String(p), name: names.get(String(p)) || '—' })),
      from: x.from, to: x.to, goal: x.goal, points: x.points || 0, state,
      rewardType: typeOf(x), rewardText: rewardText(x), reward: x.reward ? { ...x.reward, ...(x.reward.giftId ? { giftId: String(x.reward.giftId) } : {}) } : null,
      // Once reached: 'given', or 'owed' while someone still has to give it (a benefit by hand, a gift that was out of stock).
      rewardState: x.state === 'reached' ? x.rewardState || 'given' : null,
      rewardRef: x.rewardRef?.code || x.rewardRef?.orderId
        ? { code: x.rewardRef.code || '', couponTo: x.rewardRef.couponTo || null, orderNumber: x.rewardRef.orderNumber || '', orderState: x.rewardRef.orderId ? orders.get(String(x.rewardRef.orderId)) || null : null }
        : null,
      fulfilledAt: x.fulfilledAt || null, fulfilledByName: x.fulfilledByName || '', fulfilNote: x.fulfilNote || '',
      achieved, pending: m?.pending || 0, pct: Math.min(100, Math.floor((achieved * 100) / x.goal)), left: Math.max(0, x.goal - achieved),
      daysLeft: state === 'active' ? Math.round((startOf(x.to) - startOf(day)) / DAY) + 1 : null,
      closedAt: x.closedAt || null, cancelledAt: x.cancelledAt || null, cancelledByName: x.cancelledByName || '', cancelReason: x.cancelReason || '',
      createdAt: x.createdAt, createdByName: x.createdByName || '',
    };
  });
}

// ------------------------------------------------------------------ staff

export async function listTargets(ctx, q) {
  await closeQuietly(ctx);
  const f = { tenantId: ctx.tenantId };
  if (q.state === 'to_settle') Object.assign(f, { state: 'reached', rewardState: 'owed' });
  else if (q.state && q.state !== 'all') f.state = q.state;
  if (q.partnerId) f.partnerId = assertId(q.partnerId);
  const { page, limit, skip } = pageOf(q);
  const [rows, total] = await Promise.all([
    RewardTarget.find(f).sort(q.state === 'open' ? { to: 1, _id: 1 } : { to: -1, _id: -1 }).skip(skip).limit(limit).lean(),
    RewardTarget.countDocuments(f),
  ]);
  return { items: await targetViews(ctx, rows), total, page, limit };
}

/** The goal as stored: paise for a value target (rupees typed), whole units for a units target. */
function goalOf(measure, goal) {
  if (measure === 'value') return Math.round(goal * 100);
  if (!Number.isInteger(goal)) throw ApiError.badRequest('A units target is a whole number of units');
  return goal;
}

async function checkTerms(ctx, x, partners) {
  if (x.from > x.to) throw ApiError.badRequest('The end date is before the start date');
  if (x.to < dayOf()) throw ApiError.badRequest('The period has ended already');
  if (x.basis === 'downstream' && partners.some((p) => p.kind !== 'distributor')) throw ApiError.badRequest('Sales to dealers are a distributor\'s: choose distributors only');
  if (x.basis === 'group' && partners.some((p) => p.kind !== 'distributor')) throw ApiError.badRequest('A group target is a distributor with its dealers: choose distributors only');
  if (x.basis === 'collection' && (x.measure !== 'value' || x.scope !== 'all')) throw ApiError.badRequest('Payment collection is counted in rupees, all money received: no units and no choice of products');
  if (x.scope === 'product') {
    const ids = (x.productIds || []).map(String);
    if (!ids.length) throw ApiError.badRequest('Choose the products it is for');
    if ((await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: ids } })) !== new Set(ids).size) throw ApiError.badRequest('One of the products was not found');
  }
  if (['brand', 'category'].includes(x.scope) && !x.values?.length) throw ApiError.badRequest(`Choose the ${x.scope === 'brand' ? 'brands' : 'categories'} it is for`);
}

const clean = (x) => ({ ...x, productIds: x.scope === 'product' ? x.productIds || [] : [], values: ['brand', 'category'].includes(x.scope) ? x.values || [] : [] });

const paise = (rupees) => (rupees ? Math.round(rupees * 100) : undefined);
const NEEDS = { coupon: 'Say what the coupon gives', gift: 'Choose the gift', benefit: 'Describe the benefit' };

/** The reward as stored, from what was typed (money in rupees). Terms not sent are kept while the kind of reward stays the same. */
async function rewardTerms(ctx, input, was) {
  const rewardType = input.rewardType || (was ? typeOf(was) : 'points');
  const kept = was && typeOf(was) === rewardType ? was : null;
  if (rewardType === 'points') {
    const points = input.points ?? kept?.points;
    if (!points) throw ApiError.badRequest('Say how many bonus points');
    return { rewardType, points, reward: undefined };
  }
  const given = input[rewardType]; // input.coupon, input.gift or input.benefit
  if (given == null) {
    if (!kept?.reward) throw ApiError.badRequest(NEEDS[rewardType]);
    return { rewardType, points: 0, reward: kept.reward };
  }
  let reward;
  if (rewardType === 'coupon') {
    reward = {
      couponKind: given.kind,
      ...(given.kind === 'percent' ? { percent: given.percent, maxDiscount: paise(given.maxDiscount) } : { amount: paise(given.amount) }),
      minValue: paise(given.minValue) || 0, days: given.days || 30, where: given.where || 'company',
    };
  } else if (rewardType === 'gift') {
    const g = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: assertId(given.giftId), active: true }).select('name').lean();
    if (!g) throw ApiError.badRequest('Choose a gift of your catalogue that is switched on');
    reward = { giftId: g._id, giftName: g.name, qty: given.qty || 1 };
  } else reward = { benefit: given };
  return { rewardType, points: 0, reward };
}

/** One target for each partner chosen, on the same terms; each is told. */
export async function createTargets(ctx, input) {
  const ids = [...new Set(input.partnerIds.map(String))];
  const partners = await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) }, kind: { $in: ['distributor', 'dealer'] } }).select('name kind').lean();
  if (partners.length !== ids.length) throw ApiError.badRequest('Choose distributors and dealers of your network');
  const { partnerIds: _drop, rewardType, points, coupon, gift, benefit, ...terms } = input;
  const reward = await rewardTerms(ctx, { rewardType, points, coupon, gift, benefit });
  const x = clean({ ...terms, ...reward, goal: goalOf(input.measure, input.goal) });
  await checkTerms(ctx, x, partners);
  const rows = await RewardTarget.insertMany(partners.map((p) => ({ ...x, tenantId: ctx.tenantId, partnerId: p._id, createdBy: ctx.userId, createdByName: ctx.userName })));
  for (const t of rows) {
    const p = partners.find((y) => same(y._id, t.partnerId));
    const what = x.basis === 'end_customer' && p.kind === 'distributor' ? "your dealers' sales to end customers" : BASIS_WORDS[x.basis];
    const prize = typeOf(x) === 'points' ? ` for ${fmtN(t.points)} bonus points.` : `. ${rewardText(x)}.`;
    await tellPartner(ctx.tenantId, { _id: t.partnerId }, { type: 'portal.rewards', title: `New target: ${t.name}`, body: `Reach ${amountText(t, t.goal)} in ${what} from ${t.from} to ${t.to}${prize}`, link });
  }
  await audit(ctx, 'rewards.target', { entity: 'RewardTarget', entityId: rows[0]._id, summary: `Set the target ${x.name} for ${partners.map((p) => p.name).slice(0, 5).join(', ')}${partners.length > 5 ? ` and ${partners.length - 5} more` : ''}` });
  return { items: await targetViews(ctx, rows.map((r) => r.toObject())) };
}

/** Before it starts, its terms can change; once running, its name and description only. */
export async function updateTarget(ctx, id, input) {
  const t = await RewardTarget.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!t) throw ApiError.notFound('Target not found');
  const state = stateOf(t);
  if (!['upcoming', 'active'].includes(state)) throw ApiError.conflict(state === 'closing' ? 'Its period has ended: it is being closed' : `This target is ${state}`);
  if (state === 'active' && Object.keys(input).some((k) => !['name', 'description'].includes(k))) throw ApiError.conflict('The target has started: only its name and description can change');
  const { rewardType, points, coupon, gift, benefit, ...next } = input;
  if (input.goal !== undefined || input.measure !== undefined) next.goal = goalOf(input.measure || t.measure, input.goal !== undefined ? input.goal : t.measure === 'value' ? t.goal / 100 : t.goal);
  const reward = rewardType || points || coupon || gift || benefit ? await rewardTerms(ctx, { rewardType, points, coupon, gift, benefit }, t.toObject()) : null;
  t.set(next);
  if (reward) t.set(reward);
  t.set(clean(t.toObject()));
  const partner = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: t.partnerId }).select('kind').lean();
  await checkTerms(ctx, t.toObject(), [partner]);
  await t.save();
  await audit(ctx, 'rewards.target', { entity: 'RewardTarget', entityId: t._id, summary: `Changed the target ${t.name}` });
  return (await targetViews(ctx, [t.toObject()]))[0];
}

export async function cancelTarget(ctx, id, { reason }) {
  const t = await RewardTarget.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!t) throw ApiError.notFound('Target not found');
  const achieved = dayOf() >= t.from ? (await measure(ctx, t)).achieved : 0;
  const x = await RewardTarget.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: t._id, state: 'open' },
    { $set: { state: 'cancelled', achieved, cancelledAt: new Date(), cancelledByName: ctx.userName, cancelReason: reason } },
    { returnDocument: 'after' },
  ).lean();
  if (!x) throw ApiError.conflict(`This target is already ${t.state}`);
  await tellPartner(ctx.tenantId, { _id: t.partnerId }, { type: 'portal.rewards', title: `Target cancelled: ${t.name}`, body: reason, link });
  await audit(ctx, 'rewards.target', { entity: 'RewardTarget', entityId: t._id, summary: `Cancelled the target ${t.name}: ${reason}` });
  return (await targetViews(ctx, [x]))[0];
}

/**
 * The gift of a reached target whose gift was out of stock when it closed (or whose gift order was rejected or cancelled since): its
 * direct order is made now, waiting for approval. Only one order stands at a time.
 */
export async function giveTargetGift(ctx, id) {
  const x = await RewardTarget.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!x) throw ApiError.notFound('Target not found');
  if (x.state !== 'reached' || typeOf(x) !== 'gift') throw ApiError.conflict('Only a target reached with a gift as its reward has a gift to give');
  const old = x.rewardRef?.orderId || null;
  if (old) {
    const o = await RewardOrder.findOne({ tenantId: ctx.tenantId, _id: old }).select('number state').lean();
    if (o && !['rejected', 'cancelled'].includes(o.state)) throw ApiError.conflict(`The gift order ${o.number} is made already`);
  }
  const prep = await giftPrep(ctx, x);
  const order = await withTxn(async (session) => {
    const made = await giftOrder(ctx, x, prep, session, ctx.userName);
    if (!made) throw ApiError.conflict(`${x.reward.giftName} is out of stock: add stock under Gifts › Catalogue first`);
    const moved = await RewardTarget.updateOne({ tenantId: ctx.tenantId, _id: x._id, 'rewardRef.orderId': old }, { $set: { rewardState: 'given', rewardRef: { orderId: made._id, orderNumber: made.number } } }, { session });
    if (!moved.modifiedCount) throw ApiError.conflict('This reward was given a moment ago');
    return made;
  });
  await audit(ctx, 'rewards.direct_gift', { entity: 'RewardOrder', entityId: order._id, summary: `Direct gift ${order.number} for the target ${x.name}` });
  await checkLowStock(ctx, x.reward.giftId);
  await tellStaff(ctx.tenantId, 'rewards.approve', { type: 'rewards.gift', title: 'Direct gift waiting for approval', body: `${order.name} for the target ${x.name}, ${order.number}.`, link: '/rewards?tab=gifts' }, { except: ctx.userId });
  await tellPartner(ctx.tenantId, { _id: x.partnerId }, { type: 'portal.rewards', title: `Your reward for ${x.name}`, body: `Your gift (${order.name}) is sent once the company approves it.`, link });
  return (await targetViews(ctx, [await RewardTarget.findOne({ tenantId: ctx.tenantId, _id: x._id }).lean()]))[0];
}

/** A benefit reached is marked as given by hand, with how: once. Nothing is posted to any account. */
export async function fulfilTargetReward(ctx, id, { note }) {
  const tid = assertId(id);
  const x = await RewardTarget.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: tid, state: 'reached', rewardType: 'benefit', rewardState: 'owed' },
    { $set: { rewardState: 'given', fulfilledAt: new Date(), fulfilledByName: ctx.userName, fulfilNote: note } },
    { returnDocument: 'after' },
  ).lean();
  if (!x) {
    if (!(await RewardTarget.exists({ tenantId: ctx.tenantId, _id: tid }))) throw ApiError.notFound('Target not found');
    throw ApiError.conflict('There is no benefit to mark on this target: it is not reached, or it was given already');
  }
  await audit(ctx, 'rewards.target_reward', { entity: 'RewardTarget', entityId: x._id, summary: `Marked the benefit of the target ${x.name} as given: ${note}` });
  await tellPartner(ctx.tenantId, { _id: x.partnerId }, { type: 'portal.rewards', title: `Your reward for ${x.name}`, body: `The company marked it as given: ${x.reward.benefit}.`, link });
  return (await targetViews(ctx, [x]))[0];
}

/** For the overview: targets open now, and those reached and missed whose period ended in it. */
export async function targetCounts(tenantId, { from, to } = {}) {
  return asCompany(async () => {
    const ended = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    const [open, reached, missed] = await Promise.all([
      RewardTarget.countDocuments({ tenantId, state: 'open' }),
      RewardTarget.countDocuments({ tenantId, state: 'reached', ...(from || to ? { to: ended } : {}) }),
      RewardTarget.countDocuments({ tenantId, state: 'missed', ...(from || to ? { to: ended } : {}) }),
    ]);
    return { open, reached, missed };
  });
}

// ------------------------------------------------------------------ the partner's portal

/** Its targets: the open ones, and those that ended in the last year. */
export async function portalTargets(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  await closeQuietly(ctx, { partnerId: p.id });
  return asCompany(async () => {
    const since = dayOf(new Date(Date.now() - 365 * DAY));
    const rows = await RewardTarget.find({ tenantId: ctx.tenantId, partnerId: p.id, $or: [{ state: 'open' }, { to: { $gte: since } }] }).sort({ to: -1, _id: 1 }).limit(100).lean();
    const items = await targetViews(ctx, rows);
    const ORDER = { active: 0, closing: 1, upcoming: 2, reached: 3, missed: 4, cancelled: 5 };
    items.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.state === 'active' || a.state === 'upcoming' ? a.to.localeCompare(b.to) : b.to.localeCompare(a.to)));
    // The company's people and its notes stay with the company; a gift order shows its number once it is approved (as gift orders do).
    const seen = (ref) => (ref && !['approved', 'packed', 'dispatched', 'delivered'].includes(ref.orderState) ? { ...ref, orderNumber: '' } : ref);
    return { kind: p.kind, items: items.map(({ createdByName: _c, cancelledByName: _n, partner: _p, fulfilledByName: _f, fulfilNote: _m, rewardRef, ...v }) => ({ ...v, rewardRef: seen(rewardRef) })) };
  });
}

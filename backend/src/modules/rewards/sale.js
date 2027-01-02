import { randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { assertId, can } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { nextSeq } from '../../models/core.js';
import { audit } from '../../services/audit.service.js';
import { fillRates } from '../pricing/engine.js';
import { TradePartner, TradeTransfer } from '../partners/model.js';
import { buildLines } from '../partners/common.js';
import { tellPartner } from '../partners/notices.js';
import { RewardAccount, RewardAward, RewardCoupon, RewardEntry, RewardGift, RewardGiftMove, RewardOrder } from './model.js';
import { assertNotFrozen, dayOf, ensureAccount, planAwards, settingsOf, tell, NOT_FROZEN } from './engine.js';
import { couponFor, couponsForCompanySale, discountLines, offerText } from './coupons.js';
import { checkLowStock, giftsToGive, memberAddress } from './gifts.js';

/**
 * What the company gives a distributor or dealer with a sale of its own (docs/CHANNEL_NETWORK_PLAN.md, Partner Rewards):
 *  - reward points: what the sale earns by the rules and campaigns (engine.js, counted when it is paid or dispatched), shown on the sale
 *    form before the sale is made; and bonus points the company adds on top, credited to the buyer when the sale is dispatched;
 *  - a coupon: the discount code box of the sale form (coupons.js), which lists the coupons the buyer may use;
 *  - a gift out of the gift stock: reserved when the sale is made (so it cannot be promised twice), sent with the shipment when it is
 *    dispatched, and received with it; cancelled with the sale while it is only packed;
 *  - a coupon for the buyer's next order (a one-time coupon only that buyer can use), made when the sale is dispatched, so that a sale
 *    cancelled before that gives none.
 * Bonus points need `rewards.approve` (as points added by hand do); a gift and a coupon `rewards.manage`. Like points by hand they are
 * the company's to give: a bonus stays when the buyer returns goods. Only distributors and dealers buying from the company have them.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const fmt = (n) => Math.abs(n).toLocaleString('en-IN');
const times = (name, qty) => `${name}${qty > 1 ? ` ×${qty}` : ''}`;
const rs = (paise) => `₹${(paise / 100).toLocaleString('en-IN')}`;
const dayText = (ymd) => new Date(`${ymd}T00:00:00+05:30`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0, O, 1, I: a code is read out and typed

/** A code for a coupon given with a sale, not used by any coupon yet. */
async function newCouponCode(ctx) {
  for (let i = 0; i < 8; i += 1) {
    const code = `THANKS-${Array.from({ length: 6 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('')}`;
    if (!(await RewardCoupon.exists({ tenantId: ctx.tenantId, code }))) return code;
  }
  throw ApiError.conflict('Could not make a coupon code. Try again');
}

// ------------------------------------------------------------------ the sale form asks

/** What the sale would earn its buyer by the rules (nothing when the programme is off or the lines are not ready). */
async function pointsPreview(ctx, buyer, { lines, couponCode }) {
  const none = { total: 0, lines: [], campaigns: [], tierMultiplier: 1 };
  if (!lines?.length) return none;
  let built;
  try {
    const priced = await fillRates(ctx.tenantId, { sellerId: null, buyer: { id: buyer._id, kind: buyer.kind }, lines });
    built = (await buildLines(ctx, priced, { defaultRate: true })).lines;
  } catch {
    return none; // the form says what is wrong with its lines
  }
  let sale = built;
  if (couponCode) {
    try {
      sale = discountLines(built, (await couponFor(ctx, { code: couponCode, buyerId: buyer._id, sellerId: null, lines: built })).perLine);
    } catch {
      // the coupon box says why it does not apply; the points are worked out without it
    }
  }
  const plan = await planAwards(ctx, { buyerId: buyer._id, sellerId: null, date: new Date(), lines: sale });
  if (!plan) return none;
  const byLine = new Map();
  for (const a of plan.awards) byLine.set(a.line, { name: a.name, points: (byLine.get(a.line)?.points || 0) + a.points });
  const camp = new Map(plan.names.campaigns);
  const used = [...new Set(plan.awards.map((a) => a.campaignId && String(a.campaignId)).filter(Boolean))];
  return {
    total: plan.awards.reduce((a, x) => a + x.points, 0),
    lines: [...byLine.values()],
    campaigns: used.map((id) => camp.get(id)).filter(Boolean),
    tierMultiplier: plan.tierMult || 1,
  };
}

/**
 * For the company's sale form, for one buyer: the points the sale earns, the coupons it may use and (to people who may give them)
 * the gifts in stock; `canBonus` and `canGift` say whether this person may add bonus points or a gift.
 */
export async function saleOptions(ctx, input) {
  const buyer = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(input.buyerId), kind: { $in: ['distributor', 'dealer'] } }).select('name kind status').lean();
  if (!buyer) throw ApiError.notFound('Partner not found');
  const canBonus = can(ctx, 'rewards.approve');
  const canGift = can(ctx, 'rewards.manage');
  const [s, points, coupons, gifts] = await Promise.all([
    settingsOf(ctx.tenantId),
    pointsPreview(ctx, buyer, input),
    couponsForCompanySale(ctx, buyer),
    canGift ? giftsToGive(ctx) : [],
  ]);
  return {
    enabled: s.enabled, earnWhen: s.earnWhen, canBonus, canGift, canManage: can(ctx, 'rewards.manage'),
    buyer: { id: String(buyer._id), name: buyer.name, kind: buyer.kind },
    points, coupons, gifts,
  };
}

// ------------------------------------------------------------------ making the sale

/**
 * Checks what the person gives with the sale, before its transaction: may they, and is the gift there. Returns what the sale carries
 * (nothing given: null). The gift's order number and the buyer's address are taken now, outside the transaction.
 */
export async function prepareRewards(ctx, buyer, given) {
  if (!given) return null;
  const out = {};
  const pts = Math.round(given.bonusPoints || 0);
  if (pts > 0) {
    if (!can(ctx, 'rewards.approve')) throw ApiError.forbidden('Giving bonus points needs the permission to add points in Partner Rewards');
    // A bonus is points by hand (accounts.js): a frozen account takes none, and one above the limit needs a second person.
    await assertNotFrozen(ctx.tenantId, buyer._id, { message: 'This buyer’s rewards are frozen: bonus points cannot be given. Unfreeze the account first, or leave the bonus out' });
    const limit = (await settingsOf(ctx.tenantId)).approvalLimit;
    if (limit && pts > limit) throw ApiError.badRequest(`Bonus points above ${fmt(limit)} need a second person: give them under Partner Rewards › Reward points instead, or lower the bonus`);
    out.bonusPoints = pts;
    if (given.bonusNote) out.bonusNote = given.bonusNote;
  }
  if (given.gift?.giftId) {
    if (!can(ctx, 'rewards.manage')) throw ApiError.forbidden('Giving a gift needs the permission to manage Partner Rewards');
    const qty = given.gift.qty || 1;
    const g = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: assertId(given.gift.giftId), active: true }).lean();
    if (!g) throw ApiError.badRequest('This gift is not in the catalogue any more');
    if (g.stock < qty) throw ApiError.conflict(g.stock ? `Only ${g.stock} of ${g.name} are free to give` : `${g.name} is out of stock`);
    out.gift = {
      giftId: g._id, name: g.name, photoId: g.photoId || null, qty,
      number: `DG-${String(await nextSeq(ctx.tenantId, 'rewards.direct_gift')).padStart(5, '0')}`,
      address: await memberAddress(ctx, buyer._id),
    };
  }
  if (given.coupon) {
    if (!can(ctx, 'rewards.manage')) throw ApiError.forbidden('Giving a coupon needs the permission to manage Partner Rewards');
    const c = given.coupon;
    out.coupon = {
      kind: c.kind,
      ...(c.kind === 'percent' ? { percent: c.value } : { amount: Math.max(1, Math.round(c.value * 100)) }),
      minValue: Math.round((c.minValue || 0) * 100), days: c.days || 30, code: await newCouponCode(ctx),
    };
  }
  return out.bonusPoints || out.gift || out.coupon ? out : null;
}

/** What the sale record keeps of it: the bonus, and the gift (its order is added by `giveGift`). */
export const recordOf = (r) => (r ? {
  ...(r.bonusPoints ? { bonusPoints: r.bonusPoints, ...(r.bonusNote ? { bonusNote: r.bonusNote } : {}) } : {}),
  ...(r.gift ? { gift: { giftId: r.gift.giftId, name: r.gift.name, qty: r.gift.qty } } : {}),
  ...(r.coupon ? { coupon: r.coupon } : {}),
} : undefined);

/**
 * Inside the sale's transaction: the gift is taken out of the free stock and a gift order is made, already approved (the person who
 * makes the sale gives it). It is sent with the sale and not on its own.
 */
export async function giveGift(ctx, buyer, t, g, session) {
  const stock = await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: g.giftId, active: true, stock: { $gte: g.qty } }, { $inc: { stock: -g.qty, reserved: g.qty } }, { new: true, session });
  if (!stock) {
    const now = await RewardGift.findOne({ tenantId: ctx.tenantId, _id: g.giftId }).session(session).lean();
    throw ApiError.conflict(now?.stock ? `Only ${now.stock} of ${g.name} are free to give` : `${g.name} is out of stock`);
  }
  const at = new Date();
  const [order] = await RewardOrder.create([{
    tenantId: ctx.tenantId, number: g.number, kind: 'direct', partnerId: buyer._id, giftId: g.giftId, name: g.name, photoId: g.photoId, qty: g.qty,
    reason: 'purchase', note: `With invoice ${t.number}`, address: g.address, state: 'approved', decidedAt: at, decidedBy: ctx.userId, decidedByName: ctx.userName,
    transferId: t._id, saleNumber: t.number, requestedBy: ctx.userId, requestedByName: ctx.userName,
    history: [
      { at, state: 'requested', text: `A gift with invoice ${t.number}`, byName: ctx.userName, by: 'staff' },
      { at, state: 'approved', text: 'Approved with the sale', byName: ctx.userName, by: 'staff' },
    ],
  }], { session });
  await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: g.giftId, kind: 'reserved', qty: g.qty, stock: stock.stock, reserved: stock.reserved, orderId: order._id, number: g.number, note: `With invoice ${t.number}`, by: ctx.userId, byName: ctx.userName }], { session });
  await TradeTransfer.updateOne({ tenantId: ctx.tenantId, _id: t._id }, { $set: { 'rewards.gift.orderId': order._id } }, { session });
  t.set('rewards.gift.orderId', order._id); // the sale read back for the reply carries it (it is not saved again)
  return order;
}

/** After the sale is made: the audit trail, and the buyer is told of the gift that comes with it. */
export async function toldOfSale(ctx, buyer, t, order) {
  if (!order) return;
  if (order.giftId) await checkLowStock(ctx, order.giftId);
  await audit(ctx, 'rewards.direct_gift', { entity: 'RewardOrder', entityId: order._id, summary: `Gift ${order.number} to ${buyer.name} with ${t.number}: ${times(order.name, order.qty)}` });
  await tellPartner(ctx.tenantId, { _id: buyer._id }, {
    type: 'portal.rewards', title: 'A gift comes with your order', link: '/portal/rewards?tab=orders',
    body: `${times(order.name, order.qty)} will be sent with ${t.number}. You will be told when it is dispatched.`,
  });
}

// ------------------------------------------------------------------ dispatch, cancel, receive

/** Before a sale's dispatch transaction: the buyer's points account exists, for a bonus to be added to it. */
export async function beforeDispatch(ctx, t) {
  if (t.rewards?.bonusPoints > 0 && !t.rewards.bonusAt) await ensureAccount(ctx.tenantId, t.buyerId);
}

/**
 * Inside the dispatch transaction: the bonus points are credited (a line of the points history, once), and the gift leaves with the
 * shipment, under its courier and docket. Returns what was done, for `toldOfDispatch`.
 */
export async function dispatchRewards(ctx, t, session) {
  const r = t.rewards;
  if (!r) return null;
  const out = { bonus: 0, note: r.bonusNote || '', gift: null, coupon: null };
  const at = new Date();
  if (r.bonusPoints > 0 && !r.bonusAt) {
    const pts = r.bonusPoints;
    // A frozen account takes no bonus (also one frozen after the sale was made): the goods still go, and the sale says why.
    const acc = await asCompany(() => RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: t.buyerId, ...NOT_FROZEN }, { $inc: { available: pts, earned: pts } }, { new: true, session }));
    if (!acc && (await asCompany(() => RewardAccount.exists({ tenantId: ctx.tenantId, partnerId: t.buyerId, frozen: true }).session(session)))) {
      await TradeTransfer.updateOne({ tenantId: ctx.tenantId, _id: t._id }, { $set: { 'rewards.bonusWithheldAt': at } }, { session });
      t.set('rewards.bonusWithheldAt', at);
      out.withheld = pts;
    }
    if (acc) {
      await asCompany(() => RewardEntry.create([{
        tenantId: ctx.tenantId, partnerId: t.buyerId, at, kind: 'adjusted', points: pts, balance: acc.available, qualifying: 0,
        text: `Bonus points with ${t.number}`, note: r.bonusNote || undefined, ref: { transferId: t._id, number: t.number },
        approval: { byName: ctx.userName, at, how: 'Given with the sale' }, by: ctx.userId, byName: ctx.userName,
      }], { session }));
      await TradeTransfer.updateOne({ tenantId: ctx.tenantId, _id: t._id }, { $set: { 'rewards.bonusAt': at } }, { session });
      t.set('rewards.bonusAt', at); // the sale read back for the reply carries it (it is not saved again)
      out.bonus = pts;
    }
  }
  if (r.gift?.orderId) {
    const courier = t.shipment?.courier || '';
    const docket = t.shipment?.docket || '';
    const o = await asCompany(() => RewardOrder.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: r.gift.orderId, state: 'approved' },
      {
        $set: { state: 'dispatched', carrier: courier || 'With the shipment', tracking: docket, dispatchedAt: at },
        $push: { history: { at, state: 'dispatched', text: `Sent with ${t.number}${courier ? ` by ${courier}` : ''}${docket ? ` (docket ${docket})` : ''}`, byName: ctx.userName, by: 'staff' } },
      },
      { new: true, session },
    ));
    if (o) {
      const gift = o.giftId ? await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: o.giftId }, { $inc: { reserved: -o.qty, given: o.qty } }, { new: true, session }) : null;
      if (gift) await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: o.giftId, kind: 'dispatched', qty: o.qty, stock: gift.stock, reserved: gift.reserved, orderId: o._id, number: o.number, note: `Sent with ${t.number}`, by: ctx.userId, byName: ctx.userName }], { session });
      out.gift = { number: o.number, name: o.name, qty: o.qty };
    }
  }
  if (r.coupon?.code && !r.coupon.issuedAt) {
    const c = r.coupon;
    const to = dayOf(new Date(at.getTime() + (c.days || 30) * 864e5));
    const offer = offerText({ kind: c.kind, percent: c.percent, amount: c.amount });
    const [made] = await asCompany(() => RewardCoupon.create([{
      tenantId: ctx.tenantId, code: c.code, name: `A coupon with ${t.number}`,
      description: `Given with invoice ${t.number}: ${offer} on your next order from the company${c.minValue ? `, on a purchase of ${rs(c.minValue)} or more before GST` : ''}. It can be used once.`,
      kind: c.kind, ...(c.kind === 'percent' ? { percent: c.percent } : { amount: c.amount }), minValue: c.minValue || 0, minQty: 1,
      who: 'partners', partnerIds: [t.buyerId], where: 'company', from: dayOf(at), to, limitTotal: 1, limitPerPartner: 1,
      createdBy: ctx.userId, createdByName: ctx.userName,
    }], { session }));
    await TradeTransfer.updateOne({ tenantId: ctx.tenantId, _id: t._id }, { $set: { 'rewards.coupon.couponId': made._id, 'rewards.coupon.issuedAt': at, 'rewards.coupon.to': to } }, { session });
    t.set('rewards.coupon.issuedAt', at); // the sale read back for the reply carries them (they are not saved again)
    t.set('rewards.coupon.to', to);
    out.coupon = { code: c.code, offer, to };
  }
  return out.bonus || out.withheld || out.gift || out.coupon ? out : null;
}

/** After the dispatch: the buyer is told of the bonus points, of the gift on its way and of the coupon. */
export async function toldOfDispatch(ctx, t, done) {
  if (!done) return;
  if (done.bonus) {
    await tell(ctx, t.buyerId, 'bonus', done.bonus, t.number, done.note);
    await audit(ctx, 'rewards.bonus', { entity: 'TradeTransfer', entityId: t._id, summary: `Gave ${fmt(done.bonus)} bonus reward points with ${t.number}${done.note ? ` (${done.note})` : ''}` });
  }
  if (done.withheld) {
    await audit(ctx, 'rewards.bonus_withheld', { entity: 'TradeTransfer', entityId: t._id, summary: `${fmt(done.withheld)} bonus reward points not given with ${t.number}: the partner's rewards are frozen` });
  }
  if (done.gift) {
    await tellPartner(ctx.tenantId, { _id: t.buyerId }, {
      type: 'portal.rewards', title: 'A gift is on its way to you', link: '/portal/rewards?tab=orders',
      body: `${times(done.gift.name, done.gift.qty)} comes in the shipment ${t.number}. It shows as received when you receive the shipment.`,
    });
  }
  if (done.coupon) {
    await tellPartner(ctx.tenantId, { _id: t.buyerId }, {
      type: 'portal.rewards', title: 'A coupon for your next order', link: '/portal/rewards?tab=coupons',
      body: `${done.coupon.code}: ${done.coupon.offer} on your next order from us, until ${dayText(done.coupon.to)}. Given with ${t.number}; it can be used once.`,
    });
    await audit(ctx, 'rewards.coupon', { entity: 'TradeTransfer', entityId: t._id, summary: `Gave the coupon ${done.coupon.code} (${done.coupon.offer}, until ${dayText(done.coupon.to)}) with ${t.number}` });
  }
}

/** Inside the cancel transaction (a sale not dispatched yet): the gift goes back to the free stock and its order is cancelled. */
export async function cancelRewards(ctx, t, session) {
  const id = t.rewards?.gift?.orderId;
  if (!id) return;
  const at = new Date();
  const o = await asCompany(() => RewardOrder.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: id, state: 'approved' },
    { $set: { state: 'cancelled', decidedAt: at, decisionNote: `${t.number} was cancelled` }, $push: { history: { at, state: 'cancelled', text: `Cancelled with ${t.number}`, byName: ctx.userName, by: 'staff' } } },
    { new: true, session },
  ));
  if (!o?.giftId) return;
  const gift = await RewardGift.findOneAndUpdate({ tenantId: ctx.tenantId, _id: o.giftId }, { $inc: { stock: o.qty, reserved: -o.qty } }, { new: true, session });
  if (gift) await RewardGiftMove.create([{ tenantId: ctx.tenantId, giftId: o.giftId, kind: 'released', qty: o.qty, stock: gift.stock, reserved: gift.reserved, orderId: o._id, number: o.number, note: `${t.number} was cancelled`, by: ctx.userId, byName: ctx.userName }], { session });
}

/** The buyer received the shipment: the gift that came in it is received too. */
export async function receiveRewards(ctx, t) {
  const id = t.rewards?.gift?.orderId;
  if (!id) return;
  const at = new Date();
  await asCompany(() => RewardOrder.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: id, state: 'dispatched' },
    { $set: { state: 'delivered', deliveredAt: at, deliveredBy: 'partner' }, $push: { history: { at, state: 'delivered', text: `Received with ${t.number}`, byName: ctx.userName, by: 'partner' } } },
  ));
}

// ------------------------------------------------------------------ what a sale's page shows

/**
 * For the sales' pages, by sale id: the bonus points and the gift given with it, and the points it earned by the rules (waiting for
 * payment, or counted). A sale that has none of these has no entry.
 */
export async function rewardsOf(ctx, list) {
  const ids = list.map((t) => t._id);
  const orderIds = list.map((t) => t.rewards?.gift?.orderId).filter(Boolean);
  const [orders, awards] = await asCompany(() => Promise.all([
    orderIds.length ? RewardOrder.find({ tenantId: ctx.tenantId, _id: { $in: orderIds } }).select('number state name qty').lean() : [],
    RewardAward.aggregate([
      // (an early-payment bonus still waiting is not yet points of this sale: it depends on when the sale is paid)
      { $match: { tenantId: oid(ctx.tenantId), transferId: { $in: ids }, live: true, $or: [{ state: 'counted' }, { key: { $not: /^e:/ } }] } },
      { $group: { _id: { t: '$transferId', s: '$state' }, points: { $sum: { $subtract: ['$points', '$back'] } } } },
    ]),
  ]));
  const byOrder = new Map(orders.map((o) => [String(o._id), o]));
  const out = new Map();
  for (const t of list) {
    const key = String(t._id);
    const o = t.rewards?.gift?.orderId ? byOrder.get(String(t.rewards.gift.orderId)) : null;
    const waiting = awards.find((a) => String(a._id.t) === key && a._id.s === 'waiting')?.points || 0;
    const counted = awards.find((a) => String(a._id.t) === key && a._id.s === 'counted')?.points || 0;
    const bonus = t.rewards?.bonusPoints ? { points: t.rewards.bonusPoints, note: t.rewards.bonusNote || '', given: Boolean(t.rewards.bonusAt), withheld: Boolean(t.rewards.bonusWithheldAt) } : null;
    const gift = t.rewards?.gift?.name ? { name: t.rewards.gift.name, qty: t.rewards.gift.qty || 1, number: o?.number || '', state: o?.state || 'approved' } : null;
    const c = t.rewards?.coupon;
    // The code shows once the coupon exists (when the sale is dispatched), not before.
    const coupon = c?.code ? { offer: offerText({ kind: c.kind, percent: c.percent, amount: c.amount }), minValue: c.minValue || 0, days: c.days || 30, given: Boolean(c.issuedAt), code: c.issuedAt ? c.code : '', until: c.to || null } : null;
    if (bonus || gift || coupon || waiting > 0 || counted > 0) out.set(key, { bonus, gift, coupon, points: waiting > 0 || counted > 0 ? { waiting, counted } : null });
  }
  return out;
}

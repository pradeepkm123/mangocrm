import mongoose from 'mongoose';
import { BillingDoc, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { withTxn } from '../../services/billing.service.js';
import { TradeLink, TradePartner, TradeTransfer } from '../partners/model.js';
import { tellPartner } from '../partners/notices.js';
import { RewardSettings, RewardRule, RewardCampaign, RewardAward, RewardEntry, RewardAccount, DEFAULT_TIERS } from './model.js';

/**
 * How points are earned, counted and taken back (docs/CHANNEL_NETWORK_PLAN.md phase F1).
 *  - At dispatch (partners/trade.js, inside the sale's transaction), each line of the sale gets its
 *    awards for the buyer: the base points of the rule that fits best, times the buyer's tier
 *    multiplier and the highest multiplier campaign that fits, and each bonus campaign's points.
 *  - They count once the sale is fully paid (or at once, by the setting): `settle` checks waiting
 *    awards (after a payment, on reading the points, and every 10 minutes).
 *  - A sale paid and then owing again (a payment rejected) holds its points again; a cancelled
 *    invoice drops or takes them back; an accepted return (or a credited shortage) takes back the
 *    points of the units returned (or that did not arrive).
 * Every function here works as the company: a distributor's portal request (its dispatch, its
 * decision on a return) changes its dealer's points, which the partner guard would not allow.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const same = (a, b) => a != null && b != null && String(a) === String(b);
const lc = (s) => String(s || '').trim().toLowerCase();
const IST = 5.5 * 3600_000;
export const dayOf = (d = new Date()) => new Date(new Date(d).getTime() + IST).toISOString().slice(0, 10);
const HOLD_DAYS = 180;
const DEFAULTS = { enabled: false, earnWhen: 'paid', tierBasis: 'lifetime', tiers: DEFAULT_TIERS };

export async function settingsOf(tenantId) {
  const s = await asCompany(() => RewardSettings.findOne({ tenantId, singleton: true }).lean());
  return s ? { ...DEFAULTS, ...s, tiers: s.tiers?.length ? s.tiers : DEFAULT_TIERS } : DEFAULTS;
}

/** A partner's account exists before any transaction changes it (an upsert inside two transactions at once would collide). */
export const ensureAccount = (tenantId, partnerId) => asCompany(() => RewardAccount.updateOne({ tenantId, partnerId }, { $setOnInsert: { tenantId, partnerId } }, { upsert: true }));

// ------------------------------------------------------------------ tiers

export function tierOf(s, q) {
  const tiers = [...(s.tiers?.length ? s.tiers : DEFAULT_TIERS)].sort((a, b) => a.min - b.min);
  let at = tiers[0];
  for (const t of tiers) if (q >= t.min) at = t;
  const next = tiers.find((t) => t.min > q) || null;
  const view = (t) => ({ key: t.key, name: t.name, min: t.min, multiplier: t.multiplier || 1, benefits: t.benefits || [] });
  return {
    tier: view(at),
    next: next ? { ...view(next), needed: next.min - q } : null,
    progress: next ? Math.max(0, Math.min(100, Math.floor(((q - at.min) * 100) / (next.min - at.min)))) : 100,
  };
}

/** Qualifying points by partner: the account's lifetime total, or the entries of the last 12 months. */
export async function qualifyingOf(tenantId, s, partnerIds, now = new Date()) {
  const ids = partnerIds.map(oid);
  const out = new Map(ids.map((i) => [String(i), 0]));
  if (!ids.length) return out;
  if (s.tierBasis === '12m') {
    const rows = await asCompany(() => RewardEntry.aggregate([
      { $match: { tenantId: oid(tenantId), partnerId: { $in: ids }, at: { $gte: new Date(now.getTime() - 365 * 86400_000) } } },
      { $group: { _id: '$partnerId', q: { $sum: '$qualifying' } } },
    ]));
    for (const r of rows) out.set(String(r._id), Math.max(0, r.q));
  } else {
    const rows = await asCompany(() => RewardAccount.find({ tenantId, partnerId: { $in: ids } }).select('partnerId qualifying').lean());
    for (const r of rows) out.set(String(r.partnerId), Math.max(0, r.qualifying || 0));
  }
  return out;
}

export function accountView(s, acc, q) {
  const a = acc || {};
  return {
    available: a.available || 0, waiting: a.waiting || 0, reserved: a.reserved || 0,
    earned: a.earned || 0, redeemed: a.redeemed || 0, takenBack: a.takenBack || 0,
    qualifying: q, ...tierOf(s, q),
  };
}

// ------------------------------------------------------------------ which rule and campaigns fit a line

const RANK = { product: 3, brand: 2, category: 1, all: 0 };
const inDates = (x, day) => (!x.from || x.from <= day) && (!x.to || day <= x.to);

/** A rule or campaign's products and conditions, against one line of a sale. */
export function fitsLine(x, prod, l) {
  if (x.scope === 'product' && !(x.productIds || []).some((id) => same(id, l.productId))) return false;
  if (x.scope === 'brand' && !(x.values || []).map(lc).includes(lc(prod?.brand))) return false;
  if (x.scope === 'category' && !(x.values || []).map(lc).includes(lc(prod?.category))) return false;
  if (l.qty < (x.minQty || 1)) return false;
  if (x.serialOnly && !l.serials?.length) return false;
  return true;
}

/** Whether a campaign is for this buyer at this stage (`distributorId`: a dealer's distributor now). */
export function campaignFor(c, buyerId, stage, distributorId) {
  switch (c.who) {
    case 'distributors': return stage === 'distributor';
    case 'dealers': return stage === 'dealer';
    case 'distributor': return stage === 'distributor' && same(c.partnerId, buyerId);
    case 'dealers_of': return stage === 'dealer' && same(c.partnerId, distributorId);
    case 'partners': return (c.partnerIds || []).some((id) => same(id, buyerId));
    default: return true;
  }
}
export const campaignLive = (c, day) => !c.stoppedAt && c.from <= day && day <= c.to;

/** A line's parts that earn: one per serial number, and one for units sold without serials. */
function partsOf(l, serialOnly) {
  const serials = l.serials || [];
  const rest = l.qty - serials.length;
  return [...serials.map((s) => ({ serial: s, qty: 1 })), ...(rest > 0 && !serialOnly ? [{ serial: null, qty: rest }] : [])];
}
/** `total` split over parts by quantity, whole points, the remainder to the first ones. */
function split(total, parts) {
  const n = parts.reduce((a, p) => a + p.qty, 0);
  if (!n) return parts.map(() => 0);
  const out = parts.map((p) => Math.floor((total * p.qty) / n));
  let left = total - out.reduce((a, x) => a + x, 0);
  for (let i = 0; left > 0 && i < out.length; i++, left--) out[i] += 1;
  return out;
}
const lineValue = (l) => (l.taxable != null ? l.taxable : l.qty * l.rate);

// ------------------------------------------------------------------ at dispatch

/**
 * What each line of a sale earns its buyer (nothing when the programme is off or the buyer is not a
 * distributor or dealer). Only reads: the sale form asks it for a sale not made yet (rewards/sale.js).
 */
export async function planAwards(ctx, t) {
  return asCompany(async () => {
    const s = await settingsOf(ctx.tenantId);
    if (!s.enabled) return null;
    const buyer = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: t.buyerId }).select('kind').lean();
    if (!buyer || !['distributor', 'dealer'].includes(buyer.kind)) return null;
    const stage = buyer.kind;
    const day = dayOf(t.date || new Date());
    const [rules, campaigns, products, link, q] = await Promise.all([
      RewardRule.find({ tenantId: ctx.tenantId, active: true, stages: stage }).lean(),
      RewardCampaign.find({ tenantId: ctx.tenantId, stoppedAt: null, from: { $lte: day }, to: { $gte: day } }).lean(),
      Product.find({ tenantId: ctx.tenantId, _id: { $in: t.lines.map((l) => l.productId) } }).select('brand category').lean(),
      stage === 'dealer' ? TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: t.buyerId, active: true }).select('distributorId').lean() : null,
      qualifyingOf(ctx.tenantId, s, [t.buyerId]),
    ]);
    const prod = new Map(products.map((p) => [String(p._id), p]));
    const tierMult = tierOf(s, q.get(String(t.buyerId)) || 0).tier.multiplier || 1;
    const mine = campaigns.filter((c) => campaignFor(c, t.buyerId, stage, link?.distributorId));
    const awards = [];
    t.lines.forEach((l, line) => {
      const p = prod.get(String(l.productId));
      const base = rules.filter((r) => inDates(r, day) && fitsLine(r, p, l))
        .map((r) => ({ r, pts: r.basis === 'value' ? Math.floor((lineValue(l) * r.points) / (r.per || 10000)) : r.points * (r.serialOnly ? (l.serials || []).length : l.qty) }))
        .sort((a, b) => RANK[b.r.scope] - RANK[a.r.scope] || b.pts - a.pts)[0];
      const fitting = mine.filter((c) => fitsLine(c, p, l));
      const mult = fitting.filter((c) => c.kind === 'multiplier').sort((a, b) => b.multiplier - a.multiplier)[0] || null;
      const row = (part, extra) => ({ tenantId: ctx.tenantId, partnerId: t.buyerId, stage, transferId: t._id, number: t.number, sellerId: t.sellerId || null, line, productId: l.productId, name: l.name, serial: part.serial, qty: part.qty, ...extra });
      if (base && base.pts > 0) {
        const total = Math.round(base.pts * tierMult * (mult?.multiplier || 1));
        const parts = partsOf(l, base.r.serialOnly);
        split(total, parts).forEach((pts, i) => awards.push(row(parts[i], { key: 'base', ruleId: base.r._id, campaignId: mult?._id || null, multiplier: Math.round(tierMult * (mult?.multiplier || 1) * 100) / 100, points: pts })));
      }
      for (const c of fitting.filter((x) => x.kind === 'bonus')) {
        for (const part of partsOf(l, c.serialOnly)) awards.push(row(part, { key: `c:${c._id}`, campaignId: c._id, points: c.points * part.qty }));
      }
    });
    const keep = awards.filter((a) => a.points > 0);
    if (!keep.length) return null;
    return { s, stage, tierMult, awards: keep, names: { rules: rules.map((r) => [String(r._id), r.name]), campaigns: campaigns.map((c) => [String(c._id), c.name]) } };
  });
}

/**
 * Before the sale's dispatch transaction: what each of its lines earns its buyer (nothing when the
 * programme is off or the buyer is not a distributor or dealer). Read outside the transaction.
 */
export async function planDispatch(ctx, t) {
  const plan = await planAwards(ctx, t);
  if (plan) await ensureAccount(ctx.tenantId, t.buyerId);
  return plan;
}

/**
 * Inside the dispatch transaction: the awards are saved (a unit's points already taken at this stage
 * by the same source are not given again) and, if points count at dispatch, counted at once.
 */
export async function saveDispatch(ctx, t, plan, session) {
  if (!plan) return null;
  return asCompany(async () => {
    const serials = plan.awards.filter((a) => a.serial).map((a) => a.serial);
    const taken = serials.length
      ? new Set((await RewardAward.find({ tenantId: ctx.tenantId, stage: plan.stage, live: true, serial: { $in: serials } }).select('key serial').session(session).lean()).map((a) => `${a.key}|${a.serial}`))
      : new Set();
    const rows = plan.awards.filter((a) => !a.serial || !taken.has(`${a.key}|${a.serial}`));
    if (!rows.length) return null;
    const saved = await RewardAward.insertMany(rows, { session });
    const pts = saved.reduce((a, x) => a + x.points, 0);
    if (plan.s.earnWhen === 'dispatched') return countAwards(ctx, t, saved, session, { from: 'new', how: 'Counted when the sale was dispatched', names: plan.names });
    await RewardAccount.updateOne({ tenantId: ctx.tenantId, partnerId: t.buyerId }, { $inc: { waiting: pts } }, { session });
    return { waiting: pts, partnerId: t.buyerId, number: t.number };
  });
}

/** Names of the rules and campaigns of some awards, for their ledger entry. */
async function namesOf(ctx, awards, given) {
  const rules = new Map(given?.rules || []);
  const camps = new Map(given?.campaigns || []);
  const ruleIds = [...new Set(awards.map((a) => a.ruleId).filter(Boolean).map(String))];
  const campIds = [...new Set(awards.map((a) => a.campaignId).filter(Boolean).map(String))];
  const needR = ruleIds.filter((x) => !rules.has(x));
  const needC = campIds.filter((x) => !camps.has(x));
  if (needR.length) for (const r of await RewardRule.find({ tenantId: ctx.tenantId, _id: { $in: needR } }).select('name').lean()) rules.set(String(r._id), r.name);
  if (needC.length) for (const c of await RewardCampaign.find({ tenantId: ctx.tenantId, _id: { $in: needC } }).select('name').lean()) camps.set(String(c._id), c.name);
  return { rules: ruleIds.map((id) => ({ id: oid(id), name: rules.get(id) || '' })), campaigns: campIds.map((id) => ({ id: oid(id), name: camps.get(id) || '' })) };
}

/** The items of an entry: per line, the quantity and the points. */
function itemsOf(awards, pointsOf) {
  const by = new Map();
  for (const a of awards) {
    const k = a.line;
    const x = by.get(k) || { name: a.name, units: new Set(), qty: 0, points: 0 };
    // Each unit once, whichever sources it earned from (base points and campaigns share a unit).
    const unit = a.serial || 'rest';
    if (!x.units.has(unit)) { x.units.add(unit); x.qty += a.qty; }
    x.points += pointsOf(a);
    by.set(k, x);
  }
  return [...by.values()].map((x) => ({ name: x.name, qty: x.qty, points: x.points }));
}

/**
 * Counts awards of one sale into its buyer's points: the awards first (only those still in the state
 * expected, so two settles at once count them once), then the account and one entry.
 */
async function countAwards(ctx, t, awards, session, { from, how, onPaid = false, names } = {}) {
  const live = awards.filter((a) => a.points - (a.back || 0) > 0);
  const pts = live.reduce((a, x) => a + x.points - (x.back || 0), 0);
  const entryId = new mongoose.Types.ObjectId();
  const now = new Date();
  const ids = awards.map((a) => a._id);
  if (from !== 'new') {
    const r = await RewardAward.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids }, state: 'waiting', live: true }, { $set: { state: 'counted', countedAt: now, entryId, onPaid } }, { session });
    if (r.modifiedCount !== ids.length) throw ApiError.conflict('These points changed a moment ago');
  } else {
    await RewardAward.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids } }, { $set: { state: 'counted', countedAt: now, entryId, onPaid } }, { session });
  }
  if (pts <= 0) return null;
  const acc = await RewardAccount.findOneAndUpdate(
    { tenantId: ctx.tenantId, partnerId: t.buyerId },
    { $inc: { available: pts, earned: pts, qualifying: pts, ...(from === 'new' ? {} : { waiting: -pts }) } },
    { new: true, session },
  );
  const n = await namesOf(ctx, live, names);
  const serials = live.map((a) => a.serial).filter(Boolean);
  await RewardEntry.create([{
    _id: entryId, tenantId: ctx.tenantId, partnerId: t.buyerId, at: now, kind: 'earned', points: pts, balance: acc.available, qualifying: pts,
    text: `Purchase on ${t.number}`, ref: { transferId: t._id, number: t.number }, rules: n.rules, campaigns: n.campaigns,
    serials: serials.length ? [...new Set(serials)] : undefined, items: itemsOf(live, (a) => a.points - (a.back || 0)),
    approval: { how, at: now },
  }], { session });
  return { counted: pts, partnerId: t.buyerId, number: t.number };
}

// ------------------------------------------------------------------ settling: paid, unpaid again, cancelled

const paidUp = (t, inv) => {
  const total = t.totals?.grandTotal || 0;
  if (t.sellerId) return (t.paid || 0) + (t.credited || 0) >= total;
  return Boolean(inv) && inv.status !== 'Cancelled' && (inv.amountPaid || 0) + (inv.amountCredited || 0) >= (inv.totals?.grandTotal || total);
};
const cancelledInv = (t, inv) => !t.sellerId && (!inv || inv.status === 'Cancelled');

async function salesOf(ctx, transferIds) {
  const ts = await TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: transferIds } }).select('number sellerId buyerId invoiceId totals paid credited state').lean();
  const invIds = ts.map((t) => t.invoiceId).filter(Boolean);
  const invs = invIds.length ? await BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: invIds } }).select('status totals amountPaid amountCredited').lean() : [];
  const inv = new Map(invs.map((d) => [String(d._id), d]));
  return ts.map((t) => ({ t, inv: t.invoiceId ? inv.get(String(t.invoiceId)) : null }));
}

/** Points of one sale leave the partner's points: held again (unpaid), or taken back (invoice cancelled). */
async function unCount(ctx, t, awards, session, { kind, text }) {
  const pts = awards.reduce((a, x) => a + x.points - (x.back || 0), 0);
  const ids = awards.map((a) => a._id);
  const set = kind === 'held' ? { state: 'waiting', onPaid: false, countedAt: null, entryId: null } : { state: 'taken_back', live: false };
  const r = await RewardAward.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids }, state: 'counted' }, { $set: set }, { session });
  if (r.modifiedCount !== ids.length) throw ApiError.conflict('These points changed a moment ago');
  if (pts <= 0) return null;
  const inc = kind === 'held' ? { available: -pts, earned: -pts, qualifying: -pts, waiting: pts } : { available: -pts, takenBack: pts, qualifying: -pts };
  const acc = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: t.buyerId }, { $inc: inc }, { new: true, session });
  const serials = awards.map((a) => a.serial).filter(Boolean);
  await RewardEntry.create([{
    tenantId: ctx.tenantId, partnerId: t.buyerId, kind, points: -pts, balance: acc.available, qualifying: -pts, text,
    ref: { transferId: t._id, number: t.number }, serials: serials.length ? [...new Set(serials)] : undefined,
    items: itemsOf(awards, (a) => a.points - (a.back || 0)), approval: { how: text, at: new Date() },
  }], { session });
  return pts;
}

/**
 * Waiting awards whose sale is now fully paid are counted (or all of them, if points count at
 * dispatch); those whose invoice was cancelled are dropped. Points counted on payment in the last
 * 180 days whose sale owes again are held; those whose invoice was cancelled are taken back.
 * `partnerId` or `transferIds` narrow it; nothing narrows it in the 10-minute run.
 */
export async function settle(ctx, { partnerId, transferIds, now = new Date() } = {}) {
  return asCompany(async () => {
    const s = await settingsOf(ctx.tenantId);
    const narrow = { ...(partnerId ? { partnerId: oid(partnerId) } : {}), ...(transferIds?.length ? { transferId: { $in: transferIds.map(oid) } } : {}) };
    const [waiting, counted] = await Promise.all([
      RewardAward.find({ tenantId: ctx.tenantId, state: 'waiting', live: true, ...narrow }).select('transferId').lean(),
      RewardAward.find({ tenantId: ctx.tenantId, state: 'counted', live: true, onPaid: true, countedAt: { $gte: new Date(now.getTime() - HOLD_DAYS * 86400_000) }, ...narrow }).select('transferId').lean(),
    ]);
    const ids = [...new Set([...waiting, ...counted].map((a) => String(a.transferId)))];
    if (!ids.length) return { counted: 0, held: 0, dropped: 0 };
    const sales = await salesOf(ctx, ids);
    const waitingOn = new Set(waiting.map((a) => String(a.transferId)));
    const countedOn = new Set(counted.map((a) => String(a.transferId)));
    const out = { counted: 0, held: 0, dropped: 0, failed: 0 };
    const notices = [];
    // Each sale on its own: one that fails (or that another settle took a moment ago) does not stop the rest.
    const each = async (fn) => {
      try {
        await fn();
      } catch {
        out.failed += 1;
      }
    };
    for (const { t, inv } of sales) {
      const k = String(t._id);
      const cancelled = cancelledInv(t, inv);
      const paid = paidUp(t, inv);
      if (waitingOn.has(k) && (cancelled || paid || s.earnWhen === 'dispatched')) {
        await each(() => withTxn(async (session) => {
          const list = await RewardAward.find({ tenantId: ctx.tenantId, transferId: t._id, state: 'waiting', live: true }).session(session);
          if (!list.length) return;
          if (cancelled) {
            const pts = list.reduce((a, x) => a + x.points - (x.back || 0), 0);
            const r = await RewardAward.updateMany({ tenantId: ctx.tenantId, _id: { $in: list.map((a) => a._id) }, state: 'waiting' }, { $set: { state: 'dropped', live: false } }, { session });
            if (r.modifiedCount !== list.length) throw ApiError.conflict('These points changed a moment ago');
            await RewardAccount.updateOne({ tenantId: ctx.tenantId, partnerId: t.buyerId }, { $inc: { waiting: -pts } }, { session });
            out.dropped += pts;
          } else {
            const r = await countAwards(ctx, t, list, session, { from: 'waiting', onPaid: s.earnWhen === 'paid', how: s.earnWhen === 'paid' ? 'Counted when the sale was fully paid' : 'Counted when the sale was dispatched' });
            if (r) { out.counted += r.counted; notices.push({ t, kind: 'counted', pts: r.counted }); }
          }
        }));
      }
      if (countedOn.has(k) && (cancelled || !paid)) {
        await each(() => withTxn(async (session) => {
          const list = await RewardAward.find({ tenantId: ctx.tenantId, transferId: t._id, state: 'counted', live: true, onPaid: true }).session(session);
          if (!list.length) return;
          const pts = await unCount(ctx, t, list, session, cancelled
            ? { kind: 'taken_back', text: `Invoice ${t.number} was cancelled` }
            : { kind: 'held', text: `${t.number} is not fully paid any more (a payment was rejected): held until it is` });
          if (pts) { out.held += pts; notices.push({ t, kind: cancelled ? 'taken_back' : 'held', pts }); }
        }));
      }
    }
    for (const x of notices) await tell(ctx, x.t.buyerId, x.kind, x.pts, x.t.number);
    return out;
  });
}

/** After a sale or payment: settle without failing the request that caused it. */
export async function settleQuietly(ctx, opts) {
  try {
    return await settle(ctx, opts);
  } catch {
    return null;
  }
}

const fmt = (n) => Math.abs(n).toLocaleString('en-IN');
export async function tell(ctx, partnerId, kind, pts, number, note) {
  const words = {
    // Bonus points the company gave with a sale (rewards/sale.js): theirs at once.
    bonus: [`${fmt(pts)} bonus reward points`, `With ${number}${note ? `: ${note}` : ''}. They are yours to spend on gifts.`],
    counted: [`${fmt(pts)} reward points earned`, `On ${number}. They are yours to spend on gifts.`],
    waiting: [`${fmt(pts)} reward points waiting`, `On ${number}. They count once it is fully paid.`],
    held: [`${fmt(pts)} reward points held`, `${number} is not fully paid any more; the points count again once it is.`],
    taken_back: [`${fmt(pts)} reward points taken back`, `On ${number}.`],
    added: [`${fmt(pts)} reward points added`, 'Added by the company: see your points history for why.'],
    taken: [`${fmt(pts)} reward points taken`, 'Taken by the company: see your points history for why.'],
  }[kind];
  if (!words) return;
  await tellPartner(ctx.tenantId, { _id: partnerId }, { type: 'portal.rewards', title: words[0], body: words[1], link: '/portal/rewards' });
}

// ------------------------------------------------------------------ returns

/**
 * Inside an accepted return's transaction: the returned units' points come back. By serial number;
 * for a line without serials, in proportion to the quantity returned. Points still waiting for them
 * are dropped; counted ones are taken back in one entry. The same for a credited shortage (J3): the
 * goods that did not arrive earn nothing.
 * A note line names the sale line it came off (`line`); an older one, its product's lines in order.
 * One note may take from one award twice (the same product on two of its lines): what it took so far
 * counts, and each award is written once, with all of it.
 */
export async function onReturn(ctx, r, t, session) {
  const short = r.kind === 'shortage';
  return asCompany(async () => {
    const awards = await RewardAward.find({ tenantId: ctx.tenantId, transferId: t._id, live: true }).session(session);
    if (!awards.length) return null;
    const serials = new Set(r.lines.flatMap((l) => l.serials || []));
    const took = new Map(); // award id → { a, take: units of it back on this note }
    const hit = (a, take) => {
      const h = took.get(String(a._id)) || { a, take: 0 };
      h.take += take;
      took.set(String(a._id), h);
    };
    for (const a of awards.filter((x) => x.serial && serials.has(x.serial))) hit(a, 1);
    for (const rl of r.lines) {
      let q = rl.qty - (rl.serials?.length || 0);
      const lines = Number.isInteger(rl.line) ? [rl.line] : t.lines.map((_, i) => i);
      for (const i of lines) {
        if (q <= 0) break;
        if (!t.lines[i] || !same(t.lines[i].productId, rl.productId)) continue;
        const group = awards.filter((x) => !x.serial && x.line === i);
        if (!group.length) continue;
        const take = Math.min(...group.map((a) => a.qty - a.returnedQty - (took.get(String(a._id))?.take || 0)), q);
        if (take <= 0) continue;
        q -= take;
        for (const a of group) hit(a, take);
      }
    }
    const hits = [...took.values()].map(({ a, take }) => {
      if (a.serial) return { a, back: a.points - a.back, take: 1, full: true };
      const returned = a.returnedQty + take;
      return { a, back: Math.round((a.points * returned) / a.qty) - a.back, take, full: returned >= a.qty };
    });
    if (!hits.length) return null;
    let fromCounted = 0;
    let fromWaiting = 0;
    for (const h of hits) {
      if (h.a.state === 'counted') fromCounted += h.back; else fromWaiting += h.back;
      const set = { back: h.a.back + h.back, ...(h.a.serial ? {} : { returnedQty: h.a.returnedQty + h.take }), ...(h.full ? { live: false, state: h.a.state === 'counted' ? 'taken_back' : 'dropped' } : {}) };
      await RewardAward.updateOne({ tenantId: ctx.tenantId, _id: h.a._id }, { $set: set }, { session });
    }
    if (fromWaiting) await RewardAccount.updateOne({ tenantId: ctx.tenantId, partnerId: t.buyerId }, { $inc: { waiting: -fromWaiting } }, { session });
    if (fromCounted > 0) {
      const acc = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: t.buyerId }, { $inc: { available: -fromCounted, takenBack: fromCounted, qualifying: -fromCounted } }, { new: true, session });
      const counted = hits.filter((h) => h.a.state === 'counted' && h.back > 0);
      const sers = counted.map((h) => h.a.serial).filter(Boolean);
      // Per line: the units returned (each once, whatever it earned from) and the points they take back.
      const byLine = new Map();
      for (const h of counted) {
        const x = byLine.get(h.a.line) || { name: h.a.name, units: new Set(), qty: 0, points: 0 };
        const unit = h.a.serial || 'rest';
        if (!x.units.has(unit)) { x.units.add(unit); x.qty += h.take; }
        x.points += h.back;
        byLine.set(h.a.line, x);
      }
      await RewardEntry.create([{
        tenantId: ctx.tenantId, partnerId: t.buyerId, kind: 'taken_back', points: -fromCounted, balance: acc.available, qualifying: -fromCounted,
        text: short ? `Did not arrive: ${r.number} on ${t.number}` : `Returned products: ${r.number} against ${t.number}`, ref: { transferId: t._id, number: t.number, returnId: r._id, returnNumber: r.number },
        serials: sers.length ? [...new Set(sers)] : undefined, items: [...byLine.values()].map((x) => ({ name: x.name, qty: x.qty, points: x.points })),
        approval: { how: short ? 'Taken back when the shortage was credited' : 'Taken back when the return was accepted', at: new Date() },
      }], { session });
    }
    return { partnerId: t.buyerId, takenBack: fromCounted, dropped: fromWaiting, number: r.number };
  });
}

// ------------------------------------------------------------------ by hand

/** The Super Admin adds or takes points, with the reason (13.4: who approved it). */
export async function adjust(ctx, partnerId, { points, reason, qualifying }) {
  await ensureAccount(ctx.tenantId, partnerId);
  return asCompany(() => withTxn(async (session) => {
    const q = qualifying ? points : 0;
    const inc = points > 0 ? { available: points, earned: points, qualifying: q } : { available: points, takenBack: -points, qualifying: q };
    const acc = await RewardAccount.findOneAndUpdate(
      { tenantId: ctx.tenantId, partnerId, ...(points < 0 ? { available: { $gte: -points } } : {}) },
      { $inc: inc }, { new: true, session },
    );
    if (!acc) {
      const now = await RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId }).session(session).lean();
      throw ApiError.conflict(`Only ${fmt(now?.available || 0)} points are available to take`);
    }
    const [e] = await RewardEntry.create([{
      tenantId: ctx.tenantId, partnerId, kind: 'adjusted', points, balance: acc.available, qualifying: q,
      text: points > 0 ? 'Points added by the company' : 'Points taken by the company', note: reason,
      approval: { byName: ctx.userName, at: new Date(), how: points > 0 ? 'Added by hand' : 'Taken by hand' }, by: ctx.userId, byName: ctx.userName,
    }], { session });
    return e;
  }));
}

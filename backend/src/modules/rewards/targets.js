import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { withTxn } from '../../services/billing.service.js';
import { RetailSale, ReturnNote, TradeLink, TradePartner, TradeTransfer } from '../partners/model.js';
import { me, partnerNames } from '../partners/common.js';
import { CREDITED, creditedLines } from '../partners/downstream.js';
import { rs, tellPartner } from '../partners/notices.js';
import { RewardAccount, RewardEntry, RewardTarget } from './model.js';
import { dayOf, ensureAccount } from './engine.js';

/**
 * Partner Rewards sales targets (docs/CHANNEL_NETWORK_PLAN.md phase F4). A target is for one
 * distributor or dealer over a period, on what it buys, a distributor's sales to its dealers, or
 * sales to end customers, by value before GST or by units, optionally of some products. Progress is
 * worked out when it is read; when the period has ended (the job below, and on reading) a target
 * reached gives its bonus points once, in the same transaction, and one not reached is missed.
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
const BASIS_WORDS = { purchases: 'what you buy', downstream: 'your sales to your dealers', end_customer: 'sales to end customers' };

const stateOf = (x, day = dayOf()) => (x.state !== 'open' ? x.state : day < x.from ? 'upcoming' : day > x.to ? 'closing' : 'active');

// ------------------------------------------------------------------ progress

/** Lines of what counts, each { productId, qty, value } (returns below zero), and what is billed but not yet dispatched. */
async function linesOf(ctx, x) {
  const from = startOf(x.from);
  const to = endOf(x.to);
  const done = [];
  const pending = [];
  if (x.basis === 'purchases' || x.basis === 'downstream') {
    const side = x.basis === 'purchases' ? { buyerId: x.partnerId } : { sellerId: x.partnerId };
    const sales = await TradeTransfer.find({ tenantId: ctx.tenantId, ...side, date: { $gte: from, $lt: to }, state: { $in: ['packed', 'dispatched', 'received'] } }).select('state lines.productId lines.qty lines.taxable').lean();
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
    let windows;
    if ((await TradePartner.findOne({ tenantId: ctx.tenantId, _id: x.partnerId }).select('kind').lean())?.kind === 'distributor') {
      const links = await TradeLink.find({ tenantId: ctx.tenantId, distributorId: x.partnerId, createdAt: { $lt: to }, $or: [{ active: true }, { endedAt: { $gte: from } }] }).select('dealerId createdAt endedAt active').lean();
      windows = links.map((k) => ({ dealerId: k.dealerId, date: { $gte: new Date(Math.max(from, k.createdAt)), $lt: new Date(k.active || !k.endedAt ? to : Math.min(to, k.endedAt)) } }));
    } else {
      windows = [{ dealerId: x.partnerId, date: { $gte: from, $lt: to } }];
    }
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

// ------------------------------------------------------------------ closing

/**
 * Targets whose period has ended: reached (the bonus points given once, with the ledger entry, in
 * one transaction) or missed. Run by the job, and before targets are read.
 */
export async function closeTargets(ctx, { now = new Date(), partnerId } = {}) {
  return asCompany(async () => {
    const day = dayOf(now);
    const due = await RewardTarget.find({ tenantId: ctx.tenantId, state: 'open', to: { $lt: day }, ...(partnerId ? { partnerId } : {}) }).sort({ to: 1 }).limit(200).lean();
    const closed = [];
    for (const x of due) {
      const { achieved } = await measure(ctx, x);
      const reached = achieved >= x.goal;
      if (reached) await ensureAccount(ctx.tenantId, x.partnerId);
      const done = await withTxn(async (session) => {
        // Closed once: a second run at the same time finds it closed and leaves it.
        const t = await RewardTarget.findOneAndUpdate({ tenantId: ctx.tenantId, _id: x._id, state: 'open' }, { $set: { state: reached ? 'reached' : 'missed', achieved, closedAt: new Date() } }, { new: true, session });
        if (!t) return null;
        if (reached) {
          const acc = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: x.partnerId }, { $inc: { available: x.points, earned: x.points } }, { new: true, session });
          const [e] = await RewardEntry.create([{
            tenantId: ctx.tenantId, partnerId: x.partnerId, kind: 'target', points: x.points, balance: acc.available, qualifying: 0,
            text: `Target reached: ${x.name}`.slice(0, 300), note: `${amountText(x, achieved)} of ${amountText(x, x.goal)}, ${x.from} to ${x.to}`,
            ref: { targetId: x._id }, approval: { how: 'Given when the target was reached', at: new Date() },
          }], { session });
          await RewardTarget.updateOne({ tenantId: ctx.tenantId, _id: x._id }, { $set: { entryId: e._id } }, { session });
        }
        return t;
      });
      if (!done) continue;
      closed.push({ id: String(x._id), state: done.state, achieved });
      await tellPartner(ctx.tenantId, { _id: x.partnerId }, reached
        ? { type: 'portal.rewards', title: `Target reached: ${x.name}`, body: `${amountText(x, achieved)} of ${amountText(x, x.goal)}. ${fmtN(x.points)} bonus points are yours.`, link: '/portal/rewards?tab=targets' }
        : { type: 'portal.rewards', title: `Target missed: ${x.name}`, body: `${amountText(x, achieved)} of ${amountText(x, x.goal)} by ${x.to}.`, link: '/portal/rewards?tab=targets' });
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
  const [partners, names, measures] = await Promise.all([
    partnerNames(ctx.tenantId, rows.map((x) => x.partnerId)),
    (async () => {
      const ids = [...new Set(rows.flatMap((x) => (x.productIds || []).map(String)))];
      if (!ids.length) return new Map();
      const ps = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name').lean();
      return new Map(ps.map((p) => [String(p._id), p.name]));
    })(),
    Promise.all(rows.map((x) => (x.state === 'open' && day >= x.from ? measure(ctx, x) : null))),
  ]);
  return rows.map((x, i) => {
    const m = measures[i];
    const achieved = x.state === 'open' ? m?.achieved || 0 : x.achieved || 0;
    const state = stateOf(x, day);
    return {
      id: String(x._id), name: x.name, description: x.description || '',
      partner: { id: String(x.partnerId), name: partners.get(String(x.partnerId))?.name || '—', kind: partners.get(String(x.partnerId))?.kind || null },
      basis: x.basis, measure: x.measure, scope: x.scope, values: x.values || [], products: (x.productIds || []).map((p) => ({ id: String(p), name: names.get(String(p)) || '—' })),
      from: x.from, to: x.to, goal: x.goal, points: x.points, state,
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
  if (q.state && q.state !== 'all') f.state = q.state;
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
  if (x.scope === 'product') {
    const ids = (x.productIds || []).map(String);
    if (!ids.length) throw ApiError.badRequest('Choose the products it is for');
    if ((await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: ids } })) !== new Set(ids).size) throw ApiError.badRequest('One of the products was not found');
  }
  if (['brand', 'category'].includes(x.scope) && !x.values?.length) throw ApiError.badRequest(`Choose the ${x.scope === 'brand' ? 'brands' : 'categories'} it is for`);
}

const clean = (x) => ({ ...x, productIds: x.scope === 'product' ? x.productIds || [] : [], values: ['brand', 'category'].includes(x.scope) ? x.values || [] : [] });

/** One target for each partner chosen, on the same terms; each is told. */
export async function createTargets(ctx, input) {
  const ids = [...new Set(input.partnerIds.map(String))];
  const partners = await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) }, kind: { $in: ['distributor', 'dealer'] } }).select('name kind').lean();
  if (partners.length !== ids.length) throw ApiError.badRequest('Choose distributors and dealers of your network');
  const { partnerIds: _drop, ...terms } = input;
  const x = clean({ ...terms, goal: goalOf(input.measure, input.goal) });
  await checkTerms(ctx, x, partners);
  const rows = await RewardTarget.insertMany(partners.map((p) => ({ ...x, tenantId: ctx.tenantId, partnerId: p._id, createdBy: ctx.userId, createdByName: ctx.userName })));
  for (const t of rows) {
    const p = partners.find((y) => same(y._id, t.partnerId));
    const what = x.basis === 'end_customer' && p.kind === 'distributor' ? "your dealers' sales to end customers" : BASIS_WORDS[x.basis];
    await tellPartner(ctx.tenantId, { _id: t.partnerId }, { type: 'portal.rewards', title: `New target: ${t.name}`, body: `Reach ${amountText(t, t.goal)} in ${what} from ${t.from} to ${t.to} for ${fmtN(t.points)} bonus points.`, link: '/portal/rewards?tab=targets' });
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
  const next = { ...input };
  if (input.goal !== undefined || input.measure !== undefined) next.goal = goalOf(input.measure || t.measure, input.goal !== undefined ? input.goal : t.measure === 'value' ? t.goal / 100 : t.goal);
  t.set(next);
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
    { new: true },
  ).lean();
  if (!x) throw ApiError.conflict(`This target is already ${t.state}`);
  await tellPartner(ctx.tenantId, { _id: t.partnerId }, { type: 'portal.rewards', title: `Target cancelled: ${t.name}`, body: reason, link: '/portal/rewards?tab=targets' });
  await audit(ctx, 'rewards.target', { entity: 'RewardTarget', entityId: t._id, summary: `Cancelled the target ${t.name}: ${reason}` });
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
    return { kind: p.kind, items: items.map(({ createdByName: _c, cancelledByName: _n, partner: _p, ...v }) => v) };
  });
}

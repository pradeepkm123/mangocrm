import mongoose from 'mongoose';
import { assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import { nextSeq } from '../../models/core.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { withTxn } from '../../services/billing.service.js';
import { TradePartner } from '../partners/model.js';
import { partnerNames, tellStaff } from '../partners/common.js';
import { tellPartner } from '../partners/notices.js';
import { RewardAccount, RewardAdjustment, RewardEntry } from './model.js';
import { adjust, adjustIn, assertNotFrozen, ensureAccount, settingsOf, tell, FROZEN_CREDIT, NOT_FROZEN } from './engine.js';
import { expiredOfLine } from './expiry.js';

/**
 * The company's hand on a partner's rewards (docs/CHANNEL_NETWORK_PLAN.md phase F; all of it needs rewards.approve):
 *  - freeze and unfreeze, with a reason: a frozen account asks for no gifts, uses no points coupon and takes no points by
 *    hand; what it earns is still recorded. `assertNotFrozen` (engine.js) is the guard the other parts call;
 *  - points added or taken for many partners at once, each in its own transaction, with a result for each;
 *  - one hand entry (or a bonus given with a sale) reversed once, by a linked opposite entry, never below zero;
 *  - above the company's limit (Settings), a second person approves or rejects before anything moves; the one who asked can
 *    only withdraw it.
 */

export { assertNotFrozen, NOT_FROZEN };

export const BULK_MAX = 500;
const NETWORK = ['distributor', 'dealer'];
const fmt = (n) => Math.abs(n).toLocaleString('en-IN');
const pageOf = (q) => ({ page: q.page || 1, limit: q.limit || 25, skip: ((q.page || 1) - 1) * (q.limit || 25) });
const addedWords = (points) => `${points > 0 ? 'add' : 'take'} ${fmt(points)} points`;

async function partnerOf(ctx, id) {
  const p = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(String(id)), kind: { $in: NETWORK } }).select('name kind status').lean();
  if (!p) throw ApiError.notFound('Partner not found');
  return p;
}

// ------------------------------------------------------------------ freeze

/** What the member sheet and the partner's page show (the partner sees the reason, not the person's name). */
export const frozenView = (a, { portal = false } = {}) => (a?.frozen ? { reason: a.frozenReason || '', since: a.frozenAt || null, ...(portal ? {} : { byName: a.frozenByName || '' }) } : null);

export async function setFrozen(ctx, partnerId, frozen, { reason }) {
  const p = await partnerOf(ctx, partnerId);
  await ensureAccount(ctx.tenantId, p._id);
  const change = frozen
    ? { $set: { frozen: true, frozenAt: new Date(), frozenByName: ctx.userName, frozenReason: reason } }
    : { $set: { frozen: false }, $unset: { frozenAt: 1, frozenByName: 1, frozenReason: 1 } };
  const a = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId: p._id, frozen: frozen ? { $ne: true } : true }, change, { new: true });
  if (!a) throw ApiError.conflict(frozen ? `${p.name}'s rewards are already frozen` : `${p.name}'s rewards are not frozen`);
  await audit(ctx, frozen ? 'rewards.freeze' : 'rewards.unfreeze', { entity: 'TradePartner', entityId: p._id, summary: `${frozen ? 'Froze' : 'Unfroze'} the rewards of ${p.name}: ${reason}` });
  const why = reason.replace(/[.\s]+$/, '');
  const told = await tellPartner(ctx.tenantId, { _id: p._id }, frozen
    ? { type: 'portal.rewards', title: 'Your rewards are frozen', body: `${why}. You cannot ask for gifts or use points coupons until the company unfreezes them. Points you earn are still recorded.`, link: '/portal/rewards' }
    : { type: 'portal.rewards', title: 'Your rewards are active again', body: `${why}. You can ask for gifts again.`, link: '/portal/rewards' });
  // `told`: how many portal logins were told (none: the screen says the partner must be told some other way).
  return { partnerId: String(p._id), frozen: frozenView(a), told };
}

// ------------------------------------------------------------------ points by hand above the limit: a second person

export async function needsSecond(ctx, points) {
  const limit = (await settingsOf(ctx.tenantId)).approvalLimit;
  return Boolean(limit) && Math.abs(points) > limit;
}

/** Why it could not be applied now (the approval checks again): a frozen account takes no credit, and a take needs the points. */
async function checkPossible(ctx, partnerId, points) {
  const a = await RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId }).select('frozen available').lean();
  if (points > 0 && a?.frozen) throw ApiError.conflict(FROZEN_CREDIT);
  if (points < 0 && (a?.available || 0) < -points) throw ApiError.conflict(`Only ${fmt(a?.available || 0)} points are available to take`);
}

const adjustmentView = (a, names, userId) => ({
  id: String(a._id), partner: { id: String(a.partnerId), name: names.get(String(a.partnerId))?.name || '—', kind: names.get(String(a.partnerId))?.kind || null },
  points: a.points, qualifying: Boolean(a.qualifying), reason: a.reason, batchId: a.batchId || null, reversalOf: a.reversalOf ? String(a.reversalOf) : null,
  state: a.state, requestedByName: a.requestedByName || '', requestedAt: a.createdAt, mine: String(a.requestedBy) === String(userId),
  decidedByName: a.decidedByName || '', decidedAt: a.decidedAt || null, decisionReason: a.decisionReason || '',
});
const viewOne = async (ctx, a) => adjustmentView(a, await partnerNames(ctx.tenantId, [a.partnerId]), ctx.userId);

/** Keeps a request for the second person (nothing moves yet). `quiet`: a batch tells the approvers once, not per partner. */
export async function askSecond(ctx, p, { points, reason, qualifying = false, batchId, reversalOf }, { quiet = false } = {}) {
  await checkPossible(ctx, p._id, points);
  let a;
  try {
    [a] = await RewardAdjustment.create([{ tenantId: ctx.tenantId, partnerId: p._id, points, qualifying, reason, batchId, reversalOf, requestedBy: ctx.userId, requestedByName: ctx.userName }]);
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict('A reversal of this line is already waiting for a second person');
    throw e;
  }
  await audit(ctx, 'rewards.adjust_request', { entity: 'TradePartner', entityId: p._id, summary: `Asked to ${reversalOf ? 'reverse a points line' : addedWords(points)}${reversalOf ? ` (${addedWords(points)})` : ''} for ${p.name}, waiting for a second person: ${reason}` });
  if (!quiet) await tellApprovers(ctx, `${ctx.userName} asked to ${addedWords(points)} for ${p.name}. Another person with the approve right decides it.`);
  return { pending: true, adjustment: await viewOne(ctx, a.toObject()) };
}

const tellApprovers = (ctx, body) => tellStaff(ctx.tenantId, 'rewards.approve', { type: 'rewards.points', title: 'Points waiting for a second person', body, link: '/rewards?tab=points' }, { except: ctx.userId });

export async function listAdjustments(ctx, q) {
  const f = { tenantId: ctx.tenantId, ...(q.state === 'all' ? {} : { state: q.state || 'pending' }) };
  const { page, limit, skip } = pageOf(q);
  const [rows, total] = await Promise.all([RewardAdjustment.find(f).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(), RewardAdjustment.countDocuments(f)]);
  const names = await partnerNames(ctx.tenantId, rows.map((a) => a.partnerId));
  return { items: rows.map((a) => adjustmentView(a, names, ctx.userId)), total, page, limit };
}

/** A pending request someone else made. */
async function decidable(ctx, id) {
  const a = await RewardAdjustment.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!a) throw ApiError.notFound('Adjustment not found');
  if (a.state !== 'pending') throw ApiError.conflict(`This adjustment is already ${a.state}`);
  if (String(a.requestedBy) === String(ctx.userId)) throw ApiError.forbidden('You asked for this one: another person with the approve right must approve or reject it');
  return a;
}
const decidedAlready = () => ApiError.conflict('This adjustment was decided a moment ago: refresh the list');

export async function approveAdjustment(ctx, id) {
  const a = await decidable(ctx, id);
  const p = await partnerOf(ctx, a.partnerId);
  await ensureAccount(ctx.tenantId, a.partnerId);
  const at = new Date();
  const approval = { byName: ctx.userName, at, how: `${a.reversalOf ? 'Reversed' : a.points > 0 ? 'Added by hand' : 'Taken by hand'}, approved by a second person` };
  const by = { approval, by: a.requestedBy, byName: a.requestedByName };
  const done = await asCompany(() => withTxn(async (session) => {
    // Taken first: of two approvals at once, one finds it taken (a write conflict retries it) and does nothing.
    const mine = await RewardAdjustment.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: a._id, state: 'pending', requestedBy: { $ne: ctx.userId } },
      { $set: { state: 'approved', decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: at } }, { new: true, session },
    );
    if (!mine) throw decidedAlready();
    let entryId;
    if (a.reversalOf) {
      const original = await RewardEntry.findOne({ tenantId: ctx.tenantId, _id: a.reversalOf }).session(session).lean();
      if (!original) throw ApiError.notFound('The line to reverse was not found');
      entryId = await reverseIn(ctx, session, original, { reason: a.reason, ...by });
    } else {
      entryId = (await adjustIn(ctx, session, a.partnerId, { points: a.points, reason: a.reason, qualifying: a.qualifying, batchId: a.batchId, ...by }))._id;
    }
    return RewardAdjustment.findOneAndUpdate({ tenantId: ctx.tenantId, _id: a._id }, { $set: { entryId } }, { new: true, session }).lean();
  }));
  await audit(ctx, 'rewards.adjust_approve', { entity: 'TradePartner', entityId: p._id, summary: `Approved: ${addedWords(a.points)} for ${p.name}, asked by ${a.requestedByName}: ${a.reason}` });
  await tell(ctx, p._id, a.points > 0 ? 'added' : 'taken', a.points, '');
  await notify(ctx.tenantId, a.requestedBy, { type: 'rewards.points', title: 'Point adjustment approved', body: `${ctx.userName} approved: ${addedWords(a.points)} for ${p.name}.`, link: '/rewards?tab=points' });
  return viewOne(ctx, done);
}

export async function rejectAdjustment(ctx, id, { reason }) {
  const a = await decidable(ctx, id);
  const done = await RewardAdjustment.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: a._id, state: 'pending' },
    { $set: { state: 'rejected', decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date(), decisionReason: reason } }, { new: true },
  ).lean();
  if (!done) throw decidedAlready();
  const name = (await partnerNames(ctx.tenantId, [a.partnerId])).get(String(a.partnerId))?.name || 'a partner';
  await audit(ctx, 'rewards.adjust_reject', { entity: 'TradePartner', entityId: a.partnerId, summary: `Rejected: ${addedWords(a.points)} for ${name}, asked by ${a.requestedByName}: ${reason}` });
  await notify(ctx.tenantId, a.requestedBy, { type: 'rewards.points', title: 'Point adjustment rejected', body: `${ctx.userName} rejected: ${addedWords(a.points)} for ${name}. Reason: ${reason}`, link: '/rewards?tab=points' });
  return viewOne(ctx, done);
}

/**
 * The person who asked takes the request back. Nothing moves, so no second person is needed: without this a request made where
 * nobody else has the approve right could never be closed.
 */
export async function withdrawAdjustment(ctx, id) {
  const a = await RewardAdjustment.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!a) throw ApiError.notFound('Adjustment not found');
  if (String(a.requestedBy) !== String(ctx.userId)) throw ApiError.forbidden('Only the person who asked for it can withdraw it: approve or reject it instead');
  if (a.state !== 'pending') throw ApiError.conflict(`This adjustment is already ${a.state}`);
  const done = await RewardAdjustment.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: a._id, state: 'pending' },
    { $set: { state: 'withdrawn', decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date() } }, { new: true },
  ).lean();
  if (!done) throw decidedAlready();
  const name = (await partnerNames(ctx.tenantId, [a.partnerId])).get(String(a.partnerId))?.name || 'a partner';
  await audit(ctx, 'rewards.adjust_withdraw', { entity: 'TradePartner', entityId: a.partnerId, summary: `Withdrew the request to ${addedWords(a.points)} for ${name}: ${a.reason}` });
  return viewOne(ctx, done);
}

// ------------------------------------------------------------------ bulk

/** The partners of a batch: those chosen, or every active distributor or dealer. */
async function batchPartners(ctx, { audience, partnerIds = [] }) {
  const select = 'name kind status';
  if (audience === 'chosen') {
    const ids = [...new Set(partnerIds.map(String))];
    const partners = await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: ids }, kind: { $in: NETWORK } }).select(select).sort({ name: 1 }).lean();
    const found = new Set(partners.map((p) => String(p._id)));
    return { partners, missing: ids.filter((x) => !found.has(x)) };
  }
  const kind = audience === 'distributors' ? 'distributor' : 'dealer';
  const partners = await TradePartner.find({ tenantId: ctx.tenantId, kind, status: 'active' }).select(select).sort({ name: 1 }).limit(BULK_MAX + 1).lean();
  if (!partners.length) throw ApiError.badRequest(`There is no active ${kind} to give points to`);
  if (partners.length > BULK_MAX) throw ApiError.badRequest(`There are more than ${BULK_MAX} active ${kind}s: choose them yourself, up to ${BULK_MAX} at a time`);
  return { partners, missing: [] };
}

/** Points added or taken for many partners, one reason, each in its own transaction: one that cannot does not stop the rest. */
export async function bulkAdjust(ctx, input) {
  const { points, reason, qualifying } = input;
  const { partners, missing } = await batchPartners(ctx, input);
  const batchId = `BP-${String(await nextSeq(ctx.tenantId, 'rewards.bulk_points')).padStart(5, '0')}`;
  const second = await needsSecond(ctx, points);
  const results = missing.map((id) => ({ partnerId: id, name: 'Unknown partner', kind: null, status: 'failed', message: 'Not a distributor or dealer of your network' }));
  for (const p of partners) {
    const row = { partnerId: String(p._id), name: p.name, kind: p.kind };
    try {
      if (second) {
        await askSecond(ctx, p, { points, reason, qualifying, batchId }, { quiet: true });
        results.push({ ...row, status: 'waiting', message: 'Waiting for a second person to approve' });
        continue;
      }
      await adjust(ctx, p._id, { points, reason, qualifying, batchId });
      await audit(ctx, 'rewards.adjust', { entity: 'TradePartner', entityId: p._id, summary: `${points > 0 ? 'Added' : 'Took'} ${fmt(points)} reward points ${points > 0 ? 'to' : 'from'} ${p.name} (batch ${batchId}): ${reason}` });
      await tell(ctx, p._id, points > 0 ? 'added' : 'taken', points, '');
      results.push({ ...row, status: 'done', message: points > 0 ? `Added ${fmt(points)}` : `Took ${fmt(points)}` });
    } catch (e) {
      if (!(e instanceof ApiError)) logger.error({ err: e, partnerId: String(p._id), batchId }, 'bulk points failed for a partner');
      results.push({ ...row, status: 'failed', message: e instanceof ApiError ? e.message : 'Something went wrong: look at the points history before trying again' });
    }
  }
  const n = (s) => results.filter((r) => r.status === s).length;
  const counts = { done: n('done'), waiting: n('waiting'), failed: n('failed') };
  await audit(ctx, 'rewards.bulk_points', { entity: 'RewardEntry', summary: `Batch ${batchId}: ${addedWords(points)} each; ${counts.done} done, ${counts.waiting} waiting for a second person, ${counts.failed} not done: ${reason}` });
  if (counts.waiting) await tellApprovers(ctx, `${ctx.userName} asked to ${addedWords(points)} for each of ${counts.waiting} partners (batch ${batchId}).`);
  return { batchId, points, ...counts, results };
}

// ------------------------------------------------------------------ reversing a hand entry

/** Why a line of the points history cannot be reversed here, or null. */
export function whyNotReversible(e) {
  if (['earned', 'taken_back', 'held'].includes(e.kind)) return 'Points from sales are taken back by returns and cancelled invoices, not here';
  if (['redeemed', 'released'].includes(e.kind)) return 'Gift points go back when the request is rejected or cancelled, not here';
  if (e.kind !== 'adjusted') return 'Only points added or taken by hand, and bonus points, can be reversed here';
  if (e.reversalOf) return 'This line is itself a reversal';
  if (e.reversedBy) return 'This line was already reversed';
  return null;
}

/** Inside a transaction: the linked opposite entry, once; refused when it would take more than is available. */
async function reverseIn(ctx, session, original, { reason, approval, by, byName }) {
  const points = -original.points;
  const q = -(original.qualifying || 0);
  // Points of the line that have expired are gone already: reversing it would take others in their place.
  if (points < 0 && (await expiredOfLine(ctx, original.partnerId, original._id, session))) throw ApiError.conflict('Some of these points have already expired, so the line cannot be reversed. Take what is left of them by hand.');
  const id = new mongoose.Types.ObjectId();
  const marked = await RewardEntry.findOneAndUpdate({ tenantId: ctx.tenantId, _id: original._id, reversedBy: null }, { $set: { reversedBy: id } }, { new: true, session });
  if (!marked) throw ApiError.conflict('This line was already reversed');
  // Giving points back is a credit by hand: a frozen account takes none.
  if (points > 0) await assertNotFrozen(ctx.tenantId, original.partnerId, { session });
  // The totals go back as they were before the line: a credit undone leaves "earned", a take undone leaves "taken back".
  const inc = points < 0 ? { available: points, earned: points, qualifying: q } : { available: points, takenBack: -points, qualifying: q };
  const acc = await RewardAccount.findOneAndUpdate(
    { tenantId: ctx.tenantId, partnerId: original.partnerId, ...(points < 0 ? { available: { $gte: -points } } : NOT_FROZEN) },
    { $inc: inc }, { new: true, session },
  );
  if (!acc) {
    const now = await RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId: original.partnerId }).session(session).lean();
    if (points > 0 && now?.frozen) throw ApiError.conflict(FROZEN_CREDIT);
    throw ApiError.conflict(`Only ${fmt(now?.available || 0)} points are available: reversing this line would take ${fmt(points)} and go below zero`);
  }
  await RewardEntry.create([{
    _id: id, tenantId: ctx.tenantId, partnerId: original.partnerId, kind: 'adjusted', points, balance: acc.available, qualifying: q,
    text: `Reversal of: ${original.text || 'points by hand'}`.slice(0, 300), note: reason, reversalOf: original._id, ref: original.ref,
    approval, by, byName,
  }], { session });
  return id;
}

export async function reverseEntry(ctx, entryId, { reason }) {
  const e = await RewardEntry.findOne({ tenantId: ctx.tenantId, _id: assertId(entryId) }).lean();
  if (!e) throw ApiError.notFound('Points line not found');
  const why = whyNotReversible(e);
  if (why) throw ApiError.conflict(why);
  const p = await partnerOf(ctx, e.partnerId);
  if (await needsSecond(ctx, e.points)) return askSecond(ctx, p, { points: -e.points, reason, qualifying: Boolean(e.qualifying), reversalOf: e._id });
  const approval = { byName: ctx.userName, at: new Date(), how: 'Reversed by hand' };
  const id = await asCompany(() => withTxn((session) => reverseIn(ctx, session, e, { reason, approval, by: ctx.userId, byName: ctx.userName })));
  await audit(ctx, 'rewards.reverse', { entity: 'TradePartner', entityId: p._id, summary: `Reversed a points line of ${p.name} (${e.points > 0 ? '+' : '−'}${fmt(e.points)}): ${reason}` });
  await tell(ctx, p._id, e.points > 0 ? 'taken' : 'added', -e.points, '');
  return { pending: false, entryId: String(id) };
}

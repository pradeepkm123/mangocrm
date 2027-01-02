import mongoose from 'mongoose';
import { Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { TradeLink, TradePartner, TradeTransfer } from '../partners/model.js';
import { me, partnerNames } from '../partners/common.js';
import { RewardSettings, RewardRule, RewardCampaign, RewardAward, RewardEntry, RewardAccount, STAGES } from './model.js';
import { accountView, adjust, campaignLive, dayOf, qualifyingOf, settingsOf, settleQuietly, tell } from './engine.js';
import { badgeOf, stageFigures, tierProblem, tierUnit, tiersFor } from './tiers.js';
import { refreshPurchases } from './tier-watch.js';
import { giftCounts, memberAddress } from './gifts.js';
import { targetCounts } from './targets.js';
import { extras } from './overview.js';
import { ledgerFilter, ledgerTotals } from './transactions.js';
import { askSecond, frozenView, needsSecond, whyNotReversible } from './accounts.js';
import { expireQuietly, expiringOf } from './expiry.js';
import { checkFilters, cleanFilters, fixAudiences, reaches } from './audience.js';
import { campaignExtras, campaignSaved } from './announce.js';

/**
 * Partner Rewards, staff and portal (docs/CHANNEL_NETWORK_PLAN.md phase F1): the settings and tiers,
 * point rules, campaigns, members and their ledgers, points by hand, and the partner's own page.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const idOf = (x) => (x ? String(x) : null);
const pageOf = (q) => ({ page: q.page || 1, limit: q.limit || 25, skip: ((q.page || 1) - 1) * (q.limit || 25) });
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'tier';
const istStart = (d) => new Date(`${d}T00:00:00+05:30`);
const istEnd = (d) => new Date(new Date(`${d}T00:00:00+05:30`).getTime() + 86400_000);

// ------------------------------------------------------------------ settings and tiers

// A tier as the settings show it: its own figures, what each stage sets on its own (null: the tier's own), and what each stage ends up
// with. `minValue` is paise of purchases in the last 12 months (before GST), used when tiers are reached on purchases.
const stageSet = (t, st) => ({ min: t[st]?.min ?? null, minValue: t[st]?.minValue ?? null, multiplier: t[st]?.multiplier ?? null });
const settingsView = (s) => ({
  enabled: Boolean(s.enabled), earnWhen: s.earnWhen, tierBasis: s.tierBasis, unit: tierUnit(s),
  tiers: [...s.tiers].sort((a, b) => a.min - b.min).map((t) => ({
    key: t.key, name: t.name, min: t.min, minValue: t.minValue ?? null, multiplier: t.multiplier || 1, benefits: t.benefits || [],
    distributor: stageSet(t, 'distributor'), dealer: stageSet(t, 'dealer'),
    effective: { distributor: stageFigures(t, 'distributor'), dealer: stageFigures(t, 'dealer') },
  })),
  // What one point is worth, in paise (null until it is set): the liability and cost reports turn points into rupees with it, and only with it.
  pointValue: s.pointValue ?? null,
  // Points by hand above this need a second person (accounts.js); null: off.
  approvalLimit: s.approvalLimit ?? null,
  // Months after which points expire (expiry.js), and the day it was switched on; null: points never expire.
  expiryMonths: s.expiryMonths ?? null, expirySince: s.expiryMonths ? s.expirySince || null : null,
  updatedAt: s.updatedAt || null, updatedByName: s.updatedByName || '',
});

/** A stage's own figures as saved: only what was set (a figure left empty is the tier's own). */
const stageSave = (o) => {
  const out = {};
  if (o?.min != null) out.min = o.min;
  if (o?.minValue != null) out.minValue = o.minValue;
  if (o?.multiplier != null) out.multiplier = o.multiplier;
  return Object.keys(out).length ? out : null;
};

export async function getSettings(ctx) {
  return settingsView(await settingsOf(ctx.tenantId));
}

export async function putSettings(ctx, input) {
  const set = { updatedBy: ctx.userId, updatedByName: ctx.userName };
  for (const k of ['enabled', 'earnWhen', 'tierBasis', 'pointValue', 'approvalLimit']) if (input[k] !== undefined) set[k] = input[k];
  if (input.tiers) {
    const keys = new Set();
    set.tiers = [...input.tiers].sort((a, b) => a.min - b.min).map((t) => {
      let key = slug(t.key || t.name);
      while (keys.has(key)) key = `${key}_2`;
      keys.add(key);
      const own = {};
      if (t.minValue != null) own.minValue = t.minValue;
      for (const st of STAGES) {
        const x = stageSave(t[st]);
        if (x) own[st] = x;
      }
      return { key, name: t.name, min: t.min, multiplier: t.multiplier || 1, benefits: t.benefits || [], ...own };
    });
  }
  const before = await settingsOf(ctx.tenantId);
  // The second-person limit binds whoever adds points by hand: only the Super Admin loosens it (anyone with Rewards may tighten it).
  const loosens = input.approvalLimit !== undefined && before.approvalLimit && (!input.approvalLimit || input.approvalLimit > before.approvalLimit);
  if (loosens && !(ctx.roleKey === 'tenant_admin' && !ctx.partner)) throw ApiError.forbidden('Only the Super Admin can raise or turn off the limit for points added by hand');
  // Switched on, the points held today start their months today; changing the months keeps that day.
  if (input.expiryMonths !== undefined) {
    set.expiryMonths = input.expiryMonths;
    set.expirySince = input.expiryMonths ? (before.expiryMonths && before.expirySince) || dayOf() : null;
  }
  // What would be saved must hold together (every stage starts at 0 and climbs; the rupee figures are all there when tiers are
  // reached on purchases), also when only the basis is changed.
  const problem = tierProblem(set.tiers || before.tiers, set.tierBasis || before.tierBasis);
  if (problem) throw ApiError.badRequest(problem);
  await RewardSettings.updateOne({ tenantId: ctx.tenantId, singleton: true }, { $set: set }, { upsert: true });
  const after = await settingsOf(ctx.tenantId);
  // Tiers reached on purchases need each partner's purchases of the last 12 months on its account now, not at the next job run.
  if (after.tierBasis === 'purchases12m') await refreshPurchases(ctx);
  const BASIS = { lifetime: 'the whole time', '12m': 'the last 12 months', purchases12m: 'purchases in the last 12 months (₹ before GST)' };
  const what = [
    before.enabled !== after.enabled && (after.enabled ? 'switched the programme on' : 'switched the programme off'),
    before.earnWhen !== after.earnWhen && `points now count ${after.earnWhen === 'paid' ? 'once a sale is fully paid' : 'at dispatch'}`,
    before.tierBasis !== after.tierBasis && `tiers now count ${BASIS[after.tierBasis]}`,
    (before.pointValue ?? null) !== (after.pointValue ?? null) && (after.pointValue ? `a point is now worth ₹${(after.pointValue / 100).toFixed(2)}` : 'cleared the value of a point'),
    (before.approvalLimit ?? null) !== (after.approvalLimit ?? null) && (after.approvalLimit ? `points by hand above ${after.approvalLimit.toLocaleString('en-IN')} now need a second person` : 'points by hand no longer need a second person'),
    input.tiers && 'changed the tiers',
    (before.expiryMonths ?? null) !== (after.expiryMonths ?? null) && (after.expiryMonths ? `points now expire ${after.expiryMonths} months after they count` : 'points no longer expire'),
  ].filter(Boolean);
  await audit(ctx, 'rewards.settings', { entity: 'RewardSettings', summary: `Partner Rewards: ${what.join('; ') || 'saved the settings'}` });
  return settingsView(after);
}

// ------------------------------------------------------------------ products named in a rule or campaign

async function productNames(ctx, ids) {
  const list = [...new Set(ids.map(String))];
  if (!list.length) return new Map();
  const rows = await Product.find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name').lean();
  return new Map(rows.map((p) => [String(p._id), p.name]));
}
async function assertProducts(ctx, ids) {
  if (!ids?.length) return;
  const found = await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: ids } });
  if (found !== new Set(ids.map(String)).size) throw ApiError.badRequest('One of the products was not found');
}
const scopeView = (x, names) => ({
  scope: x.scope, values: x.values || [], products: (x.productIds || []).map((p) => ({ id: String(p), name: names.get(String(p)) || '—' })),
  serialOnly: Boolean(x.serialOnly), minQty: x.minQty || 1,
});
/** In words, for the partner: "Cameras, Recorders" or "every product". */
const scopeText = (x, names) => (x.scope === 'all' ? 'every product' : x.scope === 'product' ? (x.productIds || []).map((p) => names.get(String(p)) || '—').join(', ') : `${x.scope === 'brand' ? 'brand' : 'category'} ${(x.values || []).join(', ')}`);
const checkScope = (x) => {
  if (x.scope === 'product' && !x.productIds?.length) throw ApiError.badRequest('Choose the products it is for');
  if (['brand', 'category'].includes(x.scope) && !x.values?.length) throw ApiError.badRequest(`Choose the ${x.scope === 'brand' ? 'brands' : 'categories'} it is for`);
};

// ------------------------------------------------------------------ point rules

const ruleView = (r, names) => ({
  id: String(r._id), name: r.name, active: r.active, ...scopeView(r, names), stages: r.stages,
  basis: r.basis, points: r.points, per: r.basis === 'value' ? r.per || 10000 : null, from: r.from || null, to: r.to || null,
  kind: r.kind || 'purchase', withinDays: r.kind === 'early' ? r.withinDays : null,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
});
// An early-payment rule is about a sale's payment, not about its products.
const NO_PRODUCTS = { scope: 'all', productIds: [], values: [], serialOnly: false, minQty: 1, basis: 'unit' };

export async function listRules(ctx) {
  const rows = await RewardRule.find({ tenantId: ctx.tenantId }).sort({ active: -1, createdAt: -1 }).lean();
  const names = await productNames(ctx, rows.flatMap((r) => r.productIds || []));
  return rows.map((r) => ruleView(r, names));
}

export async function createRule(ctx, body) {
  const input = body.kind === 'early' ? { ...body, ...NO_PRODUCTS } : body;
  await assertProducts(ctx, input.productIds);
  const [r] = await RewardRule.create([{ ...input, per: input.basis === 'value' ? input.per || 10000 : undefined, productIds: input.scope === 'product' ? input.productIds : [], values: ['brand', 'category'].includes(input.scope) ? input.values : [], tenantId: ctx.tenantId, createdBy: ctx.userId }]);
  await audit(ctx, 'rewards.rule', { entity: 'RewardRule', entityId: r._id, summary: `Added the points rule ${r.name}` });
  return ruleView(r.toObject(), await productNames(ctx, r.productIds));
}

export async function updateRule(ctx, id, input) {
  const r = await RewardRule.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!r) throw ApiError.notFound('Rule not found');
  if (input.productIds) await assertProducts(ctx, input.productIds);
  r.set(input);
  if (r.kind === 'early') r.set(NO_PRODUCTS);
  checkScope(r);
  if (r.from && r.to && r.from > r.to) throw ApiError.badRequest('The end date is before the start date');
  await r.save();
  // A sale's points are worked out at its dispatch and kept: changing a rule changes later sales only.
  await audit(ctx, 'rewards.rule', { entity: 'RewardRule', entityId: r._id, summary: `Changed the points rule ${r.name}${input.active === false ? ' (switched off)' : ''}` });
  return ruleView(r.toObject(), await productNames(ctx, r.productIds));
}

// ------------------------------------------------------------------ campaigns

const campaignState = (c, day = dayOf()) => (c.stoppedAt ? 'stopped' : day < c.from ? 'upcoming' : day > c.to ? 'ended' : 'active');

async function campaignViews(ctx, rows) {
  const ids = rows.map((c) => c._id);
  const [names, partners, earned] = await Promise.all([
    productNames(ctx, rows.flatMap((c) => c.productIds || [])),
    partnerNames(ctx.tenantId, rows.flatMap((c) => [c.partnerId, ...(c.partnerIds || [])]).filter(Boolean)),
    ids.length ? RewardAward.aggregate([
      { $match: { tenantId: oid(ctx.tenantId), campaignId: { $in: ids }, state: { $in: ['waiting', 'counted'] } } },
      { $group: { _id: '$campaignId', points: { $sum: { $subtract: ['$points', '$back'] } }, units: { $sum: '$qty' }, partners: { $addToSet: '$partnerId' } } },
    ]) : [],
  ]);
  const by = new Map(earned.map((e) => [String(e._id), e]));
  const pn = (x) => ({ id: String(x), name: partners.get(String(x))?.name || '—' });
  // Audience filters, how many it reaches and what was told and sent (announce.js).
  const extra = await campaignExtras(ctx, rows);
  return rows.map((c) => ({
    id: String(c._id), name: c.name, description: c.description || '', kind: c.kind, multiplier: c.multiplier || null, points: c.points || null,
    who: c.who, partner: c.partnerId ? pn(c.partnerId) : null, partners: (c.partnerIds || []).map(pn), ...extra.get(String(c._id)),
    ...scopeView(c, names), from: c.from, to: c.to, state: campaignState(c), stoppedAt: c.stoppedAt || null, stoppedByName: c.stoppedByName || '',
    createdAt: c.createdAt, createdByName: c.createdByName || '',
    // Points it gave (multiplier campaigns: the base points of the lines it multiplied), and to how many partners.
    earned: { points: by.get(String(c._id))?.points || 0, units: by.get(String(c._id))?.units || 0, partners: by.get(String(c._id))?.partners?.length || 0 },
  }));
}

export async function listCampaigns(ctx, q) {
  const day = dayOf();
  const f = { tenantId: ctx.tenantId };
  if (q.state === 'active') Object.assign(f, { stoppedAt: null, from: { $lte: day }, to: { $gte: day } });
  else if (q.state === 'upcoming') Object.assign(f, { stoppedAt: null, from: { $gt: day } });
  else if (q.state === 'ended') f.$or = [{ to: { $lt: day } }, { stoppedAt: { $ne: null } }];
  const { page, limit, skip } = pageOf(q);
  const [rows, total] = await Promise.all([RewardCampaign.find(f).sort({ from: -1, _id: -1 }).skip(skip).limit(limit).lean(), RewardCampaign.countDocuments(f)]);
  return { items: await campaignViews(ctx, rows), total, page, limit };
}

async function checkAudience(ctx, x) {
  if (['distributor', 'dealers_of'].includes(x.who)) {
    const d = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: x.partnerId, kind: 'distributor' }).select('_id').lean();
    if (!d) throw ApiError.badRequest('Choose one of your distributors');
  }
  if (x.who === 'partners') {
    const n = await TradePartner.countDocuments({ tenantId: ctx.tenantId, _id: { $in: x.partnerIds }, kind: { $in: ['distributor', 'dealer'] } });
    if (n !== new Set(x.partnerIds.map(String)).size) throw ApiError.badRequest('Choose distributors and dealers of your network');
  }
}

export async function createCampaign(ctx, input) {
  await assertProducts(ctx, input.productIds);
  await checkAudience(ctx, input);
  const filters = cleanFilters(input.filters);
  await checkFilters(ctx, filters);
  const doc = {
    ...input, tenantId: ctx.tenantId, createdBy: ctx.userId, createdByName: ctx.userName,
    multiplier: input.kind === 'multiplier' ? input.multiplier : undefined, points: input.kind === 'bonus' ? input.points : undefined,
    partnerId: ['distributor', 'dealers_of'].includes(input.who) ? input.partnerId : null, partnerIds: input.who === 'partners' ? input.partnerIds : [],
    productIds: input.scope === 'product' ? input.productIds : [], values: ['brand', 'category'].includes(input.scope) ? input.values : [],
    filters, notify: true, // its partners are told when it starts (announce.js)
  };
  const [c] = await RewardCampaign.create([doc]);
  await audit(ctx, 'rewards.campaign', { entity: 'RewardCampaign', entityId: c._id, summary: `Added the campaign ${c.name} (${c.from} to ${c.to})` });
  return savedView(ctx, c);
}

/** One that has started gets its partners now and is announced; the view shows what that gave. */
async function savedView(ctx, c) {
  await campaignSaved(ctx, c.toObject());
  return (await campaignViews(ctx, [await RewardCampaign.findOne({ tenantId: ctx.tenantId, _id: c._id }).lean()]))[0];
}

/**
 * Before it starts, everything can change. Once it has started, only its name, description and end
 * date: sales already dispatched keep the points it gave them.
 */
export async function updateCampaign(ctx, id, input) {
  const c = await RewardCampaign.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!c) throw ApiError.notFound('Campaign not found');
  const state = campaignState(c);
  if (['ended', 'stopped'].includes(state)) throw ApiError.conflict(`This campaign has ${state === 'stopped' ? 'been stopped' : 'ended'}`);
  const today = dayOf();
  if (state === 'active') {
    const locked = Object.keys(input).filter((k) => !['name', 'description', 'to'].includes(k));
    if (locked.length) throw ApiError.conflict('The campaign has started: only its name, description and end date can change');
    if (input.to && input.to < today) throw ApiError.badRequest('The end date cannot be in the past: stop the campaign instead');
  }
  if (input.productIds) await assertProducts(ctx, input.productIds);
  const { filters, ...rest } = input;
  c.set(rest);
  if (filters !== undefined) {
    c.set('filters', cleanFilters(filters));
    await checkFilters(ctx, cleanFilters(filters));
  }
  checkScope(c);
  if (c.from > c.to) throw ApiError.badRequest('The end date is before the start date');
  if (c.kind === 'multiplier' && !c.multiplier) throw ApiError.badRequest('A multiplier campaign needs its multiplier');
  if (c.kind === 'bonus' && !c.points) throw ApiError.badRequest('A bonus campaign needs its points per unit');
  await checkAudience(ctx, c);
  await c.save();
  await audit(ctx, 'rewards.campaign', { entity: 'RewardCampaign', entityId: c._id, summary: `Changed the campaign ${c.name}` });
  return savedView(ctx, c);
}

export async function stopCampaign(ctx, id) {
  const c = await RewardCampaign.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: assertId(id), stoppedAt: null },
    { $set: { stoppedAt: new Date(), stoppedByName: ctx.userName } }, { new: true },
  );
  if (!c) throw ApiError.conflict('This campaign is already stopped');
  await audit(ctx, 'rewards.campaign', { entity: 'RewardCampaign', entityId: c._id, summary: `Stopped the campaign ${c.name}` });
  return (await campaignViews(ctx, [c.toObject()]))[0];
}

// ------------------------------------------------------------------ members and the ledger

const entryView = (e, names, { portal = false } = {}) => ({
  id: String(e._id), at: e.at, kind: e.kind, points: e.points, balance: e.balance, qualifying: e.qualifying || 0, text: e.text || '',
  ...(portal ? {} : { partner: { id: String(e.partnerId), name: names?.get(String(e.partnerId))?.name || '—', kind: names?.get(String(e.partnerId))?.kind || null } }),
  ref: { transferId: idOf(e.ref?.transferId), number: e.ref?.number || '', returnNumber: e.ref?.returnNumber || '', orderId: idOf(e.ref?.orderId), targetId: idOf(e.ref?.targetId), couponId: idOf(e.ref?.couponId) },
  // Who did it, for the company's history: the person for points by hand and gift decisions, nobody for the programme's own entries.
  ...(portal ? {} : { byName: e.approval?.byName || e.byName || '' }),
  rules: (e.rules || []).map((r) => ({ id: String(r.id), name: r.name })), campaigns: (e.campaigns || []).map((c) => ({ id: String(c.id), name: c.name })),
  serials: e.serials || [], items: e.items || [], note: e.note || '',
  // Partners see how it was decided and when; the person's name is the company's.
  approval: { how: e.approval?.how || '', at: e.approval?.at || null, byName: portal ? '' : e.approval?.byName || '' },
  // Points by hand (accounts.js): the batch they were added in, a reversal and a reversed line; staff see what may still be reversed.
  batchId: e.batchId || null, reversal: Boolean(e.reversalOf), reversed: Boolean(e.reversedBy),
  ...(portal ? {} : { reversible: whyNotReversible(e) === null }),
});

export async function listMembers(ctx, q) {
  const s = await settingsOf(ctx.tenantId);
  const f = { tenantId: ctx.tenantId, kind: q.kind ? q.kind : { $in: ['distributor', 'dealer'] } };
  if (q.q) {
    const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    f.$or = [{ name: rx }, { code: rx }];
  }
  const partners = await TradePartner.find(f).sort({ name: 1 }).select('name kind code status').limit(5000).lean();
  const ids = partners.map((p) => p._id);
  const [accounts, qual] = await Promise.all([RewardAccount.find({ tenantId: ctx.tenantId, partnerId: { $in: ids } }).lean(), qualifyingOf(ctx.tenantId, s, ids)]);
  const acc = new Map(accounts.map((a) => [String(a.partnerId), a]));
  let rows = partners.map((p) => ({
    id: String(p._id), name: p.name, kind: p.kind, code: p.code || '', status: p.status,
    ...accountView(s, acc.get(String(p._id)), qual.get(String(p._id)) || 0, p.kind),
    frozen: Boolean(acc.get(String(p._id))?.frozen),
  }));
  if (q.tier) rows = rows.filter((r) => r.tier.key === q.tier);
  const { page, limit, skip } = pageOf(q);
  return { items: rows.slice(skip, skip + limit), total: rows.length, page, limit };
}

async function partnerOf(ctx, id) {
  const p = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(id), kind: { $in: ['distributor', 'dealer'] } }).select('name kind code status').lean();
  if (!p) throw ApiError.notFound('Partner not found');
  return p;
}

/** Sales whose points are waiting, by sale (to see what payment they wait for). */
async function waitingBySale(ctx, partnerId) {
  const rows = await RewardAward.aggregate([
    // An early-payment bonus is not "waiting points": it is given only if the sale is paid in time.
    { $match: { tenantId: oid(ctx.tenantId), partnerId: oid(partnerId), state: 'waiting', live: true, key: { $not: /^e:/ } } },
    { $group: { _id: '$transferId', number: { $first: '$number' }, points: { $sum: { $subtract: ['$points', '$back'] } }, since: { $min: '$createdAt' } } },
    { $sort: { since: 1 } },
  ]);
  return rows.map((r) => ({ transferId: String(r._id), number: r.number, points: r.points, since: r.since }));
}

export async function getMember(ctx, id) {
  const p = await partnerOf(ctx, id);
  await settleQuietly(ctx, { partnerId: p._id });
  await expireQuietly(ctx, { partnerId: p._id });
  const s = await settingsOf(ctx.tenantId);
  const [acc, qual, waiting, link] = await Promise.all([
    RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId: p._id }).lean(),
    qualifyingOf(ctx.tenantId, s, [p._id]),
    waitingBySale(ctx, p._id),
    p.kind === 'dealer' ? TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: p._id, active: true }).select('distributorId').lean() : null,
  ]);
  return {
    partner: { id: String(p._id), name: p.name, kind: p.kind, code: p.code || '', status: p.status },
    ...accountView(s, acc, qual.get(String(p._id)) || 0, p.kind),
    frozen: frozenView(acc),
    // Points lapsing soon (expiry.js); `on` false when points never expire.
    expiring: await expiringOf(ctx.tenantId, s, p._id),
    waitingSales: waiting,
    campaigns: await openCampaigns(ctx, p, link?.distributorId),
    // Where a direct gift goes unless another address is given.
    address: await memberAddress(ctx, p._id),
  };
}

export async function listLedger(ctx, q) {
  // The same filter the file uses (transactions.js): one partner or every distributor or dealer, a kind of entry, in or out, dates, a search.
  const f = await ledgerFilter(ctx, q);
  const { page, limit, skip } = pageOf(q);
  const [rows, totals] = await Promise.all([RewardEntry.find(f).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(), ledgerTotals(f)]);
  const saleIds = rows.map((e) => e.ref?.transferId).filter(Boolean);
  const [names, sales] = await Promise.all([
    partnerNames(ctx.tenantId, rows.map((e) => e.partnerId)),
    saleIds.length ? TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: saleIds } }).select('sellerId').lean() : [],
  ]);
  // Whose sale a line came from, the company's own or a distributor's: the screen links each to its own list.
  const seller = new Map(sales.map((t) => [String(t._id), t.sellerId ? 'distributor' : 'company']));
  const items = rows.map((e) => {
    const v = entryView(e, names);
    return v.ref.transferId ? { ...v, ref: { ...v.ref, seller: seller.get(v.ref.transferId) || null } } : v;
  });
  // `totals`: the points in and out over every matching line, not only this page.
  return { items, total: totals.n, page, limit, totals: { in: totals.in, out: totals.out } };
}

export async function adjustPoints(ctx, id, input) {
  const p = await partnerOf(ctx, id);
  // Above the company's limit nothing moves yet: a second person decides it (accounts.js).
  if (await needsSecond(ctx, input.points)) return askSecond(ctx, p, input);
  const e = await adjust(ctx, p._id, input);
  await audit(ctx, 'rewards.adjust', { entity: 'TradePartner', entityId: p._id, summary: `${input.points > 0 ? 'Added' : 'Took'} ${Math.abs(input.points).toLocaleString('en-IN')} reward points ${input.points > 0 ? 'to' : 'from'} ${p.name}: ${input.reason}` });
  await tell(ctx, p._id, input.points > 0 ? 'added' : 'taken', input.points, '');
  return entryView(e.toObject(), await partnerNames(ctx.tenantId, [p._id]));
}

// ------------------------------------------------------------------ overview

export async function overview(ctx, q) {
  const s = await settingsOf(ctx.tenantId);
  const t = oid(ctx.tenantId);
  const today = dayOf();
  const from = q.from || `${today.slice(0, 8)}01`;
  const to = q.to || today;
  const [byKind, members, gifts, targets, more] = await Promise.all([
    RewardEntry.aggregate([
      { $match: { tenantId: t, at: { $gte: istStart(from), $lt: istEnd(to) } } },
      { $group: { _id: '$kind', in: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } }, out: { $sum: { $cond: [{ $lt: ['$points', 0] }, '$points', 0] } } } },
    ]),
    listMembers(ctx, { limit: 100000 }),
    giftCounts(ctx.tenantId),
    targetCounts(ctx.tenantId, { from, to }),
    extras(ctx),
  ]);
  const k = (name, side) => byKind.find((x) => x._id === name)?.[side] || 0;
  const tiers = settingsView(s).tiers.map((x) => ({ key: x.key, name: x.name, min: x.min, members: members.items.filter((m) => m.tier.key === x.key).length }));
  return {
    enabled: s.enabled, earnWhen: s.earnWhen, from, to,
    // Points issued (earned on sales, less those held when unpaid again, target bonuses, added by hand), taken away (returns,
    // cancelled invoices and credit notes, taken by hand) and spent on gifts and coupons (less what was released).
    period: {
      issued: k('earned', 'in') + k('held', 'out') + k('target', 'in') + k('adjusted', 'in'),
      earned: k('earned', 'in') + k('held', 'out'), targets: k('target', 'in'), added: k('adjusted', 'in'),
      takenBack: -(k('taken_back', 'out') + k('taken_back', 'in')), held: -k('held', 'out'), taken: -k('adjusted', 'out'),
      redeemed: -(k('redeemed', 'out') + k('released', 'in')),
      // Points that lapsed unused (expiry.js).
      expired: -k('expired', 'out'),
    },
    now: { ...more.now, members: members.items.filter((m) => m.earned > 0 || m.waiting > 0).length },
    tiers,
    // Gift orders waiting on the company: requests and direct gifts to decide, gifts to dispatch.
    gifts,
    // Sales targets open now, and those reached and missed whose period ended in the period.
    targets,
    // How many distributors and dealers there are, points issued and redeemed over all time, the coupons running now (overview.js).
    partners: more.partners, allTime: more.allTime, coupons: more.coupons,
  };
}

// ------------------------------------------------------------------ the partner's own page

/** Campaigns running now that are for this partner, in its words. */
async function openCampaigns(ctx, p, distributorId) {
  const day = dayOf();
  const rows = await RewardCampaign.find({ tenantId: ctx.tenantId, stoppedAt: null, from: { $lte: day }, to: { $gte: day } }).sort({ to: 1 }).lean();
  const mine = (await fixAudiences(ctx, rows)).filter((c) => campaignLive(c, day) && reaches(c, p._id, p.kind, distributorId));
  const names = await productNames(ctx, mine.flatMap((c) => c.productIds || []));
  return mine.map((c) => ({
    id: String(c._id), name: c.name, description: c.description || '', kind: c.kind, multiplier: c.multiplier || null, points: c.points || null,
    on: scopeText(c, names), serialOnly: Boolean(c.serialOnly), minQty: c.minQty || 1, from: c.from, to: c.to,
  }));
}

export async function portalRewards(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  return asCompany(async () => {
    await settleQuietly(ctx, { partnerId: p.id });
    await expireQuietly(ctx, { partnerId: p.id });
    const s = await settingsOf(ctx.tenantId);
    const [acc, qual, waiting, link] = await Promise.all([
      RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId: p.id }).lean(),
      qualifyingOf(ctx.tenantId, s, [p.id]),
      waitingBySale(ctx, p.id),
      p.kind === 'dealer' ? TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: p.id, active: true }).select('distributorId').lean() : null,
    ]);
    const q = qual.get(String(p.id)) || 0;
    return {
      enabled: s.enabled, earnWhen: s.earnWhen, tierBasis: s.tierBasis,
      ...accountView(s, acc, q, p.kind),
      // Frozen by the company: the page says so, with its reason (accounts.js).
      frozen: frozenView(acc, { portal: true }),
      expiring: await expiringOf(ctx.tenantId, s, p.id),
      // The tiers as this partner's own stage sees them (its thresholds and multipliers), and its badge ("Gold member").
      tiers: tiersFor(s, p.kind).map((t) => ({ key: t.key, name: t.name, min: t.min, multiplier: t.multiplier, benefits: t.benefits })),
      badge: badgeOf(s, q, p.kind),
      waitingSales: waiting.map((w) => ({ number: w.number, points: w.points, since: w.since })),
      campaigns: s.enabled ? await openCampaigns(ctx, { _id: p.id, kind: p.kind }, link?.distributorId) : [],
    };
  });
}

export async function portalLedger(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const { page, limit, skip } = pageOf(q);
  // Read in the partner's own scope: the guard holds it to its own entries.
  const f = { tenantId: ctx.tenantId, partnerId: p.id };
  const [rows, total] = await Promise.all([RewardEntry.find(f).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean(), RewardEntry.countDocuments(f)]);
  return { items: rows.map((e) => entryView(e, null, { portal: true })), total, page, limit };
}

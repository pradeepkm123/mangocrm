import mongoose from 'mongoose';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { ReturnNote, TradePartner, TradeTransfer } from '../partners/model.js';
import { CREDITED, creditedLines } from '../partners/downstream.js';
import { rs, tellPartner } from '../partners/notices.js';
import { RewardAccount, STAGES } from './model.js';
import { cancelledInvoices, settingsOf } from './engine.js';
import { qualifyingOf, tierOf, tiersFor, tierUnit } from './tiers.js';

/**
 * What runs behind the membership tiers (docs/CHANNEL_NETWORK_PLAN.md phase F, section 7):
 *  - `refreshPurchases`: each partner's purchases of the last 12 months (paise before GST, the sales dispatched to it less what came
 *    back on them, as the sales targets count them), kept on its reward account for tiers reached on purchases. Done by the job
 *    and when the settings change, never on a read, so a long list of members does not sum a year of sales each time.
 *  - `syncTiers`: a partner whose tier changed (up, or down) is told once and the change is audited. The tier it was last told of
 *    is kept on its account and changed in one conditional update, so two runs at once tell it once. A partner seen for the first
 *    time is only noted (the programme's existing members are not told they "moved").
 *  - `tiersView`: the Membership tiers tab: each tier for distributors and for dealers, the members in it, and who is close to the next.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));
const DAY = 86400_000;
const SALE_STATES = ['dispatched', 'received'];

/** The purchases of each partner since `since` (paise before GST) as a Map of partner id → paise. Also used for campaign audiences (audience.js). */
export async function purchasesOf(ctx, since) {
  const tid = oid(ctx.tenantId);
  const gross = { $round: [{ $multiply: [{ $ifNull: ['$lines.qty', 0] }, { $ifNull: ['$lines.rate', 0] }] }, 0] };
  // A company sale whose invoice was cancelled never happened.
  const dead = await cancelledInvoices(tid, await TradeTransfer.distinct('invoiceId', { tenantId: tid, sellerId: null, state: { $in: SALE_STATES }, date: { $gte: since } }));
  const [bought, back] = await Promise.all([
    TradeTransfer.aggregate([
      { $match: { tenantId: tid, state: { $in: SALE_STATES }, date: { $gte: since }, invoiceId: { $nin: dead } } },
      { $unwind: '$lines' },
      { $group: { _id: '$buyerId', v: { $sum: { $ifNull: ['$lines.taxable', 0] } } } },
    ]),
    // What came back on those sales: accepted returns and credited shortages, at the sale line's price before GST.
    ReturnNote.aggregate([
      { $match: { tenantId: tid, ...CREDITED, createdAt: { $gte: since } } },
      { $lookup: { from: TradeTransfer.collection.name, let: { sale: '$transferId' }, pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$sale'] }, state: { $in: SALE_STATES }, date: { $gte: since }, invoiceId: { $nin: dead } } }, { $project: { _id: 1 } }], as: 'sale' } },
      { $match: { 'sale.0': { $exists: true } } },
      ...creditedLines,
      { $unwind: '$lines' },
      {
        $group: {
          _id: '$buyerId',
          v: { $sum: { $let: { vars: { g: gross }, in: { $subtract: ['$$g', { $round: [{ $divide: [{ $multiply: ['$$g', { $ifNull: ['$lines.discountPct', 0] }] }, 100] }, 0] }] } } } },
        },
      },
    ]),
  ]);
  const out = new Map(bought.map((r) => [String(r._id), r.v]));
  for (const r of back) out.set(String(r._id), (out.get(String(r._id)) || 0) - r.v);
  for (const [k, v] of out) out.set(k, Math.max(0, v));
  return out;
}

/** Writes each distributor's and dealer's purchases of the last 12 months on its reward account (only what changed). */
export async function refreshPurchases(ctx, { now = new Date() } = {}) {
  return asCompany(async () => {
    const since = new Date(now.getTime() - 365 * DAY);
    const [got, partners, accounts] = await Promise.all([
      purchasesOf(ctx, since),
      TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: STAGES } }).select('_id').lean(),
      RewardAccount.find({ tenantId: ctx.tenantId }).select('partnerId purchases12m purchasesAt').lean(),
    ]);
    const have = new Map(accounts.map((a) => [String(a.partnerId), a]));
    let written = 0;
    for (const p of partners) {
      const id = String(p._id);
      const v = got.get(id) || 0;
      const acc = have.get(id);
      // No account and nothing bought: nothing to keep (it is in the lowest tier).
      if (!acc && !v) continue;
      if (acc && acc.purchasesAt && acc.purchases12m === v) continue;
      try {
        await RewardAccount.updateOne({ tenantId: ctx.tenantId, partnerId: p._id }, { $set: { purchases12m: v, purchasesAt: now }, $setOnInsert: { tenantId: ctx.tenantId, partnerId: p._id } }, { upsert: true });
        written += 1;
      } catch (e) {
        // Two writers creating the account at once: the other one won; the next run writes the figure.
        if (e?.code !== 11000) throw e;
      }
    }
    return { partners: partners.length, written };
  });
}

const amountText = (s, n) => (tierUnit(s) === 'rupees' ? rs(n) : `${Number(n || 0).toLocaleString('en-IN')} points`);

/** The words of a notice to the partner whose tier changed. */
function noticeFor(s, stage, from, to, up) {
  const tiers = tiersFor(s, stage);
  const mult = to.multiplier > 1 ? ` Members of this tier earn ×${to.multiplier} points on what they buy.` : '';
  if (up) return { title: `You are now a ${to.name} member`, body: `Your standing went up from ${from.name} to ${to.name}.${mult}${to.benefits?.length ? ` Benefits: ${to.benefits.join('; ')}.` : ''}` };
  const need = tiers.find((t) => t.key === from.key)?.min;
  const why = { lifetime: 'Some of your points were taken back', '12m': 'Your points of the last 12 months are below what it needs', purchases12m: 'Your purchases of the last 12 months are below what it needs' }[s.tierBasis];
  return { title: `Your tier is now ${to.name}`, body: `${why}${need != null ? ` (${from.name} needs ${amountText(s, need)})` : ''}. You were ${from.name}; you are now ${to.name}.` };
}

/**
 * Compares each partner's tier with the one it was last told of, and tells it (and audits) when it changed. Returns what it did.
 * With tiers reached on purchases, the purchases are worked out first.
 */
export async function syncTiers(ctx, { now = new Date() } = {}) {
  return asCompany(async () => {
    const s = await settingsOf(ctx.tenantId);
    if (s.tierBasis === 'purchases12m') await refreshPurchases(ctx, { now });
    const partners = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: STAGES } }).select('name kind').lean();
    const ids = partners.map((p) => p._id);
    const [accounts, qual] = await Promise.all([RewardAccount.find({ tenantId: ctx.tenantId, partnerId: { $in: ids } }).select('partnerId tierKey').lean(), qualifyingOf(ctx.tenantId, s, ids, now)]);
    const acc = new Map(accounts.map((a) => [String(a.partnerId), a]));
    const out = { told: 0, changed: 0, noted: 0 };
    for (const p of partners) {
      const a = acc.get(String(p._id));
      if (!a) continue;
      const tiers = tiersFor(s, p.kind);
      const at = tierOf(s, qual.get(String(p._id)) || 0, p.kind).tier;
      if (a.tierKey === at.key) continue;
      const known = a.tierKey && tiers.some((t) => t.key === a.tierKey);
      // Seen for the first time, or its last tier is not in the list any more: noted, not told.
      const won = await RewardAccount.findOneAndUpdate(
        { tenantId: ctx.tenantId, _id: a._id, ...(a.tierKey ? { tierKey: a.tierKey } : { $or: [{ tierKey: { $exists: false } }, { tierKey: null }] }) },
        { $set: { tierKey: at.key, tierAt: now } }, { new: false },
      );
      if (!won) continue; // another run changed it first
      if (!known) { out.noted += 1; continue; }
      const from = tiers.find((t) => t.key === a.tierKey);
      const up = tiers.findIndex((t) => t.key === at.key) > tiers.findIndex((t) => t.key === from.key);
      out.changed += 1;
      const words = noticeFor(s, p.kind, from, at, up);
      out.told += await tellPartner(ctx.tenantId, { _id: p._id }, { type: 'portal.rewards', title: words.title, body: words.body, link: '/portal/rewards' }) > 0 ? 1 : 0;
      await audit(ctx, 'rewards.tier', { entity: 'TradePartner', entityId: p._id, summary: `${p.name} (${p.kind}) moved ${up ? 'up' : 'down'} from ${from.name} to ${at.name}` });
    }
    return out;
  });
}

/**
 * The Membership tiers tab: for each tier, what distributors and dealers need and earn at it and how many are in it, and for each
 * stage the partners close to their next tier (at least three quarters of the way).
 */
export async function tiersView(ctx) {
  const s = await settingsOf(ctx.tenantId);
  return asCompany(async () => {
    const partners = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: STAGES } }).select('name kind status').sort({ name: 1 }).limit(5000).lean();
    const ids = partners.map((p) => p._id);
    const [accounts, qual] = await Promise.all([RewardAccount.find({ tenantId: ctx.tenantId, partnerId: { $in: ids } }).select('partnerId purchasesAt').lean(), qualifyingOf(ctx.tenantId, s, ids)]);
    const counts = Object.fromEntries(STAGES.map((st) => [st, new Map()]));
    const close = Object.fromEntries(STAGES.map((st) => [st, []]));
    const total = Object.fromEntries(STAGES.map((st) => [st, 0]));
    for (const p of partners) {
      const v = tierOf(s, qual.get(String(p._id)) || 0, p.kind);
      total[p.kind] += 1;
      counts[p.kind].set(v.tier.key, (counts[p.kind].get(v.tier.key) || 0) + 1);
      if (v.next && v.progress >= 75) close[p.kind].push({ id: String(p._id), name: p.name, tier: v.tier.name, next: v.next.name, needed: v.next.needed, progress: v.progress });
    }
    const order = tiersFor(s, undefined).map((t) => t.key);
    const byStage = Object.fromEntries(STAGES.map((st) => [st, new Map(tiersFor(s, st).map((t) => [t.key, t]))]));
    const tiers = order.map((key) => {
      const base = byStage.distributor.get(key) || byStage.dealer.get(key);
      return {
        key, name: base.name, benefits: base.benefits,
        ...Object.fromEntries(STAGES.map((st) => {
          const t = byStage[st].get(key);
          return [st, { min: t?.min ?? null, multiplier: t?.multiplier ?? 1, members: counts[st].get(key) || 0 }];
        })),
      };
    });
    const asOf = s.tierBasis === 'purchases12m' ? accounts.map((a) => a.purchasesAt).filter(Boolean).sort((a, b) => a - b)[0] || null : null;
    return {
      basis: s.tierBasis, unit: tierUnit(s), asOf, total, tiers,
      close: Object.fromEntries(STAGES.map((st) => [st, close[st].sort((a, b) => b.progress - a.progress || a.needed - b.needed).slice(0, 10)])),
      // Whether a partner can go down: only when tiers count a rolling 12 months (or points are taken back).
      canGoDown: s.tierBasis !== 'lifetime',
    };
  });
}

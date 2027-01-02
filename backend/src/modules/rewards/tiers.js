import mongoose from 'mongoose';
import { asCompany } from '../../utils/tenantContext.js';
import { RewardAccount, RewardEntry, DEFAULT_TIERS, STAGES } from './model.js';

/**
 * Membership tiers (docs/CHANNEL_NETWORK_PLAN.md phase F, section 7 of the brief). One list of tiers (their keys and names are what a
 * gift's or a coupon's "lowest tier" points at), with figures for distributors and for dealers that fall back to the tier's own
 * when a stage has none: settings saved before stages existed behave exactly as they did.
 *
 * What a tier is reached on (RewardSettings.tierBasis):
 *   lifetime      qualifying points over the partner's whole time;
 *   12m           qualifying points of the last 12 months (a partner can move down);
 *   purchases12m  what the partner bought in the last 12 months, in paise before GST (RewardAccount.purchases12m, worked out by the
 *                 tier job in tier-watch.js and kept on the account, so a long list never sums a year of sales on each read).
 * The figure a tier needs is `min` (points) or `minValue` (paise); the rest of the module reads both through `tierOf`.
 */

const oid = (x) => new mongoose.Types.ObjectId(String(x));

export const tierUnit = (s) => (s?.tierBasis === 'purchases12m' ? 'rupees' : 'points');

/** One tier's figures for a stage (or for the tier itself when no stage is given): what the stage sets, else the tier's own. */
export function stageFigures(t, stage) {
  const o = (STAGES.includes(stage) && t[stage]) || {};
  return { min: o.min ?? t.min ?? 0, minValue: o.minValue ?? t.minValue ?? null, multiplier: o.multiplier ?? t.multiplier ?? 1 };
}

/** The tiers a stage is measured against, lowest first, each with the figure it needs in the settings' basis. */
export function tiersFor(s, stage) {
  const unit = tierUnit(s);
  return [...(s.tiers?.length ? s.tiers : DEFAULT_TIERS)]
    .map((t) => {
      const f = stageFigures(t, stage);
      return { key: t.key, name: t.name, benefits: t.benefits || [], multiplier: f.multiplier || 1, min: unit === 'rupees' ? f.minValue : f.min };
    })
    .filter((t) => Number.isFinite(t.min))
    .sort((a, b) => a.min - b.min);
}

/** The tier a partner is in for `q` (points, or paise of purchases), how far to the next, and the unit of those figures. */
export function tierOf(s, q, stage) {
  const tiers = tiersFor(s, stage);
  let at = tiers[0];
  for (const t of tiers) if (q >= t.min) at = t;
  const next = tiers.find((t) => t.min > q) || null;
  const view = (t) => ({ key: t.key, name: t.name, min: t.min, multiplier: t.multiplier || 1, benefits: t.benefits || [] });
  return {
    tier: view(at),
    next: next ? { ...view(next), needed: next.min - q } : null,
    progress: next ? Math.max(0, Math.min(100, Math.floor(((q - at.min) * 100) / (next.min - at.min)))) : 100,
    unit: tierUnit(s),
  };
}

/**
 * What each partner qualifies on, by partner: the account's lifetime points, the entries of the last 12 months, or the purchases the
 * tier job last worked out (paise).
 */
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
    const field = s.tierBasis === 'purchases12m' ? 'purchases12m' : 'qualifying';
    const rows = await asCompany(() => RewardAccount.find({ tenantId, partnerId: { $in: ids } }).select(`partnerId ${field}`).lean());
    for (const r of rows) out.set(String(r.partnerId), Math.max(0, r[field] || 0));
  }
  return out;
}

export function accountView(s, acc, q, stage) {
  const a = acc || {};
  return {
    available: a.available || 0, waiting: a.waiting || 0, reserved: a.reserved || 0,
    earned: a.earned || 0, redeemed: a.redeemed || 0, takenBack: a.takenBack || 0, expired: a.expired || 0,
    qualifying: q, ...tierOf(s, q, stage),
  };
}

/** What the partner's page shows as its badge ("Gold member"): the tier, its multiplier, and how far to the next one. */
export function badgeOf(s, q, stage) {
  const v = tierOf(s, q, stage);
  return {
    key: v.tier.key, name: v.tier.name, label: `${v.tier.name} member`, multiplier: v.tier.multiplier, unit: v.unit, qualifying: q, progress: v.progress,
    next: v.next ? { key: v.next.key, name: v.next.name, min: v.next.min, needed: v.next.needed } : null,
  };
}

// ------------------------------------------------------------------ checking a set of tiers

const strictlyUp = (list) => list.every((v, i) => i === 0 || v > list[i - 1]);

/**
 * Why a list of tiers (as saved: lowest first) cannot be used, in plain words, or null. Every stage (and the tier's own figures)
 * must start at 0 and each tier must need more than the one before, so everyone is in a tier and the order of the tiers is the same
 * for distributors and dealers (a gift's "lowest tier" means the same for both). The rupee figures are checked only when tiers are
 * reached on purchases.
 */
export function tierProblem(list, basis) {
  const tiers = [...list].sort((a, b) => a.min - b.min);
  const kinds = [[undefined, 'The tiers'], ...STAGES.map((st) => [st, st === 'distributor' ? 'For distributors' : 'For dealers'])];
  for (const [stage, who] of kinds) {
    const mins = tiers.map((t) => stageFigures(t, stage).min);
    if (mins[0] !== 0) return `${who}: the lowest tier must start at 0 points`;
    if (!strictlyUp(mins)) return `${who}: each tier must need more points than the one before it`;
    if (basis === 'purchases12m') {
      const values = tiers.map((t) => stageFigures(t, stage).minValue);
      if (values.some((v) => v == null)) return `${who}: every tier needs the purchases it is reached on (in ₹)`;
      if (values[0] !== 0) return `${who}: the lowest tier must start at ₹0`;
      if (!strictlyUp(values)) return `${who}: each tier must need more purchases than the one before it`;
    }
  }
  return null;
}

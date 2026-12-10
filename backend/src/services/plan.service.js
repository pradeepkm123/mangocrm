import { PlatformConfig } from '../models/index.js';
import { FEATURES, PLANS } from '../config/permissions.js';

/** Today in India (YYYY-MM-DD). Kept here rather than imported, to avoid an auth → helpers import cycle. */
export const todayIst = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** Whether plans & billing are switched on for the platform (off by default: no plan limits). */
export const plansOn = (cfg = {}) => cfg.plans !== false;

/**
 * What an organization may use right now, from its plan and subscription period.
 * With plans & billing switched off (cfg.plans === false, the platform default) nothing is limited.
 *
 *  kind     trial | paid | free | none (no end date: assigned by the platform owner, never expires)
 *           | unlimited (plans & billing are off)
 *  until    last included day (YYYY-MM-DD, IST) or null
 *  expired  the trial or paid period has ended, so only the free plan applies
 *  modules  plan features (FEATURES keys) that are on
 *  seats    how many active users the organization may have
 */
export function entitlement(tenant, cfg = {}, today = todayIst()) {
  const plan = PLANS[tenant.plan] ? tenant.plan : 'free';
  if (!plansOn(cfg)) return { plan, kind: 'unlimited', was: null, until: null, daysLeft: null, expired: false, modules: [...FEATURES], all: true, seats: Infinity };
  const sub = tenant.subscription || {};
  const until = sub.until || null;
  const expired = Boolean(until && until < today);
  const freeUsers = cfg.freeUsers || PLANS.free.maxUsers;
  const was = plan === 'trial' ? 'trial' : 'paid';
  if (expired || plan === 'free') {
    return { plan, kind: 'free', was: expired ? was : null, until, daysLeft: null, expired, modules: [...PLANS.free.modules], all: false, seats: freeUsers };
  }
  const modules = plan === 'custom' ? (sub.modules || []).filter((m) => FEATURES.includes(m)) : [...PLANS[plan].modules];
  return {
    plan,
    kind: plan === 'trial' ? 'trial' : until ? 'paid' : 'none',
    was: null,
    until,
    daysLeft: until ? daysBetween(today, until) : null,
    expired: false,
    modules,
    all: FEATURES.every((f) => modules.includes(f)),
    seats: sub.seats || PLANS[plan].maxUsers,
  };
}

export const daysBetween = (fromYmd, toYmd) => Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 864e5);

export function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Calendar months, clamped to the month's last day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

// The config is read on every authenticated request (for free-plan seats), so keep it briefly in memory.
let cache = null;
let cachedAt = 0;
const TTL = 30_000;

export async function platformConfig() {
  if (cache && Date.now() - cachedAt < TTL) return cache;
  const doc = await PlatformConfig.findOneAndUpdate({ key: 'main' }, { $setOnInsert: { key: 'main' } }, { upsert: true, returnDocument: 'after' });
  cache = doc.toObject();
  cachedAt = Date.now();
  return cache;
}
export const clearPlatformConfigCache = () => { cache = null; };

import { asCompany } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import { withTxn } from '../../services/billing.service.js';
import { tellPartner } from '../partners/notices.js';
import { dayText } from '../procure/words.js';
import { ymdOf } from '../billing-plus/util.js';
import { RewardAccount, RewardEntry, RewardSettings } from './model.js';

/**
 * Point expiry (docs/CHANNEL_NETWORK_PLAN.md phase F; the brief's sections 3 and 12). Off until the company says after how many
 * months points expire (Rewards > Settings). Then:
 *  - only points a partner can spend expire: never those waiting for a sale to be paid, nor those held for a gift request;
 *  - oldest first: whatever was spent or taken came out of the oldest points;
 *  - a point's months start on the India day it was counted, or on the day expiry was switched on if that is later;
 *  - points given back by a gift request that was rejected or cancelled keep the date they had;
 *  - the tier is not touched (an "expired" entry changes no qualifying points);
 *  - nothing expires while the programme is off or the partner's rewards are frozen;
 *  - reminders 60, 30 and 7 days before, once each.
 * Nothing is stored per point: which points are left is worked out from the ledger each time (`replay`), so entries made before
 * expiry existed need no migration, and running the job twice changes nothing.
 */

export const REMIND_DAYS = [60, 30, 7];
export const SOON_DAYS = 60;
const DAY = 864e5;
const fmt = (n) => Math.abs(n).toLocaleString('en-IN');
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);

/** A calendar day `n` months later (31 January + 1 month is the last day of February). */
export function addMonthsYmd(ymd, n) {
  const [y, m, d] = ymd.split('-').map(Number);
  const months = y * 12 + (m - 1) + n;
  const year = Math.floor(months / 12);
  const month = months - year * 12; // 0 to 11
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return `${year}-${String(month + 1).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

export const expiryOn = (s) => Boolean(s?.enabled && s.expiryMonths);

/** The last day points counted at `at` can be used; from the next day (India) they are past it. */
export function expiryDayOf(at, s) {
  const counted = ymdOf(at);
  const from = s.expirySince && s.expirySince > counted ? s.expirySince : counted;
  return addMonthsYmd(from, s.expiryMonths);
}

// The points a sale earned: what a return, a cancelled invoice or a rejected payment takes back comes out of these first. A sale's
// early-payment bonus is its own (its entries change no qualifying points).
const saleKey = (e) => (e.ref?.transferId && ['earned', 'held', 'taken_back'].includes(e.kind) ? `${e.ref.transferId}|${e.qualifying ? 'goods' : 'early'}` : null);
// What was asked for with points (a gift, a points coupon), so that giving them back finds the same points.
const askKey = (ref) => (ref?.orderId ? `o:${ref.orderId}` : ref?.couponId ? `c:${ref.couponId}` : null);

/**
 * Which points are left unspent, from a partner's ledger (oldest entry first): the lots still holding points, and for each sale
 * how many of its points expired. Points taken when there were none left (a return after they were spent) are owed, and repaid
 * by the next points that come in.
 */
export function replay(entries) {
  const lots = []; // { at, left, key, entryId }
  const spent = new Map(); // what a gift request (o:<order>) or another take (e:<entry>) came out of: [{ lot, n }]
  const expiredOf = new Map();
  let owed = 0;
  let head = 0; // lots before it are empty
  for (const e of entries) {
    if (e.points > 0) {
      let n = e.points;
      const repaid = Math.min(owed, n);
      owed -= repaid;
      n -= repaid;
      // Given back (a gift request rejected or cancelled, a take by hand reversed): into the points it came out of, with their dates.
      const back = e.kind === 'released' ? spent.get(askKey(e.ref)) : e.reversalOf ? spent.get(`e:${e.reversalOf}`) : null;
      while (back?.length && n > 0) {
        const u = back[back.length - 1];
        const k = Math.min(u.n, n);
        u.lot.left += k;
        u.n -= k;
        n -= k;
        head = 0;
        if (!u.n) back.pop();
      }
      if (n > 0) lots.push({ at: e.at, left: n, key: saleKey(e), entryId: String(e._id) });
    } else if (e.points < 0) {
      let n = -e.points;
      const used = [];
      const take = (lot) => {
        const k = Math.min(lot.left, n);
        if (k <= 0) return;
        lot.left -= k;
        n -= k;
        used.push({ lot, n: k });
        // How many expired of each line ('e:<entry>'), and of each sale's points.
        if (e.kind === 'expired') for (const key of [`e:${lot.entryId}`, ...(lot.key ? [lot.key] : [])]) expiredOf.set(key, (expiredOf.get(key) || 0) + k);
      };
      // A hand credit reversed, or a sale's points taken back, come out of their own points first; then the oldest.
      if (e.reversalOf) lots.filter((l) => l.entryId === String(e.reversalOf)).forEach(take);
      else if (saleKey(e)) { const key = saleKey(e); lots.filter((l) => l.key === key).forEach(take); }
      while (head < lots.length && !lots[head].left) head += 1;
      for (let i = head; n > 0 && i < lots.length; i++) take(lots[i]);
      owed += n;
      const ask = e.kind === 'redeemed' && askKey(e.ref);
      if (ask) spent.set(ask, [...(spent.get(ask) || []), ...used]);
      else spent.set(`e:${e._id}`, used);
    }
  }
  return { lots: lots.filter((l) => l.left > 0), expiredOf };
}

const ledgerOf = (tenantId, partnerId, session) => RewardEntry.find({ tenantId, partnerId }).sort({ at: 1, _id: 1 }).select('at kind points qualifying ref reversalOf').session(session || null).lean();

/** The points left by the day they can last be used (`upcoming`, soonest first), and those already past it (`due`). */
export function byDay(lots, s, day) {
  const map = new Map();
  let due = 0;
  for (const l of lots) {
    const d = expiryDayOf(l.at, s);
    if (d < day) due += l.left;
    else map.set(d, (map.get(d) || 0) + l.left);
  }
  return { due, upcoming: [...map].map(([d, points]) => ({ day: d, points, daysLeft: daysBetween(day, d) })).sort((a, b) => a.day.localeCompare(b.day)) };
}

export async function upcomingOf(tenantId, s, partnerId, now = new Date()) {
  const entries = await asCompany(() => ledgerOf(tenantId, partnerId));
  return byDay(replay(entries).lots, s, ymdOf(now));
}

/** `upcomingOf` for many partners at once (the report): partner id (as text) → byDay's answer. */
export async function upcomingFor(tenantId, s, partnerIds, now = new Date()) {
  const entries = await asCompany(() => RewardEntry.find({ tenantId, partnerId: { $in: partnerIds } }).sort({ at: 1, _id: 1 }).select('partnerId at kind points qualifying ref reversalOf').lean());
  const by = new Map(partnerIds.map((id) => [String(id), []]));
  for (const e of entries) by.get(String(e.partnerId))?.push(e);
  const day = ymdOf(now);
  return new Map([...by].map(([id, list]) => [id, byDay(replay(list).lots, s, day)]));
}

/** "Expiring soon" for the member sheet and the partner's page: the points lapsing in the next 60 days, and the next days. */
export async function expiringOf(tenantId, s, partnerId, now = new Date()) {
  const off = { on: false, months: s.expiryMonths || null, since: s.expirySince || null, soonDays: SOON_DAYS, soon: 0, next: null, upcoming: [] };
  if (!expiryOn(s)) return off;
  // Nothing lapses while the account is frozen, so no date is put before anyone then.
  if (await asCompany(() => RewardAccount.exists({ tenantId, partnerId, frozen: true }))) return { ...off, on: true };
  const list = (await upcomingOf(tenantId, s, partnerId, now)).upcoming;
  const plain = (u) => ({ day: u.day, points: u.points });
  return {
    ...off, on: true,
    soon: list.filter((u) => u.daysLeft <= SOON_DAYS).reduce((a, u) => a + u.points, 0),
    next: list[0] ? plain(list[0]) : null,
    upcoming: list.slice(0, 6).map(plain),
  };
}

/**
 * Of the `points` a return or a cancelled invoice takes back for one sale, how many to really take: those of the sale that have
 * already expired are not taken a second time. Inside the caller's transaction, before its entry is written.
 */
export async function notExpired(ctx, partnerId, transferId, points, session) {
  if (!(points > 0) || !(await RewardEntry.exists({ tenantId: ctx.tenantId, partnerId, kind: 'expired' }).session(session))) return points;
  const entries = await ledgerOf(ctx.tenantId, partnerId, session);
  const key = `${transferId}|goods`;
  const gone = replay(entries).expiredOf.get(key) || 0;
  if (!gone) return points;
  const still = entries.filter((e) => saleKey(e) === key).reduce((a, e) => a + e.points, 0);
  return Math.min(points, Math.max(0, still - gone));
}

/** How many points of one line have expired (a credit by hand with any of them gone cannot be reversed). */
export async function expiredOfLine(ctx, partnerId, entryId, session) {
  if (!(await RewardEntry.exists({ tenantId: ctx.tenantId, partnerId, kind: 'expired' }).session(session))) return 0;
  return replay(await ledgerOf(ctx.tenantId, partnerId, session)).expiredOf.get(`e:${entryId}`) || 0;
}

// ------------------------------------------------------------------ the daily job

const settingsFor = (tenantId) => RewardSettings.findOne({ tenantId, singleton: true }).select('enabled expiryMonths expirySince').lean();

/** One partner's points past their day leave its available points, with one "expired" entry. Returns how many. */
async function expireOne(ctx, s, partnerId, now) {
  const points = await withTxn(async (session) => {
    const { due } = byDay(replay(await ledgerOf(ctx.tenantId, partnerId, session)).lots, s, ymdOf(now));
    if (due <= 0) return 0;
    const acc = await RewardAccount.findOne({ tenantId: ctx.tenantId, partnerId }).select('available frozen').session(session).lean();
    const take = Math.min(due, acc?.available || 0);
    if (take <= 0 || acc.frozen) return 0;
    // Changed only if the points are still there: of two runs at once, one meets the other's write and works it out again.
    const after = await RewardAccount.findOneAndUpdate({ tenantId: ctx.tenantId, partnerId, frozen: { $ne: true }, available: { $gte: take } }, { $inc: { available: -take, expired: take } }, { new: true, session });
    if (!after) return 0;
    await RewardEntry.create([{
      tenantId: ctx.tenantId, partnerId, at: now, kind: 'expired', points: -take, balance: after.available, qualifying: 0,
      text: `Points expired: not used within ${s.expiryMonths} months`, approval: { how: `Expired after ${s.expiryMonths} months`, at: now },
    }], { session });
    return take;
  });
  if (points) {
    await tellPartner(ctx.tenantId, { _id: partnerId }, { type: 'portal.rewards', title: `${fmt(points)} reward points expired`, body: `They were not used within ${s.expiryMonths} months. See your points history.`, link: '/portal/rewards' });
  }
  return points;
}

// A reminder's stage for the days left: 7, 30 or 60 (null: too far off).
const stageOf = (days) => [...REMIND_DAYS].reverse().find((t) => days <= t) ?? null;

/**
 * Tells one partner, once at each of 60, 30 and 7 days, about points about to lapse. Points lapsing in the week after those due
 * go in the same notice, so a partner who earns every day is not told every day. What was told is kept on its account.
 */
async function remindOne(ctx, s, acc, now) {
  const day = ymdOf(now);
  const { upcoming } = byDay(replay(await ledgerOf(ctx.tenantId, acc.partnerId)).lots, s, day);
  const told = new Set(acc.expiryTold || []);
  const keys = [];
  const picked = new Map(); // day → points, each day once
  for (const stage of [...REMIND_DAYS].sort((a, b) => a - b)) {
    if (!upcoming.some((u) => stageOf(u.daysLeft) === stage && !told.has(`${u.day}|${stage}`))) continue;
    for (const u of upcoming) {
      if (u.daysLeft > stage + 6 || told.has(`${u.day}|${stage}`) || picked.has(u.day)) continue;
      picked.set(u.day, u.points);
      keys.push(`${u.day}|${stage}`);
    }
  }
  if (!keys.length) return 0;
  const marked = await RewardAccount.updateOne({ tenantId: ctx.tenantId, partnerId: acc.partnerId, expiryTold: { $nin: keys } }, { $addToSet: { expiryTold: { $each: keys } } });
  if (!marked.modifiedCount) return 0; // another run told it a moment ago
  await RewardAccount.updateOne({ tenantId: ctx.tenantId, partnerId: acc.partnerId }, { $pull: { expiryTold: { $lt: day } } });
  const days = [...picked.keys()].sort();
  const total = [...picked.values()].reduce((a, p) => a + p, 0);
  const body = days.length === 1
    ? `Use them by ${dayText(days[0])}: after that day they lapse.`
    : `The first lapse after ${dayText(days[0])}, the last after ${dayText(days[days.length - 1])}. Use them on a gift before then.`;
  await tellPartner(ctx.tenantId, { _id: acc.partnerId }, { type: 'portal.rewards', title: `${fmt(total)} reward points expire soon`, body, link: '/portal/rewards' });
  return 1;
}

/**
 * Expires what is past its day and sends the reminders due, for every partner with points to spend (or one). Safe to run as
 * often as wanted: a second run finds nothing left to do.
 */
export async function runExpiry(ctx, { partnerId, now = new Date(), remind = true } = {}) {
  return asCompany(async () => {
    const out = { expired: 0, reminded: 0, failed: 0 };
    const s = await settingsFor(ctx.tenantId);
    if (!expiryOn(s)) return out;
    const accounts = await RewardAccount.find({ tenantId: ctx.tenantId, ...(partnerId ? { partnerId } : {}), available: { $gt: 0 }, frozen: { $ne: true } }).select('partnerId expiryTold').lean();
    // Each partner on its own: one that fails does not stop the rest.
    for (const a of accounts) {
      try {
        out.expired += await expireOne(ctx, s, a.partnerId, now);
        if (remind) out.reminded += await remindOne(ctx, s, a, now);
      } catch (err) {
        out.failed += 1;
        logger.warn({ err, partnerId: String(a.partnerId) }, 'reward points expiry failed for a partner');
      }
    }
    return out;
  });
}

/** Before points are shown or spent, without failing the request that asked. */
export async function expireQuietly(ctx, opts) {
  try {
    return await runExpiry(ctx, { ...opts, remind: false });
  } catch {
    return null;
  }
}

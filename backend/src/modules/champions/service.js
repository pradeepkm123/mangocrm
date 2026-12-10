import { User, Lead, Service, Payment, AuditLog } from '../../models/index.js';
import { CallLog } from '../calls/model.js';
import { FieldVisit } from '../field/model.js';
import { can, hasFeature } from '../../middleware/auth.js';
import { localDate } from '../../services/helpers.js';

/**
 * Champions: who did the most in a period (yesterday, this month, last month — India time), in six
 * categories, read from the records themselves:
 *
 *   money     Payments received (Payment.receivedBy, receivedAt). Everyone can be in it.
 *   services  Service tickets / jobs finished: work marked done (doneAt) or, for tickets closed on the
 *             desk without the job flow, resolved (completedAt); cancelled tickets do not count. Each
 *             job counts once for its technician and once for its helper.            Plan feature `service`.
 *   leads     Leads created (Lead.ownerId is the person who added it, createdAt).    Plan feature `leads`.
 *   calls     Calls made or answered on the call log (incoming + outgoing; missed and
 *             rejected calls are not counted), by the phone's owner (CallLog.userId). Plan feature `leads`.
 *   followups Work on leads that already exist, one point each for
 *               - a note written on a lead (not the note typed when the lead was created),
 *               - a call with a lead's number (incoming or outgoing, matched to the lead; the call
 *                 that created a lead counts under "leads", not here),
 *               - moving a lead's follow-up date (audit trail `lead.update` with a followUp change).
 *                                                                                    Plan feature `leads`.
 *   visits    Field visits checked out (completed) on a day in the period (FieldVisit.date). Plan feature `field`.
 *
 * Only active members are ranked and zero values are skipped. Places use competition ranking: equal
 * values share a place and the next place is skipped (10, 8, 8, 5 → 1st, 2nd, 2nd, out), and
 * places 1 / 2 / 3 are Platinum / Gold / Silver. A category whose plan feature is off is left out.
 * Amounts of money are only returned to people who may see payments (payments.view); everyone
 * else sees the ranking without the figures.
 */

export const PERIODS = ['yesterday', 'month', 'last_month'];
export const TIERS = ['platinum', 'gold', 'silver'];
/** Rows returned per category (ties at the last place can make a list longer than three). */
export const MAX_ROWS = 5;

const TZ = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60_000;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const monthStart = (ymd) => `${ymd.slice(0, 7)}-01`;
const shiftMonth = (first, n) => {
  const [y, m] = first.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};
/** The instant a calendar day starts in India. */
const istMidnight = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - IST_OFFSET_MS);
const dayLabel = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const monthLabel = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * [from, to) instants and inclusive YYYY-MM-DD days of a period, India time.
 * yesterday: the whole of yesterday · month: this calendar month · last_month: the previous one.
 */
export function periodBounds(period = 'yesterday', now = new Date()) {
  const today = localDate(TZ, now);
  let a, b, label;
  if (period === 'yesterday') {
    a = addDays(today, -1); b = today; label = dayLabel(a);
  } else if (period === 'month') {
    a = monthStart(today); b = shiftMonth(a, 1); label = monthLabel(a);
  } else if (period === 'last_month') {
    b = monthStart(today); a = shiftMonth(b, -1); label = monthLabel(a);
  } else {
    throw new Error(`Unknown period ${period}`);
  }
  return { period, from: istMidnight(a), to: istMidnight(b), fromYmd: a, toYmd: addDays(b, -1), label, today };
}

export const CATEGORIES = [
  { key: 'money', title: 'Most money collected', audience: 'Everyone', unit: 'paise', noun: { one: 'payment', many: 'payments' } },
  { key: 'services', title: 'Most services done', audience: 'Technicians', unit: 'count', noun: { one: 'job', many: 'jobs' }, feature: 'service' },
  { key: 'leads', title: 'Most leads added', audience: 'Sales', unit: 'count', noun: { one: 'lead', many: 'leads' }, feature: 'leads' },
  { key: 'calls', title: 'Most calls', audience: 'Sales', unit: 'count', noun: { one: 'call', many: 'calls' }, feature: 'leads' },
  { key: 'followups', title: 'Most lead follow-ups', audience: 'Sales & admin', unit: 'count', noun: { one: 'follow-up', many: 'follow-ups' }, feature: 'leads' },
  { key: 'visits', title: 'Most site visits', audience: 'Field', unit: 'count', noun: { one: 'visit', many: 'visits' }, feature: 'field' },
];

export const ANSWERED = ['incoming', 'outgoing'];
const toMap = (rows) => new Map(rows.filter((r) => r._id).map((r) => [String(r._id), r.v]));
const addInto = (into, rows) => {
  for (const r of rows) if (r._id) into.set(String(r._id), (into.get(String(r._id)) || 0) + r.v);
  return into;
};

/** userId → value for one category (the Staff report counts follow-ups and visits the same way). */
export const TALLY = {
  money: async (t, r) => toMap(await Payment.aggregate([
    { $match: { tenantId: t, deletedAt: null, receivedBy: { $ne: null }, receivedAt: { $gte: r.from, $lt: r.to } } },
    { $group: { _id: '$receivedBy', v: { $sum: '$amount' } } },
  ])),
  services: async (t, r) => toMap(await Service.aggregate([
    { $match: { tenantId: t, deletedAt: null, status: { $ne: 'Cancelled' }, $or: [{ doneAt: { $gte: r.from, $lt: r.to } }, { doneAt: null, status: 'Resolved', completedAt: { $gte: r.from, $lt: r.to } }] } },
    // Technician and helper each get the job once (the same person in both roles counts once).
    { $project: { crew: { $setUnion: [[{ $ifNull: ['$technicianId', null] }, { $ifNull: ['$helperId', null] }]] } } },
    { $unwind: '$crew' },
    { $match: { crew: { $ne: null } } },
    { $group: { _id: '$crew', v: { $sum: 1 } } },
  ])),
  leads: async (t, r) => toMap(await Lead.aggregate([
    { $match: { tenantId: t, deletedAt: null, ownerId: { $ne: null }, createdAt: { $gte: r.from, $lt: r.to } } },
    { $group: { _id: '$ownerId', v: { $sum: 1 } } },
  ])),
  calls: async (t, r) => toMap(await CallLog.aggregate([
    { $match: { tenantId: t, deletedAt: null, direction: { $in: ANSWERED }, startedAt: { $gte: r.from, $lt: r.to } } },
    { $group: { _id: '$userId', v: { $sum: 1 } } },
  ])),
  followups: async (t, r) => {
    const [notes, calls, moved] = await Promise.all([
      Lead.aggregate([
        { $match: { tenantId: t, deletedAt: null, 'notes.at': { $gte: r.from, $lt: r.to } } },
        { $project: { createdAt: 1, notes: { $filter: { input: '$notes', as: 'n', cond: { $and: [{ $gte: ['$$n.at', r.from] }, { $lt: ['$$n.at', r.to] }] } } } } },
        { $unwind: '$notes' },
        // The note typed into the "new lead" form is part of adding the lead, not a follow-up.
        { $match: { 'notes.by': { $ne: null }, $expr: { $gt: ['$notes.at', { $add: ['$createdAt', 60_000] }] } } },
        { $group: { _id: '$notes.by', v: { $sum: 1 } } },
      ]),
      CallLog.aggregate([
        { $match: { tenantId: t, deletedAt: null, direction: { $in: ANSWERED }, 'match.kind': 'lead', status: { $ne: 'accepted' }, startedAt: { $gte: r.from, $lt: r.to } } },
        { $group: { _id: '$userId', v: { $sum: 1 } } },
      ]),
      AuditLog.aggregate([
        { $match: { tenantId: t, action: 'lead.update', 'changes.followUp': { $exists: true }, createdAt: { $gte: r.from, $lt: r.to } } },
        { $group: { _id: '$userId', v: { $sum: 1 } } },
      ]),
    ]);
    return addInto(addInto(addInto(new Map(), notes), calls), moved);
  },
  visits: async (t, r) => toMap(await FieldVisit.aggregate([
    { $match: { tenantId: t, deletedAt: null, date: { $gte: r.fromYmd, $lte: r.toYmd }, 'checkOut.at': { $ne: null } } },
    { $group: { _id: '$userId', v: { $sum: 1 } } },
  ])),
};

/**
 * Competition ranking of [{ id, name, value }]: zero values dropped, ties share a place, places
 * 1–3 kept. Sorted by value, then name.
 */
export function rankEntries(entries) {
  const sorted = entries.filter((e) => e.value > 0).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const out = [];
  sorted.forEach((e, i) => {
    const rank = i > 0 && e.value === sorted[i - 1].value ? out[i - 1].rank : i + 1;
    out.push({ ...e, rank });
  });
  return out.filter((e) => e.rank <= TIERS.length).map((e) => ({ ...e, tier: TIERS[e.rank - 1] }));
}

/** GET /champions — the leaderboard for a period. */
export async function champions(ctx, { period = 'yesterday', now = new Date() } = {}) {
  const r = periodBounds(period, now);
  const cats = CATEGORIES.filter((c) => !c.feature || hasFeature(ctx, c.feature));
  const tallies = await Promise.all(cats.map((c) => TALLY[c.key](ctx.tenantId, r)));

  const ids = [...new Set(tallies.flatMap((m) => [...m.keys()]))];
  const people = ids.length
    // The people of the branch being viewed: an Admin staff's own branch, or the one the Super Admin picked.
    ? await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $in: ids }, ...(ctx.branchId ? { branchId: ctx.branchId } : {}) }).select('name title roleId photoFileId').populate({ path: 'roleId', select: 'name' })
    : [];
  const byId = new Map(people.map((u) => [String(u._id), u]));
  const me = String(ctx.userId);
  const showMoney = can(ctx, 'payments.view');

  let best = null;
  const categories = cats.map((c, i) => {
    const ranked = rankEntries([...tallies[i]].filter(([id]) => byId.has(id)).map(([id, value]) => ({ id, name: byId.get(id).name, value })));
    const mine = ranked.find((e) => e.id === me);
    if (mine && (!best || mine.rank < best.rank)) best = { rank: mine.rank, tier: mine.tier, category: c.key, title: c.title };
    // Keep the list short, but never hide the viewer's own row.
    const shown = ranked.slice(0, MAX_ROWS);
    if (mine && !shown.includes(mine)) shown.push(mine);
    const hidden = c.unit === 'paise' && !showMoney;
    return {
      key: c.key, title: c.title, audience: c.audience, unit: c.unit, noun: c.noun, valuesHidden: hidden,
      rows: shown.map((e) => {
        const u = byId.get(e.id);
        return { rank: e.rank, tier: e.tier, user: { id: e.id, name: u.name, role: u.title || u.roleId?.name || '', photoUrl: u.photoUrl }, value: hidden ? null : e.value, you: e.id === me };
      }),
      more: ranked.length - shown.length,
    };
  });

  return {
    period: r.period,
    label: r.label,
    from: r.fromYmd,
    to: r.toYmd,
    today: r.today,
    categories,
    me: best,
    empty: categories.every((c) => c.rows.length === 0),
  };
}

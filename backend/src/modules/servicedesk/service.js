import mongoose from 'mongoose';
import { Service, Payment, User } from '../../models/index.js';
import { OPEN_SERVICE_STATUSES } from '../../config/permissions.js';
import { assertId, can, scopeFilter } from '../../middleware/auth.js';
import { branchMatch } from '../../models/plugins.js';
import { localDate, resolveRange } from '../../services/helpers.js';
import { SCOPE } from '../../services/service.service.js';
import { openableIds } from '../../services/openable.js';
import { ApiError } from '../../utils/errors.js';
import { OPEN_WORK } from '../serviceops/common.js';
import { FINISHED_AT, crewPeople, finishedIn, monthRange } from '../serviceops/ops.service.js';

/**
 * The dashboard's "Service desk": live ticket counts, the last 14 days, money received and the
 * crew. Every figure is an aggregation over the caller's records:
 *
 * - Tickets use the same record scope and branch filter as the dashboard's services section
 *   (`scopeFilter(ctx, ['technicianId','helperId','createdBy'])` + `branchMatch()`), so a technician
 *   with "own" scope counts only the tickets they are on or created.
 * - Money (only with payments.view or billing.view) follows the dashboard's revenue section:
 *   payments are company-wide, like the Payments page those permissions open.
 * - The crew table (only with services.assign) counts the tickets in the same scope.
 *
 * Definitions:
 * - "Open work" of a person: tickets they are technician / helper on in Assigned, In Progress or
 *   Work Pending (OPEN_WORK; Awaiting Payment is work done, waiting for money). Same as Crew stats.
 * - "Finished": `doneAt` in the period, or resolved (`completedAt`) in it without a `doneAt`
 *   (finishedIn in serviceops/ops.service.js, shared with Crew stats).
 * - "Assigned in the month" (crew): the person is the ticket's current technician (or helper), the
 *   ticket is not cancelled, and it was created in the month or moved into Assigned during it.
 * - Service-charge collection: tickets created this month that are not cancelled; billed =
 *   Σ max(charges − discount, 0) per ticket, paid = Σ min(paid, billed) per ticket, outstanding =
 *   billed − paid.
 */

const TZ = 'Asia/Kolkata';
const DAYS = 14;
const Branch = () => mongoose.models.Branch;
const day = (field) => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone: TZ } });
/** Adds conditions with $and, so a second $or never overwrites the scope's $or. */
const and = (m, ...extra) => ({ ...m, $and: [...(m.$and || []), ...extra] });

export const thisMonth = () => localDate(TZ).slice(0, 7);

/** The last n IST days (oldest first, today last) and their [from, to) instants. */
function lastDays(n) {
  const today = localDate(TZ);
  const keys = Array.from({ length: n }, (_, i) => new Date(Date.parse(`${today}T00:00:00Z`) - (n - 1 - i) * 864e5).toISOString().slice(0, 10));
  const r = resolveRange({ range: 'custom', from: keys[0], to: today });
  return { keys, from: r.from, to: r.to };
}

/** Tickets the caller may see: tenant, not deleted, record scope, branch being viewed. */
const ticketMatch = (ctx) => ({ tenantId: ctx.tenantId, deletedAt: null, ...scopeFilter(ctx, SCOPE), ...branchMatch() });

async function branchNames(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length || !Branch()) return new Map();
  const rows = await Branch().find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name').lean();
  return new Map(rows.map((b) => [String(b._id), b.name]));
}

async function people(ctx, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await User.find({ tenantId: ctx.tenantId, _id: { $in: list } }).select('name branchId photoFileId');
  return new Map(rows.map((u) => [String(u._id), u]));
}

const nameOf = (v) => (v && typeof v === 'object' && 'name' in v ? v.name : null);

/** Top named issue types; the rest (other names, blank, and a type literally called "Other") merge into "Other". */
function topIssueTypes(rows, top = 5) {
  const named = rows.filter((r) => r._id && String(r._id).trim() && String(r._id).trim().toLowerCase() !== 'other').sort((a, b) => b.n - a.n || String(a._id).localeCompare(String(b._id)));
  const items = named.slice(0, top).map((r) => ({ type: String(r._id).trim(), n: r.n }));
  const rest = rows.reduce((a, r) => a + r.n, 0) - items.reduce((a, r) => a + r.n, 0);
  if (rest > 0) items.push({ type: 'Other', n: rest, other: true });
  return { total: items.reduce((a, r) => a + r.n, 0), items };
}

/**
 * Per-person ticket counts, as technician and as helper: open work now, finished / assigned in the
 * month (`inMonth`) and finished at any time (`allTime`). `oids` limits the people.
 * Returns Map(userId → counts).
 */
async function crewCounts(ctx, month, oids) {
  const m = ticketMatch(ctx);
  const r = monthRange(month);
  const inMonth = { $gte: r.from, $lt: r.to };
  // Assigned in the month: created in it, or moved into Assigned during it (history keeps those moves).
  const given = { $or: [{ createdAt: inMonth }, { history: { $elemMatch: { to: 'Assigned', at: inMonth } } }] };
  const per = (field, ...extra) => Service.aggregate([
    { $match: and({ ...m, [field]: { $in: oids } }, ...extra) },
    { $group: { _id: `$${field}`, n: { $sum: 1 } } },
  ]);
  const parts = await Promise.all([
    per('technicianId', { status: { $in: OPEN_WORK } }),
    per('helperId', { status: { $in: OPEN_WORK } }),
    per('technicianId', finishedIn(r.from, r.to)),
    per('helperId', finishedIn(r.from, r.to)),
    per('technicianId', { status: { $ne: 'Cancelled' } }, given),
    per('helperId', { status: { $ne: 'Cancelled' } }, given),
    per('technicianId', finishedIn()),
    per('helperId', finishedIn()),
  ]);
  const [openT, openH, doneT, doneH, gotT, gotH, everT, everH] = parts.map((rows) => new Map(rows.map((x) => [String(x._id), x.n])));
  const out = new Map();
  for (const id of oids.map(String)) {
    out.set(id, {
      openAsTech: openT.get(id) || 0,
      openAsHelper: openH.get(id) || 0,
      inMonth: { finishedAsTech: doneT.get(id) || 0, assignedAsTech: gotT.get(id) || 0, finishedAsHelper: doneH.get(id) || 0, assignedAsHelper: gotH.get(id) || 0 },
      allTime: { finishedAsTech: everT.get(id) || 0, finishedAsHelper: everH.get(id) || 0 },
    });
  }
  return out;
}

const active = (c) => c.openAsTech + c.openAsHelper + Object.values(c.inMonth).reduce((a, n) => a + n, 0) + Object.values(c.allTime).reduce((a, n) => a + n, 0) > 0;

/** "Technicians & helpers": the crew for a month (dispatchers only when they did field work). */
async function crewTable(ctx, month) {
  const { crew, dispatchers, oid, homeBranch } = await crewPeople(ctx);
  const [counts, branches, users] = await Promise.all([crewCounts(ctx, month, oid), branchNames(ctx, [...homeBranch.values()]), people(ctx, oid)]);
  const rows = crew
    .map((u) => ({ id: u.id, name: u.name, role: u.role || null, photoUrl: users.get(u.id)?.photoUrl || null, branch: branches.get(homeBranch.get(u.id)) || null, ...counts.get(u.id) }))
    .filter((r) => r.openAsTech !== undefined && (!dispatchers.has(r.id) || active(r)))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { month, rows };
}

export async function overview(ctx, { month } = {}) {
  const m = ticketMatch(ctx);
  const cur = resolveRange({ range: 'month' });
  const days = lastDays(DAYS);

  const [open, openJobs, resolved, opened, finished, issues, load, latest] = await Promise.all([
    Service.aggregate([
      { $match: { ...m, status: { $in: OPEN_SERVICE_STATUSES } } },
      { $group: { _id: { status: '$status', unassigned: { $eq: [{ $ifNull: ['$technicianId', null] }, null] } }, n: { $sum: 1 } } },
    ]),
    Service.aggregate([{ $match: { ...m, kind: 'Job', status: { $in: OPEN_SERVICE_STATUSES } } }, { $count: 'n' }]),
    Service.aggregate([{ $match: { ...m, status: 'Resolved', completedAt: { $gte: cur.from, $lt: cur.to } } }, { $count: 'n' }]),
    Service.aggregate([{ $match: { ...m, createdAt: { $gte: days.from, $lt: days.to } } }, { $group: { _id: day('$createdAt'), n: { $sum: 1 } } }]),
    Service.aggregate([{ $match: and(m, finishedIn(days.from, days.to)) }, { $group: { _id: day(FINISHED_AT), n: { $sum: 1 } } }]),
    // A ticket with several issue types ("Repair, Maintenance") counts once, under the first one.
    Service.aggregate([{ $match: m }, { $group: { _id: { $trim: { input: { $arrayElemAt: [{ $split: [{ $ifNull: ['$issueType', ''] }, ','] }, 0] } } }, n: { $sum: 1 } } }]),
    Service.aggregate([
      { $match: { ...m, status: { $in: OPEN_WORK }, technicianId: { $ne: null } } },
      { $group: { _id: '$technicianId', n: { $sum: 1 }, branches: { $addToSet: '$branchId' } } },
      { $sort: { n: -1, _id: 1 } },
      { $limit: 10 },
    ]),
    Service.find(m).sort({ createdAt: -1, _id: -1 }).limit(5)
      .populate([{ path: 'customerId', select: 'name company' }, { path: 'technicianId', select: 'name' }, { path: 'helperId', select: 'name' }])
      .select('ticketNo kind status issueType description createdAt branchId customerId technicianId helperId').lean(),
  ]);

  const count = (s) => open.filter((o) => o._id.status === s).reduce((a, o) => a + o.n, 0);
  const loadPeople = await people(ctx, load.map((l) => l._id));
  const names = await branchNames(ctx, [
    ...latest.map((s) => s.branchId),
    ...load.flatMap((l) => l.branches),
    ...[...loadPeople.values()].map((u) => u.branchId),
  ]);
  const openedBy = new Map(opened.map((x) => [x._id, x.n]));
  const finishedBy = new Map(finished.map((x) => [x._id, x.n]));

  const out = {
    month: month || thisMonth(),
    tiles: {
      new: count('New'),
      notAssigned: open.filter((o) => o._id.status === 'New' && o._id.unassigned).reduce((a, o) => a + o.n, 0),
      assigned: count('Assigned'),
      inProgress: count('In Progress'),
      workPending: count('Work Pending'),
      openJobs: openJobs[0]?.n || 0,
      awaitingPayment: count('Awaiting Payment'),
      resolvedThisMonth: resolved[0]?.n || 0,
    },
    tickets14: days.keys.map((d) => ({ day: d, opened: openedBy.get(d) || 0, finished: finishedBy.get(d) || 0 })),
    openNow: OPEN_SERVICE_STATUSES.map((status) => ({ status, n: count(status) })),
    issueTypes: topIssueTypes(issues),
    // Open work per technician; branches: the person's home branch first, then the other branches of those jobs.
    workload: load.map((l) => {
      const u = loadPeople.get(String(l._id));
      const ids = [u?.branchId, ...l.branches].filter(Boolean).map(String);
      return {
        id: String(l._id), name: u?.name || 'Former member', photoUrl: u?.photoUrl || null, n: l.n,
        branches: [...new Set(ids)].map((b) => names.get(b)).filter(Boolean),
      };
    }),
    latest: latest.map((s) => ({
      id: String(s._id), ticketNo: s.ticketNo, kind: s.kind || 'Service', status: s.status, issueType: s.issueType || null,
      description: s.description || '', createdAt: s.createdAt, branch: names.get(String(s.branchId)) || null,
      customer: s.customerId ? { name: s.customerId.name, company: s.customerId.company || null } : null,
      technician: nameOf(s.technicianId), helper: nameOf(s.helperId),
    })),
  };

  if (can(ctx, 'payments.view') || can(ctx, 'billing.view')) Object.assign(out, await money(ctx, m, cur, days));
  if (can(ctx, 'services.assign')) out.crew = await crewTable(ctx, month || thisMonth());
  return out;
}

/** Money received (company-wide, like the dashboard's revenue section) and service-charge collection. */
async function money(ctx, m, cur, days) {
  const pm = { tenantId: ctx.tenantId, deletedAt: null };
  const today = resolveRange({ range: 'today' });
  const [todayAgg, monthAgg, byDay, list, charges] = await Promise.all([
    Payment.aggregate([{ $match: { ...pm, receivedAt: { $gte: today.from, $lt: today.to } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 }, customers: { $addToSet: '$customerId' } } }]),
    Payment.aggregate([{ $match: { ...pm, receivedAt: { $gte: cur.from, $lt: cur.to } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    Payment.aggregate([{ $match: { ...pm, receivedAt: { $gte: days.from, $lt: days.to } } }, { $group: { _id: day('$receivedAt'), total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    Payment.find({ ...pm, receivedAt: { $gte: today.from, $lt: today.to } }).sort({ receivedAt: -1, _id: -1 }).limit(20)
      .populate([
        { path: 'customerId', select: 'name company' }, { path: 'serviceId', select: 'ticketNo' },
        { path: 'docId', select: 'type number' }, { path: 'receivedBy', select: 'name' },
      ])
      .select('amount mode reference receivedAt customerId serviceId docId receivedBy').lean(),
    Service.aggregate([
      { $match: { ...m, status: { $ne: 'Cancelled' }, createdAt: { $gte: cur.from, $lt: cur.to } } },
      { $project: { billed: { $max: [0, { $subtract: [{ $ifNull: ['$charges', 0] }, { $ifNull: ['$discount', 0] }] }] }, paid: { $ifNull: ['$paid', 0] } } },
      { $group: { _id: null, billed: { $sum: '$billed' }, paid: { $sum: { $min: ['$paid', '$billed'] } }, n: { $sum: 1 } } },
    ]),
  ]);
  // A ticket or invoice paid for can be one this login cannot open: its number shows, without a link.
  const [openTickets, openDocs] = await Promise.all([openableIds(ctx, 'service', list.map((p) => p.serviceId?._id)), openableIds(ctx, 'doc', list.map((p) => p.docId?._id))]);
  const shut = (open, id) => (open.has(String(id)) ? {} : { open: false });
  const totals = new Map(byDay.map((x) => [x._id, x]));
  const billed = charges[0]?.billed || 0;
  const paid = charges[0]?.paid || 0;
  return {
    collected: {
      today: todayAgg[0]?.total || 0,
      payments: todayAgg[0]?.n || 0,
      customers: (todayAgg[0]?.customers || []).filter(Boolean).length,
      month: monthAgg[0]?.total || 0,
      monthPayments: monthAgg[0]?.n || 0,
    },
    money14: days.keys.map((d) => ({ day: d, total: totals.get(d)?.total || 0, n: totals.get(d)?.n || 0 })),
    paymentsToday: list.map((p) => ({
      id: String(p._id), amount: p.amount, mode: p.mode, reference: p.reference || null, receivedAt: p.receivedAt,
      customer: p.customerId ? { name: p.customerId.name, company: p.customerId.company || null } : null,
      for: p.serviceId
        ? { kind: 'ticket', id: String(p.serviceId._id), ref: `#${p.serviceId.ticketNo}`, ...shut(openTickets, p.serviceId._id) }
        : p.docId ? { kind: 'invoice', id: String(p.docId._id), ref: p.docId.number, ...shut(openDocs, p.docId._id) } : null,
      receivedBy: nameOf(p.receivedBy),
    })),
    serviceCharges: { tickets: charges[0]?.n || 0, billed, paid, outstanding: billed - paid },
  };
}

/** One crew member for the dialog: their month and all-time counts and the open jobs they are on. */
export async function crewMember(ctx, userId, { month } = {}) {
  const id = assertId(userId);
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: id }).select('name branchId photoFileId');
  if (!u) throw ApiError.notFound('Team member not found');
  const mon = month || thisMonth();
  const [counts, jobs] = await Promise.all([
    crewCounts(ctx, mon, [u._id]),
    Service.find(and(ticketMatch(ctx), { $or: [{ technicianId: u._id }, { helperId: u._id }] }, { status: { $in: OPEN_WORK } }))
      .sort({ createdAt: -1, _id: -1 }).limit(100)
      .populate([{ path: 'customerId', select: 'name company' }, { path: 'technicianId', select: 'name' }, { path: 'helperId', select: 'name' }])
      .select('ticketNo kind status issueType createdAt branchId customerId technicianId helperId').lean(),
  ]);
  const names = await branchNames(ctx, [u.branchId, ...jobs.map((j) => j.branchId)]);
  return {
    user: { id: String(u._id), name: u.name, photoUrl: u.photoUrl || null, branch: names.get(String(u.branchId)) || null },
    month: mon,
    ...counts.get(String(u._id)),
    openJobs: jobs.map((j) => ({
      id: String(j._id), ticketNo: j.ticketNo, kind: j.kind || 'Service', status: j.status, issueType: j.issueType || null,
      role: String(j.technicianId?._id || j.technicianId || '') === String(u._id) ? 'technician' : 'helper',
      technician: nameOf(j.technicianId), helper: nameOf(j.helperId),
      customer: j.customerId ? { name: j.customerId.name, company: j.customerId.company || null } : null,
      branch: names.get(String(j.branchId)) || null,
    })),
  };
}

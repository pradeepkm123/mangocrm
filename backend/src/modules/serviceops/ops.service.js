import { Service, Payment, Product, Setting, Tenant, User } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import { openableIds } from '../../services/openable.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { resolveRange, localDate, branchPeopleIds } from '../../services/helpers.js';
import { hasFeature } from '../../middleware/auth.js';
import { branchMatch } from '../../models/plugins.js';
import { Attendance, LeaveRequest } from '../hr/models.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { ApiError } from '../../utils/errors.js';
import { emitToTenant } from '../../realtime/socket.js';
import { FieldCollection, MaterialIssue } from './model.js';
import { BillingAccount } from '../billing-plus/model.js';
import { rupeesText } from './common.js';

export const CONFIG_KEY = 'service.config';
const DEFAULTS = { jobTypes: [], productIds: [], overdueDays: 15 };

// ---------------- Settings: job types, product shortlist, partner turnaround ----------------

export async function getConfig(ctx) {
  const cfg = await getSetting(ctx, CONFIG_KEY, DEFAULTS);
  const products = cfg.productIds.length
    ? await Product.find({ tenantId: ctx.tenantId, _id: { $in: cfg.productIds } }).select('name sku unit price gstRate stock trackStock active')
    : [];
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const tenant = await Tenant.findById(ctx.tenantId).select('settings.issueTypes');
  return {
    jobTypes: cfg.jobTypes, overdueDays: cfg.overdueDays, issueTypes: tenant?.settings?.issueTypes || [],
    products: cfg.productIds.map((i) => byId.get(String(i))).filter(Boolean),
  };
}

export async function setConfig(ctx, body) {
  const next = {};
  if (body.jobTypes) next.jobTypes = [...new Set(body.jobTypes.map((t) => t.trim()).filter(Boolean))];
  if (body.productIds) {
    const ids = [...new Set(body.productIds.map(String))];
    const n = await Product.countDocuments({ tenantId: ctx.tenantId, _id: { $in: ids } });
    if (n !== ids.length) throw ApiError.badRequest('One or more products were not found');
    next.productIds = ids;
  }
  if (body.overdueDays) next.overdueDays = body.overdueDays;
  await setSetting(ctx, CONFIG_KEY, next);
  await audit(ctx, 'settings.service', { entity: 'Setting', summary: 'Updated service settings' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service-config' });
  return getConfig(ctx);
}

/**
 * Profile → Issue types / Job types. Issue types live on the organization (Settings → Issue types),
 * job types in the service settings. Anyone who creates services may add a missing choice; removing
 * one stays with Organization settings (the routes enforce both). Tickets keep the text they were
 * saved with, so removing a choice never changes existing work.
 */
const TYPE_LISTS = {
  issue: { label: 'issue type', max: 100, len: 100 },
  job: { label: 'job type', max: 60, len: 60 },
};
const tidyType = (s) => String(s).trim().replace(/\s+/g, ' ');

async function readTypes(ctx, kind) {
  if (kind === 'issue') return (await Tenant.findById(ctx.tenantId).select('settings.issueTypes'))?.settings?.issueTypes || [];
  return (await getSetting(ctx, CONFIG_KEY, DEFAULTS)).jobTypes || [];
}

export async function serviceTypes(ctx) {
  const [issueTypes, jobTypes] = await Promise.all([readTypes(ctx, 'issue'), readTypes(ctx, 'job')]);
  return { issueTypes, jobTypes };
}

export async function addServiceType(ctx, kind, raw) {
  const t = TYPE_LISTS[kind];
  const name = tidyType(raw);
  if (name.length > t.len) throw ApiError.badRequest(`Keep the ${t.label} to ${t.len} characters`);
  const list = await readTypes(ctx, kind);
  const same = list.find((x) => x.toLowerCase() === name.toLowerCase());
  if (same) throw ApiError.conflict(`“${same}” is already in the list`);
  if (list.length >= t.max) throw ApiError.badRequest(`The list is full (${t.max} ${t.label}s). Ask an admin to remove one you no longer use.`);
  // $addToSet keeps two people adding the same name at once from saving it twice.
  if (kind === 'issue') await Tenant.updateOne({ _id: ctx.tenantId }, { $addToSet: { 'settings.issueTypes': name } });
  else {
    await setSetting(ctx, CONFIG_KEY, {}); // make sure the settings row exists with its defaults
    await Setting.updateOne({ tenantId: ctx.tenantId, key: CONFIG_KEY, userId: null }, { $addToSet: { 'value.jobTypes': name } });
  }
  await audit(ctx, 'settings.service', { entity: 'Setting', summary: `Added ${t.label} “${name}”` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service-config' });
  return serviceTypes(ctx);
}

export async function removeServiceType(ctx, kind, raw) {
  const t = TYPE_LISTS[kind];
  const name = tidyType(raw);
  const list = await readTypes(ctx, kind);
  const stored = list.find((x) => x.toLowerCase() === name.toLowerCase());
  if (!stored) throw ApiError.notFound(`“${name}” is not in the list`);
  if (kind === 'issue') await Tenant.updateOne({ _id: ctx.tenantId }, { $pull: { 'settings.issueTypes': stored } });
  else await Setting.updateOne({ tenantId: ctx.tenantId, key: CONFIG_KEY, userId: null }, { $pull: { 'value.jobTypes': stored } });
  await audit(ctx, 'settings.service', { entity: 'Setting', summary: `Removed ${t.label} “${stored}”` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'service-config' });
  return serviceTypes(ctx);
}

/**
 * Cash and bank accounts staff can pick when they record money on a ticket or a warranty case
 * (Settings → Bank & cash accounts). Names only; balances stay with accounts.view.
 */
export async function pickAccounts(ctx) {
  const rows = await BillingAccount.find({ tenantId: ctx.tenantId, active: true }).sort({ kind: 1, isDefault: -1, name: 1 }).select('name kind isDefault');
  return rows.map((a) => ({ id: String(a._id), name: a.name, kind: a.kind, isDefault: Boolean(a.isDefault) }));
}

// ---------------- Crew stats ----------------

/**
 * When a ticket counts as finished by its crew: the time work was marked done (`doneAt`), or, for a
 * ticket resolved without the job workflow (no `doneAt`), the time it was resolved (`completedAt`).
 * `finishedIn(from, to)` is the $match fragment for "finished in [from, to)"; without bounds it is
 * "finished at any time". Shared by Crew stats and the dashboard's service desk.
 */
export function finishedIn(from, to) {
  const at = from && to ? { $gte: from, $lt: to } : { $ne: null };
  return { $or: [{ doneAt: at }, { doneAt: null, status: 'Resolved', completedAt: at }] };
}
/** The finish time of a ticket in an aggregation ($doneAt, else $completedAt of a resolved ticket). */
export const FINISHED_AT = { $ifNull: ['$doneAt', { $cond: [{ $eq: ['$status', 'Resolved'] }, '$completedAt', null] }] };

/** [from, to) instants of a 'YYYY-MM' month in IST. */
export function monthRange(month) {
  const [y, mo] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return resolveRange({ range: 'custom', from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` });
}

/**
 * The service crew: active people who can work on tickets (services.edit), their ObjectIds, and the
 * dispatchers among them (services.assign also holds services.edit), whom crew lists show only
 * when they did field work.
 */
export async function crewPeople(ctx) {
  // The branch picked in the topbar switcher keeps the crew to that branch's people.
  const [all, people] = await Promise.all([desk.technicians(ctx), branchPeopleIds(ctx)]);
  const inBranch = people && new Set(people.map(String));
  const crew = inBranch ? all.filter((c) => inBranch.has(String(c.id))) : all;
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: crew.map((c) => c.id) } }).populate({ path: 'roleId', select: 'permissions' }).select('roleId branchId photoFileId');
  const dispatchers = new Set(users.filter((u) => u.roleId?.permissions?.includes('services.assign')).map((u) => String(u._id)));
  const homeBranch = new Map(users.map((u) => [String(u._id), u.branchId ? String(u.branchId) : null]));
  const photo = new Map(users.map((u) => [String(u._id), u.photoUrl || null]));
  return { crew, dispatchers, oid: users.map((u) => u._id), homeBranch, photo };
}

/**
 * Service engineers right now, for the desk's "Free engineers" pop-up: each person's open jobs
 * (as technician or helper), today's check-in and approved leave (when attendance is on), and
 * the last job they finished. Free = no open job, not away and, where the company uses attendance
 * (needsCheckIn: the feature is on and someone checked in this past week), checked in and not yet
 * checked out; busy = has open jobs; away = on approved leave or week-off today, or (needsCheckIn)
 * not checked in yet or already checked out. Dispatchers only appear while they hold an open job.
 * `permission`: an approved short permission today that has not ended yet ({ from, to, now }).
 */
export async function engineers(ctx) {
  const { crew, dispatchers, oid, photo } = await crewPeople(ctx);
  const today = localDate();
  const attendanceOn = hasFeature(ctx, 'attendance');
  const OPEN = ['Assigned', 'In Progress', 'Work Pending'];
  const clock = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  const weekAgo = localDate('Asia/Kolkata', new Date(Date.now() - 6 * 864e5));
  const [jobs, punches, leaves, lastDone, permits, recentPunch] = await Promise.all([
    Service.find({ tenantId: ctx.tenantId, status: { $in: OPEN }, $or: [{ technicianId: { $in: oid } }, { helperId: { $in: oid } }] })
      .sort({ status: 1, scheduledAt: 1, createdAt: 1 }).limit(500)
      .populate([{ path: 'customerId', select: 'name' }, { path: 'technicianId', select: 'name' }, { path: 'helperId', select: 'name' }])
      .select('ticketNo kind status issueType customerId technicianId helperId scheduledAt startedAt'),
    attendanceOn ? Attendance.find({ tenantId: ctx.tenantId, userId: { $in: oid }, date: today }).select('userId checkIn.at checkOut.at') : [],
    attendanceOn ? LeaveRequest.find({ tenantId: ctx.tenantId, userId: { $in: oid }, status: 'approved', kind: { $in: ['leave', 'weekoff'] }, from: { $lte: today }, to: { $gte: today } }).select('userId kind half') : [],
    Service.aggregate([
      // Finished work: "Work done" time, or when it was resolved for tickets closed without that step.
      { $match: { tenantId: ctx.tenantId, deletedAt: null, $and: [{ $or: [{ technicianId: { $in: oid } }, { helperId: { $in: oid } }] }, { $or: [{ doneAt: { $ne: null } }, { status: 'Resolved', completedAt: { $ne: null } }] }], ...branchMatch() } },
      { $project: { doneAt: { $ifNull: ['$doneAt', '$completedAt'] }, ticketNo: 1, who: ['$technicianId', '$helperId'] } },
      { $sort: { doneAt: -1 } },
      { $unwind: '$who' },
      { $match: { who: { $in: oid } } },
      { $group: { _id: '$who', at: { $first: '$doneAt' }, ticketNo: { $first: '$ticketNo' } } },
    ]),
    attendanceOn ? LeaveRequest.find({ tenantId: ctx.tenantId, userId: { $in: oid }, status: 'approved', kind: 'permission', from: today, toTime: { $gt: clock } }).sort({ fromTime: 1 }).select('userId fromTime toTime') : [],
    attendanceOn ? Attendance.exists({ tenantId: ctx.tenantId, date: { $gte: weekAgo } }) : null,
  ]);
  const needsCheckIn = Boolean(recentPunch);
  const permit = new Map();
  for (const p of permits) if (!permit.has(String(p.userId))) permit.set(String(p.userId), { from: p.fromTime, to: p.toTime, now: p.fromTime <= clock });
  // The desk sees the crew's whole day; a ticket opens only for a login whose own scope holds it.
  const opens = await openableIds(ctx, 'service', jobs.map((j) => j._id));
  const byUser = new Map(crew.map((c) => [c.id, []]));
  for (const j of jobs) {
    const tech = j.technicianId?._id ? String(j.technicianId._id) : null;
    const helper = j.helperId?._id ? String(j.helperId._id) : null;
    const chip = (role) => ({
      id: String(j._id), ticketNo: j.ticketNo, kind: j.kind, status: j.status, issueType: j.issueType || null,
      customer: j.customerId?.name || null, role,
      partner: role === 'tech' ? j.helperId?.name || null : j.technicianId?.name || null,
      scheduledAt: j.scheduledAt || null,
      ...(opens.has(String(j._id)) ? {} : { open: false }),
    });
    if (tech && byUser.has(tech)) byUser.get(tech).push(chip('tech'));
    if (helper && byUser.has(helper)) byUser.get(helper).push(chip('helper'));
  }
  const punch = new Map(punches.map((a) => [String(a.userId), a]));
  const leave = new Map(leaves.map((l) => [String(l.userId), l]));
  const done = new Map(lastDone.map((d) => [String(d._id), d]));
  const rank = { free: 0, busy: 1, away: 2 };
  const rows = crew
    .filter((c) => !dispatchers.has(c.id) || byUser.get(c.id).length)
    .map((c) => {
      const open = byUser.get(c.id);
      const l = leave.get(c.id);
      const a = punch.get(c.id);
      const atWork = !needsCheckIn || Boolean(a?.checkIn?.at && !a?.checkOut?.at);
      const state = l ? 'away' : open.length ? 'busy' : atWork ? 'free' : 'away';
      return {
        id: c.id, name: c.name, phone: c.phone || null, role: c.role || null, photoUrl: photo.get(c.id) || null, state,
        jobs: open,
        checkIn: a?.checkIn?.at || null, checkOut: a?.checkOut?.at || null,
        leave: l ? { kind: l.kind, half: l.half || null } : null,
        permission: permit.get(c.id) || null,
        lastDone: done.get(c.id) ? { at: done.get(c.id).at, ticketNo: done.get(c.id).ticketNo } : null,
      };
    })
    .sort((x, y) => rank[x.state] - rank[y.state] || x.jobs.length - y.jobs.length || x.name.localeCompare(y.name));
  const counts = { free: 0, busy: 0, away: 0, all: rows.length };
  for (const r of rows) counts[r.state] += 1;
  return { engineers: rows, counts, attendance: attendanceOn, needsCheckIn, today };
}

export async function crewStats(ctx, { month } = {}) {
  const m = month || resolveRange({ range: 'month' }).fromYmd.slice(0, 7);
  const r = monthRange(m);
  const base = { tenantId: ctx.tenantId, deletedAt: null };
  const doneIn = finishedIn(r.from, r.to);
  const minutes = { $cond: [{ $and: ['$startedAt', { $ifNull: ['$doneAt', '$completedAt'] }] }, { $divide: [{ $subtract: [{ $ifNull: ['$doneAt', '$completedAt'] }, '$startedAt'] }, 60000] }, null] };
  const { crew, dispatchers, oid } = await crewPeople(ctx);
  const [asTech, asHelper, openTech, openHelper, collected, withCollector, issues] = await Promise.all([
    Service.aggregate([{ $match: { ...base, technicianId: { $in: oid }, ...doneIn } }, { $group: { _id: '$technicianId', n: { $sum: 1 }, avgMin: { $avg: minutes }, rating: { $avg: { $ifNull: ['$review.engineerRating', '$review.rating'] } } } }]), // the engineer's own rating when given
    Service.aggregate([{ $match: { ...base, helperId: { $in: oid }, ...doneIn } }, { $group: { _id: '$helperId', n: { $sum: 1 } } }]),
    Service.aggregate([{ $match: { ...base, technicianId: { $in: oid }, status: { $in: ['Assigned', 'In Progress', 'Work Pending'] } } }, { $group: { _id: '$technicianId', n: { $sum: 1 } } }]),
    Service.aggregate([{ $match: { ...base, helperId: { $in: oid }, status: { $in: ['Assigned', 'In Progress', 'Work Pending'] } } }, { $group: { _id: '$helperId', n: { $sum: 1 } } }]),
    Payment.aggregate([{ $match: { ...base, receivedBy: { $in: oid }, receivedAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: '$receivedBy', total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    pendingByCollector(ctx),
    MaterialIssue.aggregate([{ $match: { ...base, technicianId: { $in: oid }, status: { $ne: 'closed' } } }, { $group: { _id: '$technicianId', n: { $sum: 1 } } }]),
  ]);
  const map = (rows) => new Map(rows.map((x) => [String(x._id), x]));
  const [t, h, ot, oh, c, w, iss] = [asTech, asHelper, openTech, openHelper, collected, withCollector, issues].map(map);
  const rows = crew.map((u) => ({
    id: u.id, name: u.name, phone: u.phone, role: u.role,
    doneAsTech: t.get(u.id)?.n || 0, doneAsHelper: h.get(u.id)?.n || 0,
    avgMinutes: t.get(u.id)?.avgMin != null ? Math.round(t.get(u.id).avgMin) : null,
    rating: t.get(u.id)?.rating != null ? Math.round(t.get(u.id).rating * 10) / 10 : null,
    openAsTech: ot.get(u.id)?.n || 0, openAsHelper: oh.get(u.id)?.n || 0,
    collected: c.get(u.id)?.total || 0, payments: c.get(u.id)?.n || 0,
    withCollector: w.get(u.id)?.amount || 0, openIssues: iss.get(u.id)?.n || 0,
  })).filter((r) => !dispatchers.has(r.id) || r.doneAsTech + r.doneAsHelper + r.openAsTech + r.openAsHelper + r.payments > 0)
    .sort((a, b) => b.doneAsTech + b.doneAsHelper - (a.doneAsTech + a.doneAsHelper) || a.name.localeCompare(b.name));
  return { month: m, rows };
}

// ---------------- Collections: money with technicians until accounts confirm it ----------------

const LIVE = [
  { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id', as: 'p' } },
  { $match: { 'p.0': { $exists: true }, 'p.deletedAt': null } },
];

async function pendingByCollector(ctx) {
  const rows = await FieldCollection.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, status: 'with_collector' } },
    ...LIVE,
    { $group: { _id: '$userId', amount: { $sum: '$amount' }, n: { $sum: 1 }, oldest: { $min: '$createdAt' }, cash: { $sum: { $cond: [{ $eq: ['$mode', 'Cash'] }, '$amount', 0] } } } },
  ]);
  return rows;
}

export async function overview(ctx) {
  const today = resolveRange({ range: 'today' });
  const month = resolveRange({ range: 'month' });
  const [pending, items, todayRows, monthRows, awaiting] = await Promise.all([
    pendingByCollector(ctx),
    FieldCollection.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, status: 'with_collector' } }, ...LIVE, { $sort: { createdAt: 1 } }, { $limit: 300 },
      { $lookup: { from: 'services', localField: 'serviceId', foreignField: '_id', as: 's' } },
      { $lookup: { from: 'customers', localField: 's.customerId', foreignField: '_id', as: 'c' } },
      { $project: { userId: 1, amount: 1, mode: 1, reference: 1, ticketNo: 1, serviceId: 1, createdAt: 1, receivedAt: { $first: '$p.receivedAt' }, customer: { $first: '$c.name' } } },
    ]),
    FieldCollection.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, createdAt: { $gte: today.from, $lt: today.to } } }, ...LIVE, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    Payment.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, serviceId: { $ne: null }, receivedAt: { $gte: month.from, $lt: month.to } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    Service.find({ tenantId: ctx.tenantId, status: 'Awaiting Payment', $expr: { $gt: [{ $subtract: [{ $subtract: ['$charges', '$discount'] }, '$paid'] }, 0] } })
      .sort({ doneAt: 1, updatedAt: 1 }).limit(100).populate([{ path: 'customerId', select: 'name phone' }, { path: 'technicianId', select: 'name' }]).select('ticketNo customerId technicianId charges discount paid doneAt updatedAt billDocId'),
  ]);
  const ids = [...new Set([...pending.map((p) => String(p._id)), ...items.map((i) => String(i.userId))])];
  // A ticket listed here can be one this login cannot open (another branch's, or outside its own work): it is named, not linked.
  const open = await openableIds(ctx, 'service', [...items.map((i) => i.serviceId), ...awaiting.map((s) => s._id)]);
  const shut = (id) => (open.has(String(id)) ? {} : { open: false });
  const names = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name phone')).map((u) => [String(u._id), u]));
  return {
    collectors: pending.map((p) => ({ userId: String(p._id), name: names.get(String(p._id))?.name || 'Former user', phone: names.get(String(p._id))?.phone, amount: p.amount, cash: p.cash, count: p.n, oldest: p.oldest })).sort((a, b) => b.amount - a.amount),
    items: items.map((i) => ({ id: String(i._id), userId: String(i.userId), collector: names.get(String(i.userId))?.name, amount: i.amount, mode: i.mode, reference: i.reference, ticketNo: i.ticketNo, serviceId: String(i.serviceId), customer: i.customer, receivedAt: i.receivedAt || i.createdAt, ...shut(i.serviceId) })),
    today: { total: todayRows[0]?.total || 0, count: todayRows[0]?.n || 0 },
    month: { total: monthRows[0]?.total || 0, count: monthRows[0]?.n || 0 },
    awaiting: awaiting.map((s) => ({ serviceId: String(s._id), ticketNo: s.ticketNo, customer: s.customerId?.name, phone: s.customerId?.phone, technician: s.technicianId?.name, due: s.charges - s.discount - s.paid, since: s.doneAt || s.updatedAt, billed: Boolean(s.billDocId), ...shut(s._id) })),
    awaitingTotal: awaiting.reduce((a, s) => a + (s.charges - s.discount - s.paid), 0),
  };
}

/** Accounts confirm that cash / transfers collected on site reached the office. */
export async function confirm(ctx, { ids }) {
  const rows = await FieldCollection.find({ tenantId: ctx.tenantId, _id: { $in: ids }, status: 'with_collector' });
  if (!rows.length) throw ApiError.badRequest('Nothing to confirm: these collections were already confirmed');
  const at = new Date();
  await FieldCollection.updateMany({ tenantId: ctx.tenantId, _id: { $in: rows.map((r) => r._id) }, status: 'with_collector' }, { $set: { status: 'confirmed', confirmedBy: ctx.userId, confirmedByName: ctx.userName, confirmedAt: at } });
  const total = rows.reduce((a, r) => a + r.amount, 0);
  // Each ticket's timeline shows the money reaching the office.
  const people = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(rows.map((r) => String(r.userId)))] } }).select('name')).map((u) => [String(u._id), u.name]));
  for (const r of rows) {
    const t = await Service.findOne({ tenantId: ctx.tenantId, _id: r.serviceId }).select('status');
    if (!t) continue;
    await Service.updateOne({ tenantId: ctx.tenantId, _id: t._id }, {
      $push: { history: { from: t.status, to: t.status, by: ctx.userId, byName: ctx.userName, at, note: `Hand-over confirmed: ${rupeesText(r.amount)} ${r.mode || ''} collected by ${people.get(String(r.userId)) || 'the technician'} reached the office`.replace(/  +/g, ' ') } },
    });
  }
  await audit(ctx, 'payments.handover', { entity: 'FieldCollection', summary: `Confirmed ${rows.length} field collection(s) worth ${rupeesText(total)}` });
  const byUser = new Map();
  for (const r of rows) byUser.set(String(r.userId), (byUser.get(String(r.userId)) || 0) + r.amount);
  // Each person who handed money over hears it reached the office (not the one who confirmed it, when that is their own).
  for (const [u, amt] of byUser) {
    if (u !== String(ctx.userId)) await notify(ctx.tenantId, u, { type: 'service.collection', title: `${rupeesText(amt)} hand-over confirmed`, body: `Confirmed by ${ctx.userName}`, link: '/jobs' });
  }
  emitToTenant(ctx.tenantId, 'changed', { entity: 'collections' });
  return { confirmed: rows.length, total };
}

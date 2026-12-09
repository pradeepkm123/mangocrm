import { Service, Payment, Product, Tenant, User } from '../../models/index.js';
import * as desk from '../../services/service.service.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { resolveRange } from '../../services/helpers.js';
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
  const crew = await desk.technicians(ctx);
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: crew.map((c) => c.id) } }).populate({ path: 'roleId', select: 'permissions' }).select('roleId branchId');
  const dispatchers = new Set(users.filter((u) => u.roleId?.permissions?.includes('services.assign')).map((u) => String(u._id)));
  const homeBranch = new Map(users.map((u) => [String(u._id), u.branchId ? String(u.branchId) : null]));
  return { crew, dispatchers, oid: users.map((u) => u._id), homeBranch };
}

export async function crewStats(ctx, { month } = {}) {
  const m = month || resolveRange({ range: 'month' }).fromYmd.slice(0, 7);
  const r = monthRange(m);
  const base = { tenantId: ctx.tenantId, deletedAt: null };
  const doneIn = finishedIn(r.from, r.to);
  const minutes = { $cond: [{ $and: ['$startedAt', { $ifNull: ['$doneAt', '$completedAt'] }] }, { $divide: [{ $subtract: [{ $ifNull: ['$doneAt', '$completedAt'] }, '$startedAt'] }, 60000] }, null] };
  const { crew, dispatchers, oid } = await crewPeople(ctx);
  const [asTech, asHelper, openTech, openHelper, collected, withCollector, issues] = await Promise.all([
    Service.aggregate([{ $match: { ...base, technicianId: { $in: oid }, ...doneIn } }, { $group: { _id: '$technicianId', n: { $sum: 1 }, avgMin: { $avg: minutes }, rating: { $avg: '$review.rating' } } }]),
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
  const names = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name phone')).map((u) => [String(u._id), u]));
  return {
    collectors: pending.map((p) => ({ userId: String(p._id), name: names.get(String(p._id))?.name || 'Former user', phone: names.get(String(p._id))?.phone, amount: p.amount, cash: p.cash, count: p.n, oldest: p.oldest })).sort((a, b) => b.amount - a.amount),
    items: items.map((i) => ({ id: String(i._id), userId: String(i.userId), collector: names.get(String(i.userId))?.name, amount: i.amount, mode: i.mode, reference: i.reference, ticketNo: i.ticketNo, serviceId: String(i.serviceId), customer: i.customer, receivedAt: i.receivedAt || i.createdAt })),
    today: { total: todayRows[0]?.total || 0, count: todayRows[0]?.n || 0 },
    month: { total: monthRows[0]?.total || 0, count: monthRows[0]?.n || 0 },
    awaiting: awaiting.map((s) => ({ serviceId: String(s._id), ticketNo: s.ticketNo, customer: s.customerId?.name, phone: s.customerId?.phone, technician: s.technicianId?.name, due: s.charges - s.discount - s.paid, since: s.doneAt || s.updatedAt, billed: Boolean(s.billDocId) })),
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
  await audit(ctx, 'payments.handover', { entity: 'FieldCollection', summary: `Confirmed ${rows.length} field collection(s) worth ${rupeesText(total)}` });
  const byUser = new Map();
  for (const r of rows) byUser.set(String(r.userId), (byUser.get(String(r.userId)) || 0) + r.amount);
  for (const [u, amt] of byUser) await notify(ctx.tenantId, u, { type: 'service.collection', title: `${rupeesText(amt)} hand-over confirmed`, body: `Confirmed by ${ctx.userName}`, link: '/jobs' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'collections' });
  return { confirmed: rows.length, total };
}

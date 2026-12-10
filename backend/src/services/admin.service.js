import { Tenant, User, Lead, Service, BillingDoc, AuditLog } from '../models/index.js';
import { OPEN_LEAD_STAGES, PLANS } from '../config/permissions.js';
import { ApiError } from '../utils/errors.js';
import { assertId } from '../middleware/auth.js';
import { parsePaging, pageMeta, escapeRegex } from '../utils/query.js';
import { audit } from './audit.service.js';
import { lastMonths, resolveRange } from './helpers.js';
import { entitlement, platformConfig, plansOn } from './plan.service.js';

// ---------- Organization settings (tenant admin) ----------
export async function getOrg(ctx) {
  const t = await Tenant.findById(ctx.tenantId);
  return { id: String(t._id), name: t.name, slug: t.slug, plan: t.plan, planInfo: PLANS[t.plan], status: t.status, settings: t.settings };
}

export async function updateOrg(ctx, data) {
  const t = await Tenant.findById(ctx.tenantId);
  const { name, ...settings } = data;
  if (name) t.name = name;
  for (const [k, v] of Object.entries(settings)) if (v !== undefined) t.settings[k] = v;
  await t.save();
  await audit(ctx, 'settings.update', { entity: 'Tenant', entityId: t._id, summary: 'Updated organization settings', changes: Object.keys(data) });
  return getOrg(ctx);
}

// ---------- Audit log viewer ----------
export async function auditList(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.entity) f.entity = q.entity;
  if (q.userId) f.userId = assertId(q.userId);
  if (q.q) f.summary = new RegExp(escapeRegex(q.q), 'i');
  const paging = parsePaging(q, { defaultLimit: 50 });
  const [data, total] = await Promise.all([AuditLog.find(f).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit), AuditLog.countDocuments(f)]);
  return { data, meta: pageMeta(total, paging) };
}

// ---------- Reports ----------
export async function reports(ctx, q) {
  const r = resolveRange(q);
  const t = ctx.tenantId;
  const m = { tenantId: t, deletedAt: null };
  const months = lastMonths(12);
  const [funnel, sources, lostReasons, aging, monthly] = await Promise.all([
    Lead.aggregate([{ $match: { ...m, createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: '$stage', n: { $sum: 1 }, value: { $sum: '$value' } } }]),
    Lead.aggregate([{ $match: { ...m, createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: { $ifNull: ['$source', 'Unknown'] }, n: { $sum: 1 }, won: { $sum: { $cond: [{ $eq: ['$stage', 'Closed Won'] }, 1, 0] } }, value: { $sum: { $cond: [{ $eq: ['$stage', 'Closed Won'] }, '$value', 0] } } } }, { $sort: { n: -1 } }]),
    Lead.aggregate([{ $match: { ...m, stage: 'Closed Lost', stageChangedAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: { $ifNull: ['$lostReason', 'Not recorded'] }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
    Lead.aggregate([
      { $match: { ...m, stage: { $nin: ['Closed Won', 'Closed Lost'] } } },
      { $project: { stage: 1, days: { $dateDiff: { startDate: '$stageChangedAt', endDate: '$$NOW', unit: 'day' } } } },
      { $group: { _id: '$stage', avgDays: { $avg: '$days' }, maxDays: { $max: '$days' }, n: { $sum: 1 } } },
    ]),
    BillingDoc.aggregate([
      { $match: { ...m, type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: months.from } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$date', timezone: 'Asia/Kolkata' } }, billed: { $sum: '$totals.grandTotal' }, tax: { $sum: { $add: ['$totals.cgst', '$totals.sgst', '$totals.igst'] } }, paid: { $sum: '$amountPaid' } } },
      { $sort: { _id: 1 } },
    ]),
  ]);
  return {
    range: { from: r.fromYmd, to: r.toYmd },
    funnel: funnel.map((f) => ({ stage: f._id, n: f.n, value: f.value })),
    sources: sources.map((s) => ({ source: s._id, n: s.n, won: s.won, value: s.value, conversion: s.n ? Math.round((s.won / s.n) * 100) : 0 })),
    lostReasons: lostReasons.map((l) => ({ reason: l._id, n: l.n })),
    aging: aging.sort((x, y) => OPEN_LEAD_STAGES.indexOf(x._id) - OPEN_LEAD_STAGES.indexOf(y._id)).map((a) => ({ stage: a._id, avgDays: Math.round(a.avgDays || 0), maxDays: a.maxDays, n: a.n })),
    monthly: months.keys.map((k) => { const x = monthly.find((v) => v._id === k); return { month: k, billed: x?.billed || 0, tax: x?.tax || 0, paid: x?.paid || 0 }; }),
  };
}

// ---------- Platform (super admin) ----------
export async function platformTenants(q) {
  const f = q.q ? { name: new RegExp(escapeRegex(q.q), 'i') } : {};
  const paging = parsePaging(q);
  const [tenants, total] = await Promise.all([Tenant.find(f).sort({ createdAt: -1 }).skip(paging.skip).limit(paging.limit), Tenant.countDocuments(f)]);
  const ids = tenants.map((t) => t._id);
  const X = { crossTenant: true };
  const count = (Model) => Model.aggregate([{ $match: { tenantId: { $in: ids }, deletedAt: null } }, { $group: { _id: '$tenantId', n: { $sum: 1 } } }]).option(X);
  const [users, leads, services, docs, cfg, everyPlan, activeUsers] = await Promise.all([
    count(User), count(Lead), count(Service), count(BillingDoc), platformConfig(),
    Tenant.find({}, 'plan subscription status'), User.countDocuments({ status: 'active' }).setOptions(X),
  ]);
  const mk = (rows) => new Map(rows.map((r) => [String(r._id), r.n]));
  const [u, l, s, d] = [mk(users), mk(leads), mk(services), mk(docs)];
  const data = tenants.map((t) => ({
    ...t.toJSON(), settings: undefined,
    entitlement: entitlement(t, cfg),
    usage: { users: u.get(String(t._id)) || 0, leads: l.get(String(t._id)) || 0, services: s.get(String(t._id)) || 0, documents: d.get(String(t._id)) || 0 },
  }));
  const totals = { companies: everyPlan.length, activeUsers, paid: everyPlan.filter((t) => entitlement(t, cfg).kind === 'paid').length, plans: plansOn(cfg) };
  return { data, totals, meta: pageMeta(total, paging) };
}

export async function platformUpdateTenant(ctx, id, data) {
  const t = await Tenant.findById(assertId(id));
  if (!t) throw ApiError.notFound('Organization not found');
  if (String(t._id) === String(ctx.tenantId) && data.status === 'suspended') throw ApiError.badRequest('You cannot suspend the platform organization');
  Object.assign(t, data);
  await t.save();
  await audit(ctx, 'platform.tenant_update', { entity: 'Tenant', entityId: t._id, summary: `Updated ${t.name}: ${JSON.stringify(data)}` });
  return t;
}

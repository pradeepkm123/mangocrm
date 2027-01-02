import { Lead, Service, BillingDoc, Payment, Task, AuditLog } from '../models/index.js';
import { OPEN_LEAD_STAGES, OPEN_SERVICE_STATUSES, LEAD_STAGES } from '../config/permissions.js';
import { can, scopeFilter } from '../middleware/auth.js';
import { lastMonths, resolveRange, paymentBranchFilter } from './helpers.js';
import { branchMatch } from '../models/plugins.js';
import { leadScoreExpr } from '../utils/leadScore.js';
import { performance } from './team.service.js';
import { branchTaskFilter } from './task.service.js';
import { hrPrivateAuditHidden, ownExitAuditHidden, mergeHidden } from '../modules/hrms/audit-scope.js';
import { oldDataAuditHidden } from '../modules/olddata/audit-scope.js';
import { purchasingAuditHidden } from '../modules/procure/audit-scope.js';
import { openableIds } from './openable.js';

/**
 * Every number on the dashboard comes from these aggregations — nothing is hard-coded.
 * Sections are included only when the caller has the matching permission, and record-level
 * scope (own/team/all) is applied to leads, services and tasks.
 * `sections` limits the work to some parts (e.g. ['leads', 'services', 'revenue'] for the help
 * assistant's summary); by default everything is computed.
 */
const ACTIVITY_PAGES = { Lead: 'lead', Service: 'service', Customer: 'customer', BillingDoc: 'doc', Project: 'project' };

/** An activity line about a record this login cannot open (or a deleted one) keeps its words and loses its link. */
async function markClosedActivity(ctx, rows) {
  const closed = new Set();
  for (const [entity, kind] of Object.entries(ACTIVITY_PAGES)) {
    const ids = rows.filter((a) => a.entity === entity && a.entityId).map((a) => String(a.entityId));
    const open = await openableIds(ctx, kind, ids);
    for (const id of ids) if (!open.has(id)) closed.add(id);
  }
  return rows.map((a) => (closed.has(String(a.entityId)) ? { ...a.toJSON(), open: false } : a));
}

export async function overview(ctx, q, { sections } = {}) {
  const want = (s) => !sections || sections.includes(s);
  const r = resolveRange(q);
  const t = ctx.tenantId;
  const leadScope = scopeFilter(ctx, ['assigneeId', 'ownerId']);
  const svcScope = scopeFilter(ctx, ['technicianId', 'helperId', 'createdBy']);
  const out = { range: { from: r.fromYmd, to: r.toYmd, key: q.range || 'month' } };
  const jobs = [];

  if (want('leads') && can(ctx, 'leads.view')) {
    const m = { tenantId: t, deletedAt: null, ...leadScope, ...branchMatch() };
    jobs.push(Promise.all([
      Lead.countDocuments(m),
      Lead.countDocuments({ ...m, createdAt: { $gte: r.from, $lt: r.to } }),
      Lead.aggregate([{ $match: { ...m, stage: { $in: OPEN_LEAD_STAGES } } }, { $group: { _id: null, n: { $sum: 1 }, value: { $sum: '$value' }, weighted: { $sum: { $multiply: ['$value', { $divide: [leadScoreExpr(), 100] }] } } } }]),
      Lead.aggregate([{ $match: { ...m, stage: { $in: ['Closed Won', 'Closed Lost'] }, stageChangedAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: '$stage', n: { $sum: 1 }, value: { $sum: '$value' } } }]),
      Lead.countDocuments({ ...m, stage: { $in: OPEN_LEAD_STAGES }, followUp: r.today }),
      Lead.countDocuments({ ...m, stage: { $in: OPEN_LEAD_STAGES }, followUp: { $lt: r.today } }),
      Lead.aggregate([{ $match: m }, { $group: { _id: '$stage', n: { $sum: 1 }, value: { $sum: '$value' } } }]),
      Lead.aggregate([{ $match: { ...m, createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: { $ifNull: ['$source', 'Unknown'] }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }]),
    ]).then(([total, created, open, closed, dueToday, overdue, byStage, bySource]) => {
      const won = closed.find((c) => c._id === 'Closed Won') || { n: 0, value: 0 };
      const lost = closed.find((c) => c._id === 'Closed Lost') || { n: 0, value: 0 };
      out.leads = {
        total, created, open: open[0]?.n || 0, pipelineValue: open[0]?.value || 0, expectedRevenue: Math.round(open[0]?.weighted || 0),
        won: won.n, wonValue: won.value, lost: lost.n, conversion: won.n + lost.n ? Math.round((won.n / (won.n + lost.n)) * 100) : 0,
        followUpsToday: dueToday, followUpsOverdue: overdue,
        funnel: LEAD_STAGES.map((s) => ({ stage: s, n: byStage.find((b) => b._id === s)?.n || 0, value: byStage.find((b) => b._id === s)?.value || 0 })),
        bySource: bySource.map((s) => ({ source: s._id, n: s.n })),
      };
    }));
  }

  if (want('services') && can(ctx, 'services.view')) {
    const m = { tenantId: t, deletedAt: null, ...svcScope, ...branchMatch() };
    jobs.push(Promise.all([
      Service.aggregate([{ $match: { ...m, status: { $in: OPEN_SERVICE_STATUSES } } }, { $group: { _id: { status: '$status', unassigned: { $eq: ['$technicianId', null] } }, n: { $sum: 1 } } }]),
      Service.countDocuments({ ...m, createdAt: { $gte: r.from, $lt: r.to } }),
      Service.countDocuments({ ...m, status: 'Resolved', completedAt: { $gte: r.from, $lt: r.to } }),
      Service.aggregate([{ $match: { ...m, createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: { $ifNull: ['$issueType', 'Other'] }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 8 }]),
      Service.aggregate([{ $match: { ...m, status: { $in: ['Assigned', 'In Progress', 'Work Pending'] }, technicianId: { $ne: null } } }, { $group: { _id: '$technicianId', n: { $sum: 1 } } }, { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'u' } }, { $project: { n: 1, name: { $first: '$u.name' } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
    ]).then(([open, created, resolved, byType, load]) => {
      const c = (s) => open.filter((o) => o._id.status === s).reduce((a, o) => a + o.n, 0);
      out.services = {
        created, resolved, unassigned: open.filter((o) => o._id.status === 'New' && o._id.unassigned).reduce((a, o) => a + o.n, 0),
        new: c('New'), assigned: c('Assigned'), inProgress: c('In Progress'), pending: c('Work Pending'), awaiting: c('Awaiting Payment'),
        byType: byType.map((b) => ({ type: b._id, n: b.n })), load: load.map((l) => ({ name: l.name, n: l.n })),
      };
    }));
  }

  if (want('revenue') && (can(ctx, 'billing.view') || can(ctx, 'payments.view'))) {
    const m = { tenantId: t, deletedAt: null };
    const dayStart = resolveRange({ range: 'today' });
    const months = lastMonths(12);
    // Payments follow the viewed branch through their invoice, ticket or customer.
    const pm = paymentBranchFilter(ctx).then((pf) => ({ ...m, ...pf }));
    jobs.push(pm.then((p) => Promise.all([
      Payment.aggregate([{ $match: { ...p, receivedAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
      Payment.aggregate([{ $match: { ...p, receivedAt: { $gte: dayStart.from, $lt: dayStart.to } } }, { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } }]),
      BillingDoc.aggregate([{ $match: { ...m, ...branchMatch(), type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: r.from, $lt: r.to } } }, { $group: { _id: null, billed: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
      BillingDoc.aggregate([{ $match: { ...m, ...branchMatch(), type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } } }, { $group: { _id: null, due: { $sum: { $subtract: ['$totals.grandTotal', '$amountPaid'] } }, n: { $sum: 1 }, overdue: { $sum: { $cond: [{ $lt: ['$dueDate', new Date()] }, { $subtract: ['$totals.grandTotal', '$amountPaid'] }, 0] } } } }]),
      // 12-month revenue trend (payments received), IST months
      Payment.aggregate([
        { $match: { ...p, receivedAt: { $gte: months.from } } },
        { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$receivedAt', timezone: 'Asia/Kolkata' } }, total: { $sum: '$amount' }, n: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]),
    ])).then(([collected, today, billed, due, trend]) => {
      out.revenue = {
        collected: collected[0]?.total || 0, payments: collected[0]?.n || 0, collectedToday: today[0]?.total || 0, paymentsToday: today[0]?.n || 0,
        billed: billed[0]?.billed || 0, invoices: billed[0]?.n || 0, outstanding: due[0]?.due || 0, overdue: due[0]?.overdue || 0, unpaidInvoices: due[0]?.n || 0,
        trend: months.keys.map((k) => { const m = trend.find((x) => x._id === k); return { month: k, total: m?.total || 0, n: m?.n || 0 }; }),
      };
    }));
  }

  // "You have N open to-dos" and today's meetings are the caller's own (assigned to them), even for
  // managers who can see the team's to-dos: the To-do page's "My list" counts the same way, and
  // follows the viewed branch the same way too.
  const own = { tenantId: t, deletedAt: null, assigneeId: ctx.userId };
  if (want('tasks')) jobs.push(branchTaskFilter(ctx, own).then((ofBranch) => {
    const tm = { ...own, ...ofBranch };
    return Promise.all([
      Task.countDocuments({ ...tm, done: false, date: { $lte: r.today } }),
      Task.find({ ...tm, done: false, date: r.today, type: { $in: ['Meeting', 'Call'] } }).sort({ time: 1 }).limit(8).select('title time type related'),
    ]);
  }).then(([pending, meetings]) => { out.tasks = { pending, todayMeetings: meetings }; }));

  if (want('activity') && (can(ctx, 'audit.view') || ctx.scope === 'all')) {
    jobs.push(AuditLog.find({ tenantId: t, action: { $not: /^auth\./ }, entity: { $ne: 'Grievance' }, ...mergeHidden(hrPrivateAuditHidden(ctx), await ownExitAuditHidden(ctx), oldDataAuditHidden(ctx, { everyone: true }), purchasingAuditHidden(ctx)) }).sort({ createdAt: -1 }).limit(12).select('userName action summary createdAt entity entityId')
      .then(async (a) => { out.activity = await markClosedActivity(ctx, a); }));
  }
  if (want('performance') && can(ctx, 'reports.view')) {
    jobs.push(performance(ctx, r).then((p) => { out.performance = p.slice(0, 8); }));
  }
  await Promise.all(jobs);
  return out;
}

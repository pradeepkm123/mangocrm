import { Lead, Product, BillingDoc, Service, Task, BusinessEvent } from '../../models/index.js';
import { can, hasFeature, scopeFilter } from '../../middleware/auth.js';
import { OPEN_LEAD_STAGES, OPEN_SERVICE_STATUSES } from '../../config/permissions.js';
import { branchMatch } from '../../models/plugins.js';
import { localDate } from '../../services/helpers.js';
import { LeaveRequest } from '../hr/models.js';
import { AiAction, ApprovalRequest } from '../assist/models.js';
import { AGENTS, levelFor, mangoSettings } from '../assist/mango.js';
import { resolveAi } from '../assist/gateway.js';
import { skillById } from '../assist/skills.js';
import { RULES, settingsOf } from './catalog.js';
import { WorkflowRule, WorkflowRun } from './models.js';
import { approvalStates } from './service.js';

/**
 * The AI Command Centre (Mango → Command Centre, people who manage settings): what Mango is allowed
 * to do, what it did today, what waits for a person, what its rules did, and the business figures its
 * rules watch. Every number is counted from the database when the page asks; each business figure
 * needs the viewer's own permission for its page and stays within their record scope and branch.
 */

const DAY = 864e5;
const HOUR = 3600e3;
const LEAD_SCOPE = ['assigneeId', 'ownerId'];
const SERVICE_SCOPE = ['technicianId', 'helperId', 'createdBy'];
const TASK_SCOPE = ['assigneeId', 'createdBy'];

const sumBy = (rows) => Object.fromEntries(rows.map((r) => [r._id, r.n]));

async function watchList(ctx, now, today, saved) {
  const rulesSet = (key) => settingsOf(RULES.find((r) => r.key === key), saved.get(key)?.settings);
  const jobs = [];
  const add = (item) => jobs.push(item);
  if (can(ctx, 'leads.view') && hasFeature(ctx, 'leads')) {
    const scope = scopeFilter(ctx, LEAD_SCOPE);
    const { hours } = rulesSet('new_enquiry');
    const { days } = rulesSet('silent_customer');
    const dayStart = new Date(Date.parse(`${today}T00:00:00+05:30`));
    add(Lead.countDocuments({ tenantId: ctx.tenantId, ...scope, createdAt: { $gte: dayStart } }).then((n) => ({ key: 'leads_today', label: 'New enquiries today', value: n, to: '/leads' })));
    add(Lead.countDocuments({
      tenantId: ctx.tenantId, ...scope, stage: 'New Enquiry', followUp: null, 'notes.0': { $exists: false },
      createdAt: { $lte: new Date(now - hours * HOUR), $gte: new Date(now - 7 * DAY) }, $expr: { $lte: ['$updatedAt', { $add: ['$createdAt', 60_000] }] },
    }).then((n) => ({ key: 'leads_untouched', label: 'Enquiries not contacted', note: `older than ${hours} h`, value: n, tone: n ? 'warn' : 'ok', to: '/leads?stage=New%20Enquiry' })));
    add(Lead.countDocuments({ tenantId: ctx.tenantId, ...scope, stage: { $in: OPEN_LEAD_STAGES }, updatedAt: { $lte: new Date(now - days * DAY) }, $or: [{ followUp: null }, { followUp: { $lt: today } }] })
      .then((n) => ({ key: 'leads_silent', label: 'Silent leads', note: `no contact ${days}+ days`, value: n, tone: n ? 'warn' : 'ok', to: '/leads' })));
    add(Lead.countDocuments({ tenantId: ctx.tenantId, ...scope, stage: { $in: OPEN_LEAD_STAGES }, followUp: { $lt: today } })
      .then((n) => ({ key: 'followups_late', label: 'Follow-ups overdue', value: n, tone: n ? 'bad' : 'ok', to: '/leads?due=overdue' })));
  }
  if (can(ctx, 'billing.view') && hasFeature(ctx, 'billing')) {
    add(BillingDoc.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: now }, ...branchMatch() } },
      { $project: { bal: { $subtract: [{ $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $ifNull: ['$amountPaid', 0] }] }, { $ifNull: ['$amountCredited', 0] }] } } },
      { $match: { bal: { $gt: 0 } } },
      { $group: { _id: null, n: { $sum: 1 }, amount: { $sum: '$bal' } } },
    ]).then(([r]) => ({ key: 'invoices_overdue', label: 'Invoices past due', value: r?.n || 0, amount: r?.amount || 0, tone: r?.n ? 'bad' : 'ok', to: '/billing?tab=invoice' })));
    add(BillingDoc.countDocuments({ tenantId: ctx.tenantId, type: 'challan', status: { $nin: ['Draft', 'Cancelled'] }, date: { $lte: new Date(now - DAY) }, 'delivery.deliveredAt': null })
      .then((n) => ({ key: 'deliveries_late', label: 'Deliveries not recorded', note: '1+ day', value: n, tone: n ? 'warn' : 'ok', to: '/billing?tab=challan' })));
  }
  if (can(ctx, 'inventory.view') && hasFeature(ctx, 'billing')) {
    const low = { tenantId: ctx.tenantId, trackStock: true, active: true };
    add(Product.countDocuments({ ...low, stock: { $lte: 0 } }).then((n) => ({ key: 'stock_out', label: 'Out of stock', value: n, tone: n ? 'bad' : 'ok', to: '/billing?tab=inventory' })));
    add(Product.countDocuments({ ...low, stock: { $gt: 0 }, $expr: { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] } }).then((n) => ({ key: 'stock_low', label: 'Low stock', value: n, tone: n ? 'warn' : 'ok', to: '/billing?tab=inventory' })));
  }
  if (can(ctx, 'services.view') && hasFeature(ctx, 'service')) {
    const scope = scopeFilter(ctx, SERVICE_SCOPE);
    add(Service.countDocuments({ tenantId: ctx.tenantId, ...scope, status: { $in: OPEN_SERVICE_STATUSES } }).then((n) => ({ key: 'tickets_open', label: 'Open service tickets', value: n, to: '/services' })));
    add(Service.countDocuments({ tenantId: ctx.tenantId, ...scope, status: { $in: ['New', 'Assigned'] }, scheduledAt: { $lte: new Date(now - DAY) } })
      .then((n) => ({ key: 'visits_late', label: 'Visits not started', note: 'a day past the plan', value: n, tone: n ? 'warn' : 'ok', to: '/services' })));
  }
  if (can(ctx, 'tasks.view')) {
    add(Task.countDocuments({ tenantId: ctx.tenantId, ...scopeFilter(ctx, TASK_SCOPE), done: false, date: { $lt: today } })
      .then((n) => ({ key: 'todos_late', label: 'To-dos overdue', value: n, tone: n ? 'warn' : 'ok', to: '/todo' })));
  }
  if ((can(ctx, 'leave.approve') || can(ctx, 'attendance.view_team')) && hasFeature(ctx, 'attendance')) {
    add(LeaveRequest.countDocuments({ tenantId: ctx.tenantId, kind: 'leave', status: 'approved', from: { $lte: today }, to: { $gte: today } })
      .then((n) => ({ key: 'on_leave', label: 'On leave today', value: n, to: '/attendance' })));
  }
  return Promise.all(jobs);
}

export async function centre(ctx) {
  const now = new Date();
  const today = localDate('Asia/Kolkata', now);
  const dayStart = new Date(Date.parse(`${today}T00:00:00+05:30`));
  const st = await mangoSettings(ctx);
  const saved = new Map((await WorkflowRule.find({ tenantId: ctx.tenantId }).lean()).map((w) => [w.key, w]));
  const [ai, kinds, actors, latest, pending, runsToday, failedWeek, lastRuns, events, watch] = await Promise.all([
    resolveAi(ctx),
    AiAction.aggregate([{ $match: { tenantId: ctx.tenantId, createdAt: { $gte: dayStart } } }, { $group: { _id: '$kind', n: { $sum: 1 } } }]),
    AiAction.aggregate([{ $match: { tenantId: ctx.tenantId, createdAt: { $gte: dayStart } } }, { $group: { _id: '$actor', n: { $sum: 1 } } }]),
    AiAction.find({ tenantId: ctx.tenantId }).sort({ createdAt: -1 }).limit(8).lean(),
    ApprovalRequest.find({ tenantId: ctx.tenantId, status: 'pending', expiresAt: { $gt: now } }).sort({ createdAt: 1 }).limit(200).lean(),
    WorkflowRun.aggregate([{ $match: { tenantId: ctx.tenantId, updatedAt: { $gte: dayStart } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    WorkflowRun.countDocuments({ tenantId: ctx.tenantId, status: 'failed', updatedAt: { $gte: new Date(now - 7 * DAY) } }),
    WorkflowRun.find({ tenantId: ctx.tenantId, status: { $ne: 'skipped' } }).sort({ updatedAt: -1 }).limit(8).lean(),
    BusinessEvent.aggregate([{ $match: { tenantId: ctx.tenantId, createdAt: { $gte: new Date(now - DAY) } } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    watchList(ctx, now, today, saved),
  ]);
  const mineToDecide = pending.filter((r) => {
    const skill = skillById(r.skill);
    return skill && skill.allowed(ctx) && String(r.requestedBy || '') !== String(ctx.userId);
  }).length;
  const ruleLabel = new Map(RULES.map((r) => [r.key, r.label]));
  const states = await approvalStates(ctx, lastRuns);
  return {
    at: now,
    mango: {
      paused: st.paused, maxLevel: st.maxLevel,
      agents: AGENTS.map((a) => ({ key: a, level: levelFor(st, { agent: a }) })),
      ai: ai.primary?.enabled ? { on: true, provider: ai.primary.provider, model: ai.primary.model || null, source: ai.primary.source || 'company' } : { on: false },
      briefing: st.briefing,
    },
    today: { total: kinds.reduce((s, k) => s + k.n, 0), kinds: sumBy(kinds), actors: sumBy(actors) },
    latest: latest.map((a) => ({ id: String(a._id), at: a.createdAt, actor: a.actor, userName: a.userName || null, kind: a.kind, skill: a.skill || null, title: a.title || null })),
    approvals: {
      pending: pending.length,
      waitingLong: pending.filter((r) => now - r.createdAt > 24 * HOUR).length,
      oldestAt: pending[0]?.createdAt || null,
      mineToDecide,
    },
    rules: {
      on: [...saved.values()].filter((w) => w.on && RULES.some((r) => r.key === w.key)).length,
      total: RULES.length,
      today: sumBy(runsToday),
      failedWeek,
      latest: lastRuns.map((r) => ({ id: String(r._id), rule: r.rule, label: ruleLabel.get(r.rule) || r.rule, status: r.status, approval: r.approvalId ? states.get(String(r.approvalId)) || null : null, title: r.title || null, error: r.error || null, at: r.updatedAt })),
    },
    events: sumBy(events),
    watch,
  };
}

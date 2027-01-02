import { z } from 'zod';
import { Product, StockMove, BillingDoc, Payment, Lead, Service, Task, User, Customer } from '../../models/index.js';
import { can, scopeFilter, assertId } from '../../middleware/auth.js';
import { openableIds } from '../../services/openable.js';
import { branchMatch } from '../../models/plugins.js';
import { OPEN_LEAD_STAGES, OPEN_SERVICE_STATUSES } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { localDate } from '../../services/helpers.js';
import { status as inventoryStatus } from '../warehouse/service.js';
import { withInventory } from '../warehouse/connection.js';
import { ApprovalRequest } from '../assist/models.js';
import { PurchaseRequest } from '../procure/models.js';
import { LeaveRequest } from '../hr/models.js';
import { Objective } from '../objectives/models.js';
import { progressOf } from '../objectives/measure.js';
import { WorkflowRule } from '../rules/models.js';
import { ruleByKey } from '../rules/catalog.js';
import { saveRule } from '../rules/service.js';
import { ImprovementProposal } from './models.js';

const DAY = 864e5;
const HOUR = 3600e3;
const r1 = (n) => Math.round(n * 10) / 10;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const daysSince = (d, now) => Math.max(0, Math.floor((now - new Date(d)) / DAY));

export const S = {
  stock: z.object({ days: z.coerce.number().int().min(7).max(180).default(30) }),
  idParam: z.object({ id: z.string().regex(/^[a-f\d]{24}$/i) }),
  decide: z.object({ note: z.string().trim().max(500).optional() }),
};

// ------------------------------------------------------------------------------------------------
// Stock run-out

/**
 * When each stock-kept product runs out at its recent sales speed. The speed comes from MangoFlo's
 * own stock moves (sales and materials given to jobs, less returns) over the last `days`; when the
 * inventory software is connected, its dispatches of the same model number (the product's SKU) in
 * the same days are read too, and the faster of the two is used (a sale recorded in both is not
 * counted twice). Every row shows the history it used.
 */
export async function stockForecast(ctx, { days = 30 } = {}, now = new Date()) {
  const today = localDate('Asia/Kolkata', now);
  const from = new Date(now - days * DAY);
  const prods = await Product.find({ tenantId: ctx.tenantId, trackStock: true, active: true }).select('name sku unit stock lowStockAt').limit(500).lean();
  if (!prods.length) return { days, from, to: now, inventory: { connected: false }, items: [] };
  const ids = prods.map((p) => p._id);
  const moves = await StockMove.aggregate([
    { $match: { tenantId: ctx.tenantId, productId: { $in: ids }, at: { $gte: from, $lte: now }, kind: { $in: ['sale', 'job_issue', 'sale_return', 'job_return'] } } },
    { $group: { _id: '$productId', out: { $sum: { $cond: [{ $lt: ['$qty', 0] }, { $multiply: ['$qty', -1] }, 0] } }, back: { $sum: { $cond: [{ $gt: ['$qty', 0] }, '$qty', 0] } }, n: { $sum: 1 } } },
  ]);
  const used = new Map(moves.map((m) => [String(m._id), m]));
  // The inventory software (read-only), by model number.
  let inventory = { connected: false };
  const dispatched = new Map();
  const st = await inventoryStatus(ctx).catch(() => ({ connected: false }));
  const skus = [...new Set(prods.map((p) => p.sku).filter(Boolean).map((s) => s.toLowerCase()))];
  if (st.connected) {
    inventory = { connected: true, read: false };
    if (skus.length) {
      try {
        const rows = await withInventory(ctx, (db) => db.collection('dispatches').aggregate([
          { $match: { dispatchDate: { $gte: from, $lte: now } } },
          { $addFields: { _model: { $toLower: { $ifNull: ['$modelNo', ''] } } } },
          { $match: { _model: { $in: skus } } },
          { $group: { _id: '$_model', qty: { $sum: { $convert: { input: '$quantity', to: 'double', onError: 1, onNull: 1 } } }, n: { $sum: 1 } } },
        ]).toArray());
        for (const r of rows) dispatched.set(r._id, r);
        inventory = { connected: true, read: true };
      } catch (e) {
        inventory = { connected: true, read: false, error: e.message };
      }
    }
  }
  const items = prods.map((p) => {
    const m = used.get(String(p._id));
    const own = m ? Math.max(0, m.out - m.back) : 0;
    const inv = p.sku ? dispatched.get(p.sku.toLowerCase()) : null;
    const fromInventory = inv && inv.qty > own;
    const sold = fromInventory ? inv.qty : own;
    const perDay = sold / days;
    const daysLeft = perDay > 0 ? Math.max(0, Math.floor(p.stock / perDay)) : null;
    return {
      productId: String(p._id), name: p.name, sku: p.sku || null, unit: p.unit || null, stock: p.stock, lowStockAt: p.lowStockAt || 0,
      perDay: r1(perDay), daysLeft, runOutOn: daysLeft == null ? null : addDays(today, daysLeft),
      basis: fromInventory ? 'inventory' : 'mangoflo',
      history: {
        days,
        mangoflo: { out: m?.out || 0, returned: m?.back || 0, moves: m?.n || 0 },
        inventory: inventory.connected ? (p.sku ? { model: p.sku, dispatched: inv?.qty || 0, lines: inv?.n || 0 } : { model: null }) : null,
      },
    };
  });
  // Soonest first; products with no sales in the period (no forecast) last.
  items.sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || b.perDay - a.perDay || a.name.localeCompare(b.name));
  return { days, from, to: now, inventory, items };
}

// ------------------------------------------------------------------------------------------------
// Payment risk

/**
 * Customers who owe money, most at risk of paying late first. The score (0–100) adds how long the
 * oldest overdue invoice has waited (up to 40), the share of what they owe that is overdue (up to
 * 30) and how late they paid in the last 12 months (up to 30; 10 when there is no history). Each row
 * says what it was worked out from.
 */
export async function paymentRisk(ctx, now = new Date()) {
  const open = await BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } } },
    { $addFields: { due: { $max: [0, { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $add: [{ $ifNull: ['$amountPaid', 0] }, { $ifNull: ['$amountCredited', 0] }] }] }] }, dueOn: { $ifNull: ['$dueDate', '$date'] } } },
    { $match: { due: { $gt: 0 } } },
    { $group: { _id: '$customerId', due: { $sum: '$due' }, overdue: { $sum: { $cond: [{ $lt: ['$dueOn', now] }, '$due', 0] } }, oldest: { $min: { $cond: [{ $lt: ['$dueOn', now] }, '$dueOn', null] } }, invoices: { $sum: 1 } } },
  ]);
  if (!open.length) return { from: new Date(now - 365 * DAY), to: now, items: [] };
  const custIds = open.map((o) => o._id);
  const yearAgo = new Date(now - 365 * DAY);
  const paid = await BillingDoc.find({ tenantId: ctx.tenantId, type: 'invoice', status: 'Paid', customerId: { $in: custIds }, date: { $gte: yearAgo } }).select('customerId dueDate date').lean();
  const lastPay = paid.length ? await Payment.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, docId: { $in: paid.map((d) => d._id) } } },
    { $group: { _id: '$docId', at: { $max: '$receivedAt' } } },
  ]) : [];
  const payAt = new Map(lastPay.map((p) => [String(p._id), p.at]));
  const hist = new Map();
  for (const d of paid) {
    const at = payAt.get(String(d._id));
    if (!at) continue;
    const late = Math.max(0, Math.floor((new Date(at) - new Date(d.dueDate || d.date)) / DAY));
    const h = hist.get(String(d.customerId)) || { n: 0, late: 0, days: 0 };
    h.n += 1;
    if (late > 0) { h.late += 1; h.days += late; }
    hist.set(String(d.customerId), h);
  }
  const names = new Map((await Customer.find({ tenantId: ctx.tenantId, _id: { $in: custIds } }).setOptions({ withDeleted: true }).select('name').lean()).map((c) => [String(c._id), c.name]));
  const items = open.map((o) => {
    const h = hist.get(String(o._id));
    const waited = o.oldest ? daysSince(o.oldest, now) : 0;
    const share = o.due ? o.overdue / o.due : 0;
    const avgLate = h?.late ? h.days / h.late : 0;
    const histPts = h?.n ? Math.min(30, Math.round(avgLate * (h.late / h.n))) : 10;
    const score = Math.min(100, Math.min(40, Math.round(waited / 2)) + Math.round(30 * share) + histPts);
    const reasons = [
      o.overdue ? `₹${Math.round(o.overdue / 100).toLocaleString('en-IN')} overdue, the oldest for ${waited} day${waited === 1 ? '' : 's'}` : 'Nothing overdue yet',
      h?.n ? `Paid ${h.late} of ${h.n} invoice${h.n === 1 ? '' : 's'} late in the last 12 months${h.late ? `, ${Math.round(avgLate)} days late on average` : ''}` : 'No paid invoices in the last 12 months to go by',
    ];
    return {
      customerId: String(o._id), name: names.get(String(o._id)) || 'Customer', due: o.due, overdue: o.overdue, oldestOverdueDays: waited,
      score, level: score >= 60 ? 'high' : score >= 30 ? 'medium' : 'low', reasons,
      history: { openInvoices: o.invoices, paidInvoices: h?.n || 0, paidLate: h?.late || 0 },
    };
  });
  items.sort((a, b) => b.score - a.score || b.overdue - a.overdue);
  const top = items.slice(0, 100);
  // Archived, or not this login's to open (money is listed for billing.view; the customer page asks for customers.view).
  const listed = await openableIds(ctx, 'customer', top.map((i) => i.customerId));
  for (const i of top) if (!listed.has(i.customerId)) i.open = false;
  return { from: yearAgo, to: now, items: top };
}

// ------------------------------------------------------------------------------------------------
// Delays and bottlenecks

/** Where work waits longest: enquiries by stage, tickets by status, overdue and blocked to-dos, approvals. */
export async function delays(ctx, now = new Date()) {
  const today = localDate('Asia/Kolkata', now);
  const out = { at: now, sections: [] };
  const flag = (rows) => {
    let top = null;
    for (const r of rows) if (r.count && (!top || r.count * r.avgDays > top.count * top.avgDays)) top = r;
    for (const r of rows) r.bottleneck = Boolean(top && r === top && r.avgDays > 0);
    return rows;
  };
  if (can(ctx, 'leads.view')) {
    const g = await Lead.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), ...scopeFilter(ctx, ['assigneeId', 'ownerId']), stage: { $in: OPEN_LEAD_STAGES } } },
      { $group: { _id: '$stage', count: { $sum: 1 }, avgMs: { $avg: { $subtract: [now, { $ifNull: ['$stageChangedAt', '$createdAt'] }] } }, oldest: { $min: { $ifNull: ['$stageChangedAt', '$createdAt'] } } } },
    ]);
    const by = new Map(g.map((x) => [x._id, x]));
    out.sections.push({
      key: 'leads', title: 'Enquiries by stage', unit: 'days in the stage', link: '/leads',
      basis: 'Open enquiries you can see, by how long since they last moved stage.',
      rows: flag(OPEN_LEAD_STAGES.map((s) => ({ label: s, count: by.get(s)?.count || 0, avgDays: r1((by.get(s)?.avgMs || 0) / DAY), oldestDays: by.get(s) ? daysSince(by.get(s).oldest, now) : 0 }))),
    });
  }
  if (can(ctx, 'services.view')) {
    const g = await Service.aggregate([
      { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), ...scopeFilter(ctx, ['technicianId', 'helperId', 'createdBy']), status: { $in: OPEN_SERVICE_STATUSES } } },
      { $group: { _id: '$status', count: { $sum: 1 }, avgMs: { $avg: { $subtract: [now, '$createdAt'] } }, oldest: { $min: '$createdAt' } } },
    ]);
    const by = new Map(g.map((x) => [x._id, x]));
    out.sections.push({
      key: 'tickets', title: 'Service tickets by status', unit: 'days open', link: '/services',
      basis: 'Open tickets you can see, by how long since they were raised.',
      rows: flag(OPEN_SERVICE_STATUSES.map((s) => ({ label: s, count: by.get(s)?.count || 0, avgDays: r1((by.get(s)?.avgMs || 0) / DAY), oldestDays: by.get(s) ? daysSince(by.get(s).oldest, now) : 0 }))),
    });
  }
  if (can(ctx, 'tasks.view')) {
    const mine = can(ctx, 'tasks.assign') ? {} : { assigneeId: ctx.userId };
    const late = await Task.aggregate([
      { $match: { tenantId: ctx.tenantId, done: false, date: { $lt: today }, ...mine } },
      { $group: { _id: '$assigneeId', count: { $sum: 1 }, oldest: { $min: '$date' }, blocked: { $sum: { $cond: [{ $ifNull: ['$blocker.at', false] }, 1, 0] } } } },
      { $sort: { count: -1 } }, { $limit: 8 },
    ]);
    const people = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: late.map((x) => x._id) } }).select('name').lean()).map((u) => [String(u._id), u.name]));
    out.sections.push({
      key: 'todos', title: 'Overdue to-dos by person', unit: 'days overdue (oldest)', link: '/todo',
      basis: can(ctx, 'tasks.assign') ? 'Open to-dos past their date, for everyone.' : 'Your open to-dos past their date.',
      rows: flag(late.map((x) => ({ label: people.get(String(x._id)) || 'Someone', count: x.count, avgDays: daysSince(`${x.oldest}T00:00:00+05:30`, now), oldestDays: daysSince(`${x.oldest}T00:00:00+05:30`, now), blocked: x.blocked }))),
    });
  }
  const waits = [];
  if (can(ctx, 'settings.manage')) {
    const a = await ApprovalRequest.find({ tenantId: ctx.tenantId, status: 'pending' }).select('createdAt').lean();
    waits.push({ label: 'Mango approvals', count: a.length, oldestDays: a.length ? Math.max(...a.map((x) => daysSince(x.createdAt, now))) : 0, link: '/mango?tab=approvals' });
  }
  if (can(ctx, 'purchases.edit')) {
    const p = await PurchaseRequest.find({ tenantId: ctx.tenantId, status: 'pending' }).select('createdAt').lean();
    waits.push({ label: 'Purchase requests', count: p.length, oldestDays: p.length ? Math.max(...p.map((x) => daysSince(x.createdAt, now))) : 0, link: '/billing?tab=buying' });
  }
  if (can(ctx, 'leave.approve')) {
    const l = await LeaveRequest.find({ tenantId: ctx.tenantId, status: 'pending' }).select('createdAt').lean();
    waits.push({ label: 'Leave requests', count: l.length, oldestDays: l.length ? Math.max(...l.map((x) => daysSince(x.createdAt, now))) : 0, link: '/attendance' });
  }
  if (waits.length) {
    out.sections.push({ key: 'approvals', title: 'Waiting for a decision', unit: 'days (oldest)', basis: 'Requests waiting for someone you are among the approvers of.', rows: flag(waits.map((w) => ({ ...w, avgDays: w.oldestDays }))) });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Improvements: a rule to switch on, measured before and after

/** The figures a rule should bring down, for the whole company, from the records. */
export const METRICS = {
  overdue_invoices: {
    rule: 'overdue_payment', label: 'Overdue invoices', title: 'Remind people about overdue invoices',
    count: (tenantId, now) => BillingDoc.countDocuments({ tenantId, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: now } }).setOptions({ allBranches: true }),
  },
  late_pickup: {
    rule: 'service_sla', label: 'Tickets not picked up in 4 hours', title: 'Escalate service tickets nobody picked up',
    count: (tenantId, now) => Service.countDocuments({ tenantId, status: 'New', createdAt: { $lt: new Date(now - 4 * HOUR) } }).setOptions({ allBranches: true }),
  },
  low_stock: {
    rule: 'low_stock', label: 'Products at or below their low-stock level', title: 'Plan purchase requests for low stock',
    count: (tenantId) => Product.countDocuments({ tenantId, trackStock: true, active: true, $expr: { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] } }).setOptions({ allBranches: true }),
  },
  waiting_enquiries: {
    rule: 'new_enquiry', label: 'New enquiries waiting over a day', title: 'Make sure new enquiries are picked up',
    count: (tenantId, now) => Lead.countDocuments({ tenantId, stage: 'New Enquiry', createdAt: { $lt: new Date(now - DAY) } }).setOptions({ allBranches: true }),
  },
  blocked_todos: {
    rule: 'blocked_task', label: 'Blocked to-dos', title: 'Escalate to-dos that stay blocked',
    count: (tenantId) => Task.countDocuments({ tenantId, done: false, 'blocker.at': { $ne: null } }).setOptions({ allBranches: true }),
  },
  targets_at_risk: {
    rule: 'target_risk', label: 'Objectives at risk', title: 'Warn and plan when a target falls behind',
    async count(tenantId, now) {
      const today = localDate('Asia/Kolkata', now);
      const list = await Objective.find({ tenantId, status: 'active', from: { $lte: today }, to: { $gte: today } }).limit(50).lean();
      let n = 0;
      for (const o of list) if ((await progressOf(o, today)).state === 'at_risk') n += 1;
      return n;
    },
  },
};

const view = (p) => {
  const m = METRICS[p.metric];
  const change = p.before && p.after ? p.after.value - p.before.value : null;
  return {
    id: String(p._id), title: p.title, why: p.why || null, metric: p.metric, metricLabel: m?.label || p.metric, rule: p.rule, ruleLabel: ruleByKey(p.rule)?.label || p.rule,
    status: p.status, before: p.before || null, after: p.after || null, readings: (p.readings || []).slice(-10), measureDays: p.measureDays, measureUntil: p.measureUntil || null,
    change, changePct: change != null && p.before.value ? Math.round((change / p.before.value) * 100) : null,
    decidedByName: p.decidedByName || null, decidedAt: p.decidedAt || null, note: p.note || null, createdAt: p.createdAt,
  };
};

export async function listImprovements(ctx) {
  const list = await ImprovementProposal.find({ tenantId: ctx.tenantId }).sort({ createdAt: -1 }).limit(100).lean();
  const order = { proposed: 0, measuring: 1, done: 2, rejected: 3 };
  return list.sort((a, b) => order[a.status] - order[b.status]).map(view);
}

/**
 * Looks at the figures and proposes switching on a rule that is off where its figure is above zero.
 * One open proposal per rule; nothing changes until a person approves.
 */
export async function suggest(ctx, now = new Date()) {
  const on = new Set((await WorkflowRule.find({ tenantId: ctx.tenantId, on: true }).select('key').lean()).map((r) => r.key));
  const made = [];
  for (const [metric, m] of Object.entries(METRICS)) {
    const rule = ruleByKey(m.rule);
    if (!rule || on.has(m.rule) || !rule.need(ctx)) continue;
    // One open proposal per rule; after a "no", not proposed again for 30 days.
    if (await ImprovementProposal.exists({ tenantId: ctx.tenantId, key: m.rule, status: { $in: ['proposed', 'measuring'] } })) continue;
    if (await ImprovementProposal.exists({ tenantId: ctx.tenantId, key: m.rule, status: 'rejected', decidedAt: { $gt: new Date(now - 30 * DAY) } })) continue;
    const value = await m.count(ctx.tenantId, now);
    if (!value) continue;
    const p = await ImprovementProposal.create({
      tenantId: ctx.tenantId, key: m.rule, metric, rule: m.rule, title: m.title,
      why: `${m.label}: ${value} now. The “${rule.label}” rule is off. Switched on: ${rule.about}`.slice(0, 600),
      before: { value, at: now, note: 'When Mango proposed it' },
    });
    made.push(view(p.toObject()));
  }
  return { created: made.length, items: await listImprovements(ctx) };
}

async function loadProposal(ctx, pid) {
  const p = await ImprovementProposal.findOne({ tenantId: ctx.tenantId, _id: assertId(pid) });
  if (!p) throw ApiError.notFound('Proposal not found');
  return p;
}

/** Approving switches the rule on, as the approver, and starts measuring from today's figure. */
export async function approveImprovement(ctx, pid, { note } = {}, now = new Date()) {
  const p = await loadProposal(ctx, pid);
  if (p.status !== 'proposed') throw ApiError.conflict(`This proposal is already ${p.status === 'measuring' ? 'approved and being measured' : p.status}`);
  const m = METRICS[p.metric];
  await saveRule(ctx, p.rule, { on: true });
  const value = await m.count(ctx.tenantId, now);
  const claimed = await ImprovementProposal.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: p._id, status: 'proposed' },
    { $set: { status: 'measuring', before: { value, at: now, note: 'When it was approved' }, readings: [{ value, at: now }], measureUntil: new Date(now.getTime() + p.measureDays * DAY), decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: now, ...(note ? { note } : {}) } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw ApiError.conflict('This proposal was decided a moment ago');
  await audit(ctx, 'improvement.approve', { entity: 'ImprovementProposal', entityId: p._id, summary: `Approved: ${p.title} (${ruleByKey(p.rule)?.label || p.rule} rule switched on)` });
  return view(claimed.toObject());
}

export async function rejectImprovement(ctx, pid, { note } = {}) {
  const p = await loadProposal(ctx, pid);
  if (p.status !== 'proposed') throw ApiError.conflict(`This proposal is already ${p.status}`);
  Object.assign(p, { status: 'rejected', decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date(), note });
  await p.save();
  await audit(ctx, 'improvement.reject', { entity: 'ImprovementProposal', entityId: p._id, summary: `Not approved: ${p.title}` });
  return view(p.toObject());
}

/** Measures an approved proposal's figure again; at the end of its measuring period it is done. */
export async function measure(tenantId, p, now = new Date()) {
  const m = METRICS[p.metric];
  if (!m || p.status !== 'measuring') return p;
  const value = await m.count(tenantId, now);
  const done = p.measureUntil && now >= p.measureUntil;
  return ImprovementProposal.findOneAndUpdate(
    { tenantId, _id: p._id, status: 'measuring' },
    { $push: { readings: { $each: [{ value, at: now }], $slice: -60 } }, $set: { after: { value, at: now, note: done ? 'At the end of the measuring period' : 'Latest reading' }, ...(done ? { status: 'done' } : {}) } },
    { returnDocument: 'after' },
  );
}

export async function measureNow(ctx, pid) {
  const p = await loadProposal(ctx, pid);
  if (p.status !== 'measuring') throw ApiError.conflict('Only an approved proposal is measured');
  return view((await measure(ctx.tenantId, p)).toObject());
}

/** Twice a day: every approved proposal's figure is read again. */
export const measureJob = {
  name: 'improvements.measure',
  everyMs: 12 * HOUR,
  async run({ tenantId, now }) {
    const list = await ImprovementProposal.find({ tenantId, status: 'measuring' }).limit(50);
    for (const p of list) await measure(tenantId, p, now);
  },
};

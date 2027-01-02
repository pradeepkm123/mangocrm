import crypto from 'node:crypto';
import { Lead, Product, BillingDoc, Service, Task, Customer, User } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { branchMatch } from '../../models/plugins.js';
import { OPEN_LEAD_STAGES, OPEN_SERVICE_STATUSES } from '../../config/permissions.js';
import { LeaveRequest } from '../hr/models.js';
import { ApprovalRequest } from '../assist/models.js';
import { approversFor } from '../assist/approvals.js';
import { skillById } from '../assist/skills.js';
import { inr, plural, shortDate } from '../assist/agents/common.js';
import { onOrder, reorderQtyOf } from '../procure/service.js';
import { PurchaseOrder } from '../procure/models.js';
import { Purchase } from '../billing-plus/model.js';
import { Objective } from '../objectives/models.js';
import { progressOf } from '../objectives/measure.js';
import { draftPlan, manages } from '../objectives/service.js';
import { TradePartner, TradeTransfer, StockBalance, SerialUnit, WarrantyClaim } from '../partners/model.js';
import { loginIds, dayIst } from '../partners/notices.js';
import { DEFAULT_FIRST, MAX_FIRST, dueLead, dueStage, dueWhen, istDayStart, mostPressing, remindBefore } from '../../utils/dueReminders.js';
import { WorkflowRun } from './models.js';

/**
 * Mango's workflow rules: when something happens (an event) or is found by the regular check (a
 * scan, every 30 minutes), a rule looks at the real records and returns its findings. The engine
 * (engine.js) then tells the people concerned, and, for a rule that acts, does the action through a
 * Mango skill: on its own only where the company allows level 5 for that action, else as a proposal
 * in the approval queue. Each finding has a key, so the same happening is handled once.
 *
 * A rule:
 *   key, label, about     what it is (Mango → Rules)
 *   agent                 the agent whose level it needs (1 to tell anyone; Settings → Mango AI)
 *   on / scan             the event it listens to, and whether the regular check runs it
 *   acts                  the skill it acts with (none: it only tells people)
 *   settings              its numbers, with their limits
 *   need(ctx)             what the person who switched it on must be allowed to see
 *   reads                 the permission (any one of a list) a PERSON TOLD must hold to read what the rule is about: the engine tells
 *                         no one who lacks it when the notice goes out (the titles name the records). None: anyone named, like the
 *                         person an objective is for. A finding may carry its own `reads`.
 *   find(ctx, s, { event, now, today, people })  → findings, read as the person who switched it on
 *
 * A finding: { key, title, reason, link, records, tell: [userIds], branchId?, ownerId?, reads?, act?, quietIfDone?, portal? }.
 * `ownerId`: whose record it is (a lead's owner, an invoice's maker): the people told must cover that person's records (their role's scope).
 * `act` is one item for the skill; the items of one run go to the skill together (one approval).
 * `quietIfDone`: the action itself tells the people, so they are not told twice.
 * `portal`: messages for partners' portal logins, [{ tell: [userIds], title, body, link }], worded for
 *   them (never the staff text); `rule.portalLink` / `rule.portalLabel` are used when several are grouped.
 */

const DAY = 864e5;
const HOUR = 3600e3;
const id = (x) => (x ? String(x._id || x) : null);
const leadLabel = (l) => `Lead #${l.leadNo} ${[l.firstName, l.lastName].filter(Boolean).join(' ')}`.trim();

/** 2026-W52: the week of `d` (ISO), so a weekly reminder has one key per week. */
export function isoWeek(d) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - start) / DAY + 1) / 7)).padStart(2, '0')}`;
}

/** Open to-dos already linked to these records (a person or a rule planned something already). */
async function openTodos(ctx, ids) {
  if (!ids.length) return [];
  return Task.find({ tenantId: ctx.tenantId, done: false, 'related.id': { $in: ids } }).select('related.id title').lean();
}

async function activeIds(ctx, ids) {
  const list = await User.find({ tenantId: ctx.tenantId, _id: { $in: ids.filter(Boolean) }, status: 'active' }).select('_id').lean();
  return new Set(list.map((u) => String(u._id)));
}

const customerNames = async (ctx, ids) => {
  const list = await Customer.find({ tenantId: ctx.tenantId, _id: { $in: ids.filter(Boolean) } }).setOptions({ withDeleted: true }).select('name').lean();
  return new Map(list.map((c) => [String(c._id), c.name]));
};

/**
 * Of these candidates (each with its finding `key`), the ones no earlier run has handled. A rule that reminds a long list of bills asks
 * for this before it keeps its first 25: else the 26th bill, behind 25 that were told in an earlier run, would never be reached.
 * A finding still running or failed (to be tried again) stays in, as the engine claims it again.
 */
async function unhandled(ctx, candidates) {
  if (!candidates.length) return candidates;
  const done = await WorkflowRun.find({ tenantId: ctx.tenantId, key: { $in: candidates.map((c) => c.key) }, status: { $in: ['done', 'proposed', 'told', 'skipped'] } }).select('key').lean();
  const seen = new Set(done.map((r) => r.key));
  return candidates.filter((c) => !seen.has(c.key));
}

/** The number of days before the due date of the first reminder: the ladder of utils/dueReminders.js goes on from it (7, 3, 1, the due date, every week overdue). */
const FIRST_REMINDER = { label: 'First reminder (days before the due date)', def: DEFAULT_FIRST, min: 0, max: MAX_FIRST };

export const RULES = [
  {
    key: 'new_enquiry',
    label: 'New enquiry',
    about: 'A new enquiry gets a to-do for its owner to call it today. If it is still untouched after the hours set (no note, no change), its owner and the people who share out leads are told.',
    agent: 'crm',
    on: 'lead.created',
    scan: true,
    acts: 'tasks.followup',
    settings: { hours: { label: 'Hours before an untouched enquiry is flagged', def: 4, min: 1, max: 72 } },
    need: (c) => can(c, 'leads.view'),
    reads: 'leads.view',
    link: '/leads',
    async find(ctx, s, { event, now, today, people }) {
      if (event) {
        const l = await Lead.findOne({ tenantId: ctx.tenantId, _id: event.leadId }).select('leadNo firstName lastName stage assigneeId followUp priority source branchId').lean();
        if (!l || l.stage !== 'New Enquiry' || !l.assigneeId || l.followUp) return [];
        if ((await openTodos(ctx, [l._id])).length) return [];
        return [{
          key: `new_enquiry:${l._id}`, title: `First call: ${leadLabel(l)}`, link: `/leads/${l._id}`, branchId: id(l.branchId),
          reason: `A new enquiry${l.source ? ` from ${l.source}` : ''} came in; a first call today keeps it warm.`,
          records: [{ entity: 'Lead', id: id(l), label: leadLabel(l) }], tell: [], quietIfDone: true,
          act: { title: `Call the new enquiry ${leadLabel(l)}`, userId: id(l.assigneeId), date: today, priority: l.priority === 'Hot' ? 'High' : 'Normal', related: { kind: 'lead', id: id(l) }, why: 'New enquiry' },
        }];
      }
      const leads = await Lead.find({
        tenantId: ctx.tenantId, stage: 'New Enquiry', assigneeId: { $ne: null }, followUp: null, 'notes.0': { $exists: false },
        createdAt: { $lte: new Date(now - s.hours * HOUR), $gte: new Date(now - 7 * DAY) },
        $expr: { $lte: ['$updatedAt', { $add: ['$createdAt', 60_000] }] },
      }).sort({ createdAt: 1 }).limit(25).select('leadNo firstName lastName assigneeId createdAt branchId').lean();
      if (!leads.length) return [];
      const managers = await people((c) => can(c, 'leads.assign') && can(c, 'leads.view'));
      return leads.map((l) => ({
        key: `new_enquiry:late:${l._id}`, title: `Not contacted yet: ${leadLabel(l)}`, link: `/leads/${l._id}`, branchId: id(l.branchId), ownerId: id(l.assigneeId),
        reason: `It came in ${Math.floor((now - l.createdAt) / HOUR)} hours ago and has no note and no change since.`,
        records: [{ entity: 'Lead', id: id(l), label: leadLabel(l) }], tell: [id(l.assigneeId), ...managers],
      }));
    },
  },
  {
    key: 'silent_customer',
    label: 'Silent customer',
    about: 'An open lead nobody has touched for the days set, with no follow-up date ahead, gets a follow-up to-do for its owner.',
    agent: 'crm',
    scan: true,
    acts: 'tasks.followup',
    settings: { days: { label: 'Days without contact', def: 7, min: 2, max: 60 } },
    need: (c) => can(c, 'leads.view'),
    reads: 'leads.view',
    link: '/leads',
    async find(ctx, s, { now, today }) {
      const leads = await Lead.find({
        tenantId: ctx.tenantId, stage: { $in: OPEN_LEAD_STAGES }, assigneeId: { $ne: null },
        updatedAt: { $lte: new Date(now - s.days * DAY) }, $or: [{ followUp: null }, { followUp: { $lt: today } }],
      }).sort({ updatedAt: 1 }).limit(40).select('leadNo firstName lastName assigneeId updatedAt branchId').lean();
      const planned = new Set((await openTodos(ctx, leads.map((l) => l._id))).map((t) => String(t.related.id)));
      const active = await activeIds(ctx, leads.map((l) => l.assigneeId));
      return leads.filter((l) => !planned.has(String(l._id)) && active.has(String(l.assigneeId))).slice(0, 25).map((l) => {
        const days = Math.floor((now - l.updatedAt) / DAY);
        return {
          key: `silent:${l._id}:${l.updatedAt.getTime()}`, title: `No contact for ${days} days: ${leadLabel(l)}`, link: `/leads/${l._id}`, branchId: id(l.branchId), ownerId: id(l.assigneeId),
          reason: `Nothing has changed on this lead since ${shortDate(l.updatedAt)}, and no follow-up date is ahead.`,
          records: [{ entity: 'Lead', id: id(l), label: leadLabel(l) }], tell: [id(l.assigneeId)],
          act: { title: `Follow up with ${leadLabel(l)}`, userId: id(l.assigneeId), date: today, related: { kind: 'lead', id: id(l) }, why: `No contact for ${days} days` },
        };
      });
    },
  },
  {
    key: 'low_stock',
    label: 'Low stock',
    about: 'When a product falls to its low-stock level or runs out, the people who restock are told (once a week while it stays low), and a purchase request is planned for what is not already asked for or on order.',
    agent: 'inventory',
    on: 'stock.low',
    scan: true,
    acts: 'purchase.request',
    settings: {},
    need: (c) => can(c, 'inventory.view'),
    reads: 'inventory.view',
    link: '/billing?tab=inventory',
    async find(ctx, _s, { event, now, people }) {
      const f = { tenantId: ctx.tenantId, trackStock: true, active: true, $expr: { $lte: ['$stock', { $ifNull: ['$lowStockAt', 0] }] } };
      const list = event
        ? await Product.find({ ...f, _id: event.productId }).select('name stock unit lowStockAt reorderQty').lean()
        : await Product.find(f).sort({ stock: 1 }).limit(50).select('name stock unit lowStockAt reorderQty').lean();
      if (!list.length) return [];
      const restock = await people((c) => can(c, 'inventory.view') && (can(c, 'purchases.create') || can(c, 'inventory.adjust')));
      const week = isoWeek(now);
      const pending = await onOrder(ctx, list.map((p) => p._id));
      return list.map((p) => {
        const o = pending.get(String(p._id));
        const qty = reorderQtyOf(p, o?.qty || 0);
        return {
          key: `low_stock:${p._id}:${week}`, link: '/billing?tab=inventory',
          title: p.stock <= 0 ? `Out of stock: ${p.name}` : `Low stock: ${p.name} (${p.stock}${p.unit ? ` ${p.unit}` : ''} left)`,
          reason: `Stock is at or below its low-stock level of ${p.lowStockAt || 0}.${o ? ` Already asked for or on order: ${o.qty} (${o.docs.join(', ')}).` : ''}`,
          records: [{ entity: 'Product', id: id(p), label: p.name }], tell: restock,
          // Not asked for again while a request or an order covers it.
          ...(qty > 0 ? { act: { productId: id(p), qty, why: `${p.stock} left, low-stock level ${p.lowStockAt || 0}` } } : {}),
        };
      });
    },
  },
  {
    key: 'invoice_due_soon',
    label: 'Invoice due soon',
    about: 'An invoice to a customer (a distributor or dealer too) that is still unpaid and falls due soon gets a heads-up for the people who record payments and for the person who made it, at the same steps before the due date, so the money can be asked for before it is late.',
    agent: 'finance',
    scan: true,
    settings: { days: FIRST_REMINDER },
    need: (c) => can(c, 'billing.view'),
    reads: 'billing.view',
    link: '/billing?tab=invoice',
    // It only tells (no to-do). Once the due date has passed the invoice is "Overdue payment"'s, which asks for the money with a to-do.
    async find(ctx, s, { now, people }) {
      const docs = await BillingDoc.find({
        tenantId: ctx.tenantId, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $gte: istDayStart(now), $lt: remindBefore(now, s.days) },
      }).sort({ dueDate: 1 }).limit(500).select('number dueDate customerId customerSnapshot.name totals.grandTotal amountPaid amountCredited createdBy branchId').lean();
      const open = docs
        .map((d) => ({ d, balance: (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0), ds: dueStage(d.dueDate, now, s.days) }))
        .filter((x) => x.balance > 0 && x.ds && x.ds.stage !== 'overdue')
        .map((x) => ({ ...x, key: `invoice_due:${x.d._id}:${x.ds.key}` }));
      const fresh = (await unhandled(ctx, open)).slice(0, 25);
      if (!fresh.length) return [];
      const active = await activeIds(ctx, fresh.map((x) => x.d.createdBy));
      const finance = await people((c) => can(c, 'payments.create') && can(c, 'billing.view'));
      return fresh.map(({ d, balance, ds, key }) => {
        const who = d.customerSnapshot?.name || 'the customer';
        const owner = active.has(String(d.createdBy)) ? id(d.createdBy) : ctx.userId;
        return {
          key, title: `${dueLead(ds.stage)}: ${inr(balance)} from ${who} (${d.number})`, link: `/billing/${d._id}`, branchId: id(d.branchId), ownerId: id(d.createdBy),
          reason: `It ${dueWhen(ds, shortDate(d.dueDate))}; the money can be asked for before it is late.`,
          records: [{ entity: 'BillingDoc', id: id(d), label: d.number }], tell: [...finance, owner],
        };
      });
    },
  },
  {
    key: 'overdue_payment',
    label: 'Overdue payment',
    about: 'An invoice unpaid for the days set after its due date gets a collection to-do for the person who made it, and the people who record payments are told (once a week per invoice).',
    agent: 'finance',
    scan: true,
    acts: 'tasks.followup',
    settings: { days: { label: 'Days past the due date', def: 7, min: 1, max: 90 } },
    need: (c) => can(c, 'billing.view'),
    reads: 'billing.view',
    link: '/billing?tab=invoice',
    async find(ctx, s, { now, today, people }) {
      const docs = await BillingDoc.find({
        tenantId: ctx.tenantId, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lte: new Date(now - s.days * DAY) },
      }).sort({ dueDate: 1 }).limit(40).select('number dueDate customerId customerSnapshot.name totals.grandTotal amountPaid amountCredited createdBy branchId').lean();
      const open = docs.map((d) => ({ d, balance: (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0) })).filter((x) => x.balance > 0);
      if (!open.length) return [];
      const todos = await openTodos(ctx, open.map((x) => x.d.customerId));
      const active = await activeIds(ctx, open.map((x) => x.d.createdBy));
      const finance = await people((c) => can(c, 'payments.create') && can(c, 'billing.view'));
      const week = isoWeek(now);
      return open.filter(({ d }) => !todos.some((t) => String(t.related.id) === String(d.customerId) && t.title.includes(d.number))).slice(0, 25).map(({ d, balance }) => {
        const who = d.customerSnapshot?.name || 'the customer';
        const late = Math.floor((now - d.dueDate) / DAY);
        const owner = active.has(String(d.createdBy)) ? id(d.createdBy) : ctx.userId;
        return {
          key: `overdue:${d._id}:${week}`, title: `Collect ${inr(balance)}: ${d.number} (${who})`, link: `/billing/${d._id}`, branchId: id(d.branchId), ownerId: id(d.createdBy),
          reason: `${plural(late, 'day')} past its due date of ${shortDate(d.dueDate)}.`,
          records: [{ entity: 'BillingDoc', id: id(d), label: d.number }], tell: [...finance, owner],
          act: { title: `Collect ${inr(balance)} for ${d.number} from ${who}`, userId: owner, date: today, priority: 'High', related: { kind: 'customer', id: id(d.customerId) }, why: `${d.number} is ${plural(late, 'day')} overdue` },
        };
      });
    },
  },
  {
    key: 'leave_cover',
    label: 'Leave',
    about: 'When someone’s leave is approved, the to-dos other people gave them that fall due during the leave go back to whoever gave each one. Mango never decides the leave itself.',
    agent: 'hr',
    on: 'leave.approved',
    acts: 'tasks.handback',
    argsFor: (items) => items[0],
    settings: {},
    need: (c) => can(c, 'tasks.view'),
    reads: 'tasks.view',
    link: '/todo',
    async find(ctx, _s, { event }) {
      const r = await LeaveRequest.findOne({ tenantId: ctx.tenantId, _id: event.leaveId, status: 'approved', kind: 'leave' }).lean();
      if (!r) return [];
      const tasks = await Task.find({ tenantId: ctx.tenantId, assigneeId: r.userId, done: false, date: { $gte: r.from, $lte: r.to }, createdBy: { $ne: r.userId } })
        .sort({ date: 1 }).limit(100).select('title date createdBy').lean();
      if (!tasks.length) return [];
      const person = await User.findOne({ tenantId: ctx.tenantId, _id: r.userId }).select('name').lean();
      const span = r.from === r.to ? shortDate(r.from) : `${shortDate(r.from)} to ${shortDate(r.to)}`;
      return [{
        key: `leave:${r._id}`, title: `${person?.name || 'Someone'} is on leave ${span}: ${plural(tasks.length, 'to-do')} from others due then`, link: `/todo?date=${r.from}`,
        reason: 'Their leave was approved; these to-dos would wait until they are back.',
        records: [{ entity: 'LeaveRequest', id: id(r), label: `${person?.name || 'Leave'} · ${span}` }],
        tell: [...new Set(tasks.map((t) => id(t.createdBy)))], quietIfDone: true,
        act: { userId: id(r.userId), from: r.from, to: r.to, taskIds: tasks.map((t) => id(t)) },
      }];
    },
  },
  {
    key: 'late_delivery',
    label: 'Delayed delivery',
    about: 'A delivery note with no delivery recorded, or a service visit not started, the days set after its date: the person concerned and their managers are told (once a week).',
    agent: 'service',
    scan: true,
    settings: { days: { label: 'Days late', def: 1, min: 1, max: 30 } },
    need: (c) => can(c, 'billing.view') || can(c, 'services.view'),
    link: '/services',
    async find(ctx, s, { now, people }) {
      const before = new Date(now - s.days * DAY);
      const week = isoWeek(now);
      const out = [];
      if (can(ctx, 'billing.view')) {
        const docs = await BillingDoc.find({ tenantId: ctx.tenantId, type: 'challan', status: { $nin: ['Draft', 'Cancelled'] }, date: { $lte: before }, 'delivery.deliveredAt': null })
          .sort({ date: 1 }).limit(20).select('number date customerSnapshot.name createdBy branchId').lean();
        const billing = docs.length ? await people((c) => can(c, 'billing.edit')) : [];
        for (const d of docs) {
          out.push({
            key: `late_delivery:doc:${d._id}:${week}`, title: `Not delivered: ${d.number} (${d.customerSnapshot?.name || 'customer'})`, link: `/billing/${d._id}`, branchId: id(d.branchId),
            reads: 'billing.view', ownerId: id(d.createdBy),
            reason: `The delivery note is from ${shortDate(d.date)} and no delivery is recorded on it.`,
            records: [{ entity: 'BillingDoc', id: id(d), label: d.number }], tell: [id(d.createdBy), ...billing],
          });
        }
      }
      if (can(ctx, 'services.view')) {
        const list = await Service.find({ tenantId: ctx.tenantId, status: { $in: ['New', 'Assigned'] }, scheduledAt: { $lte: before } })
          .sort({ scheduledAt: 1 }).limit(20).select('ticketNo customerId technicianId scheduledAt branchId').lean();
        const crew = list.length ? await people((c) => can(c, 'services.assign')) : [];
        const names = await customerNames(ctx, list.map((x) => x.customerId));
        for (const v of list) {
          out.push({
            key: `late_delivery:svc:${v._id}:${week}`, title: `Visit not started: Ticket #${v.ticketNo} (${names.get(String(v.customerId)) || 'customer'})`, link: `/services/${v._id}`, branchId: id(v.branchId),
            reads: 'services.view',
            reason: `It was planned for ${shortDate(v.scheduledAt)} and has not started.`,
            records: [{ entity: 'Service', id: id(v), label: `Ticket #${v.ticketNo}` }], tell: [id(v.technicianId), ...crew].filter(Boolean),
          });
        }
      }
      return out;
    },
  },
  {
    key: 'repeat_failure',
    label: 'Repeated failure',
    about: 'The same product at one customer has had the number of tickets set within the days set: the people who assign service work are told, to check its quality or installation.',
    agent: 'service',
    scan: true,
    settings: {
      count: { label: 'Tickets', def: 3, min: 2, max: 10 },
      days: { label: 'Within days', def: 30, min: 7, max: 180 },
    },
    need: (c) => can(c, 'services.view'),
    reads: 'services.view',
    link: '/services',
    async find(ctx, s, { now, people }) {
      const groups = await Service.aggregate([
        { $match: { tenantId: ctx.tenantId, deletedAt: null, createdAt: { $gte: new Date(now - s.days * DAY) }, product: { $nin: [null, ''] }, ...branchMatch() } },
        { $sort: { createdAt: 1 } },
        { $group: { _id: { c: '$customerId', p: { $toLower: { $trim: { input: '$product' } } } }, n: { $sum: 1 }, product: { $last: '$product' }, lastId: { $last: '$_id' }, lastNo: { $last: '$ticketNo' }, branchId: { $last: '$branchId' } } },
        { $match: { n: { $gte: s.count } } },
        { $sort: { n: -1 } },
        { $limit: 20 },
      ]);
      if (!groups.length) return [];
      const names = await customerNames(ctx, groups.map((g) => g._id.c));
      const crew = await people((c) => can(c, 'services.assign') && can(c, 'services.view'));
      return groups.map((g) => {
        const who = names.get(String(g._id.c)) || 'one customer';
        return {
          key: `repeat:${g._id.c}:${g._id.p.slice(0, 80)}:${g.n}`, title: `${g.n} tickets in ${s.days} days: ${g.product} at ${who}`, link: `/services/${g.lastId}`, branchId: id(g.branchId),
          reason: 'The same product keeps coming back at one customer: check its quality or the installation.',
          records: [{ entity: 'Service', id: id(g.lastId), label: `Ticket #${g.lastNo}` }], tell: crew,
        };
      });
    },
  },
  {
    key: 'slow_approval',
    label: 'Delayed approval',
    about: 'A request in Mango’s approval queue waiting longer than the hours set: the people who can approve it are reminded (once a day).',
    agent: 'exec',
    scan: true,
    settings: { hours: { label: 'Hours waiting', def: 24, min: 2, max: 72 } },
    need: (c) => can(c, 'settings.manage'),
    reads: 'settings.manage',
    link: '/mango?tab=approvals',
    async find(ctx, s, { now, today }) {
      const list = await ApprovalRequest.find({ tenantId: ctx.tenantId, status: 'pending', createdAt: { $lte: new Date(now - s.hours * HOUR) }, expiresAt: { $gt: now } })
        .sort({ createdAt: 1 }).limit(25).lean();
      const cache = new Map();
      const out = [];
      for (const r of list) {
        const skill = skillById(r.skill);
        if (!skill) continue;
        const k = `${r.skill}:${r.requestedBy || ''}`;
        if (!cache.has(k)) cache.set(k, (await approversFor(ctx.tenantId, skill, r.requestedBy)).map((u) => id(u)));
        out.push({
          key: `slow_approval:${r._id}:${today}`, title: `Waiting ${Math.floor((now - r.createdAt) / HOUR)} hours: ${r.title}`, link: `/mango?tab=approvals&id=${r._id}`,
          reason: `${r.requestedByName ? `${r.requestedByName} asked` : 'Mango proposed it'} on ${shortDate(r.createdAt)}; it expires ${shortDate(r.expiresAt)}.`,
          records: [], tell: cache.get(k),
        });
      }
      return out;
    },
  },
  {
    key: 'service_sla',
    label: 'Service response time',
    about: 'A ticket nobody has picked up after the hours set, or not finished after the hours set, is escalated: the people who assign service work are told, and for a late finish also the technician and their manager. High priority gets half the time, Urgent a quarter, Low double (once per ticket and stage).',
    agent: 'service',
    scan: true,
    settings: {
      respondHours: { label: 'Hours to pick up', def: 4, min: 1, max: 72 },
      resolveHours: { label: 'Hours to finish', def: 48, min: 4, max: 720 },
    },
    need: (c) => can(c, 'services.view') && can(c, 'services.assign'),
    reads: 'services.view',
    link: '/services',
    async find(ctx, s, { now, people }) {
      const FACTOR = { Low: 2, Normal: 1, High: 0.5, Urgent: 0.25 };
      const soonest = Math.min(s.respondHours, s.resolveHours) * 0.25 * HOUR;
      const open = await Service.find({ tenantId: ctx.tenantId, status: { $in: OPEN_SERVICE_STATUSES }, createdAt: { $lte: new Date(now - soonest) } })
        .sort({ createdAt: 1 }).limit(200).select('ticketNo status priority technicianId createdAt customerId branchId issueType').lean();
      if (!open.length) return [];
      const names = await customerNames(ctx, open.map((t) => t.customerId));
      const techs = await User.find({ tenantId: ctx.tenantId, _id: { $in: open.map((t) => t.technicianId).filter(Boolean) } }).select('name managerId').lean();
      const tech = new Map(techs.map((u) => [id(u), u]));
      const assigners = await people((c) => can(c, 'services.assign'));
      const out = [];
      for (const t of open) {
        const f = FACTOR[t.priority] || 1;
        const age = (now - new Date(t.createdAt)) / HOUR;
        const who = names.get(id(t.customerId)) || 'the customer';
        const label = `Ticket #${t.ticketNo}`;
        const base = { link: `/services/${t._id}`, records: [{ entity: 'Service', id: id(t), label }], branchId: t.branchId || null };
        const hrs = (h) => plural(Math.round(h), 'hour');
        if (t.status === 'New' && age >= s.respondHours * f) {
          out.push({ ...base, key: `sla:pick:${t._id}`, title: `Not picked up in ${hrs(age)}: ${label} (${who})`, reason: `${t.priority} priority: someone should be on it within ${hrs(s.respondHours * f)}.${t.issueType ? ` Issue: ${t.issueType}.` : ''}`, tell: assigners });
        } else if (age >= s.resolveHours * f) {
          const u = tech.get(id(t.technicianId));
          const tell = [...new Set([...assigners, id(t.technicianId), id(u?.managerId)].filter(Boolean))];
          out.push({ ...base, key: `sla:finish:${t._id}`, title: `Open ${hrs(age)}: ${label} (${who})`, reason: `${t.priority} priority: to be finished within ${hrs(s.resolveHours * f)}; it is ${t.status}${u ? ` with ${u.name}` : ''}.`, tell });
        }
        if (out.length >= 25) break;
      }
      return out;
    },
  },
  {
    key: 'blocked_task',
    label: 'Blocked to-do',
    about: 'A to-do reported blocked and still blocked after the days set: the person who gave it and the manager of the person doing it are told (once per blocker).',
    agent: 'tasks',
    scan: true,
    settings: { days: { label: 'Days blocked', def: 2, min: 1, max: 30 } },
    need: (c) => can(c, 'tasks.view') && can(c, 'tasks.assign'),
    reads: 'tasks.view',
    link: '/todo',
    async find(ctx, s, { now, people }) {
      const list = await Task.find({ tenantId: ctx.tenantId, done: false, 'blocker.at': { $lte: new Date(now - s.days * DAY) } })
        .sort({ 'blocker.at': 1 }).limit(25).select('title date assigneeId createdBy blocker').lean();
      if (!list.length) return [];
      const doers = await User.find({ tenantId: ctx.tenantId, _id: { $in: list.map((t) => t.assigneeId) } }).select('name managerId branchId').lean();
      const doer = new Map(doers.map((u) => [id(u), u]));
      const assigners = await people((c) => can(c, 'tasks.assign'));
      const out = [];
      for (const t of list) {
        const u = doer.get(id(t.assigneeId));
        const tell = [t.createdBy, u?.managerId].map(id).filter((x) => x && x !== id(t.assigneeId));
        out.push({
          key: `blocked:${t._id}:${new Date(t.blocker.at).getTime()}`,
          title: `Blocked ${plural(Math.floor((now - new Date(t.blocker.at)) / DAY), 'day')}: ${t.title}`,
          reason: `${u?.name || 'The person doing it'} reported: “${t.blocker.reason}”.`,
          link: `/todo?date=${t.date}`,
          records: [{ entity: 'Task', id: id(t), label: t.title }],
          // No giver or manager to tell (their own to-do): the people who give out to-dos are told.
          tell: tell.length ? [...new Set(tell)] : assigners.filter((x) => x !== id(t.assigneeId)),
          branchId: u?.branchId || null,
        });
      }
      return out;
    },
  },
  {
    key: 'target_risk',
    label: 'Target at risk',
    about: 'An objective behind the time gone by more than a fifth, once a quarter of its period has passed: the person it is for, the person who set it and the managers are told (once a week), and Mango drafts to-dos to catch up from the open quotations, enquiries or unpaid invoices, given out only when a person approves.',
    agent: 'exec',
    scan: true,
    acts: 'objective.plan',
    settings: {},
    need: (c) => can(c, 'reports.view') || manages(c),
    link: '/mango?tab=targets',
    async find(ctx, _s, { now, today, people }) {
      const list = await Objective.find({ tenantId: ctx.tenantId, status: 'active', from: { $lte: today }, to: { $gte: today } }).sort({ to: 1 }).limit(50).lean();
      if (!list.length) return [];
      const managers = await people((c) => manages(c));
      const plans = can(ctx, 'tasks.assign') && can(ctx, 'tasks.create');
      const week = isoWeek(now);
      const out = [];
      for (const o of list) {
        const p = await progressOf(o, today);
        if (p.state !== 'at_risk') continue;
        const fig = (v) => (p.money ? inr(v) : String(v));
        const live = await activeIds(ctx, [o.userId, o.createdBy]);
        const tell = [...new Set([...[o.userId, o.createdBy].map(id).filter((x) => x && live.has(x)), ...managers])];
        // Up to five plans in one run (one approval); the next week's check plans the others.
        const todos = plans && o.measure !== 'custom' && out.filter((f) => f.act).length < 5 ? await draftPlan(ctx, o, today).catch(() => []) : [];
        out.push({
          key: `target:${o._id}:${week}`,
          title: `Target at risk: ${o.title}`,
          reason: `${fig(p.actual)} of ${fig(p.target)} (${p.pct}%) with ${p.timePct}% of the period gone; ${fig(p.remaining)} still to do in ${plural(p.daysLeft, 'day')}${p.perDay ? ` (${fig(p.perDay)} a day)` : ''}.`,
          link: `/mango?tab=targets&id=${o._id}`,
          records: [{ entity: 'Objective', id: id(o), label: o.title }],
          tell,
          branchId: o.branchId || null,
          ...(todos.length ? { act: { objectiveId: id(o), todos: todos.map(({ assigneeName: _n, ...x }) => x) } } : {}),
        });
      }
      return out;
    },
  },
  {
    key: 'vendor_bill_due',
    label: 'Supplier bill due',
    about: 'A vendor’s bill still unpaid: the people who pay vendors are told at the number of days before its due date set below, then 7, 3 and 1 days before, on the due date and every week while it is overdue (each step once per bill).',
    agent: 'finance',
    scan: true,
    settings: { days: FIRST_REMINDER },
    need: (c) => can(c, 'purchases.view'),
    reads: 'purchases.view',
    link: '/billing?tab=purchases',
    async find(ctx, s, { now, people }) {
      const bills = await Purchase.find({ tenantId: ctx.tenantId, status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $ne: null, $lt: remindBefore(now, s.days) } })
        .sort({ dueDate: -1 }).limit(500).select('number billNo dueDate vendorSnapshot.name totals.grandTotal amountPaid branchId').lean();
      const open = bills
        .map((b) => ({ b, balance: (b.totals?.grandTotal || 0) - (b.amountPaid || 0), ds: dueStage(b.dueDate, now, s.days) }))
        .filter((x) => x.balance > 0 && x.ds)
        .map((x) => ({ ...x, key: `vendor_bill:${x.b._id}:${x.ds.key}` }))
        .sort(mostPressing);
      const fresh = (await unhandled(ctx, open)).slice(0, 25);
      if (!fresh.length) return [];
      const payers = await people((c) => can(c, 'purchases.edit') && can(c, 'purchases.view'));
      return fresh.map(({ b, balance, ds, key }) => {
        const who = b.vendorSnapshot?.name || 'the vendor';
        return {
          key, link: `/billing/purchases/${b._id}`, branchId: id(b.branchId),
          title: ds.stage === 'overdue' ? `Overdue to ${who}: ${inr(balance)} on ${b.number}` : `${dueLead(ds.stage)}: ${inr(balance)} to ${who} (${b.number})`,
          reason: `It ${dueWhen(ds, shortDate(b.dueDate))}.${b.billNo ? ` Their bill ${b.billNo}.` : ''}`,
          records: [{ entity: 'Purchase', id: id(b), label: b.number }], tell: payers,
        };
      });
    },
  },
  {
    key: 'late_purchase_order',
    label: 'Late purchase order',
    about: 'A purchase order whose goods have not all come in the days set after its expected date: the person who made it and the buyers are told (once a week per order).',
    agent: 'inventory',
    scan: true,
    settings: { days: { label: 'Days past the expected date', def: 1, min: 1, max: 30 } },
    need: (c) => can(c, 'purchases.view'),
    reads: 'purchases.view',
    link: '/billing?tab=buying',
    async find(ctx, s, { now, today, people }) {
      const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - s.days * DAY).toISOString().slice(0, 10);
      const orders = await PurchaseOrder.find({ tenantId: ctx.tenantId, status: { $in: ['open', 'partly_received'] }, expectedAt: { $ne: null, $lte: cutoff } })
        .sort({ expectedAt: 1 }).limit(25).select('number expectedAt vendorSnapshot.name items createdBy branchId').lean();
      if (!orders.length) return [];
      const buyers = await people((c) => can(c, 'purchases.edit') && can(c, 'purchases.view'));
      const live = await activeIds(ctx, orders.map((o) => o.createdBy));
      const week = isoWeek(now);
      return orders.map((o) => {
        const left = o.items.filter((i) => (i.received || 0) < i.qty).length;
        const late = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${o.expectedAt}T00:00:00Z`)) / DAY);
        const maker = live.has(id(o.createdBy)) ? [id(o.createdBy)] : [];
        return {
          key: `late_po:${o._id}:${week}`, link: `/billing?tab=buying&po=${o._id}`, branchId: id(o.branchId), ownerId: id(o.createdBy),
          title: `Late: ${o.number} from ${o.vendorSnapshot?.name || 'the vendor'}`,
          reason: `It was expected on ${shortDate(o.expectedAt)}, ${plural(late, 'day')} ago; ${plural(left, 'line')} not fully received yet.`,
          records: [{ entity: 'PurchaseOrder', id: id(o), label: o.number }], tell: [...new Set([...maker, ...buyers])],
        };
      });
    },
  },

  // ---------------------------------------------------------------- the partner network (portal logins)
  {
    key: 'partner_bill_due',
    label: 'Partner bill due',
    portalLabel: 'Bills due',
    about: 'A bill to a distributor or dealer still unpaid: the partner’s portal logins are told at the number of days before its due date set below, then 7, 3 and 1 days before, on the due date and every week while it is overdue (for a distributor’s bill to its dealer, both sides). Each step is told once per bill. Overdue company invoices also reach your own people through “Overdue payment”.',
    agent: 'finance',
    scan: true,
    settings: { days: FIRST_REMINDER },
    need: (c) => can(c, 'billing.view'),
    link: '/billing?tab=partners',
    portalLink: '/portal/money',
    async find(ctx, s, { now }) {
      const partners = await activePartners(ctx);
      if (!partners.byId.size) return [];
      const until = remindBefore(now, s.days);
      const [invoices, sales] = await Promise.all([
        partners.byCustomer.size ? BillingDoc.find({ tenantId: ctx.tenantId, type: 'invoice', customerId: { $in: [...partners.byCustomer.keys()] }, status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $ne: null, $lt: until } })
          .sort({ dueDate: -1 }).limit(500).select('number dueDate customerId totals.grandTotal amountPaid amountCredited branchId').lean() : [],
        TradeTransfer.find({ tenantId: ctx.tenantId, sellerId: { $ne: null }, state: { $ne: 'cancelled' }, dueDate: { $ne: null, $lt: until } })
          .sort({ dueDate: -1 }).limit(500).select('number dueDate sellerId buyerId totals paid credited').lean(),
      ]);
      // A bill with nothing left to pay, or not yet at the first step, is not reminded; the rest, those still to fall due first (the soonest), then the overdue. The latest due dates are read first (the 500-row limit): old overdue bills must not push the ones about to fall due out.
      const open = [];
      for (const d of invoices) {
        const balance = (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0);
        const p = partners.byCustomer.get(String(d.customerId));
        const ds = dueStage(d.dueDate, now, s.days);
        if (balance > 0 && p && ds) open.push({ d, p, balance, ds, due: d.dueDate, key: `partner_bill:${d._id}:${ds.key}` });
      }
      for (const t of sales) {
        const balance = (t.totals?.grandTotal || 0) - (t.paid || 0) - (t.credited || 0);
        const seller = partners.byId.get(String(t.sellerId));
        const buyer = partners.byId.get(String(t.buyerId));
        const ds = dueStage(t.dueDate, now, s.days);
        if (balance > 0 && seller && buyer && ds) open.push({ t, seller, buyer, balance, ds, due: t.dueDate, key: `partner_sale:${t._id}:${ds.key}` });
      }
      const fresh = (await unhandled(ctx, open.sort(mostPressing))).slice(0, 25);
      const logins = loginsCache(ctx);
      // "Please pay it on or before that day" belongs to a bill still to fall due; an overdue one says only that it was due.
      const pay = (ds) => (ds.stage === 'overdue' ? '' : ' Please pay it on or before that day.');
      const out = [];
      for (const x of fresh) {
        const { balance, ds, key } = x;
        const lead = dueLead(ds.stage);
        const when = dueWhen(ds, dayIst(x.due));
        if (x.d) {
          const { d, p } = x;
          out.push({
            key, link: `/billing/${d._id}`, branchId: id(d.branchId),
            title: `${lead} from ${p.name}: ${inr(balance)} on ${d.number}`,
            reason: `The ${p.kind}’s invoice ${when}. Its portal logins were reminded.`,
            records: [{ entity: 'BillingDoc', id: id(d), label: d.number }], tell: [],
            portal: [{ tell: await logins(p._id), title: `${lead}: ${inr(balance)} on ${d.number}`, body: `Your bill ${d.number} from ${ctx.tenantName} ${when}.${pay(ds)}`, link: '/portal/money' }],
          });
        } else {
          const { t, seller, buyer } = x;
          out.push({
            key, link: '/billing?tab=partners',
            title: `${buyer.name} owes ${seller.name} ${inr(balance)} (${t.number})`,
            reason: `The bill ${when}. Both partners were reminded.`,
            records: [{ entity: 'TradeTransfer', id: id(t), label: t.number }], tell: [],
            portal: [
              { tell: await logins(buyer._id), title: `${lead} to ${seller.name}: ${inr(balance)} on ${t.number}`, body: `Your bill ${t.number} from ${seller.name} ${when}.${pay(ds)}`, link: '/portal/money' },
              { tell: await logins(seller._id), title: `${lead} from ${buyer.name}: ${inr(balance)} on ${t.number}`, body: `Your bill ${t.number} to ${buyer.name} ${when}.`, link: '/portal/money' },
            ],
          });
        }
      }
      return out;
    },
  },
  {
    key: 'partner_low_stock',
    label: 'Low stock at a partner',
    portalLabel: 'Low stock',
    about: 'A distributor or dealer whose free stock of a product is at or below the low-stock level it set: its portal logins are told, and the people who send stock to partners (once a week per partner, again when another product runs low).',
    agent: 'inventory',
    scan: true,
    settings: {},
    need: (c) => can(c, 'billing.view'),
    reads: 'billing.view',
    link: '/billing?tab=partners',
    portalLink: '/portal/stock',
    async find(ctx, _s, { now, people }) {
      const rows = await StockBalance.find({ tenantId: ctx.tenantId, lowAt: { $gt: 0 }, $expr: { $lte: [{ $subtract: ['$onHand', '$reserved'] }, '$lowAt'] } })
        .sort({ partnerId: 1, name: 1 }).limit(300).select('partnerId productId name onHand reserved lowAt').lean();
      if (!rows.length) return [];
      const partners = await activePartners(ctx);
      const by = new Map();
      for (const r of rows) if (partners.byId.has(String(r.partnerId))) by.set(String(r.partnerId), [...(by.get(String(r.partnerId)) || []), r]);
      if (!by.size) return [];
      const senders = await people((c) => can(c, 'billing.create') && can(c, 'billing.view'));
      const logins = loginsCache(ctx);
      const week = isoWeek(now);
      const out = [];
      for (const [pid, list] of by) {
        const p = partners.byId.get(pid);
        const items = list.map((r) => `${r.name || 'Product'}: ${Math.max(0, r.onHand - r.reserved)} free (low at ${r.lowAt})`);
        const what = `${list[0].name || 'a product'}${list.length > 1 ? ` and ${plural(list.length - 1, 'more product')}` : ''}`;
        out.push({
          key: `partner_low:${pid}:${week}:${crypto.createHash('sha256').update(list.map((r) => String(r.productId)).sort().join(',')).digest('hex').slice(0, 12)}`,
          link: '/billing?tab=partners', title: `${p.name} is low on ${what}`, reason: items.slice(0, 6).join('; '),
          records: [{ entity: 'TradePartner', id: pid, label: p.name }], tell: senders,
          portal: [{ tell: await logins(pid), title: `Low stock: ${what}`, body: `${items.slice(0, 6).join('; ')}. Order more from your supplier.`, link: '/portal/stock' }],
        });
      }
      return out.slice(0, 25);
    },
  },
  {
    key: 'warranty_grace_ending',
    label: 'Unsold stock: warranty about to start',
    portalLabel: 'Warranty about to start',
    about: 'Units in a dealer’s stock whose grace period ends within the days set: the warranty then starts unsold (Option A, or the months after the dealer’s purchase under the 4-month rule), so the dealer’s portal logins are told to sell them first (once a week per dealer).',
    agent: 'service',
    scan: true,
    settings: { days: { label: 'Days before the grace period ends', def: 15, min: 1, max: 60 } },
    need: (c) => can(c, 'warranty.view'),
    link: '/billing?tab=partners&view=serials',
    portalLink: '/portal/warranty',
    async find(ctx, s, { now }) {
      const units = await SerialUnit.find({ tenantId: ctx.tenantId, status: 'in_stock', 'warranty.startRule': { $in: ['sale_or_grace', 'dealer_purchase'] }, 'warranty.startedAt': null, 'warranty.graceEndsAt': { $gt: now, $lte: new Date(+now + s.days * DAY) } })
        .sort({ 'warranty.graceEndsAt': 1 }).limit(500).select('serial name ownerId warranty.graceEndsAt warranty.startRule').lean();
      if (!units.length) return [];
      const partners = await activePartners(ctx);
      const by = new Map();
      for (const u of units) if (partners.byId.has(String(u.ownerId))) by.set(String(u.ownerId), [...(by.get(String(u.ownerId)) || []), u]);
      const logins = loginsCache(ctx);
      const week = isoWeek(now);
      const out = [];
      for (const [pid, list] of by) {
        const p = partners.byId.get(pid);
        const first = list[0].warranty.graceEndsAt;
        const items = list.slice(0, 5).map((u) => `${u.serial} (${u.name || 'unit'}) on ${shortDate(u.warranty.graceEndsAt)}`).join(', ');
        out.push({
          key: `grace:${pid}:${week}`, link: '/billing?tab=partners&view=serials',
          title: `${p.name}: warranty starts unsold on ${plural(list.length, 'unit')} from ${shortDate(first)}`,
          reason: `${items}${list.length > 5 ? ` and ${list.length - 5} more` : ''}. The dealer was reminded.`,
          records: [{ entity: 'TradePartner', id: pid, label: p.name }], tell: [],
          portal: [{
            tell: await logins(pid), title: `Warranty starts on ${plural(list.length, 'unsold unit')} from ${shortDate(first)}`,
            body: `${items}${list.length > 5 ? ` and ${list.length - 5} more` : ''}. ${list.every((u) => u.warranty.startRule === 'dealer_purchase') ? 'Their warranty runs from that day, sold or not, so sell them soon.' : 'Sell them before then; otherwise their warranty runs from that day.'}`, link: '/portal/warranty',
          }],
        });
      }
      return out.slice(0, 25);
    },
  },
  {
    key: 'claim_delayed',
    label: 'Warranty claim waiting',
    portalLabel: 'Claims waiting',
    about: 'A dealer’s warranty claim not moved on for the days set: whoever has it to decide is told, the people of the warranty desk or the distributor’s portal logins (once a week per claim).',
    agent: 'service',
    scan: true,
    settings: { days: { label: 'Days without progress', def: 7, min: 1, max: 60 } },
    need: (c) => can(c, 'warranty.view'),
    reads: 'warranty.view',
    link: '/billing?tab=partners&view=claims',
    portalLink: '/portal/warranty?tab=claims',
    async find(ctx, s, { now, people }) {
      const claims = await WarrantyClaim.find({ tenantId: ctx.tenantId, state: { $in: ['raised', 'forwarded', 'accepted'] }, updatedAt: { $lte: new Date(+now - s.days * DAY) } })
        .sort({ updatedAt: 1 }).limit(25).select('number serial name state withId partnerId updatedAt').lean();
      if (!claims.length) return [];
      const partners = await activePartners(ctx);
      const desk = await people((c) => can(c, 'warranty.edit'));
      const logins = loginsCache(ctx);
      const week = isoWeek(now);
      const out = [];
      for (const c of claims) {
        const raiser = partners.byId.get(String(c.partnerId))?.name || 'a partner';
        const days = Math.floor((now - c.updatedAt) / DAY);
        const what = `${c.name || 'Unit'} · ${c.serial}`;
        const base = { key: `claim_delayed:${c._id}:${week}`, link: '/billing?tab=partners&view=claims', records: [{ entity: 'WarrantyClaim', id: id(c), label: c.number }] };
        if (!c.withId) {
          out.push({
            ...base, title: `Claim ${c.number} from ${raiser}: ${plural(days, 'day')} without progress`,
            reason: `${what}. ${c.state === 'accepted' ? 'It is with the warranty desk; close it when the unit is repaired or replaced.' : 'Accept it into the warranty desk or reject it.'}`, tell: desk,
          });
        } else if (partners.byId.has(String(c.withId))) {
          out.push({
            ...base, title: `Claim ${c.number} from ${raiser} waits on ${partners.byId.get(String(c.withId)).name}`, reason: `${what}: ${plural(days, 'day')} without a decision. The distributor was reminded.`, tell: [],
            portal: [{ tell: await logins(c.withId), title: `Claim ${c.number} from ${raiser} is waiting`, body: `${what}: ${plural(days, 'day')} without a decision. Pass it to ${ctx.tenantName} or reject it.`, link: '/portal/warranty?tab=claims' }],
          });
        }
      }
      return out;
    },
  },
];

/** Active distributors and dealers, by id and by their customer record. */
async function activePartners(ctx) {
  const list = await TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: ['distributor', 'dealer'] }, status: 'active' }).select('name kind customerId').lean();
  return { byId: new Map(list.map((p) => [String(p._id), p])), byCustomer: new Map(list.filter((p) => p.customerId).map((p) => [String(p.customerId), p])) };
}

/** A partner's active portal logins, looked up once per run. */
function loginsCache(ctx) {
  const m = new Map();
  return async (pid) => {
    const k = String(pid);
    if (!m.has(k)) m.set(k, (await loginIds(ctx.tenantId, { _id: pid })).map(String));
    return m.get(k);
  };
}

const byKey = new Map(RULES.map((r) => [r.key, r]));
export const ruleByKey = (k) => byKey.get(k);

/** The rule's numbers: what the company set, within the limits, else the defaults. */
export function settingsOf(rule, saved = {}) {
  return Object.fromEntries(Object.entries(rule.settings).map(([k, d]) => {
    const v = Number(saved?.[k]);
    return [k, Number.isInteger(v) && v >= d.min && v <= d.max ? v : d.def];
  }));
}

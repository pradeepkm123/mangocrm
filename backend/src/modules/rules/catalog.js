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
import { Objective } from '../objectives/models.js';
import { progressOf } from '../objectives/measure.js';
import { draftPlan, manages } from '../objectives/service.js';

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
 *   find(ctx, s, { event, now, today, people })  → findings, read as the person who switched it on
 *
 * A finding: { key, title, reason, link, records, tell: [userIds], branchId?, act?, quietIfDone? }.
 * `act` is one item for the skill; the items of one run go to the skill together (one approval).
 * `quietIfDone`: the action itself tells the people, so they are not told twice.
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
        key: `new_enquiry:late:${l._id}`, title: `Not contacted yet: ${leadLabel(l)}`, link: `/leads/${l._id}`, branchId: id(l.branchId),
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
          key: `silent:${l._id}:${l.updatedAt.getTime()}`, title: `No contact for ${days} days: ${leadLabel(l)}`, link: `/leads/${l._id}`, branchId: id(l.branchId),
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
    key: 'overdue_payment',
    label: 'Overdue payment',
    about: 'An invoice unpaid for the days set after its due date gets a collection to-do for the person who made it, and the people who record payments are told (once a week per invoice).',
    agent: 'finance',
    scan: true,
    acts: 'tasks.followup',
    settings: { days: { label: 'Days past the due date', def: 7, min: 1, max: 90 } },
    need: (c) => can(c, 'billing.view'),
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
          key: `overdue:${d._id}:${week}`, title: `Collect ${inr(balance)}: ${d.number} (${who})`, link: `/billing/${d._id}`, branchId: id(d.branchId),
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
];

const byKey = new Map(RULES.map((r) => [r.key, r]));
export const ruleByKey = (k) => byKey.get(k);

/** The rule's numbers: what the company set, within the limits, else the defaults. */
export function settingsOf(rule, saved = {}) {
  return Object.fromEntries(Object.entries(rule.settings).map(([k, d]) => {
    const v = Number(saved?.[k]);
    return [k, Number.isInteger(v) && v >= d.min && v <= d.max ? v : d.def];
  }));
}

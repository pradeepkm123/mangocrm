import crypto from 'node:crypto';
import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { BillingDoc, Lead, User } from '../../models/index.js';
import { Branch } from '../branches/index.js';
import { can, scopeFilter, assertId } from '../../middleware/auth.js';
import { OPEN_LEAD_STAGES } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { localDate, assertTenantUser } from '../../services/helpers.js';
import { emitToTenant } from '../../realtime/socket.js';
import { inr, shortDate } from '../assist/agents/common.js';
import { fileRequest } from '../assist/approvals.js';
import { skillById } from '../assist/skills.js';
import { Objective, MEASURES, MONEY } from './models.js';
import { progressOf } from './measure.js';

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.day('Use a date');

/** Who sets objectives: the people who manage settings or users. */
export const manages = (ctx) => can(ctx, 'settings.manage') || can(ctx, 'users.manage');
/** Who sees every objective (else: the company's, their branch's and their own). */
const seesAll = (ctx) => manages(ctx) || can(ctx, 'reports.view');

const base = z.object({
  title: z.string().trim().min(2).max(160),
  measure: z.enum(MEASURES),
  from: ymd,
  to: ymd,
  // Rupees for sales and collections (stored as paise), a count otherwise.
  target: z.coerce.number().positive().max(1e10),
  scope: z.enum(['company', 'branch', 'person']).default('company'),
  branchId: id.optional().nullable(),
  userId: id.optional().nullable(),
  unit: z.string().trim().max(30).optional(),
  note: z.string().trim().max(1000).optional(),
});
export const S = {
  create: base.refine((v) => v.to >= v.from, { message: 'The end is before the start', path: ['to'] })
    .refine((v) => v.scope !== 'branch' || v.branchId, { message: 'Pick the branch', path: ['branchId'] })
    .refine((v) => v.scope !== 'person' || v.userId, { message: 'Pick the person', path: ['userId'] }),
  update: base.partial().extend({ manual: z.coerce.number().min(0).max(1e10).optional(), status: z.enum(['active', 'closed']).optional() }),
  list: z.object({ status: z.enum(['active', 'closed', 'all']).optional() }),
  idParam: z.object({ id }),
};

const paise = (measure, v) => (MONEY.has(measure) ? Math.round(v * 100) : Math.round(v));
const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'objectives' });
const push = (o, ctx, what) => { o.history.push({ at: new Date(), by: ctx.userId, byName: ctx.userName, what }); if (o.history.length > 50) o.history.splice(0, o.history.length - 50); };

/** Who sees the company's and branches' money figures (sales, collections). */
const seesMoney = (ctx) => can(ctx, 'billing.view') || can(ctx, 'reports.view');

function visible(ctx) {
  if (seesAll(ctx)) return {};
  // Without the right to see bills, the company's and branch's sales and collections stay hidden; a
  // person's own target is always theirs to see.
  const shared = seesMoney(ctx) ? {} : { measure: { $nin: [...MONEY] } };
  return { $or: [{ scope: 'company', ...shared }, ...(ctx.homeBranchId ? [{ scope: 'branch', branchId: ctx.homeBranchId, ...shared }] : []), { scope: 'person', userId: ctx.userId }] };
}

async function checkScope(ctx, v) {
  if (v.scope === 'branch') {
    const b = await Branch.findOne({ tenantId: ctx.tenantId, _id: assertId(v.branchId) }).select('name').lean();
    if (!b) throw ApiError.badRequest('Branch not found');
    return { branchId: b._id, userId: null, userName: undefined };
  }
  if (v.scope === 'person') {
    const u = await assertTenantUser(ctx, v.userId, 'Person');
    return { userId: u._id, userName: u.name, branchId: null };
  }
  return { branchId: null, userId: null, userName: undefined };
}

export async function view(ctx, o, today) {
  const d = o.toObject ? o.toObject() : o;
  const progress = await progressOf(d, today);
  const branch = d.branchId ? await Branch.findOne({ tenantId: ctx.tenantId, _id: d.branchId }).select('name').lean() : null;
  return {
    id: String(d._id), title: d.title, measure: d.measure, from: d.from, to: d.to, target: d.target, scope: d.scope,
    branchId: d.branchId ? String(d.branchId) : null, branchName: branch?.name || null, userId: d.userId ? String(d.userId) : null, userName: d.userName || null,
    unit: d.unit || null, note: d.note || null, status: d.status, createdByName: d.createdByName || null, createdAt: d.createdAt,
    history: (d.history || []).slice(-10).reverse(), progress,
    canEdit: manages(ctx), canPlan: d.measure !== 'custom' && d.status === 'active' && can(ctx, 'tasks.assign'),
  };
}

export async function list(ctx, q = {}) {
  const status = q.status === 'all' ? {} : { status: q.status || 'active' };
  const docs = await Objective.find({ tenantId: ctx.tenantId, ...status, ...visible(ctx) }).sort({ status: 1, to: -1 }).limit(100);
  const today = localDate();
  return Promise.all(docs.map((o) => view(ctx, o, today)));
}

async function load(ctx, oid) {
  const o = await Objective.findOne({ tenantId: ctx.tenantId, _id: assertId(oid), ...visible(ctx) });
  if (!o) throw ApiError.notFound('Objective not found');
  return o;
}

export const get = async (ctx, oid) => view(ctx, await load(ctx, oid));

export async function create(ctx, input) {
  if (!manages(ctx)) throw ApiError.forbidden('Only people who manage settings or users set objectives');
  const where = await checkScope(ctx, input);
  const o = new Objective({
    tenantId: ctx.tenantId, title: input.title, measure: input.measure, from: input.from, to: input.to, target: paise(input.measure, input.target),
    scope: input.scope, ...where, unit: input.unit, note: input.note, createdBy: ctx.userId, createdByName: ctx.userName,
  });
  push(o, ctx, 'Set the objective');
  await o.save();
  await audit(ctx, 'objective.create', { entity: 'Objective', entityId: o._id, summary: `Set the objective “${o.title}”` });
  changed(ctx.tenantId);
  return view(ctx, o);
}

export async function update(ctx, oid, input) {
  const o = await load(ctx, oid);
  if (!manages(ctx)) throw ApiError.forbidden('Only people who manage settings or users change objectives');
  const what = [];
  if (input.measure && input.measure !== o.measure) throw ApiError.badRequest('What an objective counts cannot change; set a new one');
  for (const k of ['title', 'from', 'to', 'unit', 'note']) if (input[k] !== undefined && input[k] !== o[k]) { o[k] = input[k]; what.push(k === 'from' || k === 'to' ? 'period' : k); }
  if (o.to < o.from) throw ApiError.badRequest('The end is before the start');
  if (input.target !== undefined) { const t = paise(o.measure, input.target); if (t !== o.target) { what.push(`target ${MONEY.has(o.measure) ? inr(o.target) : o.target} → ${MONEY.has(o.measure) ? inr(t) : t}`); o.target = t; } }
  if (input.scope) Object.assign(o, { scope: input.scope, ...(await checkScope(ctx, { ...input, scope: input.scope })) });
  if (input.manual !== undefined) {
    if (o.measure !== 'custom') throw ApiError.badRequest('Progress of this objective comes from the records; it is not typed');
    if (input.manual !== o.manual) { what.push(`progress ${o.manual} → ${input.manual}`); o.manual = input.manual; }
  }
  if (input.status && input.status !== o.status) { o.status = input.status; what.push(input.status === 'closed' ? 'closed' : 'reopened'); }
  if (what.length) push(o, ctx, `Changed: ${[...new Set(what)].join(', ')}`);
  await o.save();
  await audit(ctx, 'objective.update', { entity: 'Objective', entityId: o._id, summary: `Changed the objective “${o.title}”` });
  changed(ctx.tenantId);
  return view(ctx, o);
}

export async function remove(ctx, oid) {
  const o = await load(ctx, oid);
  if (!manages(ctx)) throw ApiError.forbidden('Only people who manage settings or users remove objectives');
  o.deletedAt = new Date();
  o.deletedBy = ctx.userId;
  await o.save();
  await audit(ctx, 'objective.delete', { entity: 'Objective', entityId: o._id, summary: `Removed the objective “${o.title}”` });
  changed(ctx.tenantId);
}

// ------------------------------------------------------------------------------------------------
// Planning: what to do for the rest of the period, as proposed to-dos

const MAX_TODOS = 8;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const leadName = (l) => [l.firstName, l.lastName].filter(Boolean).join(' ');

/**
 * Drafts to-dos for an objective from the records the planner may see: the largest open quotations
 * and the most valuable open enquiries for sales and won enquiries, the largest unpaid invoices for
 * collections, early enquiries for new customers. Each to-do goes to the person who owns the record
 * (else the objective's person, else the planner) and is due before the period ends. Nothing is
 * created here: the plan goes to the approval queue.
 */
export async function draftPlan(ctx, o, today = localDate()) {
  if (o.measure === 'custom') throw ApiError.badRequest('Mango plans sales, collections, won enquiries and new customers; a custom objective is planned by hand');
  if (today > o.to) throw ApiError.conflict('This objective’s period is over');
  const tenantId = ctx.tenantId;
  const branch = o.scope === 'branch' && o.branchId ? { branchId: o.branchId } : {};
  const person = o.scope === 'person' && o.userId ? o.userId : null;
  const rows = [];
  const docs = can(ctx, 'billing.view');
  const leads = can(ctx, 'leads.view');
  if ((o.measure === 'sales' || o.measure === 'won_leads') && docs) {
    const qs = await BillingDoc.find({ tenantId, ...branch, type: 'quotation', status: { $in: ['Draft', 'Sent', 'Issued', 'Approved'] }, date: { $gte: new Date(Date.now() - 90 * 864e5) }, ...(person ? { createdBy: person } : {}) })
      .sort({ 'totals.grandTotal': -1 }).limit(MAX_TODOS).populate('customerId', 'name').select('number customerId totals createdBy date').lean();
    for (const q of qs) rows.push({ title: `Follow up quotation ${q.number} with ${q.customerId?.name || 'the customer'} (${inr(q.totals?.grandTotal || 0)})`, owner: q.createdBy, type: 'Follow-up', related: q.customerId?._id ? { kind: 'customer', id: String(q.customerId._id) } : null, value: q.totals?.grandTotal || 0, why: `Open quotation from ${shortDate(q.date)}` });
  }
  if ((o.measure === 'sales' || o.measure === 'won_leads' || o.measure === 'new_customers') && leads) {
    const stages = o.measure === 'new_customers' ? OPEN_LEAD_STAGES.slice(0, 3) : ['Site Visit', 'Quotation', 'Negotiation'];
    const ls = await Lead.find({ tenantId, ...branch, ...scopeFilter(ctx, ['assigneeId', 'ownerId']), stage: { $in: stages }, ...(person ? { $and: [{ $or: [{ ownerId: person }, { assigneeId: person }] }] } : {}) })
      .sort({ value: -1, score: -1 }).limit(MAX_TODOS).select('leadNo firstName lastName interest value stage ownerId assigneeId').lean();
    for (const l of ls) rows.push({ title: `Call ${leadName(l)} (Lead #${l.leadNo}) about ${l.interest || 'their enquiry'}${l.value ? ` (${inr(l.value)})` : ''}`, owner: l.assigneeId || l.ownerId, type: 'Call', related: { kind: 'lead', id: String(l._id) }, value: l.value || 0, why: `${l.stage}` });
  }
  if (o.measure === 'collections' && docs) {
    const inv = await BillingDoc.find({ tenantId, ...branch, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, ...(person ? { createdBy: person } : {}) })
      .sort({ dueDate: 1, 'totals.grandTotal': -1 }).limit(MAX_TODOS * 2).populate('customerId', 'name').select('number customerId totals amountPaid amountCredited dueDate createdBy').lean();
    for (const i of inv) {
      const due = Math.max(0, (i.totals?.grandTotal || 0) - (i.amountPaid || 0) - (i.amountCredited || 0));
      if (!due) continue;
      rows.push({ title: `Collect ${inr(due)} from ${i.customerId?.name || 'the customer'} (invoice ${i.number})`, owner: i.createdBy, type: 'Call', related: i.customerId?._id ? { kind: 'customer', id: String(i.customerId._id) } : null, value: due, why: i.dueDate ? `Due ${shortDate(i.dueDate)}` : 'Unpaid' });
    }
  }
  if (!rows.length) return [];
  rows.sort((a, b) => b.value - a.value);
  const pick = rows.slice(0, MAX_TODOS);
  // Owners who can still take to-dos; else the objective's person; else the planner.
  const owners = await User.find({ tenantId, _id: { $in: [...pick.map((r) => r.owner), person].filter(Boolean) }, status: 'active' }).select('name').lean();
  const named = new Map(owners.map((u) => [String(u._id), u.name]));
  const fallback = person && named.has(String(person)) ? String(person) : String(ctx.userId);
  if (!named.has(fallback)) named.set(fallback, fallback === String(ctx.userId) ? ctx.userName : o.userName);
  const first = today < o.from ? o.from : today;
  return pick.map((r, i) => {
    const who = r.owner && named.has(String(r.owner)) ? String(r.owner) : fallback;
    const date = [addDays(first, 1 + Math.floor(i / 2)), o.to].sort()[0];
    return { title: r.title.slice(0, 300), date: date < first ? first : date, assigneeId: who, assigneeName: named.get(who), type: r.type, related: r.related, why: r.why };
  });
}

/** The objective's plan, as a proposal in the approval queue (Mango drafts it; a person approves). */
export async function proposePlan(ctx, oid) {
  if (!can(ctx, 'tasks.assign') || !can(ctx, 'tasks.create')) throw ApiError.forbidden('Planning gives out to-dos; you cannot give to-dos to others');
  const o = await load(ctx, oid);
  if (o.status !== 'active') throw ApiError.conflict('This objective is closed');
  const todos = await draftPlan(ctx, o);
  if (!todos.length) throw ApiError.conflict('Nothing open to plan from: no open quotations, enquiries or unpaid invoices you can see for this objective');
  const p = await progressOf(o.toObject());
  const skill = skillById('objective.plan');
  const args = skill.args.parse({ items: [{ objectiveId: String(o._id), todos: todos.map(({ assigneeName: _n, ...t }) => t) }] });
  const proposal = await skill.propose(ctx, args, 'en');
  const key = `plan:${o._id}:${crypto.createHash('sha1').update(JSON.stringify(args)).digest('hex').slice(0, 16)}`;
  const { request, created } = await fileRequest(ctx, {
    skill, args, proposal, source: 'agent', key,
    reason: `${o.title}: ${p.pct}% done with ${p.timePct}% of the period gone; ${p.money ? inr(p.remaining) : p.remaining} still to do in ${p.daysLeft} days. Asked by ${ctx.userName}.`,
  });
  return { approvalId: String(request._id), created, todos };
}

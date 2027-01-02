import { nextSeq } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit } from '../../services/audit.service.js';
import { assertFiles, linkFiles } from '../../services/files.service.js';
import { toCsv } from '../../services/helpers.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { today, ymdIST, fmtWhen, peopleNamed } from './common.js';
import { openConfidentialFile } from './confidential.js';
import { Grievance } from './grievance-models.js';
import {
  CATEGORIES, CONCERNS_OPTIONS, PRIORITIES, PRIORITY_RANK, STATUSES, STATUS_KEYS, LIMITS, FILE_MIME, FILE_PURPOSE, KIND_LABEL,
  EMPLOYEE_CAN_REPLY, OFFICER_CAN_REPLY, REOPENABLE, RESOLVABLE, CLOSABLE, STATUS_SETTABLE, ROUTE_FOR, categoryOf, statusLabel,
} from './grievance-catalog.js';
import {
  viewerOf, escalationUserId, officerMaySee, mayAssign, findVisible, visibleFilter, viewerById, officerViewers, assertMove, auditFirst, anonymous,
} from './grievance-access.js';
import { tellOfficers, tellNew, tellEmployee, tellAssignee, refresh } from './grievance-notify.js';
import { shapeMine, shapeMineList, shapeList, shapeOfficer, CSV_COLUMNS } from './grievance-shape.js';

/**
 * Feedback, complaints and grievances (docs/HRMS_PLAN.md H2). Two sides that never mix (grievance-access.js):
 *  - the EMPLOYEE (hrms.self) sends a ticket and follows only their own: reads it, answers a clarification,
 *    acknowledges the answer, asks to reopen it;
 *  - an OFFICER (hrms.manage: HR and the Super Admin) works the tickets the visibility rule lets them see.
 * Every status change goes through one table (TRANSITIONS) and one atomic update that names the status it
 * expects, so two people pressing at once cannot both move the same ticket. Nothing writes ticket text to the
 * audit log or into a notification.
 */

const now = () => new Date();
const step = (from, to, by, userId, reason = null) => ({ at: now(), from, to, by, userId, reason });

// ---------- One atomic write ----------

/**
 * Applies `set` and `push` to the ticket only if it is still in `status` (and, for a message, still has room):
 * answers the new ticket, or says why not (404 gone, 409 changed by someone else or full).
 */
async function write(ctx, t, { status = t.status, set = {}, push = {}, extra = {}, unset }) {
  const filter = { tenantId: ctx.tenantId, _id: t._id, status, ...extra };
  if (push.thread) filter[`thread.${LIMITS.messages - 1}`] = { $exists: false };
  const update = { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(push).length ? { $push: push } : {}), ...(unset ? { $unset: unset } : {}) };
  const doc = await Grievance.findOneAndUpdate(filter, update, { returnDocument: 'after' });
  if (doc) return doc;
  const current = await Grievance.findOne({ tenantId: ctx.tenantId, _id: t._id });
  if (!current) throw ApiError.notFound('Ticket not found');
  if (current.status !== status) throw ApiError.conflict('This ticket was just changed by someone else: open it again');
  if (push.thread && (current.thread || []).length >= LIMITS.messages) throw ApiError.conflict('This ticket has reached its limit of messages');
  throw ApiError.conflict('This ticket was just changed: open it again');
}

const message = (ctx, by, text, extra = {}) => ({ authorId: ctx.userId, by, kind: 'reply', text, at: now(), ...extra });

// =====================================================================================================
// The employee
// =====================================================================================================

async function mine(ctx, id) {
  const t = await Grievance.findOne({ tenantId: ctx.tenantId, _id: assertId(id), submittedBy: ctx.userId });
  if (!t) throw ApiError.notFound('Ticket not found');
  return t;
}

async function checkFiles(ctx, ids) {
  const wanted = [...new Set((ids || []).map(String))];
  if (wanted.length > LIMITS.files) throw ApiError.badRequest(`Attach up to ${LIMITS.files} files`);
  const loaded = await assertFiles(ctx, wanted, { purpose: FILE_PURPOSE });
  for (const f of loaded) {
    if (!FILE_MIME.test(f.mime)) throw ApiError.badRequest(`${f.name} is not a picture, a PDF, a text file or a Word file`);
    if (f.ref?.id) throw ApiError.badRequest(`${f.name} is already attached to something else: upload it again`);
  }
  return wanted;
}

/** One of the person's hourly tickets, counted atomically: ten at once still let only ten through. */
async function takeSlot(ctx) {
  const bucket = Math.floor(Date.now() / LIMITS.windowMs);
  const n = await nextSeq(ctx.tenantId, `grievance-rate:${ctx.userId}:${bucket}`);
  if (n > LIMITS.submitsPerHour) {
    const nextAt = new Date((bucket + 1) * LIMITS.windowMs);
    throw new ApiError(429, 'TOO_MANY', `You have already sent ${LIMITS.submitsPerHour} tickets this hour. Please try again after ${fmtWhen(nextAt)}.`, { nextAt: nextAt.toISOString(), limit: LIMITS.submitsPerHour });
  }
}

/** What the form offers and how much it takes: sent with the person's own list. */
const formOptions = () => ({
  categories: CATEGORIES.map((c) => ({ key: c.key, label: c.label, kind: c.kind, confidential: c.sensitive })),
  concerns: CONCERNS_OPTIONS,
  limits: { subject: LIMITS.subject, description: LIMITS.description, files: LIMITS.files, message: LIMITS.message, reopenReason: LIMITS.reopenReason, perHour: LIMITS.submitsPerHour },
  statuses: STATUSES.map((s) => ({ key: s.key, label: s.employeeLabel })),
});

export async function myList(ctx, { status, page, limit }) {
  const filter = { tenantId: ctx.tenantId, submittedBy: ctx.userId, ...(status ? { status } : {}) };
  const paging = parsePaging({ page, limit });
  const [items, total, open] = await Promise.all([
    Grievance.find(filter).sort({ lastActivityAt: -1 }).skip(paging.skip).limit(paging.limit),
    Grievance.countDocuments(filter),
    Grievance.countDocuments({ tenantId: ctx.tenantId, submittedBy: ctx.userId, status: { $ne: 'closed' } }),
  ]);
  return { data: { items: items.map(shapeMineList), counts: { open }, ...formOptions() }, meta: pageMeta(total, paging) };
}

export async function myGet(ctx, id) {
  return shapeMine(ctx, await mine(ctx, id));
}

/** Sends a ticket. `sample` marks the demo company's rows. The officers who may see it are told, nobody else. */
export async function submit(ctx, input, { sample = false } = {}) {
  const category = categoryOf(input.category);
  const concerns = input.concerns || 'none';
  const fileIds = await checkFiles(ctx, input.fileIds);
  await takeSlot(ctx);
  const at = now();
  const year = Number(ymdIST(at).slice(0, 4));
  const seq = await nextSeq(ctx.tenantId, `grievance:${year}`);
  const t = await Grievance.create({
    tenantId: ctx.tenantId, ticketId: `GRV-${year}-${String(seq).padStart(4, '0')}`, year, seq,
    submittedBy: ctx.userId, kind: category.kind, category: category.key, subject: input.subject, description: input.description,
    fileIds, concerns, sensitive: category.sensitive || concerns !== 'none',
    status: 'submitted', timeline: [step(null, 'submitted', 'employee', ctx.userId)], lastActivityAt: at, sample,
  });
  await linkFiles(ctx, fileIds, { kind: 'Grievance', id: t._id });
  await audit(anonymous(ctx), 'hrms.grievance.submit', { entity: 'Grievance', entityId: t._id, summary: `Ticket ${t.ticketId} was submitted` });
  await tellNew(ctx, t);
  await refresh(ctx, t);
  return shapeMine(ctx, t);
}

const REPLY_REFUSED = {
  resolved: 'This ticket has been resolved: acknowledge the answer, or ask to reopen it',
  reopen_requested: 'Your request to reopen this ticket is waiting for HR: you can add to it once it is decided',
  acknowledged: 'This ticket is closed: ask to reopen it if it is not settled',
  closed: 'This ticket is closed: ask to reopen it if it is not settled',
};

/** The employee answers a clarification, or adds to the ticket. Answering one moves it back to review. */
export async function myReply(ctx, id, { text }) {
  const t = await mine(ctx, id);
  if (!EMPLOYEE_CAN_REPLY.includes(t.status)) throw ApiError.conflict(REPLY_REFUSED[t.status] || 'This ticket takes no reply now');
  const to = t.status === 'waiting_employee' ? 'in_review' : t.status;
  if (to !== t.status) assertMove(t.status, to);
  const at = now();
  const doc = await write(ctx, t, {
    set: { lastActivityAt: at, ...(to !== t.status ? { status: to } : {}) },
    push: { thread: message(ctx, 'employee', text), ...(to !== t.status ? { timeline: step(t.status, to, 'employee', ctx.userId) } : {}) },
  });
  await audit(anonymous(ctx), 'hrms.grievance.reply', { entity: 'Grievance', entityId: doc._id, summary: `The employee replied on ticket ${doc.ticketId}` });
  await tellOfficers(ctx, doc, { type: 'hrms.grievance.activity', headline: `The employee replied on ${doc.ticketId}` });
  await refresh(ctx, doc);
  return shapeMine(ctx, doc);
}

/** The employee accepts the resolution: the ticket is acknowledged and closed in one move (both steps are kept). */
export async function myAcknowledge(ctx, id) {
  const t = await mine(ctx, id);
  if (t.status !== 'resolved') throw ApiError.conflict('Only a resolved ticket can be acknowledged');
  assertMove('resolved', 'acknowledged');
  assertMove('acknowledged', 'closed');
  const at = now();
  const doc = await write(ctx, t, {
    set: { status: 'closed', acknowledgedAt: at, closedAt: at, lastActivityAt: at },
    push: { timeline: { $each: [step('resolved', 'acknowledged', 'employee', ctx.userId), step('acknowledged', 'closed', 'employee', ctx.userId)] } },
  });
  await audit(anonymous(ctx), 'hrms.grievance.acknowledge', { entity: 'Grievance', entityId: doc._id, summary: `The resolution of ticket ${doc.ticketId} was acknowledged and the ticket closed` });
  await tellOfficers(ctx, doc, { type: 'hrms.grievance.activity', headline: `${doc.ticketId} was acknowledged and closed` });
  await refresh(ctx, doc);
  return shapeMine(ctx, doc);
}

/** The employee proposes reopening a resolved or closed ticket, with a reason. One request is open at a time. */
export async function myReopenRequest(ctx, id, { reason }) {
  const t = await mine(ctx, id);
  if (!REOPENABLE.includes(t.status)) throw ApiError.conflict(t.status === 'reopen_requested' ? 'You have already asked to reopen this ticket' : 'Only a resolved or closed ticket can be reopened');
  if ((t.reopenRequests || []).some((r) => r.status === 'pending')) throw ApiError.conflict('You have already asked to reopen this ticket');
  if ((t.reopenRequests || []).length >= LIMITS.reopenRequests) throw ApiError.conflict(`A ticket can be asked to reopen ${LIMITS.reopenRequests} times`);
  assertMove(t.status, 'reopen_requested');
  const at = now();
  const doc = await write(ctx, t, {
    extra: { 'reopenRequests.status': { $ne: 'pending' } },
    set: { status: 'reopen_requested', lastActivityAt: at },
    push: { reopenRequests: { reason, at, from: t.status, status: 'pending' }, timeline: step(t.status, 'reopen_requested', 'employee', ctx.userId, reason) },
  });
  await audit(anonymous(ctx), 'hrms.grievance.reopen.request', { entity: 'Grievance', entityId: doc._id, summary: `Reopening of ticket ${doc.ticketId} was asked for` });
  await tellOfficers(ctx, doc, { type: 'hrms.grievance.activity', headline: `Reopening of ${doc.ticketId} was asked for` });
  await refresh(ctx, doc);
  return shapeMine(ctx, doc);
}

/** The employee opens an attachment of their own ticket: through the audited opener, a link for five minutes. */
export async function myOpenFile(ctx, id, fileId) {
  const t = await mine(ctx, id);
  if (!(t.fileIds || []).some((f) => String(f) === String(fileId))) throw ApiError.notFound('File not found');
  return openConfidentialFile(anonymous(ctx), fileId, { entity: 'Grievance', entityId: t._id, summary: `An attachment of ticket ${t.ticketId} was opened by its sender`, action: 'hrms.grievance.file', perm: 'hrms.self' });
}

// =====================================================================================================
// HR and the Super Admin
// =====================================================================================================

/** The visibility rule, then the caller's own filters. `conds` are ANDed so the rule's $or never meets another. */
async function scoped(ctx, conds = []) {
  const { tenantId, ...rule } = await visibleFilter(ctx);
  return { tenantId, $and: [rule, ...conds] };
}

function listConds(ctx, { status, category, priority, kind, assignedTo, q }) {
  const conds = [];
  if (status) conds.push({ status });
  if (category) conds.push({ category });
  if (priority) conds.push({ priority });
  if (kind) conds.push({ kind });
  if (assignedTo === 'me') conds.push({ assignedTo: ctx.userId });
  else if (assignedTo === 'none') conds.push({ assignedTo: null });
  else if (assignedTo) conds.push({ assignedTo });
  // Words match the ticket id, and the subject only of an ordinary ticket: a sensitive ticket's subject is not shown in lists, so it must not be searchable either.
  if (q) conds.push({ $or: [{ ticketId: { $regex: escapeRegex(q), $options: 'i' } }, { sensitive: false, subject: { $regex: escapeRegex(q), $options: 'i' } }] });
  return conds;
}

const SORTS = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, activity: { lastActivityAt: -1 }, priority: { priorityRank: -1, createdAt: -1 } };

/** What the caller may see, counted: the same rule as the list, so a number never gives a hidden ticket away. */
export async function counts(ctx) {
  const rule = await scoped(ctx);
  const withRule = (extra) => ({ ...rule, $and: [...rule.$and, extra] });
  const [byStatus, unassigned, mineAssigned, urgent] = await Promise.all([
    Promise.all(STATUS_KEYS.map(async (s) => [s, await Grievance.countDocuments(withRule({ status: s }))])),
    Grievance.countDocuments(withRule({ assignedTo: null, status: { $ne: 'closed' } })),
    Grievance.countDocuments(withRule({ assignedTo: ctx.userId, status: { $ne: 'closed' } })),
    Grievance.countDocuments(withRule({ priority: 'urgent', status: { $ne: 'closed' } })),
  ]);
  const by = Object.fromEntries(byStatus);
  const total = Object.values(by).reduce((a, b) => a + b, 0);
  return { total, open: total - by.closed, unassigned, assignedToMe: mineAssigned, urgent, reopenRequests: by.reopen_requested, byStatus: by };
}

export async function list(ctx, query) {
  const filter = await scoped(ctx, listConds(ctx, query));
  const paging = parsePaging({ page: query.page, limit: query.limit });
  const [items, total, summary] = await Promise.all([
    Grievance.find(filter).sort(SORTS[query.sort || 'newest']).skip(paging.skip).limit(paging.limit),
    Grievance.countDocuments(filter),
    counts(ctx),
  ]);
  return {
    data: {
      items: await shapeList(ctx, items), counts: summary,
      categories: CATEGORIES.map((c) => ({ key: c.key, label: c.label, kind: c.kind, confidential: c.sensitive })),
      priorities: PRIORITIES, statuses: STATUSES.map((s) => ({ key: s.key, label: s.label })), kinds: Object.entries(KIND_LABEL).map(([key, label]) => ({ key, label })),
    },
    meta: pageMeta(total, paging),
  };
}

/** The officer's own role on this ticket, for the page: the Super Admin, HR, or the escalation contact. */
const roleOn = (v, t, escalation) => (escalation && v.userId === String(escalation) && t.concerns !== 'none' ? 'escalation_contact' : v.admin ? 'super_admin' : 'hr');

/** The ticket for an officer, with what they may do on it now and who it may be given to. */
async function detail(ctx, t) {
  const v = viewerOf(ctx);
  const escalation = await escalationUserId(ctx);
  const open = t.status !== 'closed';
  const canAssign = open && mayAssign(v, t);
  let assignees = [];
  if (canAssign) {
    const fit = (await officerViewers(ctx.tenantId)).filter((o) => officerMaySee(o, { submittedBy: t.submittedBy, concerns: t.concerns, sensitive: t.sensitive, assignedTo: o.userId }, escalation));
    const names = await peopleNamed(ctx.tenantId, fit.map((o) => o.userId));
    assignees = fit.map((o) => names.get(o.userId)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
  }
  return shapeOfficer(ctx, t, {
    viewerRole: roleOn(v, t, escalation),
    can: {
      reply: OFFICER_CAN_REPLY.includes(t.status), note: true, triage: open, assign: canAssign,
      setStatus: STATUS_SETTABLE.filter((to) => { try { assertMove(t.status, to); return true; } catch { return false; } }),
      resolve: RESOLVABLE.includes(t.status), close: CLOSABLE.includes(t.status), decideReopen: t.status === 'reopen_requested',
    },
    assignees,
  });
}

/** A look at a ticket, recorded BEFORE the ticket is given (the ticket id and the action, never any text); if it cannot be recorded the ticket is not given. */
const recordLook = (ctx, t) => auditFirst(ctx, 'hrms.grievance.view', { entityId: t._id, summary: `Ticket ${t.ticketId} was opened` });

/** Opens one ticket. */
export async function get(ctx, id) {
  const t = await findVisible(ctx, id, assertId);
  await recordLook(ctx, t);
  return detail(ctx, t);
}

/** Triage: the officer sets the priority (the employee never reads it). */
export async function triage(ctx, id, { priority }) {
  const t = await findVisible(ctx, id, assertId);
  if (t.status === 'closed') throw ApiError.conflict('A closed ticket is not triaged');
  if (t.priority === priority) {
    // Nothing changes, so no change is recorded; but the whole ticket is given, which is a look like any other.
    await recordLook(ctx, t);
    return detail(ctx, t);
  }
  const doc = await write(ctx, t, { set: { priority, priorityRank: PRIORITY_RANK[priority] } });
  await audit(ctx, 'hrms.grievance.triage', { entity: 'Grievance', entityId: doc._id, summary: `The priority of ticket ${doc.ticketId} was set to ${priority}`, changes: { priority: { from: t.priority, to: priority } } });
  await refresh(ctx, doc);
  return detail(ctx, doc);
}

/**
 * Gives the ticket to an officer (or takes it back: `userId` null). Any officer who may see a ticket gives an
 * ordinary one; a confidential one only the Super Admin gives. The officer must be one who may see this very
 * ticket: giving an "about HR" ticket to an HR user would hand it to the people it is hidden from.
 */
export async function assign(ctx, id, { userId }) {
  const v = viewerOf(ctx);
  const t = await findVisible(ctx, id, assertId);
  if (!mayAssign(v, t)) throw ApiError.forbidden('Only the Super Admin gives a confidential ticket to an officer');
  if (t.status === 'closed') throw ApiError.conflict('A closed ticket is not given to anyone');
  let assignee = null;
  if (userId) {
    const viewer = await viewerById(ctx.tenantId, userId);
    const escalation = await escalationUserId(ctx);
    if (!viewer?.manage || !officerMaySee(viewer, { submittedBy: t.submittedBy, concerns: t.concerns, sensitive: t.sensitive, assignedTo: viewer.userId }, escalation)) {
      throw ApiError.badRequest('Choose an HR officer or the Super Admin who may handle this ticket');
    }
    assignee = viewer.userId;
  }
  if (String(t.assignedTo || '') === String(assignee || '')) {
    // Nothing changes, so no change is recorded; but the whole ticket is given, which is a look like any other.
    await recordLook(ctx, t);
    return detail(ctx, t);
  }
  const at = now();
  const doc = await write(ctx, t, { set: { assignedTo: assignee, assignedAt: assignee ? at : null, assignedBy: assignee ? ctx.userId : null } });
  const names = await peopleNamed(ctx.tenantId, [t.assignedTo, assignee]);
  const label = (x) => (x ? names.get(String(x))?.name || 'Former employee' : 'nobody');
  await audit(ctx, 'hrms.grievance.assign', { entity: 'Grievance', entityId: doc._id, summary: assignee ? `Ticket ${doc.ticketId} was given to ${label(assignee)}` : `Ticket ${doc.ticketId} was taken back`, changes: { assignedTo: { from: label(t.assignedTo), to: label(assignee) } } });
  if (assignee && assignee !== String(ctx.userId)) await tellAssignee(ctx, doc, assignee);
  await refresh(ctx, doc, { also: [t.assignedTo] });
  return detail(ctx, doc);
}

/** The employee's notice for a status the officer set. */
const STATUS_NOTICE = {
  in_review: 'Your ticket is being looked at',
  waiting_employee: 'We need a reply from you on your ticket',
};

/** Moves a ticket to in review or waiting for the employee, along the legal moves only. */
export async function setStatus(ctx, id, { to }) {
  const t = await findVisible(ctx, id, assertId);
  assertMove(t.status, to);
  if (!STATUS_SETTABLE.includes(to)) throw ApiError.badRequest(ROUTE_FOR[to] || 'Use the route made for that status');
  const doc = await write(ctx, t, { set: { status: to, lastActivityAt: now() }, push: { timeline: step(t.status, to, 'officer', ctx.userId) } });
  await audit(ctx, 'hrms.grievance.status', { entity: 'Grievance', entityId: doc._id, summary: `Ticket ${doc.ticketId} moved from ${statusLabel(t.status)} to ${statusLabel(to)}`, changes: { status: { from: t.status, to } } });
  const told = await tellEmployee(ctx, doc, { type: 'hrms.grievance.status', title: STATUS_NOTICE[to] });
  await refresh(ctx, doc);
  return { ...(await detail(ctx, doc)), told };
}

/** A reply the employee reads. The first reply moves a new ticket to review; `waitForEmployee` asks the employee to answer. */
export async function reply(ctx, id, { text, waitForEmployee }) {
  const t = await findVisible(ctx, id, assertId);
  if (!OFFICER_CAN_REPLY.includes(t.status)) throw ApiError.conflict('This ticket is closed: there is nobody to reply to until it is reopened');
  const path = [t.status];
  if (t.status === 'submitted') path.push('in_review');
  if (waitForEmployee && path[path.length - 1] !== 'waiting_employee') path.push('waiting_employee');
  for (let i = 1; i < path.length; i += 1) assertMove(path[i - 1], path[i]);
  const to = path[path.length - 1];
  const at = now();
  const timeline = path.slice(1).map((s, i) => step(path[i], s, 'officer', ctx.userId));
  const label = await labelFor(ctx, t);
  const doc = await write(ctx, t, {
    set: { lastActivityAt: at, ...(to !== t.status ? { status: to } : {}) },
    push: { thread: message(ctx, 'officer', text, { label }), ...(timeline.length ? { timeline: { $each: timeline } } : {}) },
  });
  await audit(ctx, 'hrms.grievance.reply', { entity: 'Grievance', entityId: doc._id, summary: `A reply was sent on ticket ${doc.ticketId}` });
  const told = await tellEmployee(ctx, doc, { type: 'hrms.grievance.reply', title: to === 'waiting_employee' ? 'We need a reply from you on your ticket' : 'There is a reply on your ticket' });
  await refresh(ctx, doc);
  return { ...(await detail(ctx, doc)), told };
}

/** What the employee reads under an officer's reply: HR, the Super Admin, or the escalation contact. */
async function labelFor(ctx, t) {
  const escalation = await escalationUserId(ctx);
  const role = roleOn(viewerOf(ctx), t, escalation);
  return { super_admin: 'Super Admin', hr: 'HR', escalation_contact: 'Escalation contact' }[role];
}

/** An internal note: officers read it, the employee never does, and nobody is told. */
export async function note(ctx, id, { text }) {
  const t = await findVisible(ctx, id, assertId);
  const doc = await write(ctx, t, { push: { thread: { ...message(ctx, 'officer', text, { label: await labelFor(ctx, t) }), kind: 'note' } } });
  await audit(ctx, 'hrms.grievance.note', { entity: 'Grievance', entityId: doc._id, summary: `An internal note was added to ticket ${doc.ticketId}` });
  await refresh(ctx, doc);
  return detail(ctx, doc);
}

/** The officer's answer. It needs its text; the ticket is resolved and the employee asked to read it and acknowledge it. */
export async function resolve(ctx, id, { resolution }) {
  const t = await findVisible(ctx, id, assertId);
  if (!RESOLVABLE.includes(t.status)) throw ApiError.conflict(`A ticket that is “${t.status}” cannot be resolved`);
  assertMove(t.status, 'resolved');
  const at = now();
  const label = await labelFor(ctx, t);
  const doc = await write(ctx, t, {
    set: { status: 'resolved', lastActivityAt: at, resolution: { text: resolution, at, by: ctx.userId } },
    push: { thread: message(ctx, 'officer', resolution, { label, isResolution: true }), timeline: step(t.status, 'resolved', 'officer', ctx.userId) },
  });
  await audit(ctx, 'hrms.grievance.resolve', { entity: 'Grievance', entityId: doc._id, summary: `Ticket ${doc.ticketId} was resolved`, changes: { status: { from: t.status, to: 'resolved' } } });
  const told = await tellEmployee(ctx, doc, { type: 'hrms.grievance.resolved', title: 'Your ticket has been resolved: please read the answer' });
  await refresh(ctx, doc);
  return { ...(await detail(ctx, doc)), told };
}

/** HR closes a ticket without the employee's acknowledgement. It needs a reason, which the employee reads. */
export async function close(ctx, id, { reason }) {
  const t = await findVisible(ctx, id, assertId);
  if (t.status === 'reopen_requested') throw ApiError.conflict('Decide the request to reopen it first');
  if (!CLOSABLE.includes(t.status)) throw ApiError.conflict(`A ticket that is “${t.status}” cannot be closed`);
  assertMove(t.status, 'closed');
  const at = now();
  const doc = await write(ctx, t, {
    set: { status: 'closed', closedAt: at, closeReason: reason, lastActivityAt: at },
    push: { timeline: step(t.status, 'closed', 'officer', ctx.userId, reason) },
  });
  await audit(ctx, 'hrms.grievance.close', { entity: 'Grievance', entityId: doc._id, summary: `Ticket ${doc.ticketId} was closed by HR`, changes: { status: { from: t.status, to: 'closed' } } });
  const told = await tellEmployee(ctx, doc, { type: 'hrms.grievance.closed', title: 'Your ticket has been closed' });
  await refresh(ctx, doc);
  return { ...(await detail(ctx, doc)), told };
}

/** Approves (the ticket is reopened) or refuses (it goes back to where it was) the employee's request. The employee is told, with the reason. */
export async function decideReopen(ctx, id, { decision, reason }) {
  const t = await findVisible(ctx, id, assertId);
  const request = [...(t.reopenRequests || [])].reverse().find((r) => r.status === 'pending');
  if (t.status !== 'reopen_requested' || !request) throw ApiError.conflict('There is no request to reopen this ticket waiting for a decision');
  const approve = decision === 'approve';
  const to = approve ? 'reopened' : request.from;
  assertMove('reopen_requested', to);
  const at = now();
  const doc = await write(ctx, t, {
    status: 'reopen_requested', extra: { 'reopenRequests.status': 'pending' },
    set: {
      status: to, lastActivityAt: at,
      'reopenRequests.$.status': approve ? 'approved' : 'refused', 'reopenRequests.$.decidedAt': at, 'reopenRequests.$.decidedBy': ctx.userId, 'reopenRequests.$.decisionReason': reason || null,
      ...(approve ? { closedAt: null, closeReason: null, acknowledgedAt: null } : {}),
    },
    push: { timeline: step('reopen_requested', to, 'officer', ctx.userId, reason || null) },
    ...(approve ? { unset: { resolution: 1 } } : {}),
  });
  await audit(ctx, 'hrms.grievance.reopen.decide', { entity: 'Grievance', entityId: doc._id, summary: `The request to reopen ticket ${doc.ticketId} was ${approve ? 'approved' : 'refused'}`, changes: { status: { from: 'reopen_requested', to } } });
  const told = await tellEmployee(ctx, doc, { type: 'hrms.grievance.reopen', title: approve ? 'Your ticket has been reopened' : 'Your request to reopen the ticket was not accepted' });
  await refresh(ctx, doc);
  return { ...(await detail(ctx, doc)), told };
}

/** An officer opens an attachment of a ticket they may see: through the audited opener, a link for five minutes. */
export async function openFile(ctx, id, fileId) {
  const t = await findVisible(ctx, id, assertId);
  if (!(t.fileIds || []).some((f) => String(f) === String(fileId))) throw ApiError.notFound('File not found');
  return openConfidentialFile(ctx, fileId, { entity: 'Grievance', entityId: t._id, summary: `An attachment of ticket ${t.ticketId} was opened`, action: 'hrms.grievance.file', perm: 'hrms.manage' });
}

/**
 * CSV of the tickets the caller may see, narrowed by the list's filters: ticket id, kind, category, priority,
 * status, dates, the officer's name. No sender, no subject, no text, no file. The export is recorded BEFORE it is given.
 */
export async function exportCsv(ctx, query) {
  const filter = await scoped(ctx, listConds(ctx, query));
  const rows = await Grievance.find(filter).sort(SORTS[query.sort || 'newest']).limit(LIMITS.exportRows + 1).lean();
  const truncated = rows.length > LIMITS.exportRows;
  const shown = truncated ? rows.slice(0, LIMITS.exportRows) : rows;
  const names = await peopleNamed(ctx.tenantId, shown.map((t) => t.assignedTo));
  const filters = Object.fromEntries(Object.entries(query).filter(([k, v]) => v !== undefined && k !== 'sort' && k !== 'q'));
  // Who, when and with which filters; never how many: a number counts the tickets the exporter may read, and the people who read this entry may not read the same ones.
  await auditFirst(ctx, 'hrms.grievance.export', { summary: 'Tickets were exported to CSV', changes: { filters, searched: Boolean(query.q) } });
  return { name: `grievances-${today()}.csv`, body: `\uFEFF${toCsv(shown, CSV_COLUMNS(names))}`, rows: shown.length, truncated };
}

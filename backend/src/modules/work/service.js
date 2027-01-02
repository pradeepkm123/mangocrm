import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { Task, User, Lead, Customer, Service } from '../../models/index.js';
import { HrProfile, LeaveRequest, Attendance } from '../hr/models.js';
import { ProfileCorrection } from './models.js';
import { ApiError } from '../../utils/errors.js';
import { can, contextForUser, assertId } from '../../middleware/auth.js';
import { findScoped, localDate } from '../../services/helpers.js';
import { OPEN_SERVICE_STATUSES } from '../../config/permissions.js';
import { audit } from '../../services/audit.service.js';
import { notify, notifyMany, recipientsWithPerm } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { emitEvent } from '../../jobs/events.js';
import { inr } from '../assist/agents/common.js';
import { paymentFor, pushHistory } from './proof.js';
import { scheduleNext } from '../../services/task.service.js';

const SCOPE = ['assigneeId', 'createdBy'];
const same = (a, b) => a != null && b != null && String(a) === String(b);
const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const skillList = z.array(z.string().trim().min(1).max(40)).max(20);

export const S = {
  verify: z.object({ ok: z.boolean(), note: z.string().trim().max(500).optional() })
    .refine((v) => v.ok || v.note, { message: 'Say what is wrong with the proof', path: ['note'] }),
  blocker: z.object({ reason: z.string().trim().min(3, 'Say what is blocking it').max(500) }),
  profile: z.object({ department: z.string().trim().max(60).optional().nullable(), skills: skillList.optional() }),
  correction: z.object({ department: z.string().trim().max(60).optional(), skills: skillList.optional(), note: z.string().trim().max(500).optional() })
    .refine((v) => v.department !== undefined || v.skills !== undefined || v.note, { message: 'Say what should be corrected', path: ['note'] }),
  decide: z.object({ apply: z.boolean(), note: z.string().trim().max(500).optional() }),
  suggest: z.object({
    date: fields.ymd.optional(),
    title: z.string().max(300).optional(),
    kind: z.enum(['lead', 'customer', 'service']).optional(),
    id: id.optional(),
  }),
  userParam: z.object({ userId: id }),
  idParam: z.object({ id }),
};

const changed = (tenantId) => emitToTenant(tenantId, 'changed', { entity: 'task' });

// ------------------------------------------------------------------------------------------------
// Proof check by the giver

/**
 * The person who gave the to-do (or a manager who gives out to-dos) checks the photo, document or
 * customer reply. Accepted: verified. Not accepted: the to-do opens again, with the note, for the
 * person who did it.
 */
export async function verifyTask(ctx, taskId, { ok, note }) {
  const t = await findScoped(Task, ctx, taskId, SCOPE);
  if (t.verify?.state !== 'waiting_check') throw ApiError.conflict('This to-do has no proof waiting to be checked');
  if (same(t.assigneeId, ctx.userId)) throw ApiError.forbidden('Someone else checks the proof of your own work');
  if (!same(t.createdBy, ctx.userId) && !can(ctx, 'tasks.assign')) throw ApiError.forbidden('Only the person who gave this to-do can check its proof');
  t.verify = { state: ok ? 'verified' : 'disputed', by: ctx.userId, byName: ctx.userName, at: new Date(), ...(note ? { note } : {}) };
  if (!ok) { t.done = false; t.doneAt = null; }
  pushHistory(t, ctx, ok ? 'Proof checked' : `Proof sent back: ${note}`);
  await t.save();
  await audit(ctx, ok ? 'task.verify' : 'task.dispute', { entity: 'Task', entityId: t._id, summary: `${ok ? 'Checked' : 'Sent back'} the proof of "${t.title}"` });
  if (!ok) await notify(ctx.tenantId, t.assigneeId, { type: 'task.proof', title: `Proof sent back: ${t.title}`, body: `${ctx.userName}: ${note}`, link: `/todo?date=${t.date}` });
  changed(ctx.tenantId);
  return t;
}

/**
 * A payment was recorded: to-dos waiting for that payment (on its invoice, or from its customer)
 * are done, checked against the payment. A retried event finds them done and does nothing.
 */
export async function onPayment(event) {
  const { tenantId, docId, customerId, paymentId, amount } = event;
  const or = [docId && { 'proof.docId': docId }, customerId && { 'related.kind': 'customer', 'related.id': customerId }].filter(Boolean);
  if (!or.length) return;
  const waiting = await Task.find({ tenantId, done: false, 'proof.need': 'payment', 'verify.state': 'waiting_proof', $or: or }).limit(50);
  const ctx = { tenantId, userId: event.userId || null, userName: 'MangoFlo records' };
  for (const t of waiting) {
    const p = await paymentFor(t, { docId: t.proof.docId || docId, customerId });
    if (!p || (paymentId && !same(p._id, paymentId) && !t.proof.docId)) continue;
    t.proof.paymentId = p._id;
    t.proof.at = new Date();
    t.verify = { state: 'verified', at: new Date(), byName: 'MangoFlo records' };
    t.done = true;
    t.doneAt = new Date();
    pushHistory(t, ctx, `Done: payment of ${inr(p.amount ?? amount)} recorded`);
    await scheduleNext(t);
    await t.save();
    emitEvent('task.completed', ctx, { taskId: String(t._id), key: `task.completed:${t._id}:${p._id}` });
    for (const who of new Set([String(t.assigneeId), String(t.createdBy || '')].filter(Boolean))) {
      await notify(tenantId, who, { type: 'task.proof', title: `Done: ${t.title}`, body: `The payment of ${inr(p.amount ?? amount)} was recorded.`, link: `/todo?date=${t.date}` });
    }
  }
  if (waiting.length) changed(tenantId);
}

// ------------------------------------------------------------------------------------------------
// Blockers

const mayReport = (ctx, t) => same(t.assigneeId, ctx.userId) || same(t.createdBy, ctx.userId) || can(ctx, 'tasks.assign');

/** The person doing it (or the giver) says what blocks the to-do; the other side is told at once. */
export async function setBlocker(ctx, taskId, { reason }) {
  const t = await findScoped(Task, ctx, taskId, SCOPE);
  if (!mayReport(ctx, t)) throw ApiError.forbidden();
  if (t.done) throw ApiError.conflict('This to-do is already done');
  t.blocker = { reason, at: new Date(), by: ctx.userId, byName: ctx.userName };
  pushHistory(t, ctx, `Blocked: ${reason}`);
  await t.save();
  const other = same(t.assigneeId, ctx.userId) ? t.createdBy : t.assigneeId;
  if (other && !same(other, ctx.userId)) {
    await notify(ctx.tenantId, other, { type: 'task.blocked', title: `Blocked: ${t.title}`, body: `${ctx.userName}: ${reason}`, link: `/todo?date=${t.date}` });
  }
  changed(ctx.tenantId);
  return t;
}

export async function clearBlocker(ctx, taskId) {
  const t = await findScoped(Task, ctx, taskId, SCOPE);
  if (!mayReport(ctx, t)) throw ApiError.forbidden();
  if (!t.blocker) return t;
  t.blocker = undefined;
  pushHistory(t, ctx, 'No longer blocked');
  await t.save();
  changed(ctx.tenantId);
  return t;
}

// ------------------------------------------------------------------------------------------------
// Department and skills

/** Trimmed, without repeats (the first spelling kept), at most 20. */
function cleanSkills(list = []) {
  const seen = new Map();
  for (const x of list.map((v) => v.trim()).filter(Boolean)) if (!seen.has(x.toLowerCase())) seen.set(x.toLowerCase(), x);
  return [...seen.values()].slice(0, 20);
}
const profileView = (p) => ({ department: p?.department || null, skills: p?.skills || [] });

/** The person's own work profile and their open correction requests. */
export async function myProfile(ctx) {
  const [p, requests] = await Promise.all([
    HrProfile.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }).select('department skills').lean(),
    ProfileCorrection.find({ tenantId: ctx.tenantId, userId: ctx.userId }).sort({ createdAt: -1 }).limit(5).lean(),
  ]);
  return { ...profileView(p), requests: requests.map(correctionView) };
}

const correctionView = (c) => ({
  id: String(c._id), userId: String(c.userId), userName: c.userName, department: c.department ?? null, skills: c.skills || null,
  note: c.note || null, status: c.status, decidedByName: c.decidedByName || null, decidedAt: c.decidedAt || null, decisionNote: c.decisionNote || null, createdAt: c.createdAt,
});

/** HR's view: every active person with their department and skills, and the corrections asked for. */
export async function people(ctx) {
  const held = ctx.branchLocked && ctx.homeBranchId ? { branchId: ctx.homeBranchId } : {};
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', ...held }).sort({ name: 1 }).limit(500).select('name email branchId').lean();
  const ids = users.map((u) => u._id);
  const [profiles, pending] = await Promise.all([
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: ids } }).select('userId department skills').lean(),
    ProfileCorrection.find({ tenantId: ctx.tenantId, status: 'pending', userId: { $in: ids } }).sort({ createdAt: 1 }).lean(),
  ]);
  const byUser = new Map(profiles.map((p) => [String(p.userId), p]));
  return {
    people: users.map((u) => ({ userId: String(u._id), name: u.name, ...profileView(byUser.get(String(u._id))) })),
    requests: pending.map(correctionView),
  };
}

async function heldUser(ctx, userId) {
  const held = ctx.branchLocked && ctx.homeBranchId ? { branchId: ctx.homeBranchId } : {};
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId), status: 'active', ...held }).select('name');
  if (!u) throw ApiError.notFound('Person not found');
  return u;
}

async function writeProfile(ctx, userId, { department, skills }) {
  const set = { updatedBy: ctx.userId };
  if (department !== undefined) set.department = department || undefined;
  if (skills !== undefined) set.skills = cleanSkills(skills);
  return HrProfile.findOneAndUpdate({ tenantId: ctx.tenantId, userId }, { $set: set }, { upsert: true, returnDocument: 'after' }).lean();
}

export async function saveProfile(ctx, userId, body) {
  const u = await heldUser(ctx, userId);
  const p = await writeProfile(ctx, u._id, body);
  await audit(ctx, 'work.profile', { entity: 'User', entityId: u._id, summary: `Updated the department and skills of ${u.name}` });
  return { userId: String(u._id), name: u.name, ...profileView(p) };
}

export async function askCorrection(ctx, body) {
  const open = await ProfileCorrection.countDocuments({ tenantId: ctx.tenantId, userId: ctx.userId, status: 'pending' });
  if (open >= 3) throw ApiError.conflict('You already have requests waiting for HR');
  const c = await ProfileCorrection.create({
    tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, note: body.note,
    ...(body.department !== undefined ? { department: body.department } : {}), ...(body.skills ? { skills: cleanSkills(body.skills) } : {}),
  });
  // HR: whoever holds attendance.manage now (the gate of the decide route), never the asker, and a login held to one branch only for
  // a person of that branch (heldUser above refuses it otherwise). Nobody is left out by a cap: every holder is told.
  const hr = await recipientsWithPerm(ctx, 'attendance.manage', { exclude: [ctx.userId], branchId: ctx.homeBranchId || null, limit: 0 });
  await notifyMany(ctx.tenantId, hr.map((u) => u._id), { type: 'work.correction', title: `Profile correction from ${ctx.userName}`, body: body.note || 'Department or skills', link: '/todo?tab=people', branchId: ctx.homeBranchId || undefined });
  return correctionView(c.toObject());
}

export async function decideCorrection(ctx, cid, { apply, note }) {
  const c = await ProfileCorrection.findOne({ tenantId: ctx.tenantId, _id: assertId(cid) });
  if (!c) throw ApiError.notFound('Request not found');
  if (c.status !== 'pending') throw ApiError.conflict('This request was already decided');
  if (same(c.userId, ctx.userId)) throw ApiError.forbidden('Someone else decides your own request');
  await heldUser(ctx, c.userId);
  if (apply && (c.department !== undefined || c.skills)) {
    await writeProfile(ctx, c.userId, { ...(c.department !== undefined ? { department: c.department } : {}), ...(c.skills ? { skills: c.skills } : {}) });
  }
  Object.assign(c, { status: apply ? 'applied' : 'declined', decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date(), decisionNote: note });
  await c.save();
  await audit(ctx, 'work.correction', { entity: 'User', entityId: c.userId, summary: `${apply ? 'Applied' : 'Declined'} the profile correction of ${c.userName}` });
  await notify(ctx.tenantId, c.userId, { type: 'work.correction', title: apply ? 'Your profile was corrected' : 'Your correction was declined', body: note || (apply ? 'HR applied your request.' : 'HR declined your request.'), link: '/todo?tab=me' });
  return correctionView(c.toObject());
}

// ------------------------------------------------------------------------------------------------
// Who could take it: ranked suggestions

const REL = { lead: Lead, customer: Customer, service: Service };
// eslint-disable-next-line no-misleading-character-class -- whole Tamil and Devanagari blocks, vowel signs included on purpose
const words = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9\u0B80-\u0BFF\u0900-\u097F ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 3);

/** Does a skill ("CCTV install") match the to-do's words? The whole skill, or each of its words. */
function skillHits(skills, text) {
  const t = ` ${words(text).join(' ')} `;
  return skills.filter((s) => {
    const w = words(s);
    return w.length && (t.includes(` ${w.join(' ')} `) || w.every((x) => t.includes(` ${x}`)));
  });
}

/**
 * Ranks the people this person may give a to-do to, for a day: skills that match the to-do, the
 * same branch as its record, how much open work each has, and whether they are in today. Someone on
 * approved leave that day is never suggested; they are listed apart, with the reason. Every point
 * has its reason, so the suggestion can be checked; the person giving the to-do decides.
 */
export async function suggest(ctx, { date, title, kind, id: recId }) {
  if (!can(ctx, 'tasks.assign')) throw ApiError.forbidden('Giving to-dos to others needs the right to assign them');
  const day = date || localDate();
  const today = localDate();
  const held = ctx.branchLocked && ctx.homeBranchId ? { branchId: ctx.homeBranchId } : {};
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', ...held }).limit(300);
  const people = [];
  for (const u of users) {
    try {
      const c = await contextForUser(u);
      if (can(c, 'tasks.view')) people.push({ u, c });
    } catch {
      // cannot sign in: not suggested
    }
  }
  const ids = people.map((p) => p.u._id);
  let record = null;
  if (kind && recId) {
    record = await REL[kind].findOne({ tenantId: ctx.tenantId, _id: assertId(recId) }).select('branchId interest product issueType').lean();
  }
  const week = new Date(`${day}T00:00:00Z`);
  week.setUTCDate(week.getUTCDate() + 7);
  const weekEnd = week.toISOString().slice(0, 10);
  const [profiles, leave, open, tickets, present] = await Promise.all([
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: ids } }).select('userId department skills').lean(),
    LeaveRequest.find({ tenantId: ctx.tenantId, userId: { $in: ids }, status: 'approved', kind: { $in: ['leave', 'permission'] }, from: { $lte: day }, to: { $gte: day } }).select('userId kind half slot leaveType').lean(),
    Task.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, done: false, assigneeId: { $in: ids }, date: { $lte: weekEnd } } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
    Service.aggregate([{ $match: { tenantId: ctx.tenantId, deletedAt: null, technicianId: { $in: ids }, status: { $in: OPEN_SERVICE_STATUSES } } }, { $group: { _id: '$technicianId', n: { $sum: 1 } } }]),
    day === today ? Attendance.find({ tenantId: ctx.tenantId, userId: { $in: ids }, date: today, checkIn: { $exists: true } }).select('userId checkOut').lean() : [],
  ]);
  const prof = new Map(profiles.map((p) => [String(p.userId), p]));
  const todos = new Map(open.map((r) => [String(r._id), r.n]));
  const jobs = new Map(tickets.map((r) => [String(r._id), r.n]));
  const inToday = new Map(present.map((a) => [String(a.userId), a]));
  const away = new Map();
  for (const l of leave) {
    const k = String(l.userId);
    if (l.kind === 'leave' || !away.has(k)) away.set(k, l);
  }
  const text = [title, record?.interest, record?.product, record?.issueType, kind === 'service' ? 'service' : ''].filter(Boolean).join(' ');

  const ranked = [];
  const onLeave = [];
  for (const { u } of people) {
    const k = String(u._id);
    const l = away.get(k);
    if (l?.kind === 'leave') {
      onLeave.push({ userId: k, name: u.name, why: l.half ? 'On half-day leave' : `On leave${l.leaveType ? ` (${l.leaveType})` : ''}` });
      continue;
    }
    const p = prof.get(k);
    const reasons = [];
    let score = 10;
    const hits = skillHits(p?.skills || [], text);
    if (hits.length) { score += 3 * Math.min(2, hits.length); reasons.push(`Skill: ${hits.slice(0, 2).join(', ')}`); }
    if (p?.department && skillHits([p.department], text).length) { score += 1; reasons.push(`${p.department} department`); }
    if (record?.branchId && same(record.branchId, u.branchId)) { score += 2; reasons.push(`Same branch as the ${kind}`); }
    const n = todos.get(k) || 0;
    const j = jobs.get(k) || 0;
    score -= Math.min(6, n) + Math.min(4, j);
    reasons.push(n ? `${n} open to-do${n === 1 ? '' : 's'} up to a week ahead` : 'No open to-dos this week');
    if (j) reasons.push(`${j} open service ticket${j === 1 ? '' : 's'}`);
    if (l?.kind === 'permission') { score -= 1; reasons.push(`Permission that day (${l.slot === 'evening' ? 'leaving early' : 'coming late'})`); }
    const a = inToday.get(k);
    if (a && !a.checkOut) { score += 1; reasons.push('Checked in today'); }
    ranked.push({ userId: k, name: u.name, score, reasons, department: p?.department || null, skills: p?.skills || [], openTodos: n, openTickets: j, me: same(u._id, ctx.userId) });
  }
  ranked.sort((a, b) => b.score - a.score || a.openTodos - b.openTodos || a.name.localeCompare(b.name));
  return { date: day, suggestions: ranked.slice(0, 5), onLeave: onLeave.slice(0, 20) };
}

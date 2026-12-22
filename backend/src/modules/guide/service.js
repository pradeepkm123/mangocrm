import { Task, Lead, BillingDoc, Payment, Service, User } from '../../models/index.js';
import { OPEN_LEAD_STAGES } from '../../config/permissions.js';
import { logger } from '../../utils/logger.js';
import { ApiError } from '../../utils/errors.js';
import { emitToUser } from '../../realtime/socket.js';
import { branchLocked, currentBranchId } from '../../utils/tenantContext.js';
import * as attendance from '../hr/attendance.service.js';
import { LeaveRequest, PayrollRun } from '../hr/models.js';
import { CallLog } from '../calls/model.js';
import { MaterialIssue, WarrantyCase } from '../serviceops/model.js';
import { FieldPlan } from '../field/model.js';
import { ProjectTask } from '../projects/model.js';
import { GuideState, GuideDay } from './model.js';
import { SOURCES, clock, slug } from './sources.js';
import { CLASSES, nextOf, sortItems } from './rules.js';

const sid = (v) => String(v?._id || v || '');
const ymdIST = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : null);

/** The person's guide settings, created on first use. */
export async function stateOf(ctx) {
  const s = await GuideState.findOneAndUpdate(
    { tenantId: ctx.tenantId, userId: ctx.userId },
    { $setOnInsert: { tenantId: ctx.tenantId, userId: ctx.userId } },
    { upsert: true, returnDocument: 'after' },
  );
  return s;
}

/** Runs every source the person may use; a failing source is reported, never hidden as "nothing to do". */
export async function collect(ctx, c = clock()) {
  const partial = [];
  const lists = await Promise.all(SOURCES.filter((s) => s.when(ctx)).map(async (s) => {
    try {
      return await s.run(ctx, c);
    } catch (err) {
      logger.warn({ err, source: s.key, userId: String(ctx.userId) }, 'guide source failed');
      partial.push(s.key);
      return [];
    }
  }));
  return { items: lists.flat(), partial };
}

// ---------------------------------------------------------------------------------------------
// Verified completion: an item that left the list counts as done only if its record shows the work.

const tenantOne = (Model, ctx, id, select) => Model.findOne({ tenantId: ctx.tenantId, _id: id }).select(select).setOptions({ withDeleted: true });

async function verify(ctx, e, c) {
  const id = e.recordId;
  const today = c.ymd;
  const keyPart = (i) => e.key.split(':')[i];
  try {
    switch (e.kind) {
      case 'checkin': { const t = await attendance.today(ctx); return t.checkIn ? `Checked in at ${t.checkIn.time}` : null; }
      case 'checkout': { const t = await attendance.today(ctx); return t.checkOut ? 'Checked out' : null; }
      case 'task': case 'meeting': {
        const t = await tenantOne(Task, ctx, id, 'done doneAt date');
        return t && !t.deletedAt && t.done && ymdIST(t.doneAt) === today ? 'Marked done' : null;
      }
      case 'followup': {
        const l = await tenantOne(Lead, ctx, id, 'followUp stage updatedAt');
        if (!l || l.deletedAt) return null;
        const was = keyPart(2);
        if (!OPEN_LEAD_STAGES.includes(l.stage)) return `Lead moved to ${l.stage}`;
        return l.followUp && l.followUp > was && l.followUp > today ? `Next follow-up set for ${l.followUp}` : null;
      }
      case 'lead-new': {
        const l = await tenantOne(Lead, ctx, id, 'followUp stage');
        if (!l || l.deletedAt) return null;
        return l.followUp || l.stage !== 'New Enquiry' ? 'First contact recorded' : null;
      }
      case 'quote-convert': { const d = await tenantOne(BillingDoc, ctx, id, 'status'); return d?.status === 'Converted' ? 'Invoice made' : null; }
      case 'quote-draft': { const d = await tenantOne(BillingDoc, ctx, id, 'status'); return d && !['Draft', 'Cancelled'].includes(d.status) && !d.deletedAt ? 'Quotation finished' : null; }
      case 'quote-followup': { const d = await tenantOne(BillingDoc, ctx, id, 'status'); return d && ['Approved', 'Rejected', 'Converted'].includes(d.status) ? `Customer answered: ${d.status}` : null; }
      case 'invoice-overdue': {
        const d = await tenantOne(BillingDoc, ctx, id, 'status');
        if (d?.status === 'Paid') return 'Paid in full';
        const paid = await Payment.exists({ tenantId: ctx.tenantId, docId: id, deletedAt: null, createdAt: { $gte: new Date(`${today}T00:00:00+05:30`) } });
        return paid ? 'Payment recorded' : null;
      }
      case 'ticket-assign': { const s = await tenantOne(Service, ctx, id, 'technicianId status'); return s?.technicianId ? 'Technician assigned' : null; }
      case 'ticket-bill': { const s = await tenantOne(Service, ctx, id, 'bill'); return s?.bill?.no ? 'Bill made' : null; }
      case 'job-start': { const s = await tenantOne(Service, ctx, id, 'status'); return s && !['New', 'Assigned', 'Cancelled'].includes(s.status) ? 'Work started' : null; }
      case 'job-finish': { const s = await tenantOne(Service, ctx, id, 'status'); return s && ['Awaiting Payment', 'Resolved'].includes(s.status) ? 'Work done' : s?.status === 'Work Pending' ? 'Marked pending with a reason' : null; }
      case 'job-pending': { const s = await tenantOne(Service, ctx, id, 'status'); return s && ['In Progress', 'Awaiting Payment', 'Resolved'].includes(s.status) ? 'Work resumed' : null; }
      case 'job-collect': { const s = await tenantOne(Service, ctx, id, 'status charges discount paid'); return s && (s.status === 'Resolved' || (s.charges || 0) - (s.discount || 0) - (s.paid || 0) <= 0) ? 'Payment collected' : null; }
      case 'discount-decide': { const s = await tenantOne(Service, ctx, id, 'discountRequest'); return s?.discountRequest && s.discountRequest.status !== 'pending' ? `Discount ${s.discountRequest.status}` : null; }
      case 'parts-issue': {
        const s = await tenantOne(Service, ctx, id, 'materials');
        const line = s?.materials?.find((m) => sid(m._id) === keyPart(2));
        return line && line.status !== 'requested' ? `Part ${line.status}` : null;
      }
      case 'issue-explain': { const i = await tenantOne(MaterialIssue, ctx, id, 'reason status'); return i?.reason?.at ? 'Explained' : null; }
      case 'issue-decide': { const i = await tenantOne(MaterialIssue, ctx, id, 'status outcome'); return i?.status === 'closed' ? `Settled${i.outcome ? `: ${i.outcome.replace('_', ' ')}` : ''}` : null; }
      case 'warranty-overdue': case 'warranty-ready': {
        const w = await tenantOne(WarrantyCase, ctx, id, 'status expectedBackOn');
        if (!w) return null;
        if (e.kind === 'warranty-ready') return slug(w.status) !== keyPart(2) ? `Case now ${w.status}` : null;
        return w.status !== 'With partner' || (w.expectedBackOn && w.expectedBackOn >= today) ? `Case now ${w.status}` : null;
      }
      case 'leave-decide': case 'leave-cancel': {
        const r = await tenantOne(LeaveRequest, ctx, id, 'status cancelRequest');
        if (!r) return null;
        if (e.kind === 'leave-decide') return r.status !== 'pending' ? `Request ${r.status}` : null;
        // Approving the cancellation cancels the request; keeping it clears the ask.
        return r.status === 'cancelled' || !r.cancelRequest?.at ? 'Cancellation decided' : null;
      }
      case 'field-visit': { const p = await tenantOne(FieldPlan, ctx, id, 'status'); return p?.status === 'visited' ? 'Visited' : null; }
      case 'project-task': { const t = await ProjectTask.findOne({ tenantId: ctx.tenantId, assigneeId: ctx.userId, _id: keyPart(1) }).select('status'); return t?.status === 'done' ? 'Task done' : null; }
      case 'payroll': { const r = await PayrollRun.findOne({ tenantId: ctx.tenantId, month: keyPart(1) }).select('status'); return r?.status === 'finalised' ? 'Payroll finalised' : null; }
      case 'calls-waiting': case 'calls-missed': {
        const status = e.kind === 'calls-waiting' ? 'pending' : 'missed';
        const left = await CallLog.countDocuments({ tenantId: ctx.tenantId, deletedAt: null, userId: ctx.userId, status });
        return left === 0 ? (e.kind === 'calls-waiting' ? 'Every waiting call decided' : 'Every missed call called back') : null;
      }
      default: return null; // grouped team counts and anything else: left the list, not proven done by this person
    }
  } catch (err) {
    logger.warn({ err, kind: e.kind }, 'guide verify failed');
    return null;
  }
}

/**
 * Keeps today's plan for the person: new items join it; an item that left the live list is
 * checked against its record and kept as done (with how) or as gone (no proof of the work).
 * While the Super Admin views one branch, the live list holds that branch's work only: an item
 * missing from it may just belong elsewhere, so it is left open, to be settled on the full list.
 */
async function reconcile(ctx, live, c) {
  const partView = Boolean(currentBranchId()) && !branchLocked();
  const day = await GuideDay.findOneAndUpdate(
    { tenantId: ctx.tenantId, userId: ctx.userId, date: c.ymd },
    { $setOnInsert: { tenantId: ctx.tenantId, userId: ctx.userId, date: c.ymd, items: [] } },
    { upsert: true, returnDocument: 'after' },
  );
  const liveKeys = new Map(live.map((i) => [i.key, i]));
  const known = new Set(day.items.map((e) => e.key));
  let changed = false;
  for (const e of day.items) {
    if (e.state !== 'open') continue;
    const now = liveKeys.get(e.key);
    if (now) {
      if (now.priority !== e.priority) { e.priority = now.priority; changed = true; }
      continue;
    }
    if (partView) continue;
    const how = await verify(ctx, e, c);
    e.state = how ? 'done' : 'gone';
    if (how) { e.doneAt = c.now; e.how = how; }
    changed = true;
  }
  for (const i of live) {
    if (known.has(i.key) || i.priority === 'upcoming') continue;
    day.items.push({ key: i.key, kind: i.kind, title: i.title.slice(0, 300), priority: i.priority, recordId: i.record?.id || null, firstSeenAt: c.now, state: 'open' });
    changed = true;
  }
  if (day.items.length > 300) { day.items = day.items.slice(-300); changed = true; }
  if (changed) await day.save();
  return day;
}

const activeSnoozes = (state, now) => new Map(state.snoozed.filter((s) => s.until > now).map((s) => [s.key, s.until]));

/** Today's guidance for the signed-in person. */
export async function today(ctx, { now } = {}) {
  const c = clock(now ? new Date(now) : new Date());
  const [{ items, partial }, state, user] = await Promise.all([
    collect(ctx, c),
    stateOf(ctx),
    User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId }).select('name title'),
  ]);
  sortItems(items);
  const day = await reconcile(ctx, items, c);

  const snoozed = activeSnoozes(state, c.now);
  const dismissed = new Set(state.dismissed.map((d) => d.key));
  const shown = [];
  const hidden = [];
  for (const i of items) {
    if (dismissed.has(i.key)) hidden.push({ key: i.key, title: i.title, kind: i.kind, why: 'dismissed' });
    else if (snoozed.has(i.key)) hidden.push({ key: i.key, title: i.title, kind: i.kind, why: 'snoozed', until: snoozed.get(i.key) });
    else shown.push(i);
  }
  const counts = Object.fromEntries(CLASSES.map((k) => [k, shown.filter((i) => i.priority === k).length]));
  counts.overdue = shown.filter((i) => i.overdueDays > 0).length;
  counts.pending = shown.filter((i) => i.priority !== 'upcoming').reduce((a, i) => a + (i.count || 1), 0);
  const done = day.items.filter((e) => e.state === 'done');
  counts.completed = done.length;
  const byKind = {};
  for (const i of shown) if (i.priority !== 'upcoming') byKind[i.kind] = (byKind[i.kind] || 0) + (i.count || 1);

  const firstVisit = !state.welcomedAt;
  if (firstVisit) await GuideState.updateOne({ _id: state._id }, { $set: { welcomedAt: c.now } });
  const weekAgo = new Date(c.now.getTime() - 7 * 864e5);
  const resume = state.walkthroughs.filter((w) => ['active', 'paused'].includes(w.status) && w.updatedAt > weekAgo).sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;

  return {
    date: c.ymd, time: c.hm,
    user: { id: String(ctx.userId), name: user?.name || ctx.userName, title: user?.title || null, role: ctx.roleName || null, scope: ctx.scope },
    next: nextOf(shown),
    items: shown,
    hidden,
    counts,
    byKind,
    schedule: shown.filter((i) => i.due === c.ymd && i.time).sort((a, b) => a.time.localeCompare(b.time))
      .map((i) => ({ key: i.key, time: i.time, title: i.title, kind: i.kind, to: i.action.to })),
    completed: done.sort((a, b) => b.doneAt - a.doneAt).map((e) => ({ key: e.key, kind: e.kind, title: e.title, how: e.how, at: e.doneAt })),
    progress: { done: done.length, total: done.length + counts.pending },
    partial,
    prefs: prefsOut(state),
    firstVisit,
    resume: resume ? { id: resume.id, step: resume.step, status: resume.status, path: resume.path || null } : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Snooze, dismiss, restore

const SNOOZE = { '1h': 60, '3h': 180 };
export async function snooze(ctx, { key, for: span }) {
  const now = new Date();
  const until = span === 'tomorrow'
    ? new Date(`${new Date(now.getTime() + 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}T09:00:00+05:30`)
    : new Date(now.getTime() + SNOOZE[span] * 60_000);
  const s = await stateOf(ctx);
  s.snoozed = [...s.snoozed.filter((x) => x.key !== key && x.until > now), { key, until }].slice(-200);
  await s.save();
  emitToUser(ctx.userId, 'changed', { entity: 'guide' });
  return { key, until };
}

export async function dismiss(ctx, { key }) {
  const s = await stateOf(ctx);
  const cutoff = new Date(Date.now() - 60 * 864e5);
  s.dismissed = [...s.dismissed.filter((x) => x.key !== key && x.at > cutoff), { key, at: new Date() }].slice(-300);
  await s.save();
  emitToUser(ctx.userId, 'changed', { entity: 'guide' });
  return { key };
}

export async function restore(ctx, { key }) {
  const s = await stateOf(ctx);
  s.snoozed = s.snoozed.filter((x) => x.key !== key);
  s.dismissed = s.dismissed.filter((x) => x.key !== key);
  await s.save();
  emitToUser(ctx.userId, 'changed', { entity: 'guide' });
  return { key };
}

// ---------------------------------------------------------------------------------------------
// Preferences and walkthrough progress

const prefsOut = (s) => ({ mode: s.mode, voice: s.voice, lang: s.lang });

export async function getPrefs(ctx) { return prefsOut(await stateOf(ctx)); }

export async function setPrefs(ctx, patch) {
  const s = await stateOf(ctx);
  for (const k of ['mode', 'voice', 'lang']) if (patch[k] !== undefined) s[k] = patch[k];
  await s.save();
  emitToUser(ctx.userId, 'changed', { entity: 'guide' });
  return prefsOut(s);
}

export async function walkthroughs(ctx) {
  const s = await stateOf(ctx);
  return s.walkthroughs.map((w) => ({ id: w.id, step: w.step, status: w.status, path: w.path || null, updatedAt: w.updatedAt }));
}

export async function saveWalkthrough(ctx, id, { step, status, path }) {
  const s = await stateOf(ctx);
  const rest = s.walkthroughs.filter((w) => w.id !== id);
  // One walkthrough runs at a time: starting one pauses any other that was active.
  if (status === 'active') for (const w of rest) if (w.status === 'active') w.status = 'paused';
  s.walkthroughs = [...rest, { id, step, status, path: path || null, updatedAt: new Date() }].slice(-50);
  await s.save();
  return { id, step, status, path: path || null };
}

// ---------------------------------------------------------------------------------------------
// End-of-day summary from verified work

export async function daySummary(ctx, { date }) {
  const c = clock();
  const ymd = date || c.ymd;
  if (ymd > c.ymd) throw ApiError.badRequest('That day has not happened yet');
  if (ymd === c.ymd) await today(ctx); // brings today's plan up to date first
  const day = await GuideDay.findOne({ tenantId: ctx.tenantId, userId: ctx.userId, date: ymd });
  const items = day?.items || [];
  const pick = (state) => items.filter((e) => e.state === state).map((e) => ({ key: e.key, kind: e.kind, title: e.title, how: e.how || null, at: e.doneAt || null, priority: e.priority }));
  const done = pick('done');
  const open = pick('open');
  return {
    date: ymd,
    done,
    open,
    goneWithoutProof: items.filter((e) => e.state === 'gone').length,
    counts: { done: done.length, open: open.length, criticalOpen: open.filter((e) => e.priority === 'critical').length },
  };
}

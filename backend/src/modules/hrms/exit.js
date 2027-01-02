import mongoose from 'mongoose';
import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { parsePaging, pageMeta } from '../../utils/query.js';
import { HrProfile } from '../hr/models.js';
import { Branch } from '../branches/index.js';
import { employeeOf } from './documents.js';
import { peopleNamed } from './common.js';
import { openConfidentialFile } from './confidential.js';
import { Resignation, ExitEvent, ExitInterview, ExitClearanceItem } from './exit-models.js';
import {
  REASONS, STATUSES, OPEN_STATUSES, LIMITS, EXIT_KIND, reasonLabel, statusLabel, DEFAULT_SETTINGS,
} from './exit-catalog.js';
import {
  isSuperAdmin, selfFilter, findCase, auditFirst, recordEvent, tellHr, superAdminIds, refreshHr, nextCaseNo, claimFiles, releaseFiles, fileMeta,
  today, sid, addDays,
} from './exit-common.js';
import { getExitSettings } from './exit-settings.js';
import { noticeOf } from './exit-calc.js';
import { clearanceFor, clearanceOfCase, createItems, narrowByPerson } from './exit-clearance.js';
import { buildTracker, lettersOf, accountOf } from './exit-tracker.js';
import { readSettlement } from './exit-registry.js';
import { RECOVERY_NOTICE } from './assets-api.js';

/**
 * Resignations (docs/HRMS_PLAN.md H4, brief 5): record, review, approve, notes, notice waiver, withdrawal, papers.
 * HR and the Super Admin only (hrms.manage); the employee whose resignation it is, their manager and every other
 * employee see and are told nothing. Every change is ONE atomic update that names the state it was read in, so two
 * people acting at once do not both win, and a stale snapshot is never applied later.
 */

const KIND = EXIT_KIND;
const link = (r) => `/hrms/exits?exit=${sid(r)}`;
const unprocessable = (field, message) => new ApiError(422, 'VALIDATION_ERROR', message, { formErrors: [], fieldErrors: { [field]: [message] } });
/** What a person is called in a notice to HR: the name, never the reason or anything typed about the case. */
const nameOf = async (ctx, userId) => (await peopleNamed(ctx.tenantId, [userId])).get(String(userId))?.name || 'An employee';

// =====================================================================================================
// Shaping
// =====================================================================================================

/** The employees of some cases with their code, branch and sign-in state. */
export async function employeesOf(ctx, cases) {
  const ids = [...new Set(cases.map((c) => String(c.userId)))];
  const [users, profiles] = await Promise.all([
    User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name title email status branchId').setOptions({ withDeleted: true }).lean(),
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: ids } }).select('userId employeeCode department joinDate').lean(),
  ]);
  const branches = await Branch.find({ tenantId: ctx.tenantId, _id: { $in: users.map((u) => u.branchId).filter(Boolean) } }).select('name').setOptions({ withDeleted: true }).lean();
  const prof = new Map(profiles.map((p) => [String(p.userId), p]));
  const branch = new Map(branches.map((b) => [String(b._id), { id: sid(b), name: b.name }]));
  return new Map(users.map((u) => {
    const p = prof.get(String(u._id));
    return [String(u._id), {
      id: sid(u), name: u.name, title: u.title || null, email: u.email, status: u.status, employeeCode: p?.employeeCode || null, department: p?.department || null,
      joinDate: p?.joinDate || null, branch: u.branchId ? branch.get(String(u.branchId)) || null : null,
    }];
  }));
}

/** A row of the list: no text anyone typed, no notes. */
export function listItem(c, emp, clearance, t, who) {
  const n = noticeOf(c, t);
  return {
    id: sid(c), caseNo: c.caseNo, status: c.status, statusLabel: statusLabel(c.status), open: c.open, sample: Boolean(c.sample),
    employee: emp || null, recordedBy: who(c.recordedBy), recordedAt: c.createdAt,
    receivedOn: c.receivedOn, resignationDate: c.resignationDate, proposedLastDay: c.proposedLastDay, confirmedLastDay: c.confirmedLastDay || null,
    lastWorkingDay: c.lastDay, lastDayKind: n.kind, daysLeft: n.daysLeft, noticeState: n.state, noticeDays: c.noticePeriodDays, noticeWaived: n.waived,
    reason: { category: c.reasonCategory, label: reasonLabel(c.reasonCategory) },
    clearance: clearance?.progress || null,
  };
}

/** The chips of the list: a count per status, and the overdue ones. Counts follow the same rule as the list (never the caller's own case). */
async function counts(ctx, base) {
  const t = today();
  const [byStatus, overdue] = await Promise.all([
    Resignation.aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    Resignation.countDocuments({ ...base, open: true, lastDay: { $lt: t } }),
  ]);
  const by = Object.fromEntries(STATUSES.map((s) => [s.key, byStatus.find((x) => x._id === s.key)?.n || 0]));
  return { ...by, all: Object.values(by).reduce((a, b) => a + b, 0), open: by.recorded + by.under_review + by.approved, overdue };
}

export async function list(ctx, { status, q, branchId, overdue, page, limit }) {
  const base = { tenantId: ctx.tenantId, ...selfFilter(ctx) };
  const narrowed = await narrowByPerson(ctx, { q, branchId });
  const scoped = narrowed ? { ...base, $and: [narrowed] } : base;
  const t = today();
  const filter = { ...scoped, ...(status ? { status } : {}), ...(overdue ? { open: true, lastDay: { $lt: t } } : {}) };
  const paging = parsePaging({ page, limit });
  const [cases, total, chips] = await Promise.all([
    Resignation.find(filter).sort({ open: -1, lastDay: 1, createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    Resignation.countDocuments(filter),
    counts(ctx, scoped),
  ]);
  const [emps, clearance, names] = await Promise.all([
    employeesOf(ctx, cases), clearanceFor(ctx, cases), peopleNamed(ctx.tenantId, cases.map((c) => c.recordedBy)),
  ]);
  return {
    data: {
      items: cases.map((c) => listItem(c, emps.get(String(c.userId)), clearance.get(String(c._id)), t, (id) => names.get(String(id)) || null)),
      counts: chips,
      statuses: STATUSES.map((s) => ({ key: s.key, label: s.label })),
      reasons: REASONS,
      today: t,
    },
    meta: pageMeta(total, paging),
  };
}

const person = (people, id) => (id ? people.get(String(id)) || { id: String(id), name: 'Former employee', title: null } : null);

/**
 * The whole case, for the case page: the employee, the dates and the notice, the reason and papers, review and
 * approval, the management notes, the clearance with its counted progress, the interview (status only: its texts
 * are read through their own audited route), what is still held, the settlement, the letters, the computed tracker
 * and the history. The caller audits the look FIRST (`GET /hrms/exits/:id`).
 */
export async function detail(ctx, r) {
  const t = today();
  const [emps, clearance, interview, settlement, letters, account, events] = await Promise.all([
    employeesOf(ctx, [r]),
    clearanceOfCase(ctx, r, { detail: true, sync: true }),
    ExitInterview.findOne({ tenantId: ctx.tenantId, resignationId: r._id }).lean(),
    readSettlement(ctx, r),
    lettersOf(ctx, r),
    accountOf(ctx, r),
    ExitEvent.find({ tenantId: ctx.tenantId, resignationId: r._id }).sort({ at: -1, _id: -1 }).limit(LIMITS.events).lean(),
  ]);
  const who = await peopleNamed(ctx.tenantId, [
    r.recordedBy, r.reviewedBy, r.approvedBy, r.withdrawnBy, r.closing?.completedBy, r.closing?.forcedBy, r.noticeWaiver?.waivedBy, interview?.conductedBy,
    ...r.managementNotes.map((m) => m.by), ...events.map((e) => e.by),
  ]);
  const settings = await getExitSettings(ctx);
  const n = noticeOf(r, t);
  const sa = isSuperAdmin(ctx);
  const open = OPEN_STATUSES.includes(r.status);
  const held = clearance.items.find((i) => i.key === 'work_handover')?.counts || { leads: 0, customers: 0, tasks: 0 };
  return {
    id: sid(r), caseNo: r.caseNo, status: r.status, statusLabel: statusLabel(r.status), open: r.open, sample: Boolean(r.sample),
    employee: emps.get(String(r.userId)) || null,
    recordedBy: person(who, r.recordedBy), recordedAt: r.createdAt, updatedAt: r.updatedAt,
    receivedOn: r.receivedOn, resignationDate: r.resignationDate, proposedLastDay: r.proposedLastDay, confirmedLastDay: r.confirmedLastDay || null, lastWorkingDay: r.lastDay,
    reason: { category: r.reasonCategory, label: reasonLabel(r.reasonCategory), text: r.reasonText || null },
    remarks: r.remarks || null,
    notice: {
      ...n, defaultDays: r.noticeDefaultDays ?? settings.noticeDays, overridden: r.noticeOverrideReason !== undefined && r.noticeOverrideReason !== null && r.noticeOverrideReason !== '',
      overrideReason: r.noticeOverrideReason || null,
      waiver: r.noticeWaiver ? { by: person(who, r.noticeWaiver.waivedBy), at: r.noticeWaiver.at, reason: r.noticeWaiver.reason, newLastDay: r.noticeWaiver.newLastDay, previousLastDay: r.noticeWaiver.previousLastDay } : null,
    },
    supportingFiles: await fileMeta(ctx, r.supportingFileIds),
    review: r.reviewedAt ? { by: person(who, r.reviewedBy), at: r.reviewedAt, notes: r.reviewNotes || null } : null,
    approval: r.approvedAt ? { by: person(who, r.approvedBy), at: r.approvedAt, notes: r.approvalNotes || null } : null,
    managementNotes: r.managementNotes.map((m) => ({ id: sid(m), by: person(who, m.by), at: m.at, text: m.text })),
    withdrawal: r.status === 'withdrawn' ? { by: person(who, r.withdrawnBy), at: r.withdrawnAt, reason: r.withdrawnReason || null } : null,
    closing: r.status === 'completed' ? {
      completedBy: person(who, r.closing.completedBy), completedAt: r.closing.completedAt, forced: Boolean(r.closing.forcedBy),
      forcedBy: person(who, r.closing.forcedBy), forcedReason: r.closing.forcedReason || null, bypassed: r.closing.bypassed || [],
    } : null,
    clearance: { items: clearance.items, progress: clearance.progress, recoveryNotice: RECOVERY_NOTICE },
    interview: interview ? { status: interview.status, scheduledFor: interview.scheduledFor, conductedOn: interview.conductedOn, conductedBy: person(who, interview.conductedBy) } : null,
    handover: { leads: held.leads, customers: held.customers, tasks: held.tasks },
    settlement: { registered: settlement.registered, state: settlement.state, label: settlement.label, paid: settlement.paid },
    letters,
    account,
    tracker: buildTracker(r, { clearance, interview, settlement, letters, account, today: t }),
    events: events.map((e) => ({ id: sid(e), type: e.type, at: e.at, by: person(who, e.by), summary: e.summary })),
    can: {
      edit: ['recorded', 'under_review'].includes(r.status),
      review: r.status === 'recorded' && (sa || String(r.recordedBy) !== String(ctx.userId)),
      approve: r.status === 'under_review' && sa,
      waiveNotice: r.status === 'approved' && sa,
      addNote: open,
      withdraw: open,
      complete: r.status === 'approved',
      forceComplete: r.status === 'approved' && sa,
    },
    options: { reasons: REASONS, noticeDefault: DEFAULT_SETTINGS.noticeDays },
  };
}

/** The look at a case: recorded first, then given. */
export async function get(ctx, id) {
  const r = await findCase(ctx, id);
  await auditFirst(ctx, 'hrms.exit.view', { entityId: r._id, summary: `Resignation ${r.caseNo} was opened` });
  return detail(ctx, r);
}

// =====================================================================================================
// Recording and editing
// =====================================================================================================

/** The dates of a case, in order: resigned, then received (not in the future), then a last day no earlier than the resignation and no more than two years on. */
function assertDates({ receivedOn, resignationDate, proposedLastDay }, t) {
  if (receivedOn > t) throw unprocessable('receivedOn', 'The letter cannot have been received in the future');
  if (resignationDate > receivedOn) throw unprocessable('resignationDate', 'The resignation date cannot be after the day the letter was received');
  if (proposedLastDay < resignationDate) throw unprocessable('proposedLastDay', 'The proposed last working day cannot be before the resignation date');
  if (proposedLastDay > addDays(resignationDate, LIMITS.maxLastDayDays)) throw unprocessable('proposedLastDay', 'The proposed last working day is too far from the resignation date');
}

/** The notice of a case: the company's default, or HR's own number for this case, which needs a reason. */
function noticeFor({ asked, reason, settings }) {
  if (asked === undefined || asked === null || asked === settings.noticeDays) return { days: settings.noticeDays, reason: null };
  if (!reason || reason.trim().length < 3) throw unprocessable('noticeReason', `The company's notice period is ${settings.noticeDays} days. Say why this case has ${asked}.`);
  return { days: asked, reason: reason.trim() };
}

const needsText = (category, text) => {
  if (category === 'other' && !(text || '').trim()) throw unprocessable('reasonText', 'Say in a few words why they are leaving');
};

/** Records a resignation for an employee (HR or the Super Admin on their behalf: a letter, an email, a word). */
export async function create(ctx, input, { sample = false } = {}) {
  const user = await employeeOf(ctx, input.userId);
  if (user.status !== 'active') throw ApiError.badRequest(`${user.name} is not an active employee, so there is nothing to resign from.`);
  if (String(user._id) === String(ctx.userId) && !isSuperAdmin(ctx)) throw ApiError.forbidden('You cannot record your own resignation. Ask a colleague in HR or the Super Admin.');
  const t = today();
  const dates = { receivedOn: input.receivedOn || t, resignationDate: input.resignationDate, proposedLastDay: input.proposedLastDay };
  assertDates(dates, t);
  needsText(input.reasonCategory, input.reasonText);
  const settings = await getExitSettings(ctx);
  const notice = noticeFor({ asked: input.noticeDays, reason: input.noticeReason, settings });
  const open = await Resignation.findOne({ tenantId: ctx.tenantId, userId: user._id, open: true }).select('caseNo').lean();
  if (open) throw ApiError.conflict(`${user.name} already has an open resignation (${open.caseNo}). Withdraw or complete it first.`);

  const _id = new mongoose.Types.ObjectId();
  const ref = { kind: KIND, id: _id };
  const claimed = await claimFiles(ctx, input.fileIds, ref, { max: LIMITS.supportingFiles });
  let r;
  try {
    const no = await nextCaseNo(ctx);
    r = await Resignation.create({
      _id, tenantId: ctx.tenantId, ...no, userId: user._id, recordedBy: ctx.userId, ...dates, confirmedLastDay: null, lastDay: dates.proposedLastDay,
      reasonCategory: input.reasonCategory, reasonText: input.reasonText || undefined, noticePeriodDays: notice.days, noticeDefaultDays: settings.noticeDays,
      noticeOverrideReason: notice.reason || undefined, supportingFileIds: claimed, remarks: input.remarks || undefined, sample,
    });
  } catch (err) {
    await releaseFiles(ctx, claimed, ref);
    // Two people recording a resignation for the same person at the same moment: the partial unique index lets one in.
    if (err?.code === 11000 && /one_open_exit|userId/.test(String(err.message))) throw ApiError.conflict(`${user.name} already has an open resignation. Withdraw or complete it first.`);
    throw err;
  }
  await createItems(ctx, r).catch(() => {}); // a missing item is made when the case is read (ensureItems)
  await recordEvent(ctx, r, 'recorded', { summary: `Recorded the resignation of ${user.name}, last working day proposed ${r.proposedLastDay}`, details: { userId: sid(user) }, changes: { userId: sid(user), reason: r.reasonCategory, proposedLastDay: r.proposedLastDay } });
  await tellHr(ctx, r, { type: 'hrms.exit.new', title: 'A resignation was recorded', body: `${r.caseNo}: ${user.name}`, link: link(r) }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: r.userId });
  return detail(ctx, r);
}

/** Edits a case before it is approved. An edit of a reviewed case puts it back to "recorded": the review was of what was read before. */
export async function update(ctx, id, input) {
  const r = await findCase(ctx, id);
  if (!['recorded', 'under_review'].includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: it can no longer be edited. Notes, clearance, the interview, the letters and the closing are still open.`);
  const t = today();
  const next = {
    receivedOn: input.receivedOn ?? r.receivedOn, resignationDate: input.resignationDate ?? r.resignationDate, proposedLastDay: input.proposedLastDay ?? r.proposedLastDay,
    reasonCategory: input.reasonCategory ?? r.reasonCategory,
    reasonText: input.reasonText === undefined ? r.reasonText || null : input.reasonText,
    remarks: input.remarks === undefined ? r.remarks || null : input.remarks,
  };
  assertDates(next, t);
  needsText(next.reasonCategory, next.reasonText);
  const settings = await getExitSettings(ctx);
  let notice = { days: r.noticePeriodDays, reason: r.noticeOverrideReason || null };
  if (input.noticeDays !== undefined) notice = noticeFor({ asked: input.noticeDays, reason: input.noticeReason ?? r.noticeOverrideReason, settings });
  const changes = {};
  for (const k of ['receivedOn', 'resignationDate', 'proposedLastDay', 'reasonCategory']) if (next[k] !== r[k]) changes[k] = { from: r[k], to: next[k] };
  if ((next.reasonText || '') !== (r.reasonText || '')) changes.reasonText = 'changed';
  if ((next.remarks || '') !== (r.remarks || '')) changes.remarks = 'changed';
  if (notice.days !== r.noticePeriodDays || (notice.reason || '') !== (r.noticeOverrideReason || '')) changes.noticeDays = { from: r.noticePeriodDays, to: notice.days };
  if (!Object.keys(changes).length) {
    // Nothing changes, so nothing is written; but the whole case is given back, which is a look like any other.
    await auditFirst(ctx, 'hrms.exit.view', { entityId: r._id, summary: `Resignation ${r.caseNo} was opened` });
    return detail(ctx, r);
  }
  const set = {
    receivedOn: next.receivedOn, resignationDate: next.resignationDate, proposedLastDay: next.proposedLastDay, lastDay: next.proposedLastDay, reasonCategory: next.reasonCategory,
    noticePeriodDays: notice.days, noticeDefaultDays: settings.noticeDays, status: 'recorded', reviewedBy: null, reviewedAt: null,
  };
  const unset = {
    ...(next.reasonText ? {} : { reasonText: 1 }), ...(next.remarks ? {} : { remarks: 1 }), ...(notice.reason ? {} : { noticeOverrideReason: 1 }), reviewNotes: 1,
  };
  if (next.reasonText) set.reasonText = next.reasonText;
  if (next.remarks) set.remarks = next.remarks;
  if (notice.reason) set.noticeOverrideReason = notice.reason;
  const saved = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, status: r.status, editRev: r.editRev },
    { $set: set, $unset: unset, $inc: { editRev: 1 } },
    { returnDocument: 'after' },
  );
  if (!saved) throw ApiError.conflict('This resignation was changed by someone else a moment ago. Open it again and retry.');
  await recordEvent(ctx, saved, 'edited', { summary: `Edited the resignation${r.status === 'under_review' ? ' (the review was cleared: it must be reviewed again)' : ''}`, changes });
  await refreshHr(ctx, { leaver: saved.userId });
  return detail(ctx, saved);
}

// =====================================================================================================
// Review, approval, notes, waiver, withdrawal
// =====================================================================================================

/** HR's review: accepts and acknowledges the resignation. Not by the person who recorded it, unless they are the Super Admin (two people see every case). */
export async function review(ctx, id, { notes } = {}) {
  const r = await findCase(ctx, id);
  if (r.status !== 'recorded') throw ApiError.conflict(r.status === 'under_review' ? 'This resignation has been reviewed already.' : `This resignation is ${statusLabel(r.status).toLowerCase()}: it cannot be reviewed.`);
  if (String(r.recordedBy) === String(ctx.userId) && !isSuperAdmin(ctx)) throw ApiError.forbidden('A resignation is reviewed by someone other than the person who recorded it, or by the Super Admin.');
  const saved = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, status: 'recorded', editRev: r.editRev },
    { $set: { status: 'under_review', reviewedBy: ctx.userId, reviewedAt: new Date(), ...(notes ? { reviewNotes: notes } : {}) } },
    { returnDocument: 'after' },
  );
  if (!saved) throw ApiError.conflict('This resignation was changed by someone else a moment ago. Open it again and retry.');
  await recordEvent(ctx, saved, 'reviewed', { summary: 'HR reviewed the resignation', changes: { status: { from: 'recorded', to: 'under_review' } } });
  const name = await nameOf(ctx, saved.userId);
  await tellHr(ctx, saved, { type: 'hrms.exit.review', title: 'A resignation awaits approval', body: `${saved.caseNo}: ${name}`, link: link(saved) }, { to: await superAdminIds(ctx.tenantId).then((ids) => ids.filter((i) => i !== String(ctx.userId))) });
  await refreshHr(ctx, { leaver: saved.userId });
  return detail(ctx, saved);
}

/** The Super Admin's approval, which confirms the last working day (no earlier than the resignation date or today). */
export async function approve(ctx, id, { confirmedLastDay, notes } = {}) {
  const r = await findCase(ctx, id);
  if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin approves a resignation.');
  if (r.status !== 'under_review') throw ApiError.conflict(r.status === 'recorded' ? 'HR must review this resignation before it is approved.' : `This resignation is ${statusLabel(r.status).toLowerCase()}: it cannot be approved.`);
  const day = confirmedLastDay || r.proposedLastDay;
  const t = today();
  if (day < r.resignationDate) throw unprocessable('confirmedLastDay', 'The last working day cannot be before the resignation date');
  if (day < t) throw unprocessable('confirmedLastDay', 'The last working day cannot be before today');
  if (day > addDays(r.resignationDate, LIMITS.maxLastDayDays)) throw unprocessable('confirmedLastDay', 'The last working day is too far from the resignation date');
  const saved = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, status: 'under_review', editRev: r.editRev },
    { $set: { status: 'approved', approvedBy: ctx.userId, approvedAt: new Date(), confirmedLastDay: day, lastDay: day, ...(notes ? { approvalNotes: notes } : {}) } },
    { returnDocument: 'after' },
  );
  if (!saved) throw ApiError.conflict('This resignation was changed by someone else a moment ago. Open it again and retry.');
  await recordEvent(ctx, saved, 'approved', {
    summary: `The Super Admin approved the resignation: last working day ${day}`, changes: { status: { from: 'under_review', to: 'approved' }, confirmedLastDay: { from: r.proposedLastDay, to: day } },
  });
  const name = await nameOf(ctx, saved.userId);
  await tellHr(ctx, saved, { type: 'hrms.exit.approved', title: 'A resignation was approved', body: `${saved.caseNo}: ${name}, last working day ${day}`, link: link(saved) }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: saved.userId });
  return detail(ctx, saved);
}

/** A note of the management discussion: HR and the Super Admin only. Returns the notes. */
export async function addNote(ctx, id, { text }) {
  const r = await findCase(ctx, id);
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: no more notes can be added.`);
  const saved = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, open: true, [`managementNotes.${LIMITS.managementNotes - 1}`]: { $exists: false } },
    { $push: { managementNotes: { by: ctx.userId, at: new Date(), text } } },
    { returnDocument: 'after' },
  );
  if (!saved) throw ApiError.conflict(`A resignation holds up to ${LIMITS.managementNotes} notes, or it was closed a moment ago.`);
  await recordEvent(ctx, saved, 'note_added', { summary: 'A management note was added', details: { count: saved.managementNotes.length }, changes: { notes: saved.managementNotes.length } });
  await refreshHr(ctx, { leaver: saved.userId });
  const who = await peopleNamed(ctx.tenantId, saved.managementNotes.map((m) => m.by));
  return { notes: saved.managementNotes.map((m) => ({ id: sid(m), by: person(who, m.by), at: m.at, text: m.text })) };
}

/**
 * The Super Admin waives (part of) the notice: a new, EARLIER last working day, with a reason. Only an approved case
 * has a confirmed day to shorten. The notice days left are then read from the new day.
 */
export async function waiveNotice(ctx, id, { newLastDay, reason }) {
  const r = await findCase(ctx, id);
  if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin waives the notice period.');
  if (r.status !== 'approved') throw ApiError.conflict(r.status === 'completed' || r.status === 'withdrawn' ? `This resignation is ${r.status}.` : 'The notice can be waived once the Super Admin has approved the resignation and confirmed a last working day.');
  const t = today();
  if (newLastDay < r.resignationDate) throw unprocessable('newLastDay', 'The last working day cannot be before the resignation date');
  if (newLastDay < t) throw unprocessable('newLastDay', 'The last working day cannot be before today');
  if (newLastDay >= r.lastDay) throw unprocessable('newLastDay', `A waiver gives an earlier last working day than the current one (${r.lastDay})`);
  const saved = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, status: 'approved', lastDay: r.lastDay },
    { $set: { confirmedLastDay: newLastDay, lastDay: newLastDay, noticeWaiver: { waivedBy: ctx.userId, reason, newLastDay, previousLastDay: r.lastDay, at: new Date() } } },
    { returnDocument: 'after' },
  );
  if (!saved) throw ApiError.conflict('This resignation was changed by someone else a moment ago. Open it again and retry.');
  await recordEvent(ctx, saved, 'notice_waived', { summary: `The Super Admin waived the notice: last working day ${r.lastDay} becomes ${newLastDay}`, changes: { lastDay: { from: r.lastDay, to: newLastDay } } });
  const name = await nameOf(ctx, saved.userId);
  await tellHr(ctx, saved, { type: 'hrms.exit.waived', title: 'A notice period was waived', body: `${saved.caseNo}: ${name}, last working day ${newLastDay}`, link: link(saved) }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: saved.userId });
  return detail(ctx, saved);
}

/** Withdraws a case (HR or the Super Admin, with a reason). It reopens nothing else: no account, asset or handover is touched. The person may be recorded again later. */
export async function withdraw(ctx, id, { reason }) {
  const r = await findCase(ctx, id);
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: it cannot be withdrawn.`);
  const saved = await Resignation.findOneAndUpdate(
    {
      tenantId: ctx.tenantId, _id: r._id, status: r.status, open: true,
      $or: [{ 'closing.claimedAt': null }, { 'closing.claimedAt': { $lt: new Date(Date.now() - 120_000) } }], // not while it is being completed
    },
    { $set: { status: 'withdrawn', open: false, withdrawnBy: ctx.userId, withdrawnAt: new Date(), withdrawnReason: reason } },
    { returnDocument: 'after' },
  );
  if (!saved) throw ApiError.conflict('This resignation was changed by someone else a moment ago, or it is being completed. Open it again and retry.');
  await recordEvent(ctx, saved, 'withdrawn', { summary: 'The resignation was withdrawn', changes: { status: { from: r.status, to: 'withdrawn' } } });
  const name = await nameOf(ctx, saved.userId);
  await tellHr(ctx, saved, { type: 'hrms.exit.withdrawn', title: 'A resignation was withdrawn', body: `${saved.caseNo}: ${name}`, link: link(saved) }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: saved.userId });
  return detail(ctx, saved);
}

// =====================================================================================================
// Papers
// =====================================================================================================

/** Puts uploaded papers (purpose hr.exit) on the case. */
export async function addFiles(ctx, id, { fileIds }) {
  const r = await findCase(ctx, id);
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: no more papers can be added.`);
  const ref = { kind: KIND, id: r._id };
  const unique = [...new Set(fileIds.map(String))];
  if ((r.supportingFileIds?.length || 0) + unique.length > LIMITS.supportingFiles) throw ApiError.badRequest(`A resignation holds up to ${LIMITS.supportingFiles} papers`);
  const claimed = await claimFiles(ctx, unique, ref, { max: LIMITS.supportingFiles });
  const saved = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, open: true, [`supportingFileIds.${LIMITS.supportingFiles - claimed.length}`]: { $exists: false } },
    { $push: { supportingFileIds: { $each: claimed } } },
    { returnDocument: 'after' },
  );
  if (!saved) {
    await releaseFiles(ctx, claimed, ref);
    throw ApiError.conflict('The papers were not added: the resignation is full or was closed a moment ago.');
  }
  await recordEvent(ctx, saved, 'files_added', { summary: `${claimed.length} paper${claimed.length === 1 ? '' : 's'} added`, changes: { added: claimed.length } });
  await refreshHr(ctx, { leaver: saved.userId });
  return { files: await fileMeta(ctx, saved.supportingFileIds) };
}

/** Opens one paper of the case (a supporting paper or the evidence of a clearance item) through the audited opener: a link that works for five minutes, never cached. */
export async function openFile(ctx, id, fileId) {
  const r = await findCase(ctx, id);
  const wanted = String(fileId);
  let belongs = (r.supportingFileIds || []).some((f) => String(f) === wanted);
  if (!belongs && mongoose.isValidObjectId(wanted)) belongs = Boolean(await ExitClearanceItem.exists({ tenantId: ctx.tenantId, resignationId: r._id, evidenceFileIds: new mongoose.Types.ObjectId(wanted) }));
  if (!belongs) throw ApiError.notFound('File not found');
  return openConfidentialFile(ctx, wanted, { entity: KIND, entityId: r._id, action: 'hrms.exit.file', summary: `Opened a paper of ${r.caseNo}` });
}

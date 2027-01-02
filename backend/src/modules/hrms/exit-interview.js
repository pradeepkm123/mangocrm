import { ApiError } from '../../utils/errors.js';
import { ExitInterview } from './exit-models.js';
import { OPEN_STATUSES, REHIRE, statusLabel } from './exit-catalog.js';
import { findCase, auditFirst, recordEvent, tellHr, refreshHr, sid, today } from './exit-common.js';
import { peopleNamed, ymdIST, fmtWhen } from './common.js';
import { managerIds } from './assets-common.js';
import { employeesOf } from './exit.js';

/**
 * The exit interview (docs/HRMS_PLAN.md H4, brief 6.2): one per case, HR and the Super Admin only. Everything said
 * in it is confidential: reading it is audited BEFORE it is answered (and refused if the entry cannot be written),
 * the private notes come back only when asked for (`include=notes`, audited again), and what is saved or scheduled
 * answers with the status alone, never with the words. The audit entries hold the case number and the names of the
 * fields, never a word of what was said. Finishing it clears the "exit interview" item of the clearance by itself.
 */

const unprocessable = (field, message) => new ApiError(422, 'VALIDATION_ERROR', message, { formErrors: [], fieldErrors: { [field]: [message] } });
const TEXTS = ['reasonForLeaving', 'experience', 'managementFeedback', 'workplaceConcerns', 'suggestions', 'confidentialNotes'];

/** The interview as a page shows its status: no words. */
async function statusView(ctx, iv, { changed } = {}) {
  if (!iv) return null;
  const who = await peopleNamed(ctx.tenantId, [iv.conductedBy]);
  return {
    status: iv.status, scheduledFor: iv.scheduledFor || null, conductedOn: iv.conductedOn || null, conductedBy: iv.conductedBy ? who.get(String(iv.conductedBy)) || null : null,
    completedAt: iv.completedAt || null, updatedAt: iv.updatedAt || null, ...(changed ? { changed } : {}),
  };
}

/** The interviewer: an active holder of hrms.manage (they will hear what was said), never the person who is leaving (an HR person's own exit interview is not theirs to hold). */
async function assertInterviewer(ctx, r, userId) {
  if (String(userId) === String(r.userId)) throw unprocessable('conductedBy', 'The interviewer must be someone other than the person who is leaving');
  if (!(await managerIds(ctx.tenantId)).includes(String(userId))) throw unprocessable('conductedBy', 'The interviewer must be someone in HR or the Super Admin');
}

/** Reads the interview: audited first; the private notes only with include=notes (audited again, before they are read). */
export async function getInterview(ctx, id, { include } = {}) {
  const r = await findCase(ctx, id);
  await auditFirst(ctx, 'hrms.exit.interview.view', { entityId: r._id, summary: `Exit interview of ${r.caseNo} was opened` });
  const withNotes = include === 'notes';
  if (withNotes) await auditFirst(ctx, 'hrms.exit.interview.notes', { entityId: r._id, summary: `Private notes of the exit interview of ${r.caseNo} were opened` });
  const q = ExitInterview.findOne({ tenantId: ctx.tenantId, resignationId: r._id });
  if (withNotes) q.select('+confidentialNotes');
  const iv = await q.lean();
  // The case is named by its person and last working day (a panel opened from a list page that does not hold this case has no row to take them from): the
  // person is already named in the lists HR reads, and this read is the one that is recorded, so nothing more is read or recorded for it.
  const emp = (await employeesOf(ctx, [r])).get(String(r.userId));
  const base = {
    case: { id: sid(r), caseNo: r.caseNo, status: r.status, lastWorkingDay: r.lastDay, employee: emp ? { id: emp.id, name: emp.name, employeeCode: emp.employeeCode } : null },
    rehireOptions: REHIRE, canEdit: OPEN_STATUSES.includes(r.status),
  };
  if (!iv) return { ...base, interview: null };
  const view = await statusView(ctx, iv);
  return {
    ...base,
    interview: {
      ...view, reasonForLeaving: iv.reasonForLeaving || null, experience: iv.experience || null, managementFeedback: iv.managementFeedback || null,
      workplaceConcerns: iv.workplaceConcerns || null, suggestions: iv.suggestions || null, rehireEligible: iv.rehireEligible || null,
      ...(withNotes ? { confidentialNotes: iv.confidentialNotes || null } : {}),
    },
  };
}

/** Puts one interview row in place (made on first use; two requests at once make one), refusing a row that changed since it was read. */
async function write(ctx, r, existing, set, extra = {}) {
  const base = { tenantId: ctx.tenantId, resignationId: r._id };
  try {
    if (!existing) {
      return await ExitInterview.findOneAndUpdate(base, { $set: set, $setOnInsert: { userId: r.userId, sample: Boolean(r.sample), ...extra } }, { upsert: true, returnDocument: 'after' });
    }
    return await ExitInterview.findOneAndUpdate({ ...base, updatedAt: existing.updatedAt }, { $set: set }, { returnDocument: 'after' });
  } catch (err) {
    if (err?.code === 11000) return null;
    throw err;
  }
}

const changedAgo = () => ApiError.conflict('The interview was changed by someone else a moment ago. Open it again and retry.');

/** Saves what was said (any part of it), and finishes it when asked: the reason for leaving, the day and the rehire answer are then needed. */
export async function saveInterview(ctx, id, input) {
  const r = await findCase(ctx, id);
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: its exit interview can no longer be changed.`);
  const existing = await ExitInterview.findOne({ tenantId: ctx.tenantId, resignationId: r._id }).select('+confidentialNotes').lean();
  const t = today();
  const set = {};
  const fields = [];
  const put = (k, v) => {
    const cur = existing?.[k] ?? null;
    const next = v === undefined ? cur : v;
    if ((next ?? null) === (cur ?? null)) return;
    set[k] = next;
    fields.push(k);
  };
  for (const k of TEXTS) if (input[k] !== undefined) put(k, input[k] || null);
  if (input.rehireEligible !== undefined) put('rehireEligible', input.rehireEligible);
  if (input.conductedOn !== undefined) {
    if (input.conductedOn) {
      if (input.conductedOn > t) throw unprocessable('conductedOn', 'The interview cannot have been held in the future');
      if (input.conductedOn < r.resignationDate) throw unprocessable('conductedOn', 'The interview cannot have been held before the resignation date');
    }
    put('conductedOn', input.conductedOn || null);
  }
  if (input.conductedBy !== undefined) {
    if (input.conductedBy) await assertInterviewer(ctx, r, input.conductedBy);
    put('conductedBy', input.conductedBy || null);
  }
  const merged = { ...(existing || {}), ...set };
  const finishing = input.complete === true && existing?.status !== 'completed';
  // What finishing needs stays needed after it: a finished interview (the clearance item and the tracker step read it as done) cannot be emptied of its day, its reason or its rehire answer.
  if (finishing || existing?.status === 'completed') {
    for (const [k, msg] of [['conductedOn', 'Say the day the interview was held'], ['reasonForLeaving', 'Write the reason for leaving as they gave it'], ['rehireEligible', 'Choose whether they could be hired again']]) {
      if (!merged[k]) throw unprocessable(k, msg);
    }
  }
  if (finishing) {
    if (!merged.conductedBy) { await assertInterviewer(ctx, r, ctx.userId); set.conductedBy = ctx.userId; fields.push('conductedBy'); }
    Object.assign(set, { status: 'completed', completedAt: new Date(), completedBy: ctx.userId });
  }
  if (!Object.keys(set).length) {
    await auditFirst(ctx, 'hrms.exit.view', { entityId: r._id, summary: `Exit interview of ${r.caseNo} was opened` });
    return { case: { id: sid(r), caseNo: r.caseNo }, interview: await statusView(ctx, existing, { changed: [] }) };
  }
  // A page that sends the `updatedAt` it read is refused when the row has moved on since: its words may be older than someone else's.
  if (existing && input.updatedAt && new Date(existing.updatedAt).getTime() !== input.updatedAt.getTime()) throw changedAgo();
  const saved = await write(ctx, r, existing, set);
  if (!saved) throw changedAgo();
  await recordEvent(ctx, r, finishing ? 'interview_completed' : 'interview_saved', {
    summary: finishing ? 'The exit interview was completed' : `The exit interview was saved (${fields.length} field${fields.length === 1 ? '' : 's'})`,
    details: { fields }, changes: { fields },
  });
  await refreshHr(ctx, { leaver: r.userId });
  return { case: { id: sid(r), caseNo: r.caseNo }, interview: await statusView(ctx, saved, { changed: fields }) };
}

/** Fixes the day and the interviewer: not before today, not before the resignation, not after the last working day (when that is still to come). */
export async function scheduleInterview(ctx, id, { scheduledFor, conductedBy }) {
  const r = await findCase(ctx, id);
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.conflict(`This resignation is ${statusLabel(r.status).toLowerCase()}: no interview can be scheduled.`);
  const existing = await ExitInterview.findOne({ tenantId: ctx.tenantId, resignationId: r._id }).lean();
  if (existing?.status === 'completed') throw ApiError.conflict('The exit interview has been held already.');
  const t = today();
  const day = ymdIST(scheduledFor);
  if (day < t) throw unprocessable('scheduledFor', 'The interview cannot be scheduled in the past');
  if (day < r.resignationDate) throw unprocessable('scheduledFor', 'The interview cannot be before the resignation date');
  if (r.lastDay >= t && day > r.lastDay) throw unprocessable('scheduledFor', `The interview must be on or before the last working day (${r.lastDay})`);
  const interviewer = conductedBy || ctx.userId;
  await assertInterviewer(ctx, r, interviewer);
  const same = existing && existing.scheduledFor && new Date(existing.scheduledFor).getTime() === scheduledFor.getTime() && String(existing.conductedBy || '') === String(interviewer);
  if (same) {
    await auditFirst(ctx, 'hrms.exit.view', { entityId: r._id, summary: `Exit interview of ${r.caseNo} was opened` });
    return { case: { id: sid(r), caseNo: r.caseNo }, interview: await statusView(ctx, existing, { changed: [] }) };
  }
  const saved = await write(ctx, r, existing, { scheduledFor, conductedBy: interviewer, status: 'scheduled' }, {});
  if (!saved) throw changedAgo();
  await recordEvent(ctx, r, 'interview_scheduled', { summary: `The exit interview was scheduled for ${day}`, details: { day }, changes: { scheduledFor: day, interviewer: String(interviewer) } });
  if (String(interviewer) !== String(ctx.userId)) {
    const name = (await peopleNamed(ctx.tenantId, [r.userId])).get(String(r.userId))?.name || 'An employee';
    await tellHr(ctx, r, { type: 'hrms.exit.interview', title: 'An exit interview is yours to hold', body: `${r.caseNo}: ${name}, ${fmtWhen(scheduledFor)}`, link: `/hrms/exits?exit=${sid(r)}` }, { to: [String(interviewer)] });
  }
  await refreshHr(ctx, { leaver: r.userId });
  return { case: { id: sid(r), caseNo: r.caseNo }, interview: await statusView(ctx, saved, { changed: ['scheduledFor'] }) };
}

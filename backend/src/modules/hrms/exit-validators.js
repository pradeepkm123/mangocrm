import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { strictInt, orNull } from './numbers.js';
import { extraValues } from './documents-validators.js';
import {
  REASON_KEYS, STATUS_KEYS, ITEM_KEYS, ITEM_STATUSES, REHIRE_KEYS, LETTER_TYPES, INTERVIEW_STATUSES, LIMITS,
} from './exit-catalog.js';

/** Request shapes of the exit area of the HRMS (docs/HRMS_PLAN.md H4). Every route is hrms.manage. */

const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
/** Search words go into a regular expression, which the database refuses when it holds a null character (it would be a 500). */
const noNul = (v) => !v || !String(v).includes('\u0000');
const q = fields.optStr(100).refine(noNul, 'Remove the null character');
/** A value, or null / '' to clear it. */
const clearable = (schema) => schema.nullish().or(z.literal('').transform(() => null));
const bool = z.preprocess((v) => (v === 'true' ? true : v === 'false' ? false : v), z.boolean());
const text = (max, what, min = 1) => fields.str(max).min(min, `Write ${what}`);
const ids = (max, what) => z.array(fields.id).max(max, `Attach up to ${max} ${what}`);
const days = strictInt({ min: 0, max: LIMITS.maxNoticeDays, what: 'whole days' });

/**
 * A moment as these pages take it: with a zone ("...Z", "...+05:30") it is that moment; without one ("2027-01-05T10:00",
 * or just a day) it is India time, not the time zone the server happens to run in.
 */
const NO_ZONE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/;
const when = z.preprocess((v) => {
  if (typeof v !== 'string') return v;
  const m = NO_ZONE.exec(v.trim());
  return m ? `${m[1]}T${m[2] || '00:00:00'}+05:30` : v;
}, fields.when);

// ---------- Cases ----------

const caseFields = {
  receivedOn: fields.ymd,
  resignationDate: fields.ymd,
  proposedLastDay: fields.ymd,
  reasonCategory: z.enum(REASON_KEYS, { message: 'Choose why they are leaving' }),
  reasonText: clearable(text(LIMITS.reasonText, 'the reason')),
  remarks: clearable(text(LIMITS.remarks, 'the remarks')),
  noticeDays: orNull(days),
  noticeReason: clearable(fields.str(LIMITS.reason)),
};
export const recordBody = z.object({
  userId: fields.id,
  ...Object.fromEntries(Object.entries(caseFields).map(([k, v]) => [k, v.optional()])),
  resignationDate: fields.ymd,
  proposedLastDay: fields.ymd,
  reasonCategory: caseFields.reasonCategory,
  fileIds: ids(LIMITS.supportingFiles, 'papers').optional(),
});
export const patchBody = z.object(Object.fromEntries(Object.entries(caseFields).map(([k, v]) => [k, v.optional()])));

export const reviewBody = z.object({ notes: clearable(text(LIMITS.review, 'the notes')).optional() });
export const approveBody = z.object({ confirmedLastDay: clearable(fields.ymd).optional(), notes: clearable(text(LIMITS.review, 'the notes')).optional() });
export const noteBody = z.object({ text: text(LIMITS.note, 'the note') });
export const waiveBody = z.object({
  newLastDay: fields.ymd,
  reason: fields.str(LIMITS.reason).min(5, 'Say why the notice is waived'),
});
export const withdrawBody = z.object({ reason: fields.str(LIMITS.reason).min(3, 'Say why the resignation is withdrawn') });
export const filesBody = z.object({ fileIds: ids(LIMITS.supportingFiles, 'papers').min(1, 'Choose the papers') });

// ---------- Lists ----------

export const listQuery = z.object({
  status: z.enum(STATUS_KEYS).optional(), q, branchId: fields.id.optional(), overdue: bool.optional(), ...paging,
});
export const NOTICE_STATES = ['serving', 'last_day', 'overdue', 'completed', 'withdrawn'];
export const noticeQuery = z.object({
  state: z.enum(NOTICE_STATES).optional(), q, branchId: fields.id.optional(),
  endingWithin: strictInt({ min: 0, max: LIMITS.maxNoticeDays, what: 'whole days' }).optional(), ...paging,
});
export const clearanceQuery = z.object({
  key: z.enum(ITEM_KEYS).optional(), approverId: fields.id.optional(), q, branchId: fields.id.optional(), ...paging,
});
export const interviewsQuery = z.object({
  status: z.enum(INTERVIEW_STATUSES).optional(), q, ...paging,
});

// ---------- Clearance ----------

const REASONED = ['waived', 'not_applicable'];
export const itemBody = z.object({
  status: z.enum(ITEM_STATUSES, { message: 'Choose pending, cleared, waived or not applicable' }).optional(),
  reason: clearable(fields.str(LIMITS.reason)).optional(),
  notes: clearable(fields.str(LIMITS.itemNotes)).optional(),
  approverUserId: fields.optId.optional(),
  evidenceFileIds: ids(LIMITS.evidenceFiles, 'files of evidence').optional(),
  /** The `version` of the item as the page read it: a save over a newer change by someone else is refused (409). A caller that sends none is not held back. */
  version: strictInt({ min: 0, max: 1_000_000, what: 'the version of the item' }).optional(),
}).superRefine((v, ctx) => {
  if (REASONED.includes(v.status) && (v.reason || '').trim().length < 3) {
    ctx.addIssue({ code: 'custom', path: ['reason'], message: `Say why it is ${v.status === 'waived' ? 'waived' : 'not applicable'}` });
  }
});

// ---------- Handover ----------

export const HANDOVER_KINDS = ['leads', 'customers', 'tasks'];
export const handoverQuery = z.object({
  kind: z.enum(HANDOVER_KINDS).optional(),
  page: paging.page,
  limit: z.coerce.number().int().min(1).max(LIMITS.handoverPage).optional(),
});
export const reassignBody = z.object({
  kind: z.enum(HANDOVER_KINDS, { message: 'Choose leads, customers or tasks' }),
  ids: z.array(fields.id).min(1, 'Choose at least one').max(LIMITS.reassignIds, `Up to ${LIMITS.reassignIds} at a time`).optional(),
  all: z.boolean().optional(),
  toUserId: fields.id,
}).superRefine((v, ctx) => {
  if (!v.ids && v.all !== true) ctx.addIssue({ code: 'custom', path: ['ids'], message: 'Choose which ones to give, or all of them' });
  if (v.ids && v.all === true) ctx.addIssue({ code: 'custom', path: ['all'], message: 'Choose which ones, or all of them, not both' });
});

// ---------- Interview ----------

const interviewText = clearable(fields.str(LIMITS.interviewText));
export const interviewBody = z.object({
  conductedOn: clearable(fields.ymd).optional(),
  conductedBy: fields.optId.optional(),
  reasonForLeaving: interviewText.optional(),
  experience: interviewText.optional(),
  managementFeedback: interviewText.optional(),
  workplaceConcerns: interviewText.optional(),
  suggestions: interviewText.optional(),
  rehireEligible: orNull(z.enum(REHIRE_KEYS, { message: 'Choose yes, no or yes on conditions' })).optional(),
  confidentialNotes: interviewText.optional(),
  complete: z.boolean().optional(),
  /** The `updatedAt` of the interview as the page read it: a save over a newer one is refused (409). */
  updatedAt: when.optional(),
});
export const scheduleBody = z.object({ scheduledFor: when, conductedBy: fields.optId.optional() });
export const interviewReadQuery = z.object({ include: z.enum(['notes']).optional() });

// ---------- Letters and closing ----------

export const lettersBody = z.object({
  type: z.enum(LETTER_TYPES, { message: 'Choose the relieving letter or the experience certificate' }),
  templateId: fields.optId.optional(),
  note: fields.optStr(300),
  // The same shape the H3 letter route takes: names of lower case letters, one line each (line breaks become spaces, so a value cannot start a line, a heading or a bullet on the letter), no {{ }}.
  extra: extraValues.optional(),
});
export const completeBody = z.object({
  force: z.boolean().optional(),
  forceReason: clearable(fields.str(LIMITS.reason)).optional(),
}).superRefine((v, ctx) => {
  if (v.force === true && (v.forceReason || '').trim().length < 5) ctx.addIssue({ code: 'custom', path: ['forceReason'], message: 'Say in writing why this is closed before everything is done' });
});

// ---------- Settings ----------

export const settingsBody = z.object({
  noticeDays: orNull(days).optional(),
  approvers: z.object(Object.fromEntries(ITEM_KEYS.map((k) => [k, fields.id.nullable().optional()]))).strict('Unknown clearance item').optional(),
});

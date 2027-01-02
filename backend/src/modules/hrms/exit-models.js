import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import {
  REASON_KEYS, STATUS_KEYS, ITEM_KEYS, ITEM_STATUSES, REHIRE_KEYS, INTERVIEW_STATUSES, EVENT_TYPES, LIMITS,
} from './exit-catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A resignation and everything that follows it (docs/HRMS_PLAN.md H4): a record of record, never deleted
 * (soft:false); a mistaken one is withdrawn with a reason. HR and the Super Admin only (hrms.manage): the employee
 * whose resignation it is has no page for it and is told nothing. `caseNo` (EXT-2027-0001) comes from an atomic
 * counter per company and India-time year. Dates are IST `YYYY-MM-DD` days.
 *
 * `lastDay` is the last working day as it stands now (the waiver's, else the confirmed one, else the proposed one),
 * kept beside its sources so that the notice list and the daily job can filter on it. Every write that changes one
 * of the sources changes it in the same update. `open` is true while the case is recorded, reviewed or approved: a
 * partial unique index allows ONE open case per person. `editRev` counts edits, so a review or an approval that
 * read an older version is refused (the update names the version it read).
 */
const resignationSchema = new Schema({
  caseNo: { type: String, required: true, trim: true, maxlength: 20 },
  year: { type: Number, required: true },
  seq: { type: Number, required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  recordedBy: { type: ObjectId, ref: 'User', required: true },
  receivedOn: { type: String, match: YMD, required: true }, // the day HR received the letter (or the email)
  resignationDate: { type: String, match: YMD, required: true }, // the day the resignation was given
  proposedLastDay: { type: String, match: YMD, required: true },
  confirmedLastDay: { type: String, match: YMD, default: null }, // set by the Super Admin's approval
  lastDay: { type: String, match: YMD, required: true },
  reasonCategory: { type: String, enum: REASON_KEYS, required: true },
  reasonText: { type: String, trim: true, maxlength: LIMITS.reasonText },
  noticePeriodDays: { type: Number, min: 0, max: LIMITS.maxNoticeDays, required: true },
  noticeDefaultDays: { type: Number, min: 0, max: LIMITS.maxNoticeDays }, // what the company's setting said when the case was recorded
  noticeOverrideReason: { type: String, trim: true, maxlength: LIMITS.reason }, // set when noticePeriodDays differs from the default
  supportingFileIds: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] }, // purpose hr.exit
  remarks: { type: String, trim: true, maxlength: LIMITS.remarks },
  status: { type: String, enum: STATUS_KEYS, default: 'recorded' },
  open: { type: Boolean, default: true },
  editRev: { type: Number, default: 0 },
  reviewedBy: { type: ObjectId, ref: 'User', default: null },
  reviewedAt: { type: Date, default: null },
  reviewNotes: { type: String, trim: true, maxlength: LIMITS.review },
  approvedBy: { type: ObjectId, ref: 'User', default: null },
  approvedAt: { type: Date, default: null },
  approvalNotes: { type: String, trim: true, maxlength: LIMITS.review },
  // Management discussion: who said what to whom is for HR and the Super Admin only.
  managementNotes: {
    type: [new Schema({ by: { type: ObjectId, ref: 'User' }, at: { type: Date, default: Date.now }, text: { type: String, required: true, trim: true, maxlength: LIMITS.note } })],
    default: [],
  },
  noticeWaiver: {
    type: new Schema({
      waivedBy: { type: ObjectId, ref: 'User' },
      reason: { type: String, maxlength: LIMITS.reason },
      newLastDay: { type: String, match: YMD },
      previousLastDay: { type: String, match: YMD },
      at: { type: Date },
    }, { _id: false }),
    default: undefined,
  },
  withdrawnBy: { type: ObjectId, ref: 'User', default: null },
  withdrawnAt: { type: Date, default: null },
  withdrawnReason: { type: String, trim: true, maxlength: LIMITS.reason },
  closing: {
    claimedAt: { type: Date, default: null }, // a completion in progress (a claim older than a couple of minutes is taken over)
    claimedBy: { type: ObjectId, ref: 'User', default: null },
    completedBy: { type: ObjectId, ref: 'User', default: null },
    completedAt: { type: Date, default: null },
    forcedBy: { type: ObjectId, ref: 'User', default: null },
    forcedReason: { type: String, trim: true, maxlength: LIMITS.reason },
    bypassed: { type: [String], default: undefined }, // what a forced completion went past (keys, never text)
  },
  // The last working day for which each daily reminder was sent: a reminder is sent once per last day (exit-jobs.js).
  alerts: {
    today: { type: String, match: YMD, default: null },
    overdue: { type: String, match: YMD, default: null },
  },
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(resignationSchema, { soft: false });
resignationSchema.index({ tenantId: 1, caseNo: 1 }, { unique: true });
// ONE open resignation per person: two requests at the same moment cannot both record one (the second is a 409).
resignationSchema.index({ tenantId: 1, userId: 1 }, { unique: true, partialFilterExpression: { open: true }, name: 'one_open_exit' });
resignationSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
resignationSchema.index({ tenantId: 1, open: 1, lastDay: 1 });
resignationSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
export const Resignation = model('Resignation', resignationSchema);

/**
 * One of the ten clearance items of one case, made with the case. `approverUserId` is the person responsible (an
 * active employee HR chose); marking an item is done by HR or the Super Admin on the approver's word. A computed
 * item (exit-clearance.js) keeps its stored status `pending` until something is decided by hand; what it IS now is
 * worked out when it is read. `auto` marks a completion date the system saw, not a person.
 */
const itemSchema = new Schema({
  resignationId: { type: ObjectId, ref: 'Resignation', required: true },
  key: { type: String, enum: ITEM_KEYS, required: true },
  approverUserId: { type: ObjectId, ref: 'User', default: null },
  status: { type: String, enum: ITEM_STATUSES, default: 'pending' },
  reason: { type: String, trim: true, maxlength: LIMITS.reason }, // required for waived and not_applicable
  notes: { type: String, trim: true, maxlength: LIMITS.itemNotes },
  evidenceFileIds: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] }, // purpose hr.exit
  completedAt: { type: Date, default: null },
  completedBy: { type: ObjectId, ref: 'User', default: null },
  auto: { type: Boolean, default: false },
  // Counts the changes a PERSON made to the item (status, reason, notes, approver, evidence); the system's own "cleared by itself" note does not move it. A page sends the number
  // it read back with a save, so a save over someone else's newer change is refused (a row made before this field has none: that is 0).
  rev: { type: Number, default: 0 },
  // An asset item waived because something was LOST: the lost assets the waiver covered (ids). Something lost after that is not covered by it.
  waivedAssets: { type: [{ type: ObjectId, ref: 'Asset' }], default: [] },
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(itemSchema, { soft: false });
itemSchema.index({ tenantId: 1, resignationId: 1, key: 1 }, { unique: true });
itemSchema.index({ tenantId: 1, approverUserId: 1, status: 1 });
export const ExitClearanceItem = model('ExitClearanceItem', itemSchema);

/**
 * The exit interview (brief 6.2): one per case. HR and the Super Admin only. Reading it is audited first
 * (`hrms.exit.interview.view`); `confidentialNotes` are returned only when asked for (include=notes, audited again).
 */
const interviewSchema = new Schema({
  resignationId: { type: ObjectId, ref: 'Resignation', required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  status: { type: String, enum: INTERVIEW_STATUSES, default: 'scheduled' },
  scheduledFor: { type: Date, default: null },
  conductedOn: { type: String, match: YMD, default: null },
  conductedBy: { type: ObjectId, ref: 'User', default: null },
  reasonForLeaving: { type: String, trim: true, maxlength: LIMITS.interviewText },
  experience: { type: String, trim: true, maxlength: LIMITS.interviewText },
  managementFeedback: { type: String, trim: true, maxlength: LIMITS.interviewText },
  workplaceConcerns: { type: String, trim: true, maxlength: LIMITS.interviewText },
  suggestions: { type: String, trim: true, maxlength: LIMITS.interviewText },
  rehireEligible: { type: String, enum: [...REHIRE_KEYS, null], default: null },
  confidentialNotes: { type: String, trim: true, maxlength: LIMITS.interviewText, select: false },
  completedAt: { type: Date, default: null },
  completedBy: { type: ObjectId, ref: 'User', default: null },
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(interviewSchema, { soft: false });
interviewSchema.index({ tenantId: 1, resignationId: 1 }, { unique: true });
interviewSchema.index({ tenantId: 1, status: 1, scheduledFor: 1 });
export const ExitInterview = model('ExitInterview', interviewSchema);

/** The tracker's history: what happened to a case, when and by whom. Short sentences made of facts, never free text the employee or HR typed. */
const eventSchema = new Schema({
  resignationId: { type: ObjectId, ref: 'Resignation', required: true },
  type: { type: String, enum: EVENT_TYPES, required: true },
  at: { type: Date, default: Date.now },
  by: { type: ObjectId, ref: 'User', default: null },
  summary: { type: String, maxlength: 300 },
  details: { type: Schema.Types.Mixed },
  sample: { type: Boolean, default: false },
}, { timestamps: false });
applyCommon(eventSchema, { soft: false });
eventSchema.index({ tenantId: 1, resignationId: 1, at: -1 });
export const ExitEvent = model('ExitEvent', eventSchema);

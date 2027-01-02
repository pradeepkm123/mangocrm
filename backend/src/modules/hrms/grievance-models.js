import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { CATEGORY_KEYS, KINDS, CONCERNS, PRIORITIES, STATUS_KEYS, DEFAULT_PRIORITY, PRIORITY_RANK, LIMITS } from './grievance-catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * One message on a ticket. `reply` is read by the employee; `note` is internal (officers only, never sent to
 * the employee). `by` says which side wrote it and `label` (HR, Super Admin, Escalation contact) is all the
 * employee is told about an officer besides the name.
 */
const messageSchema = new Schema({
  authorId: { type: ObjectId, ref: 'User', required: true },
  by: { type: String, enum: ['employee', 'officer'], required: true },
  label: { type: String, maxlength: 40, default: null },
  kind: { type: String, enum: ['reply', 'note'], default: 'reply' },
  text: { type: String, required: true, trim: true, maxlength: LIMITS.message },
  /** The officer's answer that resolved the ticket (kept in the thread, so a later reopening does not lose it). */
  isResolution: { type: Boolean, default: false },
  at: { type: Date, default: Date.now },
});

/** One change of status: when, from where, to where, by whom. A closing reason or a decision's reason is the employee's to read. */
const stepSchema = new Schema({
  at: { type: Date, default: Date.now },
  from: { type: String, enum: STATUS_KEYS, default: null },
  to: { type: String, enum: STATUS_KEYS, required: true },
  by: { type: String, enum: ['employee', 'officer'], required: true },
  userId: { type: ObjectId, ref: 'User' },
  reason: { type: String, maxlength: LIMITS.reopenReason, default: null },
}, { _id: false });

/** The employee's proposal to reopen a ticket, and what HR decided. `from` is the status it had, which a refusal restores. */
const reopenSchema = new Schema({
  reason: { type: String, required: true, trim: true, maxlength: LIMITS.reopenReason },
  at: { type: Date, default: Date.now },
  from: { type: String, enum: STATUS_KEYS, required: true },
  status: { type: String, enum: ['pending', 'approved', 'refused'], default: 'pending' },
  decidedAt: { type: Date, default: null },
  decidedBy: { type: ObjectId, ref: 'User' },
  decisionReason: { type: String, maxlength: LIMITS.reason, default: null },
});

/**
 * A feedback or complaint ticket (docs/HRMS_PLAN.md H2): a record of record (never deleted). `submittedBy` is
 * who sent it: stored, but shown only to the officers who may see the ticket (grievance-access.js). `sensitive`
 * is worked out when it is sent (a sensitive category, or `concerns` other than none) and never changes.
 * `priority` is the officer's, set at triage; the employee never reads it, nor `assignedTo`, nor a `note`.
 * `sample` marks the demo company's rows.
 */
const grievanceSchema = new Schema({
  ticketId: { type: String, required: true }, // GRV-2027-0001: per company and (India) year, from an atomic counter
  year: { type: Number, required: true },
  seq: { type: Number, required: true },
  submittedBy: { type: ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: KINDS, required: true },
  category: { type: String, enum: CATEGORY_KEYS, required: true },
  subject: { type: String, required: true, trim: true, maxlength: LIMITS.subject },
  description: { type: String, required: true, trim: true, maxlength: LIMITS.description },
  fileIds: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] }, // purpose hr.grievance (confidential)
  concerns: { type: String, enum: CONCERNS, default: 'none' },
  sensitive: { type: Boolean, required: true },
  priority: { type: String, enum: PRIORITIES, default: DEFAULT_PRIORITY },
  priorityRank: { type: Number, default: PRIORITY_RANK[DEFAULT_PRIORITY] },
  status: { type: String, enum: STATUS_KEYS, default: 'submitted' },
  assignedTo: { type: ObjectId, ref: 'User', default: null },
  assignedAt: { type: Date, default: null },
  assignedBy: { type: ObjectId, ref: 'User' },
  thread: { type: [messageSchema], default: [] },
  timeline: { type: [stepSchema], default: [] },
  resolution: {
    text: { type: String, maxlength: LIMITS.resolution },
    at: { type: Date },
    by: { type: ObjectId, ref: 'User' },
  },
  acknowledgedAt: { type: Date, default: null },
  closedAt: { type: Date, default: null },
  closeReason: { type: String, maxlength: LIMITS.reason, default: null },
  reopenRequests: { type: [reopenSchema], default: [] },
  lastActivityAt: { type: Date, default: Date.now },
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(grievanceSchema, { soft: false });
grievanceSchema.index({ tenantId: 1, ticketId: 1 }, { unique: true });
grievanceSchema.index({ tenantId: 1, submittedBy: 1, createdAt: -1 });
grievanceSchema.index({ tenantId: 1, status: 1, lastActivityAt: -1 });
grievanceSchema.index({ tenantId: 1, concerns: 1, sensitive: 1, assignedTo: 1 });
export const Grievance = model('Grievance', grievanceSchema);

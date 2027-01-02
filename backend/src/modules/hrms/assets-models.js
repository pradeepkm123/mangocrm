import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import {
  CATEGORY_KEYS, CONDITION_KEYS, STATUS_KEYS, OUTCOME_KEYS, ASSIGNMENT_STATUSES, REPAIR_STATUSES, AUDIT_SCOPES, AUDIT_RESULTS, EVENT_TYPES, LIMITS,
} from './assets-catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A company asset (docs/HRMS_PLAN.md H6): a laptop, a phone, an ID card, a key, a vehicle… A record of record:
 * never deleted (soft:false), retired instead. HR and the Super Admin only (hrms.manage); the employee has no
 * page for it. `assetTag` (AST-LAP-001) comes from a per-company, per-category series taken with one atomic
 * update. `status` moves only through the processes that own it (assets.js): an assignment, a return, a repair,
 * a manual move that MANUAL_MOVES allows. Money is integer paise. Photographs are confidential files (purpose
 * hr.asset) and open only through the audited opener. `sample` marks the demo company's rows.
 */
const assetSchema = new Schema({
  assetTag: { type: String, required: true, trim: true, maxlength: 20 },
  category: { type: String, enum: CATEGORY_KEYS, required: true },
  name: { type: String, trim: true, maxlength: LIMITS.name },
  brand: { type: String, trim: true, maxlength: LIMITS.brand },
  model: { type: String, trim: true, maxlength: LIMITS.model },
  serial: { type: String, trim: true, maxlength: LIMITS.serial },
  serialKey: { type: String, maxlength: LIMITS.serial }, // the serial without spaces, lower case: what "one serial once per company" compares
  purchaseDate: { type: String, match: YMD, default: null },
  purchaseValuePaise: { type: Number, min: 0, default: null },
  warrantyExpiry: { type: String, match: YMD, default: null },
  warrantyNotified: { // the tightest alert window already told to HR for this expiry (warranty job: one notice per asset per window)
    window: { type: Number, default: null },
    expiry: { type: String, default: null },
    at: { type: Date, default: null },
  },
  location: { type: String, trim: true, maxlength: LIMITS.location },
  branchId: { type: ObjectId, ref: 'Branch', default: null },
  condition: { type: String, enum: CONDITION_KEYS, default: 'good' },
  status: { type: String, enum: STATUS_KEYS, default: 'available' },
  assignedTo: { type: ObjectId, ref: 'User', default: null }, // who holds it now (kept while it is under repair); null otherwise
  currentAssignmentId: { type: ObjectId, ref: 'AssetAssignment', default: null },
  lastAssignedTo: { type: ObjectId, ref: 'User', default: null }, // who held it last: kept when it is returned, goes missing or is retired
  lastAssignmentId: { type: ObjectId, ref: 'AssetAssignment', default: null },
  photos: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] }, // purpose hr.asset
  notes: { type: String, trim: true, maxlength: LIMITS.notes },
  usefulLifeYears: { type: Number, min: 1, max: LIMITS.usefulLifeYears, default: null }, // overrides the company's setting for this asset
  salvagePercent: { type: Number, min: 0, max: 100, default: null },
  missingAt: { type: Date, default: null },
  retiredAt: { type: Date, default: null },
  retiredReason: { type: String, maxlength: LIMITS.reason },
  sample: { type: Boolean, default: false },
  createdBy: { type: ObjectId, ref: 'User' },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(assetSchema, { soft: false });
assetSchema.index({ tenantId: 1, assetTag: 1 }, { unique: true });
// A serial number is used once in a company (a pre-check says which asset has it; this index is the last word when two requests race).
assetSchema.index({ tenantId: 1, serialKey: 1 }, { unique: true, partialFilterExpression: { serialKey: { $type: 'string' } } });
assetSchema.index({ tenantId: 1, status: 1, category: 1 });
assetSchema.index({ tenantId: 1, assignedTo: 1, status: 1 });
assetSchema.index({ tenantId: 1, lastAssignedTo: 1, status: 1 });
assetSchema.index({ tenantId: 1, warrantyExpiry: 1 });
assetSchema.index({ tenantId: 1, branchId: 1 });
export const Asset = model('Asset', assetSchema);

/** How the employee's acknowledgment of a printed form is kept: the signed scan, or HR's note that there is none. */
const ackShape = {
  signedCopyFileId: { type: ObjectId, ref: 'FileObject', default: null }, // purpose hr.asset
  acknowledgedAt: { type: Date, default: null },
  acknowledgedBy: { type: ObjectId, ref: 'User', default: null }, // the HR person who recorded it
  acknowledgementMode: { type: String, enum: ['signed_copy', 'recorded', null], default: null },
  acknowledgementNote: { type: String, maxlength: LIMITS.note },
};

/** The inspection of a returned asset, against the condition it was handed over in. */
const returnSchema = new Schema({
  conditionIn: { type: String, enum: [...CONDITION_KEYS, null], default: null },
  accessoriesReturned: { type: [String], default: [] },
  missing: { type: [String], default: [] }, // handed over and not given back (worked out from the handover list)
  damaged: { type: [String], default: [] },
  serialVerified: { type: Boolean, default: null }, // null: the asset has no serial to check
  serialSeen: { type: String, maxlength: LIMITS.serial },
  note: { type: String, maxlength: LIMITS.note },
  outcome: { type: String, enum: OUTCOME_KEYS, required: true },
  photosIn: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] },
  recordedBy: { type: ObjectId, ref: 'User' },
  recordedAt: { type: Date },
  approvedBy: { type: ObjectId, ref: 'User', default: null },
  approvedAt: { type: Date, default: null },
  approvalNote: { type: String, maxlength: LIMITS.note },
  formDocumentId: { type: ObjectId, ref: 'EmployeeDocument', default: null }, // the return form, in the employee's vault
  ...ackShape,
}, { _id: false });

/**
 * A return that the approver sent back: when, by whom, who had recorded it, and why, with the inspection as it was
 * recorded (its photographs and signed copy included): a record of record is not erased by being sent back.
 */
const rejectionSchema = new Schema({
  at: { type: Date, default: Date.now },
  by: { type: ObjectId, ref: 'User' },
  recordedBy: { type: ObjectId, ref: 'User' },
  reason: { type: String, maxlength: LIMITS.reason },
  inspection: { type: returnSchema, default: undefined },
}, { _id: false });

/**
 * One loan of one asset to one employee, from the handover to the approved return. `open` is true while the
 * asset is with the employee (active or return_pending): at most one open assignment per asset (unique index).
 * The employee has no page: HR prints the handover form, the employee signs it, HR records that (acknowledge).
 */
const assignmentSchema = new Schema({
  assetId: { type: ObjectId, ref: 'Asset', required: true },
  assetTag: { type: String, required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  assignedAt: { type: Date, default: Date.now },
  assignedOn: { type: String, match: YMD, required: true },
  assignedBy: { type: ObjectId, ref: 'User' },
  conditionOut: { type: String, enum: CONDITION_KEYS, required: true },
  accessoriesOut: { type: [String], default: [] },
  photosOut: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] },
  expectedReturn: { type: String, match: YMD, default: null },
  note: { type: String, maxlength: LIMITS.reason },
  handoverDocumentId: { type: ObjectId, ref: 'EmployeeDocument', default: null }, // the handover form, in the employee's vault
  ...ackShape,
  returnedAt: { type: Date, default: null }, // when the return was recorded
  return: { type: returnSchema, default: undefined },
  rejections: { type: [rejectionSchema], default: [] },
  status: { type: String, enum: ASSIGNMENT_STATUSES, default: 'active' },
  open: { type: Boolean, default: true },
  repairId: { type: ObjectId, ref: 'AssetRepair', default: null }, // a temporary replacement made for this repair
  closedAt: { type: Date, default: null },
  closedReason: { type: String, enum: ['returned', 'missing', null], default: null }, // how the loan ended: handed back, or lost
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(assignmentSchema, { soft: false });
assignmentSchema.index({ tenantId: 1, assetId: 1, assignedAt: -1 });
assignmentSchema.index({ tenantId: 1, userId: 1, status: 1 });
assignmentSchema.index({ tenantId: 1, status: 1, expectedReturn: 1 });
assignmentSchema.index({ tenantId: 1, assetId: 1, open: 1 }, { unique: true, partialFilterExpression: { open: true } });
export const AssetAssignment = model('AssetAssignment', assignmentSchema);

/**
 * A repair or maintenance request. While one is open (requested or in_repair) the asset is `under_repair`; the
 * status it had before (`previousStatus`, and who held it) is where it goes back to when the repair completes or
 * is cancelled. One open repair per asset (unique index).
 */
const repairSchema = new Schema({
  assetId: { type: ObjectId, ref: 'Asset', required: true },
  assetTag: { type: String, required: true },
  assignmentId: { type: ObjectId, ref: 'AssetAssignment', default: null },
  previousStatus: { type: String, enum: STATUS_KEYS, required: true },
  previousAssigneeId: { type: ObjectId, ref: 'User', default: null },
  raisedAt: { type: Date, default: Date.now },
  raisedBy: { type: ObjectId, ref: 'User' },
  issue: { type: String, required: true, trim: true, maxlength: LIMITS.issue },
  provider: { type: String, trim: true, maxlength: LIMITS.provider },
  warrantyService: { type: Boolean, default: false },
  expectedBack: { type: String, match: YMD, default: null },
  costPaise: { type: Number, min: 0, default: null },
  temporaryReplacementAssetId: { type: ObjectId, ref: 'Asset', default: null },
  temporaryAssignmentId: { type: ObjectId, ref: 'AssetAssignment', default: null },
  status: { type: String, enum: REPAIR_STATUSES, default: 'requested' },
  open: { type: Boolean, default: true },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  completedBy: { type: ObjectId, ref: 'User' },
  conditionAfter: { type: String, enum: [...CONDITION_KEYS, null], default: null },
  returnedToUserId: { type: ObjectId, ref: 'User', default: null },
  note: { type: String, maxlength: LIMITS.note },
  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, maxlength: LIMITS.reason },
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(repairSchema, { soft: false });
repairSchema.index({ tenantId: 1, assetId: 1, raisedAt: -1 });
repairSchema.index({ tenantId: 1, status: 1, raisedAt: -1 });
repairSchema.index({ tenantId: 1, assetId: 1, open: 1 }, { unique: true, partialFilterExpression: { open: true } });
export const AssetRepair = model('AssetRepair', repairSchema);

/** One asset in a physical verification run: what the system expected, and what the person doing the check found. */
const lineSchema = new Schema({
  assetId: { type: ObjectId, ref: 'Asset', required: true },
  tag: { type: String, required: true },
  name: String,
  expectedStatus: { type: String, enum: STATUS_KEYS },
  expectedAssigneeId: { type: ObjectId, ref: 'User', default: null },
  result: { type: String, enum: AUDIT_RESULTS, default: 'not_checked' },
  note: { type: String, maxlength: LIMITS.note },
  checkedAt: { type: Date, default: null },
  checkedBy: { type: ObjectId, ref: 'User', default: null },
}, { _id: false });

/** An asset a closing run could not change, and why. */
const skippedSchema = new Schema({ tag: String, reason: String }, { _id: false });

/**
 * A physical verification run (brief 8.7): the assets in its scope are listed with what the system expects,
 * HR marks each found, missing, wrong place or damaged, and closing it computes the summary. Closing with
 * `applyMissing` flips the assets marked missing to status `missing`, after HR has confirmed (that is the request).
 */
const auditSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: LIMITS.title },
  scope: { type: String, enum: AUDIT_SCOPES, required: true },
  branchId: { type: ObjectId, ref: 'Branch', default: null },
  category: { type: String, enum: [...CATEGORY_KEYS, null], default: null },
  status: { type: String, enum: ['open', 'closed'], default: 'open' },
  lines: { type: [lineSchema], default: [] },
  summary: {
    type: new Schema({ total: Number, found: Number, missing: Number, wrongPlace: Number, damaged: Number, notChecked: Number }, { _id: false }),
    default: undefined,
  },
  startedAt: { type: Date, default: Date.now },
  startedBy: { type: ObjectId, ref: 'User' },
  closedAt: { type: Date, default: null },
  closedBy: { type: ObjectId, ref: 'User', default: null },
  applied: { // what closing changed, kept with the run
    type: new Schema({ missing: { type: [String], default: [] }, found: { type: [String], default: [] }, skipped: { type: [skippedSchema], default: [] } }, { _id: false }),
    default: undefined,
  },
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(auditSchema, { soft: false });
auditSchema.index({ tenantId: 1, status: 1, startedAt: -1 });
export const AssetAudit = model('AssetAudit', auditSchema);

/** The movement history of an asset: one entry for everything that happened to it, newest last in time. Never edited. */
const eventSchema = new Schema({
  assetId: { type: ObjectId, ref: 'Asset', required: true },
  type: { type: String, enum: EVENT_TYPES, required: true },
  at: { type: Date, default: Date.now },
  by: { type: ObjectId, ref: 'User' },
  userId: { type: ObjectId, ref: 'User', default: null }, // the employee it concerns (who got it, who returned it)
  assignmentId: { type: ObjectId, ref: 'AssetAssignment', default: null },
  details: { type: Schema.Types.Mixed },
  summary: { type: String, maxlength: 300 },
  sample: { type: Boolean, default: false },
}, { timestamps: false });
applyCommon(eventSchema, { soft: false });
eventSchema.index({ tenantId: 1, assetId: 1, at: -1 });
eventSchema.index({ tenantId: 1, userId: 1, at: -1 });
export const AssetEvent = model('AssetEvent', eventSchema);

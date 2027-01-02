import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { TYPE_KEYS, DOC_STATUSES, DOC_SOURCES, TEMPLATE_STATUSES, ACCESS_ACTIONS } from './documents-catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-\d{2}$/;

/**
 * One version of a document: one PDF (or scanned paper). A generated letter's first version is a preview with
 * a DRAFT watermark; approving renders the same text again without it (`final`). Once a version is released it
 * never changes: a new version is added instead. `values` (what the placeholders said, salary figures included)
 * and `text` (the merged letter) are kept so the clean copy can be made and HR can see exactly what a version
 * said; they are never read unless asked for.
 */
const versionSchema = new Schema({
  n: { type: Number, required: true },
  fileId: { type: ObjectId, ref: 'FileObject', required: true }, // purpose hr.doc: opened only through the audited opener
  mime: { type: String, maxlength: 80 },
  size: { type: Number, default: 0 },
  sha256: { type: String, maxlength: 64 },
  final: { type: Boolean, default: false }, // the file carries no DRAFT watermark
  createdAt: { type: Date, default: Date.now },
  createdBy: { type: ObjectId, ref: 'User' },
  note: { type: String, trim: true, maxlength: 300 },
  templateId: { type: ObjectId, ref: 'DocumentTemplate', default: null },
  templateVersion: { type: Number, default: null },
  letterDate: { type: String, match: YMD, default: null }, // the date the letter carries
  subject: { type: String, maxlength: 200 },
  signatory: { name: String, title: String, signed: Boolean }, // who signs and whether the signature picture is placed
  text: { type: String, select: false },
  values: { type: Schema.Types.Mixed, select: false },
  approvedAt: { type: Date, default: null },
  approvedBy: { type: ObjectId, ref: 'User', default: null },
  releasedAt: { type: Date, default: null },
  releasedBy: { type: ObjectId, ref: 'User', default: null },
}, { _id: false });

/**
 * A document in an employee's vault (docs/HRMS_PLAN.md H3): a generated letter, a payslip file made from a
 * finalised payroll month, or a scanned paper HR filed. Records of record: never deleted (soft:false); a
 * mistaken one is revoked with a reason. Only HR and the Super Admin reach any of it (hrms.manage); employees
 * have no page for their documents.
 */
const documentSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  type: { type: String, enum: TYPE_KEYS, required: true },
  title: { type: String, required: true, trim: true, maxlength: 150 },
  referenceNo: { type: String, trim: true, maxlength: 60 }, // letters only: from the type's series
  period: { type: String, match: YM, default: null }, // payslips: the payroll month
  status: { type: String, enum: DOC_STATUSES, default: 'draft' },
  source: { type: String, enum: DOC_SOURCES, required: true },
  templateId: { type: ObjectId, ref: 'DocumentTemplate', default: null },
  validUntil: { type: String, match: YMD, default: null }, // a scanned paper's last day (a verification paper that lapses)
  versions: { type: [versionSchema], default: [] },
  currentVersion: { type: Number, default: 0 },
  payslipHash: { type: String, maxlength: 64 }, // payslips: a hash of the payroll snapshot the current version was made from
  approvedAt: { type: Date, default: null },
  approvedBy: { type: ObjectId, ref: 'User', default: null },
  releasedAt: { type: Date, default: null },
  releasedBy: { type: ObjectId, ref: 'User', default: null },
  revokedAt: { type: Date, default: null },
  revokedBy: { type: ObjectId, ref: 'User', default: null },
  revokedReason: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: 'User' },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(documentSchema, { soft: false });
documentSchema.index({ tenantId: 1, userId: 1, type: 1, status: 1 });
documentSchema.index({ tenantId: 1, status: 1, type: 1, createdAt: -1 });
// A reference number is used once in a company; a payslip file is one per person and month.
documentSchema.index({ tenantId: 1, referenceNo: 1 }, { unique: true, partialFilterExpression: { referenceNo: { $type: 'string' } } });
documentSchema.index({ tenantId: 1, userId: 1, type: 1, period: 1 }, { unique: true, partialFilterExpression: { period: { $type: 'string' } } });
// One draft letter at a time for a person and a type: two requests made at the same moment cannot make two (the loser is told, 409).
documentSchema.index({ tenantId: 1, userId: 1, type: 1 }, { unique: true, partialFilterExpression: { status: 'draft', source: 'generated' }, name: 'one_draft_letter' });
export const EmployeeDocument = model('EmployeeDocument', documentSchema);

/**
 * A letter template: text with {{placeholders}} from a fixed whitelist (documents-templates.js). Only an
 * approved template makes a letter. Editing one keeps the old text in `revisions`, bumps `version` and takes the
 * approval away until HR approves it again. `isDefault` marks the standard set the "install standard templates"
 * button adds (always drafts until HR approves them).
 */
const revisionSchema = new Schema({
  version: Number,
  name: String,
  subject: String,
  body: String,
  savedAt: Date,
  savedBy: { type: ObjectId, ref: 'User' },
}, { _id: false });
const templateSchema = new Schema({
  type: { type: String, enum: TYPE_KEYS, required: true },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  subject: { type: String, trim: true, maxlength: 150 },
  body: { type: String, required: true, maxlength: 20_000 },
  notice: { type: String, trim: true, maxlength: 300 }, // a note to HR, never printed on a letter
  status: { type: String, enum: TEMPLATE_STATUSES, default: 'draft' },
  version: { type: Number, default: 1 },
  isDefault: { type: Boolean, default: false },
  revisions: { type: [revisionSchema], default: [] },
  approvedAt: { type: Date, default: null },
  approvedBy: { type: ObjectId, ref: 'User', default: null },
  approvedVersion: { type: Number, default: null },
  createdBy: { type: ObjectId, ref: 'User' },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(templateSchema, { soft: false });
templateSchema.index({ tenantId: 1, type: 1, status: 1 });
// The standard set is installed once per type, even when two people press the button at the same moment.
templateSchema.index({ tenantId: 1, type: 1 }, { unique: true, partialFilterExpression: { isDefault: true }, name: 'one_default_template' });
export const DocumentTemplate = model('DocumentTemplate', templateSchema);

/**
 * Every touch of a document: who, what, when, from where, which version. Written for each look, download,
 * change, approval, release, revocation and generation, in addition to the audit log, so one document's whole
 * story reads in one place (GET /hrms/documents/:id/access-log).
 */
const accessSchema = new Schema({
  docId: { type: ObjectId, ref: 'EmployeeDocument', required: true },
  employeeId: { type: ObjectId, ref: 'User' }, // whose document it is
  userId: { type: ObjectId, ref: 'User' }, // who did it
  userName: String,
  action: { type: String, enum: ACCESS_ACTIONS, required: true },
  versionN: { type: Number, default: null },
  at: { type: Date, default: Date.now },
  ip: String,
  note: { type: String, maxlength: 300 },
}, { timestamps: false });
applyCommon(accessSchema, { soft: false });
accessSchema.index({ tenantId: 1, docId: 1, at: -1 });
accessSchema.index({ tenantId: 1, employeeId: 1, at: -1 });
export const DocumentAccessLog = model('DocumentAccessLog', accessSchema);

/** The last number of a reference series: one row per type and scope (a year, or `all`), taken with one atomic update; also the short locks of withLock. */
const counterSchema = new Schema({
  type: { type: String, required: true },
  scope: { type: String, required: true },
  seq: { type: Number, default: 0 },
  // A short lock (type `lock:<name>`, withLock in documents-settings.js): held until this moment by the holder of the token.
  lockedUntil: { type: Date, default: null },
  lockToken: { type: String, maxlength: 40 },
}, { timestamps: false });
applyCommon(counterSchema, { soft: false });
counterSchema.index({ tenantId: 1, type: 1, scope: 1 }, { unique: true });
export const DocumentCounter = model('DocumentCounter', counterSchema);

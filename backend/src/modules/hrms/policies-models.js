import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { CATEGORY_KEYS, STATUS_KEYS, LIMITS } from './policies-catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One version of a policy: one paper. `fileId` is a confidential file (purpose `hr.policy`): it opens only through the
 * audited opener, with a five-minute link, and is never in a list. A version is never changed or removed: a newer paper is
 * a new version. `n` comes from the policy's own counter (`versionCount`), taken with one atomic update.
 */
const versionSchema = new Schema({
  n: { type: Number, required: true },
  fileId: { type: ObjectId, ref: 'FileObject', required: true },
  fileName: { type: String, maxlength: 200 },
  mime: { type: String, maxlength: 120 },
  size: { type: Number, default: 0 },
  effectiveFrom: { type: String, match: YMD, required: true },
  note: { type: String, trim: true, maxlength: LIMITS.note },
  addedBy: { type: ObjectId, ref: 'User' },
  addedAt: { type: Date, default: Date.now },
}, { _id: false });

/**
 * A company policy paper (docs/HRMS_PLAN.md H7): a record of record, never deleted (soft:false); a policy that no longer
 * applies is retired, with a reason. HR and the Super Admin only (hrms.manage): no employee route, no notification.
 * `rev` counts changes to the policy itself (title, category, summary, status, a new version): an edit names the `rev` it
 * read and is refused (409) if someone changed the policy since.
 */
const policySchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: LIMITS.title },
  category: { type: String, enum: CATEGORY_KEYS, required: true },
  status: { type: String, enum: STATUS_KEYS, default: 'draft' },
  summary: { type: String, trim: true, maxlength: LIMITS.summary },
  versions: { type: [versionSchema], default: [] },
  versionCount: { type: Number, default: 0 },
  rev: { type: Number, default: 0 },
  statusAt: { type: Date, default: null },
  statusBy: { type: ObjectId, ref: 'User', default: null },
  retiredReason: { type: String, trim: true, maxlength: LIMITS.reason },
  createdBy: { type: ObjectId, ref: 'User' },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(policySchema, { soft: false });
policySchema.index({ tenantId: 1, status: 1, updatedAt: -1 });
policySchema.index({ tenantId: 1, category: 1, status: 1 });
export const HrPolicy = model('HrPolicy', policySchema);

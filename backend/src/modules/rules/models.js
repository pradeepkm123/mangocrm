import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * One workflow rule's settings for a company (Mango → Rules). The rules themselves are code
 * (catalog.js); this holds whether the company has switched one on, its numbers (days, how many),
 * whether it may also act (create the to-do) or only tell people, and who switched it on: the rule
 * acts with that person's permissions. A rule with no document here is off.
 */
const workflowRuleSchema = new Schema({
  key: { type: String, required: true, maxlength: 40 },
  on: { type: Boolean, default: false },
  act: { type: Boolean, default: true },
  settings: { type: Schema.Types.Mixed, default: {} },
  ownerId: { type: ObjectId, ref: 'User', default: null },
  ownerName: { type: String, maxlength: 120 },
  lastScanAt: Date,
}, { timestamps: true });
workflowRuleSchema.index({ tenantId: 1, key: 1 }, { unique: true });
applyCommon(workflowRuleSchema, { soft: false });
export const WorkflowRule = mongoose.models.WorkflowRule || model('WorkflowRule', workflowRuleSchema);

/**
 * What a rule did about one happening (one new lead, one overdue invoice this week): told people,
 * acted, filed a proposal, or failed. `key` is that happening, so a rule run twice (a retried event,
 * two servers, the next scan) does it once. Kept 90 days.
 */
const recordSchema = new Schema({ entity: { type: String, maxlength: 40 }, id: String, label: { type: String, maxlength: 160 } }, { _id: false });
const workflowRunSchema = new Schema({
  rule: { type: String, required: true, maxlength: 40 },
  key: { type: String, required: true, maxlength: 240 },
  status: { type: String, enum: ['running', 'done', 'proposed', 'told', 'skipped', 'failed'], default: 'running' },
  title: { type: String, maxlength: 200 },
  reason: { type: String, maxlength: 600 },
  records: [recordSchema],
  notified: [{ type: ObjectId, ref: 'User' }],
  taskIds: [{ type: ObjectId, ref: 'Task' }],
  approvalId: { type: ObjectId, ref: 'ApprovalRequest', default: null },
  eventId: { type: String, maxlength: 40 },
  attempts: { type: Number, default: 0 },
  error: { type: String, maxlength: 300 },
}, { timestamps: true });
workflowRunSchema.index({ tenantId: 1, key: 1 }, { unique: true });
workflowRunSchema.index({ tenantId: 1, createdAt: -1 });
workflowRunSchema.index({ tenantId: 1, rule: 1, createdAt: -1 });
workflowRunSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });
applyCommon(workflowRunSchema, { soft: false });
export const WorkflowRun = mongoose.models.WorkflowRun || model('WorkflowRun', workflowRunSchema);

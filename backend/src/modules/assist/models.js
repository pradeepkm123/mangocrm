import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * Business memory: what a person asked Mango to remember ("remember that Sample Traders pays on the
 * 10th"). `me`: only its author sees it. `company`: everyone in the company sees it, and only people
 * with settings.manage add or forget one. `words`: the text's words, for finding it again.
 */
const memorySchema = new Schema({
  scope: { type: String, enum: ['me', 'company'], required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  userName: { type: String, maxlength: 120 },
  text: { type: String, required: true, trim: true, maxlength: 500 },
  words: [{ type: String, maxlength: 60 }],
}, { timestamps: true });
memorySchema.index({ tenantId: 1, scope: 1, userId: 1, createdAt: -1 });
applyCommon(memorySchema);
export const MangoMemory = mongoose.models.MangoMemory || model('MangoMemory', memorySchema);

/**
 * A to-do Mango handed to several people at once ("assign a follow-up task to the sales team").
 * With `followUp` (the company allows level 5), the delegation job tells the person who asked when
 * every to-do is done, or which are still open once the due date has passed.
 */
const delegationSchema = new Schema({
  title: { type: String, required: true, maxlength: 300 },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  time: { type: String, match: /^\d{2}:\d{2}$/ },
  createdBy: { type: ObjectId, ref: 'User', required: true },
  taskIds: [{ type: ObjectId, ref: 'Task' }],
  people: [{ _id: false, id: { type: ObjectId, ref: 'User' }, name: String }],
  followUp: { type: Boolean, default: false },
  escalatedAt: { type: Date, default: null },
  closedAt: { type: Date, default: null },
}, { timestamps: true });
delegationSchema.index({ tenantId: 1, closedAt: 1, followUp: 1 });
applyCommon(delegationSchema);
export const MangoDelegation = mongoose.models.MangoDelegation || model('MangoDelegation', delegationSchema);

/**
 * Everything Mango or one of its agents did: a read, a page opened, a proposal, an action done, one
 * refused, declined or failed, an AI question. `actor`: a person asking (`userId` is them), an agent
 * working by itself, or a rule; `onBehalfOf` the person an agent or rule worked for. `reason` says
 * why (what the person asked, or the rule's explanation); `records` which records it concerned.
 * The business change itself is also in the audit log, as before. Kept 400 days.
 */
const aiActionSchema = new Schema({
  actor: { type: String, enum: ['person', 'agent', 'rule'], default: 'person' },
  userId: { type: ObjectId, ref: 'User', default: null },
  userName: { type: String, maxlength: 120 },
  onBehalfOf: { type: ObjectId, ref: 'User', default: null },
  agent: { type: String, maxlength: 40 },
  skill: { type: String, maxlength: 60 },
  level: { type: Number, min: 0, max: 5 },
  kind: { type: String, enum: ['read', 'open', 'proposal', 'action', 'refused', 'declined', 'failed', 'ask', 'request', 'approved', 'rejected', 'told'], required: true },
  title: { type: String, maxlength: 200 },
  reason: { type: String, maxlength: 600 },
  records: [{ _id: false, entity: { type: String, maxlength: 40 }, id: { type: String, maxlength: 40 }, label: { type: String, maxlength: 160 } }],
  approvalId: { type: ObjectId, ref: 'ApprovalRequest', default: null },
  error: { type: String, maxlength: 300 },
  ms: Number,
  // An AI model's answer: which one, and what it used.
  provider: { type: String, maxlength: 20 },
  model: { type: String, maxlength: 80 },
  tokensIn: Number,
  tokensOut: Number,
  /** Estimated cost in US cents (from the provider's published prices), when known. */
  costCents: Number,
}, { timestamps: true });
aiActionSchema.index({ tenantId: 1, createdAt: -1 });
aiActionSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
aiActionSchema.index({ tenantId: 1, agent: 1, createdAt: -1 });
aiActionSchema.index({ createdAt: 1 }, { expireAfterSeconds: 400 * 86400 });
applyCommon(aiActionSchema, { soft: false });
export const AiAction = mongoose.models.AiAction || model('AiAction', aiActionSchema);

/**
 * A chat with Mango's AI: what the person asked and what Mango answered (text only; the records
 * Mango looked at are read again on every question, never kept here). Only its owner opens it.
 * Kept 30 days after the last message.
 */
const conversationSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  title: { type: String, maxlength: 120 },
  turns: [{ _id: false, role: { type: String, enum: ['user', 'assistant'], required: true }, text: { type: String, maxlength: 4000 }, at: { type: Date, default: Date.now } }],
  lastAt: { type: Date, default: Date.now },
}, { timestamps: true });
conversationSchema.index({ tenantId: 1, userId: 1, lastAt: -1 });
conversationSchema.index({ lastAt: 1 }, { expireAfterSeconds: 30 * 86400 });
applyCommon(conversationSchema, { soft: false });
export const AiConversation = mongoose.models.AiConversation || model('AiConversation', conversationSchema);

/**
 * An action waiting for a person to approve it: proposed by an agent or a rule, or asked for by
 * someone who may not do it themselves. Approving runs exactly the stored arguments, once. For money
 * and credit (level 4) the approver types their password and must not be the person who asked.
 * `key`: one request per happening (a rule tried again does not file it twice).
 */
const approvalSchema = new Schema({
  skill: { type: String, required: true, maxlength: 60 },
  agent: { type: String, maxlength: 40 },
  level: { type: Number, min: 0, max: 5, required: true },
  args: { type: Schema.Types.Mixed, default: {} },
  /** SHA-256 of the skill and its arguments: the same request asked twice while waiting is one request. */
  argsHash: { type: String, maxlength: 64 },
  title: { type: String, required: true, maxlength: 200 },
  say: { type: String, maxlength: 1000 },
  stats: [{ _id: false, label: String, value: String, note: String, tone: String }],
  action: { type: String, maxlength: 80 },
  reason: { type: String, maxlength: 600 },
  records: [{ _id: false, entity: { type: String, maxlength: 40 }, id: { type: String, maxlength: 40 }, label: { type: String, maxlength: 160 } }],
  source: { type: String, enum: ['person', 'agent', 'rule'], default: 'agent' },
  ruleId: { type: ObjectId, default: null },
  requestedBy: { type: ObjectId, ref: 'User', default: null },
  requestedByName: { type: String, maxlength: 120 },
  status: { type: String, enum: ['pending', 'running', 'done', 'rejected', 'expired', 'failed'], default: 'pending' },
  decidedBy: { type: ObjectId, ref: 'User', default: null },
  decidedByName: { type: String, maxlength: 120 },
  decidedAt: Date,
  note: { type: String, maxlength: 300 },
  result: { type: String, maxlength: 600 },
  error: { type: String, maxlength: 300 },
  expiresAt: { type: Date, required: true },
  key: { type: String, maxlength: 200, default: undefined },
}, { timestamps: true });
approvalSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
approvalSchema.index({ tenantId: 1, requestedBy: 1, createdAt: -1 });
approvalSchema.index({ tenantId: 1, key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
// One waiting request per person for the same action: a double submit files it once.
approvalSchema.index({ tenantId: 1, requestedBy: 1, skill: 1, argsHash: 1 }, { unique: true, partialFilterExpression: { status: 'pending', requestedBy: { $type: 'objectId' } } });
applyCommon(approvalSchema, { soft: false });
export const ApprovalRequest = mongoose.models.ApprovalRequest || model('ApprovalRequest', approvalSchema);

/**
 * A person's voice profile for voice mode: the average voice print of what they read at enrolment
 * and how far their own readings were from it, encrypted (AES-256-GCM, ENCRYPTION_KEY). No recording
 * is kept. `lock`: in voice mode Mango answers only this voice. Deleting it removes the record itself.
 */
const voiceSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  profile: { type: String, required: true, select: false }, // encrypted JSON
  version: { type: Number, default: 1 },
  samples: { type: Number, min: 1, max: 10 },
  lock: { type: Boolean, default: true },
  consentAt: { type: Date, required: true },
  lastMatchAt: Date,
}, { timestamps: true });
voiceSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
applyCommon(voiceSchema, { soft: false });
export const MangoVoice = mongoose.models.MangoVoice || model('MangoVoice', voiceSchema);

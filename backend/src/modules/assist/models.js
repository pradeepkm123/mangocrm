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

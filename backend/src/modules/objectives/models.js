import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

export const MEASURES = ['sales', 'collections', 'won_leads', 'new_customers', 'custom'];
/** Measures counted in money (paise); the others are counts. */
export const MONEY = new Set(['sales', 'collections']);

const historySchema = new Schema({ at: { type: Date, default: Date.now }, by: { type: ObjectId, ref: 'User' }, byName: String, what: { type: String, maxlength: 300 } }, { _id: false });

/**
 * A business objective: a target for a period, for the company, one branch or one person. Progress
 * is never stored for the built-in measures: it is worked out from the records each time (invoices,
 * payments, won enquiries, new customers). Only a custom objective keeps a figure, typed by a person.
 */
const objectiveSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 160 },
  measure: { type: String, enum: MEASURES, required: true },
  from: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  to: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  target: { type: Number, required: true, min: 1 },
  scope: { type: String, enum: ['company', 'branch', 'person'], default: 'company' },
  branchId: { type: ObjectId, ref: 'Branch', default: null },
  userId: { type: ObjectId, ref: 'User', default: null },
  userName: String,
  // A custom objective's progress, as typed (with the unit in `unit`).
  manual: { type: Number, default: 0, min: 0 },
  unit: { type: String, trim: true, maxlength: 30 },
  note: { type: String, trim: true, maxlength: 1000 },
  status: { type: String, enum: ['active', 'closed'], default: 'active' },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
  history: { type: [historySchema], default: [] },
}, { timestamps: true });
objectiveSchema.index({ tenantId: 1, status: 1, to: -1 });
applyCommon(objectiveSchema);

/**
 * A company document Mango may answer from (a policy, a price rule, a how-to). Answers always name
 * the document and its version; nothing outside these documents is presented as the company's rule.
 */
const knowledgeSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 160 },
  body: { type: String, required: true, maxlength: 20000 },
  tags: { type: [String], default: [] },
  version: { type: Number, default: 1 },
  status: { type: String, enum: ['published', 'draft'], default: 'published' },
  createdBy: { type: ObjectId, ref: 'User' },
  updatedBy: { type: ObjectId, ref: 'User' },
  updatedByName: String,
}, { timestamps: true });
knowledgeSchema.index({ title: 'text', tags: 'text', body: 'text' }, { weights: { title: 5, tags: 3, body: 1 }, name: 'knowledge_text', default_language: 'none' });
knowledgeSchema.index({ tenantId: 1, status: 1, updatedAt: -1 });
applyCommon(knowledgeSchema);

export const Objective = mongoose.models.Objective || model('Objective', objectiveSchema);
export const KnowledgeDoc = mongoose.models.KnowledgeDoc || model('KnowledgeDoc', knowledgeSchema);

import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

export const MODES = ['beginner', 'smart', 'expert', 'voice'];
export const LANGS = ['en', 'ta', 'hi'];

/**
 * One person's guidance settings and memory: mode, voice, language, hidden or snoozed
 * recommendations and walkthrough progress (so an unfinished walkthrough resumes after a new login).
 */
const guideStateSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  mode: { type: String, enum: MODES, default: 'smart' },
  voice: { type: Boolean, default: false }, // spoken guidance: off until the person turns it on
  lang: { type: String, enum: LANGS, default: 'en' },
  welcomedAt: Date, // first time the guide greeted this person (first login experience)
  snoozed: { type: [{ _id: false, key: { type: String, maxlength: 200 }, until: Date }], default: [] },
  dismissed: { type: [{ _id: false, key: { type: String, maxlength: 200 }, at: Date }], default: [] },
  walkthroughs: {
    type: [{
      _id: false,
      id: { type: String, maxlength: 60 },
      step: { type: Number, min: 0, default: 0 },
      status: { type: String, enum: ['active', 'paused', 'done', 'skipped'] },
      path: { type: String, maxlength: 200 }, // page the step was on, to resume there
      updatedAt: Date,
    }],
    default: [],
  },
}, { timestamps: true });
applyCommon(guideStateSchema, { soft: false });
guideStateSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
export const GuideState = model('GuideState', guideStateSchema);

/**
 * One person's plan for one day: every recommendation seen that day (first seen, class) and the
 * ones verified as done against their record. "Done" is never taken from a click: an item counts
 * only after its record shows the work (a to-do ticked, a follow-up moved on, a ticket assigned…).
 */
const guideDaySchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  items: {
    type: [{
      _id: false,
      key: { type: String, maxlength: 200 }, kind: String, title: { type: String, maxlength: 300 }, priority: String,
      recordId: String, firstSeenAt: Date,
      state: { type: String, enum: ['open', 'done', 'gone'], default: 'open' }, // gone: left the list without proof of work (reassigned, deleted…)
      doneAt: Date, how: { type: String, maxlength: 200 },
    }],
    default: [],
  },
}, { timestamps: true });
applyCommon(guideDaySchema, { soft: false });
guideDaySchema.index({ tenantId: 1, userId: 1, date: 1 }, { unique: true });
export const GuideDay = model('GuideDay', guideDaySchema);

/**
 * Audit of questions sent to an outside AI provider: who asked, when, which provider and model,
 * how long the question and answer were and whether it worked. The CRM data given to the model
 * is not stored here.
 */
const aiLogSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  provider: String,
  model: String,
  page: { type: String, maxlength: 200 },
  question: { type: String, maxlength: 500 },
  answerChars: Number,
  ms: Number,
  ok: Boolean,
  error: { type: String, maxlength: 300 },
}, { timestamps: true });
applyCommon(aiLogSchema, { soft: false });
aiLogSchema.index({ tenantId: 1, createdAt: -1 });
export const AiLog = model('AiLog', aiLogSchema);

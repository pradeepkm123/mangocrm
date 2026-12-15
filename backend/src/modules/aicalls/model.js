import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/** What a campaign calls about; it decides the script and which details are collected. */
export const PURPOSES = ['qualify', 'followup', 'payment', 'feedback'];
/** Languages the assistant speaks; `auto` takes each row's language column, else English. */
export const LANGUAGES = ['auto', 'en', 'ta', 'hi'];
export const CAMPAIGN_STATUSES = ['draft', 'running', 'paused', 'done', 'cancelled'];
/**
 * pending: waiting for its turn (or a retry) · calling: the call is with the calling service ·
 * finishing: the call ended and its results are being saved · done: talked to the person ·
 * no_answer / busy: not reached after every try · failed: the call could not be placed ·
 * skipped: not called (on the do-not-call list, or skipped by hand) · cancelled: campaign cancelled.
 */
export const ITEM_STATUSES = ['pending', 'calling', 'finishing', 'done', 'no_answer', 'busy', 'failed', 'skipped', 'cancelled'];
export const OUTCOMES = ['interested', 'not_interested', 'callback', 'promised_payment', 'paid_already', 'feedback_given', 'complaint', 'wrong_number', 'opted_out', 'no_conversation', 'other'];

const campaignSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  purpose: { type: String, enum: PURPOSES, required: true },
  language: { type: String, enum: LANGUAGES, default: 'auto' },
  // Extra instructions for the assistant from the person who set up the campaign (an offer, what to ask).
  instructions: { type: String, trim: true, maxlength: 2000 },
  // Qualifying calls: add a new lead for an interested person who is not in the CRM yet.
  createLeads: { type: Boolean, default: false },
  status: { type: String, enum: CAMPAIGN_STATUSES, default: 'draft' },
  // Why a running campaign is not calling right now (not set up, key rejected, credit low…).
  blockedReason: { type: String, maxlength: 300 },
  fileName: { type: String, trim: true, maxlength: 200 },
  // Rows of the sheet that could not be called (no phone number, not a phone number, repeated number).
  ignoredRows: { type: Number, default: 0 },
  consent: { by: { type: ObjectId, ref: 'User' }, at: Date },
  createdBy: { type: ObjectId, ref: 'User', required: true },
  startedAt: Date,
  finishedAt: Date,
  // Demo data: no real calls were made (seeded sample campaigns only).
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(campaignSchema);
campaignSchema.index({ tenantId: 1, status: 1, createdAt: 1 });
export const AiCallCampaign = model('AiCallCampaign', campaignSchema);

const resultSchema = new Schema({
  outcome: { type: String, enum: OUTCOMES },
  summary: { type: String, maxlength: 1000 },
  interest: { type: String, enum: ['high', 'medium', 'low', 'none', null] },
  requirement: { type: String, maxlength: 300 },
  budget: { type: String, maxlength: 120 },
  timeline: { type: String, maxlength: 120 },
  followUpDate: String,
  callbackDate: String,
  callbackTime: String,
  humanRequested: Boolean,
  paymentPromiseDate: String,
  paymentPromiseAmount: Number, // rupees, as said on the call
  rating: { type: Number, min: 1, max: 5 },
  complaint: { type: String, maxlength: 500 },
  optOut: Boolean,
  wrongNumber: Boolean,
  language: String,
}, { _id: false });

const itemSchema = new Schema({
  campaignId: { type: ObjectId, ref: 'AiCallCampaign', required: true },
  line: { type: Number, required: true }, // row number in the uploaded sheet (heading = 1)
  name: { type: String, trim: true, maxlength: 140 },
  phone: { type: String, trim: true, maxlength: 20 },
  phoneKey: { type: String, required: true, maxlength: 15 }, // national number, digits only
  company: { type: String, trim: true, maxlength: 140 },
  email: { type: String, trim: true, maxlength: 160 },
  language: { type: String, enum: ['en', 'ta', 'hi', null] },
  note: { type: String, trim: true, maxlength: 500 },
  amount: Number, // rupees, from the sheet (payment reminders)
  // The CRM record with this phone number when the list was uploaded.
  match: { kind: { type: String, enum: ['lead', 'customer', null] }, id: ObjectId, label: String },
  status: { type: String, enum: ITEM_STATUSES, default: 'pending' },
  attempts: { type: Number, default: 0 },
  nextAttemptAt: Date,
  lastAttemptAt: Date,
  executionId: { type: String, maxlength: 80 },
  providerStatus: { type: String, maxlength: 40 },
  endedReason: { type: String, maxlength: 80 },
  durationSec: Number,
  cost: Number, // as the calling service reports it
  recordingUrl: { type: String, maxlength: 1000 },
  transcript: { type: String, maxlength: 60000 },
  providerSummary: { type: String, maxlength: 2000 },
  transferred: Boolean,
  result: resultSchema,
  // How the transcript was read: done, off (AI not set up), failed (with the reason).
  analysis: { status: { type: String, enum: ['done', 'off', 'failed', null] }, reason: String, model: String },
  // What was written to the CRM, in words, plus the records made.
  saved: [{ _id: false, text: String, link: String }],
  error: { type: String, maxlength: 500 },
  calledAt: Date,
}, { timestamps: true });
applyCommon(itemSchema, { soft: false });
itemSchema.index({ tenantId: 1, campaignId: 1, line: 1 });
itemSchema.index({ tenantId: 1, campaignId: 1, status: 1, nextAttemptAt: 1 });
itemSchema.index({ tenantId: 1, executionId: 1 });
export const AiCallItem = model('AiCallItem', itemSchema);

/** People who must not get AI calls: asked on a call, or added by hand. */
const optOutSchema = new Schema({
  phoneKey: { type: String, required: true, maxlength: 15 },
  phone: { type: String, maxlength: 20 },
  name: { type: String, maxlength: 140 },
  reason: { type: String, maxlength: 300 },
  source: { type: String, enum: ['call', 'manual'], default: 'manual' },
  campaignId: { type: ObjectId, ref: 'AiCallCampaign' },
  by: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(optOutSchema, { soft: false });
optOutSchema.index({ tenantId: 1, phoneKey: 1 }, { unique: true });
export const AiCallOptOut = model('AiCallOptOut', optOutSchema);

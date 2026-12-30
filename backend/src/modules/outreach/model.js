import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

export const CHANNELS = ['whatsapp', 'sms', 'email'];
export const PURPOSES = ['service', 'promo'];
export const CATEGORIES = ['service_followup', 'maintenance', 'feedback', 'warranty', 'new_product', 'festival', 'invitation', 'announcement', 'other'];
/** Categories that are promotional unless the template says otherwise. */
export const PROMO_CATEGORIES = ['new_product', 'festival', 'invitation', 'announcement'];
export const FOLLOWUP_KINDS = ['installation', 'maintenance', 'feedback', 'warranty_end', 'custom'];
export const OUTCOMES = ['reached', 'no_answer', 'not_interested', 'service_booked', 'other'];

const answer = { type: String, enum: ['yes', 'no', null], default: null };
const prefSchema = new Schema({ service: answer, promo: answer }, { _id: false });
const pref = { type: prefSchema, default: () => ({}) };

/**
 * One person the company can follow up with: its own customer, a dealer's end customer, or both
 * (matched on the phone, else the email). Rebuilt from those records by contacts.js; what staff set
 * here (prefs, kind, district, notes) is never touched by a rebuild.
 */
const contactSchema = new Schema({
  key: { type: String, required: true }, // p:<E.164 digits> · e:<email> · c:<customer id>
  name: { type: String, trim: true, maxlength: 140 },
  phone: { type: String, maxlength: 16 }, // E.164 digits, no "+"
  whatsapp: { type: String, maxlength: 16 },
  email: { type: String, lowercase: true, trim: true, maxlength: 160 },
  address: { type: String, maxlength: 500 },
  city: { type: String, trim: true, maxlength: 80 },
  state: { type: String, trim: true, maxlength: 80 },
  pincode: { type: String, trim: true, maxlength: 10 },
  tags: [String],
  customerId: { type: ObjectId, ref: 'Customer', default: null },
  branchId: { type: ObjectId, ref: 'Branch', default: null },
  dealers: [{ _id: false, dealerId: { type: ObjectId, ref: 'TradePartner' }, distributorId: { type: ObjectId, ref: 'TradePartner', default: null } }],
  products: [{
    _id: false, serial: String, name: String, brand: String, category: String, soldAt: Date, warrantyEndsAt: Date,
    dealerId: { type: ObjectId, ref: 'TradePartner', default: null },
  }],
  sources: [{ type: String, enum: ['customer', 'retail'] }],
  lastPurchaseAt: Date,
  lastServiceAt: Date,
  lastActivityAt: Date,
  services: { type: Number, default: 0 },
  openServices: { type: Number, default: 0 },
  gone: { type: Boolean, default: false }, // in no source record any more; kept for its history
  syncedAt: Date,
  // Set by staff only.
  district: { type: String, trim: true, maxlength: 80 },
  kind: { type: String, enum: ['residential', 'commercial', null], default: null },
  notes: { type: String, trim: true, maxlength: 1000 },
  // Consent per channel and purpose: yes, no or not asked (null).
  prefs: { whatsapp: pref, sms: pref, email: pref },
  consentLog: [{
    _id: false, at: { type: Date, default: Date.now }, channel: String, purpose: String, value: { type: String, enum: ['yes', 'no', null] },
    source: { type: String, enum: ['staff', 'page', 'import'] }, how: { type: String, maxlength: 200 }, byName: String,
  }],
  lastMessageAt: Date,
}, { timestamps: true });
applyCommon(contactSchema, { soft: false });
contactSchema.index({ tenantId: 1, key: 1 }, { unique: true });
contactSchema.index({ tenantId: 1, customerId: 1 });
contactSchema.index({ tenantId: 1, 'dealers.dealerId': 1 });
contactSchema.index({ tenantId: 1, gone: 1, name: 1 });
contactSchema.index({ tenantId: 1, 'products.warrantyEndsAt': 1 });
export const Contact = model('Contact', contactSchema);

/** A saved set of filters. */
const groupSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  filters: { type: Schema.Types.Mixed, default: {} },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(groupSchema);
export const ContactGroup = model('ContactGroup', groupSchema);

const smsBody = { text: { type: String, maxlength: 1000 }, dltTemplateId: { type: String, trim: true, maxlength: 40 } };
const emailBody = { subject: { type: String, maxlength: 200 }, body: { type: String, maxlength: 5000 } };
const waBody = { numberId: { type: ObjectId, ref: 'WaNumber', default: null }, templateId: { type: ObjectId, ref: 'WaTemplate', default: null }, fields: [String], name: String, body: String };

/** A message for each channel, with {fields} filled per person (fields.js). */
const templateSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  category: { type: String, enum: CATEGORIES, required: true },
  purpose: { type: String, enum: PURPOSES, required: true },
  sms: smsBody,
  email: emailBody,
  whatsapp: waBody,
  createdBy: { type: ObjectId, ref: 'User' },
  updatedByName: String,
}, { timestamps: true });
applyCommon(templateSchema);
export const OutreachTemplate = model('OutreachTemplate', templateSchema);

/**
 * One send to an audience on one or more channels. Status: scheduled → sending → sent, or stopped
 * (resumable) and cancelled (before it started). Its content is copied from the template when made.
 */
const campaignSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  category: { type: String, enum: CATEGORIES, required: true },
  purpose: { type: String, enum: PURPOSES, required: true },
  channels: [{ type: String, enum: CHANNELS }],
  rule: { type: String, enum: ['each', 'first'], default: 'each' }, // every chosen channel, or the first each person can get
  audience: { groupId: { type: ObjectId, ref: 'ContactGroup', default: null }, filters: Schema.Types.Mixed, contactIds: [{ type: ObjectId, ref: 'Contact' }], label: String },
  templateId: { type: ObjectId, ref: 'OutreachTemplate' },
  content: { sms: smsBody, email: emailBody, whatsapp: waBody },
  event: { date: Date, place: { type: String, maxlength: 200 } },
  status: { type: String, enum: ['scheduled', 'sending', 'sent', 'stopped', 'cancelled'], default: 'sending' },
  scheduledAt: Date,
  startedAt: Date,
  finishedAt: Date,
  stoppedAt: Date,
  cancelledAt: Date,
  lastError: String,
  ratePerMinute: { type: Number, default: 30, min: 1, max: 300 },
  people: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(campaignSchema);
campaignSchema.index({ tenantId: 1, status: 1, scheduledAt: 1 });
campaignSchema.index({ tenantId: 1, createdAt: -1 });
export const OutreachCampaign = model('OutreachCampaign', campaignSchema);

/**
 * One message to one person on one channel, from a campaign or a follow-up. status: queued →
 * sending → sent | failed, or skipped (skip says why). delivery comes only from the provider
 * (WhatsApp); email and SMS stop at "sent" (the server or gateway accepted it).
 */
const messageSchema = new Schema({
  campaignId: { type: ObjectId, ref: 'OutreachCampaign', default: null },
  followUpId: { type: ObjectId, ref: 'FollowUp', default: null },
  templateId: { type: ObjectId, ref: 'OutreachTemplate', default: null }, // a follow-up's message: its content is read from here
  contactId: { type: ObjectId, ref: 'Contact', required: true },
  channel: { type: String, enum: CHANNELS, required: true },
  purpose: { type: String, enum: PURPOSES, required: true },
  to: String,
  name: String,
  subject: { type: String, maxlength: 200 },
  body: { type: String, maxlength: 6000 },
  vars: [String], // WhatsApp template blanks, in order
  status: { type: String, enum: ['queued', 'sending', 'sent', 'failed', 'skipped'], default: 'queued' },
  skip: { type: String, enum: [null, 'no_address', 'said_no', 'no_consent', 'stopped', 'not_ready', 'duplicate', 'no_value', 'cancelled'], default: null },
  error: { type: String, maxlength: 500 },
  delivery: { type: String, enum: [null, 'delivered', 'read'], default: null },
  ref: String, // provider reference: the WaMessage id, the SMTP message id or the gateway's answer
  threadId: { type: ObjectId, ref: 'WaThread', default: null },
  claimedAt: Date,
  sentAt: Date,
  deliveredAt: Date,
  readAt: Date,
  repliedAt: Date,
}, { timestamps: true });
applyCommon(messageSchema, { soft: false });
messageSchema.index({ tenantId: 1, campaignId: 1, status: 1, _id: 1 });
messageSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });
messageSchema.index({ tenantId: 1, channel: 1, status: 1, sentAt: -1 });
messageSchema.index({ tenantId: 1, status: 1, followUpId: 1 });
messageSchema.index({ tenantId: 1, campaignId: 1, contactId: 1, channel: 1 }, { unique: true, partialFilterExpression: { campaignId: { $type: 'objectId' } } });
export const OutreachMessage = model('OutreachMessage', messageSchema);

/** What a person did on their page: an invitation reply, a product enquiry, or stopping messages. */
const replySchema = new Schema({
  messageId: { type: ObjectId, ref: 'OutreachMessage', required: true },
  campaignId: { type: ObjectId, ref: 'OutreachCampaign', default: null },
  contactId: { type: ObjectId, ref: 'Contact', required: true },
  kind: { type: String, enum: ['rsvp', 'enquiry', 'unsubscribe'], required: true },
  answer: { type: String, enum: [null, 'attending', 'not_attending', 'interested'], default: null },
  guests: { type: Number, min: 0, max: 50 },
  text: { type: String, maxlength: 1000 },
  leadId: { type: ObjectId, ref: 'Lead', default: null },
  channels: [String],
  scope: { type: String, enum: [null, 'promo', 'all'], default: null },
}, { timestamps: true });
applyCommon(replySchema, { soft: false });
replySchema.index({ tenantId: 1, messageId: 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: 'rsvp' } });
replySchema.index({ tenantId: 1, campaignId: 1, kind: 1 });
replySchema.index({ tenantId: 1, createdAt: -1 });
export const OutreachReply = model('OutreachReply', replySchema);

/** A call or visit to make: made by the automations (key: once per serial or job and cycle) or by hand. */
const followUpSchema = new Schema({
  contactId: { type: ObjectId, ref: 'Contact', required: true },
  kind: { type: String, enum: FOLLOWUP_KINDS, required: true },
  key: String,
  title: { type: String, trim: true, maxlength: 160 },
  dueOn: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  about: { serial: String, product: String, serviceId: { type: ObjectId, ref: 'Service' }, ticketNo: Number, warrantyEndsAt: Date, soldAt: Date },
  assigneeId: { type: ObjectId, ref: 'User', default: null },
  status: { type: String, enum: ['open', 'done', 'cancelled'], default: 'open' },
  outcome: { type: String, enum: [null, ...OUTCOMES], default: null },
  note: { type: String, maxlength: 1000 },
  doneAt: Date,
  doneBy: { type: ObjectId, ref: 'User' },
  doneByName: String,
  previousId: { type: ObjectId, ref: 'FollowUp', default: null },
  nextId: { type: ObjectId, ref: 'FollowUp', default: null },
  auto: { type: Boolean, default: false },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(followUpSchema, { soft: false });
followUpSchema.index({ tenantId: 1, key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
followUpSchema.index({ tenantId: 1, status: 1, dueOn: 1 });
followUpSchema.index({ tenantId: 1, assigneeId: 1, status: 1, dueOn: 1 });
followUpSchema.index({ tenantId: 1, contactId: 1, createdAt: -1 });
export const FollowUp = model('FollowUp', followUpSchema);

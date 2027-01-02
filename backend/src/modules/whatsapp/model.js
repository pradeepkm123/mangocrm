import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const live = { deletedAt: null };

/**
 * A WhatsApp Business phone number connected through the Cloud API.
 * `access` decides which staff see its chats (managers always see every number).
 * `sample` marks demo-seed numbers: they hold sample chats and can never send.
 */
const numberSchema = new Schema({
  label: { type: String, required: true, trim: true, maxlength: 60 },
  phoneNumberId: { type: String, trim: true, maxlength: 40 },
  wabaId: { type: String, trim: true, maxlength: 40 },
  displayNumber: { type: String, trim: true, maxlength: 30 },
  enabled: { type: Boolean, default: true },
  sample: { type: Boolean, default: false },
  access: { type: String, enum: ['everyone', 'selected'], default: 'everyone' },
  memberIds: [{ type: ObjectId, ref: 'User' }],
  // A message from a phone that matches no lead or customer creates a lead (on for new numbers).
  autoLead: { type: Boolean, default: true },
  defaultAssigneeId: { type: ObjectId, ref: 'User', default: null }, // gets the auto-created leads and their chats
  // Branches this number serves (multi-branch companies); empty = all branches. With exactly one,
  // leads created automatically from its chats are tagged with that branch.
  branchIds: [{ type: ObjectId, ref: 'Branch' }],
  auto: {
    welcome: { enabled: { type: Boolean, default: false }, text: { type: String, maxlength: 1000 } },
    away: {
      enabled: { type: Boolean, default: false },
      text: { type: String, maxlength: 1000 },
      days: { type: [Number], default: [1, 2, 3, 4, 5, 6] }, // 0 = Sunday, IST
      from: { type: String, default: '09:30' },
      to: { type: String, default: '18:30' },
    },
    keywords: [{ _id: false, keyword: { type: String, maxlength: 40 }, reply: { type: String, maxlength: 1000 } }],
  },
  verifiedName: String,
  qualityRating: String,
  lastTest: { at: Date, ok: Boolean, error: String },
}, { timestamps: true });
applyCommon(numberSchema);
numberSchema.index({ tenantId: 1, phoneNumberId: 1 }, { unique: true, partialFilterExpression: { phoneNumberId: { $type: 'string' }, ...live } });
export const WaNumber = model('WaNumber', numberSchema);

/** One conversation per (business number, customer number). */
const threadSchema = new Schema({
  numberId: { type: ObjectId, ref: 'WaNumber', required: true },
  phone: { type: String, required: true, maxlength: 16 }, // E.164 digits, no "+"
  name: { type: String, trim: true, maxlength: 120 },
  leadId: { type: ObjectId, ref: 'Lead', default: null },
  customerId: { type: ObjectId, ref: 'Customer', default: null },
  assigneeId: { type: ObjectId, ref: 'User', default: null }, // the main person handling the chat
  helperIds: [{ type: ObjectId, ref: 'User' }], // others handling it with them (they see the chat too)
  labelIds: [{ type: ObjectId, ref: 'WaLabel' }],
  status: { type: String, enum: ['open', 'closed'], default: 'open' },
  unread: { type: Number, default: 0 },
  lastMessageAt: { type: Date, default: Date.now },
  lastPreview: { type: String, maxlength: 160 },
  lastDirection: { type: String, enum: ['in', 'out', 'note'] },
  lastInboundAt: { type: Date, default: null }, // starts the 24-hour customer-service window
  repliedAt: { type: Date, default: null }, // first message from the business (not an auto-reply) that Meta accepted
  closedAt: Date,
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(threadSchema);
threadSchema.index({ tenantId: 1, numberId: 1, phone: 1 }, { unique: true, partialFilterExpression: live });
threadSchema.index({ tenantId: 1, lastMessageAt: -1 });
threadSchema.index({ tenantId: 1, phone: 1 });
export const WaThread = model('WaThread', threadSchema);

/**
 * A message in a thread. direction: in (customer), out (business), note (internal, never sent).
 * Outbound status: sending → sent (Graph API accepted it) → delivered → read, or failed with the provider error.
 */
const messageSchema = new Schema({
  threadId: { type: ObjectId, ref: 'WaThread', required: true },
  numberId: { type: ObjectId, ref: 'WaNumber', required: true },
  direction: { type: String, enum: ['in', 'out', 'note'], required: true },
  type: { type: String, enum: ['text', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'template', 'button', 'reaction', 'unsupported', 'system'], default: 'text' },
  body: { type: String, maxlength: 4096 },
  fileId: { type: ObjectId, ref: 'FileObject' },
  media: { waMediaId: String, mime: String, name: String, size: Number, error: String },
  location: { lat: Number, lng: Number, name: String, address: String },
  template: { name: String, language: String, params: [String], category: String },
  waMessageId: { type: String },
  replyToWaId: String,
  status: { type: String, enum: ['received', 'sending', 'sent', 'delivered', 'read', 'failed', 'note'], required: true },
  error: { code: String, message: String },
  sentBy: { type: ObjectId, ref: 'User' },
  sentByName: String,
  sentAt: Date,
  deliveredAt: Date,
  readAt: Date,
  failedAt: Date,
  at: { type: Date, default: Date.now }, // provider timestamp for inbound messages
  campaignId: { type: ObjectId, ref: 'WaCampaign' },
  auto: { type: Boolean, default: false },
  sample: { type: Boolean, default: false },
  conversation: { id: String, category: String, billable: Boolean },
}, { timestamps: true });
applyCommon(messageSchema, { soft: false });
messageSchema.index({ tenantId: 1, waMessageId: 1 }, { unique: true, partialFilterExpression: { waMessageId: { $type: 'string' } } });
messageSchema.index({ tenantId: 1, threadId: 1, _id: -1 });
messageSchema.index({ tenantId: 1, numberId: 1, createdAt: -1 });
export const WaMessage = model('WaMessage', messageSchema);

const labelSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 40 },
  color: { type: String, default: '#6d4aff', match: /^#[0-9a-f]{6}$/i },
}, { timestamps: true });
applyCommon(labelSchema);
labelSchema.index({ tenantId: 1, name: 1 }, { unique: true, partialFilterExpression: live });
export const WaLabel = model('WaLabel', labelSchema);

const quickReplySchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 40 },
  body: { type: String, required: true, maxlength: 2000 },
}, { timestamps: true });
applyCommon(quickReplySchema);
export const WaQuickReply = model('WaQuickReply', quickReplySchema);

/**
 * Message templates. Rows with a metaId mirror Meta's message_templates (synced); DRAFT rows are
 * local drafts that have not been submitted yet.
 */
const templateSchema = new Schema({
  wabaId: { type: String, default: '' },
  metaId: String,
  name: { type: String, required: true, maxlength: 512 },
  language: { type: String, required: true, maxlength: 15 },
  category: { type: String, enum: ['MARKETING', 'UTILITY', 'AUTHENTICATION'], required: true },
  status: { type: String, required: true, default: 'DRAFT' }, // DRAFT | PENDING | APPROVED | REJECTED | PAUSED | DISABLED | IN_APPEAL …
  reason: String,
  // format TEXT (text, example) or IMAGE (fileId: the photo kept in the CRM, sent with each message).
  header: { format: String, text: String, example: String, fileId: { type: ObjectId, ref: 'FileObject' } },
  body: { type: String, required: true, maxlength: 1024 },
  footer: { type: String, maxlength: 60 },
  buttons: [{ _id: false, type: { type: String }, text: String, url: String, phone: String }],
  examples: [String],
  paramCount: { type: Number, default: 0 },
  headerParamCount: { type: Number, default: 0 },
  components: Schema.Types.Mixed,
  submittedBy: { type: ObjectId, ref: 'User' },
  submittedAt: Date,
  syncedAt: Date,
  sample: { type: Boolean, default: false },
  readyMade: { type: Boolean, default: false }, // from the built-in library (see library.js); Meta still reviews it
  libraryKey: String,
}, { timestamps: true });
applyCommon(templateSchema);
templateSchema.index({ tenantId: 1, wabaId: 1, name: 1, language: 1 }, { unique: true, partialFilterExpression: live });
export const WaTemplate = model('WaTemplate', templateSchema);

/**
 * Bulk campaign, throttled by the bulk job: one approved template to an audience, or free text
 * (kind 'text') to the people of the audience whose 24-hour chat window is open.
 * Status: scheduled → sending → sent, or stopped (resumable) / cancelled (before it started).
 */
const campaignSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  numberId: { type: ObjectId, ref: 'WaNumber', required: true },
  kind: { type: String, enum: ['template', 'text'], default: 'template' },
  text: { type: String, maxlength: 4096 },
  templateId: { type: ObjectId, ref: 'WaTemplate', required() { return this.kind !== 'text'; } },
  template: { name: String, language: String, category: String, body: String, header: String, footer: String, paramCount: Number, headerParamCount: Number },
  mapping: [{ _id: false, kind: { type: String, enum: ['field', 'text'] }, field: String, text: String, fallback: String }],
  // Photo-header templates: the photo sent at the top, and its Meta media id once uploaded to the number.
  headerFileId: { type: ObjectId, ref: 'FileObject' },
  headerMedia: { id: String, phoneNumberId: String, at: Date },
  audience: {
    source: { type: String, enum: ['leads', 'customers', 'csv', 'paste', 'campaign'] },
    stages: [String], priorities: [String], sources: [String], assigneeId: ObjectId, tag: String, city: String,
    csvFileId: { type: ObjectId, ref: 'FileObject' }, csvName: String, pastedLines: Number,
    campaignId: { type: ObjectId, ref: 'WaCampaign' }, who: { type: String, enum: ['no_reply', 'read_no_reply', 'failed', 'all'] },
  },
  status: { type: String, enum: ['scheduled', 'sending', 'sent', 'stopped', 'cancelled'], default: 'sending' },
  scheduledAt: Date,
  cancelledAt: Date,
  ratePerMinute: { type: Number, default: 20, min: 1, max: 120 },
  total: { type: Number, default: 0 },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
  startedAt: Date,
  finishedAt: Date,
  stoppedAt: Date,
  lastError: String,
}, { timestamps: true });
applyCommon(campaignSchema);
campaignSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
campaignSchema.index({ tenantId: 1, status: 1, scheduledAt: 1 });
export const WaCampaign = model('WaCampaign', campaignSchema);

const recipientSchema = new Schema({
  campaignId: { type: ObjectId, ref: 'WaCampaign', required: true },
  numberId: { type: ObjectId, ref: 'WaNumber', required: true },
  phone: { type: String, required: true },
  name: String,
  leadId: { type: ObjectId, ref: 'Lead' },
  customerId: { type: ObjectId, ref: 'Customer' },
  vars: [String],
  status: { type: String, enum: ['queued', 'sending', 'sent', 'failed', 'skipped'], default: 'queued' },
  msgStatus: { type: String, enum: [null, 'sent', 'delivered', 'read', 'failed'], default: null },
  error: String,
  messageId: { type: ObjectId, ref: 'WaMessage' },
  waMessageId: String,
  claimedAt: Date,
  sentAt: Date,
  deliveredAt: Date,
  readAt: Date,
  repliedAt: Date,
  wasLead: { type: Boolean, default: false },
  addedLeadId: { type: ObjectId, ref: 'Lead', default: null },
}, { timestamps: true });
applyCommon(recipientSchema, { soft: false });
recipientSchema.index({ tenantId: 1, campaignId: 1, phone: 1 }, { unique: true });
recipientSchema.index({ tenantId: 1, campaignId: 1, status: 1, _id: 1 });
recipientSchema.index({ tenantId: 1, waMessageId: 1 });
recipientSchema.index({ tenantId: 1, phone: 1, sentAt: -1 });
export const WaRecipient = model('WaRecipient', recipientSchema);

/** Numbers that replied STOP (or were added by a manager): never included in bulk campaigns. */
const optOutSchema = new Schema({
  phone: { type: String, required: true },
  source: { type: String, enum: ['keyword', 'manual'], default: 'keyword' },
  note: { type: String, maxlength: 200 },
  by: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(optOutSchema);
optOutSchema.index({ tenantId: 1, phone: 1 }, { unique: true, partialFilterExpression: live });
export const WaOptOut = model('WaOptOut', optOutSchema);

/**
 * "Last messages from Meta": a short log of webhook calls this server really received, newest
 * first, capped per organization (see events.service.js). Only what is needed to check the
 * connection is kept — the kind of event, which number, and the last 4 digits of the other phone.
 *   kind: message (a customer wrote) · status (sent / delivered / read / failed) · template
 *         (template review result) · other (another webhook field) · rejected (bad signature / body)
 */
const hookEventSchema = new Schema({
  kind: { type: String, enum: ['message', 'status', 'template', 'other', 'rejected'], required: true },
  ok: { type: Boolean, default: true },
  numberId: { type: ObjectId, ref: 'WaNumber', default: null },
  numberLabel: { type: String, maxlength: 60 },
  phoneNumberId: { type: String, maxlength: 40 },
  type: { type: String, maxlength: 30 }, // message type (text, image…) or delivery status
  phoneTail: { type: String, maxlength: 4 }, // last 4 digits of the customer's number, never the whole number
  detail: { type: String, maxlength: 200 },
  at: { type: Date, default: Date.now },
}, { timestamps: { createdAt: true, updatedAt: false } });
applyCommon(hookEventSchema, { soft: false });
hookEventSchema.index({ tenantId: 1, _id: -1 });
export const WaHookEvent = model('WaHookEvent', hookEventSchema);

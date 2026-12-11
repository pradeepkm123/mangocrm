import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * Birthday Automation delivery history: one row per person, birthday and channel, with what the
 * provider answered. "sent" only ever comes from the provider (SMTP server or Meta) accepting the
 * message. `sample` marks demo-seed rows: nothing was sent for them.
 */
const wishSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  name: { type: String, maxlength: 120 },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the birthday, in the company's time zone
  channel: { type: String, enum: ['whatsapp', 'email'], required: true },
  to: { type: String, maxlength: 200 },
  status: { type: String, enum: ['sending', 'sent', 'failed'], required: true },
  error: { type: String, maxlength: 500 },
  preview: { type: String, maxlength: 300 },
  ref: String, // the email's message id, or the WhatsApp chat
  attempts: { type: Number, default: 0 },
  sentAt: Date,
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(wishSchema, { soft: false });
wishSchema.index({ tenantId: 1, userId: 1, date: 1, channel: 1 }, { unique: true });
wishSchema.index({ tenantId: 1, status: 1, date: -1 });
export const BirthdayWish = model('BirthdayWish', wishSchema);

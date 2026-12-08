import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/** Every email sent from the CRM, with what the SMTP server answered (or the error). */
const mailLogSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  userName: String,
  via: { type: String, enum: ['own', 'relay'], required: true },
  from: String,
  replyTo: String,
  to: [String],
  cc: [String],
  bcc: [String],
  subject: { type: String, maxlength: 300 },
  preview: { type: String, maxlength: 300 },
  fileIds: [{ type: ObjectId, ref: 'FileObject' }],
  attachmentNames: [String], // every attachment that went out, including generated ones (e.g. INV-0001.pdf)
  related: { kind: { type: String, enum: ['lead', 'customer', 'service', 'billing'] }, id: ObjectId },
  status: { type: String, enum: ['sent', 'failed'], required: true },
  messageId: String,
  response: String,
  accepted: [String],
  rejected: [String],
  error: String,
  sentCopy: String, // result of saving a copy to the Sent folder (when enabled)
}, { timestamps: true });
applyCommon(mailLogSchema, { soft: false });
mailLogSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
mailLogSchema.index({ tenantId: 1, 'related.kind': 1, 'related.id': 1 });
export const MailLog = model('MailLog', mailLogSchema);

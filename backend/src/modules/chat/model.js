import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/** Records that can carry a discussion thread (`Chat.kind = 'record'`). */
export const RECORD_KINDS = ['lead', 'service', 'project'];

/**
 * Per-member state. `lastReadAt` drives unread counts and "seen" receipts; `lastNotifiedAt`
 * throttles bell notifications for direct messages.
 */
const memberSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  role: { type: String, enum: ['admin', 'member'], default: 'member' },
  joinedAt: { type: Date, default: Date.now },
  lastReadAt: { type: Date, default: null },
  lastNotifiedAt: { type: Date, default: null },
  muted: { type: Boolean, default: false },
}, { _id: false });

/**
 * A conversation.
 * - dm: two people; `dmKey` (sorted user ids) makes it unique per pair.
 * - group: named, managed by its admins.
 * - record: a discussion attached to a lead, service ticket or project (`ref`). Anyone who can see
 *   the record may read and post; `members` lists the participants (who get live updates).
 */
const chatSchema = new Schema({
  kind: { type: String, enum: ['dm', 'group', 'record'], required: true },
  name: { type: String, trim: true, maxlength: 120 },
  dmKey: { type: String },
  ref: { kind: { type: String, enum: RECORD_KINDS }, id: { type: ObjectId } },
  members: { type: [memberSchema], default: [] },
  // Record threads: people who left. Admins are not added back to a ticket's chat after leaving it.
  leftBy: { type: [ObjectId], default: undefined },
  createdBy: { type: ObjectId, ref: 'User' },
  lastMessageAt: { type: Date, default: null },
  lastMessage: { msgId: ObjectId, text: String, kind: { type: String }, by: ObjectId, byName: String },
}, { timestamps: true });
applyCommon(chatSchema);
chatSchema.index({ tenantId: 1, 'members.userId': 1, lastMessageAt: -1 });
chatSchema.index({ tenantId: 1, dmKey: 1 }, { unique: true, partialFilterExpression: { dmKey: { $type: 'string' } } });
chatSchema.index({ tenantId: 1, 'ref.kind': 1, 'ref.id': 1 }, { unique: true, partialFilterExpression: { 'ref.kind': { $type: 'string' } } });
export const Chat = model('Chat', chatSchema);

/**
 * One message. Deleting is soft (deletedAt): the bubble stays as "Message deleted" for everyone
 * and the text and attachments are no longer returned.
 * - mentions: members tagged with @ (each gets a bell notification).
 * - duration: length of a voice message in seconds, as measured by the recorder.
 */
const messageSchema = new Schema({
  chatId: { type: ObjectId, ref: 'Chat', required: true },
  userId: { type: ObjectId, ref: 'User' },
  kind: { type: String, enum: ['text', 'attachment', 'voice', 'system'], default: 'text' },
  text: { type: String, maxlength: 4000, default: '' },
  fileIds: [{ type: ObjectId, ref: 'FileObject' }],
  mentions: [{ type: ObjectId, ref: 'User' }],
  duration: { type: Number, min: 0, max: 3600, default: null },
  replyTo: { type: ObjectId, ref: 'ChatMessage', default: null },
  editedAt: { type: Date, default: null },
}, { timestamps: true });
applyCommon(messageSchema);
messageSchema.index({ tenantId: 1, chatId: 1, _id: -1 });
messageSchema.index({ tenantId: 1, chatId: 1, createdAt: -1 });
export const ChatMessage = model('ChatMessage', messageSchema);

import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * Business conversations (brief 19.2; docs/CHANNEL_NETWORK_PLAN.md, I5), only between the parties
 * the brief allows: the company and a vendor, a distributor or a dealer; a dealer and the distributor
 * it is linked to; an end customer and the dealer that sold to it, or the company's service team.
 * General, or about one transaction (a sale, a warranty claim, a service request): one conversation
 * per pair and subject. Never between two distributors, two dealers, or parties with no link.
 *
 * `partnerIds` are the partner sides (one, or the dealer and its distributor), `customerId` the end
 * customer's; `company` says the company is a side and `counterpart` who it talks to there, which
 * decides which staff read it. Unread counts: each side's messages are counted, and each reader keeps
 * how many of the other sides' messages they have seen.
 */
export const KINDS = ['company_partner', 'dealer_distributor', 'customer_dealer', 'customer_company'];

const conversationSchema = new Schema({
  kind: { type: String, enum: KINDS, required: true },
  company: { type: Boolean, default: false },
  counterpart: { type: String, enum: ['vendor', 'distributor', 'dealer', 'customer', null], default: null },
  partnerIds: [{ type: ObjectId, ref: 'TradePartner' }],
  customerId: { type: ObjectId, ref: 'EndCustomer', default: null },
  pairKey: { type: String, required: true }, // cp:<partner> · dd:<dealer>:<distributor> · cd:<customer>:<dealer> · cc:<customer>
  refKey: { type: String, required: true }, // general, or <kind>:<id>
  subject: { type: String, trim: true, maxlength: 160 },
  ref: { kind: { type: String, enum: ['TradeTransfer', 'WarrantyClaim', 'ServiceRequest'] }, id: ObjectId, number: String },
  messageCount: { type: Number, default: 0 },
  sideCounts: { type: Map, of: Number, default: {} }, // company · p<partnerId> · c → messages written by that side
  reads: [{ _id: false, key: String, seenOthers: Number, at: Date }], // u:<userId> (staff and portal logins) · c:<customerId>
  staffIds: [{ type: ObjectId, ref: 'User' }], // staff who wrote in it: told of new messages first
  lastMessageAt: Date,
  lastText: { type: String, maxlength: 200 },
  lastBy: { type: String, maxlength: 160 },
}, { timestamps: true });
applyCommon(conversationSchema, { soft: false });
conversationSchema.index({ tenantId: 1, pairKey: 1, refKey: 1 }, { unique: true });
conversationSchema.index({ tenantId: 1, partnerIds: 1, lastMessageAt: -1 });
conversationSchema.index({ tenantId: 1, customerId: 1, lastMessageAt: -1 });
conversationSchema.index({ tenantId: 1, company: 1, counterpart: 1, lastMessageAt: -1 });
export const Conversation = model('Conversation', conversationSchema);

/** One message: only ever added. It carries its conversation's sides, so each side reads only its own. */
const messageSchema = new Schema({
  conversationId: { type: ObjectId, ref: 'Conversation', required: true },
  seq: { type: Number, required: true },
  partnerIds: [{ type: ObjectId, ref: 'TradePartner' }],
  customerId: { type: ObjectId, ref: 'EndCustomer', default: null },
  author: {
    side: { type: String, required: true }, // company · p<partnerId> · c
    userId: { type: ObjectId, ref: 'User', default: null },
    partnerId: { type: ObjectId, ref: 'TradePartner', default: null },
    customerId: { type: ObjectId, ref: 'EndCustomer', default: null },
    name: { type: String, maxlength: 120 },
    org: { type: String, maxlength: 160 }, // the company's or the partner's name; none for a customer
  },
  text: { type: String, trim: true, maxlength: 4000, required: true },
  fileIds: [{ type: ObjectId, ref: 'FileObject' }],
  // The buyer's report of a shipment it received short or damaged (19.1), to the account that supplied it.
  report: {
    kind: { type: String, enum: ['shortage', 'damage'] },
    serials: [{ type: String, maxlength: 80 }],
  },
}, { timestamps: { createdAt: true, updatedAt: false } });
applyCommon(messageSchema, { soft: false });
messageSchema.index({ tenantId: 1, conversationId: 1, seq: 1 }, { unique: true });
const appendOnly = function appendOnly() { throw new Error('A message is never edited, only added'); };
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndReplace', 'replaceOne']) messageSchema.pre(op, appendOnly);
export const ConversationMessage = model('ConversationMessage', messageSchema);

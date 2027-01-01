import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * Finance and credit (docs/CHANNEL_NETWORK_PLAN.md phase G; the brief's section 10). The credit a
 * party gives another lives where it always has: the company's to a distributor or dealer on its
 * customer record (billing-plus BillingProfile), a distributor's to its dealer on their TradeLink and
 * a vendor's to the company on the Vendor. This module adds the requests for more of it and the
 * history of every change. Money is integer paise.
 */

export const REQUEST_STATES = ['pending', 'approved', 'partly_approved', 'rejected', 'withdrawn'];

/**
 * A distributor's or dealer's request for a higher credit limit: to the company (providerId null),
 * or a dealer's to its distributor. The figures are the ones when it was asked; the limit changes
 * only when the provider approves it (all or part), in the same transaction, and only if the limit is
 * still the one it was asked against.
 */
const partnerCreditRequestSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  buyerId: { type: ObjectId, ref: 'TradePartner', required: true }, // who asks
  buyerKind: { type: String, enum: ['distributor', 'dealer'], required: true },
  buyerName: String,
  providerId: { type: ObjectId, ref: 'TradePartner', default: null }, // null: the company
  providerName: String,
  customerId: { type: ObjectId, ref: 'Customer', default: null }, // the company's account (BillingProfile)
  linkId: { type: ObjectId, ref: 'TradeLink', default: null }, // a distributor's account (TradeLink)
  limitBefore: { type: Number, required: true, min: 0 }, // 0: a first request, for a dealer with no credit yet
  additional: { type: Number, required: true, min: 1 },
  requestedLimit: { type: Number, required: true, min: 1 },
  outstanding: { type: Number, default: 0 }, // owed to the provider when asked
  overdue: { type: Number, default: 0 },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  fileIds: [{ type: ObjectId, ref: 'FileObject' }], // supporting documents (purpose portal.credit)
  state: { type: String, enum: REQUEST_STATES, default: 'pending' },
  approvedLimit: { type: Number, min: 0 },
  decisionNote: { type: String, trim: true, maxlength: 500 },
  decidedAt: Date,
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(partnerCreditRequestSchema);
partnerCreditRequestSchema.index({ tenantId: 1, number: 1 }, { unique: true });
partnerCreditRequestSchema.index({ tenantId: 1, buyerId: 1, createdAt: -1 });
partnerCreditRequestSchema.index({ tenantId: 1, providerId: 1, state: 1, createdAt: -1 });
// One open request per account at a time (a null provider, the company, counts as one).
partnerCreditRequestSchema.index({ tenantId: 1, buyerId: 1, providerId: 1 }, { unique: true, partialFilterExpression: { state: 'pending' }, name: 'one_pending_per_account' });
export const PartnerCreditRequest = model('PartnerCreditRequest', partnerCreditRequestSchema);

export const CHANGE_KINDS = ['company', 'network', 'vendor'];

/**
 * One change of a credit account's terms: who, when, the limit and days before and after, and why
 * (a request decided, or changed by hand with a note). Written by the server only.
 */
const terms = { limit: { type: Number, default: 0 }, days: { type: Number, default: 0 } };
const creditChangeSchema = new Schema({
  kind: { type: String, enum: CHANGE_KINDS, required: true },
  customerId: { type: ObjectId, ref: 'Customer', default: null }, // company: the partner's customer record
  linkId: { type: ObjectId, ref: 'TradeLink', default: null }, // network
  vendorId: { type: ObjectId, ref: 'Vendor', default: null }, // vendor
  partnerId: { type: ObjectId, ref: 'TradePartner', default: null }, // who gets the credit (company, network)
  providerId: { type: ObjectId, ref: 'TradePartner', default: null }, // network: the distributor
  from: terms,
  to: terms,
  why: { type: String, enum: ['request', 'edit'], required: true },
  requestId: { type: ObjectId, default: null }, // PartnerCreditRequest, or the vendor's CreditLimitRequest
  requestNumber: String,
  note: { type: String, trim: true, maxlength: 500 },
  byId: { type: ObjectId, ref: 'User' },
  byName: String,
  byPartner: String, // the partner it was done in the portal of, when it was
}, { timestamps: true });
applyCommon(creditChangeSchema);
creditChangeSchema.index({ tenantId: 1, createdAt: -1 });
creditChangeSchema.index({ tenantId: 1, customerId: 1, createdAt: -1 });
creditChangeSchema.index({ tenantId: 1, linkId: 1, createdAt: -1 });
creditChangeSchema.index({ tenantId: 1, vendorId: 1, createdAt: -1 });
creditChangeSchema.index({ tenantId: 1, partnerId: 1, createdAt: -1 });
export const CreditChange = model('CreditChange', creditChangeSchema);

/**
 * The action centre's own notes on an item waiting on the company (G3): who it is given to, its
 * priority, a due date and remarks. The item itself stays where it is (a purchase request, a payment
 * check…), and is waiting for as long as that record is; this only adds to it, one per record. A
 * dealer registered by a distributor has no state of its own to leave the queue by, so it is marked
 * reviewed here.
 */
export const ACTION_SOURCES = [
  'purchase_request', 'vendor_quote', 'credit_request', 'credit_approval', 'dealer_registration', 'vendor_claim',
  'partner_return', 'partner_order', 'overdue_invoice', 'gift_request', 'payment_check', 'warranty_claim', 'vendor_note',
];
export const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
const remarkSchema = new Schema({
  text: { type: String, required: true, trim: true, maxlength: 500 },
  byId: { type: ObjectId, ref: 'User' },
  byName: String,
  at: { type: Date, default: Date.now },
}, { _id: false });
const actionItemSchema = new Schema({
  source: { type: String, enum: ACTION_SOURCES, required: true },
  refId: { type: ObjectId, required: true }, // the record waiting
  assigneeId: { type: ObjectId, ref: 'User', default: null },
  assigneeName: String,
  assignedAt: Date,
  assignedByName: String,
  priority: { type: String, enum: PRIORITIES, default: 'normal' },
  due: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
  remarks: { type: [remarkSchema], default: [] },
  reviewedAt: { type: Date, default: null }, // dealer_registration only
  reviewedByName: String,
}, { timestamps: true });
applyCommon(actionItemSchema, { soft: false });
actionItemSchema.index({ tenantId: 1, source: 1, refId: 1 }, { unique: true });
actionItemSchema.index({ tenantId: 1, assigneeId: 1, source: 1 });
export const ActionItem = model('ActionItem', actionItemSchema);

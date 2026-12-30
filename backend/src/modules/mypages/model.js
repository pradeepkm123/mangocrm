import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * The end customer's own pages (docs/CHANNEL_NETWORK_PLAN.md, I4): someone who bought from one of
 * the company's dealers signs in with a one-time code sent to their phone (SMS) or email, through
 * the company's own set-up channel only, and sees their products, warranty, bills and service
 * requests. No password. `phone` and `email` are what the person proved they own by a code; only
 * those find their records. `contact` is what they typed on their profile and finds nothing.
 */
const endCustomerSchema = new Schema({
  phone: { type: String, maxlength: 16, default: undefined }, // E.164 digits, no "+", proved by an SMS code
  email: { type: String, lowercase: true, trim: true, maxlength: 160, default: undefined }, // proved by an email code
  name: { type: String, trim: true, maxlength: 120 },
  contact: { phone: { type: String, trim: true, maxlength: 20 }, email: { type: String, lowercase: true, trim: true, maxlength: 160 } },
  address: { type: String, trim: true, maxlength: 300 },
  // Offers and invitations: yes, no, or not asked. Service messages about their own products are always allowed.
  promo: { type: String, enum: ['yes', 'no', null], default: null },
  tokenVersion: { type: Number, default: 0 }, // raised by "sign out everywhere"
  // Wrong serial and bill number pairs on Product registration: 5 a day.
  registerFails: { count: { type: Number, default: 0 }, since: Date },
  lastSignInAt: Date,
}, { timestamps: true });
applyCommon(endCustomerSchema, { soft: false });
endCustomerSchema.index({ tenantId: 1, phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } });
endCustomerSchema.index({ tenantId: 1, email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
export const EndCustomer = model('EndCustomer', endCustomerSchema);

/** A one-time sign-in code: kept as a hash, used once, 10 minutes, 5 tries. */
const customerCodeSchema = new Schema({
  to: { type: String, required: true }, // the phone (E.164 digits) or the email
  channel: { type: String, enum: ['sms', 'email'], required: true },
  codeHash: { type: String, required: true },
  expiresAt: { type: Date, required: true },
  tries: { type: Number, default: 0 },
  usedAt: Date,
  ip: String,
  purgeAt: { type: Date, required: true }, // kept a day for the per-person limit, then removed
}, { timestamps: { createdAt: true, updatedAt: false } });
applyCommon(customerCodeSchema, { soft: false });
customerCodeSchema.index({ tenantId: 1, to: 1, createdAt: -1 });
customerCodeSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });
export const CustomerCode = model('CustomerCode', customerCodeSchema);

export const REQUEST_STATES = ['open', 'claim_raised', 'in_service', 'resolved', 'closed', 'rejected'];
export const OPEN_REQUEST = ['open', 'claim_raised', 'in_service'];

/**
 * A service request from an end customer about one of their units. It goes to the dealer that sold
 * the unit (dealerId), which raises the warranty claim from it, or to the company's service team
 * (dealerId null), which opens a service ticket. What happens next is read live from that claim or
 * ticket, and the customer is told at each step.
 */
const serviceRequestSchema = new Schema({
  number: { type: String, required: true }, // SR-0001, per company
  customerId: { type: ObjectId, ref: 'EndCustomer', required: true },
  unitId: { type: ObjectId, ref: 'SerialUnit', required: true },
  serial: { type: String, required: true },
  name: String, // the product
  dealerId: { type: ObjectId, ref: 'TradePartner', default: null }, // to that dealer; null: the company's service team
  kind: { type: String, enum: ['repair', 'replacement'], required: true },
  problem: { type: String, trim: true, maxlength: 1000, required: true },
  method: { type: String, enum: ['visit', 'carry_in', 'pickup'], required: true },
  contact: { name: { type: String, trim: true, maxlength: 120 }, phone: { type: String, trim: true, maxlength: 20 }, email: { type: String, trim: true, lowercase: true, maxlength: 160 }, address: { type: String, trim: true, maxlength: 300 } },
  fileIds: [{ type: ObjectId, ref: 'FileObject' }],
  state: { type: String, enum: REQUEST_STATES, default: 'open' },
  claimId: { type: ObjectId, ref: 'WarrantyClaim', default: null }, // the dealer's claim raised from it
  serviceId: { type: ObjectId, ref: 'Service', default: null }, // the company's ticket opened from it
  history: [{ _id: false, at: { type: Date, default: Date.now }, state: String, text: String, byName: String }],
  closedAt: Date,
}, { timestamps: true });
applyCommon(serviceRequestSchema, { soft: false });
serviceRequestSchema.index({ tenantId: 1, number: 1 }, { unique: true });
serviceRequestSchema.index({ tenantId: 1, customerId: 1, createdAt: -1 });
serviceRequestSchema.index({ tenantId: 1, dealerId: 1, state: 1, createdAt: -1 });
serviceRequestSchema.index({ tenantId: 1, unitId: 1, state: 1 });
serviceRequestSchema.index({ tenantId: 1, claimId: 1 });
serviceRequestSchema.index({ tenantId: 1, serviceId: 1 });
export const ServiceRequest = model('ServiceRequest', serviceRequestSchema);

/** What the customer is told on their pages (Notifications). */
const customerNoticeSchema = new Schema({
  customerId: { type: ObjectId, ref: 'EndCustomer', required: true },
  title: { type: String, required: true, maxlength: 200 },
  body: { type: String, maxlength: 600 },
  link: { type: String, maxlength: 200 }, // a path inside their pages
  readAt: { type: Date, default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });
applyCommon(customerNoticeSchema, { soft: false });
customerNoticeSchema.index({ tenantId: 1, customerId: 1, createdAt: -1 });
export const CustomerNotice = model('CustomerNotice', customerNoticeSchema);

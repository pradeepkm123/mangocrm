import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * One plan purchase or renewal request of an organization.
 *
 *  requested  the organization asked the platform owner to renew (no online payment)
 *  created    a Razorpay order was opened; becomes paid when the payment is verified
 *  paid       the plan was extended (online, or recorded by the platform owner)
 *  failed / cancelled / rejected
 *
 * Amounts are paise. `quote` is computed on the server from the platform's prices.
 */
const quoteSchema = new Schema({
  perUser: Number, monthly: Number, subtotal: Number, gstRate: Number, gst: Number, total: Number,
}, { _id: false });

const subscriptionPaymentSchema = new Schema({
  status: { type: String, enum: ['requested', 'created', 'paid', 'failed', 'cancelled', 'rejected'], required: true },
  method: { type: String, enum: ['razorpay', 'manual'], required: true },
  all: { type: Boolean, default: false },
  modules: [String],
  seats: { type: Number, required: true, min: 1 },
  months: { type: Number, required: true, min: 1 },
  quote: quoteSchema,
  bill: { name: String, gstin: String, address: String, state: String },
  orderId: { type: String, index: true },
  paymentId: String,
  reference: String, // offline payment reference recorded by the platform owner
  note: String,
  requestedBy: { type: ObjectId, ref: 'User' },
  recordedBy: { type: ObjectId, ref: 'User' },
  paidAt: Date,
  periodFrom: String,
  paidUntil: String,
  invoiceNo: String,
}, { timestamps: true });
applyCommon(subscriptionPaymentSchema, { soft: false });
subscriptionPaymentSchema.index({ tenantId: 1, createdAt: -1 });
subscriptionPaymentSchema.index({ status: 1, createdAt: -1 });

export const SubscriptionPayment = model('SubscriptionPayment', subscriptionPaymentSchema);

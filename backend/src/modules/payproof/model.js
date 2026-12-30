import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * Proof of payment and transaction checks (docs/CHANNEL_NETWORK_PLAN.md, phase B).
 *
 * MangoFlo cannot ask a bank whether a UPI or NEFT reference is real. What it checks: the reference
 * fits the mode, it is used once in the company, the proof file was not used before, a Razorpay
 * payment id is captured for the same amount, the payment is in the company's bank statement, and a
 * person in Finance verifies or rejects it. Rejecting reverses the payment; nothing is deleted.
 */

const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'];
export const CHECK_STATES = ['waiting', 'flagged', 'verified', 'rejected'];

/**
 * One payment event and its checks: a receipt (from a customer, spread over invoices or not), a
 * payment to a vendor, a dealer's payment to its distributor, or a payment a partner reports from its
 * portal (`applied: false` until the receiving side verifies it; then the money is recorded).
 */
const checkSchema = new Schema({
  kind: { type: String, enum: ['receipt', 'vendor', 'trade'], required: true },
  /** Whether the money records exist (a partner's report has none until it is verified). */
  applied: { type: Boolean, default: true },
  state: { type: String, enum: CHECK_STATES, default: 'waiting' },
  source: { type: String, enum: ['staff', 'portal'], default: 'staff' },
  /** Money into the company's bank (receipts), out of it (vendors), or neither (between partners). */
  direction: { type: String, enum: ['in', 'out', 'none'], required: true },
  // The money records: Payment (receipt), VendorPayment (vendor) or TradePayment (trade).
  paymentIds: [{ type: ObjectId }],
  customerId: { type: ObjectId, ref: 'Customer', default: null },
  vendorId: { type: ObjectId, ref: 'Vendor', default: null },
  /** Between partners: the distributor paid (seller) and the dealer that paid (buyer). */
  sellerId: { type: ObjectId, ref: 'TradePartner', default: null },
  buyerId: { type: ObjectId, ref: 'TradePartner', default: null },
  /** The partner that reported it from its portal (it paid the company or its distributor). */
  reportedBy: { type: ObjectId, ref: 'TradePartner', default: null },
  partyName: { type: String, trim: true, maxlength: 160 },
  amount: { type: Number, required: true, min: 1 }, // paise
  mode: { type: String, enum: MODES, required: true },
  reference: { type: String, trim: true, maxlength: 120 },
  /** The reference as compared: upper case, letters and digits only (a Razorpay id keeps its case). */
  refKey: { type: String, maxlength: 120 },
  refGroup: { type: String, enum: ['bank', 'cheque', 'razorpay', 'card', null], default: null },
  paidAt: { type: Date, required: true },
  note: { type: String, trim: true, maxlength: 500 },
  // What a report asks to pay (applied when it is verified).
  docIds: [{ type: ObjectId, ref: 'BillingDoc' }],
  transferIds: [{ type: ObjectId, ref: 'TradeTransfer' }],
  files: [{ _id: false, fileId: { type: ObjectId, ref: 'FileObject' }, name: String, mime: String, size: Number, sha256: String }],
  flags: [{ _id: false, code: String, level: { type: String, enum: ['bad', 'info'] }, message: String }],
  razorpay: { id: String, status: String, amount: Number, method: String, at: Date, error: String },
  statement: { statementId: { type: ObjectId, ref: 'BankStatement' }, line: Number, at: Date },
  recordedBy: { type: ObjectId, ref: 'User' },
  decidedBy: { type: ObjectId, ref: 'User', default: null },
  decidedAt: Date,
  /** Who verified: a person, or Razorpay (captured, same amount). */
  decidedHow: { type: String, enum: ['person', 'razorpay', null], default: null },
  decisionNote: { type: String, trim: true, maxlength: 500 },
  /** Its money records were deleted the ordinary way (a mistake corrected): no longer in the queue. */
  removedAt: { type: Date, default: null },
}, { timestamps: true });
applyCommon(checkSchema, { soft: false });
checkSchema.index({ tenantId: 1, state: 1, createdAt: -1 });
checkSchema.index({ tenantId: 1, kind: 1, paymentIds: 1 });
checkSchema.index({ tenantId: 1, 'files.sha256': 1 });
checkSchema.index({ tenantId: 1, reportedBy: 1, createdAt: -1 });
checkSchema.index({ tenantId: 1, sellerId: 1, state: 1 });
checkSchema.index({ tenantId: 1, direction: 1, paidAt: 1 });
export const PaymentCheck = model('PaymentCheck', checkSchema);

/**
 * Each bank, cheque and Razorpay reference once in the company, whichever kind of payment used it:
 * the unique index refuses a second use, even two at the same moment. A cheque number is kept per
 * party (two banks can print the same number). A payment spread over several bills is one reference.
 */
const referenceSchema = new Schema({
  group: { type: String, enum: ['bank', 'cheque', 'razorpay'], required: true },
  key: { type: String, required: true, maxlength: 160 },
  checkId: { type: ObjectId, ref: 'PaymentCheck', required: true },
}, { timestamps: true });
applyCommon(referenceSchema, { soft: false });
referenceSchema.index({ tenantId: 1, group: 1, key: 1 }, { unique: true });
referenceSchema.index({ tenantId: 1, checkId: 1 });
export const PaymentReference = model('PaymentReference', referenceSchema);

/** The company's rules for proof, and its own Razorpay account for looking up `pay_…` ids. */
const settingsSchema = new Schema({
  /** Which payments need a proof file: every one but cash (default), every one, or none. */
  proofFor: { type: String, enum: ['non_cash', 'all', 'none'], default: 'non_cash' },
  /** Refuse to save a payment that needs proof and has none (else it is saved, flagged "Proof missing"). */
  refuseWithoutProof: { type: Boolean, default: false },
  razorpayKeyId: { type: String, trim: true, maxlength: 60 },
  razorpaySecretEnc: { type: String },
  updatedBy: { type: ObjectId, ref: 'User' },
  // One record per company (the tenant plugin's own index on tenantId is not unique).
  singleton: { type: Boolean, default: true },
}, { timestamps: true });
applyCommon(settingsSchema, { soft: false });
settingsSchema.index({ tenantId: 1, singleton: 1 }, { unique: true });
export const PaymentCheckSettings = model('PaymentCheckSettings', settingsSchema);

/**
 * A bank statement uploaded to match payments against. The rows are kept as read (to change the
 * columns later); the lines are what was read with the chosen columns, each with the payment it matched.
 */
const statementSchema = new Schema({
  name: { type: String, trim: true, maxlength: 200 },
  accountId: { type: ObjectId, ref: 'BillingAccount', default: null },
  uploadedBy: { type: ObjectId, ref: 'User' },
  headerRow: { type: Number, default: 0 },
  headers: [String],
  rows: [[String]],
  // `type` (the Dr/Cr column) is spelled out: a bare `type` key would make Mongoose read the whole object as a Number.
  columns: { date: Number, narration: Number, reference: Number, credit: Number, debit: Number, amount: Number, type: { type: Number } },
  lines: [{
    _id: false, n: Number, date: Date, narration: String, reference: String, credit: Number, debit: Number,
    checkId: { type: ObjectId, ref: 'PaymentCheck', default: null },
  }],
  from: Date,
  to: Date,
  skipped: { type: Number, default: 0 },
}, { timestamps: true });
applyCommon(statementSchema, { soft: false });
statementSchema.index({ tenantId: 1, createdAt: -1 });
export const BankStatement = model('BankStatement', statementSchema);

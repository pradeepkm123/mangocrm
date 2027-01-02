import mongoose from 'mongoose';
import { applyCommon } from './plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * Uploaded file metadata. The bytes live in the GridFS bucket `files` (works on Atlas with no
 * extra infrastructure). GridFS collections are never queried directly by request code — every
 * access goes through this tenant-guarded model first.
 */
const fileSchema = new Schema({
  gridId: { type: ObjectId, required: true },
  name: { type: String, required: true, maxlength: 200 },
  mime: { type: String, required: true },
  size: { type: Number, required: true },
  purpose: { type: String, required: true, maxlength: 40 }, // e.g. attendance.selfie, service.photo, chat.media
  ownerId: { type: ObjectId, ref: 'User' },
  // Optional back-reference to the record the file belongs to (set by the owning module).
  ref: { kind: String, id: ObjectId },
  /** SHA-256 of the bytes: the same file uploaded twice has the same one (proof of payment reuse). */
  sha256: { type: String, maxlength: 64 },
  /** Who uploaded it when that is not a company user: a partner of the portal or an end customer of the customer pages (services/portal-uploads.js quota). */
  origin: { kind: { type: String, enum: ['partner', 'customer'] }, id: ObjectId },
  /** When the clean-up removed its bytes (services/file-cleanup.js); the row stays as the record of it. */
  purgedAt: { type: Date, default: null },
}, { timestamps: true });
applyCommon(fileSchema);
fileSchema.index({ tenantId: 1, 'ref.kind': 1, 'ref.id': 1 });
// The upload quota (services/files.service.js assertUploadQuota) counts one person's recent files.
fileSchema.index({ tenantId: 1, ownerId: 1, createdAt: -1 });
// The portal quota counts one partner's or one customer's files of the last day.
fileSchema.index({ tenantId: 1, 'origin.kind': 1, 'origin.id': 1, createdAt: -1 }, { partialFilterExpression: { 'origin.id': { $exists: true } } });
// The clean-up looks for old unattached files and for dropped ones whose bytes are still stored.
fileSchema.index({ tenantId: 1, purgedAt: 1, createdAt: 1 });
export const FileObject = model('FileObject', fileSchema);

/**
 * Per-tenant module settings (key → JSON value). `secret` holds AES-256-GCM encrypted
 * credentials (provider tokens, SMTP/IMAP passwords) and is never serialised to clients.
 * `userId` scopes a setting to one user (e.g. a personal mailbox) instead of the tenant.
 */
const settingSchema = new Schema({
  key: { type: String, required: true, maxlength: 80 },
  userId: { type: ObjectId, ref: 'User', default: null },
  value: { type: Schema.Types.Mixed, default: {} },
  secret: { type: String, select: false },
}, { timestamps: true, minimize: false });
applyCommon(settingSchema, { soft: false });
settingSchema.index({ tenantId: 1, key: 1, userId: 1 }, { unique: true });
settingSchema.set('toJSON', { transform(_d, ret) { delete ret.secret; delete ret._id; delete ret.__v; return ret; } });
export const Setting = model('Setting', settingSchema);

/**
 * Stock ledger. Every change to a product's stock is one row here (purchases, sales, job
 * material, returns, manual adjustments), so stock history and valuation are auditable.
 * `qty` is signed: + into stock, − out of stock. Product.stock holds the running balance.
 */
const stockMoveSchema = new Schema({
  productId: { type: ObjectId, ref: 'Product', required: true },
  qty: { type: Number, required: true },
  balance: { type: Number, required: true }, // stock after this move
  kind: { type: String, enum: ['opening', 'purchase', 'sale', 'sale_return', 'purchase_return', 'job_issue', 'job_return', 'adjustment', 'transfer'], required: true },
  unitCost: { type: Number, default: 0 }, // paise
  ref: { kind: String, id: ObjectId, label: String }, // e.g. { kind: 'BillingDoc', id, label: 'INV/2026-27/0004' }
  note: { type: String, maxlength: 300 },
  by: { type: ObjectId, ref: 'User' },
  at: { type: Date, default: Date.now },
}, { timestamps: true });
applyCommon(stockMoveSchema, { soft: false });
stockMoveSchema.index({ tenantId: 1, productId: 1, at: -1 });
stockMoveSchema.index({ tenantId: 1, 'ref.kind': 1, 'ref.id': 1 });
stockMoveSchema.index({ tenantId: 1, at: -1 }); // stock timeline across products
export const StockMove = model('StockMove', stockMoveSchema);

/**
 * One-off pay adjustments for a user and payroll month. Payroll adds bonuses and subtracts
 * deductions when it builds a salary slip. Other modules create them, e.g. a lost-material
 * decision (kind 'deduction') or an advance recovery.
 */
const payAdjustmentSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  month: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
  kind: { type: String, enum: ['deduction', 'bonus', 'advance_recovery', 'reimbursement'], required: true },
  amount: { type: Number, required: true, min: 1 }, // paise, always positive; kind decides the sign
  reason: { type: String, required: true, maxlength: 300 },
  ref: { kind: String, id: ObjectId, label: String },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(payAdjustmentSchema);
payAdjustmentSchema.index({ tenantId: 1, userId: 1, month: 1 });
export const PayAdjustment = model('PayAdjustment', payAdjustmentSchema);

/**
 * Platform-wide settings edited by the platform owner (one document, key 'main'): plan prices,
 * the seller shown on subscription invoices, and how customers reach the owner. Not tenant data.
 * Prices are in paise per user per month; a price of 0 means "not set" and selling is disabled.
 */
const platformConfigSchema = new Schema({
  key: { type: String, required: true, unique: true, default: 'main' },
  pricing: {
    perModule: { type: Number, default: 0, min: 0 },
    attendance: { type: Number, default: 0, min: 0 },
    wholeCrm: { type: Number, default: 0, min: 0 },
    gstRate: { type: Number, default: 18, min: 0, max: 28 },
    months: { type: [Number], default: [1, 3, 6, 12] },
  },
  freeUsers: { type: Number, default: 5, min: 1 },
  trialDays: { type: Number, default: 14, min: 0, max: 365 },
  seller: { name: String, gstin: String, address: String, state: String, email: String, phone: String },
  invoicePrefix: { type: String, default: 'SUB', maxlength: 10 },
  invoiceSeq: { type: Number, default: 0 },
  // Self sign-up from the sign-in page ("Create an organization"). Off: companies are created only by
  // the platform owner, and people get accounts only from their Super Admin. Turn on to sell openly.
  selfSignup: { type: Boolean, default: false },
  // Plans & billing for companies (trials, plan limits, renewals, the Plan & billing page). Off: no
  // limits at all — every module, any number of users, nothing expires. Turn on to sell plans.
  plans: { type: Boolean, default: false },
}, { timestamps: true, minimize: false });
platformConfigSchema.set('toJSON', { versionKey: false, transform(_d, ret) { delete ret._id; delete ret.invoiceSeq; return ret; } });
export const PlatformConfig = model('PlatformConfig', platformConfigSchema);

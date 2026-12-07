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
}, { timestamps: true });
applyCommon(fileSchema);
fileSchema.index({ tenantId: 1, 'ref.kind': 1, 'ref.id': 1 });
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

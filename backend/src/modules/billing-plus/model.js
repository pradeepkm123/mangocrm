import mongoose from 'mongoose';
import { applyCommon, branchPlugin } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/** Money is integer paise everywhere in this file. */

// ---------- Vendor (supplier) ----------
const vendorSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 140 },
  company: { type: String, trim: true, maxlength: 140 },
  contactPerson: { type: String, trim: true, maxlength: 100 },
  phone: { type: String, trim: true, maxlength: 20 },
  email: { type: String, trim: true, lowercase: true, maxlength: 160 },
  gstin: { type: String, trim: true, uppercase: true, maxlength: 15 },
  address: { type: String, trim: true, maxlength: 500 },
  city: { type: String, trim: true, maxlength: 80 },
  state: { type: String, trim: true, maxlength: 80 },
  openingBalance: { type: Number, default: 0 }, // amount we owed the vendor before using the CRM (+ = payable)
  // Credit the vendor gives us: a new bill is due this many days after its date (0: typed by hand),
  // and the most we may owe them at once (paise, 0: no limit). Shown in their portal too.
  creditDays: { type: Number, default: 0, min: 0, max: 365 },
  creditLimit: { type: Number, default: 0, min: 0 },
  // The warranty the vendor gives the company on its goods, in months (null: not set). A purchase order
  // line's own months, from the vendor's quote, come first (docs/VENDOR_SCM_PLAN.md phase 7).
  warrantyMonths: { type: Number, min: 0, max: 120, default: null },
  notes: { type: String, trim: true, maxlength: 2000 },
  active: { type: Boolean, default: true },
}, { timestamps: true });
applyCommon(vendorSchema);
vendorSchema.index({ tenantId: 1, name: 1 });
vendorSchema.index({ tenantId: 1, gstin: 1 });
export const Vendor = model('Vendor', vendorSchema);

// ---------- Purchase bill ----------
const purchaseLineSchema = new Schema({
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, maxlength: 200 },
  hsn: String,
  qty: { type: Number, required: true, min: 0 },
  unit: String,
  unitPrice: { type: Number, required: true, min: 0 }, // cost excl. GST
  discountPct: { type: Number, default: 0, min: 0, max: 100 },
  gstRate: { type: Number, default: 18, min: 0, max: 28 },
  amount: Number, discount: Number, taxable: Number, cgst: Number, sgst: Number, igst: Number, total: Number,
}, { _id: false });

const purchaseSchema = new Schema({
  number: { type: String, required: true }, // our internal number, PUR/2026-27/0001
  seq: { type: Number, required: true },
  billNo: { type: String, trim: true, maxlength: 60 }, // the vendor's bill / invoice number
  date: { type: Date, default: Date.now },
  dueDate: Date,
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  vendorSnapshot: { name: String, company: String, gstin: String, address: String, state: String, phone: String },
  interState: { type: Boolean, default: false },
  items: { type: [purchaseLineSchema], validate: [(v) => v.length > 0, 'At least one line item is required'] },
  extraDiscount: { type: Number, default: 0, min: 0 },
  totals: { subTotal: Number, discount: Number, taxable: Number, cgst: Number, sgst: Number, igst: Number, roundOff: Number, grandTotal: Number },
  amountPaid: { type: Number, default: 0 },
  status: { type: String, enum: ['Unpaid', 'Partially Paid', 'Paid', 'Cancelled'], default: 'Unpaid' },
  notes: { type: String, maxlength: 2000 },
  attachmentIds: [{ type: ObjectId, ref: 'FileObject' }], // purpose purchase.bill
  createdBy: { type: ObjectId, ref: 'User' },
  // The vendor's bill for a purchase order (modules/procure): the goods came in with the order's
  // goods receipts, so this bill moves no stock; orderLines says which order lines it bills.
  orderId: { type: ObjectId, ref: 'PurchaseOrder', default: null },
  orderLines: { type: [new Schema({ lineId: ObjectId, qty: Number }, { _id: false })], default: undefined },
}, { timestamps: true });
applyCommon(purchaseSchema);
purchaseSchema.plugin(branchPlugin);
purchaseSchema.index({ tenantId: 1, number: 1 }, { unique: true });
purchaseSchema.index({ tenantId: 1, date: -1 });
purchaseSchema.index({ tenantId: 1, vendorId: 1 });
purchaseSchema.virtual('balance').get(function balance() { return Math.max(0, (this.totals?.grandTotal || 0) - (this.amountPaid || 0)); });
export const Purchase = model('Purchase', purchaseSchema);

// ---------- Payment made to a vendor ----------
const vendorPaymentSchema = new Schema({
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  purchaseId: { type: ObjectId, ref: 'Purchase' },
  // Paid against a purchase order (modules/procure): with no purchaseId it is held as the order's
  // advance and goes onto the order's bill when that is recorded.
  orderId: { type: ObjectId, ref: 'PurchaseOrder', default: null },
  amount: { type: Number, required: true, min: 1 },
  mode: { type: String, enum: ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other', 'Debit note', 'Credit note'], default: 'Bank transfer' },
  reference: { type: String, maxlength: 120 },
  paidAt: { type: Date, default: Date.now },
  accountId: { type: ObjectId, ref: 'BillingAccount', default: null },
  note: { type: String, maxlength: 500 },
  paidBy: { type: ObjectId, ref: 'User' },
  // 'note': not money paid but an approved debit or credit note (modules/procure/credit.js) settling
  // the bill by that much. It counts in the bill's and the vendor's balance, never in cash or bank.
  kind: { type: String, enum: ['payment', 'note'], default: 'payment' },
  noteId: { type: ObjectId, ref: 'VendorNote', default: null },
}, { timestamps: true });
applyCommon(vendorPaymentSchema);
vendorPaymentSchema.plugin(branchPlugin);
vendorPaymentSchema.index({ tenantId: 1, vendorId: 1, paidAt: -1 });
vendorPaymentSchema.index({ tenantId: 1, purchaseId: 1 });
vendorPaymentSchema.index({ tenantId: 1, orderId: 1 }, { partialFilterExpression: { orderId: { $type: 'objectId' } } });
vendorPaymentSchema.index({ tenantId: 1, accountId: 1, paidAt: 1 });
export const VendorPayment = model('VendorPayment', vendorPaymentSchema);

// ---------- Expense ----------
const expenseSchema = new Schema({
  date: { type: Date, default: Date.now },
  category: { type: String, required: true, trim: true, maxlength: 60 },
  payee: { type: String, trim: true, maxlength: 140 },
  description: { type: String, trim: true, maxlength: 500 },
  amount: { type: Number, required: true, min: 1 }, // excl. GST
  gstRate: { type: Number, default: 0, min: 0, max: 28 },
  // The amount was entered with GST in it (the bill's total); amount above is the part before GST.
  gstIncluded: { type: Boolean, default: false },
  // The staff member who paid (e.g. from their own pocket, to be reimbursed).
  paidById: { type: ObjectId, ref: 'User', default: null },
  interState: { type: Boolean, default: false },
  cgst: { type: Number, default: 0 },
  sgst: { type: Number, default: 0 },
  igst: { type: Number, default: 0 },
  total: { type: Number, required: true }, // amount + GST, what left the account
  supplierGstin: { type: String, trim: true, uppercase: true, maxlength: 15 },
  vendorId: { type: ObjectId, ref: 'Vendor' },
  mode: { type: String, enum: ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'], default: 'Cash' },
  accountId: { type: ObjectId, ref: 'BillingAccount', default: null },
  reference: { type: String, maxlength: 120 },
  receiptIds: [{ type: ObjectId, ref: 'FileObject' }], // purpose expense.receipt
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(expenseSchema);
expenseSchema.plugin(branchPlugin);
expenseSchema.index({ tenantId: 1, date: -1 });
expenseSchema.index({ tenantId: 1, category: 1, date: -1 });
expenseSchema.index({ tenantId: 1, accountId: 1, date: 1 });
export const Expense = model('Expense', expenseSchema);

// ---------- Cash / bank account ----------
const accountSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  kind: { type: String, enum: ['cash', 'bank'], required: true },
  bankName: { type: String, trim: true, maxlength: 80 },
  accountNo: { type: String, trim: true, maxlength: 34 },
  ifsc: { type: String, trim: true, uppercase: true, maxlength: 11 },
  openingBalance: { type: Number, default: 0 }, // money in the account before using the CRM
  isDefault: { type: Boolean, default: false }, // default account of its kind for new payments
  active: { type: Boolean, default: true },
}, { timestamps: true });
applyCommon(accountSchema);
accountSchema.index({ tenantId: 1, name: 1 });
export const BillingAccount = model('BillingAccount', accountSchema);

// ---------- Manual account entry: money in / money out / transfer between accounts ----------
const accountEntrySchema = new Schema({
  kind: { type: String, enum: ['receipt', 'payment', 'contra'], required: true },
  date: { type: Date, default: Date.now },
  accountId: { type: ObjectId, ref: 'BillingAccount', required: true }, // contra: from
  toAccountId: { type: ObjectId, ref: 'BillingAccount' }, // contra: to
  amount: { type: Number, required: true, min: 1 },
  party: { type: String, trim: true, maxlength: 140 },
  note: { type: String, trim: true, maxlength: 500 },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(accountEntrySchema);
accountEntrySchema.index({ tenantId: 1, accountId: 1, date: 1 });
accountEntrySchema.index({ tenantId: 1, toAccountId: 1, date: 1 });
export const AccountEntry = model('AccountEntry', accountEntrySchema);

// ---------- Customer billing profile: opening balance and credit terms ----------
const billingProfileSchema = new Schema({
  customerId: { type: ObjectId, ref: 'Customer', required: true },
  openingBalance: { type: Number, default: 0 }, // receivable before using the CRM (+ = customer owes us)
  creditLimit: { type: Number, default: 0, min: 0 }, // 0 = no limit
  creditDays: { type: Number, default: 0, min: 0, max: 365 }, // 0 = use the organization default
  // Overdue invoices stop new credit for this customer: true / false; null = the organization setting.
  blockOverdue: { type: Boolean, default: null },
}, { timestamps: true });
applyCommon(billingProfileSchema, { soft: false });
billingProfileSchema.index({ tenantId: 1, customerId: 1 }, { unique: true });
export const BillingProfile = model('BillingProfile', billingProfileSchema);

// ---------- Credit approval: permission to invoice a customer beyond the credit limit ----------
const creditApprovalSchema = new Schema({
  customerId: { type: ObjectId, ref: 'Customer', required: true },
  customerName: String,
  amount: { type: Number, default: 0 }, // proposed invoice total
  outstanding: { type: Number, default: 0 }, // customer balance when asked
  creditLimit: { type: Number, default: 0 },
  overdue: { type: Number, default: 0 },
  note: { type: String, maxlength: 500 },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'used'], default: 'pending' },
  requestedBy: { type: ObjectId, ref: 'User', required: true },
  requestedByName: String,
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  decideNote: { type: String, maxlength: 500 },
  expiresAt: Date, // approvals are valid until the end of the day they are given
  docId: { type: ObjectId, ref: 'BillingDoc' }, // invoice that used the approval
}, { timestamps: true });
applyCommon(creditApprovalSchema, { soft: false });
// Filed in the customer's branch: only that branch's approvers (and organization-wide ones) see and decide it.
creditApprovalSchema.plugin(branchPlugin);
creditApprovalSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
creditApprovalSchema.index({ tenantId: 1, customerId: 1, status: 1 });
export const CreditApproval = model('CreditApproval', creditApprovalSchema);

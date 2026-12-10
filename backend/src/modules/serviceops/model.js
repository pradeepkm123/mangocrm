import mongoose from 'mongoose';
import { applyCommon, toJsonPlugin, branchPlugin } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const ymd = { type: String, match: /^\d{4}-\d{2}-\d{2}$/ };

const logSchema = new Schema({
  text: { type: String, maxlength: 1000 },
  from: String,
  to: String,
  by: { type: ObjectId, ref: 'User' },
  byName: String,
  at: { type: Date, default: Date.now },
}, { _id: false });

// ---------- Material issue: job material that did not come back ----------
export const ISSUE_STATUSES = ['open', 'with_technician', 'awaiting_decision', 'closed'];
export const ISSUE_REASONS = ['will_return', 'lost', 'damaged', 'used_extra'];

const materialIssueSchema = new Schema({
  serviceId: { type: ObjectId, ref: 'Service', required: true },
  ticketNo: Number,
  customerId: { type: ObjectId, ref: 'Customer' },
  lineId: { type: ObjectId, required: true }, // Service.materials[]._id
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true },
  unit: String,
  qty: { type: Number, required: true, min: 0 }, // quantity missing when the issue was raised
  receivedQty: { type: Number, default: 0, min: 0 },
  receipts: [{ _id: false, qty: Number, note: String, by: { type: ObjectId, ref: 'User' }, byName: String, at: { type: Date, default: Date.now } }], // each return to the store
  foundBy: { type: ObjectId, ref: 'User' }, // who marked the work done and so raised the issue
  foundByName: String,
  unitCost: { type: Number, default: 0 }, // paise, for the value shown to the decider
  technicianId: { type: ObjectId, ref: 'User' },
  helperId: { type: ObjectId, ref: 'User' },
  status: { type: String, enum: ISSUE_STATUSES, default: 'open' },
  reason: { kind: { type: String, enum: ISSUE_REASONS }, note: String, by: { type: ObjectId, ref: 'User' }, byName: String, at: Date },
  outcome: { type: String, enum: ['returned', 'written_off', 'deducted'] },
  // Salary cuts: each is an HR advance recovered in that month's payroll (Advance.ref → this issue).
  deductions: [{ _id: false, userId: { type: ObjectId, ref: 'User' }, name: String, amount: Number, advanceId: ObjectId, adjustmentId: ObjectId }],
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  decisionNote: String,
  closedAt: Date,
  history: [logSchema],
}, { timestamps: true });
applyCommon(materialIssueSchema);
materialIssueSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
materialIssueSchema.index({ tenantId: 1, serviceId: 1 });
materialIssueSchema.index({ tenantId: 1, technicianId: 1, status: 1 });
export const MaterialIssue = model('MaterialIssue', materialIssueSchema);

// ---------- Field collection: money a technician collected on site, until the office confirms it ----------
const fieldCollectionSchema = new Schema({
  paymentId: { type: ObjectId, ref: 'Payment', required: true },
  serviceId: { type: ObjectId, ref: 'Service', required: true },
  ticketNo: Number,
  userId: { type: ObjectId, ref: 'User', required: true }, // collector
  amount: { type: Number, required: true, min: 1 },
  mode: String,
  reference: String,
  status: { type: String, enum: ['with_collector', 'confirmed'], default: 'with_collector' },
  confirmedBy: { type: ObjectId, ref: 'User' },
  confirmedByName: String,
  confirmedAt: Date,
}, { timestamps: true });
applyCommon(fieldCollectionSchema);
fieldCollectionSchema.index({ tenantId: 1, paymentId: 1 }, { unique: true });
fieldCollectionSchema.index({ tenantId: 1, status: 1, userId: 1 });
export const FieldCollection = model('FieldCollection', fieldCollectionSchema);

// ---------- Warranty & service partners (brand service centres, repair vendors) ----------
const servicePartnerSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 140 },
  company: { type: String, trim: true, maxlength: 140 },
  phone: { type: String, trim: true, maxlength: 20 },
  email: { type: String, trim: true, lowercase: true, maxlength: 160 },
  address: { type: String, trim: true, maxlength: 500 },
  city: { type: String, trim: true, maxlength: 80 },
  state: { type: String, trim: true, maxlength: 80 },
  pincode: { type: String, trim: true, maxlength: 6 },
  gstin: { type: String, trim: true, uppercase: true, maxlength: 15 },
  legalName: { type: String, trim: true, maxlength: 160 }, // from the GST data provider, when one is configured
  openingBalance: { type: Number, default: 0, min: 0 }, // what we owed them before using the CRM, paise
  handles: { type: String, trim: true, maxlength: 300 }, // brands / products they repair
  turnaroundDays: { type: Number, min: 1, max: 365 },
  notes: { type: String, maxlength: 2000 },
  active: { type: Boolean, default: true },
}, { timestamps: true });
applyCommon(servicePartnerSchema);
servicePartnerSchema.index({ tenantId: 1, name: 1 });
export const ServicePartner = model('ServicePartner', servicePartnerSchema);

// ---------- Warranty & service case ----------
// "Converted": the case became a service visit (terminal, like Closed and Cancelled).
export const CASE_STATUSES = ['Received', 'In repair', 'With partner', 'Back from partner', 'Awaiting customer', 'Delivered', 'Closed', 'Cancelled', 'Converted'];
export const OPEN_CASE_STATUSES = ['Received', 'In repair', 'With partner', 'Back from partner', 'Awaiting customer', 'Delivered']; // not yet closed
export const DONE_CASE_STATUSES = ['Closed', 'Cancelled', 'Converted'];
export const READY_CASE_STATUSES = ['Back from partner', 'Awaiting customer']; // back from the vendor or waiting for the customer
export const TRANSPORT_LEGS = ['from_customer', 'to_partner', 'from_partner', 'to_customer'];
export const MATERIAL_AT = ['with_us', 'with_customer', 'with_partner']; // where the product is when a case is closed or cancelled
/** Work by our engineer on an on-site case: "Started" moves a new case to In repair, "Done" to Awaiting customer. */
export const WORK_STATUSES = ['not_started', 'started', 'done'];

const transportSchema = new Schema({
  leg: { type: String, enum: TRANSPORT_LEGS, required: true },
  date: { ...ymd, required: true },
  mode: { type: String, enum: ['courier', 'hand'], default: 'courier' },
  courier: { type: String, maxlength: 80 },
  docket: { type: String, maxlength: 80 },
  person: { type: String, maxlength: 80 },
  vehicle: { type: String, maxlength: 30 }, // by transport: lorry / van number
  note: { type: String, maxlength: 300 },
  photoId: { type: ObjectId, ref: 'FileObject' }, // LR copy, parcel or signed challan
  by: { type: ObjectId, ref: 'User' },
  byName: String,
  at: { type: Date, default: Date.now },
  editedByName: String,
  editedAt: Date,
});
transportSchema.plugin(toJsonPlugin);

const warrantyCaseSchema = new Schema({
  caseNo: { type: Number, required: true },
  kind: { type: String, enum: ['Warranty', 'Repair'], default: 'Warranty' },
  customerId: { type: ObjectId, ref: 'Customer', required: true },
  serviceId: { type: ObjectId, ref: 'Service' }, // ticket the product came in from
  convertedServiceId: { type: ObjectId, ref: 'Service' }, // ticket created from this case
  item: { type: String, required: true, trim: true, maxlength: 160 },
  brand: { type: String, trim: true, maxlength: 80 },
  model: { type: String, trim: true, maxlength: 80 },
  serial: { type: String, trim: true, maxlength: 80 },
  qty: { type: Number, default: 1, min: 1 },
  problem: { type: String, maxlength: 2000 },
  customerNote: { type: String, maxlength: 500 }, // for the customer, e.g. "Brand will replace the board in 7 days"
  accessories: { type: String, maxlength: 300 },
  purchaseDate: ymd,
  handling: { type: String, enum: ['undecided', 'onsite', 'offsite'], default: 'undecided' },
  engineerId: { type: ObjectId, ref: 'User' },
  workStatus: { type: String, enum: WORK_STATUSES, default: 'not_started' }, // on site: our engineer's work
  partnerId: { type: ObjectId, ref: 'ServicePartner' },
  docketNo: { type: String, trim: true, maxlength: 80 }, // partner's docket / RMA number
  receivedOn: ymd,
  sentOn: ymd, // given to partner
  expectedBackOn: ymd,
  backOn: ymd, // received back from partner
  deliveredOn: ymd,
  transport: [transportSchema],
  status: { type: String, enum: CASE_STATUSES, default: 'Received' },
  chargeType: { type: String, enum: ['free', 'paid'], default: 'free' },
  customerCharge: { type: Number, default: 0, min: 0 }, // paise
  customerPaymentIds: [{ type: ObjectId, ref: 'Payment' }],
  partnerCharge: { type: Number, default: 0, min: 0 }, // what the partner bills us, paise
  photoIds: [{ type: ObjectId, ref: 'FileObject' }],
  voiceIds: [{ type: ObjectId, ref: 'FileObject' }], // voice notes from the engineer / desk
  closeNote: String,
  cancelReason: String,
  materialAt: { type: String, enum: MATERIAL_AT }, // where the product was left when closed or cancelled
  closedOn: ymd,
  overdueAlertedOn: ymd,
  createdBy: { type: ObjectId, ref: 'User' },
  history: [logSchema],
}, { timestamps: true });
applyCommon(warrantyCaseSchema);
warrantyCaseSchema.plugin(branchPlugin);
warrantyCaseSchema.index({ tenantId: 1, caseNo: 1 }, { unique: true });
warrantyCaseSchema.index({ tenantId: 1, status: 1, updatedAt: -1 });
warrantyCaseSchema.index({ tenantId: 1, partnerId: 1 });
warrantyCaseSchema.index({ tenantId: 1, customerId: 1 });
export const WarrantyCase = model('WarrantyCase', warrantyCaseSchema);

// ---------- Money paid to a service partner ----------
const partnerPaymentSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'ServicePartner', required: true },
  caseId: { type: ObjectId, ref: 'WarrantyCase' },
  amount: { type: Number, required: true, min: 1 }, // paise
  mode: { type: String, enum: ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'], default: 'Bank transfer' },
  reference: { type: String, maxlength: 120 },
  accountId: { type: ObjectId, ref: 'BillingAccount' }, // the cash or bank account it was paid from
  entryId: { type: ObjectId, ref: 'AccountEntry' }, // the "money out" entry that posts it to that account
  paidOn: { ...ymd, required: true },
  note: { type: String, maxlength: 300 },
  by: { type: ObjectId, ref: 'User' },
  byName: String,
}, { timestamps: true });
applyCommon(partnerPaymentSchema);
partnerPaymentSchema.index({ tenantId: 1, partnerId: 1, paidOn: -1 });
partnerPaymentSchema.index({ tenantId: 1, caseId: 1 });
export const PartnerPayment = model('PartnerPayment', partnerPaymentSchema);

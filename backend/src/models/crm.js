import mongoose from 'mongoose';
import { applyCommon, toJsonPlugin, branchPlugin } from './plugins.js';
import { LEAD_STAGES, LEAD_PRIORITIES, SERVICE_STATUSES, DOC_TYPES } from '../config/permissions.js';
import { signedUrl } from '../utils/fileUrl.js';
import { leadScore } from '../utils/leadScore.js';
import { barcodeKeyPlugin } from './barcode-key.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const noteSchema = new Schema({
  text: { type: String, required: true, maxlength: 5000 },
  by: { type: ObjectId, ref: 'User' },
  byName: String,
  at: { type: Date, default: Date.now },
});
noteSchema.plugin(toJsonPlugin);

const historySchema = new Schema({
  from: String,
  to: String,
  by: { type: ObjectId, ref: 'User' },
  byName: String,
  at: { type: Date, default: Date.now },
  note: String,
}, { _id: false });

// ---------- Customer (contact) ----------
const customerSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 140 },
  company: { type: String, trim: true, maxlength: 140 },
  email: { type: String, trim: true, lowercase: true, maxlength: 160 },
  phone: { type: String, trim: true, maxlength: 20 },
  whatsapp: { type: String, trim: true, maxlength: 20 },
  gstin: { type: String, trim: true, uppercase: true, maxlength: 15 },
  address: { type: String, trim: true, maxlength: 500 },
  // Where goods go when it is not the billing address (printed as "Ship to").
  shippingAddress: { type: String, trim: true, maxlength: 500 },
  city: { type: String, trim: true },
  pincode: { type: String, trim: true, maxlength: 6 },
  state: { type: String, trim: true },
  tags: [{ type: String, trim: true }],
  ownerId: { type: ObjectId, ref: 'User' },
  sourceLeadId: { type: ObjectId, ref: 'Lead' },
  custom: { type: Map, of: Schema.Types.Mixed },
  notes: [noteSchema],
}, { timestamps: true });
applyCommon(customerSchema);
customerSchema.plugin(branchPlugin);
customerSchema.index({ tenantId: 1, phone: 1 });
customerSchema.index({ tenantId: 1, email: 1 });
customerSchema.index({ tenantId: 1, name: 1 });
export const Customer = model('Customer', customerSchema);

// A pinned map point: who set it and how ('start' = GPS at work start, 'manual' / 'pin' = pinned by hand, 'link' = from a maps link).
const geoSchema = new Schema({ lat: Number, lng: Number, accuracy: Number, at: Date, by: { type: ObjectId, ref: 'User' }, byName: String, source: String }, { _id: false });

// ---------- Lead ----------
const leadSchema = new Schema({
  leadNo: { type: Number, required: true },
  title: { type: String, enum: ['', 'Mr.', 'Ms.', 'Mrs.', 'Miss', 'Dr.', 'M/s.'], default: '' },
  firstName: { type: String, required: true, trim: true, maxlength: 80 },
  lastName: { type: String, trim: true, maxlength: 80 },
  company: { type: String, trim: true, maxlength: 140 },
  email: { type: String, trim: true, lowercase: true, maxlength: 160 },
  phone: { type: String, trim: true, maxlength: 20 },
  whatsapp: { type: String, trim: true, maxlength: 20 },
  location: { type: String, trim: true, maxlength: 200 },
  source: { type: String, trim: true, maxlength: 60 },
  industry: { type: String, trim: true, maxlength: 80 },
  interest: { type: String, trim: true, maxlength: 140 },
  value: { type: Number, default: 0, min: 0 }, // paise
  priority: { type: String, enum: LEAD_PRIORITIES, default: 'Warm' },
  stage: { type: String, enum: LEAD_STAGES, default: 'New Enquiry', index: true },
  score: { type: Number, default: 0, min: 0, max: 100 },
  followUp: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ }, // local date YYYY-MM-DD
  lostReason: { type: String, maxlength: 300 },
  assigneeId: { type: ObjectId, ref: 'User', index: true },
  ownerId: { type: ObjectId, ref: 'User' },
  tags: [{ type: String, trim: true }],
  custom: { type: Map, of: Schema.Types.Mixed },
  notes: [noteSchema],
  history: [historySchema],
  convertedAt: Date,
  customerId: { type: ObjectId, ref: 'Customer' },
  stageChangedAt: { type: Date, default: Date.now },
  siteLocation: geoSchema, // the site, pinned on a site visit (sales staff's phone GPS)
}, { timestamps: true });
applyCommon(leadSchema);
leadSchema.plugin(branchPlugin);
// The score is MangoFlo's own estimate from the stage and priority (utils/leadScore.js): worked out
// on every save, and on load for leads saved before that, so it never shows a stale number.
leadSchema.pre('validate', function scoreLead() { this.score = leadScore(this); });
leadSchema.post('init', function scoreLoaded() {
  if (!this.isSelected('stage') || !this.isSelected('priority')) return;
  const s = leadScore(this);
  if (this.score !== s) this.score = s;
});
leadSchema.index({ tenantId: 1, leadNo: 1 }, { unique: true });
leadSchema.index({ tenantId: 1, stage: 1, updatedAt: -1 });
leadSchema.index({ tenantId: 1, phone: 1 });
leadSchema.index({ tenantId: 1, email: 1 });
leadSchema.index({ tenantId: 1, followUp: 1 });
leadSchema.virtual('name').get(function name() { return [this.firstName, this.lastName].filter(Boolean).join(' '); });
export const Lead = model('Lead', leadSchema);

// ---------- Service ticket / Job ----------
const PHOTO_STAGES = ['before', 'after', 'report'];
const jobPhotoSchema = new Schema({ fileId: { type: ObjectId, ref: 'FileObject' }, stage: { type: String, enum: PHOTO_STAGES }, by: { type: ObjectId, ref: 'User' }, at: { type: Date, default: Date.now } }, { _id: false });

/**
 * An earlier allocation of the ticket (modules/serviceops "Re-allocate"): who had it, how far the
 * work got and its photos, kept when the ticket goes back to Assigned for a new (or the same) crew.
 */
const allocationSchema = new Schema({
  technicianId: { type: ObjectId, ref: 'User' },
  technicianName: String,
  helperId: { type: ObjectId, ref: 'User' },
  helperName: String,
  status: String, // status when it was re-allocated
  stage: String, // its desk stage then (billing = done, waiting for the office bill)
  assignedAt: Date,
  startedAt: Date,
  pendingReason: String,
  startLocation: geoSchema,
  photos: [jobPhotoSchema],
  charges: Number, // ticket amounts at that moment (paise); they stay on the ticket
  paid: Number,
  // Finished work taken back from the Billing stage: when and how it was done, and how it was being billed.
  doneAt: Date,
  doneByName: String,
  resolution: String,
  billing: String, // site | office
  quoteTotal: Number, // the office's saved quotation then (paise), if any
  by: { type: ObjectId, ref: 'User' },
  byName: String,
  at: { type: Date, default: Date.now },
});
allocationSchema.plugin(toJsonPlugin);

/**
 * Material on a job. Stock leaves the store when it is issued (custody of the technician),
 * `used` is consumed at the site, `returned` comes back to the store. Whatever is left
 * (issued − used − returned) after work is done becomes a material issue (modules/serviceops).
 */
const jobMaterialSchema = new Schema({
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, trim: true, maxlength: 160 },
  unit: { type: String, default: 'Nos', maxlength: 12 },
  status: { type: String, enum: ['requested', 'issued', 'rejected'], default: 'requested' },
  bought: { type: Boolean, default: false }, // bought by the technician on site: no stock movement
  requested: { type: Number, default: 0, min: 0 },
  issued: { type: Number, default: 0, min: 0 },
  used: { type: Number, default: 0, min: 0 },
  returned: { type: Number, default: 0, min: 0 },
  rate: { type: Number, default: 0, min: 0 }, // paise per unit charged to the customer (GST inclusive)
  gstRate: { type: Number, default: 18 },
  unitCost: { type: Number, default: 0, min: 0 }, // paise, purchase cost for valuation
  chargeable: { type: Boolean, default: true },
  charged: { type: Number, default: 0 }, // part of Service.charges this line contributes (used × rate)
  note: { type: String, maxlength: 300 },
  decisionNote: { type: String, maxlength: 300 },
  requestedBy: { type: ObjectId, ref: 'User' },
  requestedByName: String,
  requestedAt: Date,
  issuedBy: { type: ObjectId, ref: 'User' },
  issuedByName: String,
  issuedAt: Date,
});
jobMaterialSchema.plugin(toJsonPlugin);

const extraChargeSchema = new Schema({
  label: { type: String, required: true, maxlength: 160 },
  amount: { type: Number, required: true, min: 0 }, // paise; 0 = extra work with no charge
  by: { type: ObjectId, ref: 'User' },
  byName: String,
  at: { type: Date, default: Date.now },
});
extraChargeSchema.plugin(toJsonPlugin);

/** A priced line of the office's quotation or bill for a ticket (rate in paise, GST inclusive). */
const billLineSchema = new Schema({
  label: { type: String, required: true, trim: true, maxlength: 200 },
  qty: { type: Number, min: 0, default: 1 },
  unit: { type: String, trim: true, maxlength: 20 },
  rate: { type: Number, min: 0, default: 0 },
  productId: { type: ObjectId, ref: 'Product' },
  gstRate: { type: Number, min: 0, max: 28 },
}, { _id: false });

const serviceSchema = new Schema({
  ticketNo: { type: Number, required: true },
  kind: { type: String, enum: ['Service', 'Job'], default: 'Service' },
  customerId: { type: ObjectId, ref: 'Customer', required: true },
  // One or more issue types, comma-separated ("Camera Issue, Automation Issue").
  issueType: { type: String, trim: true, maxlength: 300 },
  product: { type: String, trim: true, maxlength: 200 }, // the product or model being serviced, as written
  description: { type: String, trim: true, maxlength: 4000 },
  priority: { type: String, enum: ['Low', 'Normal', 'High', 'Urgent'], default: 'Normal' },
  status: { type: String, enum: SERVICE_STATUSES, default: 'New' },
  technicianId: { type: ObjectId, ref: 'User', default: null },
  helperId: { type: ObjectId, ref: 'User', default: null },
  scheduledAt: Date,
  startedAt: Date,
  completedAt: Date,
  address: String,
  charges: { type: Number, default: 0, min: 0 }, // paise
  discount: { type: Number, default: 0, min: 0 },
  paid: { type: Number, default: 0, min: 0 },
  resolution: { type: String, maxlength: 4000 },
  cancelReason: String,
  createdBy: { type: ObjectId, ref: 'User' },
  notes: [noteSchema],
  history: [historySchema],
  // ---- Job workflow (modules/serviceops). `charges` stays the grand total: base charge + extras + charged materials.
  visitMode: { type: String, enum: ['onsite', 'carry_in', 'remote'], default: 'onsite' },
  startLocation: geoSchema, // where the technician was when work started
  siteLocation: geoSchema, // customer site pin
  mapUrl: { type: String, trim: true, maxlength: 500 }, // the Google Maps link given when the ticket was booked
  photos: [jobPhotoSchema],
  allocations: [allocationSchema], // earlier allocations, oldest first
  voiceNotes: [{ _id: false, fileId: { type: ObjectId, ref: 'FileObject' }, seconds: Number, by: { type: ObjectId, ref: 'User' }, byName: String, at: { type: Date, default: Date.now } }],
  materials: [jobMaterialSchema],
  extras: [extraChargeSchema],
  discountRequest: {
    amount: Number, reason: String, status: { type: String, enum: ['pending', 'approved', 'rejected', 'withdrawn'] },
    requestedBy: { type: ObjectId, ref: 'User' }, requestedByName: String, requestedAt: Date,
    approvedAmount: Number, note: String, decidedBy: { type: ObjectId, ref: 'User' }, decidedByName: String, decidedAt: Date,
  },
  signature: { fileId: { type: ObjectId, ref: 'FileObject' }, name: String, by: { type: ObjectId, ref: 'User' }, at: Date },
  engineerSignature: { fileId: { type: ObjectId, ref: 'FileObject' }, name: String, by: { type: ObjectId, ref: 'User' }, at: Date },
  pendingReason: { type: String, maxlength: 500 },
  doneAt: Date,
  doneBy: { type: ObjectId, ref: 'User' },
  // A manager approves the rating before the public report offers the Google review link.
  review: {
    rating: { type: Number, min: 1, max: 5 }, // the company / service
    engineerRating: { type: Number, min: 1, max: 5 }, // the engineer who did the work (optional)
    comment: { type: String, maxlength: 1000 }, by: { type: ObjectId, ref: 'User' }, byName: String, at: Date,
    approvedBy: { type: ObjectId, ref: 'User' }, approvedByName: String, approvedAt: Date,
  },
  billDocId: { type: ObjectId, ref: 'BillingDoc' },
  // When the ticket was last resolved or cancelled; the desk's period filter counts closed tickets by it.
  closedAt: Date,
  // Office billing: the crew finishes the work, the office prices it (quotation) and makes the bill
  // (the "Billing" stage). Site billing goes straight to payment.
  billing: { type: String, enum: ['site', 'office'], default: 'site' },
  quote: { type: new Schema({ lines: [billLineSchema], notes: { type: String, maxlength: 1000 }, savedAt: Date, savedByName: String }, { _id: false }), default: undefined },
  bill: { type: new Schema({ no: Number, lines: [billLineSchema], total: Number, notes: { type: String, maxlength: 1000 }, at: Date, by: { type: ObjectId, ref: 'User' }, byName: String }, { _id: false }), default: undefined },
  reportNo: Number, // service report number, given when work is done
  reportKey: { type: String, select: false }, // secret behind the customer's report link (rotating it revokes old links)
}, { timestamps: true });
applyCommon(serviceSchema);
serviceSchema.plugin(branchPlugin);
serviceSchema.index({ tenantId: 1, ticketNo: 1 }, { unique: true });
serviceSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
serviceSchema.index({ tenantId: 1, technicianId: 1, status: 1 });
serviceSchema.index({ tenantId: 1, customerId: 1 });
serviceSchema.index({ tenantId: 1, helperId: 1, status: 1 });
serviceSchema.index({ tenantId: 1, 'discountRequest.status': 1 });
serviceSchema.index({ tenantId: 1, 'materials.status': 1 });
export const Service = model('Service', serviceSchema);

// ---------- Product ----------
const productSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 160 },
  sku: { type: String, trim: true, maxlength: 60 },
  hsn: { type: String, trim: true, maxlength: 12 },
  category: { type: String, trim: true, maxlength: 80 },
  unit: { type: String, default: 'Nos', maxlength: 12 },
  price: { type: Number, required: true, min: 0 }, // paise, excl. GST
  gstRate: { type: Number, enum: [0, 0.25, 3, 5, 12, 18, 28], default: 18 },
  active: { type: Boolean, default: true },
  // Inventory. Stock is only tracked for goods with trackStock; services and labour have none.
  // `stock` is the running balance and is only changed through services/stock.service.js (which logs a StockMove).
  trackStock: { type: Boolean, default: false },
  stock: { type: Number, default: 0 },
  lowStockAt: { type: Number, default: 0 },
  // Reordering (modules/procure): the quantity to ask for when it is low (0: enough to reach twice the
  // low-stock level), and the usual vendor.
  reorderQty: { type: Number, default: 0, min: 0 },
  vendorId: { type: ObjectId, ref: 'Vendor', default: null },
  purchasePrice: { type: Number, default: 0, min: 0 }, // paise, excl. GST
  brand: { type: String, trim: true, maxlength: 80 },
  photoId: { type: ObjectId, ref: 'FileObject', default: null }, // purpose product.photo
  description: { type: String, trim: true, maxlength: 4000 },
  // Its catalogue page (modules/partners/product-pages.js): the series it is shelved with, further pictures,
  // selling points, manuals and installation documents (PDF), and the products sold with it.
  series: { type: String, trim: true, maxlength: 80 },
  photoIds: [{ type: ObjectId, ref: 'FileObject' }], // purpose product.photo, after photoId
  sellingPoints: { type: String, trim: true, maxlength: 2000 },
  manuals: { type: [new Schema({ fileId: { type: ObjectId, ref: 'FileObject', required: true }, name: { type: String, trim: true, maxlength: 160 } }, { _id: false })], default: [] },
  installDocs: { type: [new Schema({ fileId: { type: ObjectId, ref: 'FileObject', required: true }, name: { type: String, trim: true, maxlength: 160 } }, { _id: false })], default: [] },
  accessoryIds: [{ type: ObjectId, ref: 'Product' }],
  // 'service' items (labour, AMC, visits) never track stock. Unset on older records: read SAC (HSN 99…) as a service.
  kind: { type: String, enum: ['product', 'service'] },
  // How the prices were typed in. `price` and `purchasePrice` are always stored without GST; a price typed
  // with GST is also kept as typed (paise) so the final price shows exactly as entered.
  priceInclGst: { type: Boolean, default: false },
  purchaseInclGst: { type: Boolean, default: false },
  priceGross: { type: Number, default: null, min: 0 },
  purchaseGross: { type: Number, default: null, min: 0 },
  // Specifications (brief §6), in the order typed: up to 30, each name once (validators product.specs).
  specs: { type: [new Schema({ group: { type: String, trim: true, maxlength: 60 }, name: { type: String, trim: true, maxlength: 60 }, value: { type: String, trim: true, maxlength: 200, default: '' } }, { _id: false })], default: [] },
  // Its one barcode: EAN-13 / UPC-A / EAN-8 with a valid check digit, or Code 128 text (utils/barcode.js).
  // Unset on products that have none.
  barcode: { type: String, trim: true, maxlength: 48 },
  // The barcode as it is compared: its kept form in capitals ("abc-1" and "ABC-1" are one), then the other
  // readings of the same number (an EAN-8 that is also a UPC-E, and the UPC-A it stands for). Kept by
  // barcodeKeyPlugin on every write and never shown. Any one of them is held by one product only in a
  // company among those not deleted (the unique index below): unset on products that have no barcode.
  barcodeKeys: { type: [String], default: undefined },
}, { timestamps: true });
applyCommon(productSchema);
productSchema.plugin(barcodeKeyPlugin);
productSchema.index({ tenantId: 1, sku: 1 }, { unique: true, partialFilterExpression: { sku: { $type: 'string' }, deletedAt: null } });
// One product per barcode in a company, in any case and in either reading of the one number: closed in the
// database (a multikey unique index: a key held by one product is refused to any other), so two saves at the
// same moment cannot both get through. The old index on the barcode as typed is dropped by
// services/barcode-keys.service.js once every product has its keys.
productSchema.index({ tenantId: 1, barcodeKeys: 1 }, { unique: true, partialFilterExpression: { barcodeKeys: { $gt: '' }, deletedAt: null } });
productSchema.index({ tenantId: 1, name: 1 });
export const Product = model('Product', productSchema);

// ---------- Billing document (quotation / proforma / invoice / challan / credit note) ----------
const lineSchema = new Schema({
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, maxlength: 200 },
  // Printed under the item name: serial numbers, warranty, model details (one per line).
  description: { type: String, trim: true, maxlength: 2000 },
  hsn: String,
  qty: { type: Number, required: true, min: 0 },
  unit: String,
  unitPrice: { type: Number, required: true, min: 0 },
  discountPct: { type: Number, default: 0, min: 0, max: 100 },
  gstRate: { type: Number, default: 18, min: 0, max: 28 },
  amount: Number, discount: Number, taxable: Number, cgst: Number, sgst: Number, igst: Number, total: Number,
  costPrice: { type: Number, default: 0 }, // paise per unit, captured from Product.purchasePrice for profit reports
}, { _id: false });

const deliverySchema = new Schema({
  vehicle: { type: String, trim: true, maxlength: 40 },
  driver: { type: String, trim: true, maxlength: 80 },
  driverPhone: { type: String, trim: true, maxlength: 20 },
  deliveredTo: { type: String, trim: true, maxlength: 120 },
  deliveredAt: Date,
  note: { type: String, trim: true, maxlength: 500 },
  photoIds: [{ type: ObjectId, ref: 'FileObject' }], // purpose billing.delivery
  signatureId: { type: ObjectId, ref: 'FileObject', default: null },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { _id: false });

// Other charges (delivery, packing…): taxed like the principal supply, at the highest GST rate of the lines.
const otherChargesSchema = new Schema({
  label: { type: String, trim: true, maxlength: 60 },
  amount: { type: Number, min: 0 }, // paise, excl. GST
  gstRate: Number, cgst: Number, sgst: Number, igst: Number, total: Number,
}, { _id: false });

// "Dispatch and reference details": the boxes of the tax invoice's details grid (delivery note, terms of payment, buyer's order,
// transport, terms of delivery...) that a document has no other field for. On invoices, challans and credit notes; every box is
// optional. A date here is a plain day (yyyy-mm-dd), not a moment, so it prints as it was typed in any time zone.
const dispatchDay = () => ({ type: String, trim: true, match: /^\d{4}-\d{2}-\d{2}$/ });
const dispatchSchema = new Schema({
  deliveryNote: { type: String, trim: true, maxlength: 120 },
  deliveryNoteDate: dispatchDay(),
  paymentTerms: { type: String, trim: true, maxlength: 120 },
  referenceDate: dispatchDay(), // the date of `reference`
  otherReferences: { type: String, trim: true, maxlength: 120 },
  buyerOrderNo: { type: String, trim: true, maxlength: 120 },
  buyerOrderDate: dispatchDay(),
  dispatchDocNo: { type: String, trim: true, maxlength: 120 },
  dispatchedThrough: { type: String, trim: true, maxlength: 120 },
  destination: { type: String, trim: true, maxlength: 120 },
  termsOfDelivery: { type: String, trim: true, maxlength: 500 },
}, { _id: false });

const billingDocSchema = new Schema({
  type: { type: String, enum: DOC_TYPES, required: true },
  // 'bos' = bill of supply: no GST on any line, numbered in its own series (QT-BOS/2026-27/0001).
  taxMode: { type: String, enum: ['gst', 'bos'], default: 'gst' },
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  date: { type: Date, default: Date.now },
  dueDate: Date,
  validUntil: Date,
  customerId: { type: ObjectId, ref: 'Customer', required: true },
  // The billed-to as it stood when the document was made. `city` and `pincode` are newer: a document made before them prints without.
  customerSnapshot: { name: String, company: String, gstin: String, address: String, shippingAddress: String, city: String, pincode: String, state: String, phone: String, email: String },
  serviceId: { type: ObjectId, ref: 'Service' },
  leadId: { type: ObjectId, ref: 'Lead' },
  sourceDocId: { type: ObjectId, ref: 'BillingDoc' },
  // Challans and credit notes are 'Issued' when they take effect (stock moves, invoice credit).
  // A 'Draft' invoice (saved as draft) takes effect when issued: it then becomes 'Unpaid'.
  status: { type: String, enum: ['Draft', 'Sent', 'Issued', 'Approved', 'Rejected', 'Unpaid', 'Partially Paid', 'Paid', 'Cancelled', 'Converted'], default: 'Draft' },
  interState: { type: Boolean, default: false },
  items: { type: [lineSchema], validate: [(v) => v.length > 0, 'At least one line item is required'] },
  extraDiscount: { type: Number, default: 0, min: 0 },
  otherCharges: { type: otherChargesSchema, default: undefined },
  // Round the total to the rupee. Missing on documents made before the switch existed = rounded.
  roundOff: Boolean,
  // totals.taxable includes other charges (totals.charges) and the GST includes their tax.
  totals: { subTotal: Number, discount: Number, taxable: Number, cgst: Number, sgst: Number, igst: Number, charges: Number, roundOff: Number, grandTotal: Number },
  reference: { type: String, trim: true, maxlength: 120 }, // PO number, sales person…
  // Bank account printed on the document. Missing (older documents, or no default bank account) =
  // the first bank of the billing settings; null = no bank details.
  bankAccountId: { type: ObjectId, ref: 'BillingAccount' },
  showSeal: Boolean, // print the round seal and signature; missing = shown
  amountPaid: { type: Number, default: 0 },
  // Sum of issued credit notes raised against this invoice (reduces its balance).
  amountCredited: { type: Number, default: 0 },
  // Credit note → the invoice it is raised against.
  againstDocId: { type: ObjectId, ref: 'BillingDoc' },
  // 'auto': issued invoices/challans take goods out of stock and credit notes bring them back.
  // 'none': no stock movement (e.g. invoice made from a challan that already moved the goods,
  // service bills whose material was issued on the job, price-only credit notes).
  stockMode: { type: String, enum: ['auto', 'none'], default: 'auto' },
  delivery: deliverySchema,
  // Invoices, challans and credit notes only (modules/billing-plus/dispatch.js); missing = nothing typed.
  dispatch: { type: dispatchSchema, default: undefined },
  creditApprovalId: { type: ObjectId, ref: 'CreditApproval' },
  notes: String,
  terms: String,
  createdBy: { type: ObjectId, ref: 'User' },
  approvedBy: { type: ObjectId, ref: 'User' },
  approvedAt: Date,
}, { timestamps: true });
applyCommon(billingDocSchema);
billingDocSchema.plugin(branchPlugin);
billingDocSchema.index({ tenantId: 1, type: 1, number: 1 }, { unique: true });
billingDocSchema.index({ tenantId: 1, type: 1, date: -1 });
billingDocSchema.index({ tenantId: 1, customerId: 1 });
billingDocSchema.index({ tenantId: 1, againstDocId: 1 });
billingDocSchema.virtual('balance').get(function balance() { return Math.max(0, (this.totals?.grandTotal || 0) - (this.amountPaid || 0) - (this.amountCredited || 0)); });
export const BillingDoc = model('BillingDoc', billingDocSchema);

// ---------- Payment ----------
const paymentSchema = new Schema({
  customerId: { type: ObjectId, ref: 'Customer', required: true },
  docId: { type: ObjectId, ref: 'BillingDoc' },
  serviceId: { type: ObjectId, ref: 'Service' },
  amount: { type: Number, required: true, min: 1 }, // paise
  mode: { type: String, enum: ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'], default: 'Cash' },
  reference: { type: String, maxlength: 120 },
  receivedAt: { type: Date, default: Date.now },
  receivedBy: { type: ObjectId, ref: 'User' },
  note: String,
  accountId: { type: ObjectId, ref: 'BillingAccount', default: null }, // cash/bank account the money went into
}, { timestamps: true });
applyCommon(paymentSchema);
paymentSchema.index({ tenantId: 1, accountId: 1, receivedAt: 1 });
paymentSchema.index({ tenantId: 1, receivedAt: -1 });
paymentSchema.index({ tenantId: 1, docId: 1 });
export const Payment = model('Payment', paymentSchema);

// ---------- Task / To-do ----------
const taskSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 300 },
  description: { type: String, maxlength: 4000 },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // due date
  time: { type: String, match: /^\d{2}:\d{2}$/ },
  priority: { type: String, enum: ['Low', 'Normal', 'High'], default: 'Normal' },
  type: { type: String, enum: ['Task', 'Call', 'Meeting', 'Follow-up'], default: 'Task' },
  assigneeId: { type: ObjectId, ref: 'User', required: true },
  createdBy: { type: ObjectId, ref: 'User' },
  done: { type: Boolean, default: false },
  doneAt: Date,
  recurrence: { type: String, enum: ['none', 'daily', 'weekly', 'monthly'], default: 'none' },
  related: { kind: { type: String, enum: [null, 'lead', 'customer', 'service'] }, id: ObjectId, label: String },
  remindedAt: Date,
  // Voice message (Record & schedule): the recording plays in the to-do list; the reminder at date + time delivers it.
  voiceFileId: { type: ObjectId, ref: 'FileObject', default: null },
  voiceSeconds: { type: Number, min: 0, max: 600 },
  // Work structure (modules/work): a sub-task's parent (one level deep), and the to-dos this one waits
  // for. Neither can be completed while what it depends on is still open.
  parentId: { type: ObjectId, ref: 'Task', default: null },
  blockedBy: { type: [ObjectId], ref: 'Task', default: undefined },
  // Proof the giver asked for. Record proofs (invoice, payment, dispatch) are checked against the
  // record; a photo, document or customer reply is checked by the giver (verify).
  proof: {
    type: new Schema({
      need: { type: String, enum: ['invoice', 'payment', 'dispatch', 'photo', 'document', 'customer_reply'], required: true },
      docId: { type: ObjectId, ref: 'BillingDoc' },
      paymentId: { type: ObjectId, ref: 'Payment' },
      fileIds: { type: [ObjectId], ref: 'FileObject', default: undefined },
      note: { type: String, maxlength: 1000 },
      at: Date,
    }, { _id: false }),
    default: undefined,
  },
  // waiting_proof: marked done without the proof (stays open); waiting_check: proof given, the giver
  // checks it; verified; disputed: the giver sent it back (open again).
  verify: {
    type: new Schema({
      state: { type: String, enum: ['waiting_proof', 'waiting_check', 'verified', 'disputed'] },
      by: { type: ObjectId, ref: 'User' }, byName: String, at: Date, note: { type: String, maxlength: 500 },
    }, { _id: false }),
    default: undefined,
  },
  blocker: {
    type: new Schema({ reason: { type: String, maxlength: 500 }, at: Date, by: { type: ObjectId, ref: 'User' }, byName: String }, { _id: false }),
    default: undefined,
  },
  history: {
    type: [new Schema({ at: Date, by: { type: ObjectId, ref: 'User' }, byName: String, what: { type: String, maxlength: 300 } }, { _id: false })],
    default: undefined,
  },
}, { timestamps: true });
applyCommon(taskSchema);
taskSchema.index({ tenantId: 1, parentId: 1 }, { partialFilterExpression: { parentId: { $type: 'objectId' } } });
taskSchema.virtual('voiceUrl').get(function voiceUrl() { return this.voiceFileId ? signedUrl(this.voiceFileId) : null; });
// The proof files, as signed, time-limited links for whoever may see the to-do.
taskSchema.virtual('proofUrls').get(function proofUrls() { return (this.proof?.fileIds || []).map((id) => signedUrl(id)); });
taskSchema.index({ tenantId: 1, assigneeId: 1, date: 1 });
taskSchema.index({ tenantId: 1, done: 1, date: 1 });
export const Task = model('Task', taskSchema);

import mongoose from 'mongoose';
import { applyCommon, branchPlugin } from '../../models/plugins.js';
import { creditDaysSchemaCheck } from '../../utils/creditDays.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * The buying chain: a purchase request (someone needs goods) → a purchase order to a vendor → goods
 * receipts as the goods arrive (they bring the stock in) → the vendor's bill (an existing Purchase,
 * with orderId, which then moves no stock of its own). Each document links to the one before and
 * after it. Money is integer paise.
 */

const requestLine = new Schema({
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, trim: true, maxlength: 200 },
  unit: { type: String, maxlength: 12 },
  qty: { type: Number, required: true, min: 0.001 },
  note: { type: String, trim: true, maxlength: 300 },
}, { _id: false });

const purchaseRequestSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  items: { type: [requestLine], validate: [(v) => v.length > 0, 'At least one item is required'] },
  reason: { type: String, trim: true, maxlength: 500 },
  neededBy: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  vendorId: { type: ObjectId, ref: 'Vendor' }, // suggested vendor
  // pending → approved → ordered; or rejected / cancelled.
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'ordered', 'cancelled'], default: 'pending' },
  source: { type: String, enum: ['person', 'rule'], default: 'person' },
  requestedBy: { type: ObjectId, ref: 'User' },
  requestedByName: String,
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  decisionNote: { type: String, maxlength: 500 },
  orderId: { type: ObjectId, ref: 'PurchaseOrder', default: null },
}, { timestamps: true });
applyCommon(purchaseRequestSchema);
purchaseRequestSchema.plugin(branchPlugin);
purchaseRequestSchema.index({ tenantId: 1, number: 1 }, { unique: true });
purchaseRequestSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
purchaseRequestSchema.index({ tenantId: 1, 'items.productId': 1, status: 1 });
export const PurchaseRequest = model('PurchaseRequest', purchaseRequestSchema);

const orderLine = new Schema({
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, trim: true, maxlength: 200 },
  hsn: String,
  unit: { type: String, maxlength: 12 },
  qty: { type: Number, required: true, min: 0.001 },
  unitPrice: { type: Number, required: true, min: 0 }, // agreed cost excl. GST
  gstRate: { type: Number, default: 18, min: 0, max: 28 },
  received: { type: Number, default: 0, min: 0 },
  billed: { type: Number, default: 0, min: 0 },
  warrantyMonths: { type: Number, min: 0, max: 120 }, // the vendor's warranty on this line (from its quote); else the vendor's
}, { _id: true });

/** One dispatch the vendor reported from its partner portal: how it is coming and when. */
const shipmentSchema = new Schema({
  carrier: { type: String, required: true, trim: true, maxlength: 80 }, // transport or courier
  trackingNo: { type: String, trim: true, maxlength: 80 }, // docket, LR or tracking number
  dispatchedOn: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  expectedOn: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  note: { type: String, trim: true, maxlength: 300 },
  at: { type: Date, default: Date.now },
  byName: String,
  // What is in it (docs/VENDOR_SCM_PLAN.md, phase 3): the quantity per order line and how many
  // serial numbers the vendor listed (the serials are DispatchSerial rows), and the vendor's invoice.
  lines: { type: [new Schema({ lineId: ObjectId, qty: Number, serialCount: { type: Number, default: 0 } }, { _id: false })], default: undefined },
  invoiceId: { type: ObjectId, ref: 'VendorInvoice', default: null },
  // The courier's steps (procure/courier.js): where it is now and every step recorded, by the vendor or the company.
  // A dispatch made before steps existed has neither: it reads as Dispatched.
  status: { type: String, enum: ['dispatched', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'received'] },
  trail: { type: [new Schema({ status: { type: String, required: true }, at: { type: Date, default: Date.now }, by: { type: String, enum: ['vendor', 'company'], required: true }, byName: String, note: { type: String, maxlength: 300 } }, { _id: false })], default: undefined },
}, { _id: true });

const purchaseOrderSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  date: { type: Date, default: Date.now },
  expectedAt: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  vendorSnapshot: { name: String, company: String, gstin: String, phone: String },
  requestIds: [{ type: ObjectId, ref: 'PurchaseRequest' }],
  items: { type: [orderLine], validate: [(v) => v.length > 0, 'At least one item is required'] },
  totals: { taxable: Number, tax: Number, grandTotal: Number },
  // open → partly_received → received → billed; cancelled only before anything arrives.
  status: { type: String, enum: ['open', 'partly_received', 'received', 'billed', 'cancelled'], default: 'open' },
  // Counts every change to what the status is worked out from (goods received, a bill recorded, cancelled
  // or deleted, a shortage closed as not coming). The status is written only if this is still what it was
  // when it was worked out, so two changes at the same moment never leave the older answer standing
  // (service.js refreshOrderStatus). Orders made before it have none: read as 0.
  statusRev: { type: Number, default: 0, min: 0 },
  // Set when its status could not be settled because the order kept being changed under it (service.js
  // refreshOrderStatus gave up): the 6-hourly job works it out again and takes this off (refreshShortOrders).
  statusStaleAt: Date,
  notes: { type: String, maxlength: 2000 },
  // How the company pays for it, chosen when ordering: credit (within creditDays of the vendor's
  // bill), advance (in full before the vendor dispatches) or on delivery (in full when it arrives).
  terms: { type: String, enum: ['credit', 'advance', 'on_delivery'], default: 'credit' },
  creditDays: { type: Number, min: 0, validate: creditDaysSchemaCheck, default: 0 }, // at most 30 for a new order; an order made before keeps what it had (utils/creditDays.js)
  // The vendor's side, from its partner portal: sent (waiting for it) → accepted → dispatched, or
  // declined (the order is then cancelled). Orders made before this have none: read as 'sent'.
  vendorState: { type: String, enum: ['sent', 'accepted', 'declined', 'dispatched'], default: 'sent' },
  vendorNote: { type: String, maxlength: 500 }, // why the vendor declined
  acceptedAt: Date,
  acceptedByName: String, // who at the vendor approved it
  declinedAt: Date,
  shipments: { type: [shipmentSchema], default: [] },
  quoteId: { type: ObjectId, ref: 'VendorQuote', default: null }, // the vendor's quote it was made from
  receiptIds: [{ type: ObjectId, ref: 'GoodsReceipt' }],
  billIds: [{ type: ObjectId, ref: 'Purchase' }],
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(purchaseOrderSchema);
purchaseOrderSchema.plugin(branchPlugin);
purchaseOrderSchema.index({ tenantId: 1, number: 1 }, { unique: true });
purchaseOrderSchema.index({ tenantId: 1, status: 1, date: -1 });
purchaseOrderSchema.index({ tenantId: 1, vendorId: 1, date: -1 });
purchaseOrderSchema.index({ tenantId: 1, statusStaleAt: 1 }, { partialFilterExpression: { statusStaleAt: { $type: 'date' } } });
purchaseOrderSchema.index({ tenantId: 1, 'items.productId': 1, status: 1 });
export const PurchaseOrder = model('PurchaseOrder', purchaseOrderSchema);

const receiptLine = new Schema({
  lineId: { type: ObjectId, required: true }, // the order line
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, maxlength: 200 },
  qty: { type: Number, required: true, min: 0.001 }, // what arrived
  // Phase 4: the serials scanned (one per unit) and the batch or lot, and, on a receipt with
  // inspection, how much of it passed (into stock) and was damaged (to quarantine) so far.
  serials: { type: [String], default: undefined },
  batch: { type: String, trim: true, maxlength: 60 },
  passed: { type: Number, min: 0 },
  damaged: { type: Number, min: 0 },
  reason: { type: String, trim: true, maxlength: 300 }, // why quantities were damaged (no serials)
  fileIds: { type: [{ type: ObjectId, ref: 'FileObject' }], default: undefined }, // photos of the damaged quantity
}, { _id: false });

/** One step of an inspection: who decided how much, and when. */
const inspectionStep = new Schema({
  at: { type: Date, default: Date.now },
  byName: String,
  passed: Number,
  damaged: Number,
  note: { type: String, trim: true, maxlength: 500 },
}, { _id: false });

/**
 * Goods that arrived on an order. A plain receipt puts them in stock at once. A receipt with
 * inspection (phase 4) keeps them out of stock while `inspecting`: each unit or quantity is passed
 * (into stock) or damaged (quarantine), and the receipt is `done` once all of it is decided.
 */
const goodsReceiptSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  orderId: { type: ObjectId, ref: 'PurchaseOrder', required: true },
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  items: { type: [receiptLine], validate: [(v) => v.length > 0, 'At least one item is required'] },
  receivedAt: { type: Date, default: Date.now },
  receivedBy: { type: ObjectId, ref: 'User' },
  receivedByName: String,
  challanNo: { type: String, trim: true, maxlength: 60 }, // the vendor's delivery note
  note: { type: String, trim: true, maxlength: 500 },
  inspection: { type: Boolean, default: false },
  state: { type: String, enum: ['done', 'inspecting'], default: 'done' },
  shipmentId: { type: ObjectId, default: null }, // the vendor's dispatch it is, when chosen
  missing: { type: [String], default: undefined }, // serials the vendor listed that were not in the goods
  unexpected: { type: [String], default: undefined }, // serials scanned that the vendor had not listed
  partial: { type: Boolean, default: false }, // one sitting of a delivery still being scanned: what the vendor listed and was not scanned yet is not counted missing
  inspectedAt: Date, // when the last of it was decided
  inspectedByName: String,
  inspections: { type: [inspectionStep], default: undefined },
  claimId: { type: ObjectId, ref: 'VendorClaim', default: null }, // a replacement for this shortage or damage claim (phase 5)
}, { timestamps: true });
applyCommon(goodsReceiptSchema);
goodsReceiptSchema.plugin(branchPlugin);
goodsReceiptSchema.index({ tenantId: 1, number: 1 }, { unique: true });
goodsReceiptSchema.index({ tenantId: 1, orderId: 1 });
goodsReceiptSchema.index({ tenantId: 1, state: 1, receivedAt: -1 });
export const GoodsReceipt = model('GoodsReceipt', goodsReceiptSchema);

/**
 * A serial number the vendor listed on a dispatch (phase 3), before the goods arrive. One serial is
 * live once in the company: listed (expected) or received. Missing (not in the goods) or withdrawn
 * frees it. Received ones are matched at the goods receipt (phase 4).
 */
const dispatchSerialSchema = new Schema({
  serial: { type: String, required: true, trim: true, uppercase: true, maxlength: 80 },
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  orderId: { type: ObjectId, ref: 'PurchaseOrder', required: true },
  shipmentId: { type: ObjectId, required: true },
  lineId: { type: ObjectId, required: true },
  productId: { type: ObjectId, ref: 'Product', default: null },
  name: { type: String, maxlength: 200 },
  status: { type: String, enum: ['expected', 'received', 'missing', 'withdrawn'], default: 'expected' },
  live: { type: Boolean, default: true }, // expected or received: the serial is taken
  receiptId: { type: ObjectId, ref: 'GoodsReceipt', default: null },
}, { timestamps: true });
applyCommon(dispatchSerialSchema, { soft: false });
dispatchSerialSchema.index({ tenantId: 1, serial: 1 }, { unique: true, partialFilterExpression: { live: true }, name: 'one_live_serial' });
dispatchSerialSchema.index({ tenantId: 1, orderId: 1, shipmentId: 1 });
export const DispatchSerial = model('DispatchSerial', dispatchSerialSchema);

/**
 * The vendor's invoice for a dispatch (phase 3): its number (once per vendor), date, amount and the
 * file it uploaded. The bill recorded from it (Billing → Purchases) is linked when it is made.
 */
const vendorInvoiceSchema = new Schema({
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  orderId: { type: ObjectId, ref: 'PurchaseOrder', required: true },
  shipmentId: { type: ObjectId, required: true },
  number: { type: String, required: true, trim: true, maxlength: 60 }, // as the vendor wrote it
  key: { type: String, required: true }, // the number upper-cased without spaces: matched once per vendor
  date: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  amount: { type: Number, min: 0, default: null }, // with GST, paise
  fileIds: [{ type: ObjectId, ref: 'FileObject' }],
  purchaseId: { type: ObjectId, ref: 'Purchase', default: null },
  byName: String,
  // The vendor's own tax invoice, made in its portal from the dispatch (modules/vendor-invoices). It is "made in the portal" when `lines`
  // is not empty; a row without lines is a file only (the number, date, amount and file typed with the dispatch) and works as it always did.
  // Every field is optional, so no data is moved. Money is integer paise; a day is a plain yyyy-mm-dd; `time` is India time.
  time: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  reverseCharge: { type: String, enum: ['Y', 'N'] },
  interState: Boolean, // decided from the two GSTINs' states when the invoice is saved; the company's bill takes it (procure/service.js billOrderNow)
  placeOfSupply: { state: String, code: String },
  rev: { type: Number, default: 0 }, // +1 on every save: a stale edit is a 409
  orderNo: { type: String, trim: true, maxlength: 60 },
  orderDate: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  paymentTerms: { type: String, trim: true, maxlength: 40 }, // how the order is paid, as printed
  // Who printed it (the vendor as it was when the invoice was made) and to whom: snapshots, the same shape as a sheet's parties.
  issuer: {
    name: String, addressLines: [String], stateName: String, stateCode: String, gstin: String, pan: String, phones: [String], email: String,
    cin: String, udyam: String, bankLine: String, terms: String, jurisdiction: String,
  },
  billedTo: { name: String, addressLines: [String], stateName: String, stateCode: String, gstin: String, phones: [String], email: String },
  shippedTo: { name: String, addressLines: [String], stateName: String, stateCode: String, gstin: String, phones: [String], email: String },
  transport: { name: String, vehicleNo: String, station: String, grRrNo: String, grRrDate: String, ewayBillNo: String },
  eInvoice: { irn: String, ackNo: String, ackDate: String, qrFileId: { type: ObjectId, ref: 'FileObject' } },
  lines: {
    type: [new Schema({
      lineId: { type: ObjectId, required: true }, poLineId: ObjectId, desc: String, hsn: String, box: String, qty: Number, unit: String,
      unitPrice: Number, gstRate: Number, taxable: Number, cgst: Number, sgst: Number, igst: Number, total: Number,
      orderPrice: Number, orderGstRate: Number, why: String, // what the order said, and the vendor's reason when it differs
    }, { _id: false })],
    default: undefined,
  },
  roundOff: Boolean,
  totals: { subTotal: Number, discount: Number, taxable: Number, cgst: Number, sgst: Number, igst: Number, charges: Number, roundOff: Number, grandTotal: Number },
  madeAt: Date,
  madeByName: String,
}, { timestamps: true });
applyCommon(vendorInvoiceSchema, { soft: false });
vendorInvoiceSchema.index({ tenantId: 1, vendorId: 1, key: 1 }, { unique: true, name: 'one_invoice_number' });
// One invoice per dispatch (already one to one: saveDispatch makes at most one). Run a duplicate check on the live data before the first deploy.
vendorInvoiceSchema.index({ tenantId: 1, shipmentId: 1 }, { unique: true, partialFilterExpression: { shipmentId: { $exists: true } }, name: 'one_invoice_per_dispatch' });
vendorInvoiceSchema.index({ tenantId: 1, orderId: 1 });
export const VendorInvoice = model('VendorInvoice', vendorInvoiceSchema);

/** One line asked for, and the vendor's answer to it (its quantity, price and GST). */
const quoteLine = new Schema({
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, trim: true, maxlength: 200 },
  unit: { type: String, maxlength: 12 },
  qty: { type: Number, required: true, min: 0.001 }, // asked for
  note: { type: String, trim: true, maxlength: 300 },
  available: { type: Number, min: 0 }, // what the vendor can supply (not more than asked)
  unitPrice: { type: Number, min: 0 }, // its price excl. GST, paise
  gstRate: { type: Number, min: 0, max: 28 },
  leadDays: { type: Number, min: 0, max: 365 },
  warrantyMonths: { type: Number, min: 0, max: 120 }, // the vendor's warranty to the company
  remark: { type: String, trim: true, maxlength: 200 },
}, { _id: true });

/**
 * A request for quotation to one vendor and the vendor's quote, in one record. The company asks
 * (from an approved purchase request, or directly); the vendor answers in its partner portal; the
 * company accepts one quote (a purchase order is made from it) or closes it.
 * sent (waiting for the vendor) → quoted (it answered; it may revise until the company decides) →
 * accepted (an order was made) | not_chosen (another vendor's quote was accepted) | rejected (the
 * company said no) | declined (the vendor cannot supply) | cancelled (the company withdrew it).
 */
const vendorQuoteSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  vendorSnapshot: { name: String },
  requestId: { type: ObjectId, ref: 'PurchaseRequest', default: null },
  batchId: { type: ObjectId }, // the quotes asked for together (compared side by side)
  items: { type: [quoteLine], validate: [(v) => v.length > 0, 'At least one item is required'] },
  neededBy: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  note: { type: String, trim: true, maxlength: 1000 }, // the company's note to the vendor
  status: { type: String, enum: ['sent', 'quoted', 'accepted', 'not_chosen', 'rejected', 'declined', 'cancelled'], default: 'sent' },
  // The vendor's quote.
  terms: { type: String, enum: ['credit', 'advance', 'on_delivery'] },
  creditDays: { type: Number, min: 0, validate: creditDaysSchemaCheck }, // at most 30 for a new quote; a quote made before keeps what it had
  validUntil: { type: String, match: /^\d{4}-\d{2}-\d{2}$/ },
  deliveryDays: { type: Number, min: 0, max: 365 },
  vendorNote: { type: String, trim: true, maxlength: 1000 },
  totals: { taxable: Number, tax: Number, grandTotal: Number },
  quotedAt: Date,
  quotedByName: String,
  revision: { type: Number, default: 0 },
  declineReason: { type: String, maxlength: 500 },
  // The company's decision.
  decidedAt: Date,
  decidedByName: String,
  decisionNote: { type: String, maxlength: 500 },
  orderId: { type: ObjectId, ref: 'PurchaseOrder', default: null },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(vendorQuoteSchema);
vendorQuoteSchema.index({ tenantId: 1, number: 1 }, { unique: true });
vendorQuoteSchema.index({ tenantId: 1, vendorId: 1, createdAt: -1 });
vendorQuoteSchema.index({ tenantId: 1, requestId: 1 });
vendorQuoteSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
export const VendorQuote = model('VendorQuote', vendorQuoteSchema);

/**
 * The company asks a vendor for more credit; the vendor approves it, approves part of it, or
 * rejects it in its portal. The vendor's credit limit changes only then (docs/VENDOR_SCM_PLAN.md,
 * phase 2). Amounts are paise.
 */
const creditLimitRequestSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  vendorSnapshot: { name: String },
  currentLimit: { type: Number, required: true, min: 0 }, // the limit in force when asked (the company's default when the vendor had none of its own)
  ownLimit: { type: Number, default: null }, // the vendor's own limit when asked (0: none, so the default was the limit); the limit is changed only while it is still this
  additional: { type: Number, required: true, min: 1 },
  requestedLimit: { type: Number, required: true, min: 1 },
  outstanding: { type: Number, default: 0 }, // owed to the vendor when asked
  reason: { type: String, trim: true, maxlength: 500 },
  status: { type: String, enum: ['pending', 'approved', 'partly_approved', 'rejected', 'withdrawn'], default: 'pending' },
  approvedLimit: { type: Number, min: 0 },
  vendorNote: { type: String, trim: true, maxlength: 500 },
  decidedAt: Date,
  decidedByName: String,
  raisedBy: { type: ObjectId, ref: 'User' },
  raisedByName: String,
}, { timestamps: true });
applyCommon(creditLimitRequestSchema);
creditLimitRequestSchema.index({ tenantId: 1, number: 1 }, { unique: true });
creditLimitRequestSchema.index({ tenantId: 1, vendorId: 1, createdAt: -1 });
// One open request per vendor at a time.
creditLimitRequestSchema.index({ tenantId: 1, vendorId: 1 }, { unique: true, partialFilterExpression: { status: 'pending' }, name: 'one_pending_per_vendor' });
export const CreditLimitRequest = model('CreditLimitRequest', creditLimitRequestSchema);

/**
 * A debit note (the company's, for goods returned, short or damaged) or a vendor's credit note: it
 * lowers what the company owes the vendor, against one bill or on account. It counts only once
 * someone with settings.manage approves it; it is then settled by VendorPayment rows of kind 'note'
 * (never money, never in cash or bank). Amounts are paise.
 */
const noteEvent = new Schema({ action: String, byName: String, at: { type: Date, default: Date.now }, note: String }, { _id: false });
const vendorNoteSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  kind: { type: String, enum: ['debit_note', 'credit_note'], required: true },
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  vendorSnapshot: { name: String, gstin: String },
  purchaseId: { type: ObjectId, ref: 'Purchase', default: null }, // the bill it is against
  orderId: { type: ObjectId, ref: 'PurchaseOrder', default: null },
  claimId: { type: ObjectId, ref: 'VendorClaim', default: null }, // the shortage or damage claim it settles
  date: { type: Date, default: Date.now },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  vendorRef: { type: String, trim: true, maxlength: 60 }, // the vendor's credit note number
  taxable: { type: Number, required: true, min: 0 },
  gstRate: { type: Number, default: 18, min: 0, max: 28 },
  tax: { type: Number, default: 0, min: 0 },
  amount: { type: Number, required: true, min: 1 },
  status: { type: String, enum: ['pending', 'approved', 'cancelled'], default: 'pending' },
  history: { type: [noteEvent], default: [] },
  approvedAt: Date,
  approvedByName: String,
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(vendorNoteSchema);
vendorNoteSchema.index({ tenantId: 1, number: 1 }, { unique: true });
vendorNoteSchema.index({ tenantId: 1, vendorId: 1, date: -1 });
vendorNoteSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
export const VendorNote = model('VendorNote', vendorNoteSchema);

/**
 * A shortage or damage claim to a vendor (docs/VENDOR_SCM_PLAN.md, phase 5), raised from a goods
 * receipt: serials the vendor listed that did not come, or a quantity short; units in quarantine,
 * or a damaged quantity, with photos. The vendor acknowledges or disputes it in its portal. It is
 * settled by a replacement (received against the claim), a debit note (settled when approved), or,
 * for a shortage, by the goods not coming (bills are made from what arrived, so they were never
 * billed). Returning damaged goods to the vendor is recorded on it. Every step is in its history.
 */
const claimLine = new Schema({
  lineId: { type: ObjectId, required: true }, // the order line
  productId: { type: ObjectId, ref: 'Product', default: null },
  name: { type: String, required: true, maxlength: 200 },
  qty: { type: Number, required: true, min: 0.001 },
  serials: { type: [String], default: undefined },
  unitPrice: { type: Number, default: 0 }, // paise, the order's
  gstRate: { type: Number, default: 18 },
  replaced: { type: Number, default: 0 }, // received against the claim so far
  returned: { type: Number, default: 0 }, // damaged goods sent back to the vendor
  reason: { type: String, trim: true, maxlength: 300 }, // why: what is wrong with the units, or that the serials are not on the vendor's list
}, { _id: false });

const claimEvent = new Schema({
  at: { type: Date, default: Date.now },
  by: { type: String, enum: ['company', 'vendor'], default: 'company' },
  byName: String,
  action: { type: String, required: true, maxlength: 60 },
  note: { type: String, maxlength: 500 },
}, { _id: false });

const vendorClaimSchema = new Schema({
  number: { type: String, required: true },
  seq: { type: Number, required: true },
  kind: { type: String, enum: ['shortage', 'damage'], required: true },
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  orderId: { type: ObjectId, ref: 'PurchaseOrder', required: true },
  receiptId: { type: ObjectId, ref: 'GoodsReceipt', required: true },
  lines: { type: [claimLine], validate: [(v) => v.length > 0, 'At least one line is required'] },
  amount: { type: Number, default: 0 }, // paise with GST, at the order's prices
  note: { type: String, trim: true, maxlength: 1000 },
  fileIds: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] },
  // open → acknowledged or disputed (the vendor) → settled; or cancelled by the company.
  state: { type: String, enum: ['open', 'acknowledged', 'disputed', 'settled', 'cancelled'], default: 'open' },
  answer: { type: String, enum: ['acknowledged', 'disputed', null], default: null }, // the vendor's, kept when settled
  vendorNote: { type: String, trim: true, maxlength: 500 },
  answeredAt: Date,
  // How it was settled: replacement (received against it), debit_note (approved), short (not coming, not billed).
  settledBy: { type: String, enum: ['replacement', 'debit_note', 'short', null], default: null },
  noteId: { type: ObjectId, ref: 'VendorNote', default: null }, // the debit note, while waiting for approval and after
  receiptIds: [{ type: ObjectId, ref: 'GoodsReceipt' }], // the replacements
  returnedAt: Date, // damaged goods sent back to the vendor
  returnInfo: { carrier: String, trackingNo: String, note: String },
  // "Report to vendor now" (procure/receiving.js): the shortage and damage claims raised by one press share this id.
  reportId: { type: ObjectId, default: null },
  settledAt: Date,
  history: { type: [claimEvent], default: [] },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(vendorClaimSchema);
vendorClaimSchema.plugin(branchPlugin);
vendorClaimSchema.index({ tenantId: 1, number: 1 }, { unique: true });
vendorClaimSchema.index({ tenantId: 1, vendorId: 1, createdAt: -1 });
vendorClaimSchema.index({ tenantId: 1, state: 1, createdAt: -1 });
vendorClaimSchema.index({ tenantId: 1, receiptId: 1 });
vendorClaimSchema.index({ tenantId: 1, orderId: 1 }); // an order's shortages closed as not coming (payments.js orderMoney, service.js statusOf)
export const VendorClaim = model('VendorClaim', vendorClaimSchema);

/**
 * Sales-through (VENDOR_SCM_PLAN phase 6, decision 6): units the company bought from a vendor and sent
 * into its network, one record per company dispatch, vendor, product and batch. The vendor reads its
 * own (procure/sales.js). Who bought them and at what price are not on it at all: `transferId`, the
 * sale it was, is read by staff only and never put in the vendor's reply.
 */
const salesThroughSchema = new Schema({
  vendorId: { type: ObjectId, ref: 'Vendor', required: true },
  transferId: { type: ObjectId, ref: 'TradeTransfer', required: true },
  productId: { type: ObjectId, ref: 'Product', default: null },
  name: { type: String, maxlength: 200 },
  batch: { type: String, trim: true, maxlength: 60 },
  unitIds: [{ type: ObjectId, ref: 'SerialUnit' }],
  serials: [String],
  qty: { type: Number, required: true },
  orderIds: [{ type: ObjectId, ref: 'PurchaseOrder' }], // the vendor's orders the units came on
  sentAt: { type: Date, required: true },
}, { timestamps: true });
applyCommon(salesThroughSchema, { soft: false });
salesThroughSchema.index({ tenantId: 1, vendorId: 1, sentAt: -1 });
salesThroughSchema.index({ tenantId: 1, transferId: 1 });
export const SalesThrough = model('SalesThrough', salesThroughSchema);

import mongoose from 'mongoose';
import { applyCommon, branchPlugin } from '../../models/plugins.js';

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
  notes: { type: String, maxlength: 2000 },
  // How the company pays for it, chosen when ordering: credit (within creditDays of the vendor's
  // bill), advance (in full before the vendor dispatches) or on delivery (in full when it arrives).
  terms: { type: String, enum: ['credit', 'advance', 'on_delivery'], default: 'credit' },
  creditDays: { type: Number, min: 0, max: 365, default: 0 },
  // The vendor's side, from its partner portal: sent (waiting for it) → accepted → dispatched, or
  // declined (the order is then cancelled). Orders made before this have none: read as 'sent'.
  vendorState: { type: String, enum: ['sent', 'accepted', 'declined', 'dispatched'], default: 'sent' },
  vendorNote: { type: String, maxlength: 500 }, // why the vendor declined
  acceptedAt: Date,
  declinedAt: Date,
  shipments: { type: [shipmentSchema], default: [] },
  receiptIds: [{ type: ObjectId, ref: 'GoodsReceipt' }],
  billIds: [{ type: ObjectId, ref: 'Purchase' }],
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(purchaseOrderSchema);
purchaseOrderSchema.plugin(branchPlugin);
purchaseOrderSchema.index({ tenantId: 1, number: 1 }, { unique: true });
purchaseOrderSchema.index({ tenantId: 1, status: 1, date: -1 });
purchaseOrderSchema.index({ tenantId: 1, vendorId: 1, date: -1 });
purchaseOrderSchema.index({ tenantId: 1, 'items.productId': 1, status: 1 });
export const PurchaseOrder = model('PurchaseOrder', purchaseOrderSchema);

const receiptLine = new Schema({
  lineId: { type: ObjectId, required: true }, // the order line
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, required: true, maxlength: 200 },
  qty: { type: Number, required: true, min: 0.001 },
}, { _id: false });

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
}, { timestamps: true });
applyCommon(goodsReceiptSchema);
goodsReceiptSchema.plugin(branchPlugin);
goodsReceiptSchema.index({ tenantId: 1, number: 1 }, { unique: true });
goodsReceiptSchema.index({ tenantId: 1, orderId: 1 });
export const GoodsReceipt = model('GoodsReceipt', goodsReceiptSchema);

import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * The company's warehouses (docs/CHANNEL_NETWORK_PLAN.md H3; the brief's 5.1 and 5.5–5.7).
 *
 * How the stock is split: a product's stock stays one figure (`Product.stock`, changed only by stock
 * moves). One warehouse is the main one. Each other warehouse holds what transfers and audits put in
 * it (`WarehouseStock.qty`); open transfers hold what is on the way or found short; the main warehouse
 * holds the rest. Bills, purchase bills, job materials, adjustments and sales to partners change the
 * main warehouse, as they changed the one stock figure before. When they take more than the main
 * warehouse holds, the rest comes off the other warehouses (largest first), and that is logged.
 */
export const WAREHOUSE_STATUS = ['active', 'inactive'];
export const TRANSFER_STATES = ['requested', 'dispatched', 'short', 'received', 'closed', 'cancelled'];
export const AUDIT_STATES = ['counting', 'submitted', 'approved', 'rejected'];

const binSchema = new Schema({
  code: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 }, // e.g. R1-S2-B3
  rack: { type: String, trim: true, maxlength: 20 },
  shelf: { type: String, trim: true, maxlength: 20 },
  bin: { type: String, trim: true, maxlength: 20 },
  note: { type: String, trim: true, maxlength: 120 },
}, { _id: false });

const warehouseSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  code: { type: String, required: true, trim: true, uppercase: true, maxlength: 20 },
  main: { type: Boolean, default: false },
  address: { type: String, trim: true, maxlength: 300 },
  city: { type: String, trim: true, maxlength: 80 },
  pincode: { type: String, trim: true, maxlength: 10 },
  branchId: { type: ObjectId, ref: 'Branch', default: null },
  managerId: { type: ObjectId, ref: 'User', default: null },
  managerName: String,
  capacity: { type: Number, default: 0, min: 0 }, // units it can hold (0: not set)
  status: { type: String, enum: WAREHOUSE_STATUS, default: 'active' },
  bins: { type: [binSchema], default: [] },
  note: { type: String, trim: true, maxlength: 500 },
  createdByName: String,
  updatedByName: String,
}, { timestamps: true });
applyCommon(warehouseSchema, { soft: false });
warehouseSchema.index({ tenantId: 1, code: 1 }, { unique: true });
warehouseSchema.index({ tenantId: 1, main: 1 }, { unique: true, partialFilterExpression: { main: true } });
export const Warehouse = model('Warehouse', warehouseSchema);

/** What a warehouse other than the main one holds of a product; and, in any warehouse, its bin. */
const warehouseStockSchema = new Schema({
  warehouseId: { type: ObjectId, ref: 'Warehouse', required: true },
  productId: { type: ObjectId, ref: 'Product', required: true },
  name: String,
  qty: { type: Number, default: 0, min: 0 }, // never read for the main warehouse: it holds the rest
  bin: { type: String, trim: true, uppercase: true, maxlength: 40 },
}, { timestamps: true });
applyCommon(warehouseStockSchema, { soft: false });
warehouseStockSchema.index({ tenantId: 1, warehouseId: 1, productId: 1 }, { unique: true });
warehouseStockSchema.index({ tenantId: 1, productId: 1, qty: 1 });
export const WarehouseStock = model('WarehouseStock', warehouseStockSchema);

/**
 * Every change of a warehouse's figure, only ever added to: transfers out and in, found shortages,
 * write-offs, audit adjustments, and what bills took from it when the main warehouse ran out.
 */
const storeMoveSchema = new Schema({
  warehouseId: { type: ObjectId, ref: 'Warehouse', required: true },
  productId: { type: ObjectId, ref: 'Product', required: true },
  name: String,
  qty: { type: Number, required: true }, // signed
  kind: { type: String, enum: ['transfer_out', 'transfer_in', 'found', 'written_off', 'audit', 'drawn'], required: true },
  ref: { kind: String, id: ObjectId, label: String },
  byName: String,
  at: { type: Date, default: Date.now },
}, { timestamps: false });
applyCommon(storeMoveSchema, { soft: false });
storeMoveSchema.index({ tenantId: 1, warehouseId: 1, at: -1 });
storeMoveSchema.index({ tenantId: 1, productId: 1, at: -1 });
export const StoreMove = model('StoreMove', storeMoveSchema);

const transferLineSchema = new Schema({
  productId: { type: ObjectId, ref: 'Product', required: true },
  name: String,
  unit: String,
  qty: { type: Number, required: true, min: 1 },
  serials: { type: [String], default: undefined },
  received: { type: Number, default: 0, min: 0 },
  receivedSerials: { type: [String], default: undefined },
  found: { type: Number, default: 0, min: 0 }, // short on receipt, arrived later
  writtenOff: { type: Number, default: 0, min: 0 }, // short, written off (a stock adjustment)
}, { _id: false });

/**
 * A transfer between two of the company's warehouses: asked for, approved and dispatched by a
 * supervisor (inventory.approve), received at the destination, and any shortage found or written
 * off. It makes no sale, gives no points and starts no warranty.
 */
const storeTransferSchema = new Schema({
  number: { type: String, required: true },
  fromId: { type: ObjectId, ref: 'Warehouse', required: true },
  toId: { type: ObjectId, ref: 'Warehouse', required: true },
  lines: { type: [transferLineSchema], validate: [(v) => v.length > 0, 'At least one line is required'] },
  state: { type: String, enum: TRANSFER_STATES, default: 'requested' },
  note: { type: String, trim: true, maxlength: 500 },
  vehicle: { type: String, trim: true, maxlength: 40 },
  requestedById: { type: ObjectId, ref: 'User' }, requestedByName: String,
  dispatchedAt: Date, dispatchedById: { type: ObjectId, ref: 'User' }, dispatchedByName: String,
  receivedAt: Date, receivedById: { type: ObjectId, ref: 'User' }, receivedByName: String, receiptNote: { type: String, trim: true, maxlength: 500 },
  closedAt: Date,
  cancelledAt: Date, cancelledByName: String,
  history: [{ _id: false, at: { type: Date, default: Date.now }, byName: String, text: String }],
}, { timestamps: true });
applyCommon(storeTransferSchema, { soft: false });
storeTransferSchema.index({ tenantId: 1, number: 1 }, { unique: true });
storeTransferSchema.index({ tenantId: 1, state: 1, createdAt: -1 });
storeTransferSchema.index({ tenantId: 1, 'lines.productId': 1, state: 1 });
export const StoreTransfer = model('StoreTransfer', storeTransferSchema);

const auditLineSchema = new Schema({
  productId: { type: ObjectId, ref: 'Product', required: true },
  name: String,
  brand: String,
  category: String,
  unitCost: { type: Number, default: 0 }, // purchase price when counting started (paise)
  expected: { type: Number, default: 0 },
  counted: { type: Number, default: null, min: 0 },
  expectedSerials: { type: [String], default: undefined },
  scanned: { type: [String], default: undefined },
  note: { type: String, trim: true, maxlength: 200 },
}, { _id: false });

/**
 * A stock audit of one warehouse (all of it, a brand or a category): the expected figures and serial
 * numbers are taken when counting starts; the count and the scans are entered; the counter submits;
 * a supervisor who did not count approves (the differences become stock moves) or rejects it.
 */
const stockAuditSchema = new Schema({
  number: { type: String, required: true },
  warehouseId: { type: ObjectId, ref: 'Warehouse', required: true },
  scope: { kind: { type: String, enum: ['all', 'brand', 'category'], default: 'all' }, value: String },
  state: { type: String, enum: AUDIT_STATES, default: 'counting' },
  lines: [auditLineSchema],
  note: { type: String, trim: true, maxlength: 500 },
  startedById: { type: ObjectId, ref: 'User' }, startedByName: String,
  counters: [{ type: ObjectId, ref: 'User' }], // everyone who entered a count
  submittedAt: Date, submittedById: { type: ObjectId, ref: 'User' }, submittedByName: String,
  decidedAt: Date, decidedById: { type: ObjectId, ref: 'User' }, decidedByName: String, decisionNote: { type: String, trim: true, maxlength: 500 },
  // What approval did: the stock moves made and the serial numbers marked missing or moved here.
  result: {
    excess: Number, shortage: Number, value: Number,
    stockChange: Number, // what the company's stock changed by (a unit found here from another warehouse is no change)
    missingSerials: { type: [String], default: undefined },
    movedSerials: { type: [String], default: undefined },
  },
}, { timestamps: true });
applyCommon(stockAuditSchema, { soft: false });
stockAuditSchema.index({ tenantId: 1, number: 1 }, { unique: true });
stockAuditSchema.index({ tenantId: 1, warehouseId: 1, state: 1 });
export const StockAudit = model('StockAudit', stockAuditSchema);

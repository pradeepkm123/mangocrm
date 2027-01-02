import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { logger } from '../../utils/logger.js';
import { creditDaysSchemaCheck } from '../../utils/creditDays.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * The partner network (docs/PARTNER_NETWORK_PLAN.md). Money is integer paise; every record belongs
 * to the company (tenantId). A partner (sellerId, buyerId, ownerId…) is a TradePartner; null where a
 * partner could be means the company itself.
 */

/**
 * A trade partner: a vendor (supplier), distributor or dealer the company works with, that has
 * logins to the partner portal. It belongs to the company (tenantId) and points at the record the
 * company already keeps for it: the Vendor for a vendor, the Customer for a distributor or dealer.
 * Its portal logins are Users with tradePartnerId set (see models/core.js and middleware/auth.js).
 * "Trade partner", because "partner" already means a service partner in Warranty & Service.
 */
const tradePartnerSchema = new Schema({
  kind: { type: String, enum: ['vendor', 'distributor', 'dealer'], required: true },
  name: { type: String, required: true, trim: true, maxlength: 160 },
  vendorId: { type: ObjectId, ref: 'Vendor', default: null },
  customerId: { type: ObjectId, ref: 'Customer', default: null },
  // disabled: every login of the partner is signed out and cannot sign in.
  status: { type: String, enum: ['active', 'disabled'], default: 'active' },
  // The partner's code in the network (DST-001, DLR-001, VND-001), given when it is added.
  code: { type: String, trim: true, maxlength: 20 },
  // A dealer a distributor registered itself (CHANNEL_NETWORK_PLAN phase A); null: added by the company.
  registeredBy: { type: ObjectId, ref: 'TradePartner', default: null },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(tradePartnerSchema, { soft: false });
tradePartnerSchema.index({ tenantId: 1, code: 1 }, { unique: true, partialFilterExpression: { code: { $type: 'string' } } });
tradePartnerSchema.index({ tenantId: 1, vendorId: 1 }, { unique: true, partialFilterExpression: { vendorId: { $type: 'objectId' } } });
tradePartnerSchema.index({ tenantId: 1, customerId: 1 }, { unique: true, partialFilterExpression: { customerId: { $type: 'objectId' } } });
export const TradePartner = model('TradePartner', tradePartnerSchema);

/**
 * A dealer may buy from this distributor, on the credit terms the distributor gives it. A dealer has
 * at most one active link (its assigned distributor, enforced by the index below), and can always buy
 * from the company as well. A dealer with no link buys from the company only. An ended link stays,
 * with who ended it and why: its sales, payments and returns stay the old distributor's. The company's own credit to a distributor or dealer stays on
 * its customer record (BillingProfile), as for every customer.
 */
const tradeLinkSchema = new Schema({
  distributorId: { type: ObjectId, ref: 'TradePartner', required: true },
  dealerId: { type: ObjectId, ref: 'TradePartner', required: true },
  creditDays: { type: Number, default: 30, min: 0, validate: creditDaysSchemaCheck }, // a sale is due this many days after it; at most 30 (utils/creditDays.js)
  creditLimit: { type: Number, default: 0, min: 0 }, // most the dealer may owe at once; 0: no limit
  blockOverdue: { type: Boolean, default: true }, // an overdue sale stops new sales on credit
  active: { type: Boolean, default: true },
  endedAt: Date,
  endedBy: { type: ObjectId, ref: 'User' },
  endReason: { type: String, trim: true, maxlength: 300 },
  // Set by each sale first thing in its transaction: two sales to one dealer at once then run one
  // after the other, so the second one's credit check counts the first.
  lastSaleAt: Date,
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(tradeLinkSchema, { soft: false });
tradeLinkSchema.index({ tenantId: 1, distributorId: 1, dealerId: 1 }, { unique: true });
tradeLinkSchema.index({ tenantId: 1, dealerId: 1 });
// One assigned distributor per dealer at a time.
tradeLinkSchema.index({ tenantId: 1, dealerId: 1, active: 1 }, { unique: true, partialFilterExpression: { active: true }, name: 'one_active_distributor' });
export const TradeLink = model('TradeLink', tradeLinkSchema);
// Data from before the one-distributor rule may hold a dealer with two active links: the index is
// then not built. Say so, rather than run without the rule unseen; the services refuse a second link either way.
TradeLink.on('index', (err) => {
  if (err) logger.error({ err: err.message }, 'TradeLink: a dealer has more than one active distributor, so the one_active_distributor index was not built. End the extra links (Partners › the dealer › Terms), then restart.');
});

/**
 * A distributor asks a dealer that has no distributor to join it; the dealer accepts (which makes the
 * link) or declines in its portal. Only one waiting request per distributor and dealer.
 */
const dealerInviteSchema = new Schema({
  distributorId: { type: ObjectId, ref: 'TradePartner', required: true },
  dealerId: { type: ObjectId, ref: 'TradePartner', required: true },
  state: { type: String, enum: ['pending', 'accepted', 'declined', 'withdrawn'], default: 'pending' },
  creditDays: { type: Number, default: 30, min: 0, validate: creditDaysSchemaCheck },
  creditLimit: { type: Number, default: 0, min: 0 },
  blockOverdue: { type: Boolean, default: true },
  note: { type: String, trim: true, maxlength: 300 },
  decidedAt: Date,
  decidedBy: { type: ObjectId, ref: 'User' },
  reason: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(dealerInviteSchema, { soft: false });
dealerInviteSchema.index({ tenantId: 1, distributorId: 1, dealerId: 1 }, { unique: true, partialFilterExpression: { state: 'pending' } });
dealerInviteSchema.index({ tenantId: 1, dealerId: 1, state: 1 });
export const DealerInvite = model('DealerInvite', dealerInviteSchema);

/**
 * What a distributor or dealer holds of one product. available = onHand − reserved. A sale reserves
 * stock; dispatch takes it out (onHand − qty) and it is incoming at the buyer until received.
 * The company's own stock stays Product.stock, as today.
 */
const stockBalanceSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  productId: { type: ObjectId, ref: 'Product', required: true },
  name: { type: String, maxlength: 200 },
  onHand: { type: Number, default: 0 },
  reserved: { type: Number, default: 0, min: 0 },
  incoming: { type: Number, default: 0, min: 0 },
  lowAt: { type: Number, default: 0, min: 0 }, // the owner's low-stock level (0: no level of its own: a fifth of `peak`, stock-levels.js)
  peak: { type: Number, default: 0, min: 0 }, // the most it has held at once: tells "sold out" from "not received yet", and sets the default low level
}, { timestamps: true });
applyCommon(stockBalanceSchema, { soft: false });
stockBalanceSchema.index({ tenantId: 1, partnerId: 1, productId: 1 }, { unique: true });
export const StockBalance = model('StockBalance', stockBalanceSchema);

/**
 * A product whose stock is low or gone, as it was last told (stock-levels.js): the company's own stock of a product a vendor supplies
 * (key `company:<productId>`) or a distributor's or dealer's (`partner:<partnerId>:<productId>`). One row per product that is low or
 * out now; it is removed when the stock recovers, so the next time it runs low is told again. Written by the server only.
 */
const stockAlertSchema = new Schema({
  key: { type: String, required: true },
  state: { type: String, enum: ['low', 'out'], required: true },
  at: { type: Date, default: Date.now }, // when it was last told
}, { timestamps: true });
applyCommon(stockAlertSchema, { soft: false });
stockAlertSchema.index({ tenantId: 1, key: 1 }, { unique: true });
export const StockAlert = model('StockAlert', stockAlertSchema);

const tradeLineSchema = new Schema({
  productId: { type: ObjectId, ref: 'Product', required: true },
  name: { type: String, required: true, maxlength: 200 },
  hsn: String,
  unit: String,
  qty: { type: Number, required: true, min: 1 },
  rate: { type: Number, required: true, min: 0 }, // paise per unit, excl. GST
  gstRate: { type: Number, default: 18, min: 0, max: 28 },
  // A coupon's discount on this line (paise, before GST; Partner Rewards F3): taxable = qty × rate − discount.
  discount: { type: Number, default: undefined, min: 0 },
  discountPct: { type: Number, default: undefined, min: 0, max: 100 },
  taxable: Number, tax: Number, total: Number,
  serials: { type: [String], default: undefined },
  batch: { type: String, maxlength: 60 }, // cables and other goods without serials
  // The price list the rate came from (phase H1), when none was typed.
  priceList: { type: { _id: false, listId: { type: ObjectId, ref: 'PriceList' }, name: String }, default: undefined },
}, { _id: false });

const shipmentSchema = new Schema({
  courier: { type: String, trim: true, maxlength: 80 },
  docket: { type: String, trim: true, maxlength: 80 },
  challanNo: { type: String, trim: true, maxlength: 60 },
  vehicle: { type: String, trim: true, maxlength: 40 },
  note: { type: String, trim: true, maxlength: 300 },
  dispatchedAt: Date,
  expectedAt: Date,
  receivedAt: Date,
  receivedBy: { type: ObjectId, ref: 'User' },
  // The courier's steps (track.js): where the parcel is, and who said so, when. Unset means Dispatched.
  status: { type: String, enum: ['dispatched', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'received'] },
  trail: [new Schema({
    status: { type: String, enum: ['dispatched', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'received'], required: true },
    at: { type: Date, required: true },
    by: { type: String, enum: ['seller', 'buyer'], required: true },
    byName: { type: String, trim: true, maxlength: 100 },
    note: { type: String, trim: true, maxlength: 300 },
  }, { _id: false })],
}, { _id: false });

/**
 * One sale inside the network: the shared reference of the seller's invoice and the buyer's purchase.
 * When the company sells, the seller's side is its own invoice (invoiceId) and the money is that
 * invoice's; when a distributor sells to a dealer, the money is this record's (paid, credited).
 * `key` is unique, so the same sale is never recorded twice.
 */
const tradeTransferSchema = new Schema({
  key: { type: String, required: true },
  number: { type: String, required: true }, // the seller's number (the company's invoice number)
  sellerId: { type: ObjectId, ref: 'TradePartner', default: null },
  buyerId: { type: ObjectId, ref: 'TradePartner', required: true },
  invoiceId: { type: ObjectId, ref: 'BillingDoc', default: null },
  orderId: { type: ObjectId, ref: 'TradeOrder', default: null },
  date: { type: Date, default: Date.now },
  dueDate: Date,
  lines: { type: [tradeLineSchema], validate: [(v) => v.length > 0, 'At least one line is required'] },
  totals: { taxable: Number, tax: Number, grandTotal: Number },
  // The coupon on it (Partner Rewards F3): its discount before GST, over the lines it applies to.
  coupon: { couponId: { type: ObjectId, ref: 'RewardCoupon' }, code: String, name: String, discount: Number },
  // Given with the company's sale (rewards/sale.js): bonus points, credited when it is dispatched, and a gift
  // (a gift order, reserved with the sale, sent with the shipment and received with it). Reward points the
  // sale earns by the rules are not here: they are awards (rewards/engine.js).
  rewards: {
    bonusPoints: { type: Number, min: 0 }, bonusNote: String, bonusAt: Date,
    bonusWithheldAt: Date, // not given: the buyer's rewards were frozen when it was dispatched
    gift: { giftId: { type: ObjectId, ref: 'RewardGift' }, orderId: { type: ObjectId, ref: 'RewardOrder' }, name: String, qty: Number },
    // A coupon for the buyer's next order, for this buyer only: its code is taken when the sale is made, and the coupon
    // itself (a RewardCoupon) is made when the sale is dispatched. percent, or amount and minValue in paise.
    coupon: { kind: { type: String, enum: ['percent', 'amount'] }, percent: Number, amount: Number, minValue: Number, days: Number, code: String, couponId: { type: ObjectId, ref: 'RewardCoupon' }, to: String, issuedAt: Date },
  },
  paid: { type: Number, default: 0 },
  credited: { type: Number, default: 0 }, // accepted returns
  // packed: stock reserved at the seller · dispatched: on its way · received: in the buyer's stock.
  state: { type: String, enum: ['packed', 'dispatched', 'received', 'cancelled'], default: 'packed' },
  shipment: { type: shipmentSchema, default: () => ({}) },
  buyerRef: { type: String, trim: true, maxlength: 60 },
  note: { type: String, trim: true, maxlength: 500 },
  // The seller sold beyond the credit terms it set: who decided, and why (also in the audit log).
  creditOverride: { by: { type: ObjectId, ref: 'User' }, at: Date, reason: String },
  // Set first thing by a return asked for or decided against this sale: two at once then run one
  // after the other, so the second counts what the first took back.
  lastReturnAt: Date,
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(tradeTransferSchema, { soft: false });
tradeTransferSchema.index({ tenantId: 1, key: 1 }, { unique: true });
tradeTransferSchema.index({ tenantId: 1, sellerId: 1, date: -1 });
tradeTransferSchema.index({ tenantId: 1, buyerId: 1, date: -1 });
tradeTransferSchema.index({ tenantId: 1, invoiceId: 1 }, { unique: true, partialFilterExpression: { invoiceId: { $type: 'objectId' } } });
export const TradeTransfer = model('TradeTransfer', tradeTransferSchema);

/** A purchase request from a distributor or dealer to its supplier (the company or a distributor). */
const tradeOrderSchema = new Schema({
  number: { type: String, required: true },
  buyerId: { type: ObjectId, ref: 'TradePartner', required: true },
  sellerId: { type: ObjectId, ref: 'TradePartner', default: null },
  lines: [{ _id: false, productId: { type: ObjectId, ref: 'Product', required: true }, name: String, qty: { type: Number, min: 1, required: true } }],
  note: { type: String, trim: true, maxlength: 500 },
  couponCode: { type: String, trim: true, uppercase: true, maxlength: 30 }, // the buyer picked it; the seller applies it on the sale
  state: { type: String, enum: ['sent', 'declined', 'fulfilled', 'cancelled'], default: 'sent' },
  transferId: { type: ObjectId, ref: 'TradeTransfer', default: null },
  decidedAt: Date,
  decidedNote: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(tradeOrderSchema, { soft: false });
tradeOrderSchema.index({ tenantId: 1, buyerId: 1, createdAt: -1 });
tradeOrderSchema.index({ tenantId: 1, sellerId: 1, state: 1 });
export const TradeOrder = model('TradeOrder', tradeOrderSchema);

/**
 * Money a dealer paid a distributor, recorded by the distributor, spread over its sales; what is not
 * spread is an advance. One record moves both balances: the distributor's receivable and the
 * dealer's payable are both worked out from it.
 */
const tradePaymentSchema = new Schema({
  sellerId: { type: ObjectId, ref: 'TradePartner', required: true },
  buyerId: { type: ObjectId, ref: 'TradePartner', required: true },
  amount: { type: Number, required: true, min: 1 },
  mode: { type: String, enum: ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'], default: 'Bank transfer' },
  reference: { type: String, trim: true, maxlength: 120 },
  paidAt: { type: Date, default: Date.now },
  allocations: [{ _id: false, transferId: { type: ObjectId, ref: 'TradeTransfer' }, number: String, amount: Number }],
  unallocated: { type: Number, default: 0 },
  note: { type: String, trim: true, maxlength: 300 },
  recordedBy: { type: ObjectId, ref: 'User' },
  // Rejected on its payment check (the transaction reference or proof did not hold up): its money came
  // off the sales it paid and it counts nowhere; the record stays, with who reversed it and why.
  reversedAt: { type: Date, default: null },
  reversedBy: { type: ObjectId, ref: 'User' },
  reverseReason: { type: String, trim: true, maxlength: 300 },
}, { timestamps: true });
applyCommon(tradePaymentSchema, { soft: false });
tradePaymentSchema.index({ tenantId: 1, sellerId: 1, paidAt: -1 });
tradePaymentSchema.index({ tenantId: 1, buyerId: 1, paidAt: -1 });
export const TradePayment = model('TradePayment', tradePaymentSchema);

/**
 * Goods a buyer sends back to its seller, against one sale. Accepted: stock and money go back.
 * A shortage (J3) is goods reported missing when the sale was received: they never came into the
 * buyer's stock. Accepted, the seller credits them and they stay missing; declined (the seller says
 * they were delivered), they go into the buyer's stock as received.
 */
const returnNoteSchema = new Schema({
  number: { type: String, required: true },
  kind: { type: String, enum: ['return', 'shortage'], default: 'return' },
  transferId: { type: ObjectId, ref: 'TradeTransfer', required: true },
  sellerId: { type: ObjectId, ref: 'TradePartner', default: null },
  buyerId: { type: ObjectId, ref: 'TradePartner', required: true },
  // line: the sale's line it comes off (its index in the sale's lines; none on older notes, which took
  // a product's first line), so its price and its reward points are that line's.
  lines: [{ _id: false, line: Number, productId: { type: ObjectId, ref: 'Product' }, name: String, qty: Number, rate: Number, discountPct: Number, gstRate: Number, total: Number, serials: { type: [String], default: undefined } }],
  amount: { type: Number, default: 0 },
  reason: { type: String, trim: true, maxlength: 500 },
  state: { type: String, enum: ['requested', 'accepted', 'declined'], default: 'requested' },
  creditNoteId: { type: ObjectId, ref: 'BillingDoc', default: null }, // the company's credit note
  // A shortage's units found in the company's stock since it was reported (a stock audit counted them),
  // as it was decided: credited and still in that stock, never written off or said delivered.
  foundSerials: { type: [String], default: undefined },
  decidedAt: Date,
  decidedNote: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(returnNoteSchema, { soft: false });
returnNoteSchema.index({ tenantId: 1, buyerId: 1, createdAt: -1 });
returnNoteSchema.index({ tenantId: 1, sellerId: 1, state: 1 });
export const ReturnNote = model('ReturnNote', returnNoteSchema);

/** A dealer's sale to an end customer (retail billing in the dealer portal). */
const retailSaleSchema = new Schema({
  number: { type: String, required: true },
  dealerId: { type: ObjectId, ref: 'TradePartner', required: true },
  // The distributor that supplied the dealer when it made the bill: the one that may read it (dealer-sales.js). A bill made before this was kept has none.
  supplierId: { type: ObjectId, ref: 'TradePartner', default: null },
  date: { type: Date, default: Date.now },
  customer: { name: { type: String, trim: true, maxlength: 120 }, phone: { type: String, trim: true, maxlength: 20 }, email: { type: String, trim: true, maxlength: 160 }, address: { type: String, trim: true, maxlength: 300 } },
  lines: { type: [tradeLineSchema], validate: [(v) => v.length > 0, 'At least one line is required'] },
  totals: { taxable: Number, tax: Number, grandTotal: Number },
  paid: { type: Number, default: 0 },
  mode: { type: String, enum: ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'], default: 'Cash' },
  note: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(retailSaleSchema, { soft: false });
retailSaleSchema.index({ tenantId: 1, dealerId: 1, date: -1 });
retailSaleSchema.index({ tenantId: 1, supplierId: 1, date: -1 });
retailSaleSchema.index({ tenantId: 1, dealerId: 1, 'customer.phone': 1 });
export const RetailSale = model('RetailSale', retailSaleSchema);

/**
 * One serialised unit. A unit bought on a purchase order starts at its goods receipt, scanned in
 * (procure/inspect.js; VENDOR_SCM_PLAN decision 1). Any other unit starts the day the company sends
 * it into the network, and its earlier life stays in the inventory software, read only (decision 3).
 * `trail` lists every partner that has held it, so each sees it, only through its own events.
 */
const serialUnitSchema = new Schema({
  serial: { type: String, required: true, trim: true, uppercase: true, maxlength: 80 },
  productId: { type: ObjectId, ref: 'Product' },
  name: { type: String, maxlength: 200 },
  brand: String,
  category: String,
  ownerId: { type: ObjectId, ref: 'TradePartner', default: null }, // who holds (or sold) it; null: the company
  toId: { type: ObjectId, ref: 'TradePartner', default: null }, // in transit to
  trail: [{ type: ObjectId, ref: 'TradePartner' }],
  // inspection and quarantined: with the company after a goods receipt (procure/inspect.js), not
  // passed yet or damaged; neither can be sent or sold. in_stock with no owner: in the company's stock.
  // vendor_returned: a damaged unit sent back to its vendor on a claim (procure/claims.js).
  // missing: in the company's stock, not found on a warehouse transfer or a stock audit (modules/stores).
  status: { type: String, enum: ['in_transit', 'in_stock', 'sold', 'with_service', 'replaced', 'returned', 'inspection', 'quarantined', 'vendor_returned', 'missing'], default: 'in_transit' },
  // Where a unit in the company's stock is (modules/stores): its warehouse (null: the main one) and bin,
  // and the warehouse transfer it is on (status in_transit with no owner and nobody to go to).
  warehouseId: { type: ObjectId, ref: 'Warehouse', default: null },
  bin: { type: String, trim: true, uppercase: true, maxlength: 40 },
  storeTransferId: { type: ObjectId, ref: 'StoreTransfer', default: null },
  // Where the company bought it, for units received on a purchase order (phase 4).
  vendorId: { type: ObjectId, ref: 'Vendor', default: null },
  orderId: { type: ObjectId, ref: 'PurchaseOrder', default: null },
  receiptId: { type: ObjectId, ref: 'GoodsReceipt', default: null },
  batch: { type: String, trim: true, maxlength: 60 },
  quality: {
    state: { type: String, enum: ['pending', 'passed', 'damaged'] },
    reason: { type: String, trim: true, maxlength: 300 },
    fileIds: [{ type: ObjectId, ref: 'FileObject' }],
    at: Date,
    byName: String,
  },
  transferId: { type: ObjectId, ref: 'TradeTransfer', default: null }, // the last sale it moved on
  heldBy: { type: ObjectId, ref: 'TradeTransfer', default: null }, // a packed sale it is held for, until dispatched or cancelled
  lastClaimAt: Date, // set first by a claim raised on it, so two claims at once run one after the other
  retailSaleId: { type: ObjectId, ref: 'RetailSale', default: null },
  customer: { name: String, phone: String },
  // The end customer who registered it on their pages with its bill number (modules/mypages); a unit
  // is otherwise theirs by the phone or email on its retail bill.
  endCustomerId: { type: ObjectId, ref: 'EndCustomer', default: null },
  registeredAt: Date,
  receivedAt: Date, // by its current owner
  soldAt: Date, // to the end customer
  // The vendor's warranty to the company (VENDOR_SCM_PLAN phase 7), for units received on a purchase
  // order: the order line's months, else the vendor's, counted from the goods receipt.
  vendorWarranty: { months: Number, endsAt: Date },
  warranty: {
    policyId: { type: ObjectId, ref: 'WarrantyPolicy', default: null },
    months: Number,
    graceMonths: Number,
    startRule: { type: String, enum: ['sale_or_grace', 'sale_only', 'dealer_purchase'] },
    replacement: { type: String, enum: ['remaining', 'fresh'] },
    // Option A: started on this day if not sold by then. dealer_purchase: started on this day, sold or not.
    graceEndsAt: Date,
    startedAt: Date,
    endsAt: Date,
    startedBy: { type: String, enum: ['sale', 'grace', 'replacement'], default: null },
  },
  replacedBy: String, // the serial that replaced it under warranty
  replaces: String,
}, { timestamps: true });
applyCommon(serialUnitSchema, { soft: false });
serialUnitSchema.index({ tenantId: 1, serial: 1 }, { unique: true });
serialUnitSchema.index({ tenantId: 1, ownerId: 1, status: 1 });
serialUnitSchema.index({ tenantId: 1, trail: 1 });
serialUnitSchema.index({ tenantId: 1, status: 1, 'warranty.graceEndsAt': 1 });
serialUnitSchema.index({ tenantId: 1, receiptId: 1 });
// A vendor's units and when they were sold: its overview and its Sales-through page count them by vendor (modules/partners/vendor-dashboard.js).
serialUnitSchema.index({ tenantId: 1, vendorId: 1, soldAt: -1 });
export const SerialUnit = model('SerialUnit', serialUnitSchema);

/**
 * A unit's history: only ever added to. `partnerId` did it, `otherId` was the other side; each sees
 * the events it is one of.
 */
const serialEventSchema = new Schema({
  unitId: { type: ObjectId, ref: 'SerialUnit', required: true },
  serial: { type: String, required: true },
  at: { type: Date, default: Date.now },
  // purchased, inspected, quarantined, vendor_claim and returned_to_vendor: the company's own steps with
  // its vendor (procure/inspect.js, claims.js), with no partner on either side, so no partner ever sees them.
  // found and lost: a stock audit of the company's warehouse counted the unit, or did not (stores/audits.js),
  // the company's own steps too.
  kind: { type: String, enum: ['sent', 'received', 'sold', 'returned', 'warranty_started', 'warranty_auto', 'claim', 'claim_closed', 'replaced', 'purchased', 'inspected', 'quarantined', 'vendor_claim', 'returned_to_vendor', 'missing', 'written_off', 'found', 'lost'], required: true },
  partnerId: { type: ObjectId, ref: 'TradePartner', default: null },
  otherId: { type: ObjectId, ref: 'TradePartner', default: null },
  ref: { kind: String, id: ObjectId, number: String },
  note: { type: String, maxlength: 300 },
  by: { type: ObjectId, ref: 'User' },
}, { timestamps: { createdAt: true, updatedAt: false } });
applyCommon(serialEventSchema, { soft: false });
serialEventSchema.index({ tenantId: 1, unitId: 1, at: 1 });
const appendOnly = function appendOnly() { throw new Error('A serial number history is never edited, only added to'); };
for (const op of ['updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndReplace', 'replaceOne']) serialEventSchema.pre(op, appendOnly);
serialEventSchema.pre('save', function onlyNew() { if (!this.isNew) throw new Error('A serial number history is never edited, only added to'); });
export const SerialEvent = model('SerialEvent', serialEventSchema);

/**
 * How long the warranty of a product is and when it starts, set by the Super Admin. Looked up by
 * product, then category, then brand, then the company default (24 months, a 4-month dealer grace
 * period, started at the sale or when the grace period ends, whichever is first).
 * startRule: sale_or_grace is Option A; sale_only starts at the sale only; dealer_purchase is the
 * brief's rule (12.2): graceMonths after the date of the sale to the dealer, whatever the retail sale date.
 */
const warrantyPolicySchema = new Schema({
  scope: { type: String, enum: ['default', 'brand', 'category', 'product'], required: true },
  value: { type: String, trim: true, maxlength: 120, default: '' }, // brand or category name; product id
  label: { type: String, trim: true, maxlength: 160 },
  months: { type: Number, default: 24, min: 1, max: 120 },
  graceMonths: { type: Number, default: 4, min: 0, max: 24 },
  startRule: { type: String, enum: ['sale_or_grace', 'sale_only', 'dealer_purchase'], default: 'sale_or_grace' },
  replacement: { type: String, enum: ['remaining', 'fresh'], default: 'remaining' },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(warrantyPolicySchema, { soft: false });
warrantyPolicySchema.index({ tenantId: 1, scope: 1, value: 1 }, { unique: true });
export const WarrantyPolicy = model('WarrantyPolicy', warrantyPolicySchema);

/**
 * A warranty claim raised by a dealer (or a distributor, for stock it holds). It goes to the partner
 * that supplied the unit (a distributor) or to the company; the company accepts it into the existing
 * warranty desk (a WarrantyCase) and closes it with what was done.
 */
const warrantyClaimSchema = new Schema({
  number: { type: String, required: true },
  unitId: { type: ObjectId, ref: 'SerialUnit', required: true },
  serial: { type: String, required: true },
  name: String,
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true }, // raised by
  supplierId: { type: ObjectId, ref: 'TradePartner', default: null }, // the distributor that supplied it
  withId: { type: ObjectId, ref: 'TradePartner', default: null }, // who has it to decide: that distributor, or null (the company)
  customer: { name: String, phone: String },
  problem: { type: String, trim: true, maxlength: 1000, required: true },
  state: { type: String, enum: ['raised', 'forwarded', 'accepted', 'resolved', 'rejected'], default: 'raised' },
  caseId: { type: ObjectId, ref: 'WarrantyCase', default: null },
  outcome: { type: String, enum: ['repaired', 'replaced', 'rejected'], default: null },
  replacementSerial: String,
  history: [{ _id: false, at: { type: Date, default: Date.now }, state: String, text: String, byName: String }],
  raisedBy: { type: ObjectId, ref: 'User' },
  closedAt: Date,
}, { timestamps: true });
applyCommon(warrantyClaimSchema, { soft: false });
// Claim numbers run per raising partner (WC/2026-27/0001 at each), so they are unique per partner.
warrantyClaimSchema.index({ tenantId: 1, partnerId: 1, number: 1 }, { unique: true });
warrantyClaimSchema.index({ tenantId: 1, partnerId: 1, createdAt: -1 });
warrantyClaimSchema.index({ tenantId: 1, supplierId: 1, createdAt: -1 });
warrantyClaimSchema.index({ tenantId: 1, state: 1, createdAt: 1 });
export const WarrantyClaim = model('WarrantyClaim', warrantyClaimSchema);

/**
 * A role inside a partner (brief 20.1, 20.2): which areas of the portal its people may see and change.
 * Built in (admin, sales, accountant, warehouse, technician: staff.js) or its own. The business
 * administrator's role always has every permission; a login with no role is one (User.partnerRoleId).
 */
const partnerRoleSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  key: { type: String, required: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 60 },
  builtIn: { type: Boolean, default: false },
  permissions: { type: [String], default: [] },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(partnerRoleSchema, { soft: false });
partnerRoleSchema.index({ tenantId: 1, partnerId: 1, key: 1 }, { unique: true });
export const PartnerRole = model('PartnerRole', partnerRoleSchema);

/** A product a distributor or dealer marked as a favourite (product-pages.js). */
const favouriteSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  productId: { type: ObjectId, ref: 'Product', required: true },
}, { timestamps: true });
applyCommon(favouriteSchema, { soft: false });
favouriteSchema.index({ tenantId: 1, partnerId: 1, productId: 1 }, { unique: true });
favouriteSchema.index({ tenantId: 1, productId: 1 });
export const ProductFavourite = model('ProductFavourite', favouriteSchema);

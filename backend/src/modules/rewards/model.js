import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * Partner Rewards (docs/CHANNEL_NETWORK_PLAN.md phase F; the brief's section 13). Points are earned by
 * distributors and dealers on what they buy inside the network; every change of points is a ledger
 * entry, and each partner's account totals are changed only in the same transaction as its entry.
 * Points are whole numbers. Money is integer paise.
 */

export const STAGES = ['distributor', 'dealer'];
export const SCOPES = ['all', 'category', 'brand', 'product'];
const ymd = { type: String, match: /^\d{4}-\d{2}-\d{2}$/ };

/** The membership tiers by qualifying points (13.9): the brief's defaults. */
export const DEFAULT_TIERS = [
  { key: 'bronze', name: 'Bronze', min: 0, multiplier: 1, benefits: [] },
  { key: 'silver', name: 'Silver', min: 2500, multiplier: 1, benefits: [] },
  { key: 'gold', name: 'Gold', min: 5000, multiplier: 1, benefits: [] },
  { key: 'platinum', name: 'Platinum', min: 15000, multiplier: 1, benefits: [] },
  { key: 'diamond', name: 'Diamond', min: 30000, multiplier: 1, benefits: [] },
];

const tierSchema = new Schema({
  key: { type: String, required: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  min: { type: Number, required: true, min: 0 },
  multiplier: { type: Number, default: 1, min: 1, max: 10 }, // extra points on base points, for this tier's members
  benefits: { type: [String], default: [] },
}, { _id: false });

/** One per company. The programme is off until the Super Admin switches it on. */
const rewardSettingsSchema = new Schema({
  singleton: { type: Boolean, default: true }, // one per company (the index below)
  enabled: { type: Boolean, default: false },
  // When a sale's points count: once it is fully paid (the default), or when it is dispatched.
  earnWhen: { type: String, enum: ['paid', 'dispatched'], default: 'paid' },
  // Qualifying points for the tier: over the partner's whole time, or the last 12 months.
  tierBasis: { type: String, enum: ['lifetime', '12m'], default: 'lifetime' },
  tiers: { type: [tierSchema], default: () => DEFAULT_TIERS },
  updatedBy: { type: ObjectId, ref: 'User' },
  updatedByName: String,
}, { timestamps: true });
applyCommon(rewardSettingsSchema, { soft: false });
rewardSettingsSchema.index({ tenantId: 1, singleton: 1 }, { unique: true });
export const RewardSettings = model('RewardSettings', rewardSettingsSchema);

/** What a rule or campaign applies to: everything, or chosen categories, brands or products. */
const productScope = {
  scope: { type: String, enum: SCOPES, default: 'all' },
  values: { type: [String], default: [] }, // categories or brands, as written on the products
  productIds: [{ type: ObjectId, ref: 'Product' }],
  serialOnly: { type: Boolean, default: false }, // only units sold with their serial number
  minQty: { type: Number, default: 1, min: 1 }, // on the sale's line
};

/** Base points (13.2): per unit, or per ₹ of value before GST. */
const rewardRuleSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  active: { type: Boolean, default: true },
  ...productScope,
  stages: { type: [String], enum: STAGES, default: () => [...STAGES] },
  basis: { type: String, enum: ['unit', 'value'], default: 'unit' },
  points: { type: Number, required: true, min: 1, max: 1e6 },
  per: { type: Number, min: 100, default: 10000 }, // value basis: `points` for every this many paise
  from: ymd,
  to: ymd,
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(rewardRuleSchema, { soft: false });
rewardRuleSchema.index({ tenantId: 1, active: 1 });
export const RewardRule = model('RewardRule', rewardRuleSchema);

/**
 * A campaign (13.3): a multiplier on base points, or bonus points per unit, for some partners and
 * products, between two dates. `who`: all (distributors and dealers), distributors, dealers, one
 * distributor, the dealers of one distributor, or chosen partners.
 */
const rewardCampaignSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000 },
  kind: { type: String, enum: ['multiplier', 'bonus'], required: true },
  multiplier: { type: Number, min: 1, max: 10 },
  points: { type: Number, min: 1, max: 1e6 }, // bonus per unit
  who: { type: String, enum: ['all', 'distributors', 'dealers', 'distributor', 'dealers_of', 'partners'], default: 'all' },
  partnerId: { type: ObjectId, ref: 'TradePartner', default: null }, // the distributor, for distributor and dealers_of
  partnerIds: [{ type: ObjectId, ref: 'TradePartner' }],
  ...productScope,
  from: { ...ymd, required: true },
  to: { ...ymd, required: true },
  stoppedAt: Date,
  stoppedByName: String,
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(rewardCampaignSchema, { soft: false });
rewardCampaignSchema.index({ tenantId: 1, to: -1 });
export const RewardCampaign = model('RewardCampaign', rewardCampaignSchema);

/**
 * Points one sale's line earns its buyer from one source: the base points (`key` "base") or one
 * bonus campaign (`key` "c:<id>"). A line with serial numbers has one award per unit, so a unit
 * earns each source once per stage (the index below); a line without serials has one award.
 *  - waiting: until the sale is fully paid (or counted at once, by the setting);
 *  - counted: in the partner's points (entryId);
 *  - dropped: never counted (returned, or the invoice was cancelled, before it counted);
 *  - taken_back: counted, then taken back (returned, or the invoice was cancelled).
 * `back`: points of it returned so far (a line without serials comes back in part).
 */
const rewardAwardSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  stage: { type: String, enum: STAGES, required: true },
  transferId: { type: ObjectId, ref: 'TradeTransfer', required: true },
  number: String, // the sale's number (the company's invoice number for its own sales)
  sellerId: { type: ObjectId, ref: 'TradePartner', default: null },
  line: { type: Number, required: true },
  productId: { type: ObjectId, ref: 'Product' },
  name: String,
  serial: { type: String, default: null },
  qty: { type: Number, required: true, min: 1 },
  key: { type: String, required: true },
  ruleId: { type: ObjectId, ref: 'RewardRule', default: null },
  campaignId: { type: ObjectId, ref: 'RewardCampaign', default: null }, // a bonus campaign, or the multiplier applied
  multiplier: { type: Number, default: 1 },
  points: { type: Number, required: true, min: 0 },
  back: { type: Number, default: 0, min: 0 },
  returnedQty: { type: Number, default: 0, min: 0 },
  state: { type: String, enum: ['waiting', 'counted', 'dropped', 'taken_back'], default: 'waiting' },
  live: { type: Boolean, default: true }, // waiting or counted: the unit's points for this stage and source are taken
  onPaid: { type: Boolean, default: false }, // counted because the sale was paid (it is held again if unpaid)
  countedAt: Date,
  entryId: { type: ObjectId, ref: 'RewardEntry', default: null },
}, { timestamps: true });
applyCommon(rewardAwardSchema, { soft: false });
rewardAwardSchema.index({ tenantId: 1, stage: 1, key: 1, serial: 1 }, { unique: true, partialFilterExpression: { live: true, serial: { $type: 'string' } }, name: 'once_per_unit_stage' });
rewardAwardSchema.index({ tenantId: 1, transferId: 1, line: 1, key: 1, serial: 1 }, { unique: true });
rewardAwardSchema.index({ tenantId: 1, partnerId: 1, state: 1 });
rewardAwardSchema.index({ tenantId: 1, state: 1, countedAt: -1 });
export const RewardAward = model('RewardAward', rewardAwardSchema);

/**
 * One change of a partner's points (13.4). `points` moves the available points and `balance` is
 * what was available after it; `qualifying` moves the points that count for the tier (redemptions
 * never do). Earned and taken-back entries name the sale, its rules and campaigns and the serials.
 */
export const ENTRY_KINDS = ['earned', 'taken_back', 'held', 'adjusted', 'redeemed', 'released', 'target'];
const rewardEntrySchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  at: { type: Date, default: Date.now },
  kind: { type: String, enum: ENTRY_KINDS, required: true },
  points: { type: Number, required: true },
  balance: { type: Number, required: true },
  qualifying: { type: Number, default: 0 },
  text: { type: String, maxlength: 300 },
  ref: {
    transferId: { type: ObjectId, ref: 'TradeTransfer' },
    number: String, // the sale's number (the company's invoice number for its own sales)
    returnId: { type: ObjectId, ref: 'ReturnNote' },
    returnNumber: String,
    orderId: { type: ObjectId, ref: 'RewardOrder' }, // a gift request (its number is in `number`)
    targetId: { type: ObjectId, ref: 'RewardTarget' }, // a sales target reached (phase F4)
  },
  rules: [{ _id: false, id: ObjectId, name: String }],
  campaigns: [{ _id: false, id: ObjectId, name: String }],
  serials: { type: [String], default: undefined },
  items: [{ _id: false, name: String, qty: Number, points: Number }],
  note: { type: String, maxlength: 500 },
  // Who decided it: a person for points added or taken by hand; the programme's rule otherwise.
  approval: { byName: String, at: Date, how: String },
  by: { type: ObjectId, ref: 'User' },
  byName: String,
}, { timestamps: true });
applyCommon(rewardEntrySchema, { soft: false });
rewardEntrySchema.index({ tenantId: 1, partnerId: 1, at: -1, _id: -1 });
rewardEntrySchema.index({ tenantId: 1, at: -1 });
export const RewardEntry = model('RewardEntry', rewardEntrySchema);

/** A partner's points: changed only with $inc, in the same transaction as the entry that explains it. */
const rewardAccountSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  available: { type: Number, default: 0 },
  waiting: { type: Number, default: 0 },
  reserved: { type: Number, default: 0 },
  earned: { type: Number, default: 0 }, // counted from sales, campaigns, targets and by hand
  redeemed: { type: Number, default: 0 },
  takenBack: { type: Number, default: 0 },
  qualifying: { type: Number, default: 0 }, // over the partner's whole time
}, { timestamps: true });
applyCommon(rewardAccountSchema, { soft: false });
rewardAccountSchema.index({ tenantId: 1, partnerId: 1 }, { unique: true });
export const RewardAccount = model('RewardAccount', rewardAccountSchema);

// ------------------------------------------------------------------ gifts (phase F2)

// 'purchase': a gift the company gives with a sale (rewards/sale.js); it is sent with the shipment, not asked for on its own.
export const GIFT_REASONS = ['festival', 'welcome', 'achievement', 'appreciation', 'anniversary', 'purchase', 'other'];
export const ORDER_STATES = ['requested', 'approved', 'dispatched', 'delivered', 'rejected', 'cancelled'];

/**
 * A gift of the catalogue (13.5). `stock` is free to promise; `reserved` is promised to gift orders
 * not yet dispatched; `given` has gone out. Each change is in the stock log (RewardGiftMove), made in
 * the same transaction. Who may ask for it: the partner kinds, from a lowest tier (a tier key), and
 * only the chosen partners when there are any; between two dates; while it is on.
 */
const rewardGiftSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000 },
  photoId: { type: ObjectId, ref: 'FileObject', default: null },
  points: { type: Number, required: true, min: 1 },
  stock: { type: Number, default: 0, min: 0 },
  reserved: { type: Number, default: 0, min: 0 },
  given: { type: Number, default: 0, min: 0 },
  stages: { type: [String], enum: STAGES, default: () => [...STAGES] },
  minTier: { type: String, default: null },
  partnerIds: [{ type: ObjectId, ref: 'TradePartner' }],
  from: ymd,
  to: ymd,
  active: { type: Boolean, default: true },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(rewardGiftSchema, { soft: false });
rewardGiftSchema.index({ tenantId: 1, active: 1, name: 1 });
export const RewardGift = model('RewardGift', rewardGiftSchema);

/** The gift stock log: units added or removed by hand, reserved for an order, released, dispatched. */
const rewardGiftMoveSchema = new Schema({
  giftId: { type: ObjectId, ref: 'RewardGift', required: true },
  at: { type: Date, default: Date.now },
  kind: { type: String, enum: ['added', 'removed', 'reserved', 'released', 'dispatched'], required: true },
  qty: { type: Number, required: true, min: 1 },
  stock: { type: Number, required: true }, // free to promise, after it
  reserved: { type: Number, required: true }, // after it
  orderId: { type: ObjectId, ref: 'RewardOrder', default: null },
  number: String,
  note: { type: String, maxlength: 300 },
  by: { type: ObjectId, ref: 'User' },
  byName: String,
}, { timestamps: true });
applyCommon(rewardGiftMoveSchema, { soft: false });
rewardGiftMoveSchema.index({ tenantId: 1, giftId: 1, at: -1 });
export const RewardGiftMove = model('RewardGiftMove', rewardGiftMoveSchema);

const addressSchema = new Schema({
  name: { type: String, trim: true, maxlength: 120 },
  phone: { type: String, trim: true, maxlength: 20 },
  address: { type: String, trim: true, maxlength: 500 },
  city: { type: String, trim: true, maxlength: 80 },
  state: { type: String, trim: true, maxlength: 80 },
  pincode: { type: String, trim: true, maxlength: 6 },
}, { _id: false });

/**
 * A gift going to a partner: a redemption of its points (13.6, number GR-…) or a direct gift without
 * points (13.7, DG-…). requested → approved (by someone with rewards.approve) → dispatched → delivered;
 * or rejected (while requested), or cancelled (by the partner while requested; by the company once
 * approved, before dispatch). A redemption's points and a gift's stock are reserved when it is asked
 * for, made final on approval, and given back on rejection or cancellation.
 */
const rewardOrderSchema = new Schema({
  number: { type: String, required: true },
  kind: { type: String, enum: ['redemption', 'direct'], required: true },
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  giftId: { type: ObjectId, ref: 'RewardGift', default: null }, // null: a direct gift of a named item, not from the gift stock
  name: { type: String, required: true, trim: true, maxlength: 120 },
  photoId: { type: ObjectId, ref: 'FileObject', default: null },
  qty: { type: Number, required: true, min: 1 },
  pointsEach: { type: Number, default: 0, min: 0 },
  points: { type: Number, default: 0, min: 0 },
  reason: { type: String, enum: GIFT_REASONS }, // a direct gift's occasion
  note: { type: String, trim: true, maxlength: 500 },
  address: { type: addressSchema, default: () => ({}) },
  state: { type: String, enum: ORDER_STATES, default: 'requested' },
  entryId: { type: ObjectId, ref: 'RewardEntry', default: null }, // a redemption's ledger entry
  carrier: { type: String, trim: true, maxlength: 80 },
  tracking: { type: String, trim: true, maxlength: 80 },
  dispatchedAt: Date,
  deliveredAt: Date,
  deliveredBy: { type: String, enum: ['partner', 'staff'] },
  decidedAt: Date,
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decisionNote: { type: String, trim: true, maxlength: 300 }, // why it was rejected or cancelled
  history: [{ _id: false, at: { type: Date, default: Date.now }, state: String, text: String, byName: String, by: { type: String, enum: ['partner', 'staff'] } }],
  requestedBy: { type: ObjectId, ref: 'User' },
  requestedByName: String,
  // A gift given with a sale (reason "purchase"): the sale it goes with. It is dispatched and received with it.
  transferId: { type: ObjectId, ref: 'TradeTransfer', default: null },
  saleNumber: String,
}, { timestamps: true });
applyCommon(rewardOrderSchema, { soft: false });
rewardOrderSchema.index({ tenantId: 1, number: 1 }, { unique: true });
rewardOrderSchema.index({ tenantId: 1, transferId: 1 }, { partialFilterExpression: { transferId: { $type: 'objectId' } } });
rewardOrderSchema.index({ tenantId: 1, partnerId: 1, createdAt: -1 });
rewardOrderSchema.index({ tenantId: 1, state: 1, kind: 1 });
export const RewardOrder = model('RewardOrder', rewardOrderSchema);

// ------------------------------------------------------------------ coupons (phase F3)

/**
 * A coupon (13.8): a percentage off, a fixed amount off, or free units of a product, on a sale inside
 * the network. Conditions: the sale's value before GST, the units of the products it is for, a first
 * purchase from that seller only. Who may use it: partner kinds, chosen partners, the dealers of one
 * distributor, a lowest tier. Where: with the company, with distributors, or both; a distributor's
 * sales take it only once that distributor has agreed to it (`agreed`). `used` counts the sales it is
 * on (given back when a sale is cancelled); per partner in RewardCouponCount.
 */
const rewardCouponSchema = new Schema({
  code: { type: String, required: true, uppercase: true, trim: true, maxlength: 30 },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000 },
  kind: { type: String, enum: ['percent', 'amount', 'free'], required: true },
  percent: { type: Number, min: 0.5, max: 100 },
  amount: { type: Number, min: 1 }, // paise
  freeProductId: { type: ObjectId, ref: 'Product', default: null },
  freeQty: { type: Number, min: 1 },
  maxDiscount: { type: Number, min: 1, default: null }, // paise
  minValue: { type: Number, default: 0, min: 0 }, // paise, the sale's value before GST
  minQty: { type: Number, default: 1, min: 1 }, // units of the products it is for
  firstOnly: { type: Boolean, default: false },
  scope: { type: String, enum: SCOPES, default: 'all' },
  values: { type: [String], default: [] },
  productIds: [{ type: ObjectId, ref: 'Product' }],
  who: { type: String, enum: ['all', 'distributors', 'dealers', 'dealers_of', 'partners'], default: 'all' },
  partnerId: { type: ObjectId, ref: 'TradePartner', default: null }, // the distributor, for dealers_of
  partnerIds: [{ type: ObjectId, ref: 'TradePartner' }],
  minTier: { type: String, default: null },
  where: { type: String, enum: ['company', 'distributors', 'both'], default: 'company' },
  agreed: [{ _id: false, partnerId: { type: ObjectId, ref: 'TradePartner' }, at: Date, byName: String }],
  from: { ...ymd, required: true },
  to: { ...ymd, required: true },
  limitTotal: { type: Number, min: 1, default: null },
  limitPerPartner: { type: Number, min: 1, default: null },
  used: { type: Number, default: 0, min: 0 },
  stoppedAt: Date,
  stoppedByName: String,
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(rewardCouponSchema, { soft: false });
rewardCouponSchema.index({ tenantId: 1, code: 1 }, { unique: true });
rewardCouponSchema.index({ tenantId: 1, to: -1 });
export const RewardCoupon = model('RewardCoupon', rewardCouponSchema);

/** How many sales of one buyer a coupon is on: changed only with $inc in the sale's transaction. */
const rewardCouponCountSchema = new Schema({
  couponId: { type: ObjectId, ref: 'RewardCoupon', required: true },
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  used: { type: Number, default: 0, min: 0 },
}, { timestamps: true });
applyCommon(rewardCouponCountSchema, { soft: false });
rewardCouponCountSchema.index({ tenantId: 1, couponId: 1, partnerId: 1 }, { unique: true });
export const RewardCouponCount = model('RewardCouponCount', rewardCouponCountSchema);

/** One use of a coupon: the sale it is on (one coupon a sale) and the discount it gave. */
const rewardCouponUseSchema = new Schema({
  couponId: { type: ObjectId, ref: 'RewardCoupon', required: true },
  code: String,
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true }, // the buyer
  sellerId: { type: ObjectId, ref: 'TradePartner', default: null },
  transferId: { type: ObjectId, ref: 'TradeTransfer', required: true },
  number: String,
  discount: { type: Number, required: true, min: 0 }, // paise, before GST
  state: { type: String, enum: ['used', 'given_back'], default: 'used' },
  at: { type: Date, default: Date.now },
  givenBackAt: Date,
}, { timestamps: true });
applyCommon(rewardCouponUseSchema, { soft: false });
rewardCouponUseSchema.index({ tenantId: 1, transferId: 1 }, { unique: true });
rewardCouponUseSchema.index({ tenantId: 1, couponId: 1, at: -1 });
rewardCouponUseSchema.index({ tenantId: 1, partnerId: 1, at: -1 });
export const RewardCouponUse = model('RewardCouponUse', rewardCouponUseSchema);

// ------------------------------------------------------------------ sales targets (phase F4)

export const TARGET_BASES = ['purchases', 'downstream', 'end_customer'];
export const TARGET_STATES = ['open', 'reached', 'missed', 'cancelled'];

/**
 * A sales target (13.10) for one distributor or dealer over a period: what it buys in the network
 * (`purchases`), a distributor's sales to its dealers (`downstream`), or sales to end customers (a
 * dealer's own retail bills; for a distributor, its dealers' while they were its dealers), by value
 * before GST (paise) or by units, optionally of some products. When the period ends it is reached
 * (its bonus points given once, in the same transaction) or missed; `achieved` is the figure then.
 */
const rewardTargetSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, trim: true, maxlength: 1000 },
  basis: { type: String, enum: TARGET_BASES, required: true },
  measure: { type: String, enum: ['value', 'qty'], required: true },
  scope: { type: String, enum: SCOPES, default: 'all' },
  values: { type: [String], default: [] },
  productIds: [{ type: ObjectId, ref: 'Product' }],
  from: { ...ymd, required: true },
  to: { ...ymd, required: true },
  goal: { type: Number, required: true, min: 1 }, // paise (value) or units (qty)
  points: { type: Number, required: true, min: 1 }, // the bonus when it is reached
  state: { type: String, enum: TARGET_STATES, default: 'open' },
  achieved: Number,
  closedAt: Date,
  entryId: { type: ObjectId, ref: 'RewardEntry', default: null },
  cancelledAt: Date,
  cancelledByName: String,
  cancelReason: { type: String, trim: true, maxlength: 300 },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(rewardTargetSchema, { soft: false });
rewardTargetSchema.index({ tenantId: 1, partnerId: 1, to: -1 });
rewardTargetSchema.index({ tenantId: 1, state: 1, to: 1 });
export const RewardTarget = model('RewardTarget', rewardTargetSchema);

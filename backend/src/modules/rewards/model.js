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

// One stage's own figures for a tier; a figure not set here is the tier's own (no migration: old settings have none).
const tierStageSchema = new Schema({
  min: { type: Number, min: 0 },
  minValue: { type: Number, min: 0 },
  multiplier: { type: Number, min: 1, max: 10 },
}, { _id: false });

const tierSchema = new Schema({
  key: { type: String, required: true, maxlength: 40 },
  name: { type: String, required: true, trim: true, maxlength: 40 },
  min: { type: Number, required: true, min: 0 }, // qualifying points, when tiers are reached on points
  // Paise of purchases (before GST) in the last 12 months, when tiers are reached on purchases (tierBasis 'purchases12m').
  minValue: { type: Number, min: 0 },
  multiplier: { type: Number, default: 1, min: 1, max: 10 }, // extra points on base points, for this tier's members
  benefits: { type: [String], default: [] },
  // The same tier for distributors and for dealers, each with its own figures when they differ from the tier's own.
  distributor: { type: tierStageSchema, default: undefined },
  dealer: { type: tierStageSchema, default: undefined },
}, { _id: false });

/** One per company. The programme is off until the Super Admin switches it on. */
const rewardSettingsSchema = new Schema({
  singleton: { type: Boolean, default: true }, // one per company (the index below)
  enabled: { type: Boolean, default: false },
  // When a sale's points count: once it is fully paid (the default), or when it is dispatched.
  earnWhen: { type: String, enum: ['paid', 'dispatched'], default: 'paid' },
  // What one point is worth, in paise, for the liability and cost reports. Empty until the Super Admin sets it: no report guesses a value.
  pointValue: { type: Number, min: 1, max: 100000, default: null },
  // What a tier is reached on: qualifying points over the partner's whole time, or the last 12 months, or
  // its purchases of the last 12 months in rupees before GST ('purchases12m').
  tierBasis: { type: String, enum: ['lifetime', '12m', 'purchases12m'], default: 'lifetime' },
  tiers: { type: [tierSchema], default: () => DEFAULT_TIERS },
  // Points added or taken by hand above this need a second person with the approve right (accounts.js). Empty: off.
  approvalLimit: { type: Number, min: 1, max: 1e6, default: null },
  // Points expire this many months after they are counted (expiry.js). Empty: never. `expirySince` is the India day it was
  // switched on: points held then start their months on that day.
  expiryMonths: { type: Number, min: 6, max: 120, default: null },
  expirySince: { ...ymd, default: null },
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
  // 'early': no points on products; `points` as a bonus on a sale paid in full within `withinDays` days of its invoice.
  kind: { type: String, enum: ['purchase', 'early'], default: 'purchase' },
  withinDays: { type: Number, min: 1, max: 365 },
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
  // Narrows `who` to partners by place, tier and history (audience.js). Such a campaign gets its partners on the day it
  // starts (`reached`, `reachedAt`) and keeps them; one without filters is whoever `who` says at each sale.
  filters: {
    type: new Schema({
      states: { type: [String], default: undefined },
      cities: { type: [String], default: undefined },
      tiers: { type: [String], default: undefined },
      boughtMin: { type: Number, min: 1 }, // paise before GST bought in the last boughtDays days
      boughtDays: { type: Number, min: 1, max: 3650 },
      soldMin: { type: Number, min: 1 }, // paise before GST sold in the last soldDays days
      soldDays: { type: Number, min: 1, max: 3650 },
      productIds: { type: [{ type: ObjectId, ref: 'Product' }], default: undefined },
      brands: { type: [String], default: undefined },
      productDays: { type: Number, min: 1, max: 3650 },
    }, { _id: false }),
    default: undefined,
  },
  reached: { type: [{ type: ObjectId, ref: 'TradePartner' }], default: undefined },
  reachedAt: Date,
  alsoEmail: { type: Boolean, default: false },
  notify: { type: Boolean }, // its partners are told in the app when it starts (announce.js)
  announcedAt: Date,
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
  // An early-payment bonus (`key` "e:<rule>", `line` -1): the days of the invoice it must be paid within. `name` is the rule's.
  withinDays: { type: Number },
  campaignId: { type: ObjectId, ref: 'RewardCampaign', default: null }, // a bonus campaign, or the multiplier applied
  multiplier: { type: Number, default: 1 },
  points: { type: Number, required: true, min: 0 },
  back: { type: Number, default: 0, min: 0 },
  // The part of `back` taken by credit notes no return made, and the invoice's amount credited when that was last worked out (engine.js).
  creditBack: { type: Number, default: 0, min: 0 },
  creditSeen: { type: Number },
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
export const ENTRY_KINDS = ['earned', 'taken_back', 'held', 'adjusted', 'redeemed', 'released', 'target', 'expired'];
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
    couponId: { type: ObjectId, ref: 'RewardCoupon' }, // a coupon bought with points (its code is in `number`)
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
  // Points by hand for several partners at once (accounts.js): the batch number their entries share.
  batchId: { type: String, maxlength: 40 },
  // A hand entry reversed later: the two name each other, and an entry is reversed once (the index below).
  reversalOf: { type: ObjectId, ref: 'RewardEntry' },
  reversedBy: { type: ObjectId, ref: 'RewardEntry' },
}, { timestamps: true });
applyCommon(rewardEntrySchema, { soft: false });
rewardEntrySchema.index({ tenantId: 1, partnerId: 1, at: -1, _id: -1 });
rewardEntrySchema.index({ tenantId: 1, at: -1 });
rewardEntrySchema.index({ tenantId: 1, reversalOf: 1 }, { unique: true, partialFilterExpression: { reversalOf: { $type: 'objectId' } } });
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
  // Points that lapsed unused (expiry.js), and the reminders already sent about points about to ("<day>|60").
  expired: { type: Number, default: 0 },
  expiryTold: { type: [String], default: undefined },
  qualifying: { type: Number, default: 0 }, // over the partner's whole time
  // Paise bought in the last 12 months before GST, worked out by the tier job (not on every read) for the 'purchases12m' tiers.
  purchases12m: { type: Number },
  purchasesAt: Date,
  // The tier the partner was last told of (or first seen at): a change is told once, whoever runs the job.
  tierKey: { type: String },
  tierAt: Date,
  // Frozen by the company (accounts.js): no gifts asked for, no points coupons, no points added by hand. Earning goes on.
  frozen: { type: Boolean, default: false },
  frozenAt: Date,
  frozenByName: String,
  frozenReason: { type: String, maxlength: 300 },
}, { timestamps: true });
applyCommon(rewardAccountSchema, { soft: false });
rewardAccountSchema.index({ tenantId: 1, partnerId: 1 }, { unique: true });
export const RewardAccount = model('RewardAccount', rewardAccountSchema);

// ------------------------------------------------------------------ gifts (phase F2)

// 'purchase': a gift the company gives with a sale (rewards/sale.js); it is sent with the shipment, not asked for on its own.
export const GIFT_REASONS = ['festival', 'welcome', 'achievement', 'appreciation', 'anniversary', 'purchase', 'other'];
// 'packed' is an optional step between approved and dispatched: a gift can still be dispatched straight from approved.
export const ORDER_STATES = ['requested', 'approved', 'packed', 'dispatched', 'delivered', 'rejected', 'cancelled'];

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
  // What one unit cost the company, in paise. Staff only (never sent to a partner). Optional: a gift without it stays null,
  // never 0, and is left out of the stock value.
  purchaseCost: { type: Number, min: 1, default: null },
  // Tell the people who approve gifts once when `stock` falls to this many or fewer; `lowStockTold` is set when they were told
  // and cleared when the stock is above it again.
  lowStockAt: { type: Number, min: 0, default: null },
  lowStockTold: { type: Boolean, default: false },
  active: { type: Boolean, default: true },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
  announce: { type: Boolean }, // each partner it becomes available to is told once (announce.js)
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
  packedAt: Date,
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
  // Who pays its discount on a distributor's bill (coupon-funding.js): the seller, the company, or shared (the company pays
  // `companyShare` percent). On the company's own sales it is the company's own discount either way.
  fundedBy: { type: String, enum: ['seller', 'company', 'shared'], default: 'seller' },
  companyShare: { type: Number, min: 1, max: 99, default: null },
  // Which purchases it is for, by the sale's own due date: on credit (due after the day of the sale), paid in full (any other) or both.
  purchases: { type: String, enum: ['both', 'credit', 'full'], default: 'both' },
  // Bought with points: an offer has `pointsCost` (and `claimDays`, how long a bought one lasts); it is never used on a sale itself,
  // and `used` counts the times it was bought.
  pointsCost: { type: Number, min: 1, default: null },
  claimDays: { type: Number, min: 1, max: 365, default: null },
  // A coupon a partner bought with points: the offer it came from, the points it paid and their ledger entry.
  offerId: { type: ObjectId, ref: 'RewardCoupon', default: null },
  paidPoints: { type: Number, min: 0 },
  claimEntryId: { type: ObjectId, ref: 'RewardEntry' },
  announce: { type: Boolean }, // each partner it becomes available to is told once (announce.js)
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

// How the company settled what it owed a distributor for a use (typed by the person; nothing is posted to the books).
const couponSettlementSchema = new Schema({
  at: Date,
  by: { type: ObjectId, ref: 'User' },
  byName: String,
  method: { type: String, enum: ['credit_note', 'payment'] },
  reference: { type: String, trim: true, maxlength: 60 },
  note: { type: String, trim: true, maxlength: 300 },
  amount: Number, // paise, as settled
}, { _id: false });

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
  // A use of a coupon the company funds, on a distributor's bill: the share it pays and what it owes that distributor (paise).
  companyShare: { type: Number, min: 0, max: 100 },
  owed: { type: Number, min: 0 },
  settled: { type: couponSettlementSchema, default: undefined },
}, { timestamps: true });
applyCommon(rewardCouponUseSchema, { soft: false });
rewardCouponUseSchema.index({ tenantId: 1, sellerId: 1, at: -1 }, { partialFilterExpression: { owed: { $gt: 0 } }, name: 'owed_to_distributors' });
rewardCouponUseSchema.index({ tenantId: 1, transferId: 1 }, { unique: true });
rewardCouponUseSchema.index({ tenantId: 1, couponId: 1, at: -1 });
rewardCouponUseSchema.index({ tenantId: 1, partnerId: 1, at: -1 });
export const RewardCouponUse = model('RewardCouponUse', rewardCouponUseSchema);

// ------------------------------------------------------------------ sales targets (phase F4)

// `group`: a distributor's own purchases with its dealers'. `collection`: money received from the partner (verified payments only).
export const TARGET_BASES = ['purchases', 'downstream', 'end_customer', 'group', 'collection'];
export const TARGET_STATES = ['open', 'reached', 'missed', 'cancelled'];
/** What a target gives when it is reached: bonus points, a coupon only that partner can use, a gift of the catalogue, or a benefit settled by hand. */
export const TARGET_REWARDS = ['points', 'coupon', 'gift', 'benefit'];

// The terms of a coupon, gift or benefit reward (the ones of its type are set); money in paise.
const targetRewardSchema = new Schema({
  couponKind: { type: String, enum: ['percent', 'amount'] },
  percent: { type: Number, min: 0.5, max: 100 },
  amount: { type: Number, min: 1 },
  maxDiscount: { type: Number, min: 1 },
  minValue: { type: Number, min: 0 },
  days: { type: Number, min: 1, max: 365 }, // how long the coupon can be used after it is made
  where: { type: String, enum: ['company', 'distributors', 'both'] },
  giftId: { type: ObjectId, ref: 'RewardGift' },
  giftName: String,
  qty: { type: Number, min: 1 },
  benefit: { type: String, trim: true, maxlength: 300 },
}, { _id: false });

/**
 * A sales target (13.10) for one distributor or dealer over a period: what it buys in the network
 * (`purchases`), a distributor's sales to its dealers (`downstream`), sales to end customers (a
 * dealer's own retail bills; for a distributor, its dealers' while they were its dealers), a
 * distributor's purchases with its dealers' (`group`), or money received from it (`collection`), by
 * value before GST (paise) or by units, optionally of some products (money has neither). When the
 * period ends it is reached (its reward given once, in the same transaction) or missed; `achieved`
 * is the figure then.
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
  points: { type: Number, default: 0, min: 0 }, // the bonus when the reward is points
  rewardType: { type: String, enum: TARGET_REWARDS, default: 'points' },
  reward: { type: targetRewardSchema, default: undefined },
  // Once reached: 'given' (points added, coupon made, gift order made, benefit marked), or 'owed' (still to be given by someone).
  rewardState: { type: String, enum: ['owed', 'given'] },
  rewardRef: { couponId: { type: ObjectId, ref: 'RewardCoupon' }, code: String, couponTo: String, orderId: { type: ObjectId, ref: 'RewardOrder' }, orderNumber: String },
  fulfilledAt: Date,
  fulfilledByName: String,
  fulfilNote: { type: String, trim: true, maxlength: 300 },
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

// ------------------------------------------------------------------ points by hand that need a second person (accounts.js)

export const ADJUSTMENT_STATES = ['pending', 'approved', 'rejected', 'withdrawn'];

/**
 * Points by hand above the company's limit (RewardSettings.approvalLimit): asked for by one person, approved or rejected by a
 * different one, or withdrawn by the one who asked. Nothing moves until it is approved. `reversalOf`: it reverses that entry
 * (one pending reversal an entry).
 */
const rewardAdjustmentSchema = new Schema({
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  points: { type: Number, required: true }, // signed
  qualifying: { type: Boolean, default: false }, // counts towards the tier as well
  reason: { type: String, required: true, trim: true, maxlength: 300 },
  batchId: { type: String, maxlength: 40 },
  reversalOf: { type: ObjectId, ref: 'RewardEntry' },
  state: { type: String, enum: ADJUSTMENT_STATES, default: 'pending' },
  requestedBy: { type: ObjectId, ref: 'User', required: true },
  requestedByName: String,
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  decisionReason: { type: String, trim: true, maxlength: 300 },
  entryId: { type: ObjectId, ref: 'RewardEntry' },
}, { timestamps: true });
applyCommon(rewardAdjustmentSchema, { soft: false });
rewardAdjustmentSchema.index({ tenantId: 1, state: 1, createdAt: -1 });
rewardAdjustmentSchema.index({ tenantId: 1, reversalOf: 1 }, { unique: true, partialFilterExpression: { state: 'pending', reversalOf: { $type: 'objectId' } } });
export const RewardAdjustment = model('RewardAdjustment', rewardAdjustmentSchema);

// ------------------------------------------------------------------ telling partners (announce.js)

/**
 * One notice to one partner that a campaign, coupon or gift is theirs. It is made before anything is sent (one a partner and
 * item, by the index), so a partner is never told twice. `told`: how many of its portal logins got it in the app. "Also email
 * them" (campaigns): pending → sending → sent (the mail server accepted it), failed or not_set_up; no email when absent.
 */
const rewardNoticeSchema = new Schema({
  kind: { type: String, enum: ['campaign', 'coupon', 'gift'], required: true },
  refId: { type: ObjectId, required: true },
  partnerId: { type: ObjectId, ref: 'TradePartner', required: true },
  told: { type: Number, default: 0 },
  email: { type: String, enum: ['pending', 'sending', 'sent', 'failed', 'not_set_up'] },
  emailNote: { type: String, maxlength: 500 },
  emailAt: Date,
}, { timestamps: true });
applyCommon(rewardNoticeSchema, { soft: false });
rewardNoticeSchema.index({ tenantId: 1, kind: 1, refId: 1, partnerId: 1 }, { unique: true });
export const RewardNotice = model('RewardNotice', rewardNoticeSchema);

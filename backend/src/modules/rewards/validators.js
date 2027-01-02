import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { SCOPES, STAGES, ENTRY_KINDS, GIFT_REASONS, ORDER_STATES, TARGET_BASES, TARGET_STATES, TARGET_REWARDS } from './model.js';

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.day('A date as YYYY-MM-DD');
const page = z.coerce.number().int().min(1).max(10000).optional();
const limit = z.coerce.number().int().min(1).max(100).optional();

/**
 * What a rule or campaign applies to (the product side). Defaults only when creating: an update
 * schema built with .partial() would still fill them in, and reset what was not sent.
 */
const scopeShape = {
  scope: z.enum(SCOPES),
  values: z.array(z.string().trim().min(1).max(80)).max(50),
  productIds: z.array(id).max(200),
  serialOnly: z.boolean(),
  minQty: z.coerce.number().int().min(1).max(1e6),
};
const scopeDefaults = { scope: 'all', values: [], productIds: [], serialOnly: false, minQty: 1 };
const withDefaults = (shape, defaults) => Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, k in defaults ? v.default(defaults[k]) : v]));
const scopeOk = (v) => (v.scope !== 'product' || v.productIds?.length > 0) && (!['brand', 'category'].includes(v.scope) || v.values?.length > 0);
const scopeMsg = { message: 'Choose the products, brands or categories it is for', path: ['scope'] };
const datesOk = (v) => !v.from || !v.to || v.from <= v.to;
const datesMsg = { message: 'The end date is before the start date', path: ['to'] };

const ruleShape = {
  name: z.string().trim().min(2).max(120),
  active: z.boolean(),
  ...scopeShape,
  stages: z.array(z.enum(STAGES)).min(1, 'For distributors, dealers or both'),
  basis: z.enum(['unit', 'value']),
  points: z.coerce.number().int().min(1).max(1e6),
  // Value basis: `points` for every this many rupees of value before GST (stored in paise).
  per: z.coerce.number().min(1).max(1e7).transform((v) => Math.round(v * 100)).optional(),
  // An early-payment rule: `points` as a bonus on a sale paid in full within this many days of its invoice.
  withinDays: z.coerce.number().int().min(1, 'At least 1 day').max(365, 'At most 365 days').optional(),
  from: ymd.nullable().optional(),
  to: ymd.nullable().optional(),
};
// The kind is chosen when a rule is made and does not change.
export const rule = z.object({ ...withDefaults(ruleShape, { ...scopeDefaults, active: true, stages: [...STAGES], basis: 'unit' }), kind: z.enum(['purchase', 'early']).default('purchase') })
  .refine((v) => v.kind !== 'early' || v.withinDays != null, { message: 'Within how many days of the invoice the sale is paid', path: ['withinDays'] })
  .refine(scopeOk, scopeMsg).refine(datesOk, datesMsg);
// An update: only what is sent changes (the service checks the products against the scope it ends with).
export const ruleUpdate = z.object(ruleShape).partial().refine(datesOk, datesMsg);

const WHO = ['all', 'distributors', 'dealers', 'distributor', 'dealers_of', 'partners'];
// Audience filters (audience.js): what narrows `who`. Rupees in (paise kept); an empty list or null is "not set".
const filterList = z.array(z.string().trim().min(1).max(80)).max(100).optional();
const filterRupees = z.union([z.null(), z.coerce.number().min(0).max(1e10).transform((v) => Math.round(v * 100))]).optional();
const lastDays = z.coerce.number().int().min(1, 'At least 1 day').max(3650, 'At most 3650 days').nullable().optional();
const audienceFilters = z.object({
  states: filterList, cities: filterList, tiers: filterList, brands: filterList, productIds: z.array(id).max(200).optional(),
  boughtMin: filterRupees, boughtDays: lastDays, soldMin: filterRupees, soldDays: lastDays, productDays: lastDays,
});
const campaignShape = {
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional(),
  kind: z.enum(['multiplier', 'bonus']),
  multiplier: z.coerce.number().min(1.1).max(10).optional(),
  points: z.coerce.number().int().min(1).max(1e6).optional(),
  who: z.enum(WHO),
  partnerId: id.nullable().optional(),
  partnerIds: z.array(id).max(500),
  filters: audienceFilters.nullable().optional(),
  alsoEmail: z.boolean().optional(),
  ...scopeShape,
  from: ymd,
  to: ymd,
};
// The "This reaches N partners" preview of a draft.
export const audience = z.object({ who: z.enum(WHO).default('all'), partnerId: id.nullable().optional(), partnerIds: z.array(id).max(500).default([]), filters: audienceFilters.nullable().optional() });
export const campaign = z.object(withDefaults(campaignShape, { ...scopeDefaults, who: 'all', partnerIds: [] }))
  .refine((v) => (v.kind === 'multiplier' ? v.multiplier != null : v.points != null), { message: 'A multiplier campaign needs its multiplier; a bonus campaign its points per unit', path: ['kind'] })
  .refine((v) => !['distributor', 'dealers_of'].includes(v.who) || v.partnerId, { message: 'Choose the distributor', path: ['partnerId'] })
  .refine((v) => v.who !== 'partners' || v.partnerIds.length > 0, { message: 'Choose the partners', path: ['partnerIds'] })
  .refine(scopeOk, scopeMsg)
  .refine(datesOk, datesMsg);
export const campaignUpdate = z.object(campaignShape).partial().refine(datesOk, datesMsg);
export const campaigns = z.object({ state: z.enum(['active', 'upcoming', 'ended', 'all']).optional(), page, limit });

// Purchases a tier needs, in rupees in (paise kept); empty (null) is "not set".
const tierRupees = z.union([z.null(), z.coerce.number().min(0).max(1e9).transform((v) => Math.round(v * 100))]).optional();
// A stage's own figures for a tier: what is empty (null) is the tier's own.
const tierStage = z.object({
  min: z.coerce.number().int().min(0).max(1e9).nullable().optional(),
  minValue: tierRupees,
  multiplier: z.coerce.number().min(1).max(10).nullable().optional(),
}).nullable().optional();
const tier = z.object({
  key: z.string().trim().max(40).optional(),
  name: z.string().trim().min(1).max(40),
  min: z.coerce.number().int().min(0).max(1e9),
  minValue: tierRupees,
  multiplier: z.coerce.number().min(1).max(10).default(1),
  benefits: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
  distributor: tierStage,
  dealer: tierStage,
});
export const settings = z.object({
  enabled: z.boolean().optional(),
  earnWhen: z.enum(['paid', 'dispatched']).optional(),
  // What one point is worth in rupees, for the liability and cost reports: rupees in (₹0.01 to ₹1,000), paise kept; empty or null clears it.
  pointValue: z.union([z.null(), z.literal(''), z.coerce.number().min(0.01, 'At least ₹0.01 a point').max(1000, 'At most ₹1,000 a point')]).transform((v) => (v === null || v === '' ? null : Math.round(v * 100))).optional(),
  tierBasis: z.enum(['lifetime', '12m', 'purchases12m']).optional(),
  // Points expire this many months after they count (expiry.js); empty or null: never. At least 6, so points cannot lapse while a
  // rejected payment could still hold them (180 days).
  expiryMonths: z.union([z.null(), z.literal(''), z.coerce.number().int('A whole number of months').min(6, 'At least 6 months').max(120, 'At most 120 months')]).transform((v) => (v === null || v === '' ? null : v)).optional(),
  // Points by hand above this need a second person (accounts.js); empty or null: off.
  approvalLimit: z.union([z.null(), z.literal(''), z.coerce.number().int('A whole number of points').min(1, 'At least 1 point').max(1e6, 'At most 10,00,000 points')]).transform((v) => (v === null || v === '' ? null : v)).optional(),
  tiers: z.array(tier).min(1).max(10)
    .refine((t) => t.some((x) => x.min === 0), { message: 'One tier must start at 0 points' })
    .refine((t) => new Set(t.map((x) => x.min)).size === t.length, { message: 'Two tiers start at the same points' })
    .refine((t) => new Set(t.map((x) => x.name.toLowerCase())).size === t.length, { message: 'Two tiers have the same name' })
    .optional(),
});

export const members = z.object({ q: z.string().trim().max(80).optional(), kind: z.enum(STAGES).optional(), tier: z.string().trim().max(40).optional(), page, limit });
// The history of every partner's points: one partner or every distributor / dealer, a kind of entry, in or out, dates, a search (transactions.js).
export const ledger = z.object({
  partnerId: id.optional(), partnerKind: z.enum(STAGES).optional(), kind: z.enum(ENTRY_KINDS).optional(), direction: z.enum(['in', 'out']).optional(),
  from: ymd.optional(), to: ymd.optional(), q: z.string().trim().max(80).optional(), page, limit,
});
export const ledgerFile = ledger.omit({ page: true, limit: true });
// The monthly points issued and redeemed on the Overview: the last 6 or 12 months.
export const series = z.object({ months: z.enum(['6', '12']).transform(Number).optional() });
export const adjust = z.object({
  points: z.coerce.number().int().min(-1e6).max(1e6).refine((n) => n !== 0, 'Points to add (or take, below zero)'),
  reason: z.string().trim().min(3, 'Say why').max(300),
  qualifying: z.boolean().default(false),
});
// Points by hand for many partners at once: those chosen, or every active distributor or dealer (accounts.js).
export const bulk = adjust.extend({
  audience: z.enum(['chosen', 'distributors', 'dealers']),
  partnerIds: z.array(id).max(500, 'At most 500 partners at a time').default([]),
}).refine((v) => v.audience !== 'chosen' || v.partnerIds.length > 0, { message: 'Choose the partners', path: ['partnerIds'] });
export const adjustments = z.object({ state: z.enum(['pending', 'approved', 'rejected', 'withdrawn', 'all']).optional(), page, limit });
export const range = z.object({ from: ymd.optional(), to: ymd.optional() });
export const portalLedger = z.object({ page, limit });
export const idParam = z.object({ id });

// ------------------------------------------------------------------ gifts (phase F2)

const address = z.object({
  name: z.string().trim().min(2, 'Who receives it').max(120),
  phone: z.string().trim().min(6, 'A phone number for the delivery').max(20),
  address: z.string().trim().min(5, 'The delivery address').max(500),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  pincode: z.union([z.string().trim().regex(/^\d{6}$/, 'A 6-digit PIN code'), z.literal('')]).optional(),
});
const giftShape = {
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional(),
  photoId: id.nullable().optional(),
  points: z.coerce.number().int().min(1).max(1e7),
  stages: z.array(z.enum(STAGES)).min(1, 'For distributors, dealers or both'),
  minTier: z.string().trim().max(40).nullable().optional(),
  partnerIds: z.array(id).max(500),
  from: ymd.nullable().optional(),
  to: ymd.nullable().optional(),
  // What one unit cost, in rupees in (paise kept); empty is "not known" (never 0). Staff only.
  purchaseCost: z.union([z.null(), z.coerce.number().min(0.01, 'At least ₹0.01').max(1e7).transform((v) => Math.round(v * 100))]).optional(),
  // Tell the people who approve gifts once when the free stock falls to this many or fewer; empty is "do not tell".
  lowStockAt: z.coerce.number().int().min(0).max(1e6).nullable().optional(),
  active: z.boolean(),
};
export const gift = z.object({ ...withDefaults(giftShape, { stages: [...STAGES], partnerIds: [], active: true }), stock: z.coerce.number().int().min(0).max(1e6).default(0) }).refine(datesOk, datesMsg);
export const giftUpdate = z.object(giftShape).partial().refine(datesOk, datesMsg);
export const gifts = z.object({ q: z.string().trim().max(80).optional(), active: z.enum(['true', 'false']).optional(), page, limit });
export const stockChange = z.object({
  change: z.coerce.number().int().min(-1e6).max(1e6).refine((n) => n !== 0, 'Units to add (or take out, below zero)'),
  note: z.string().trim().min(3, 'Say why').max(300),
});
export const redeem = z.object({ qty: z.coerce.number().int().min(1).max(20).default(1), address });
export const direct = z.object({
  partnerId: id,
  giftId: id.optional(),
  itemName: z.string().trim().min(2).max(120).optional(),
  qty: z.coerce.number().int().min(1).max(1000).default(1),
  reason: z.enum(GIFT_REASONS),
  note: z.string().trim().max(500).optional(),
  address: address.optional(),
}).refine((v) => Boolean(v.giftId) !== Boolean(v.itemName), { message: 'Choose a gift from the stock, or name the item', path: ['giftId'] });
export const orders = z.object({ kind: z.enum(['redemption', 'direct']).optional(), state: z.enum([...ORDER_STATES, 'open', 'to_dispatch']).optional(), partnerId: id.optional(), page, limit });
export const note = z.object({ note: z.string().trim().max(300).optional() });
export const reason = z.object({ reason: z.string().trim().min(3, 'Say why').max(300) });
export const dispatch = z.object({ carrier: z.string().trim().max(80).optional(), tracking: z.string().trim().max(80).optional(), note: z.string().trim().max(300).optional() });
export const portalOrders = z.object({ page, limit });

// ------------------------------------------------------------------ coupons (phase F3)

const rupees = (max) => z.coerce.number().min(0.01).max(max).transform((v) => Math.round(v * 100));
const couponShape = {
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional(),
  kind: z.enum(['percent', 'amount', 'free']),
  percent: z.coerce.number().min(0.5).max(100).optional(),
  amount: rupees(1e8).optional(), // rupees in, paise stored
  freeProductId: id.nullable().optional(),
  freeQty: z.coerce.number().int().min(1).max(1e4).optional(),
  maxDiscount: rupees(1e8).nullable().optional(),
  minValue: z.coerce.number().min(0).max(1e9).transform((v) => Math.round(v * 100)),
  minQty: z.coerce.number().int().min(1).max(1e6),
  firstOnly: z.boolean(),
  scope: z.enum(SCOPES),
  values: z.array(z.string().trim().min(1).max(80)).max(50),
  productIds: z.array(id).max(200),
  who: z.enum(['all', 'distributors', 'dealers', 'dealers_of', 'partners']),
  partnerId: id.nullable().optional(),
  partnerIds: z.array(id).max(500),
  minTier: z.string().trim().max(40).nullable().optional(),
  where: z.enum(['company', 'distributors', 'both']),
  from: ymd,
  to: ymd,
  limitTotal: z.coerce.number().int().min(1).max(1e7).nullable().optional(),
  limitPerPartner: z.coerce.number().int().min(1).max(1e5).nullable().optional(),
  // Who pays the discount on a distributor's bill (with the company's share, for "shared"), which purchases it is for, and,
  // for a coupon partners buy with points, its price and how long a bought one lasts.
  fundedBy: z.enum(['seller', 'company', 'shared']),
  companyShare: z.coerce.number().int().min(1, 'A share of 1 to 99%').max(99, 'A share of 1 to 99%').nullable().optional(),
  purchases: z.enum(['both', 'credit', 'full']),
  pointsCost: z.coerce.number().int().min(1).max(1e7).nullable().optional(),
  claimDays: z.coerce.number().int().min(1).max(365).nullable().optional(),
};
const couponDefaults = { minValue: 0, minQty: 1, firstOnly: false, scope: 'all', values: [], productIds: [], who: 'all', partnerIds: [], where: 'company', fundedBy: 'seller', purchases: 'both' };
export const coupon = z.object({
  // Left out, a code is made for the coupon.
  code: z.string().trim().regex(/^[A-Za-z0-9-]{3,30}$/, 'A code of 3 to 30 letters, digits or dashes').transform((s) => s.toUpperCase()).optional(),
  ...withDefaults(couponShape, couponDefaults),
})
  .refine((v) => v.fundedBy !== 'shared' || v.companyShare != null, { message: 'Say what share of the discount the company pays', path: ['companyShare'] })
  .refine((v) => v.kind !== 'percent' || v.percent != null, { message: 'The percentage off', path: ['percent'] })
  .refine((v) => v.kind !== 'amount' || v.amount != null, { message: 'The amount off', path: ['amount'] })
  .refine((v) => v.kind !== 'free' || (v.freeProductId && v.freeQty), { message: 'The free product and how many', path: ['freeProductId'] })
  .refine((v) => v.who !== 'dealers_of' || v.partnerId, { message: 'Choose the distributor', path: ['partnerId'] })
  .refine((v) => v.who !== 'partners' || v.partnerIds.length > 0, { message: 'Choose the partners', path: ['partnerIds'] })
  .refine((v) => v.who !== 'distributors' || v.where !== 'distributors', { message: 'Distributors buy from the company only', path: ['where'] })
  .refine(scopeOk, scopeMsg)
  .refine(datesOk, datesMsg);
export const couponUpdate = z.object(couponShape).partial().refine(datesOk, datesMsg);
export const coupons = z.object({ q: z.string().trim().max(40).optional(), state: z.enum(['active', 'upcoming', 'ended', 'all']).optional(), page, limit });
export const couponUses = z.object({ page, limit });
// What the company owes distributors for the coupons it funds, and how one was settled (coupon-funding.js).
export const reimbursements = z.object({ state: z.enum(['due', 'waiting', 'settled', 'cancelled', 'all']).optional(), partnerId: id.optional(), page, limit });
export const settleReimbursement = z.object({
  method: z.enum(['credit_note', 'payment']),
  reference: z.string().trim().min(2, 'Type the credit note or payment reference').max(60),
  note: z.string().trim().max(300).optional(),
});

// ------------------------------------------------------------------ sales targets (phase F4)

const targetShape = {
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional(),
  basis: z.enum(TARGET_BASES),
  measure: z.enum(['value', 'qty']),
  scope: z.enum(SCOPES),
  values: z.array(z.string().trim().min(1).max(80)).max(50),
  productIds: z.array(id).max(200),
  from: ymd,
  to: ymd,
  // Rupees before GST for a value target, units for a units target (the service stores paise).
  goal: z.coerce.number().positive('A goal above zero').max(1e9),
  // What reaching it gives: bonus points (the default), a coupon, a gift or a benefit settled by hand; only that one's terms are read.
  rewardType: z.enum(TARGET_REWARDS),
  points: z.coerce.number().int().min(1).max(1e7).optional(),
  coupon: z.object({
    kind: z.enum(['percent', 'amount']),
    percent: z.coerce.number().min(0.5).max(100).optional(),
    amount: z.coerce.number().min(1).max(1e7).optional(), // rupees
    maxDiscount: z.coerce.number().min(1).max(1e7).nullable().optional(), // rupees, for a percentage
    minValue: z.coerce.number().min(0).max(1e9).optional(), // rupees before GST
    days: z.coerce.number().int().min(1).max(365).default(30),
    where: z.enum(['company', 'distributors', 'both']).default('company'),
  }).refine((c) => (c.kind === 'percent' ? c.percent != null : c.amount != null), { message: 'Say what the coupon takes off', path: ['percent'] }).optional(),
  gift: z.object({ giftId: id, qty: z.coerce.number().int().min(1).max(100).default(1) }).optional(),
  benefit: z.string().trim().min(3, 'Describe the benefit').max(300).optional(),
};
const rewardNeeds = { points: 'Say how many bonus points', coupon: 'Say what the coupon gives', gift: 'Choose the gift', benefit: 'Describe the benefit' };
export const target = z.object({
  partnerIds: z.array(id).min(1, 'Choose the distributors or dealers').max(200),
  ...withDefaults(targetShape, { scope: 'all', values: [], productIds: [], rewardType: 'points' }),
}).refine(scopeOk, scopeMsg).refine(datesOk, datesMsg)
  .superRefine((v, ctx) => {
    if (v[v.rewardType] == null) ctx.addIssue({ code: 'custom', message: rewardNeeds[v.rewardType], path: [v.rewardType] });
  });
export const targetUpdate = z.object(targetShape).partial().refine(datesOk, datesMsg);
export const targets = z.object({ state: z.enum([...TARGET_STATES, 'to_settle', 'all']).optional(), partnerId: id.optional(), page, limit });
export const targetNote = z.object({ note: z.string().trim().min(3, 'Say how it was given').max(300) });

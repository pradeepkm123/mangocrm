import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { SCOPES, STAGES, ENTRY_KINDS, GIFT_REASONS, ORDER_STATES, TARGET_BASES, TARGET_STATES } from './model.js';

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
  from: ymd.nullable().optional(),
  to: ymd.nullable().optional(),
};
export const rule = z.object(withDefaults(ruleShape, { ...scopeDefaults, active: true, stages: [...STAGES], basis: 'unit' })).refine(scopeOk, scopeMsg).refine(datesOk, datesMsg);
// An update: only what is sent changes (the service checks the products against the scope it ends with).
export const ruleUpdate = z.object(ruleShape).partial().refine(datesOk, datesMsg);

const WHO = ['all', 'distributors', 'dealers', 'distributor', 'dealers_of', 'partners'];
const campaignShape = {
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(1000).optional(),
  kind: z.enum(['multiplier', 'bonus']),
  multiplier: z.coerce.number().min(1.1).max(10).optional(),
  points: z.coerce.number().int().min(1).max(1e6).optional(),
  who: z.enum(WHO),
  partnerId: id.nullable().optional(),
  partnerIds: z.array(id).max(500),
  ...scopeShape,
  from: ymd,
  to: ymd,
};
export const campaign = z.object(withDefaults(campaignShape, { ...scopeDefaults, who: 'all', partnerIds: [] }))
  .refine((v) => (v.kind === 'multiplier' ? v.multiplier != null : v.points != null), { message: 'A multiplier campaign needs its multiplier; a bonus campaign its points per unit', path: ['kind'] })
  .refine((v) => !['distributor', 'dealers_of'].includes(v.who) || v.partnerId, { message: 'Choose the distributor', path: ['partnerId'] })
  .refine((v) => v.who !== 'partners' || v.partnerIds.length > 0, { message: 'Choose the partners', path: ['partnerIds'] })
  .refine(scopeOk, scopeMsg)
  .refine(datesOk, datesMsg);
export const campaignUpdate = z.object(campaignShape).partial().refine(datesOk, datesMsg);
export const campaigns = z.object({ state: z.enum(['active', 'upcoming', 'ended', 'all']).optional(), page, limit });

const tier = z.object({
  key: z.string().trim().max(40).optional(),
  name: z.string().trim().min(1).max(40),
  min: z.coerce.number().int().min(0).max(1e9),
  multiplier: z.coerce.number().min(1).max(10).default(1),
  benefits: z.array(z.string().trim().min(1).max(200)).max(12).default([]),
});
export const settings = z.object({
  enabled: z.boolean().optional(),
  earnWhen: z.enum(['paid', 'dispatched']).optional(),
  tierBasis: z.enum(['lifetime', '12m']).optional(),
  tiers: z.array(tier).min(1).max(10)
    .refine((t) => t.some((x) => x.min === 0), { message: 'One tier must start at 0 points' })
    .refine((t) => new Set(t.map((x) => x.min)).size === t.length, { message: 'Two tiers start at the same points' })
    .refine((t) => new Set(t.map((x) => x.name.toLowerCase())).size === t.length, { message: 'Two tiers have the same name' })
    .optional(),
});

export const members = z.object({ q: z.string().trim().max(80).optional(), kind: z.enum(STAGES).optional(), tier: z.string().trim().max(40).optional(), page, limit });
export const ledger = z.object({ partnerId: id.optional(), kind: z.enum(ENTRY_KINDS).optional(), from: ymd.optional(), to: ymd.optional(), page, limit });
export const adjust = z.object({
  points: z.coerce.number().int().min(-1e6).max(1e6).refine((n) => n !== 0, 'Points to add (or take, below zero)'),
  reason: z.string().trim().min(3, 'Say why').max(300),
  qualifying: z.boolean().default(false),
});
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
export const orders = z.object({ kind: z.enum(['redemption', 'direct']).optional(), state: z.enum([...ORDER_STATES, 'open']).optional(), partnerId: id.optional(), page, limit });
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
};
const couponDefaults = { minValue: 0, minQty: 1, firstOnly: false, scope: 'all', values: [], productIds: [], who: 'all', partnerIds: [], where: 'company' };
export const coupon = z.object({
  code: z.string().trim().regex(/^[A-Za-z0-9-]{3,30}$/, 'A code of 3 to 30 letters, digits or dashes').transform((s) => s.toUpperCase()),
  ...withDefaults(couponShape, couponDefaults),
})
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
  points: z.coerce.number().int().min(1).max(1e7),
};
export const target = z.object({
  partnerIds: z.array(id).min(1, 'Choose the distributors or dealers').max(200),
  ...withDefaults(targetShape, { scope: 'all', values: [], productIds: [] }),
}).refine(scopeOk, scopeMsg).refine(datesOk, datesMsg);
export const targetUpdate = z.object(targetShape).partial().refine(datesOk, datesMsg);
export const targets = z.object({ state: z.enum([...TARGET_STATES, 'all']).optional(), partnerId: id.optional(), page, limit });

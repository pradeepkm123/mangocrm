import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { AUDIENCES, LIST_KINDS, TARGETS } from './model.js';

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.day('A date as YYYY-MM-DD');
const text = (n) => z.string().trim().max(n);
/** Rupees in, paise kept. */
const rupees = z.coerce.number().min(0, 'Not below zero').max(1e8).transform((v) => Math.round(v * 100));
const pct = z.coerce.number().min(0, 'Not below 0%').max(100, 'Not above 100%');
const page = z.coerce.number().int().min(1).max(10000).optional();
const limit = z.coerce.number().int().min(1).max(100).optional();

export const idParam = z.object({ id });

const slab = z.object({
  minQty: z.coerce.number().int().min(2, 'A slab starts at 2 units or more').max(1_000_000),
  price: rupees.optional(),
  discountPct: pct.optional(),
}).refine((s) => (s.price != null) !== (s.discountPct != null), { message: 'Give the slab a price or a discount', path: ['price'] });

const line = z.object({
  target: z.enum(TARGETS),
  productId: id.optional(),
  brand: text(80).optional(),
  category: text(80).optional(),
  price: rupees.optional(),
  discountPct: pct.optional(),
  slabs: z.array(slab).max(10).optional(),
})
  .refine((l) => l.target !== 'product' || l.productId, { message: 'Pick a product', path: ['productId'] })
  .refine((l) => l.target !== 'brand' || l.brand, { message: 'Type the brand', path: ['brand'] })
  .refine((l) => l.target !== 'category' || l.category, { message: 'Type the category', path: ['category'] })
  .refine((l) => (l.price != null) !== (l.discountPct != null), { message: 'Give a price or a discount', path: ['price'] })
  .refine((l) => l.target === 'product' || l.price == null, { message: 'A brand or a category gets a discount, not a price', path: ['price'] })
  .refine((l) => (l.slabs || []).every((s) => (s.price != null) === (l.price != null)), { message: 'Slabs are prices when the line is a price, and discounts when it is a discount', path: ['slabs'] });

const base = z.object({
  name: z.string().trim().min(2, 'Name the list').max(120),
  audience: z.enum(AUDIENCES),
  partnerId: id.nullable().optional(),
  kind: z.enum(LIST_KINDS).optional(),
  from: ymd.nullable().optional(),
  to: ymd.nullable().optional(),
  active: z.boolean().optional(),
  note: text(500).optional(),
  lines: z.array(line).max(500),
});
export const list = base;
export const listUpdate = base.partial().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to change' });

export const lists = z.object({
  owner: z.union([z.enum(['company', 'network']), id]).optional(),
  audience: z.enum(AUDIENCES).optional(),
  kind: z.enum(LIST_KINDS).optional(),
  state: z.enum(['on', 'scheduled', 'ended', 'off']).optional(),
  partnerId: id.optional(),
  q: text(80).optional(),
  page, limit,
});
export const portalLists = z.object({ state: z.enum(['on', 'scheduled', 'ended', 'off']).optional() });

const quoteLine = z.object({ productId: id, qty: z.coerce.number().int().min(1).max(1_000_000).optional() });
export const quote = z.object({ sellerId: id.optional(), buyerId: id, lines: z.array(quoteLine).min(1).max(100) });
export const portalQuote = z.object({ buyerId: id, lines: z.array(quoteLine).min(1).max(100) });

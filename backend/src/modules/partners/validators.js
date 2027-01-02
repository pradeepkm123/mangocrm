import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { creditDaysField } from '../../utils/creditDays.js';

/**
 * Inputs of the distributor and dealer network (phases 3 to 8). Money is typed in rupees and kept as
 * paise; serial numbers are trimmed and upper-cased by the services.
 */
const { id, optId, str, optStr, ymd, rupees, optPhone, optEmail } = fields;

const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'];
const positiveRupees = rupees.refine((v) => v > 0, 'Amount must be greater than zero');
const gstRate = z.coerce.number().refine((v) => [0, 0.25, 3, 5, 12, 18, 28].includes(v), 'Invalid GST rate');
const date = fields.when;
const serial = z.string().trim().min(3, 'A serial number has at least 3 characters').max(80);
const page = {
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
};

const line = z.object({
  productId: id,
  qty: z.coerce.number().int().min(1, 'Quantity is at least 1').max(10000),
  rate: rupees.optional(),
  gstRate: gstRate.optional(),
  serials: z.array(serial).max(1000).optional(),
  batch: optStr(60),
});
const lines = z.array(line).min(1, 'Add at least one item').max(100);
// A coupon on a sale or an order (Partner Rewards F3); '' on a sale: none, even if the order had one.
const couponCode = z.string().trim().toUpperCase().max(30).optional();
// Given with the company's sale (rewards/sale.js): bonus points, and a gift out of the gift stock.
const withSale = z.object({
  bonusPoints: z.coerce.number().int().min(0).max(1_000_000).optional(),
  bonusNote: optStr(200),
  gift: z.object({ giftId: id, qty: z.coerce.number().int().min(1).max(1000).default(1) }).optional(),
  // A coupon for the buyer's next order: a percentage, or an amount in rupees, valid for so many days from the dispatch.
  coupon: z.object({
    kind: z.enum(['percent', 'amount']),
    value: z.coerce.number().positive().max(10_000_000),
    days: z.coerce.number().int().min(1).max(365).default(30),
    minValue: z.coerce.number().min(0).max(1_000_000_000).default(0),
  }).refine((c) => c.kind !== 'percent' || (c.value >= 0.5 && c.value <= 100), { message: 'A percentage from 0.5 to 100', path: ['value'] }).optional(),
}).optional();

const gstin = z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/, 'Enter a valid 15-character GSTIN').optional().or(z.literal('').transform(() => undefined));
const pincode = z.string().trim().regex(/^[0-9]{6}$/, 'Pincode must be 6 digits').optional().or(z.literal('').transform(() => undefined));
/** How a distributor finds a dealer: by its phone, email or GSTIN (never by browsing a list). */
const contact = { phone: optPhone, email: optEmail, gstin };
const downScope = { from: ymd.optional(), to: ymd.optional(), productId: id.optional(), brand: optStr(80), category: optStr(80) };
const anyContact = (x) => Boolean(x.phone || x.email || x.gstin);
const termsShape = { creditDays: creditDaysField.optional(), creditLimit: rupees.optional(), blockOverdue: z.boolean().optional() };

export const V = {
  idParam: z.object({ id }),
  loginParam: z.object({ id, userId: id }),
  productParam: z.object({ productId: id }),
  serialParam: z.object({ serial: z.string().trim().min(3).max(80) }),
  // kind: on the lists of returns, returns only or shortages reported at a receipt only (J3).
  list: z.object({ ...page, state: optStr(30), q: optStr(100), side: z.enum(['mine', 'to_me']).optional(), kind: z.enum(['return', 'shortage']).optional() }),
  network: z.object({ kind: z.enum(['distributor', 'dealer']).optional(), q: optStr(100) }),
  candidates: z.object({ q: optStr(100) }),
  addPartner: z.object({ customerId: id, kind: z.enum(['distributor', 'dealer']) }),
  status: z.object({ status: z.enum(['active', 'disabled']) }),
  login: z.object({ name: z.string().trim().min(2, 'Enter a name').max(100), email: fields.email, phone: optPhone }),
  link: z.object({
    distributorId: id, dealerId: id,
    creditDays: creditDaysField.optional(), creditLimit: rupees.optional(), blockOverdue: z.boolean().optional(),
  }),
  linkUpdate: z.object({
    creditDays: creditDaysField.optional(), creditLimit: rupees.optional(), blockOverdue: z.boolean().optional(), active: z.boolean().optional(),
    reason: optStr(300), // why the terms change (kept in the account's credit history)
  }),
  terms: z.object({ creditDays: creditDaysField.optional(), creditLimit: rupees.optional(), blockOverdue: z.boolean().optional(), reason: optStr(300) }),

  // A distributor adds its own dealers (docs/CHANNEL_NETWORK_PLAN.md, phase A)
  dealerCheck: z.object(contact).refine(anyContact, { message: 'Enter a phone number, email or GSTIN', path: ['phone'] }),
  dealerRegister: z.object({
    name: z.string().trim().min(2, 'Enter the dealer name').max(140), company: optStr(140), phone: fields.phone, email: optEmail, gstin,
    address: optStr(500), city: optStr(80), state: optStr(80), pincode,
    ...termsShape,
    login: z.object({ name: z.string().trim().min(2, 'Enter a name').max(100), email: fields.email, phone: optPhone }).optional(),
  }),
  dealerInvite: z.object({ ...contact, ...termsShape, note: optStr(300) }).refine(anyContact, { message: 'Enter a phone number, email or GSTIN', path: ['phone'] }),
  inviteDecide: z.object({ accept: z.boolean(), reason: optStr(300) }),
  reassign: z.object({
    distributorId: id.nullable(),
    reason: z.string().trim().min(3, 'Say why the dealer is moved').max(300),
    ...termsShape,
  }),

  // Sales and their journey
  transfers: z.object({ ...page, state: z.enum(['packed', 'dispatched', 'received', 'cancelled']).optional(), buyer: id.optional(), seller: z.union([id, z.literal('company')]).optional() }),
  // payment: 'full' = paid in full at once (due the day of the sale, so it does not count against a monthly credit limit); 'credit' (default) = on the buyer's credit terms or the due date given.
  companySale: z.object({ buyerId: id, lines, orderId: id.optional(), dueDate: date.optional(), payment: z.enum(['credit', 'full']).optional(), note: optStr(500), couponCode, rewards: withSale }),
  // `payment` and `dueDate`: what the company's sale form has, for a coupon that is only for credit or only for full payment.
  couponCheck: z.object({ code: z.string().trim().toUpperCase().min(3).max(30), buyerId: id, lines, payment: z.enum(['credit', 'full']).optional(), dueDate: date.optional() }),
  // The sale form asks what the buyer gets with a sale of these lines (none yet is fine: the coupons and gifts still show).
  saleOptions: z.object({ buyerId: id, lines: z.array(line).max(100).default([]), couponCode }),
  dealerSale: z.object({
    buyerId: id, lines, orderId: id.optional(), date: date.optional(), note: optStr(500),
    overrideCredit: z.boolean().optional(), overrideReason: optStr(300), couponCode,
  }),
  dispatch: z.object({
    courier: optStr(80), docket: optStr(60), challanNo: optStr(60), vehicle: optStr(30), note: optStr(300),
    dispatchedAt: date.optional(), expectedAt: date.optional(),
  }),
  receive: z.object({
    serials: z.array(serial).max(2000).optional(),
    // What did not arrive (J3): one line per product, with the serial numbers of the units missing.
    short: z.array(z.object({ productId: id, qty: z.coerce.number().int().min(1).max(10000), serials: z.array(serial).max(2000).optional() })).max(100).optional(),
    shortReason: optStr(500),
  }),

  // Orders and returns
  order: z.object({
    sellerId: id.optional(),
    lines: z.array(z.object({ productId: id, qty: z.coerce.number().int().min(1).max(10000) })).min(1, 'Add at least one item').max(100),
    note: optStr(500),
    couponCode,
  }),
  decline: z.object({ note: str(300).min(2, 'Give the reason') }),
  returnReq: z.object({
    transferId: id,
    lines: z.array(z.object({ productId: id, qty: z.coerce.number().int().min(1).max(10000), serials: z.array(serial).max(1000).optional() })).min(1).max(100),
    reason: str(500).min(2, 'Give the reason'),
  }),
  decide: z.object({ accept: z.boolean(), note: optStr(300) }),

  // Money between partners
  payment: z.object({
    buyerId: id, amount: positiveRupees, mode: z.enum(MODES).optional(), reference: optStr(120), date: date.optional(), note: optStr(500),
    transferIds: z.array(id).max(100).optional(),
    proofFileIds: z.array(id).max(5).optional(), // proof of payment, uploaded at /portal/trade/files
  }),
  statement: z.object({ with: z.union([id, z.literal('company')]).optional(), from: ymd.optional(), to: ymd.optional() }),
  // The month-by-month ledger of every distributor, dealer and vendor (monthly-ledger.js).
  ledgerMonths: z.object({ kind: z.enum(['distributor', 'dealer', 'vendor']).optional(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month').optional(), q: z.string().trim().max(80).optional(), ...page }),
  ledgerParty: z.object({ kind: z.enum(['distributor', 'dealer', 'vendor']), id, month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month').optional() }),
  ledgerOwn: z.object({ months: z.coerce.number().int().min(1).max(60).default(12) }),
  ledgerMonth: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Pick a month') }),
  bills: z.object({ ...page, status: z.enum(['open']).optional() }),
  pdf: z.object({ download: z.enum(['0', '1']).optional() }),
  reports: z.object({ from: ymd.optional(), to: ymd.optional() }),

  // Downstream sales monitoring (staff, CHANNEL_NETWORK_PLAN H2): a period and a product, brand or category.
  downstream: z.object({ ...downScope, distributorId: id.optional(), active: z.enum(['1']).optional() }),
  downBills: z.object({ ...downScope, sellerId: z.union([id, z.literal('company')]), buyerId: id }),
  downRetail: z.object({ ...downScope, dealerId: id }),
  downStock: z.object({ productId: id.optional(), brand: optStr(80), category: optStr(80) }),

  // A distributor reads its dealers' bills to their customers (dealer-sales.js); a vendor, the company's stock of its products (stock-levels.js).
  dealerRetail: z.object({ ...page, dealerId: id.optional(), q: optStr(100), from: ymd.optional(), to: ymd.optional() }),
  vendorStock: z.object({ q: optStr(100), level: z.enum(['out', 'low', 'ok']).optional() }),

  // Stock and catalogue
  stock: z.object({ q: optStr(100), filter: z.enum(['low', 'in']).optional() }),
  lowAt: z.object({ lowAt: z.coerce.number().int().min(0).max(100000) }),
  catalog: z.object({ ...page, q: optStr(100), category: optStr(100), brand: optStr(100), sort: z.enum(['name', 'new']).optional(), fresh: z.enum(['1']).optional(), series: optStr(80), fav: z.enum(['1']).optional() }),

  // Retail
  retail: z.object({
    date: date.optional(),
    customer: z.object({ name: z.string().trim().min(2, 'Enter the customer name').max(120), phone: optPhone, email: optEmail, address: optStr(300) }),
    lines, paid: rupees.optional(), mode: z.enum(MODES).optional(), note: optStr(500),
  }),
  retailList: z.object({ ...page, q: optStr(100) }),

  // Serials, warranty, claims
  units: z.object({ ...page, q: optStr(80), status: z.enum(['in_stock', 'in_transit', 'sold', 'with_service', 'replaced', 'returned']).optional() }),
  claim: z.object({ serial, problem: str(1000).min(5, 'Describe the problem'), customerName: optStr(120), customerPhone: optPhone }),
  claims: z.object({ ...page, state: z.enum(['open', 'raised', 'forwarded', 'accepted', 'resolved', 'rejected']).optional(), side: z.enum(['mine', 'to_me']).optional() }),
  claimNote: z.object({ note: optStr(300) }),
  claimReject: z.object({ note: str(300).min(2, 'Give the reason') }),
  claimAccept: z.object({ engineerId: optId }),
  claimResolve: z.object({ outcome: z.enum(['repaired', 'replaced']), replacementSerial: z.string().trim().max(80).optional(), note: optStr(300) }),
  policy: z.object({
    scope: z.enum(['default', 'brand', 'category', 'product']),
    value: z.string().trim().max(80).optional(),
    months: z.coerce.number().int().min(1).max(120),
    graceMonths: z.coerce.number().int().min(0).max(24),
    startRule: z.enum(['sale_or_grace', 'sale_only', 'dealer_purchase']),
    replacement: z.enum(['remaining', 'fresh']),
  }),
};

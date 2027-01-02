import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { creditDaysField } from '../../utils/creditDays.js';
import { VENDOR_DOC_KINDS, VENDOR_STATUS } from './model.js';
import { TEMPLATES } from './settings.js';
import { vendorIdentityShape } from './identity-fields.js';

const { id, optId, str, optStr, optEmail, optPhone, ymd, when, rupees } = fields;

const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'];
/** Signed rupee amount → integer paise (opening balances may be negative). */
const signedRupees = z.coerce.number().min(-1e10).max(1e10).transform((v) => Math.round(v * 100));
const positiveRupees = rupees.refine((v) => v > 0, 'Amount must be greater than zero');
/** Proof of payment: files uploaded with purpose payment.proof (modules/payproof). */
const proofFileIds = z.array(id).max(5).optional();
const gstin = z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/, 'Enter a valid 15-character GSTIN').optional().or(z.literal('').transform(() => undefined));
const gstRate = z.coerce.number().refine((v) => [0, 0.25, 3, 5, 12, 18, 28].includes(v), 'Invalid GST rate');
const date = when;

export const range = z.object({ from: ymd.optional(), to: ymd.optional() });
export const idParam = z.object({ id });
export const listQuery = z.object({
  q: optStr(100), status: optStr(30), from: ymd.optional(), to: ymd.optional(), vendorId: id.optional(), category: optStr(60),
  accountId: id.optional(), page: z.coerce.number().optional(), limit: z.coerce.number().optional(),
});
/** The purchase list: a status tab, the filter panel (amount in rupees, bill #, vendor), sorting and the tab counts and totals. */
const listAmount = z.union([z.literal(''), z.coerce.number().min(0).max(1e10)]).optional();
export const purchaseListQuery = listQuery.extend({
  tab: z.enum(['all', 'unpaid', 'partial', 'paid', 'overdue', 'cancelled']).optional(),
  amountMin: listAmount, amountMax: listAmount, number: optStr(60), vendor: optStr(100),
  sort: z.enum(['amount', '-amount', 'status', '-status', 'number', '-number', 'vendor', '-vendor', 'date', '-date']).optional(),
  summary: z.enum(['true', 'false', '1', '0']).optional(),
});

/** PAN: five letters, four digits, a letter (upper-cased); '' clears it. */
const pan = z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid PAN, like ABCDE1234F').or(z.literal('').transform(() => null));
const ifsc = z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC, like HDFC0001234');
const upi = z.string().trim().regex(/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a UPI ID like name@bank');
/**
 * The vendor's bank account: the holder, the number (9 to 18 digits; spaces are ignored), IFSC, bank
 * and branch, and a UPI ID if it has one. The number may be left out to keep the one saved (it is never
 * sent back whole); null removes the bank details.
 */
const vendorBank = z.object({
  holder: str(120).min(2, 'Enter the account holder’s name'),
  accountNo: z.preprocess((v) => (typeof v === 'string' ? v.replace(/[\s-]/g, '') : v), z.string().regex(/^\d{9,18}$/, 'The account number is 9 to 18 digits').optional().or(z.literal('').transform(() => undefined))),
  ifsc,
  bankName: optStr(80), branch: optStr(120), upiId: upi.optional().or(z.literal('').transform(() => undefined)),
}).nullable();
const brands = z.array(z.string().trim().min(1).max(80)).max(30);

const vendorBase = {
  name: str(140).min(1, 'Name is required'), company: optStr(140), contactPerson: optStr(100), phone: optPhone, email: optEmail, gstin,
  address: optStr(500), city: optStr(80), state: optStr(80), openingBalance: signedRupees.optional(), notes: optStr(2000),
  creditDays: creditDaysField.optional(), creditLimit: rupees.optional(),
  warrantyMonths: z.coerce.number().int().min(0).max(120).nullable().optional(),
  pan: pan.optional(), brands: brands.optional(), bank: vendorBank.optional(),
  // What the vendor's own tax invoice prints about it (PIN, second phone, CIN, Udyam, terms, jurisdiction, bank line): a cleared one arrives as ''.
  ...vendorIdentityShape,
};
export const vendor = {
  create: z.object(vendorBase),
  update: z.object(vendorBase).partial(),
  // On hold or blocked needs the reason; active again does not.
  status: z.object({ status: z.enum(VENDOR_STATUS), reason: z.string().trim().max(500).optional() })
    .refine((v) => v.status === 'active' || (v.reason || '').length >= 3, { message: 'Say why', path: ['reason'] }),
  doc: {
    add: z.object({ kind: z.enum(VENDOR_DOC_KINDS), number: optStr(60), expiresOn: ymd.nullable().optional(), note: optStr(300), fileId: id }),
    update: z.object({ kind: z.enum(VENDOR_DOC_KINDS).optional(), number: z.string().trim().max(60).optional(), expiresOn: ymd.nullable().optional(), note: z.string().trim().max(300).optional(), fileId: id.optional() }),
    params: z.object({ id, docId: id }),
  },
};
/** The vendor list; `include`: one vendor shown even when blocked (a picker's vendor already chosen). */
export const vendorListQuery = listQuery.extend({ include: id.optional() });

const line = z.object({
  productId: optId, name: str(200).min(1), hsn: optStr(12), qty: z.coerce.number().positive().max(1e6), unit: optStr(12),
  unitPrice: rupees, discountPct: z.coerce.number().min(0).max(100).optional(), gstRate: z.coerce.number().min(0).max(28),
});
const purchaseBase = {
  vendorId: id, billNo: optStr(60), date: date.optional(), dueDate: date.optional().nullable(), items: z.array(line).min(1).max(200),
  extraDiscount: rupees.optional(), notes: optStr(2000), interState: z.boolean().optional(), attachmentIds: z.array(id).max(5).optional(),
  // Update each product's purchase price to the cost on this bill (default on).
  updateCost: z.boolean().optional(),
};
export const purchase = {
  create: z.object(purchaseBase),
  update: z.object(purchaseBase).partial(),
  pay: z.object({ amount: positiveRupees, mode: z.enum(MODES).optional(), reference: optStr(120), paidAt: date.optional(), accountId: optId, note: optStr(500), proofFileIds }),
};
export const vendorPay = z.object({ vendorId: id, amount: positiveRupees, mode: z.enum(MODES).optional(), reference: optStr(120), paidAt: date.optional(), accountId: optId, note: optStr(500), proofFileIds });

const expenseBase = {
  date: date.optional(), category: str(60).min(1, 'Choose a category'), payee: optStr(140), description: optStr(500), amount: positiveRupees,
  gstRate: gstRate.optional(), interState: z.boolean().optional(), supplierGstin: gstin, vendorId: optId, mode: z.enum(MODES).optional(),
  accountId: optId, reference: optStr(120), receiptIds: z.array(id).max(5).optional(),
  gstIncluded: z.boolean().optional(), // amount is the bill total, GST included
  paidById: optId, // staff member who paid
};
export const expense = { create: z.object(expenseBase), update: z.object(expenseBase).partial() };
export const categories = z.object({ categories: z.array(str(60).min(1)).min(1).max(60) });

const accountBase = {
  name: str(80).min(1, 'Name is required'), kind: z.enum(['cash', 'bank']), bankName: optStr(80), accountNo: optStr(34),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC').optional().or(z.literal('').transform(() => undefined)),
  openingBalance: signedRupees.optional(), isDefault: z.boolean().optional(), active: z.boolean().optional(),
};
export const account = {
  create: z.object(accountBase),
  update: z.object(accountBase).omit({ kind: true }).partial(),
  entry: z.object({
    kind: z.enum(['receipt', 'payment', 'contra']), date: date.optional(), accountId: id, toAccountId: optId, amount: positiveRupees, party: optStr(140), note: optStr(500),
  }).refine((v) => v.kind !== 'contra' || (v.toAccountId && v.toAccountId !== v.accountId), { message: 'Choose a different account to transfer to', path: ['toAccountId'] }),
};

// Money timeline (all money in / out across accounts) and filing an item that has no account
export const timelineQuery = z.object({
  from: ymd.optional(), to: ymd.optional(), accountId: z.union([id, z.literal('none')]).optional(), dir: z.enum(['all', 'in', 'out']).optional(),
  q: optStr(100), page: z.coerce.number().int().min(1).max(10000).optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
});
export const fileAccount = z.object({ accountId: id });

export const inventory = {
  list: z.object({
    q: optStr(100), stock: z.enum(['in', 'low', 'out', 'positive']).optional(), category: optStr(80), brand: optStr(80),
    sort: z.enum(['name', 'qty', 'updated', 'value', 'saleValue']).optional(),
    page: z.coerce.number().int().min(1).max(10000).optional(), limit: z.coerce.number().int().min(1).max(200).optional(),
  }),
  // Stock timeline across products (product-detail.js).
  timeline: z.object({
    q: optStr(100), productId: optId,
    kind: z.enum(['opening', 'purchase', 'sale', 'sale_return', 'purchase_return', 'job_issue', 'job_return', 'adjustment', 'transfer']).optional(),
    page: z.coerce.number().int().min(1).max(10000).optional(), limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
  detail: z.object({ moves: z.coerce.number().int().min(1).max(500).optional() }),
  facets: z.object({ active: z.enum(['true', 'false']).optional() }),
  adjust: z.object({
    productId: id, mode: z.enum(['add', 'remove', 'set']), qty: z.coerce.number().min(0).max(1e7), reason: str(300).min(2, 'Give a reason'),
    unitCost: rupees.optional(),
  }),
  bulk: z.object({ reason: str(300).min(2, 'Give a reason'), items: z.array(z.object({ productId: id, stock: z.coerce.number().min(0).max(1e7) })).min(1).max(500) }),
};

export const profile = z.object({ openingBalance: signedRupees.optional(), creditLimit: rupees.optional(), creditPeriod: z.enum(['total', 'monthly']).optional(), creditDays: creditDaysField.optional(), blockOverdue: z.boolean().nullable().optional(), reason: z.string().trim().max(300).optional() });
/** One payment spread over several open invoices (or bills): the ones chosen in order, else oldest due first; the rest stays on account. */
export const spread = z.object({ amount: positiveRupees, mode: z.enum(MODES).optional(), reference: optStr(120), date: date.optional(), accountId: optId, note: optStr(500), docIds: z.array(id).max(100).optional(), proofFileIds });
export const credit = {
  check: z.object({ customerId: id, amount: z.coerce.number().min(0).max(1e10).optional() }),
  request: z.object({ customerId: id, amount: rupees.optional(), note: optStr(500) }),
  decide: z.object({ approve: z.boolean(), note: optStr(500) }),
  list: z.object({ status: z.enum(['pending', 'approved', 'rejected', 'used']).optional() }),
};

const bank = z.object({ label: optStr(60), holder: optStr(120), bankName: optStr(80), accountNo: optStr(34), ifsc: optStr(11), branch: optStr(120) });
export const settings = z.object({
  banks: z.array(bank).max(5).optional(),
  upiId: z.string().trim().regex(/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/, 'Enter a UPI ID like name@bank').optional().or(z.literal('')),
  upiName: optStr(80).or(z.literal('')),
  terms: z.partialRecord(z.enum(['invoice', 'quotation', 'proforma', 'challan', 'credit_note', 'purchase']), z.string().max(4000)).optional(),
  logoId: optId, signatureId: optId, sealId: optId, signName: optStr(80).or(z.literal('')),
  template: z.enum(TEMPLATES).optional(),
  jurisdiction: optStr(60).or(z.literal('')),
  // The Declaration on quotations and proformas, as typed ('' clears it: the standard sentence is printed again).
  declaration: str(1000).optional().describe('The Declaration printed on quotations and proformas, printed as typed. Empty clears it and the standard sentence is printed again.'),
  // The company's usual "Terms of Delivery" of the tax invoice: a new invoice starts with it (which the person can change on that invoice). '' clears it.
  termsOfDelivery: str(500).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1f6f5c').optional(),
  allowNegativeStock: z.boolean().optional(),
  credit: z.object({ enforceLimit: z.boolean().optional(), blockOverdue: z.boolean().optional(), defaultDays: creditDaysField.optional(), graceDays: z.coerce.number().int().min(0).max(90).optional() }).optional(),
  // The limit a vendor with none of its own starts with, in rupees (0: no limit).
  vendorCredit: z.object({ defaultLimit: rupees.optional() }).optional(),
});

export const csvBody = z.object({
  csv: z.string().min(1, 'The file is empty').max(900_000, 'The file is too large (max ~5,000 rows)'),
  // field → the file's column heading to read it from ('' = this file does not have it)
  mapping: z.record(z.string().regex(/^[a-zA-Z]{1,40}$/), z.string().max(120)).optional(),
  update: z.boolean().optional(), // update records that already exist instead of skipping them
});
export const reportQuery = z.object({ from: ymd.optional(), to: ymd.optional(), format: z.enum(['json', 'csv']).optional() });
export const pdfQuery = z.object({ template: z.enum(TEMPLATES).optional() });
export const insightsQuery = z.object({ from: ymd.optional(), to: ymd.optional() });

import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { CASE_STATUSES, ISSUE_REASONS, MATERIAL_AT, TRANSPORT_LEGS, WORK_STATUSES } from './model.js';
import { gstinProblem, INDIAN_STATES } from './gstin.js';

const { id, optId, str, optStr, ymd, rupees, optPhone, optEmail } = fields;
const qty = z.coerce.number().positive('Quantity must be more than zero').max(100000);
const qty0 = z.coerce.number().min(0).max(100000);
const positive = rupees.refine((v) => v > 0, 'Amount must be greater than zero');
const MODES = ['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other'];
const geo = { lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), accuracy: z.coerce.number().min(0).max(100000).optional() };
const optYmd = ymd.optional().or(z.literal('').transform(() => undefined));

export const job = {
  start: z.object({ lat: geo.lat.optional(), lng: geo.lng.optional(), accuracy: geo.accuracy, note: optStr(300) }).refine((v) => (v.lat == null) === (v.lng == null), { message: 'Send both latitude and longitude', path: ['lat'] }),
  location: z.object(geo),
  photos: z.object({ fileIds: z.array(id).min(1).max(10), stage: z.enum(['before', 'after', 'report']) }),
  // Extra work at the site: what to do, with a charge if there is one (0 or empty = no charge).
  extra: z.object({ label: str(160).min(1, 'Describe the extra work'), amount: rupees.optional() }),
  discountRequest: z.object({ amount: positive, reason: str(500).min(3, 'Give a reason for the discount') }),
  discountDecision: z.object({ approve: z.boolean(), amount: rupees.optional(), note: optStr(500) }),
  signature: z.object({ fileId: id, name: str(100).min(1, 'Name of the person signing'), who: z.enum(['customer', 'engineer']).default('customer') }),
  done: z.object({ resolution: str(4000).min(3, 'Describe the work done'), billing: z.enum(['site', 'office']).optional() }),
  pending: z.object({ reason: str(500).min(3, 'Give a reason') }),
  // proofFileIds: a screenshot or receipt photo of the payment (modules/payproof).
  settle: z.object({ amount: positive, mode: z.enum(MODES), reference: optStr(120), note: optStr(300), accountId: optId, proofFileIds: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(5).optional() }),
  review: z.object({ rating: z.coerce.number().int().min(1).max(5), engineerRating: z.coerce.number().int().min(1).max(5).optional(), comment: optStr(1000) }),
  reviewApprove: z.object({ approve: z.boolean() }),
  reallocate: z.object({
    technicianId: id, helperId: optId, note: optStr(300), confirmBusy: z.boolean().optional(),
    items: z.array(z.object({ productId: id, qty })).max(30).optional(),
  }).refine((v) => !v.helperId || v.helperId !== v.technicianId, { message: 'Helper must be a different person', path: ['helperId'] }),
  customer: z.object({ name: str(140).min(1, 'Name is required'), phone: optPhone }),
  voice: z.object({ fileId: id, seconds: z.coerce.number().min(0).max(300, 'A voice message can be up to 5 minutes').optional() }),
  workbill: z.object({ gst: z.boolean().default(true), notes: optStr(2000) }),
  quote: z.object({
    lines: z.array(z.object({
      label: str(200).min(1, 'Describe each line'),
      qty: z.coerce.number().positive('Quantity must be more than zero').max(100000),
      unit: optStr(20),
      rate: rupees,
      productId: optId.transform((v) => v || undefined),
      gstRate: z.coerce.number().refine((v) => [0, 5, 12, 18, 28].includes(v), 'GST must be 0, 5, 12, 18 or 28%').optional(),
    })).min(1, 'Add at least one line').max(60, 'A bill can have up to 60 lines'),
    notes: optStr(1000),
  }),
  jobs: z.object({ tab: z.enum(['today', 'upcoming', 'open', 'new', 'in_progress', 'pending', 'awaiting', 'done']).optional(), role: z.enum(['all', 'tech', 'helper']).optional(), q: optStr(100) }),
};

export const material = {
  request: z.object({
    items: z.array(z.object({ productId: optId, name: optStr(160), qty, bought: z.boolean().optional(), note: optStr(300) })
      .refine((v) => v.productId || v.name, { message: 'Pick a product or type a name', path: ['name'] })).min(1).max(30),
  }),
  issue: z.object({ items: z.array(z.object({ productId: id, qty, rate: rupees.optional(), chargeable: z.boolean().optional() })).min(1).max(30) }),
  approve: z.object({ productId: optId, qty: qty.optional(), rate: rupees.optional(), chargeable: z.boolean().optional(), note: optStr(300) }),
  reject: z.object({ note: optStr(300) }),
  usage: z.object({ items: z.array(z.object({ id, used: qty0 })).min(1).max(60) }),
  price: z.object({ rate: rupees.optional(), chargeable: z.boolean().optional() }),
  returns: z.object({ items: z.array(z.object({ id, qty })).min(1).max(60), note: optStr(300) }),
  products: z.object({ q: optStr(100), all: z.enum(['true', 'false']).optional() }),
};

export const issue = {
  list: z.object({ status: z.enum(['open', 'closed']).optional(), q: optStr(100) }),
  reason: z.object({ kind: z.enum(ISSUE_REASONS), note: str(500).min(3, 'Explain what happened') }),
  receive: z.object({ qty, note: optStr(300) }),
  decide: z.object({
    action: z.enum(['write_off', 'deduct']),
    deductions: z.array(z.object({ userId: id, amount: positive })).max(5).optional(),
    note: optStr(500),
  }).refine((v) => v.action !== 'deduct' || v.deductions?.length, { message: 'Add at least one salary deduction', path: ['deductions'] }),
};

const caseBase = {
  branchId: optId,
  kind: z.enum(['Warranty', 'Repair']).optional(),
  item: str(160).min(1, 'What product is it?'),
  brand: optStr(80), model: optStr(80), serial: optStr(80),
  qty: z.coerce.number().int().min(1).max(1000).optional(),
  problem: optStr(2000), customerNote: optStr(500), accessories: optStr(300), purchaseDate: optYmd, receivedOn: optYmd,
  handling: z.enum(['undecided', 'onsite', 'offsite']).optional(),
  engineerId: optId, workStatus: z.enum(WORK_STATUSES).optional(), partnerId: optId, docketNo: optStr(80), expectedBackOn: optYmd,
  chargeType: z.enum(['free', 'paid']).optional(), customerCharge: rupees.optional(), partnerCharge: rupees.optional(),
};
/** Optional GSTIN: format, GST state code and check digit. */
const gstin = z.string().trim().toUpperCase().superRefine((v, c) => { const p = gstinProblem(v); if (p) c.addIssue({ code: 'custom', message: p }); })
  .optional().or(z.literal('').transform(() => undefined));
const partnerBase = {
  name: str(140).min(1, 'Name is required'), company: optStr(140), phone: optPhone, email: optEmail, address: optStr(500),
  city: optStr(80), state: z.enum(INDIAN_STATES).optional().or(z.literal('').transform(() => undefined)),
  pincode: z.string().trim().regex(/^[1-9][0-9]{5}$/, 'Enter a 6-digit pincode').optional().or(z.literal('').transform(() => undefined)),
  gstin, legalName: optStr(160), openingBalance: rupees.optional(),
  handles: optStr(300), turnaroundDays: z.coerce.number().int().min(1).max(365).optional().or(z.literal('').transform(() => undefined)), notes: optStr(2000),
};
/** `moveStatus`: also move the case (Sent to vendor → With vendor, Back from vendor, Sent to customer → Delivered) when the flow allows it. */
const transport = {
  leg: z.enum(TRANSPORT_LEGS), date: ymd, mode: z.enum(['courier', 'hand']).optional(), courier: optStr(80), docket: optStr(80), person: optStr(80),
  vehicle: optStr(30), note: optStr(300), photoId: optId, moveStatus: z.boolean().optional(),
};
export const warranty = {
  list: z.object({
    tab: z.enum(['open', 'overdue', 'ready', 'closed', 'all', ...CASE_STATUSES]).optional(), q: optStr(100), partnerId: id.optional(), handling: z.enum(['undecided', 'onsite', 'offsite']).optional(),
    kind: z.enum(['Warranty', 'Repair']).optional(), engineerId: id.optional(), from: optYmd, to: optYmd,
    // A movement recorded on the case, or "none" for cases with no transport entry yet.
    leg: z.enum([...TRANSPORT_LEGS, 'none']).optional(),
    serviceId: id.optional(), sort: z.enum(['updated', 'newest', 'oldest', 'caseNo']).optional(), page: z.coerce.number().optional(), limit: z.coerce.number().optional(),
  }),
  create: z.object({ ...caseBase, customerId: id, serviceId: optId, photoIds: z.array(id).max(8).optional(), voiceIds: z.array(id).max(5).optional(), giveNow: z.boolean().optional(), sentOn: optYmd })
    .refine((v) => !v.giveNow || v.partnerId, { message: 'Choose the W&S vendor to give it to', path: ['partnerId'] }),
  update: z.object(caseBase).partial(),
  status: z.object({ status: z.enum(CASE_STATUSES), note: optStr(500), date: optYmd, materialAt: z.enum(MATERIAL_AT).optional(), confirmDue: z.boolean().optional() }),
  note: z.object({ text: str(1000).min(1) }),
  transport: z.object(transport),
  photos: z.object({ fileIds: z.array(id).min(1).max(8) }),
  voice: z.object({ fileIds: z.array(id).min(1).max(5) }),
  gstin: z.object({ gstin: z.string().trim().toUpperCase().max(15) }),
  customerPayment: z.object({ amount: positive, mode: z.enum(MODES), reference: optStr(120), receivedAt: z.coerce.date().optional(), accountId: optId }),
  partnerPayment: z.object({ amount: positive, mode: z.enum(MODES).optional(), reference: optStr(120), paidOn: ymd, note: optStr(300), caseId: optId, accountId: optId }),
  partner: { create: z.object(partnerBase), update: z.object({ ...partnerBase, active: z.boolean() }).partial() },
};

/** Google review link: an https URL (any host, so short links like g.page work). Empty clears it. */
const reviewUrl = z.string().trim().max(500).refine((v) => {
  if (!v) return true;
  try { const u = new URL(v); return u.protocol === 'https:' && Boolean(u.hostname.includes('.')); } catch { return false; }
}, 'Enter a full link that starts with https://').optional();
/** Service report settings for "All branches" or one branch. `waNumberId`: a keyword or a WhatsApp number id. */
const reportFor = (keywords) => z.object({
  waNumberId: z.union([z.enum(keywords), z.string().regex(/^[a-f0-9]{24}$/, 'Unknown WhatsApp number')]).optional(),
  complaintPhone: optPhone,
  reviewUrl,
  message: optStr(500),
});

export const ops = {
  settings: z.object({
    jobTypes: z.array(str(60).min(1)).max(60).optional(),
    productIds: z.array(id).max(100).optional(),
    overdueDays: z.coerce.number().int().min(1).max(180).optional(),
  }),
  // Profile → Issue types / Job types: add one choice, or (admins) remove one. Length per list is checked in the service.
  typeKind: z.object({ kind: z.enum(['issue', 'job']) }),
  typeName: z.object({ name: str(100).min(1) }),
  crew: z.object({ month: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM').optional() }),
  report: z.object({
    all: reportFor(['auto']),
    branches: z.record(z.string().regex(/^[a-f0-9]{24}$/, 'Unknown branch'), reportFor(['inherit', 'auto'])).optional(),
  }),
  confirm: z.object({ ids: z.array(id).min(1).max(200) }),
};

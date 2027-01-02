import { z } from 'zod';
import { isMapsLink } from '../utils/maps.js';
import { barcodeProblem, normalBarcode } from '../utils/barcode.js';
import { POLICIES as TWO_FACTOR } from '../services/twofactor.policy.js';
import { PIN_RE, PAN_RE, CIN_RE, UDYAM_RE, IDENTITY_MESSAGES, panDisagreement, panDisagreementMessage } from '../utils/identity-patterns.js';
import { LEAD_STAGES, LEAD_PRIORITIES, SERVICE_STATUSES, DOC_TYPES, ALL_PERMISSIONS } from '../config/permissions.js';

const id = z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid id');
const optId = id.nullish().or(z.literal('').transform(() => null));
const str = (max = 200) => z.string().trim().max(max);
const optStr = (max = 200) => str(max).optional().or(z.literal('').transform(() => undefined));
const email = z.string().trim().toLowerCase().email('Enter a valid email').max(160);
const optEmail = email.optional().or(z.literal('').transform(() => undefined));
const phone = z.string().trim().regex(/^\+?[0-9\s-]{6,20}$/, 'Enter a valid phone number');
const optPhone = phone.optional().or(z.literal('').transform(() => undefined));
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** Is `s` ("2028-02-29") a day on the calendar: month 1 to 12 and a day that month has (29 February only in a leap year)? */
export function isRealDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return day <= (month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1]);
}
/**
 * A day as YYYY-MM-DD, kept as that text. A day that is not on the calendar (2027-02-30, 2027-13-45) is
 * refused with 'Enter a real date', not left to roll over to 2 March or to reach the database as an Invalid
 * Date; each failure is told once (`shape` is told for text that is not written as YYYY-MM-DD, and then
 * nothing more is checked).
 */
const day = (shape = 'Use YYYY-MM-DD') => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { message: shape, abort: true }).refine(isRealDay, { message: 'Enter a real date', abort: true });
const ymd = day();
/** A month as YYYY-MM (01 to 12). */
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
/**
 * A moment (an ISO day or date-time as text, or a timestamp) kept as a Date, like z.coerce.date(). Text that
 * begins with a day that is not on the calendar is refused with 'Enter a real date': the Date parser would
 * move 2027-02-30 to 2 March without a word.
 */
const when = z.preprocess((v, ctx) => {
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|[T\s])/.test(v) && !isRealDay(v.slice(0, 10))) {
    ctx.addIssue({ code: 'custom', message: 'Enter a real date' });
    return z.NEVER;
  }
  return v;
}, z.coerce.date());
/** `schema`, or '' (what a cleared field sends) turned into `to`; a value that fails says why instead of 'Invalid input'. */
const orBlank = (schema, to) => z.union([schema, z.literal('').transform(() => to)], { error: (iss) => (iss.code === 'invalid_union' ? iss.errors?.[0]?.[0]?.message : undefined) });
/** Date of birth: not in the future, '' or null clears it. */
const dob = orBlank(ymd.refine((d) => d >= '1900-01-01' && d <= new Date().toISOString().slice(0, 10), 'Enter a real date of birth, not in the future').nullable(), null);
const password = z.string().min(8, 'At least 8 characters').max(128)
  .regex(/[A-Za-z]/, 'Include a letter').regex(/[0-9]/, 'Include a number');
/** Rupee amount from the client → integer paise. */
const rupees = z.coerce.number().min(0).max(1e10).transform((v) => Math.round(v * 100));
const tags = z.array(str(40)).max(30).optional();
const custom = z.record(z.string().max(60), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).optional();

/** Shared field schemas for feature modules (src/modules/*). */
export const fields = { id, optId, str, optStr, email, optEmail, phone, optPhone, ymd, day, month, when, password, rupees, tags };

export const auth = {
  register: z.object({ organization: str(120).min(2), name: str(100).min(2), email, password, phone: optPhone }),
  login: z.object({ email, password: z.string().min(1).max(128) }),
  forgot: z.object({ email }),
  reset: z.object({ token: z.string().min(10).max(200), password }),
  verify: z.object({ token: z.string().min(10).max(200) }),
  changePassword: z.object({ current: z.string().min(1), next: password }),
  // A 6-digit authenticator code, or a recovery code (XXXX-XXXX).
  code: z.object({ code: z.string().trim().min(6).max(20) }),
  loginCode: z.object({ challenge: z.string().min(10).max(200), code: z.string().trim().min(6).max(20) }),
  disableTwoFactor: z.object({ password: z.string().min(1).max(128), code: z.string().trim().min(6).max(20) }),
};

export const user = {
  create: z.object({ name: str(100).min(2), email, phone: optPhone, dob: dob.optional(), roleId: id, managerId: optId, branchId: optId, title: optStr(80), password: password.optional() }),
  update: z.object({ name: str(100).min(2).optional(), phone: optPhone, dob: dob.optional(), roleId: id.optional(), managerId: optId, branchId: optId, title: optStr(80), status: z.enum(['active', 'disabled']).optional() }),
  me: z.object({
    name: str(100).min(2).optional(),
    phone: phone.optional().or(z.literal('').transform(() => null)), // '' clears it
    title: optStr(80),
    // Changing the sign-in email needs the current password; the new address must be verified again.
    email: email.optional(),
    currentPassword: z.string().max(128).optional(),
    prefs: z.object({ theme: z.enum(['light', 'dark', 'system']).optional(), language: z.enum(['en', 'ta', 'hi']).optional(), notifySound: z.boolean().optional() }).optional(),
  }),
};

const permList = z.array(z.enum(ALL_PERMISSIONS)).max(ALL_PERMISSIONS.length);
const scope = z.enum(['all', 'branch', 'team', 'own']);
const roleKey = z.string().regex(/^[a-z_]{2,40}$/, 'Pick a role');
export const role = {
  upsert: z.object({ name: str(60).min(2), scope, permissions: permList }),
  create: z.object({ name: str(60).min(2, 'Give the role a name'), scope: scope.optional(), worksLike: roleKey.optional(), permissions: permList.optional() }),
  update: z.object({ name: str(60).min(2), scope, permissions: permList, applyToExisting: z.boolean().optional() }),
  // Roles & features dialog: everything saved at once (see services/roles.service.js saveRoles).
  bulk: z.object({
    applyToExisting: z.boolean().default(false),
    roles: z.array(z.object({ id, name: str(60).min(2).optional(), scope: scope.optional(), worksLike: roleKey.optional(), permissions: permList.optional(), reset: z.boolean().optional() })).max(100).default([]),
    create: z.array(z.object({ name: str(60).min(2, 'Give the role a name'), worksLike: roleKey, permissions: permList.optional() })).max(20).default([]),
    remove: z.array(id).max(50).default([]),
  }),
  memberFeatures: z.union([z.object({ reset: z.literal(true) }), z.object({ permissions: permList, reset: z.literal(false).optional() })]),
};

const leadBase = {
  branchId: optId,
  title: z.enum(['', 'Mr.', 'Ms.', 'Mrs.', 'Miss', 'Dr.', 'M/s.']).optional(),
  firstName: str(80).min(1, 'First name is required'),
  lastName: optStr(80),
  company: optStr(140),
  email: optEmail,
  phone: optPhone,
  whatsapp: optPhone,
  location: optStr(200),
  source: optStr(60),
  industry: optStr(80),
  interest: optStr(140),
  value: rupees.optional(),
  priority: z.enum(LEAD_PRIORITIES).optional(),
  stage: z.enum(LEAD_STAGES).optional(),
  followUp: orBlank(ymd.optional(), null).nullable(),
  assigneeId: optId,
  tags,
  custom,
  lostReason: optStr(300),
};
export const lead = {
  create: z.object({ ...leadBase, note: optStr(5000), allowDuplicate: z.boolean().optional() }),
  update: z.object(leadBase).partial(),
  stage: z.object({ stage: z.enum(LEAD_STAGES), note: optStr(500), lostReason: optStr(300) }),
  note: z.object({ text: str(5000).min(1) }),
  site: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180), accuracy: z.coerce.number().min(0).max(100000).optional() }),
  bulk: z.object({ ids: z.array(id).min(1).max(500), action: z.enum(['assign', 'stage', 'delete']), assigneeId: optId, stage: z.enum(LEAD_STAGES).optional() }),
  convert: z.object({ customerId: optId, createService: z.boolean().optional(), issueType: optStr(100) }),
  list: z.object({
    q: optStr(100), stage: z.enum(LEAD_STAGES).optional(), priority: z.enum(LEAD_PRIORITIES).optional(),
    assigneeId: id.optional(), source: optStr(60), due: z.enum(['today', 'overdue', 'due']).optional(),
    from: ymd.optional(), to: ymd.optional(), // created between these IST days (inclusive)
    page: z.coerce.number().optional(), limit: z.coerce.number().optional(), sort: optStr(60), view: z.enum(['list', 'board']).optional(),
  }),
};

/** A GSTIN (upper-cased): 15 characters, the first two the state code. */
const gstinText = z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{10}[0-9A-Z]{3}$/, 'Enter a valid 15-character GSTIN');
const customerBase = {
  branchId: optId,
  name: str(140).min(1, 'Name is required'), company: optStr(140), email: optEmail, phone: optPhone, whatsapp: optPhone,
  gstin: gstinText.optional().or(z.literal('').transform(() => undefined)),
  address: optStr(500), shippingAddress: optStr(500), city: optStr(80), state: optStr(80), tags, custom, ownerId: optId,
  pincode: z.string().trim().regex(/^[0-9]{6}$/, 'Pincode must be 6 digits').optional().or(z.literal('').transform(() => undefined)),
};
export const customer = {
  create: z.object(customerBase),
  update: z.object(customerBase).partial(),
  merge: z.object({ sourceId: id }),
  gstin: z.object({ gstin: z.string().trim().toUpperCase().max(15) }),
};

export const service = {
  create: z.object({
    kind: z.enum(['Service', 'Job']).optional(), customerId: optId,
    customer: z.object(customerBase).optional(), // create customer inline
    issueType: optStr(300), product: optStr(200), description: optStr(4000), priority: z.enum(['Low', 'Normal', 'High', 'Urgent']).optional(),
    technicianId: optId, helperId: optId, scheduledAt: when.optional(), address: optStr(500), charges: rupees.optional(), branchId: optId,
    visitMode: z.enum(['onsite', 'carry_in', 'remote']).optional(),
    mapUrl: z.string().trim().max(500).refine(isMapsLink, 'Paste a Google Maps link (https://maps.google.com/… or https://maps.app.goo.gl/…)').optional().or(z.literal('').transform(() => undefined)),
  }).refine((v) => v.customerId || v.customer, { message: 'Choose or create a customer', path: ['customerId'] }),
  update: z.object({
    issueType: optStr(300), product: z.string().trim().max(200).optional(), description: optStr(4000), priority: z.enum(['Low', 'Normal', 'High', 'Urgent']).optional(),
    scheduledAt: when.optional().nullable(), address: optStr(500), charges: rupees.optional(), discount: rupees.optional(), resolution: optStr(4000), branchId: optId,
    visitMode: z.enum(['onsite', 'carry_in', 'remote']).optional(),
  }),
  assign: z.object({ technicianId: optId, helperId: optId }),
  status: z.object({ status: z.enum(SERVICE_STATUSES), note: optStr(500), resolution: optStr(4000), cancelReason: optStr(300) }),
  note: z.object({ text: str(5000).min(1) }),
};

const productBase = {
  name: str(160).min(1), sku: optStr(60), hsn: optStr(12), category: optStr(80), unit: optStr(12), price: rupees,
  gstRate: z.coerce.number().refine((v) => [0, 0.25, 3, 5, 12, 18, 28].includes(v), 'Invalid GST rate').optional(), active: z.boolean().optional(),
  brand: optStr(80), description: optStr(4000), purchasePrice: rupees.optional(), trackStock: z.boolean().optional(),
  lowStockAt: z.coerce.number().min(0).max(1e7).optional(), photoId: optId,
  // Reordering (modules/procure): how much to ask for when it runs low, and from whom.
  reorderQty: z.coerce.number().min(0).max(1e7).optional(), vendorId: optId.nullable(),
  // kind 'service' never tracks stock. priceInclGst / purchaseInclGst: the price above was typed with GST
  // (the server keeps it as typed and stores the price without GST).
  kind: z.enum(['product', 'service']).optional(), priceInclGst: z.boolean().optional(), purchaseInclGst: z.boolean().optional(),
  // Specifications (Resolution: 4 MP), the whole list each time; ':' in a name and ';' anywhere would break
  // the CSV column "Resolution: 4 MP; Lens: 2.8 mm".
  // The catalogue page: '' empties a text, and a list is the whole list each time.
  series: z.string().trim().max(80).optional(), sellingPoints: z.string().trim().max(2000).optional(),
  photoIds: z.array(id).max(7, 'Up to 8 pictures').optional(),
  manuals: z.array(z.object({ fileId: id, name: str(160).default('') })).max(10, 'Up to 10 manuals').optional(),
  installDocs: z.array(z.object({ fileId: id, name: str(160).default('') })).max(10, 'Up to 10 installation documents').optional(),
  accessoryIds: z.array(id).max(20, 'Up to 20 accessories').optional(),
  specs: z.array(z.object({
    group: str(60).optional(),
    name: str(60).min(1, 'Give each specification a name').refine((v) => !/[:;]/.test(v), 'A specification name cannot have : or ;'),
    value: str(200).refine((v) => !v.includes(';'), 'Use a comma, not ;, in a specification').default(''),
  })).max(30, 'Up to 30 specifications').refine((l) => new Set(l.map((x) => x.name.toLowerCase())).size === l.length, 'Each specification name only once').optional(),
  // One barcode (utils/barcode.js): EAN-13 / UPC-A / EAN-8 / UPC-E with its check digit, or Code 128 text.
  // It is checked in the one form it is kept in (normalBarcode: "8 901234 567890" is 8901234567890) but
  // passed on as typed: the save (billing.service.js) keeps it in that form and says what that did to it.
  // '' or null clears it.
  barcode: z.string().transform((v) => v.trim() || null)
    .superRefine((v, c) => { const why = v ? barcodeProblem(normalBarcode(v)) : ''; if (why) c.addIssue({ code: 'custom', message: why }); })
    .nullable().optional(),
};
export const product = {
  // openingStock: initial quantity for a stock-tracked product (logged as an 'opening' stock move).
  create: z.object({ ...productBase, openingStock: z.coerce.number().min(0).max(1e7).optional() }),
  update: z.object(productBase).partial(),
  // GET /products/barcode?code=: the product a scanned code belongs to.
  barcode: z.object({ code: z.string().trim().min(1, 'Scan or type a barcode').max(60) }),
};

/**
 * "Dispatch and reference details" (the boxes of the tax invoice's details grid; modules/billing-plus/dispatch.js). Every box is optional;
 * '' is kept (on an update it empties the box), a date is a real day as yyyy-mm-dd. Only invoices, challans and credit notes keep it.
 */
const dispatchText = (max = 120) => str(max).optional();
const dispatchDay = orBlank(ymd, '').optional();
const dispatch = z.object({
  deliveryNote: dispatchText(), deliveryNoteDate: dispatchDay, paymentTerms: dispatchText(), referenceDate: dispatchDay, otherReferences: dispatchText(),
  buyerOrderNo: dispatchText(), buyerOrderDate: dispatchDay, dispatchDocNo: dispatchText(), dispatchedThrough: dispatchText(), destination: dispatchText(),
  termsOfDelivery: dispatchText(500),
});
const line = z.object({
  productId: optId, name: str(200).min(1), description: optStr(2000), hsn: optStr(12), qty: z.coerce.number().positive().max(1e6), unit: optStr(12),
  unitPrice: rupees, discountPct: z.coerce.number().min(0).max(100).optional(), gstRate: z.coerce.number().min(0).max(28),
});
export const billing = {
  create: z.object({
    type: z.enum(DOC_TYPES), customerId: id, date: when.optional(), dueDate: when.optional().nullable(), validUntil: when.optional().nullable(),
    serviceId: optId, leadId: optId, items: z.array(line).min(1).max(200), extraDiscount: rupees.optional(), notes: optStr(2000), terms: optStr(4000), interState: z.boolean().optional(),
    // Challans / credit notes: issue immediately (stock moves) instead of saving a draft.
    issue: z.boolean().optional(),
    // 'none' = this document does not move stock (price-only credit note, goods already issued elsewhere).
    stockMode: z.enum(['auto', 'none']).optional(),
    // Credit note: the invoice it is raised against.
    againstDocId: optId,
    // 'bos' = bill of supply (no GST, own number series). Fixed once created; a credit note
    // against an invoice always follows the invoice.
    taxMode: z.enum(['gst', 'bos']).optional(),
    reference: optStr(120), // PO number, sales person…
    // Invoices, challans, credit notes: the boxes of the tax invoice's details grid (delivery note, buyer's order, transport, terms of
    // delivery...). On an update a box that is named is set (or emptied), one that is not named stays; null empties them all.
    dispatch: dispatch.nullable().optional(),
    // Other charges (delivery, packing…) in rupees; null removes them.
    otherCharges: z.object({ label: optStr(60), amount: rupees }).nullable().optional(),
    roundOff: z.boolean().optional(), // round the total to the rupee (default on)
    bankAccountId: optId, // bank account printed on the document; null = none; omitted = default bank account
    showSeal: z.boolean().optional(), // print the round seal and signature (default on)
    // 'draft' keeps (or saves) a Draft; 'final' gives the type's saved status: quotation and
    // proforma Sent, invoice Unpaid, challan and credit note Issued. Omitted = as before.
    saveAs: z.enum(['draft', 'final']).optional(),
  }),
  nextNumber: z.object({ type: z.enum(DOC_TYPES), taxMode: z.enum(['gst', 'bos']).optional(), date: ymd.optional() }),
  status: z.object({ status: z.enum(['Sent', 'Issued', 'Approved', 'Rejected', 'Cancelled']) }),
  delivery: z.object({
    vehicle: optStr(40), driver: optStr(80), driverPhone: optPhone, deliveredTo: optStr(120), deliveredAt: when.optional().nullable(), note: optStr(500),
    photoIds: z.array(id).max(6).optional(), signatureId: optId,
  }),
  convert: z.object({ to: z.enum(['invoice', 'proforma', 'challan']) }),
};
billing.update = billing.create.omit({ type: true, againstDocId: true, issue: true, taxMode: true }).partial();

export const payment = {
  create: z.object({
    customerId: optId, docId: optId, serviceId: optId, amount: rupees.refine((v) => v > 0, 'Amount must be greater than zero'),
    mode: z.enum(['Cash', 'UPI', 'Card', 'Bank transfer', 'Cheque', 'Other']).optional(), reference: optStr(120), receivedAt: when.optional(), note: optStr(500),
    accountId: optId, // cash / bank account the money went into (default: by mode)
    proofFileIds: z.array(id).max(5).optional(), // proof of payment (modules/payproof)
  }).refine((v) => v.customerId || v.docId || v.serviceId, { message: 'Link the payment to a customer, document or service', path: ['customerId'] }),
};

export const task = {
  create: z.object({
    title: str(300).min(1, 'Title is required'), description: optStr(4000), date: ymd, time: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    priority: z.enum(['Low', 'Normal', 'High']).optional(), type: z.enum(['Task', 'Call', 'Meeting', 'Follow-up']).optional(), assigneeId: optId,
    recurrence: z.enum(['none', 'daily', 'weekly', 'monthly']).optional(),
    related: z.object({ kind: z.enum(['lead', 'customer', 'service']), id }).optional().nullable(),
    // Voice message (Record & schedule): an uploaded recording, purpose task.voice.
    voiceFileId: optId, voiceSeconds: z.coerce.number().int().min(0).max(600).optional(),
    // Work structure (modules/work): a sub-task's parent, the to-dos this one waits for, the proof asked for.
    parentId: optId, blockedBy: z.array(id).max(10).optional(),
    proofNeed: z.enum(['invoice', 'payment', 'dispatch', 'photo', 'document', 'customer_reply']).optional().nullable(),
  }),
};
task.update = task.create.omit({ parentId: true }).partial().extend({
  done: z.boolean().optional(),
  // Proof given when marking it done (see modules/work proof rules).
  proof: z.object({ docId: optId, fileIds: z.array(id).max(5).optional(), note: optStr(1000) }).optional(),
});

/**
 * A company detail that can be CLEARED: its text, or '' (spaces only too) to blank it. A field that is left out is not touched. The
 * Settings screen sends every field it shows, so an empty box means "blank it"; a value that fails says why, not 'Invalid input'.
 */
const clearable = (schema) => z.preprocess((v) => (typeof v === 'string' && !v.trim() ? '' : v), orBlank(schema, '')).optional();
/** The company's own e-mail, kept as typed (a login's or a customer's e-mail is lower-cased; this one is printed on documents). */
const orgEmail = z.string().trim().email('Enter a valid email').max(160);
/** An identity number (PAN, CIN, Udyam): kept in capitals, refused with its plain message when the shape is wrong (utils/identity-patterns.js). */
const idText = (re, message) => z.string().trim().toUpperCase().regex(re, message);

export const settings = {
  org: z.object({
    name: str(120).min(2).optional(), gstin: clearable(gstinText), legalName: str(160).optional(), address: str(500).optional(), state: str(80).optional(), phone: clearable(phone), email: clearable(orgEmail),
    // Printed on a tax invoice and a ledger besides the above; every one can be cleared. The PAN is the one inside the GSTIN (checked below).
    pincode: clearable(z.string().trim().regex(PIN_RE, IDENTITY_MESSAGES.pincode)), altPhone: clearable(phone),
    pan: clearable(idText(PAN_RE, IDENTITY_MESSAGES.pan)), cin: clearable(idText(CIN_RE, IDENTITY_MESSAGES.cin)), udyam: clearable(idText(UDYAM_RE, IDENTITY_MESSAGES.udyam)),
    invoiceTerms: str(4000).optional(), leadSources: z.array(str(60).min(1)).max(50).optional(), issueTypes: z.array(str(100).min(1)).max(100).optional(),
    leadAutoAssign: z.enum(['off', 'round_robin']).optional(),
  }).superRefine((o, ctx) => {
    // A PAN and a GSTIN sent together must agree (characters 3 to 12 of the GSTIN are the PAN). One sent alone is checked against the saved one when it is saved (models/core.js).
    const part = panDisagreement(o.pan, o.gstin);
    if (part) ctx.addIssue({ code: 'custom', path: ['pan'], message: panDisagreementMessage(part) });
  }),
  security: z.object({ twoFactor: z.enum(TWO_FACTOR) }),
};

export const platform = {
  updateTenant: z.object({ status: z.enum(['active', 'suspended']).optional(), plan: z.enum(['trial', 'starter', 'growth', 'enterprise', 'free']).optional() }),
};

export const range = z.object({
  range: z.enum(['today', 'yesterday', 'week', 'month', 'quarter', 'year', 'custom']).optional(),
  from: ymd.optional(), to: ymd.optional(),
});

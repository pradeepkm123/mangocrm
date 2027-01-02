import { BillingDoc, Customer, Payment, Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { assertId } from '../../middleware/auth.js';
import { findParty, findScoped } from '../../services/helpers.js';
import { audit, diff } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { BillingProfile, Purchase, Vendor, VendorPayment, vendorStatus } from './model.js';
import { customerBalances, vendorBalances, LEDGER_PAYMENT } from './balances.js';
import { addDaysYmd, ymdBounds, ymdOf } from './util.js';
import { dayText } from '../procure/words.js';
import { TradePartner } from '../partners/model.js';
import { stateOfGstin } from '../serviceops/gstin.js';
import { noteCreditChange } from '../finance/history.js';
import { defaultVendorLimit } from './settings.js';
import { encrypt, decrypt } from '../../utils/crypto.js';
import { notifyPerm } from '../../services/notification.service.js';

// ---------------- Vendors ----------------
const STATUS_LABEL = { active: 'Active', on_hold: 'On hold', blocked: 'Blocked' };
export const maskedNo = (last4) => (last4 ? `XXXX${last4}` : '');
const BANK_FIELDS = ['holder', 'ifsc', 'bankName', 'branch', 'upiId'];
const BANK_LABEL = { holder: 'account holder', account: 'account number', ifsc: 'IFSC', bankName: 'bank', branch: 'branch', upiId: 'UPI ID', bank: 'bank details' };
/** Days before a document's expiry when it shows as expiring and the staff are told (vendor-docs.js). */
export const DOC_SOON_DAYS = 30;

/** The bank account as every screen sees it: the number masked to its last four digits. */
function bankView(b) {
  if (!b || (!b.holder && !b.last4)) return null;
  return {
    holder: b.holder || '', accountMasked: maskedNo(b.last4), last4: b.last4 || '', ifsc: b.ifsc || '', bankName: b.bankName || '', branch: b.branch || '',
    upiId: b.upiId || '', changedAt: b.changedAt || null, changedByName: b.changedByName || '',
  };
}

/** How a vendor's documents stand on a day: how many, how many expired, how many expire within 30 days. */
export function docsSummary(docs = [], now = new Date()) {
  const today = ymdOf(now);
  const soon = addDaysYmd(today, DOC_SOON_DAYS);
  return {
    count: docs.length,
    expired: docs.filter((d) => d.expiresOn && d.expiresOn < today).length,
    expiring: docs.filter((d) => d.expiresOn && d.expiresOn >= today && d.expiresOn <= soon).length,
  };
}

/** What a screen gets of a vendor: its status, the bank account masked, and how its documents stand (listed by vendor-docs.js). */
export function vendorView(v) {
  const j = typeof v.toJSON === 'function' ? v.toJSON() : { ...v };
  const status = vendorStatus(v);
  delete j.documents;
  return {
    ...j,
    status,
    statusReason: status === 'active' ? '' : j.statusReason || '',
    brands: j.brands || [],
    bank: bankView(j.bank),
    docs: docsSummary(v.documents || []),
  };
}

/** The PAN is characters 3 to 12 of the GSTIN: when both are given and disagree, the GSTIN's PAN part ('' when they agree). */
export function panMismatch(pan, gstin) {
  if (!pan || !gstin) return '';
  const ofGstin = gstin.slice(2, 12);
  return ofGstin === pan ? '' : ofGstin;
}

function checkPan(pan, gstin) {
  const ofGstin = panMismatch(pan, gstin);
  if (ofGstin) {
    throw new ApiError(422, 'VALIDATION_ERROR', `The PAN does not match the GSTIN: characters 3 to 12 of ${gstin} are ${ofGstin}`, { fieldErrors: { pan: `Does not match the GSTIN (its PAN part is ${ofGstin})` } });
  }
}

/** A GSTIN saved with no state: the state its first two digits name (a state that is typed or already saved is never changed). */
function stateFromGstin(rest, savedState) {
  const state = rest.gstin && !('state' in rest ? rest.state : savedState) && stateOfGstin(rest.gstin);
  if (state) rest.state = state;
}

/** The brands the company's products carry (spelt as they are), for the vendor form's suggestions. */
export async function productBrands(ctx) {
  const all = await Product.distinct('brand', { tenantId: ctx.tenantId, deletedAt: null, brand: { $nin: [null, ''] } });
  const seen = new Map();
  for (const b of all) {
    const t = String(b).trim();
    if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** A vendor's brands spelt as the products spell them (matched without case), each once. */
async function normalBrands(ctx, list) {
  const known = new Map((await productBrands(ctx)).map((b) => [b.toLowerCase(), b]));
  const out = new Map();
  for (const raw of list) {
    const b = raw.trim();
    if (b && !out.has(b.toLowerCase())) out.set(b.toLowerCase(), known.get(b.toLowerCase()) || b);
  }
  return [...out.values()];
}

/**
 * Puts the bank details asked for on the vendor (null removes them) and says what changed, the account
 * number only masked. The number is kept encrypted; left out, the saved one stays.
 */
function setBank(ctx, v, input) {
  const had = Boolean(v.bank?.holder || v.bank?.last4);
  if (input === null) {
    if (!had) return null;
    const last4 = v.bank.last4;
    v.bank = undefined;
    return { bank: { from: maskedNo(last4) || 'saved', to: 'removed' } };
  }
  const stored = v.bank?.accountEnc ? decrypt(v.bank.accountEnc) : null;
  const no = input.accountNo || stored;
  if (!no) throw new ApiError(422, 'VALIDATION_ERROR', 'Enter the account number', { fieldErrors: { bank: 'Enter the account number' } });
  const changes = {};
  for (const k of BANK_FIELDS) {
    const a = (had && v.bank?.[k]) || '', b = input[k] || '';
    if (a !== b) changes[k] = { from: a || null, to: b || null };
  }
  if (no !== stored) changes.account = { from: maskedNo(v.bank?.last4) || null, to: maskedNo(no.slice(-4)) };
  if (!Object.keys(changes).length) return null;
  v.bank = {
    holder: input.holder, ifsc: input.ifsc, bankName: input.bankName || undefined, branch: input.branch || undefined, upiId: input.upiId || undefined,
    accountEnc: no === stored ? v.bank.accountEnc : encrypt(no), last4: no.slice(-4), changedAt: new Date(), changedByName: ctx.userName,
  };
  return changes;
}

/**
 * A change of a vendor's bank account: audited (the number only masked) and told to the Super Admins
 * and the staff who pay vendors (purchases.edit), never the one who made it.
 */
async function bankChanged(ctx, v, changes, { created = false } = {}) {
  const what = Object.keys(changes).map((k) => BANK_LABEL[k] || k).join(', ');
  await audit(ctx, 'vendor.bank', { entity: 'Vendor', entityId: v._id, summary: `${created ? 'Added' : 'Changed'} the bank details of ${v.name} (${what})`, changes });
  if (created) return;
  try {
    // Whoever holds purchases.edit now (the Super Admin always does), checked again as each notice is sent; the labels only, never a number.
    await notifyPerm(ctx, 'purchases.edit', {
      type: 'vendor.bank', title: `Bank details of ${v.name} changed by ${ctx.userName}`,
      body: `Changed: ${what}. Check the new account with ${v.name} before paying into it.`, link: `/billing?tab=vendors&vendor=${v._id}`,
    }, { exclude: [ctx.userId], limit: 0 });
  } catch { /* a notice never fails the change */ }
}

/**
 * The vendor list. status: active (in use: active or on hold), on_hold, blocked; include: one vendor
 * listed whatever its status (the one a picker already has).
 */
/** The credit limit in force (its own, else the company's default), for screens: `creditLimit` stays the vendor's own (0: none). */
const limitView = (v, dflt) => ({ creditLimitEffective: v.creditLimit > 0 ? v.creditLimit : dflt, creditLimitIsDefault: !(v.creditLimit > 0) && dflt > 0 });

export async function listVendors(ctx, q) {
  const and = [];
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    and.push({ $or: [{ name: rx }, { company: rx }, { phone: rx }, { gstin: rx }, { city: rx }, { pan: rx }, { brands: rx }] });
  }
  const st = q.status === 'active' ? { active: true }
    : q.status === 'on_hold' ? { active: true, status: 'on_hold' }
      : q.status === 'blocked' ? { active: false } : null;
  if (st) and.push(q.include ? { $or: [st, { _id: assertId(q.include) }] } : st);
  const f = { tenantId: ctx.tenantId, ...(and.length ? { $and: and } : {}) };
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  const [rows, total] = await Promise.all([Vendor.find(f).sort({ name: 1 }).skip(paging.skip).limit(paging.limit), Vendor.countDocuments(f)]);
  const [bal, dflt] = await Promise.all([vendorBalances(ctx, rows.map((v) => v._id)), defaultVendorLimit(ctx)]);
  const data = rows.map((v) => ({ ...vendorView(v), ...limitView(v, dflt), ...(bal.get(String(v._id)) || { purchased: 0, paid: 0, balance: v.openingBalance || 0, bills: 0 }) }));
  const all = await vendorBalances(ctx);
  const payable = [...all.values()].reduce((a, r) => a + Math.max(0, r.balance), 0);
  return { data, meta: { ...pageMeta(total, paging), payable } };
}

export async function getVendor(ctx, id) {
  const v = await findScoped(Vendor, ctx, id);
  const bal = (await vendorBalances(ctx, [v._id])).get(String(v._id)) || { purchased: 0, paid: 0, balance: v.openingBalance || 0, bills: 0 };
  const [portal, dflt] = await Promise.all([TradePartner.exists({ tenantId: ctx.tenantId, vendorId: v._id, status: 'active' }), defaultVendorLimit(ctx)]);
  return { ...vendorView(v), ...limitView(v, dflt), ...bal, portal: Boolean(portal) };
}

async function loadWithAccount(ctx, id) {
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).select('+bank.accountEnc');
  if (!v) throw ApiError.notFound('Vendor not found');
  return v;
}

export async function createVendor(ctx, data) {
  const { bank, ...rest } = data;
  if (rest.gstin) {
    const dup = await Vendor.findOne({ tenantId: ctx.tenantId, gstin: rest.gstin }).select('name');
    if (dup) throw ApiError.conflict(`${dup.name} already uses this GSTIN`);
  }
  checkPan(rest.pan, rest.gstin);
  stateFromGstin(rest, '');
  if (rest.brands) rest.brands = await normalBrands(ctx, rest.brands);
  const v = new Vendor({ ...rest, tenantId: ctx.tenantId });
  const bankSet = bank ? setBank(ctx, v, bank) : null;
  await v.save();
  await audit(ctx, 'vendor.create', { entity: 'Vendor', entityId: v._id, summary: `Added vendor ${v.name}` });
  if (bankSet) await bankChanged(ctx, v, bankSet, { created: true });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return v;
}

export async function updateVendor(ctx, id, data) {
  const v = await loadWithAccount(ctx, id);
  const { bank, ...rest } = data;
  // A vendor with portal access decides the credit it gives: its limit changes only through a
  // request it approves (docs/VENDOR_SCM_PLAN.md, decision 3).
  if (rest.creditLimit !== undefined && rest.creditLimit !== (v.creditLimit || 0) && await TradePartner.exists({ tenantId: ctx.tenantId, vendorId: v._id, status: 'active' })) {
    throw ApiError.conflict(`${v.name} has portal access and decides its own credit limit: press Ask for more credit and ${v.name} approves it`, { fieldErrors: { creditLimit: 'Changed only when the vendor approves' } });
  }
  // A field sent cleared ('' arrives as undefined) counts as cleared, not as the one saved.
  checkPan('pan' in rest ? rest.pan : v.pan, 'gstin' in rest ? rest.gstin : v.gstin);
  stateFromGstin(rest, v.state);
  if (rest.brands) rest.brands = await normalBrands(ctx, rest.brands);
  const before = v.toObject();
  Object.assign(v, rest);
  const bankSet = bank !== undefined ? setBank(ctx, v, bank) : null;
  await v.save();
  if ((before.creditLimit || 0) !== (v.creditLimit || 0) || (before.creditDays || 0) !== (v.creditDays || 0)) {
    // The vendor's credit to the company: its history (finance/history.js), with the limit in force on each side (its own, else the company's
    // default), as a decided request writes it: a vendor on the default reads "from the default", not "from no limit".
    const dflt = await defaultVendorLimit(ctx);
    const was = limitView(before, dflt).creditLimitEffective;
    await noteCreditChange(ctx, { kind: 'vendor', vendorId: v._id, from: { limit: was, days: before.creditDays }, to: { limit: limitView(v, dflt).creditLimitEffective, days: v.creditDays }, why: 'edit' });
    // A lower limit can put what is owed near it or over it: the buyers are told, once (procure/credit.js).
    if ((before.creditLimit || 0) !== (v.creditLimit || 0)) await (await import('../procure/credit.js')).limitChanged(ctx, v._id, was);
  }
  const changes = diff(before, v, ['name', 'gstin', 'pan', 'state', 'phone', 'openingBalance', 'creditDays', 'creditLimit', 'warrantyMonths', 'brands']);
  if (changes || !bankSet) await audit(ctx, 'vendor.update', { entity: 'Vendor', entityId: v._id, summary: `Updated vendor ${v.name}`, changes });
  if (bankSet) await bankChanged(ctx, v, bankSet);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return v;
}

/**
 * Active, on hold or blocked, with the reason for the last two, who and when; audited. On hold and
 * blocked refuse new requests for quotation and purchase orders (procure/service.js vendorOf).
 */
export async function setVendorStatus(ctx, id, { status, reason }) {
  const v = await findScoped(Vendor, ctx, id);
  const was = vendorStatus(v);
  const why = status === 'active' ? '' : String(reason || '').trim();
  const wasReason = v.statusReason || '';
  if (was === status && wasReason === why) return getVendor(ctx, id);
  v.status = status;
  v.active = status !== 'blocked';
  v.statusReason = why || undefined;
  v.statusAt = new Date(); v.statusBy = ctx.userId; v.statusByName = ctx.userName;
  await v.save();
  await audit(ctx, 'vendor.status', {
    entity: 'Vendor', entityId: v._id,
    summary: `${v.name}: ${STATUS_LABEL[was]} → ${STATUS_LABEL[status]}${why ? ` (${why})` : ''}`,
    changes: diff({ status: was, reason: wasReason }, { status, reason: why }, ['status', 'reason']),
  });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
  return getVendor(ctx, id);
}

/** The whole account number, for staff who may edit vendors; each look is audited (without the number). */
export async function revealBankAccount(ctx, id) {
  const v = await loadWithAccount(ctx, id);
  const no = v.bank?.accountEnc ? decrypt(v.bank.accountEnc) : null;
  if (!no) throw ApiError.notFound(`${v.name} has no bank account saved`);
  await audit(ctx, 'vendor.bank.view', { entity: 'Vendor', entityId: v._id, summary: `Viewed the bank account number of ${v.name}` });
  return { accountNo: no, accountMasked: maskedNo(v.bank.last4) };
}

export async function removeVendor(ctx, id) {
  const v = await findScoped(Vendor, ctx, id);
  const open = await Purchase.countDocuments({ tenantId: ctx.tenantId, vendorId: v._id, status: { $in: ['Unpaid', 'Partially Paid'] } });
  if (open) throw ApiError.conflict(`${v.name} has ${open} unpaid purchase bill${open === 1 ? '' : 's'}. Settle or cancel them first.`);
  v.deletedAt = new Date(); v.deletedBy = ctx.userId;
  await v.save();
  await audit(ctx, 'vendor.delete', { entity: 'Vendor', entityId: v._id, summary: `Archived vendor ${v.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'vendors' });
}

// ---------------- Customers (billing view) ----------------
export async function listCustomers(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.q) { const rx = new RegExp(escapeRegex(q.q), 'i'); f.$or = [{ name: rx }, { company: rx }, { phone: rx }, { gstin: rx }, { city: rx }]; }
  const paging = parsePaging(q, { defaultLimit: 50, maxLimit: 200 });
  if (q.status === 'due') {
    // Only customers who owe money: balances first, then page over them.
    const all = await customerBalances(ctx);
    const owing = [...all.entries()].filter(([, r]) => r.balance > 0).sort((a, b) => b[1].balance - a[1].balance).map(([k]) => assertId(k));
    f._id = { $in: owing };
  }
  const [rows, total] = await Promise.all([Customer.find(f).sort({ name: 1 }).skip(paging.skip).limit(paging.limit).select('name company phone email gstin city state'), Customer.countDocuments(f)]);
  const bal = await customerBalances(ctx, rows.map((c) => c._id));
  const empty = { opening: 0, billed: 0, invoices: 0, credited: 0, received: 0, balance: 0, creditLimit: 0, creditDays: 0 };
  const data = rows.map((c) => ({ ...c.toJSON(), ...(bal.get(String(c._id)) || empty) }));
  const all = q.status === 'due' ? null : await customerBalances(ctx);
  const receivable = all ? [...all.values()].reduce((a, r) => a + Math.max(0, r.balance), 0) : undefined;
  return { data, meta: { ...pageMeta(total, paging), receivable } };
}

export async function getProfile(ctx, customerId) {
  const c = await findScoped(Customer, ctx, customerId);
  const p = await BillingProfile.findOne({ tenantId: ctx.tenantId, customerId: c._id });
  return { customerId: String(c._id), openingBalance: p?.openingBalance || 0, creditLimit: p?.creditLimit || 0, creditPeriod: p?.creditPeriod || 'total', creditDays: p?.creditDays || 0, blockOverdue: p?.blockOverdue ?? null };
}

export async function setProfile(ctx, customerId, input) {
  const { reason, ...data } = input;
  const c = await findScoped(Customer, ctx, customerId);
  const was = await BillingProfile.findOne({ tenantId: ctx.tenantId, customerId: c._id }).select('creditLimit creditDays').lean();
  const p = await BillingProfile.findOneAndUpdate({ tenantId: ctx.tenantId, customerId: c._id }, { $set: data }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
  // A change of the credit limit or days goes in the account's history (finance/history.js), with
  // the partner whose account it is when the customer is a distributor or dealer.
  if ((was?.creditLimit || 0) !== (p.creditLimit || 0) || (was?.creditDays || 0) !== (p.creditDays || 0)) {
    const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, customerId: c._id }).select('_id').lean();
    await noteCreditChange(ctx, { kind: 'company', customerId: c._id, partnerId: tp?._id || null, from: { limit: was?.creditLimit, days: was?.creditDays }, to: { limit: p.creditLimit, days: p.creditDays }, why: 'edit', note: reason });
  }
  const rule = p.blockOverdue == null ? '' : p.blockOverdue ? ', overdue invoices stop new credit' : ', overdue invoices do not stop new credit';
  await audit(ctx, 'customer.credit', { entity: 'Customer', entityId: c._id, summary: `Updated billing terms of ${c.name} (limit ₹${((p.creditLimit || 0) / 100).toLocaleString('en-IN')}${p.creditPeriod === 'monthly' ? ' a month' : ''}, ${p.creditDays || 0} days${rule})` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return { customerId: String(c._id), openingBalance: p.openingBalance, creditLimit: p.creditLimit, creditPeriod: p.creditPeriod || 'total', creditDays: p.creditDays, blockOverdue: p.blockOverdue ?? null };
}

// ---------------- Ledgers ----------------
function running(opening, rows) {
  let bal = opening;
  rows.sort((a, b) => new Date(a.date) - new Date(b.date) || a.order - b.order);
  for (const r of rows) { bal += r.debit - r.credit; r.balance = bal; delete r.order; }
  return bal;
}

/** Customer statement: debit = invoices, credit = credit notes and payments; balance = what they owe. */
export async function customerLedger(ctx, customerId, q = {}, { withArchived = false } = {}) {
  const c = await (withArchived ? findParty : findScoped)(Customer, ctx, customerId);
  const { from, to, fromYmd, toYmd } = ymdBounds(q, { defaultFrom: null });
  const before = from ? (await customerBalances(ctx, [c._id], { before: from })).get(String(c._id)) : null;
  const profile = await BillingProfile.findOne({ tenantId: ctx.tenantId, customerId: c._id });
  const opening = before ? before.balance : profile?.openingBalance || 0;
  const t = { tenantId: ctx.tenantId, customerId: c._id };
  const dr = { ...(from ? { $gte: from } : {}), $lt: to };
  const [docs, pays] = await Promise.all([
    BillingDoc.find({ ...t, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: dr }).select('type number date totals.grandTotal againstDocId dueDate'),
    Payment.find({ ...t, ...LEDGER_PAYMENT, receivedAt: dr }).populate({ path: 'docId', select: 'number' }).select('amount mode reference receivedAt docId'),
  ]);
  const rows = [
    ...docs.map((d) => ({ date: d.date, order: d.type === 'invoice' ? 0 : 1, kind: d.type, ref: d.number, refId: String(d._id), note: d.type === 'invoice' && d.dueDate ? `Due ${dayText(ymdOf(d.dueDate))}` : '', debit: d.type === 'invoice' ? d.totals.grandTotal : 0, credit: d.type === 'credit_note' ? d.totals.grandTotal : 0 })),
    ...pays.map((p) => ({ date: p.receivedAt, order: 2, kind: 'payment', ref: p.docId?.number ? `Payment · ${p.docId.number}` : 'Payment on account', refId: p.docId ? String(p.docId._id) : null, note: [p.mode, p.reference].filter(Boolean).join(' · '), debit: 0, credit: p.amount })),
  ];
  const closing = running(opening, rows);
  return {
    party: { id: String(c._id), name: c.name, company: c.company, phone: c.phone, gstin: c.gstin, address: c.address, state: c.state, kind: 'customer', ...(c.deletedAt ? { archived: true } : {}) },
    from: fromYmd, to: toYmd, opening, rows, closing,
    totals: { debit: rows.reduce((a, r) => a + r.debit, 0), credit: rows.reduce((a, r) => a + r.credit, 0) },
  };
}

/** Vendor statement: credit = purchase bills (we owe), debit = payments made; balance = what we owe. */
export async function vendorLedger(ctx, vendorId, q = {}, { withArchived = false } = {}) {
  const v = await (withArchived ? findParty : findScoped)(Vendor, ctx, vendorId);
  const { from, to, fromYmd, toYmd } = ymdBounds(q, { defaultFrom: null });
  const before = from ? (await vendorBalances(ctx, [v._id], { before: from })).get(String(v._id)) : null;
  const opening = before ? before.balance : v.openingBalance || 0;
  const t = { tenantId: ctx.tenantId, vendorId: v._id };
  const dr = { ...(from ? { $gte: from } : {}), $lt: to };
  const [bills, pays] = await Promise.all([
    Purchase.find({ ...t, status: { $ne: 'Cancelled' }, date: dr }).select('number billNo date totals.grandTotal'),
    VendorPayment.find({ ...t, paidAt: dr }).populate({ path: 'purchaseId', select: 'number billNo' }).select('amount mode reference paidAt purchaseId kind'),
  ]);
  // For a vendor statement the balance runs as payable: bills add, payments (and approved debit or credit notes) subtract.
  const payRef = (p) => (p.kind === 'note'
    ? `${p.mode} ${p.reference || ''}${p.purchaseId ? ` · ${p.purchaseId.number}` : ' on account'}`
    : p.purchaseId ? `Payment · ${p.purchaseId.number}` : 'Payment on account');
  const rows = [
    ...bills.map((b) => ({ date: b.date, order: 0, kind: 'purchase', ref: b.billNo ? `${b.number} · bill ${b.billNo}` : b.number, refId: String(b._id), note: '', debit: b.totals.grandTotal, credit: 0 })),
    ...pays.map((p) => ({ date: p.paidAt, order: 1, kind: p.kind === 'note' ? 'note' : 'payment', ref: payRef(p), refId: p.purchaseId ? String(p.purchaseId._id) : null, note: p.kind === 'note' ? '' : [p.mode, p.reference].filter(Boolean).join(' · '), debit: 0, credit: p.amount })),
  ];
  const closing = running(opening, rows);
  return {
    party: { id: String(v._id), name: v.name, company: v.company, phone: v.phone, gstin: v.gstin, address: v.address, state: v.state, kind: 'vendor', ...(v.deletedAt ? { archived: true } : {}) },
    from: fromYmd, to: toYmd, opening, rows, closing,
    totals: { debit: rows.reduce((a, r) => a + r.debit, 0), credit: rows.reduce((a, r) => a + r.credit, 0) },
  };
}

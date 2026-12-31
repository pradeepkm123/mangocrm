import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { Vendor, Purchase, VendorPayment } from '../billing-plus/model.js';
import { PurchaseOrder, CreditLimitRequest, VendorNote, VendorClaim } from './models.js';
import { TradePartner } from '../partners/model.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId } from '../../middleware/auth.js';
import { withTxn } from '../../services/billing.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { asCompany } from '../../utils/tenantContext.js';
import { localDate } from '../../services/helpers.js';
import { vendorBalances } from '../billing-plus/balances.js';
import { tellPartner, rs } from '../partners/notices.js';
import { tellStaff } from '../partners/common.js';
import { orderMoney, applyOnAccount } from './payments.js';
import { recordCreditChange } from '../finance/history.js';
import { changed, number, vendorOf } from './service.js';

/**
 * The credit a vendor gives the company (docs/VENDOR_SCM_PLAN.md, phase 2): its limit and days,
 * what is used of it (owed on bills, and ordered on credit but not billed yet), what is overdue,
 * advances held, and the company's requests for more credit, which the vendor approves, approves in
 * part or rejects in its portal. Its limit changes only then. Debit notes (the company's) and the
 * vendor's credit notes lower what is owed once someone with settings.manage approves them.
 * Money is integer paise.
 */

const id = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const ymd = fields.ymd;
const amount = z.coerce.number().positive('Enter an amount').max(1e9).transform((v) => Math.round(v * 100));

export const CS = {
  request: z.object({ additional: amount, reason: z.string().trim().max(500).optional() }),
  decide: z.object({
    decision: z.enum(['approve', 'partial', 'reject']),
    approvedLimit: amount.optional(),
    note: z.string().trim().max(500).optional(),
  }).refine((v) => v.decision !== 'partial' || v.approvedLimit, { message: 'Enter the limit you approve', path: ['approvedLimit'] }),
  note: z.object({
    kind: z.enum(['debit_note', 'credit_note']),
    vendorId: id,
    purchaseId: id.optional(),
    taxable: amount,
    gstRate: z.coerce.number().min(0).max(28).default(18),
    reason: z.string().trim().min(3, 'Say what it is for').max(500),
    vendorRef: z.string().trim().max(60).optional(),
    date: ymd.optional(),
  }),
  cancel: z.object({ note: z.string().trim().min(3, 'Say why').max(500) }),
  apply: z.object({ billIds: z.array(id).max(50).optional() }),
  notes: z.object({ vendorId: id.optional(), status: z.enum(['pending', 'approved', 'cancelled']).optional(), kind: z.enum(['debit_note', 'credit_note']).optional() }),
};

const KIND = { debit_note: 'Debit note', credit_note: 'Credit note' };
const billStatus = (b) => (b.amountPaid <= 0 ? 'Unpaid' : b.amountPaid >= b.totals.grandTotal ? 'Paid' : 'Partially Paid');
const ledgerLink = (vendorId) => `/billing/ledger/vendor/${vendorId}`;
const left = (b) => Math.max(0, (b.totals?.grandTotal || 0) - (b.amountPaid || 0));

// ------------------------------------------------------------------------------------------------
// The credit account

/**
 * The vendor's credit account, for staff and for the vendor's own portal alike (in the portal the
 * partner guard holds every query to its own vendor).
 */
export async function creditOf(ctx, vendorId) {
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: vendorId }).select('name creditLimit creditDays').lean();
  if (!v) throw ApiError.notFound('Vendor not found');
  const t = { tenantId: ctx.tenantId, vendorId: v._id };
  const [bal, open, held, orders, partner, pending] = await Promise.all([
    vendorBalances(ctx, [v._id]),
    Purchase.find({ ...t, status: { $in: ['Unpaid', 'Partially Paid'] } }).select('number billNo date dueDate totals amountPaid status orderId').sort({ dueDate: 1, date: 1 }).lean(),
    VendorPayment.aggregate([
      { $match: { ...t, purchaseId: null, deletedAt: null } },
      { $group: { _id: { $eq: [{ $ifNull: ['$orderId', null] }, null] }, amount: { $sum: '$amount' } } },
    ]),
    PurchaseOrder.find({ ...t, status: { $in: ['open', 'partly_received', 'received'] }, terms: { $in: ['credit', null] } }).select('totals status terms creditDays date').lean(),
    TradePartner.exists({ tenantId: ctx.tenantId, vendorId: v._id, status: 'active' }),
    CreditLimitRequest.findOne({ ...t, status: 'pending' }).lean(),
  ]);
  const b = bal.get(String(v._id)) || { balance: 0 };
  const money = await orderMoney(ctx.tenantId, orders);
  // Ordered on credit and not billed yet: it will be owed once the vendor bills it (none of it once its
  // bills are what it owes: all in and billed, the rest closed as not coming; and only what has come and
  // is not billed yet once the rest is closed as not coming, not the whole order; orderMoney).
  const committed = orders.reduce((a, o) => a + (money.get(String(o._id))?.unbilled || 0), 0);
  const today = localDate('Asia/Kolkata');
  const dayOf = (d) => (d ? localDate('Asia/Kolkata', new Date(d)) : null);
  const late = open.filter((x) => x.dueDate && dayOf(x.dueDate) < today);
  const notYet = open.filter((x) => !late.includes(x));
  const limit = v.creditLimit || 0;
  const used = Math.max(0, b.balance);
  const after = used + committed;
  return {
    vendorId: String(v._id), vendorName: v.name, limit, days: v.creditDays || 0,
    outstanding: b.balance, used, committed, after,
    available: limit ? limit - after : null,
    usedPct: limit ? Math.round((after / limit) * 100) : null,
    over: Boolean(limit && after > limit),
    near: Boolean(limit && after <= limit && after >= limit * 0.8),
    advance: {
      onAccount: held.find((h) => h._id === true)?.amount || 0, // paid ahead, no bill or order yet
      onOrders: held.find((h) => h._id === false)?.amount || 0, // paid against orders not billed yet
    },
    pending: { count: notYet.length, amount: notYet.reduce((a, x) => a + left(x), 0) },
    overdue: { count: late.length, amount: late.reduce((a, x) => a + left(x), 0) },
    nextDue: notYet.map((x) => dayOf(x.dueDate)).filter(Boolean).sort()[0] || null,
    bills: open.slice(0, 30).map((x) => ({
      id: String(x._id), number: x.number, billNo: x.billNo || '', date: x.date, dueDate: x.dueDate || null, status: x.status,
      total: x.totals?.grandTotal || 0, paid: x.amountPaid || 0, balance: left(x), overdue: late.includes(x),
    })),
    portal: Boolean(partner),
    pendingRequest: pending ? requestView(pending, { portal: !!ctx.partner }) : null,
  };
}

function requestView(r, { portal = false } = {}) {
  return {
    id: String(r._id), number: r.number, date: r.createdAt, currentLimit: r.currentLimit, additional: r.additional, requestedLimit: r.requestedLimit,
    outstanding: r.outstanding || 0, reason: r.reason || '', status: r.status, approvedLimit: r.approvedLimit ?? null, vendorNote: r.vendorNote || '',
    decidedAt: r.decidedAt || null, decidedByName: r.decidedByName || '',
    ...(portal ? {} : { raisedByName: r.raisedByName || '' }),
  };
}

function noteView(n, { portal = false, bills = new Map() } = {}) {
  return {
    id: String(n._id), number: n.number, kind: n.kind, label: KIND[n.kind], date: n.date, reason: n.reason, vendorRef: n.vendorRef || '',
    purchaseId: n.purchaseId ? String(n.purchaseId) : null, billNumber: n.purchaseId ? bills.get(String(n.purchaseId)) || null : null,
    taxable: n.taxable, gstRate: n.gstRate, tax: n.tax, amount: n.amount, status: n.status, approvedAt: n.approvedAt || null,
    ...(portal ? {} : {
      vendorId: String(n.vendorId), vendorName: n.vendorSnapshot?.name || '', approvedByName: n.approvedByName || '', createdByName: n.createdByName || '', createdAt: n.createdAt,
      history: (n.history || []).map((h) => ({ action: h.action, byName: h.byName || '', at: h.at, note: h.note || '' })),
    }),
  };
}

async function notesWithBills(ctx, rows, opts) {
  const ids = [...new Set(rows.filter((r) => r.purchaseId).map((r) => String(r.purchaseId)))];
  const bills = ids.length ? await Purchase.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('number billNo').lean() : [];
  const m = new Map(bills.map((b) => [String(b._id), b.billNo ? `${b.number} · bill ${b.billNo}` : b.number]));
  return rows.map((r) => noteView(r, { ...opts, bills: m }));
}

/** Staff: the vendor's credit account with its requests and notes. */
export async function vendorCredit(ctx, vendorId) {
  const vid = assertId(vendorId);
  const credit = await creditOf(ctx, vid);
  const [requests, notes] = await Promise.all([
    CreditLimitRequest.find({ tenantId: ctx.tenantId, vendorId: vid }).sort({ createdAt: -1 }).limit(20).lean(),
    VendorNote.find({ tenantId: ctx.tenantId, vendorId: vid }).sort({ date: -1, createdAt: -1 }).limit(30).lean(),
  ]);
  return { ...credit, requests: requests.map((r) => requestView(r)), notes: await notesWithBills(ctx, notes) };
}

/** The vendor's portal: its own credit account, the company's requests and the approved notes. */
export async function portalCredit(ctx) {
  const vid = ctx.partner.vendorId;
  const credit = await creditOf(ctx, vid);
  const [requests, notes] = await Promise.all([
    CreditLimitRequest.find({ tenantId: ctx.tenantId, vendorId: vid }).sort({ createdAt: -1 }).limit(20).lean(),
    VendorNote.find({ tenantId: ctx.tenantId, vendorId: vid, status: 'approved' }).sort({ date: -1 }).limit(30).lean(),
  ]);
  return { ...credit, requests: requests.map((r) => requestView(r, { portal: true })), notes: await notesWithBills(ctx, notes, { portal: true }) };
}

/**
 * After an order on credit or a bill: when what the company owes and has ordered on credit goes over
 * the vendor's limit, the buyers and the vendor are told (once, when it is crossed). An alert, not a
 * block: the order or bill is made either way. Returns the alert, or null.
 */
export async function creditAlert(ctx, vendorId, adding) {
  try {
    const c = await creditOf(ctx, vendorId);
    if (!c.over) return null;
    const over = c.after - c.limit;
    if (c.after - adding <= c.limit) {
      await tellStaff(ctx.tenantId, 'purchases.edit', {
        type: 'vendor.credit', title: `Over ${c.vendorName}'s credit limit`,
        body: `${rs(c.after)} owed or ordered on credit against a limit of ${rs(c.limit)}: ${rs(over)} over. Pay a bill or ask ${c.vendorName} for more credit.`,
        link: ledgerLink(c.vendorId),
      });
      await tellPartner(ctx.tenantId, { vendorId: c.vendorId }, {
        type: 'portal.credit', title: `${ctx.tenantName} is over your credit limit`,
        body: `${rs(c.after)} owed or ordered on credit against the ${rs(c.limit)} you give: ${rs(over)} over.`,
        link: '/portal/credit',
      });
    }
    return { limit: c.limit, used: c.used, committed: c.committed, after: c.after, over };
  } catch {
    return null; // an alert never undoes the order or bill it follows
  }
}

// ------------------------------------------------------------------------------------------------
// Requests for more credit

/** Staff ask the vendor for more credit; it decides in its portal. */
export async function raiseCreditRequest(ctx, vendorId, input) {
  const v = await vendorOf(ctx, vendorId);
  if (!await TradePartner.exists({ tenantId: ctx.tenantId, vendorId: v._id, status: 'active' })) {
    throw ApiError.conflict(`${v.name} has no portal access: set its credit limit on its page (Edit)`);
  }
  if (await CreditLimitRequest.exists({ tenantId: ctx.tenantId, vendorId: v._id, status: 'pending' })) {
    throw ApiError.conflict(`A request to ${v.name} is already waiting for its answer`);
  }
  const bal = (await vendorBalances(ctx, [v._id])).get(String(v._id));
  const current = v.creditLimit || 0;
  const { seq, number: num } = await number(ctx.tenantId, 'CLR');
  let r;
  try {
    r = await CreditLimitRequest.create({
      tenantId: ctx.tenantId, number: num, seq, vendorId: v._id, vendorSnapshot: { name: v.name },
      currentLimit: current, additional: input.additional, requestedLimit: current + input.additional, outstanding: bal?.balance || 0,
      reason: input.reason, raisedBy: ctx.userId, raisedByName: ctx.userName,
    });
  } catch (e) {
    if (e?.code === 11000 && e.keyPattern?.vendorId) throw ApiError.conflict(`A request to ${v.name} is already waiting for its answer`);
    throw e;
  }
  const told = await tellPartner(ctx.tenantId, { vendorId: v._id }, {
    type: 'portal.credit', title: `${ctx.tenantName} asks for more credit`,
    body: `From ${rs(current)} to ${rs(r.requestedLimit)} (${rs(input.additional)} more)${input.reason ? `: ${input.reason}` : ''}. Approve, approve part or reject it.`,
    link: '/portal/credit',
  });
  await audit(ctx, 'vendor.credit.request', { entity: 'CreditLimitRequest', entityId: r._id, summary: `Asked ${v.name} for ${rs(input.additional)} more credit (${num}: ${rs(current)} to ${rs(r.requestedLimit)})` });
  changed(ctx.tenantId);
  return { ...requestView(r.toObject()), told };
}

export async function withdrawCreditRequest(ctx, requestId) {
  const r = await CreditLimitRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(requestId) }).lean();
  if (!r) throw ApiError.notFound('Request not found');
  const done = await CreditLimitRequest.updateOne({ tenantId: ctx.tenantId, _id: r._id, status: 'pending' }, { $set: { status: 'withdrawn', decidedAt: new Date(), decidedByName: ctx.userName } });
  if (!done.modifiedCount) throw ApiError.conflict(`This request is already ${r.status.replace('_', ' ')}`);
  await tellPartner(ctx.tenantId, { vendorId: r.vendorId }, { type: 'portal.credit', title: `${r.number} withdrawn`, body: `${ctx.tenantName} withdrew its request for more credit.`, link: '/portal/credit' });
  await audit(ctx, 'vendor.credit.withdraw', { entity: 'CreditLimitRequest', entityId: r._id, summary: `Withdrew credit request ${r.number} to ${r.vendorSnapshot?.name}` });
  changed(ctx.tenantId);
  return requestView({ ...r, status: 'withdrawn', decidedAt: new Date(), decidedByName: ctx.userName });
}

/**
 * The vendor decides the company's request in its portal. Approved (all or part): its credit limit
 * becomes the approved limit, in the same transaction, and only if the limit is still the one the
 * request was made against.
 */
export async function decideCreditRequest(ctx, requestId, input) {
  const vid = ctx.partner.vendorId;
  const r = await CreditLimitRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(requestId), vendorId: vid }).lean();
  if (!r) throw ApiError.notFound('Request not found');
  if (r.status !== 'pending') throw ApiError.conflict(`This request is already ${r.status.replace('_', ' ')}`);
  let status = 'rejected';
  let limit = r.currentLimit;
  if (input.decision === 'approve') { status = 'approved'; limit = r.requestedLimit; }
  if (input.decision === 'partial') {
    if (!(input.approvedLimit > r.currentLimit && input.approvedLimit < r.requestedLimit)) {
      throw ApiError.badRequest(`Approve a limit above ${rs(r.currentLimit)} and below ${rs(r.requestedLimit)}, or approve it all`, { fieldErrors: { approvedLimit: 'Between the current and the asked limit' } });
    }
    status = 'partly_approved'; limit = input.approvedLimit;
  }
  await withTxn(async (session) => {
    const claim = await CreditLimitRequest.updateOne(
      { tenantId: ctx.tenantId, _id: r._id, vendorId: vid, status: 'pending' },
      { $set: { status, ...(status === 'rejected' ? {} : { approvedLimit: limit }), vendorNote: input.note, decidedAt: new Date(), decidedByName: ctx.userName } },
      { session },
    );
    if (!claim.modifiedCount) throw ApiError.conflict('This request changed a moment ago: open it again');
    if (status === 'rejected') return;
    // The vendor's record is the company's: the server changes its limit, for this request only.
    const set = await asCompany(() => Vendor.findOneAndUpdate({ tenantId: ctx.tenantId, _id: vid, creditLimit: r.currentLimit }, { $set: { creditLimit: limit } }, { session, returnDocument: 'after' }).select('creditDays').lean());
    if (!set) throw ApiError.conflict('The credit limit changed since this request was made: it cannot be decided');
    await recordCreditChange(ctx, {
      kind: 'vendor', vendorId: vid, from: { limit: r.currentLimit, days: set.creditDays }, to: { limit, days: set.creditDays },
      why: 'request', requestId: r._id, requestNumber: r.number, note: input.note,
    }, { session });
  });
  const word = { approved: 'approved', partly_approved: 'approved part of', rejected: 'rejected' }[status];
  await audit(ctx, 'portal.credit.decide', { entity: 'CreditLimitRequest', entityId: r._id, summary: `${ctx.partner.name} ${word} credit request ${r.number}${status === 'rejected' ? '' : `: limit ${rs(r.currentLimit)} to ${rs(limit)}`}${input.note ? ` (${input.note})` : ''}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  await tellStaff(ctx.tenantId, 'vendors.view', {
    type: 'vendor.credit', title: `${ctx.partner.name} ${word} your request for more credit`,
    body: status === 'rejected' ? `The limit stays ${rs(r.currentLimit)}${input.note ? `: ${input.note}` : ''}.` : `The credit limit is now ${rs(limit)} (was ${rs(r.currentLimit)})${input.note ? `: ${input.note}` : ''}.`,
    link: ledgerLink(vid),
  });
  return portalCredit(ctx);
}

// ------------------------------------------------------------------------------------------------
// Debit and credit notes

/** The note settles its bill (up to what is left on it) and the rest is on account. */
async function settle(ctx, n, session) {
  const base = {
    tenantId: ctx.tenantId, vendorId: n.vendorId, orderId: null, mode: KIND[n.kind], reference: n.number, paidAt: n.date,
    accountId: null, note: n.reason.slice(0, 500), paidBy: ctx.userId, kind: 'note', noteId: n._id,
  };
  let rest = n.amount;
  if (n.purchaseId) {
    const bill = await Purchase.findOne({ tenantId: ctx.tenantId, _id: n.purchaseId }).session(session);
    if (bill && bill.status !== 'Cancelled') {
      const on = Math.min(left(bill), rest);
      if (on > 0) {
        await VendorPayment.create([{ ...base, purchaseId: bill._id, amount: on, ...(bill.branchId ? { branchId: bill.branchId } : {}) }], { session });
        bill.amountPaid += on;
        bill.status = billStatus(bill);
        await bill.save({ session });
        rest -= on;
      }
    }
  }
  if (rest > 0) await VendorPayment.create([{ ...base, purchaseId: null, amount: rest }], { session });
}

async function approve(ctx, noteId, { self = false } = {}) {
  const n = await withTxn(async (session) => {
    const doc = await VendorNote.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: noteId, status: 'pending' },
      { $set: { status: 'approved', approvedAt: new Date(), approvedByName: ctx.userName }, $push: { history: { action: self ? 'approved (own note)' : 'approved', byName: ctx.userName, at: new Date() } } },
      { returnDocument: 'after', session },
    );
    if (!doc) throw ApiError.conflict('This note is not waiting for approval');
    await settle(ctx, doc, session);
    // A debit note for a shortage or damage claim settles the claim (procure/claims.js).
    if (doc.claimId) {
      await VendorClaim.updateOne(
        { tenantId: ctx.tenantId, _id: doc.claimId, noteId: doc._id, state: { $in: ['open', 'acknowledged', 'disputed'] } },
        { $set: { state: 'settled', settledBy: 'debit_note', settledAt: new Date() }, $push: { history: { by: 'company', byName: ctx.userName, action: 'settled by debit note', note: `${doc.number} approved` } } },
        { session },
      );
    }
    return doc;
  });
  await tellPartner(ctx.tenantId, { vendorId: n.vendorId }, {
    type: 'portal.credit', title: `${KIND[n.kind]} ${n.number}`,
    body: `${ctx.tenantName} recorded ${n.kind === 'debit_note' ? 'a debit note' : `your credit note${n.vendorRef ? ` ${n.vendorRef}` : ''}`} of ${rs(n.amount)}: ${n.reason}.`,
    link: '/portal/credit',
  });
  await audit(ctx, 'vendor.note.approve', { entity: 'VendorNote', entityId: n._id, summary: `Approved ${KIND[n.kind].toLowerCase()} ${n.number} for ${n.vendorSnapshot?.name} (${rs(n.amount)})${self ? ', their own' : ''}` });
  changed(ctx.tenantId);
  return n;
}

/**
 * Records a debit or credit note. Someone with settings.manage approves it; the Super Admin's own note
 * is approved as it is made (recorded as such). `claim` and `noteId`: a debit note for a damage claim
 * (procure/claims.js), which has already put `noteId` on the claim, so its approval (here, for the
 * Super Admin) settles the claim.
 */
export async function createNote(ctx, input, { claim = null, noteId = null } = {}) {
  const v = await vendorOf(ctx, input.vendorId);
  let bill = null;
  if (input.purchaseId) {
    bill = await Purchase.findOne({ tenantId: ctx.tenantId, _id: assertId(input.purchaseId), vendorId: v._id }).lean();
    if (!bill) throw ApiError.badRequest(`That bill is not ${v.name}'s`, { fieldErrors: { purchaseId: 'Pick one of this vendor\'s bills' } });
    if (bill.status === 'Cancelled') throw ApiError.conflict(`${bill.number} is cancelled`);
  }
  const tax = Math.round((input.taxable * input.gstRate) / 100);
  const total = input.taxable + tax;
  if (bill && total > (bill.totals?.grandTotal || 0)) {
    throw ApiError.badRequest(`The note (${rs(total)}) is more than ${bill.number} (${rs(bill.totals.grandTotal)})`, { fieldErrors: { taxable: 'Not more than the bill' } });
  }
  if (input.kind === 'credit_note' && input.vendorRef && await VendorNote.exists({ tenantId: ctx.tenantId, vendorId: v._id, kind: 'credit_note', vendorRef: input.vendorRef, status: { $ne: 'cancelled' } })) {
    throw ApiError.conflict(`Credit note ${input.vendorRef} from ${v.name} is already recorded`, { fieldErrors: { vendorRef: 'Already recorded' } });
  }
  const { seq, number: num } = await number(ctx.tenantId, input.kind === 'debit_note' ? 'DN' : 'VCN');
  const n = await VendorNote.create({
    ...(noteId ? { _id: noteId } : {}),
    tenantId: ctx.tenantId, number: num, seq, kind: input.kind, vendorId: v._id, vendorSnapshot: { name: v.name, gstin: v.gstin },
    purchaseId: bill?._id || null, orderId: bill?.orderId || claim?.orderId || null, claimId: claim?._id || null, date: input.date ? new Date(`${input.date}T12:00:00+05:30`) : new Date(),
    reason: input.reason, vendorRef: input.vendorRef, taxable: input.taxable, gstRate: input.gstRate, tax, amount: total,
    history: [{ action: 'created', byName: ctx.userName, at: new Date(), note: input.reason }],
    createdBy: ctx.userId, createdByName: ctx.userName,
  });
  await audit(ctx, 'vendor.note.create', { entity: 'VendorNote', entityId: n._id, summary: `Recorded ${KIND[n.kind].toLowerCase()} ${num} for ${v.name} (${rs(total)}): ${input.reason}` });
  if (can(ctx, 'settings.manage')) await approve(ctx, n._id, { self: true });
  else {
    await tellStaff(ctx.tenantId, 'settings.manage', {
      type: 'vendor.note', title: `${KIND[n.kind]} ${num} to approve`, body: `${ctx.userName}: ${rs(total)} for ${v.name}, ${input.reason}.`, link: ledgerLink(v._id),
    });
    changed(ctx.tenantId);
  }
  return getNote(ctx, n._id);
}

export async function getNote(ctx, noteId) {
  const n = await VendorNote.findOne({ tenantId: ctx.tenantId, _id: assertId(noteId) }).lean();
  if (!n) throw ApiError.notFound('Note not found');
  return (await notesWithBills(ctx, [n]))[0];
}

export async function listNotes(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId, ...(q.vendorId ? { vendorId: q.vendorId } : {}), ...(q.status ? { status: q.status } : {}), ...(q.kind ? { kind: q.kind } : {}) };
  const rows = await VendorNote.find(f).sort({ date: -1, createdAt: -1 }).limit(200).lean();
  return notesWithBills(ctx, rows);
}

export async function approveNote(ctx, noteId) {
  const n = await VendorNote.findOne({ tenantId: ctx.tenantId, _id: assertId(noteId) }).lean();
  if (!n) throw ApiError.notFound('Note not found');
  if (n.status !== 'pending') throw ApiError.conflict(`This note is already ${n.status}`);
  await approve(ctx, n._id, { self: String(n.createdBy) === String(ctx.userId) });
  return getNote(ctx, n._id);
}

/** Cancels a note: one waiting is dropped; an approved one is taken off its bills again (settings.manage). */
export async function cancelNote(ctx, noteId, { note }) {
  const n = await VendorNote.findOne({ tenantId: ctx.tenantId, _id: assertId(noteId) }).lean();
  if (!n) throw ApiError.notFound('Note not found');
  if (n.status === 'cancelled') throw ApiError.conflict('This note is already cancelled');
  if (n.status === 'approved' && !can(ctx, 'settings.manage')) throw ApiError.forbidden('Only the Super Admin cancels an approved note');
  await withTxn(async (session) => {
    const done = await VendorNote.updateOne(
      { tenantId: ctx.tenantId, _id: n._id, status: n.status },
      { $set: { status: 'cancelled' }, $push: { history: { action: 'cancelled', byName: ctx.userName, at: new Date(), note } } },
      { session },
    );
    if (!done.modifiedCount) throw ApiError.conflict('This note changed a moment ago: open it again');
    // Its claim is not settled by it any more: back to the vendor's answer (or open).
    if (n.claimId) {
      const c = await VendorClaim.findOne({ tenantId: ctx.tenantId, _id: n.claimId, noteId: n._id }).session(session);
      if (c) {
        const settledByIt = c.state === 'settled' && c.settledBy === 'debit_note';
        c.set({ noteId: null, ...(settledByIt ? { state: c.answer || 'open', settledBy: null, settledAt: null } : {}) });
        c.history.push({ by: 'company', byName: ctx.userName, action: 'debit note cancelled', note: `${n.number}: ${note}` });
        await c.save({ session });
      }
    }
    if (n.status !== 'approved') return;
    // Its rows (split onto several bills, perhaps) come off again.
    const rows = await VendorPayment.find({ tenantId: ctx.tenantId, noteId: n._id }).session(session);
    for (const row of rows) {
      if (row.purchaseId) {
        const bill = await Purchase.findOne({ tenantId: ctx.tenantId, _id: row.purchaseId }).session(session);
        if (bill) { bill.amountPaid = Math.max(0, bill.amountPaid - row.amount); bill.status = billStatus(bill); await bill.save({ session }); }
      }
      row.deletedAt = new Date(); row.deletedBy = ctx.userId;
      await row.save({ session });
    }
  });
  if (n.status === 'approved') {
    await tellPartner(ctx.tenantId, { vendorId: n.vendorId }, { type: 'portal.credit', title: `${KIND[n.kind]} ${n.number} cancelled`, body: `${ctx.tenantName}: ${note}.`, link: '/portal/credit' });
  }
  await audit(ctx, 'vendor.note.cancel', { entity: 'VendorNote', entityId: n._id, summary: `Cancelled ${KIND[n.kind].toLowerCase()} ${n.number} for ${n.vendorSnapshot?.name}: ${note}` });
  changed(ctx.tenantId);
  return getNote(ctx, n._id);
}

/** What the company has with the vendor on account (advance paid, the rest of a note) goes onto its open bills. */
export async function applyCreditToBills(ctx, vendorId, { billIds }) {
  const v = await vendorOf(ctx, vendorId);
  const moved = await withTxn((session) => applyOnAccount(ctx, v._id, billIds, session));
  if (moved > 0) {
    await audit(ctx, 'purchase.apply_advance', { entity: 'Vendor', entityId: v._id, summary: `Put ${rs(moved)} on account with ${v.name} onto its bills` });
    changed(ctx.tenantId);
  }
  return { moved, credit: await creditOf(ctx, v._id) };
}

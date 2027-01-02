import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { userHasPermission } from '../../services/access.service.js';
import { asCompany } from '../../utils/tenantContext.js';
import { encrypt } from '../../utils/crypto.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { loadFiles } from '../../services/files.service.js';
import { savePortalFile, partnerOrigin } from '../../services/portal-uploads.js';
import { withTxn, undoReceipt } from '../../services/billing.service.js';
import { BillingDoc, FileObject, Payment, User } from '../../models/index.js';
import { Purchase, VendorPayment } from '../billing-plus/model.js';
import { undoVendorPayment } from '../billing-plus/purchases.js';
import { receiveAcross } from '../billing-plus/spread.js';
import { TradePartner, TradeLink, TradeTransfer, TradePayment } from '../partners/model.js';
import { recordTradePayment } from '../partners/trade.js';
import { tellPartner } from '../partners/notices.js';
import { me, partnerNames, tellStaff, sameId } from '../partners/common.js';
import { PaymentCheck, PaymentReference, PaymentCheckSettings } from './model.js';
import { prepareCheck, saveCheck, getCheckSettings, proofFiles, describeCheck } from './checks.js';
import { readReference, registerKey, registered } from './refs.js';
import { razorpay } from './razorpay.js';

/**
 * Billing › Payment checks (docs/CHANNEL_NETWORK_PLAN.md, phase B): every payment the company
 * received or made, with its proof, its transaction reference and what was found about them; and
 * the payments partners report from their portal. Finance (payments.verify) verifies or rejects each.
 * Rejecting reverses the money in one transaction: the receipts and vendor payments are deleted the
 * way a mistaken entry is (their invoices and bills owe again), a payment between partners comes off
 * the sales it paid. The check stays, rejected, with who decided and why.
 *
 * The same for a distributor: the payments its dealers report to it, and those it recorded itself.
 */

const rs = (p) => `₹${((p || 0) / 100).toLocaleString('en-IN')}`;
/** What lets a login record the payment a check follows, hence hear that it was rejected: a customer's receipt (payments), a vendor payment (purchases.edit). */
const RECORDERS = { receipt: ['payments.create', 'payments.view', 'payments.verify'], vendor: ['purchases.edit', 'purchases.view', 'payments.verify'] };
const changed = (ctx) => {
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'payment-checks' });
};
const OPEN = ['waiting', 'flagged'];
const STAFF_KINDS = ['receipt', 'vendor'];
const isBad = (flags) => flags.some((f) => f.level === 'bad');
// What the partner that reported a payment is shown of the checks (the rest is for whoever verifies it).
const REPORTER_FLAGS = ['no_reference', 'bad_format', 'reported', 'no_proof'];

// ------------------------------------------------------------------------------------------------
// Views

const flagView = (f) => ({ code: f.code, level: f.level, message: f.message });

async function userNames(tenantId, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await asCompany(() => User.find({ tenantId, _id: { $in: list.map(assertId) } }).setOptions({ withDeleted: true }).select('name').lean());
  return new Map(rows.map((u) => [String(u._id), u.name]));
}

function checkRow(c, users) {
  return {
    id: String(c._id), kind: c.kind, applied: c.applied, state: c.state, source: c.source, direction: c.direction,
    partyName: c.partyName || '', amount: c.amount, mode: c.mode, reference: c.reference || '', paidAt: c.paidAt, note: c.note || '',
    customerId: c.customerId ? String(c.customerId) : null, vendorId: c.vendorId ? String(c.vendorId) : null,
    sellerId: c.sellerId ? String(c.sellerId) : null, buyerId: c.buyerId ? String(c.buyerId) : null, reportedBy: c.reportedBy ? String(c.reportedBy) : null,
    flags: (c.flags || []).map(flagView), files: (c.files || []).length,
    razorpay: c.razorpay?.id ? { id: c.razorpay.id, status: c.razorpay.status || null, amount: c.razorpay.amount ?? null, method: c.razorpay.method || null, ok: c.flags?.some((f) => f.code === 'razorpay_ok') || false, error: c.razorpay.error || null, at: c.razorpay.at || null } : null,
    statement: c.statement?.statementId ? { id: String(c.statement.statementId), line: c.statement.line, at: c.statement.at } : null,
    recordedBy: c.recordedBy ? { id: String(c.recordedBy), name: users.get(String(c.recordedBy)) || '—' } : null,
    decidedBy: c.decidedBy ? { id: String(c.decidedBy), name: users.get(String(c.decidedBy)) || '—' } : null,
    decidedAt: c.decidedAt || null, decidedHow: c.decidedHow || null, decisionNote: c.decisionNote || '',
    createdAt: c.createdAt,
  };
}

async function rows(ctx, list) {
  const users = await userNames(ctx.tenantId, list.flatMap((c) => [c.recordedBy, c.decidedBy]));
  return list.map((c) => checkRow(c, users));
}

/** The money records of a check, for its page: what each paid. */
async function moneyOf(ctx, c) {
  if (!c.applied || !c.paymentIds?.length) return [];
  if (c.kind === 'receipt') {
    const list = await Payment.find({ tenantId: ctx.tenantId, _id: { $in: c.paymentIds } }).setOptions({ withDeleted: true }).populate({ path: 'docId', select: 'number' }).lean();
    return list.map((p) => ({ id: String(p._id), amount: p.amount, against: p.docId?.number || null, docId: p.docId?._id ? String(p.docId._id) : null, deleted: Boolean(p.deletedAt) }));
  }
  if (c.kind === 'vendor') {
    const list = await VendorPayment.find({ tenantId: ctx.tenantId, _id: { $in: c.paymentIds } }).setOptions({ withDeleted: true }).lean();
    const bills = await Purchase.find({ tenantId: ctx.tenantId, _id: { $in: list.map((p) => p.purchaseId).filter(Boolean) } }).setOptions({ withDeleted: true }).select('number billNo').lean();
    const bill = new Map(bills.map((b) => [String(b._id), b]));
    return list.map((p) => {
      const b = p.purchaseId ? bill.get(String(p.purchaseId)) : null;
      return { id: String(p._id), amount: p.amount, against: b ? (b.billNo ? `${b.number} (bill ${b.billNo})` : b.number) : p.orderId ? 'Order advance' : null, docId: b ? String(b._id) : null, deleted: Boolean(p.deletedAt) };
    });
  }
  const list = await asCompany(() => TradePayment.find({ tenantId: ctx.tenantId, _id: { $in: c.paymentIds } }).lean());
  return list.flatMap((p) => [
    ...(p.allocations || []).map((a) => ({ id: String(p._id), amount: a.amount, against: a.number, docId: a.transferId ? String(a.transferId) : null, deleted: Boolean(p.reversedAt) })),
    ...(p.unallocated ? [{ id: String(p._id), amount: p.unallocated, against: null, docId: null, deleted: Boolean(p.reversedAt) }] : []),
  ]);
}

/** A check's page: its row, the proof files (signed links), its money records and the bills it is for. */
async function checkDetail(ctx, c, { reporter = false } = {}) {
  const [row] = await rows(ctx, [c]);
  const fileIds = (c.files || []).map((f) => f.fileId);
  // Files of a partner's report were uploaded by the partner: shown once the reader's access is checked.
  const files = await asCompany(() => loadFiles(ctx, fileIds));
  const [money, docs] = await Promise.all([
    moneyOf(ctx, c),
    c.kind === 'trade'
      ? asCompany(() => TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: c.transferIds || [] } }).select('number').lean())
      : asCompany(() => BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: c.docIds || [] } }).select('number').lean()),
  ]);
  const out = { ...row, files, money, docs: docs.map((d) => ({ id: String(d._id), number: d.number })) };
  if (reporter) {
    out.flags = out.flags.filter((f) => REPORTER_FLAGS.includes(f.code));
    delete out.recordedBy; delete out.razorpay; delete out.statement;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Staff: the queue

const TABS = {
  waiting: { state: 'waiting' },
  flagged: { state: 'flagged' },
  verified: { state: 'verified' },
  rejected: { state: 'rejected' },
  // Reported from the partner portal, not yet verified (the money is not recorded).
  reports: { applied: false, state: { $in: OPEN } },
};

export async function listChecks(ctx, q) {
  const base = { tenantId: ctx.tenantId, removedAt: null, kind: q.kind || { $in: STAFF_KINDS } };
  if (q.mode) base.mode = q.mode;
  if (q.from || q.to) base.paidAt = { ...(q.from ? { $gte: new Date(`${q.from}T00:00:00+05:30`) } : {}), ...(q.to ? { $lt: new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + 864e5) } : {}) };
  if (q.q) {
    const key = String(q.q).toUpperCase().replace(/[^A-Z0-9]/g, '');
    base.$or = [{ partyName: { $regex: escapeRegex(q.q), $options: 'i' } }, ...(key.length >= 4 ? [{ refKey: { $regex: escapeRegex(key) } }] : []), { reference: { $regex: escapeRegex(q.q), $options: 'i' } }];
  }
  const f = { ...base, ...TABS[q.tab || 'waiting'] };
  const paging = parsePaging(q);
  const [list, total, byState, reports] = await Promise.all([
    asCompany(() => PaymentCheck.find(f).sort(q.tab === 'verified' || q.tab === 'rejected' ? { decidedAt: -1, _id: -1 } : { paidAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean()),
    asCompany(() => PaymentCheck.countDocuments(f)),
    asCompany(() => PaymentCheck.aggregate([{ $match: base }, { $group: { _id: '$state', n: { $sum: 1 }, amount: { $sum: '$amount' } } }])),
    asCompany(() => PaymentCheck.countDocuments({ ...base, ...TABS.reports })),
  ]);
  const counts = Object.fromEntries(['waiting', 'flagged', 'verified', 'rejected'].map((s) => {
    const x = byState.find((b) => b._id === s);
    return [s, { n: x?.n || 0, amount: x?.amount || 0 }];
  }));
  return { data: await rows(ctx, list), meta: { ...pageMeta(total, paging), counts: { ...counts, reports: { n: reports } } } };
}

async function staffCheck(ctx, id) {
  const c = await asCompany(() => PaymentCheck.findOne({ tenantId: ctx.tenantId, _id: assertId(id), removedAt: null }));
  if (!c) throw ApiError.notFound('Payment check not found');
  return c;
}

export async function getCheck(ctx, id) {
  return checkDetail(ctx, await staffCheck(ctx, id));
}

/** The checks of these money records (a receipt or vendor payment's page shows its check). */
export async function checksOf(ctx, kind, paymentIds) {
  const list = await asCompany(() => PaymentCheck.find({ tenantId: ctx.tenantId, kind, paymentIds: { $in: paymentIds.map(assertId) } }).lean());
  return rows(ctx, list);
}

/** A person verifies: the money came in (or went out). A report is recorded now, as verified. */
export async function verifyCheck(ctx, id, { note } = {}) {
  const c = await staffCheck(ctx, id);
  if (c.kind === 'trade') throw ApiError.forbidden('A payment between partners is verified by the distributor that was paid');
  if (c.state === 'verified') throw ApiError.conflict('This payment is verified already');
  if (c.state === 'rejected') throw ApiError.conflict('This payment was rejected');
  if (!c.applied) {
    // A partner's report: the receipts are made now, onto the invoices it named that are still open.
    const open = await BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: c.docIds || [] }, customerId: c.customerId, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } }).select('_id').lean();
    const docIds = (c.docIds || []).map(String).filter((x) => open.some((d) => String(d._id) === x));
    await receiveAcross(ctx, String(c.customerId), {
      amount: c.amount, mode: c.mode, reference: c.reference, date: c.paidAt, docIds, note: c.note || 'Reported from the partner portal',
    }, { fromCheck: c._id, decisionNote: note });
  } else {
    const done = await asCompany(() => PaymentCheck.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: c._id, state: { $in: OPEN } },
      { $set: { state: 'verified', decidedBy: ctx.userId, decidedAt: new Date(), decidedHow: 'person', ...(note ? { decisionNote: note } : {}) } },
      { returnDocument: 'after' },
    ));
    if (!done) throw ApiError.conflict('This payment was decided a moment ago. Refresh and look again.');
  }
  await audit(ctx, 'payment.check.verify', { entity: 'PaymentCheck', entityId: c._id, summary: `Verified ${describeCheck(c)}` });
  changed(ctx);
  return getCheck(ctx, id);
}

/** Takes the money of a check off again (inside the caller's transaction). */
async function reverse(ctx, c, reason, session) {
  if (!c.applied) return;
  if (c.kind === 'receipt') {
    const list = await Payment.find({ tenantId: ctx.tenantId, _id: { $in: c.paymentIds } }).session(session);
    for (const p of list) await undoReceipt(ctx, p, session);
  } else if (c.kind === 'vendor') {
    const list = await VendorPayment.find({ tenantId: ctx.tenantId, _id: { $in: c.paymentIds } }).session(session);
    for (const p of list) await undoVendorPayment(ctx, p, session);
  } else {
    await asCompany(async () => {
      const list = await TradePayment.find({ tenantId: ctx.tenantId, _id: { $in: c.paymentIds }, reversedAt: null }).session(session);
      for (const p of list) {
        for (const a of p.allocations || []) {
          const t = await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: a.transferId }).session(session);
          if (t) { t.paid = Math.max(0, (t.paid || 0) - a.amount); await t.save({ session }); }
        }
        p.reversedAt = new Date(); p.reversedBy = ctx.userId; p.reverseReason = reason;
        await p.save({ session });
      }
    });
  }
}

/**
 * Rejected: the reference or the proof did not hold up (or a cheque bounced). The money is reversed
 * in the same transaction. The reference stays used (it was used on this payment) unless `release`:
 * the reference was mistyped and the right payment may use it.
 */
async function rejectIn(ctx, c, { reason, release }) {
  await withTxn(async (session) => {
    const done = await asCompany(() => PaymentCheck.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: c._id, state: { $ne: 'rejected' }, removedAt: null },
      { $set: { state: 'rejected', decidedBy: ctx.userId, decidedAt: new Date(), decidedHow: 'person', decisionNote: reason } },
      { session, returnDocument: 'after' },
    ));
    if (!done) throw ApiError.conflict('This payment was decided a moment ago. Refresh and look again.');
    await reverse(ctx, c, reason, session);
    if (release) await asCompany(() => PaymentReference.deleteMany({ tenantId: ctx.tenantId, checkId: c._id }, { session }));
  });
}

export async function rejectCheck(ctx, id, { reason, release = false }) {
  const c = await staffCheck(ctx, id);
  if (c.kind === 'trade') throw ApiError.forbidden('A payment between partners is decided by the distributor that was paid');
  if (c.state === 'rejected') throw ApiError.conflict('This payment was rejected already');
  await rejectIn(ctx, c, { reason, release });
  await audit(ctx, 'payment.check.reject', { entity: 'PaymentCheck', entityId: c._id, summary: `Rejected ${describeCheck(c)}${c.applied ? ' and reversed it' : ''}: ${reason}` });
  if (c.reportedBy) {
    await tellPartner(ctx.tenantId, { _id: c.reportedBy }, { type: 'portal.payment', title: `Payment not accepted: ${rs(c.amount)}`, body: `${ctx.tenantName} did not accept your payment of ${rs(c.amount)} (${c.mode}${c.reference ? `, ${c.reference}` : ''}): ${reason}`, link: '/portal/money?tab=checks' });
  } else if (c.recordedBy && !sameId(c.recordedBy, ctx.userId)) {
    // The person who recorded it is told, by the permission they recorded it with (a receipt: payments; a vendor payment: purchases.edit).
    // The Payment checks tab is for those who verify payments: anyone else gets the news without a link to a tab they cannot open.
    await asCompany(async () => {
      const opens = await userHasPermission(ctx.tenantId, c.recordedBy, 'payments.verify', { crossTenant: true });
      await notify(ctx.tenantId, c.recordedBy, {
        type: 'payment.check', needs: RECORDERS[c.kind] || RECORDERS.receipt, title: `A payment you recorded was rejected`, body: `${describeCheck(c)}: ${reason}${c.applied ? ' It was reversed.' : ''}`,
        ...(opens ? { link: `/billing?tab=checks&check=${c._id}` } : {}),
      });
    });
  }
  changed(ctx);
  return getCheck(ctx, id);
}

/** Proof attached after the payment was saved: the check is looked at again. */
async function addProof(ctx, c, fileIds, source) {
  if (c.state === 'rejected') throw ApiError.conflict('This payment was rejected');
  const have = new Set((c.files || []).map((f) => String(f.fileId)));
  const fresh = (await proofFiles(ctx, fileIds, source)).filter((f) => !have.has(String(f.fileId)));
  if ((c.files || []).length + fresh.length > 5) throw ApiError.badRequest('A payment has at most 5 proof files');
  if (!fresh.length) return;
  await asCompany(async () => {
    const files = [...(c.files || []), ...fresh];
    const same = await PaymentCheck.find({ tenantId: ctx.tenantId, _id: { $ne: c._id }, 'files.sha256': { $in: files.map((f) => f.sha256) } }).sort({ createdAt: 1 }).limit(1).lean();
    const flags = (c.flags || []).filter((f) => !['no_proof', 'proof_reused'].includes(f.code)).map(flagView);
    if (same.length) flags.push({ code: 'proof_reused', level: 'bad', message: source === 'portal' ? 'This proof file was already sent for another payment.' : `The same proof file is on ${describeCheck(same[0])}.` });
    const state = OPEN.includes(c.state) ? (isBad(flags) ? 'flagged' : 'waiting') : c.state;
    const done = await PaymentCheck.findOneAndUpdate({ tenantId: ctx.tenantId, _id: c._id, state: c.state, updatedAt: c.updatedAt }, { $set: { files, flags, state } });
    if (!done) throw ApiError.conflict('This payment changed a moment ago. Refresh and try again.');
    await FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: fresh.map((f) => f.fileId) }, 'ref.kind': { $ne: 'PaymentCheck' } }, { $set: { ref: { kind: 'PaymentCheck', id: c._id } } });
  });
}

export async function attachProof(ctx, id, { fileIds }) {
  const c = await staffCheck(ctx, id);
  await addProof(ctx, c, fileIds, 'staff');
  await audit(ctx, 'payment.check.proof', { entity: 'PaymentCheck', entityId: c._id, summary: `Added proof to ${describeCheck(c)}` });
  changed(ctx);
  return getCheck(ctx, id);
}

// ------------------------------------------------------------------------------------------------
// A reference checked while it is typed (a payment dialog): its format, and whether it is used.

export async function checkReference(ctx, { mode, reference, partyId }) {
  const ref = readReference(mode, reference);
  if (!ref.key) return { ok: true, key: null, hint: null, used: null };
  let used = null;
  if (registered(ref)) {
    const hit = await asCompany(() => PaymentReference.findOne({ tenantId: ctx.tenantId, group: ref.group, key: registerKey(ref, partyId || ctx.tenantId) }).lean());
    const other = hit && await asCompany(() => PaymentCheck.findOne({ tenantId: ctx.tenantId, _id: hit.checkId }).lean());
    if (hit) used = other ? { checkId: String(other._id), what: describeCheck(other), state: other.state } : { checkId: null, what: 'another payment', state: null };
  }
  return { ok: ref.ok, key: ref.key, group: ref.group, hint: ref.hint, used };
}

// ------------------------------------------------------------------------------------------------
// Settings: the Super Admin's rules for proof, and the company's own Razorpay keys.

export async function getSettings(ctx) {
  const s = await getCheckSettings(ctx.tenantId);
  // The Razorpay key id for Finance only (never the secret).
  const finance = ctx.permissions?.has('payments.verify');
  return { proofFor: s.proofFor, refuseWithoutProof: s.refuseWithoutProof, razorpay: { keyId: finance ? s.razorpayKeyId : '', secretSet: Boolean(s.razorpaySecretEnc) }, canEdit: ctx.roleKey === 'tenant_admin' };
}

export async function updateSettings(ctx, body) {
  if (ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only the Super Admin changes the payment check rules');
  const set = { updatedBy: ctx.userId };
  if (body.proofFor) set.proofFor = body.proofFor;
  if (body.refuseWithoutProof !== undefined) set.refuseWithoutProof = body.refuseWithoutProof;
  let test = null;
  if (body.razorpayKeyId === '' || body.razorpaySecret === '') {
    set.razorpayKeyId = ''; set.razorpaySecretEnc = '';
  } else if (body.razorpayKeyId || body.razorpaySecret) {
    const cur = await getCheckSettings(ctx.tenantId);
    if (!body.razorpaySecret && !cur.razorpaySecretEnc) throw ApiError.badRequest('Enter the key secret with the key id');
    if (body.razorpaySecret && !(body.razorpayKeyId || cur.razorpayKeyId)) throw ApiError.badRequest('Enter the key id with the key secret');
    const keyId = body.razorpayKeyId || cur.razorpayKeyId;
    if (body.razorpaySecret) {
      // The keys are tried on a payment id that cannot exist: Razorpay says "not found" to good keys.
      const r = await razorpay.fetchPayment(keyId, body.razorpaySecret, 'pay_000000000000AA');
      if (r.error && /refused the keys/.test(r.error)) throw ApiError.badRequest('Razorpay refused these keys. Copy the key id and secret again from the Razorpay dashboard (Settings › API keys).');
      test = r.error ? 'unreachable' : 'ok';
      set.razorpaySecretEnc = encrypt(body.razorpaySecret);
    }
    set.razorpayKeyId = keyId;
  }
  await asCompany(() => PaymentCheckSettings.updateOne({ tenantId: ctx.tenantId, singleton: true }, { $set: set }, { upsert: true }));
  await audit(ctx, 'payment.check.settings', { entity: 'PaymentCheckSettings', summary: `Changed the payment check rules${set.razorpaySecretEnc !== undefined ? ' (Razorpay keys)' : ''}` });
  return { ...(await getSettings(ctx)), ...(test ? { razorpayTest: test } : {}) };
}

// ------------------------------------------------------------------------------------------------
// The partner portal: a distributor or dealer reports a payment it made; a distributor decides the
// payments its dealers report to it (and looks at those it recorded itself).

async function partnerNameOf(ctx, id) {
  return (await partnerNames(ctx.tenantId, [id])).get(String(id))?.name || '—';
}

async function portalRows(ctx, list, p) {
  const names = await partnerNames(ctx.tenantId, list.flatMap((c) => [c.sellerId, c.buyerId]));
  const out = await rows(ctx, list);
  return out.map((r, i) => {
    const c = list[i];
    const mine = sameId(c.buyerId, p.id);
    const x = {
      ...r,
      to: c.kind === 'trade' ? { id: String(c.sellerId), name: names.get(String(c.sellerId))?.name || '—' } : { id: null, name: ctx.tenantName || 'The company' },
      from: { id: String(c.buyerId), name: names.get(String(c.buyerId))?.name || '—' },
      side: mine ? 'mine' : 'to_me',
    };
    delete x.recordedBy; delete x.customerId; delete x.vendorId; delete x.statement;
    if (mine) { x.flags = x.flags.filter((f) => REPORTER_FLAGS.includes(f.code)); delete x.razorpay; }
    return x;
  });
}

/** side mine: payments this partner made (reported, or recorded by the distributor it paid); to_me: those its dealers made to it. */
export async function portalChecks(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  if (q.side === 'to_me' && p.kind !== 'distributor') throw ApiError.forbidden('Not available for your account');
  const f = { tenantId: ctx.tenantId, removedAt: null, ...(q.side === 'to_me' ? { kind: 'trade', sellerId: p.id } : { buyerId: p.id }) };
  if (q.state) f.state = q.state;
  const paging = parsePaging(q);
  const [list, total, open] = await Promise.all([
    asCompany(() => PaymentCheck.find(f).sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean()),
    asCompany(() => PaymentCheck.countDocuments(f)),
    asCompany(() => PaymentCheck.countDocuments({ ...f, state: { $in: OPEN } })),
  ]);
  return { data: await portalRows(ctx, list, p), meta: { ...pageMeta(total, paging), open } };
}

async function portalCheck(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  const c = await asCompany(() => PaymentCheck.findOne({ tenantId: ctx.tenantId, _id: assertId(id), removedAt: null, $or: [{ buyerId: p.id }, { kind: 'trade', sellerId: p.id }] }));
  if (!c) throw ApiError.notFound('Payment not found');
  return { p, c, mine: sameId(c.buyerId, p.id) };
}

export async function getPortalCheck(ctx, id) {
  const { p, c, mine } = await portalCheck(ctx, id);
  const [row] = await portalRows(ctx, [c], p);
  const d = await checkDetail(ctx, c, { reporter: mine });
  return { ...d, ...row, files: d.files, money: d.money, docs: d.docs };
}

/**
 * A partner reports a payment it made: to the company (`to: 'company'`, onto its invoices) or, a
 * dealer, to a distributor it buys from (onto that distributor's sales). It needs proof (not for
 * cash) and counts only once the receiving side verifies it. Its reference is taken at once: the
 * same reference cannot be reported or recorded again.
 */
export async function reportPayment(ctx, input) {
  const p = me(ctx, 'distributor', 'dealer');
  const toCompany = input.to === 'company';
  let spec;
  if (toCompany) {
    if (!p.customerId) throw ApiError.badRequest('Your account with the company is not set up for payments yet. Ask the company.');
    let docIds = [];
    if (input.docIds?.length) {
      const want = [...new Set(input.docIds.map(String))];
      const open = await BillingDoc.find({ tenantId: ctx.tenantId, _id: { $in: want.map(assertId) }, customerId: p.customerId, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] } }).select('_id').lean();
      if (open.length !== want.length) throw ApiError.badRequest('Choose open invoices of the company to you only');
      docIds = want;
    }
    spec = { kind: 'receipt', customerId: p.customerId, buyerId: p.id, docIds };
  } else {
    if (p.kind !== 'dealer') throw ApiError.forbidden('A distributor reports payments to the company only');
    const link = await asCompany(() => TradeLink.findOne({ tenantId: ctx.tenantId, distributorId: assertId(input.to), dealerId: p.id }).lean());
    if (!link) throw ApiError.badRequest('You do not buy from this distributor');
    let transferIds = [];
    if (input.transferIds?.length) {
      const want = [...new Set(input.transferIds.map(String))];
      const open = await TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: want.map(assertId) }, sellerId: link.distributorId, buyerId: p.id, state: { $ne: 'cancelled' } }).select('_id').lean();
      if (open.length !== want.length) throw ApiError.badRequest('Choose sales of this distributor to you only');
      transferIds = want;
    }
    spec = { kind: 'trade', sellerId: link.distributorId, buyerId: p.id, transferIds };
  }
  const me2 = await asCompany(() => TradePartner.findOne({ tenantId: ctx.tenantId, _id: p.id }).select('name customerId').lean());
  // A cheque number is kept per payer, by its customer record with the company.
  const prep = await prepareCheck(ctx, { mode: input.mode, reference: input.reference, amount: input.amount, fileIds: input.proofFileIds, source: 'portal', partyId: me2?.customerId || p.id, report: true });
  const check = await withTxn((session) => saveCheck(ctx, prep, {
    ...spec, applied: false, paymentIds: [], reportedBy: p.id, partyName: me2?.name || 'Partner', amount: input.amount, paidAt: input.date || new Date(), note: input.note,
  }, session));
  await audit(ctx, 'payment.report', { entity: 'PaymentCheck', entityId: check._id, summary: `${me2?.name || 'A partner'} reported paying ${toCompany ? 'the company' : 'its distributor'} ${rs(input.amount)} (${input.mode})` });
  const notice = { type: 'payment.report', title: `${me2?.name || 'A partner'} reported a payment of ${rs(input.amount)}`, body: `${input.mode}${input.reference ? `, ${input.reference}` : ''}. Check the proof and verify it: it counts once verified.` };
  // To the company: those who verify payments in the branch of the payer's customer record, and the roles that cover every branch.
  if (toCompany) await tellStaff(ctx.tenantId, 'payments.verify', { ...notice, link: `/billing?tab=checks&check=${check._id}` }, { about: p.id });
  else await tellPartner(ctx.tenantId, { _id: spec.sellerId }, { ...notice, type: 'portal.payment', link: '/portal/money?tab=checks' });
  changed(ctx);
  return getPortalCheck(ctx, String(check._id));
}

/** The partner that reported a payment (or the distributor deciding it) adds proof to it. */
export async function portalProof(ctx, id, { fileIds }) {
  const { c } = await portalCheck(ctx, id);
  await addProof(ctx, c, fileIds, 'portal');
  changed(ctx);
  return getPortalCheck(ctx, id);
}

/** A distributor verifies a payment to it: a dealer's report is recorded now (onto the sales it named that are still open). */
export async function portalVerify(ctx, id, { note } = {}) {
  const { c, mine } = await portalCheck(ctx, id);
  if (mine || c.kind !== 'trade') throw ApiError.forbidden('The side that was paid verifies a payment');
  if (c.state === 'verified') throw ApiError.conflict('This payment is verified already');
  if (c.state === 'rejected') throw ApiError.conflict('This payment was rejected');
  if (!c.applied) {
    const open = await TradeTransfer.find({ tenantId: ctx.tenantId, _id: { $in: c.transferIds || [] }, sellerId: c.sellerId, buyerId: c.buyerId, state: { $ne: 'cancelled' } }).lean();
    const due = new Set(open.filter((t) => (t.totals?.grandTotal || 0) - (t.paid || 0) - (t.credited || 0) > 0).map((t) => String(t._id)));
    await recordTradePayment(ctx, {
      buyerId: String(c.buyerId), amount: c.amount, mode: c.mode, reference: c.reference, date: c.paidAt, note: c.note,
      transferIds: (c.transferIds || []).map(String).filter((x) => due.has(x)),
    }, { fromCheck: c._id, decisionNote: note });
  } else {
    const done = await asCompany(() => PaymentCheck.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: c._id, state: { $in: OPEN } },
      { $set: { state: 'verified', decidedBy: ctx.userId, decidedAt: new Date(), decidedHow: 'person', ...(note ? { decisionNote: note } : {}) } },
    ));
    if (!done) throw ApiError.conflict('This payment was decided a moment ago. Refresh and look again.');
    await tellPartner(ctx.tenantId, { _id: c.buyerId }, { type: 'portal.payment', title: `Payment verified: ${rs(c.amount)}`, body: `${await partnerNameOf(ctx, c.sellerId)} verified your payment of ${rs(c.amount)}.`, link: '/portal/money' });
  }
  await audit(ctx, 'payment.check.verify', { entity: 'PaymentCheck', entityId: c._id, summary: `Verified ${describeCheck(c)}` });
  changed(ctx);
  return getPortalCheck(ctx, id);
}

/** A distributor rejects a payment to it: a recorded one comes off the sales it paid. */
export async function portalReject(ctx, id, { reason, release = false }) {
  const { c, mine } = await portalCheck(ctx, id);
  if (mine || c.kind !== 'trade') throw ApiError.forbidden('The side that was paid decides a payment');
  if (c.state === 'rejected') throw ApiError.conflict('This payment was rejected already');
  await rejectIn(ctx, c, { reason, release });
  await audit(ctx, 'payment.check.reject', { entity: 'PaymentCheck', entityId: c._id, summary: `Rejected ${describeCheck(c)}${c.applied ? ' and reversed it' : ''}: ${reason}` });
  await tellPartner(ctx.tenantId, { _id: c.buyerId }, {
    type: 'portal.payment', title: `Payment not accepted: ${rs(c.amount)}`,
    body: `${await partnerNameOf(ctx, c.sellerId)} did not accept your payment of ${rs(c.amount)} (${c.mode}${c.reference ? `, ${c.reference}` : ''}): ${reason}${c.applied ? ' It no longer counts on your account.' : ''}`,
    link: '/portal/money?tab=checks',
  });
  changed(ctx);
  return getPortalCheck(ctx, id);
}


const PROOF_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
/** A proof file uploaded from the partner portal (a screenshot, a photo of a receipt, a statement PDF). */
export async function uploadPortalProof(ctx, file) {
  if (!file) throw ApiError.badRequest('Attach the proof in the "file" field');
  if (!PROOF_TYPES.includes(String(file.mimetype).split(';')[0].trim().toLowerCase())) throw ApiError.badRequest('Upload the proof as a photo (JPEG, PNG or WebP) or a PDF');
  const f = await savePortalFile(ctx, partnerOrigin(ctx), { buffer: file.buffer, name: file.originalname, mime: file.mimetype, purpose: 'portal.payment' });
  return { id: String(f._id), name: f.name, mime: f.mime, size: f.size };
}

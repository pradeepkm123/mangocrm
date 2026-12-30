import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { decrypt, sha256Buffer } from '../../utils/crypto.js';
import { assertFiles, readFileBuffer } from '../../services/files.service.js';
import { FileObject } from '../../models/index.js';
import { PaymentCheck, PaymentReference, PaymentCheckSettings } from './model.js';
import { readReference, registerKey, registered, needsProof, needsReference } from './refs.js';
import { razorpay } from './razorpay.js';

/**
 * The checks every way of recording money goes through (receipts, vendor payments, payments between
 * partners, payments a partner reports). Two steps, so nothing slow runs inside a transaction:
 * 1. prepareCheck, before the transaction: the reference, the proof files, Razorpay;
 * 2. saveCheck, inside it, after the money records: the check and the reference in the register (its
 *    unique index refuses a reference used before, even by a payment saved at the same moment).
 * Only models and utilities are imported here, so billing, procurement and partners can call it.
 */

export const STAFF_PROOF = 'payment.proof';
export const PORTAL_PROOF = 'portal.payment';
const rs = (p) => `₹${((p || 0) / 100).toLocaleString('en-IN')}`;
const day = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

export async function getCheckSettings(tenantId) {
  const s = await asCompany(() => PaymentCheckSettings.findOne({ tenantId }).lean());
  return { proofFor: s?.proofFor || 'non_cash', refuseWithoutProof: Boolean(s?.refuseWithoutProof), razorpayKeyId: s?.razorpayKeyId || '', razorpaySecretEnc: s?.razorpaySecretEnc || '' };
}

/** "a receipt from Acme Traders, ₹5,000 on 12 Dec 2026": how staff are told which payment it was. */
export function describeCheck(c) {
  const what = c.kind === 'vendor' ? `a payment to ${c.partyName}` : c.kind === 'trade' ? `a payment from ${c.partyName}` : `a receipt from ${c.partyName}`;
  return `${what}, ${rs(c.amount)} on ${day(c.paidAt)}${c.applied ? '' : ' (reported, not yet verified)'}`;
}

/** The proof files sent with a payment, with each file's SHA-256 (worked out once for older uploads). */
export async function proofFiles(ctx, fileIds, source) {
  if (!fileIds?.length) return [];
  const files = await assertFiles(ctx, fileIds, { purpose: source === 'portal' ? PORTAL_PROOF : STAFF_PROOF });
  const out = [];
  for (const f of files) {
    let hash = f.sha256;
    if (!hash) {
      hash = sha256Buffer((await readFileBuffer(ctx, f._id)).buffer);
      await asCompany(() => FileObject.updateOne({ tenantId: ctx.tenantId, _id: f._id }, { $set: { sha256: hash } }));
    }
    out.push({ fileId: f._id, name: f.name, mime: f.mime, size: f.size, sha256: hash });
  }
  return out;
}

/** Refused: the reference is in the register already. Staff are told which payment has it; a partner is not. */
async function usedError(ctx, group, key, source) {
  const ref = await asCompany(() => PaymentReference.findOne({ tenantId: ctx.tenantId, group, key }).lean());
  const other = ref && await asCompany(() => PaymentCheck.findOne({ tenantId: ctx.tenantId, _id: ref.checkId }).lean());
  const msg = source === 'portal' || !other
    ? 'This transaction reference is already used on another payment. Check the number, or ask the company.'
    : `This reference is already used on ${describeCheck(other)}. A transaction reference is used once.`;
  return new ApiError(409, 'REFERENCE_USED', msg, source === 'portal' || !other ? undefined : { checkId: String(other._id) });
}

/**
 * Step 1, before the transaction. `source` is 'staff' or 'portal' (a partner's own login); `partyId`
 * is whoever wrote the cheque (cheque numbers are kept per party). Refuses: a reference already in the
 * register; no proof where proof is needed (always for a partner's report, by the company's rule for staff).
 */
export async function prepareCheck(ctx, { mode, reference, amount, fileIds, source = 'staff', partyId, report = false }) {
  const settings = await getCheckSettings(ctx.tenantId);
  const ref = readReference(mode, reference);
  const flags = [];
  if (needsReference(mode) && !ref.key) flags.push({ code: 'no_reference', level: 'bad', message: 'No transaction reference: it cannot be matched to the bank statement.' });
  if (ref.key && !ref.ok) flags.push({ code: 'bad_format', level: 'bad', message: `The reference does not look like a ${mode} reference. ${ref.hint}` });
  if (registered(ref) && await asCompany(() => PaymentReference.exists({ tenantId: ctx.tenantId, group: ref.group, key: registerKey(ref, partyId) }))) {
    throw await usedError(ctx, ref.group, registerKey(ref, partyId), source);
  }
  const files = await proofFiles(ctx, fileIds, source);
  // A partner's report always needs proof of a non-cash payment; staff by the company's rule.
  const needed = report ? mode !== 'Cash' || settings.proofFor === 'all' : needsProof(settings.proofFor, mode);
  if (needed && !files.length) {
    if (report || settings.refuseWithoutProof) throw new ApiError(400, 'PROOF_REQUIRED', 'Attach the proof of payment: a screenshot, a bank statement or a receipt photo.');
    flags.push({ code: 'no_proof', level: 'bad', message: 'No proof of payment attached.' });
  }
  if (files.length) {
    const same = await asCompany(() => PaymentCheck.find({ tenantId: ctx.tenantId, 'files.sha256': { $in: files.map((f) => f.sha256) } }).sort({ createdAt: 1 }).limit(3).lean());
    if (same.length) flags.push({ code: 'proof_reused', level: 'bad', message: source === 'portal' ? 'This proof file was already sent for another payment.' : `The same proof file is on ${describeCheck(same[0])}.` });
  }
  let rzp = null;
  if (ref.group === 'razorpay') {
    if (!settings.razorpayKeyId || !settings.razorpaySecretEnc) {
      flags.push({ code: 'razorpay_unchecked', level: 'info', message: 'A Razorpay payment id: not looked up, the company’s Razorpay keys are not set.' });
    } else {
      const r = await razorpay.fetchPayment(settings.razorpayKeyId, decrypt(settings.razorpaySecretEnc), ref.key);
      rzp = { id: ref.key, at: new Date() };
      if (r.error) {
        rzp.error = r.error;
        flags.push({ code: 'razorpay_unchecked', level: 'info', message: `Not looked up: ${r.error}.` });
      } else if (r.notFound) {
        rzp.error = 'not found';
        flags.push({ code: 'razorpay_failed', level: 'bad', message: 'Razorpay has no payment with this id in the company’s account.' });
      } else {
        Object.assign(rzp, { status: r.payment.status, amount: r.payment.amount, method: r.payment.method });
        if (r.payment.currency && r.payment.currency !== 'INR') flags.push({ code: 'razorpay_failed', level: 'bad', message: `Razorpay has this payment in ${r.payment.currency}, not INR.` });
        else if (r.payment.status !== 'captured') flags.push({ code: 'razorpay_failed', level: 'bad', message: `Razorpay says this payment is ${r.payment.status}, not captured.` });
        else if (r.payment.amount !== amount) flags.push({ code: 'razorpay_failed', level: 'bad', message: `Razorpay captured ${rs(r.payment.amount)}, not ${rs(amount)}.` });
        else { rzp.ok = true; flags.push({ code: 'razorpay_ok', level: 'info', message: `Razorpay: captured, ${rs(amount)}${r.payment.method ? ` by ${r.payment.method}` : ''}.` }); }
      }
    }
  }
  if (report) flags.push({ code: 'reported', level: 'info', message: 'Reported by the partner: it counts once it is verified.' });
  return { mode, reference: reference ? String(reference).trim() : undefined, ref, files, flags, razorpay: rzp, source, partyId: partyId ? String(partyId) : null };
}

const DIRECTION = { receipt: 'in', vendor: 'out', trade: 'none' };

/**
 * Step 2, inside the transaction that records the money. spec: { kind, applied, paymentIds,
 * customerId | vendorId | sellerId + buyerId, reportedBy, partyName, amount, paidAt, note, docIds,
 * transferIds, fromCheck }. With fromCheck (a partner's report being verified) that check gets the
 * money records and is verified; its reference is in the register already.
 */
export async function saveCheck(ctx, prep, spec, session) {
  return asCompany(async () => {
    const now = new Date();
    if (spec.fromCheck) {
      const c = await PaymentCheck.findOneAndUpdate(
        { tenantId: ctx.tenantId, _id: spec.fromCheck, applied: false, state: { $in: ['waiting', 'flagged'] } },
        { $set: { applied: true, paymentIds: spec.paymentIds, state: 'verified', decidedBy: ctx.userId, decidedAt: now, decidedHow: 'person', ...(spec.decisionNote ? { decisionNote: spec.decisionNote } : {}) } },
        { session, returnDocument: 'after' },
      );
      if (!c) throw ApiError.conflict('This payment was decided a moment ago. Refresh and look again.');
      return c;
    }
    const bad = prep.flags.some((f) => f.level === 'bad');
    const auto = !bad && prep.razorpay?.ok && spec.applied !== false;
    const [c] = await PaymentCheck.create([{
      tenantId: ctx.tenantId, kind: spec.kind, applied: spec.applied !== false, source: prep.source, direction: DIRECTION[spec.kind],
      state: bad ? 'flagged' : auto ? 'verified' : 'waiting', ...(auto ? { decidedAt: now, decidedHow: 'razorpay' } : {}),
      paymentIds: spec.paymentIds || [], customerId: spec.customerId || null, vendorId: spec.vendorId || null,
      sellerId: spec.sellerId || null, buyerId: spec.buyerId || null, reportedBy: spec.reportedBy || null, partyName: spec.partyName,
      amount: spec.amount, mode: prep.mode, reference: prep.reference, refKey: prep.ref.key, refGroup: prep.ref.group, paidAt: spec.paidAt || now,
      note: spec.note, docIds: spec.docIds || [], transferIds: spec.transferIds || [], files: prep.files, flags: prep.flags,
      ...(prep.razorpay ? { razorpay: prep.razorpay } : {}), recordedBy: ctx.userId,
    }], { session });
    if (registered(prep.ref)) {
      const key = registerKey(prep.ref, prep.partyId);
      try {
        await PaymentReference.create([{ tenantId: ctx.tenantId, group: prep.ref.group, key, checkId: c._id }], { session });
      } catch (err) {
        if (err?.code === 11000) throw await usedError(ctx, prep.ref.group, key, prep.source);
        throw err;
      }
    }
    // The proof files now belong to the check.
    if (prep.files.length) await FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: prep.files.map((f) => f.fileId) }, 'ref.kind': { $ne: 'PaymentCheck' } }, { $set: { ref: { kind: 'PaymentCheck', id: c._id } } }, { session });
    return c;
  });
}

/**
 * Money records deleted the ordinary way (a payment entered by mistake): they leave their check; a
 * check with none left leaves the queue and frees its reference for the corrected entry.
 */
export async function paymentsRemoved(ctx, kind, ids, session) {
  if (!ids?.length) return;
  await asCompany(async () => {
    const keep = new Set(ids.map(String));
    const checks = await PaymentCheck.find({ tenantId: ctx.tenantId, kind, paymentIds: { $in: ids } }).session(session);
    for (const c of checks) {
      c.paymentIds = c.paymentIds.filter((x) => !keep.has(String(x)));
      if (!c.paymentIds.length) {
        c.removedAt = new Date();
        await PaymentReference.deleteMany({ tenantId: ctx.tenantId, checkId: c._id }, { session });
      }
      await c.save({ session });
    }
  });
}

/** A payment row split in two (part of an advance went onto a bill): the new part is on the same check. */
export async function paymentSplit(ctx, kind, fromId, newId, session) {
  await asCompany(() => PaymentCheck.updateOne({ tenantId: ctx.tenantId, kind, paymentIds: fromId }, { $addToSet: { paymentIds: newId } }, { session }));
}

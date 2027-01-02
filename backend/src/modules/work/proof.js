import { Task, BillingDoc, Payment, Lead, Service } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { assertFiles, linkFiles } from '../../services/files.service.js';

/**
 * Proof a to-do's giver can ask for. Record proofs are checked against MangoFlo's own records, so no
 * one has to check them; a photo, a document or the customer's reply is checked by the giver.
 */
export const PROOF_NEEDS = ['invoice', 'payment', 'dispatch', 'photo', 'document', 'customer_reply'];
export const RECORD_PROOFS = ['invoice', 'payment', 'dispatch'];
export const PROOF_LABEL = {
  invoice: 'the invoice', payment: 'the payment', dispatch: 'the delivered challan',
  photo: 'a photo', document: 'a document', customer_reply: 'the customer’s reply',
};

const same = (a, b) => a != null && b != null && String(a) === String(b);
const OPEN_DOC = { $nin: ['Draft', 'Cancelled', 'Rejected'] };

/** One line of the to-do's history (kept to the last 50). */
export function pushHistory(t, ctx, what) {
  t.history = [...(t.history || []), { at: new Date(), by: ctx.userId || null, byName: ctx.userName || 'Mango', what: String(what).slice(0, 300) }].slice(-50);
}

/** What still has to be finished first: open sub-tasks and the open to-dos this one waits for. */
export async function openDependencies(ctx, t) {
  const [subs, waits] = await Promise.all([
    Task.find({ tenantId: ctx.tenantId, parentId: t._id, done: false }).select('title').limit(10).lean(),
    t.blockedBy?.length ? Task.find({ tenantId: ctx.tenantId, _id: { $in: t.blockedBy }, done: false }).select('title').limit(10).lean() : [],
  ]);
  return { subs, waits };
}

/** Refuses to finish a to-do while its sub-tasks or the to-dos it waits for are open. */
export async function assertCanFinish(ctx, t) {
  const { subs, waits } = await openDependencies(ctx, t);
  if (subs.length) throw ApiError.conflict(`Finish its ${subs.length === 1 ? 'sub-task' : `${subs.length} sub-tasks`} first: ${subs.map((s) => `“${s.title}”`).join(', ')}`);
  if (waits.length) throw ApiError.conflict(`This waits for ${waits.map((s) => `“${s.title}”`).join(', ')}, still open`);
}

/**
 * The parent and "waits for" of a new or changed to-do: visible to the person, one level of
 * sub-tasks only, never itself, and never a loop (A waits for B while B waits for A).
 */
export async function checkStructure(ctx, { parentId, blockedBy }, self = null, visible) {
  const out = {};
  if (parentId) {
    const parent = await visible(parentId);
    if (parent.parentId) throw ApiError.badRequest('A sub-task cannot have sub-tasks of its own');
    if (parent.done) throw ApiError.badRequest('That to-do is already done; open it again to add a sub-task');
    out.parentId = parent._id;
  }
  if (blockedBy) {
    const ids = [...new Set(blockedBy.map(String))];
    if (self && ids.includes(String(self._id))) throw ApiError.badRequest('A to-do cannot wait for itself');
    const list = [];
    for (const id of ids) list.push(await visible(id));
    if (self && list.some((b) => (b.blockedBy || []).some((x) => same(x, self._id)))) {
      throw ApiError.badRequest('Those to-dos already wait for this one');
    }
    out.blockedBy = list.map((b) => b._id);
  }
  return out;
}

/** A payment for this to-do: on its invoice, or (no invoice) from its customer, since the to-do was given. */
export async function paymentFor(t, { docId, customerId } = {}) {
  const doc = docId || t.proof?.docId;
  const customer = customerId || (t.related?.kind === 'customer' ? t.related.id : null);
  if (!doc && !customer) return null;
  return Payment.findOne({ tenantId: t.tenantId, ...(doc ? { docId: doc } : { customerId: customer }), receivedAt: { $gte: new Date(t.createdAt.getTime() - 60_000) } }).sort({ receivedAt: 1 });
}

/**
 * Whether a billing document is for the to-do's own customer: its customer, its enquiry (or the
 * customer it became) or its ticket's customer. A to-do about nobody in particular takes any.
 */
async function belongsTo(ctx, t, d) {
  const r = t.related;
  if (!r?.id) return true;
  if (r.kind === 'customer') return same(d.customerId, r.id);
  if (r.kind === 'lead') {
    if (same(d.leadId, r.id)) return true;
    const l = await Lead.findOne({ tenantId: ctx.tenantId, _id: r.id }).select('customerId').lean();
    return Boolean(l?.customerId && same(d.customerId, l.customerId));
  }
  if (r.kind === 'service') {
    if (same(d.serviceId, r.id)) return true;
    const sv = await Service.findOne({ tenantId: ctx.tenantId, _id: r.id }).select('customerId').lean();
    return Boolean(sv && same(d.customerId, sv.customerId));
  }
  return true;
}
const OTHER_CUSTOMER = 'That document is for another customer than this to-do’s. Pick one for the customer it is about';

/**
 * Checks the proof given when someone marks a to-do done. Returns the proof to keep and the check's
 * state: 'verified' (the record shows it), 'waiting_check' (the giver looks at it) or
 * 'waiting_proof' (nothing given yet: the to-do stays open). Throws when what was given is wrong.
 */
export async function checkProof(ctx, t, given = {}) {
  const need = t.proof.need;
  const proof = { ...(t.proof.toObject?.() || t.proof), need };
  if (given.note) proof.note = given.note;
  if (given.docId) proof.docId = assertId(given.docId);
  if (given.fileIds?.length) {
    const files = await assertFiles(ctx, given.fileIds, { purpose: 'task.proof' });
    if (need === 'photo' && files.some((f) => !f.mime.startsWith('image/'))) throw ApiError.badRequest('The proof asked for is a photo');
    proof.fileIds = files.map((f) => f._id);
    // On the to-do from now on: whoever may see it may open them (services/file-guards.js), nobody else.
    await linkFiles(ctx, files, { kind: 'task', id: t._id });
  }
  const bySelf = same(t.createdBy, ctx.userId) && same(t.assigneeId, ctx.userId);

  if (need === 'invoice' || need === 'dispatch') {
    if (!proof.docId) return { state: 'waiting_proof', proof };
    const type = need === 'invoice' ? 'invoice' : 'challan';
    const d = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: proof.docId, type, status: OPEN_DOC }).select('number type delivery customerId leadId serviceId createdAt');
    if (!d) throw ApiError.badRequest(need === 'invoice' ? 'Pick an invoice that has been made (not a draft or cancelled one)' : 'Pick a delivery challan that has been sent');
    if (need === 'dispatch' && !d.delivery?.deliveredAt) throw ApiError.badRequest(`Challan ${d.number} is not marked delivered yet`);
    if (!(await belongsTo(ctx, t, d))) throw ApiError.badRequest(OTHER_CUSTOMER);
    // Made before the to-do was given: it may not be the work asked for, so the giver checks it.
    if (d.createdAt && t.createdAt && d.createdAt.getTime() < t.createdAt.getTime() - 60_000) {
      return { state: 'waiting_check', proof, record: d.number, why: 'it was made before the to-do was given' };
    }
    return { state: 'verified', proof, record: d.number };
  }
  if (need === 'payment') {
    if (proof.docId) {
      const inv = await BillingDoc.findOne({ tenantId: ctx.tenantId, _id: proof.docId, type: 'invoice' }).select('_id customerId leadId serviceId');
      if (!inv) throw ApiError.badRequest('Pick the invoice the payment is for');
      if (!(await belongsTo(ctx, t, inv))) throw ApiError.badRequest(OTHER_CUSTOMER);
    }
    const p = await paymentFor(t, { docId: proof.docId });
    if (!p) {
      if (!proof.docId && t.related?.kind !== 'customer') throw ApiError.badRequest('Pick the invoice the payment is for');
      return { state: 'waiting_proof', proof };
    }
    proof.paymentId = p._id;
    return { state: 'verified', proof };
  }
  // photo, document, customer reply: something has to be given; the giver checks it.
  const has = need === 'customer_reply' ? Boolean(proof.note || proof.fileIds?.length) : Boolean(proof.fileIds?.length);
  if (!has) return { state: 'waiting_proof', proof };
  return { state: bySelf ? 'verified' : 'waiting_check', proof };
}

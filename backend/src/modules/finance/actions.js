import { BillingDoc, Customer, User } from '../../models/index.js';
import { CreditApproval, Vendor } from '../billing-plus/model.js';
import { decideApproval } from '../billing-plus/credit.js';
import { PurchaseRequest, VendorQuote, VendorClaim, VendorNote } from '../procure/models.js';
import { decideRequest } from '../procure/service.js';
import { TradePartner, TradeOrder, ReturnNote, WarrantyClaim } from '../partners/model.js';
import { partnerNames } from '../partners/common.js';
import { rs } from '../partners/notices.js';
import { RewardOrder } from '../rewards/model.js';
import { approveOrder, rejectOrder } from '../rewards/gifts.js';
import { PaymentCheck } from '../payproof/model.js';
import { verifyCheck, rejectCheck } from '../payproof/service.js';
import { PartnerCreditRequest, ActionItem, PRIORITIES } from './model.js';
import { decideCompanyRequest } from './credit.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId, contextForUser } from '../../middleware/auth.js';
import { localDate } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { branchMatch } from '../../models/plugins.js';

/**
 * The action centre (docs/CHANNEL_NETWORK_PLAN.md G3; the brief's 2.2): everything waiting on the
 * company, in one list, from the sources the person may see. Each item is the record itself (a
 * purchase request, a payment check…), waiting for as long as that record is; the centre adds who it
 * is given to, a priority, a due date and remarks (ActionItem). The simple decisions are made here
 * through the same code as their own pages (so the same rules hold); the rest open their page.
 *
 * A source: see (the permission to list it), act (to give it to someone, set its priority and due
 * date; and to decide it, when it is decided here), how it is found (model + filter + oldest first)
 * and how a record reads in the list.
 */

const CAP = 200; // per source: the oldest this many are listed; the count is always the whole number
const DAY = 864e5;
const lines = (items = []) => (items.length === 1 ? items[0].name : `${items[0]?.name || 'Item'} and ${items.length - 1} more`);
const startOfToday = () => new Date(`${localDate()}T00:00:00+05:30`);

/** Names of the partners and vendors the listed records point at, read once per list. */
async function partnersOf(ctx, docs, ...fields) {
  const ids = [...new Set(docs.flatMap((d) => fields.map((f) => d[f]).filter(Boolean).map(String)))];
  return ids.length ? partnerNames(ctx.tenantId, ids) : new Map();
}
async function vendorsOf(ctx, docs) {
  const ids = [...new Set(docs.map((d) => d.vendorId).filter(Boolean).map(String))];
  if (!ids.length) return new Map();
  const rows = await Vendor.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('name').lean();
  return new Map(rows.map((v) => [String(v._id), v.name]));
}

export const SOURCES = [
  {
    key: 'purchase_request', label: 'Purchase requests', see: 'purchases.view', act: 'purchases.edit', decide: 'simple',
    model: PurchaseRequest, filter: () => ({ status: 'pending' }), sort: { createdAt: 1 },
    view: (d) => ({ number: d.number, title: lines(d.items), party: d.requestedByName || (d.source === 'rule' ? 'Reorder rule' : ''), amount: null, since: d.createdAt, hint: d.neededBy ? `Needed by ${d.neededBy}` : null, link: `/billing?tab=buying&pr=${d._id}` }),
    run: (ctx, id, b) => decideRequest(ctx, id, { approve: b.decision === 'approve', note: b.note }),
  },
  {
    key: 'vendor_quote', label: 'Vendor quotations', see: 'purchases.view', act: 'purchases.edit',
    model: VendorQuote, filter: () => ({ status: 'quoted' }), sort: { quotedAt: 1 },
    view: (d) => ({ number: d.number, title: lines(d.items), party: d.vendorSnapshot?.name || '', amount: d.totals?.grandTotal ?? null, since: d.quotedAt || d.updatedAt, hint: d.validUntil ? `Valid until ${d.validUntil}` : null, link: `/billing?tab=buying&rfq=${d._id}` }),
  },
  {
    key: 'credit_request', label: 'Credit increase requests', see: 'billing.view', act: 'billing.approve', decide: 'credit',
    model: PartnerCreditRequest, filter: () => ({ state: 'pending', providerId: null }), sort: { createdAt: 1 },
    view: (d) => ({ number: d.number, title: `Credit limit ${rs(d.limitBefore)} → ${rs(d.requestedLimit)}`, party: d.buyerName, amount: d.additional, since: d.createdAt, hint: d.reason, limitBefore: d.limitBefore, requestedLimit: d.requestedLimit, link: '/finance?tab=requests' }),
    run: (ctx, id, b) => decideCompanyRequest(ctx, id, { decision: b.decision, approvedLimit: b.approvedLimit, note: b.note }),
  },
  {
    key: 'credit_approval', label: 'Credit approvals', see: 'billing.view', act: 'billing.approve', decide: 'simple',
    model: CreditApproval, filter: () => ({ status: 'pending' }), sort: { createdAt: 1 },
    view: (d) => ({ number: null, title: 'Invoice beyond the credit limit', party: d.customerName, amount: d.amount, since: d.createdAt, hint: d.requestedByName ? `Asked by ${d.requestedByName}${d.note ? `: ${d.note}` : ''}` : d.note || null, link: '/billing?tab=invoice' }),
    run: (ctx, id, b) => decideApproval(ctx, id, { approve: b.decision === 'approve', note: b.note }),
  },
  {
    key: 'dealer_registration', label: 'Dealers registered by distributors', see: 'customers.view', act: 'customers.view', decide: 'review',
    model: TradePartner, sort: { createdAt: 1 },
    // No state of its own: it waits until someone marks it reviewed here.
    filter: async (ctx) => ({ kind: 'dealer', registeredBy: { $ne: null }, _id: { $nin: await ActionItem.distinct('refId', { tenantId: ctx.tenantId, source: 'dealer_registration', reviewedAt: { $ne: null } }) } }),
    names: (ctx, docs) => partnersOf(ctx, docs, 'registeredBy'),
    view: (d, n) => ({ number: d.code || null, title: d.name, party: n.get(String(d.registeredBy))?.name || 'A distributor', amount: null, since: d.createdAt, hint: d.status === 'disabled' ? 'Disabled' : null, link: `/partners?view=network&partner=${d._id}` }),
  },
  {
    key: 'vendor_claim', label: 'Shortage and damage claims', see: 'purchases.view', act: 'purchases.edit',
    model: VendorClaim, filter: () => ({ state: { $in: ['acknowledged', 'disputed'] } }), sort: { answeredAt: 1 },
    names: vendorsOf,
    view: (d, n) => ({ number: d.number, title: `${d.kind === 'damage' ? 'Damage' : 'Shortage'} claim ${d.state === 'disputed' ? 'disputed' : 'acknowledged'} by the vendor`, party: n.get(String(d.vendorId)) || '', amount: d.amount, since: d.answeredAt || d.updatedAt, hint: d.vendorNote || null, link: `/billing?tab=buying&claim=${d._id}` }),
  },
  {
    // With the shortages partners reported when receiving the company's goods (J3), decided on the same list.
    key: 'partner_return', label: 'Returns and shortages from partners', see: 'billing.view', act: 'billing.edit',
    model: ReturnNote, filter: () => ({ sellerId: null, state: 'requested' }), sort: { createdAt: 1 },
    names: (ctx, docs) => partnersOf(ctx, docs, 'buyerId'),
    view: (d, n) => ({ number: d.number, title: d.kind === 'shortage' ? `Did not arrive: ${lines(d.lines)}` : lines(d.lines), party: n.get(String(d.buyerId))?.name || '', amount: d.amount, since: d.createdAt, hint: d.reason || null, link: '/partners?view=returns' }),
  },
  {
    key: 'partner_order', label: 'Partner orders to send', see: 'billing.view', act: 'billing.create',
    model: TradeOrder, filter: () => ({ sellerId: null, state: 'sent' }), sort: { createdAt: 1 },
    names: (ctx, docs) => partnersOf(ctx, docs, 'buyerId'),
    view: (d, n) => ({ number: d.number, title: lines(d.lines), party: n.get(String(d.buyerId))?.name || '', amount: null, since: d.createdAt, hint: d.note || null, link: '/partners?view=orders' }),
  },
  {
    key: 'overdue_invoice', label: 'Overdue invoices', see: 'billing.view', act: 'billing.edit',
    model: BillingDoc, filter: () => ({ type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: startOfToday() } }), sort: { dueDate: 1 },
    // The customers whose statement this login can open (an archived one's too); another branch's item opens the invoice.
    names: async (ctx, docs) => new Set((await Customer.find({ tenantId: ctx.tenantId, _id: { $in: docs.map((d) => d.customerId).filter(Boolean) } }).setOptions({ withDeleted: true }).select('_id').lean()).map((c) => String(c._id))),
    view: (d, listed) => {
      const due = Math.max(0, (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0));
      const days = Math.floor((startOfToday() - new Date(d.dueDate)) / DAY) + 1;
      return { number: d.number, title: `Due ${localDate('Asia/Kolkata', new Date(d.dueDate))}, ${days} day${days === 1 ? '' : 's'} overdue`, party: d.customerSnapshot?.name || '', amount: due, since: d.dueDate, hint: null, link: listed.has(String(d.customerId)) ? `/billing/ledger/customer/${d.customerId}` : `/billing/${d._id}` };
    },
  },
  {
    key: 'gift_request', label: 'Gift requests', see: 'rewards.view', act: 'rewards.approve', decide: 'simple',
    model: RewardOrder, filter: () => ({ state: 'requested' }), sort: { createdAt: 1 },
    names: (ctx, docs) => partnersOf(ctx, docs, 'partnerId'),
    view: (d, n) => ({ number: d.number, title: `${d.name} × ${d.qty}${d.kind === 'redemption' ? ` for ${(d.points || 0).toLocaleString('en-IN')} points` : ' (direct)'}`, party: n.get(String(d.partnerId))?.name || '', amount: null, since: d.createdAt, hint: null, link: '/rewards?tab=gifts' }),
    run: (ctx, id, b) => (b.decision === 'approve' ? approveOrder(ctx, id, { note: b.note }) : rejectOrder(ctx, id, { reason: b.note })),
  },
  {
    key: 'payment_check', label: 'Payment checks', see: 'payments.verify', act: 'payments.verify', decide: 'simple',
    model: PaymentCheck, filter: () => ({ kind: { $in: ['receipt', 'vendor'] }, state: { $in: ['waiting', 'flagged'] }, removedAt: null }), sort: { createdAt: 1 },
    view: (d) => ({ number: d.reference || null, title: `${d.kind === 'vendor' ? 'Payment to a vendor' : d.applied === false ? 'Payment reported by a partner' : 'Receipt'}, ${d.mode}`, party: d.partyName || '', amount: d.amount, since: d.createdAt, hint: d.state === 'flagged' ? (d.flags || []).filter((f) => f.level === 'bad').map((f) => f.message).join(' ') || 'Flagged' : null, flagged: d.state === 'flagged', link: '/billing?tab=checks' }),
    run: (ctx, id, b) => (b.decision === 'approve' ? verifyCheck(ctx, id, { note: b.note }) : rejectCheck(ctx, id, { reason: b.note, release: false })),
  },
  {
    key: 'warranty_claim', label: 'Warranty claims', see: 'warranty.view', act: 'warranty.edit',
    model: WarrantyClaim, filter: () => ({ withId: null, state: { $in: ['raised', 'forwarded'] } }), sort: { createdAt: 1 },
    names: (ctx, docs) => partnersOf(ctx, docs, 'partnerId'),
    view: (d, n) => ({ number: d.number, title: `${d.name || 'Product'} (${d.serial})`, party: n.get(String(d.partnerId))?.name || '', amount: null, since: d.createdAt, hint: d.problem, link: '/partners?view=claims' }),
  },
  {
    key: 'vendor_note', label: 'Vendor notes to approve', see: 'purchases.view', act: 'settings.manage',
    model: VendorNote, filter: () => ({ status: 'pending' }), sort: { createdAt: 1 },
    view: (d) => ({ number: d.number, title: `${d.kind === 'debit_note' ? 'Debit' : 'Credit'} note: ${d.reason}`, party: d.vendorSnapshot?.name || '', amount: d.amount, since: d.createdAt, hint: d.vendorRef ? `Vendor's ref ${d.vendorRef}` : null, link: '/billing?tab=vendors' }),
  },
];
const BY_KEY = new Map(SOURCES.map((s) => [s.key, s]));
const RANK = Object.fromEntries(PRIORITIES.map((p, i) => [p, i]));
/** Everyone who sees at least one source may open the centre (the API's route guard). */
export const SEE_PERMS = [...new Set(SOURCES.map((s) => s.see))];

const visible = (ctx) => SOURCES.filter((s) => can(ctx, s.see));
function sourceOf(ctx, key) {
  const s = BY_KEY.get(key);
  if (!s) throw ApiError.notFound('No such kind of item');
  if (!can(ctx, s.see)) throw ApiError.forbidden(`Missing permission: ${s.see}`);
  return s;
}
// A record filed in a branch is held to the branch open, as on its own page (the branch plugin lets a
// look-up by id cross branches, and "given to me" is one).
const matchOf = async (ctx, s) => ({ tenantId: ctx.tenantId, ...(s.model.schema.path('branchId') ? branchMatch() : {}), ...(await s.filter(ctx)) });
/** The source's filter narrowed to some ids, keeping its own condition on _id (the reviewed dealers left out). */
const withIds = (f, cond) => ({ ...f, _id: f._id ? { ...f._id, ...cond } : cond });

const metaView = (m) => ({
  assignee: m?.assigneeId ? { id: String(m.assigneeId), name: m.assigneeName } : null,
  assignedAt: m?.assignedAt || null,
  assignedByName: m?.assignedByName || null,
  priority: m?.priority || 'normal',
  due: m?.due || null,
  remarks: (m?.remarks || []).map((r) => ({ text: r.text, byName: r.byName, at: r.at })),
});

/** The list: counts by source on top, then the items, most urgent and oldest first. */
export async function listActions(ctx, q = {}) {
  if (q.source) sourceOf(ctx, q.source); // one the person may not see is refused, not shown empty
  const sources = visible(ctx);
  const today = localDate();
  const mineIds = await ActionItem.find({ tenantId: ctx.tenantId, assigneeId: ctx.userId }).select('source refId').lean();
  const mineBy = (key) => mineIds.filter((m) => m.source === key).map((m) => m.refId);

  const per = await Promise.all(sources.map(async (s) => {
    const base = await matchOf(ctx, s);
    const mine = mineBy(s.key);
    const [n, nMine] = await Promise.all([
      s.model.countDocuments(base),
      mine.length ? s.model.countDocuments(withIds(base, { $in: mine })) : 0,
    ]);
    const wanted = !q.source || q.source === s.key;
    if (!wanted || (q.mine && !nMine)) return { s, n, nMine, docs: [] };
    const f = q.mine ? withIds(base, { $in: mine }) : base;
    const docs = await s.model.find(f).sort({ ...s.sort, _id: 1 }).limit(CAP).lean();
    return { s, n, nMine, docs };
  }));

  const refs = per.flatMap((p) => p.docs.map((d) => d._id));
  const metas = refs.length ? await ActionItem.find({ tenantId: ctx.tenantId, refId: { $in: refs } }).lean() : [];
  const metaOf = new Map(metas.map((m) => [`${m.source}:${m.refId}`, m]));

  const items = [];
  for (const { s, docs } of per) {
    if (!docs.length) continue;
    const names = s.names ? await s.names(ctx, docs) : new Map();
    for (const d of docs) {
      const m = metaOf.get(`${s.key}:${d._id}`);
      const meta = metaView(m);
      const view = s.view(d, names);
      // Billing pages ask billing.view, which some of these lists do not.
      if (view.link?.startsWith('/billing') && !can(ctx, 'billing.view')) view.link = null;
      items.push({
        key: `${s.key}:${d._id}`, source: s.key, sourceLabel: s.label, id: String(d._id),
        ...view,
        ...meta,
        late: Boolean(meta.due && meta.due < today),
        mine: Boolean(m?.assigneeId && String(m.assigneeId) === String(ctx.userId)),
        decide: can(ctx, s.act) ? s.decide || null : null,
        canManage: can(ctx, s.act),
      });
    }
  }
  let list = items;
  if (q.priority) list = list.filter((i) => i.priority === q.priority);
  if (q.assigned === 'none') list = list.filter((i) => !i.assignee);
  list.sort((a, b) => (RANK[a.priority] - RANK[b.priority])
    || ((a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : 0)
    || (new Date(a.since) - new Date(b.since)));

  const page = q.page || 1;
  const limit = q.limit || 50;
  return {
    counts: per.map(({ s, n, nMine }) => ({ source: s.key, label: s.label, n, mine: nMine, listed: Math.min(n, CAP), see: s.see, act: s.act })),
    total: per.reduce((a, p) => a + p.n, 0),
    mine: per.reduce((a, p) => a + p.nMine, 0),
    cap: CAP,
    items: list.slice((page - 1) * limit, page * limit),
    found: list.length,
    page, limit,
  };
}

/** The record, if it is still waiting (and the person may see it); else 404 or 409. */
async function waiting(ctx, s, id) {
  const _id = assertId(id);
  const doc = await s.model.findOne(withIds(await matchOf(ctx, s), { $eq: _id })).lean();
  if (doc) return doc;
  const exists = await s.model.exists({ tenantId: ctx.tenantId, ...(s.model.schema.path('branchId') ? branchMatch() : {}), _id });
  if (!exists) throw ApiError.notFound('Item not found');
  throw ApiError.conflict('This is no longer waiting: it was dealt with a moment ago');
}

/** The assignee must be a person of the company who can see the item (its permission, its branch). */
async function assignable(ctx, s, doc, userId) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId) });
  if (!u || u.tradePartnerId) throw ApiError.badRequest('Choose a person of the company');
  if (u.status !== 'active') throw ApiError.badRequest(`${u.name} cannot sign in, so cannot be given work`);
  const theirs = await contextForUser(u);
  if (!can(theirs, s.see)) throw ApiError.badRequest(`${u.name} cannot see ${s.label.toLowerCase()} (needs ${s.see})`);
  if (theirs.branchLocked && doc.branchId && String(doc.branchId) !== String(theirs.homeBranchId)) {
    throw ApiError.badRequest(`${u.name} works in another branch and cannot see this`);
  }
  return u;
}

/** Give an item to someone, set its priority and due date, add a remark. */
export async function updateAction(ctx, key, id, input) {
  const s = sourceOf(ctx, key);
  const doc = await waiting(ctx, s, id);
  const managing = ['assigneeId', 'priority', 'due'].some((k) => input[k] !== undefined);
  if (managing && !can(ctx, s.act)) throw ApiError.forbidden(`Missing permission: ${s.act}`);
  const before = await ActionItem.findOne({ tenantId: ctx.tenantId, source: s.key, refId: doc._id }).lean();
  const set = {};
  let assignee = null;
  if (input.assigneeId !== undefined) {
    if (input.assigneeId === null) Object.assign(set, { assigneeId: null, assigneeName: null, assignedAt: null, assignedByName: null });
    else {
      assignee = await assignable(ctx, s, doc, input.assigneeId);
      Object.assign(set, { assigneeId: assignee._id, assigneeName: assignee.name, assignedAt: new Date(), assignedByName: ctx.userName });
    }
  }
  if (input.priority !== undefined) set.priority = input.priority;
  if (input.due !== undefined) set.due = input.due;
  const update = { $set: set };
  if (input.remark) update.$push = { remarks: { text: input.remark, byId: ctx.userId, byName: ctx.userName, at: new Date() } };
  if (!Object.keys(set).length && !update.$push) throw ApiError.badRequest('Nothing to change');
  const m = await ActionItem.findOneAndUpdate(
    { tenantId: ctx.tenantId, source: s.key, refId: doc._id },
    update,
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  ).lean();

  const v = s.view(doc, s.names ? await s.names(ctx, [doc]) : new Map());
  const what = [v.number, v.party].filter(Boolean).join(', ') || v.title;
  if (assignee && String(assignee._id) !== String(before?.assigneeId || '') && String(assignee._id) !== String(ctx.userId)) {
    // Told only while they can still see this kind of item (the permission it was given by) and work in its branch: checked as it is sent.
    await notify(ctx.tenantId, assignee._id, {
      type: 'actions.assigned', title: `Given to you: ${s.label.replace(/s$/, '').toLowerCase()} ${what}`,
      body: `${ctx.userName} gave you this in the action centre${m.due ? `, due ${m.due}` : ''}${m.priority !== 'normal' ? ` (${m.priority})` : ''}.`,
      link: `/actions?mine=true&source=${s.key}`,
      needs: s.see, ...(doc.branchId ? { branchId: doc.branchId } : {}),
    });
  }
  const changes = [
    input.assigneeId !== undefined && (assignee ? `given to ${assignee.name}` : 'unassigned'),
    input.priority !== undefined && `priority ${input.priority}`,
    input.due !== undefined && (input.due ? `due ${input.due}` : 'no due date'),
    input.remark && 'remark added',
  ].filter(Boolean).join(', ');
  await audit(ctx, 'actions.update', { entity: 'ActionItem', entityId: m._id, summary: `${s.label}: ${what}: ${changes}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'actions' });
  return { key: `${s.key}:${doc._id}`, ...metaView(m) };
}

/**
 * Decide it here: approve or reject (a credit request also in part), through the source's own code,
 * so its checks, notices and audit are the same as on its page. A dealer registration is reviewed.
 */
export async function decideAction(ctx, key, id, body) {
  const s = sourceOf(ctx, key);
  if (!s.decide) throw ApiError.badRequest(`${s.label} are decided on their own page`);
  if (!can(ctx, s.act)) throw ApiError.forbidden(`Missing permission: ${s.act}`);
  const doc = await waiting(ctx, s, id);
  if (s.decide === 'review') {
    if (body.decision !== 'review') throw ApiError.badRequest('A registration is marked reviewed');
    await ActionItem.findOneAndUpdate(
      { tenantId: ctx.tenantId, source: s.key, refId: doc._id },
      { $set: { reviewedAt: new Date(), reviewedByName: ctx.userName }, ...(body.note ? { $push: { remarks: { text: body.note, byId: ctx.userId, byName: ctx.userName, at: new Date() } } } : {}) },
      { upsert: true, setDefaultsOnInsert: true },
    );
    await audit(ctx, 'actions.review', { entity: 'TradePartner', entityId: doc._id, summary: `Reviewed the dealer ${doc.name}, registered by a distributor` });
    emitToTenant(ctx.tenantId, 'changed', { entity: 'actions' });
    return { key: `${s.key}:${doc._id}`, done: true };
  }
  if (body.decision === 'review') throw ApiError.badRequest('Approve or reject this');
  if (body.decision === 'partial' && s.decide !== 'credit') throw ApiError.badRequest('Only a credit request is approved in part');
  if (body.decision === 'reject' && !(body.note && body.note.length >= 3)) throw ApiError.badRequest('Say why it is rejected');
  await s.run(ctx, String(doc._id), body);
  emitToTenant(ctx.tenantId, 'changed', { entity: 'actions' });
  return { key: `${s.key}:${doc._id}`, done: true };
}

/** For the menu's badge: how many items are given to me and still waiting. */
export async function myActionCount(ctx) {
  const mine = await ActionItem.find({ tenantId: ctx.tenantId, assigneeId: ctx.userId }).select('source refId').lean();
  let n = 0;
  for (const s of visible(ctx)) {
    const ids = mine.filter((m) => m.source === s.key).map((m) => m.refId);
    if (ids.length) n += await s.model.countDocuments(withIds(await matchOf(ctx, s), { $in: ids }));
  }
  return { mine: n };
}

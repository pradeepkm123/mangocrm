import { Customer } from '../../models/index.js';
import { BillingProfile, Purchase, Vendor } from '../billing-plus/model.js';
import { customerBalances, vendorBalances, overdueByCustomer } from '../billing-plus/balances.js';
import { creditBought } from '../billing-plus/monthly-credit.js';
import { TradePartner, TradeLink, TradeTransfer, TradePayment } from '../partners/model.js';
import { linkCredit } from '../partners/trade.js';
import { me, partnerNames, tellStaff } from '../partners/common.js';
import { tellPartner, rs } from '../partners/notices.js';
import { PurchaseOrder, CreditLimitRequest } from '../procure/models.js';
import { defaultVendorLimit, defaultCreditDays } from '../billing-plus/settings.js';
import { lateFilter } from '../billing-plus/bill-due.js';
import { orderMoney } from '../procure/payments.js';
import { PartnerCreditRequest, CreditChange } from './model.js';
import { recordCreditChange, changeView } from './history.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId } from '../../middleware/auth.js';
import { withTxn, fyLabel } from '../../services/billing.service.js';
import { nextSeq } from '../../models/core.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { asCompany } from '../../utils/tenantContext.js';
import { assertFiles, linkFiles, loadFiles } from '../../services/files.service.js';
import { savePortalFile, partnerOrigin } from '../../services/portal-uploads.js';

/**
 * Credit accounts and requests for more credit (docs/CHANNEL_NETWORK_PLAN.md G1; the brief's 10.1 to
 * 10.3). Three kinds of account, each kept where it always was:
 * - company: the company's credit to a distributor or dealer (its customer record's billing terms);
 * - network: a distributor's credit to its dealer (their TradeLink), seen by staff, set by the distributor;
 * - vendor: a vendor's credit to the company (the Vendor), with the company's requests to it (procure/credit.js).
 * A distributor asks the company for more; a dealer asks the company or its distributor. The provider
 * approves it, approves part (giving the final limit) or rejects it; the limit changes in the same
 * transaction, and only if it is still the one the request was made against. Money is integer paise.
 */

const NEAR = 0.8; // used at or above this share of the limit: near it
export const PROOF_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const STATE_WORD = { pending: 'waiting', approved: 'approved', partly_approved: 'partly approved', rejected: 'rejected', withdrawn: 'withdrawn' };
const PORTAL_LINK = '/portal/credit';
const STAFF_LINK = '/finance?tab=requests';
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });

/** Limit, used, available, utilisation and whether it is over or near the limit. A limit of 0 is no limit. */
function figures(limit, used) {
  return {
    available: limit ? limit - used : null,
    usedPct: limit ? Math.round((used / limit) * 100) : null,
    over: Boolean(limit && used > limit),
    near: Boolean(limit && used <= limit && used >= limit * NEAR),
  };
}

const pendingBrief = (r) => (r ? { id: String(r._id), number: r.number, date: r.createdAt, additional: r.additional, requestedLimit: r.requestedLimit } : null);

// ------------------------------------------------------------------------------------------------
// The accounts (staff)

/** The company's credit to each distributor and dealer with a customer record. */
export async function companyAccounts(ctx) {
  const t = { tenantId: ctx.tenantId };
  const partners = await TradePartner.find({ ...t, kind: { $in: ['distributor', 'dealer'] }, customerId: { $ne: null } }).select('kind name code status customerId').lean();
  if (!partners.length) return [];
  const ids = partners.map((p) => p.customerId);
  const [bal, lateBy, pending, dfltDays] = await Promise.all([
    customerBalances(ctx, ids),
    overdueByCustomer(ctx, ids), // every overdue invoice, as the partner lists count it (billing-plus/balances.js)
    PartnerCreditRequest.find({ ...t, providerId: null, state: 'pending' }).select('number buyerId additional requestedLimit createdAt').lean(),
    defaultCreditDays(ctx),
  ]);
  const pendBy = new Map(pending.map((r) => [String(r.buyerId), r]));
  // A monthly limit counts what was bought on credit this month, not what is owed (billing-plus/monthly-credit.js).
  const boughtBy = new Map(await Promise.all(partners.filter((p) => bal.get(String(p.customerId))?.creditPeriod === 'monthly').map(async (p) => [String(p.customerId), (await creditBought(ctx, p.customerId)).used])));
  return partners.map((p) => {
    const b = bal.get(String(p.customerId)) || { balance: 0, creditLimit: 0, creditDays: 0, blockOverdue: null };
    const used = boughtBy.has(String(p.customerId)) ? boughtBy.get(String(p.customerId)) : Math.max(0, b.balance);
    const l = lateBy.get(String(p.customerId));
    return {
      key: `company:${p._id}`, kind: 'company',
      provider: { id: null, name: ctx.tenantName || 'The company', kind: 'company' },
      party: { id: String(p._id), name: p.name, code: p.code || '', kind: p.kind, status: p.status },
      customerId: String(p.customerId), linkId: null, vendorId: null, active: p.status === 'active',
      // The days an invoice to it is dated with: its own, else the company's default (0 on its billing terms = the default).
      limit: b.creditLimit || 0, period: b.creditPeriod || 'total', days: b.creditDays || dfltDays, daysIsDefault: !b.creditDays && dfltDays > 0, blockOverdue: b.blockOverdue ?? null,
      outstanding: b.balance, committed: 0, used, ...figures(b.creditLimit || 0, used),
      overdue: { n: l?.n || 0, amount: l?.amount || 0 },
      pendingRequest: pendingBrief(pendBy.get(String(p._id))),
    };
  });
}

/**
 * Each distributor's credit to its dealers: current links, and ended ones still owed on. The same
 * figures as the distributor's own (partners/trade.js linkCredit), for every link in two aggregates.
 */
export async function networkAccounts(ctx) {
  const t = { tenantId: ctx.tenantId };
  const links = await TradeLink.find(t).select('distributorId dealerId active creditDays creditLimit blockOverdue').lean();
  if (!links.length) return [];
  const distIds = [...new Map(links.map((l) => [String(l.distributorId), l.distributorId])).values()];
  const now = new Date();
  const net = { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $add: [{ $ifNull: ['$paid', 0] }, { $ifNull: ['$credited', 0] }] }] };
  const late = { $and: [{ $gt: [net, 0] }, { $eq: [{ $type: '$dueDate' }, 'date'] }, { $lt: ['$dueDate', now] }] };
  const [sales, adv, pending, names] = await Promise.all([
    TradeTransfer.aggregate([
      { $match: { ...t, sellerId: { $in: distIds }, state: { $ne: 'cancelled' } } },
      { $group: { _id: { s: '$sellerId', b: '$buyerId' }, owed: { $sum: net }, lateN: { $sum: { $cond: [late, 1, 0] } }, lateAmt: { $sum: { $cond: [late, net, 0] } } } },
    ]),
    TradePayment.aggregate([
      { $match: { ...t, sellerId: { $in: distIds }, reversedAt: null } },
      { $group: { _id: { s: '$sellerId', b: '$buyerId' }, t: { $sum: '$unallocated' } } },
    ]),
    PartnerCreditRequest.find({ ...t, providerId: { $ne: null }, state: 'pending' }).select('number buyerId providerId additional requestedLimit createdAt').lean(),
    partnerNames(ctx.tenantId, links.flatMap((l) => [l.distributorId, l.dealerId])),
  ]);
  const pair = (s, b) => `${s}:${b}`;
  const saleBy = new Map(sales.map((x) => [pair(x._id.s, x._id.b), x]));
  const advBy = new Map(adv.map((x) => [pair(x._id.s, x._id.b), x.t]));
  const pendBy = new Map(pending.map((r) => [pair(r.providerId, r.buyerId), r]));
  const out = [];
  for (const l of links) {
    const k = pair(l.distributorId, l.dealerId);
    const s = saleBy.get(k);
    const owed = (s?.owed || 0) - (advBy.get(k) || 0);
    if (!l.active && owed <= 0) continue;
    const used = Math.max(0, owed);
    const d = names.get(String(l.distributorId));
    const r = names.get(String(l.dealerId));
    out.push({
      key: `network:${l._id}`, kind: 'network',
      provider: { id: String(l.distributorId), name: d?.name || '—', kind: 'distributor' },
      party: { id: String(l.dealerId), name: r?.name || '—', code: '', kind: 'dealer', status: '' },
      customerId: null, linkId: String(l._id), vendorId: null, active: Boolean(l.active),
      limit: l.creditLimit || 0, days: l.creditDays || 0, blockOverdue: Boolean(l.blockOverdue),
      outstanding: owed, committed: 0, used, ...figures(l.creditLimit || 0, used),
      overdue: { n: s?.lateN || 0, amount: s?.lateAmt || 0 },
      pendingRequest: pendingBrief(pendBy.get(k)),
    });
  }
  return out;
}

/**
 * Each vendor's credit to the company, with what is ordered on credit and not billed yet counted as
 * used (the same figures as procure/credit.js creditOf, for every vendor at once). The limit is the vendor's own,
 * else the company's default for a new vendor (Billing settings), so with a default every vendor is an account;
 * with none, vendors with no limit, no days, nothing owed and no request are left out.
 */
export async function vendorAccounts(ctx) {
  const t = { tenantId: ctx.tenantId };
  const [vendors, bal, pending, portal, dflt] = await Promise.all([
    Vendor.find({ ...t, deletedAt: null }).select('name creditLimit creditDays').lean(),
    vendorBalances(ctx),
    CreditLimitRequest.find({ ...t, status: 'pending' }).select('number vendorId additional requestedLimit createdAt').lean(),
    TradePartner.find({ ...t, vendorId: { $ne: null }, status: 'active' }).select('vendorId').lean(),
    defaultVendorLimit(ctx),
  ]);
  const pendBy = new Map(pending.map((r) => [String(r.vendorId), r]));
  const limitOf = (v) => (v.creditLimit > 0 ? v.creditLimit : dflt);
  const shown = vendors.filter((v) => limitOf(v) > 0 || v.creditDays > 0 || (bal.get(String(v._id))?.balance || 0) !== 0 || pendBy.has(String(v._id)));
  if (!shown.length) return [];
  const ids = shown.map((v) => v._id);
  const [late, orders] = await Promise.all([
    Purchase.aggregate([
      { $match: { ...t, deletedAt: null, vendorId: { $in: ids }, status: { $in: ['Unpaid', 'Partially Paid'] }, ...lateFilter() } },
      { $group: { _id: '$vendorId', n: { $sum: 1 }, amount: { $sum: { $max: [0, { $subtract: [{ $ifNull: ['$totals.grandTotal', 0] }, { $ifNull: ['$amountPaid', 0] }] }] } } } },
    ]),
    // What the company owes a vendor is the whole company's, whichever branch is being viewed or held to (procure/credit.js creditOf reads it so).
    PurchaseOrder.find({ ...t, vendorId: { $in: ids }, status: { $in: ['open', 'partly_received', 'received'] }, terms: { $in: ['credit', null] } }).setOptions({ allBranches: true }).select('vendorId totals status terms creditDays date').lean(),
  ]);
  const money = await orderMoney(ctx.tenantId, orders, { all: true });
  const committedBy = new Map();
  for (const o of orders) {
    const k = String(o.vendorId);
    // Not billed yet, as procure/credit.js creditOf counts it (orderMoney's unbilled).
    committedBy.set(k, (committedBy.get(k) || 0) + (money.get(String(o._id))?.unbilled || 0));
  }
  const lateBy = new Map(late.map((x) => [String(x._id), x]));
  const withPortal = new Set(portal.map((p) => String(p.vendorId)));
  return shown.map((v) => {
    const k = String(v._id);
    const outstanding = bal.get(k)?.balance || 0;
    const committed = committedBy.get(k) || 0;
    const used = Math.max(0, outstanding) + committed;
    const l = lateBy.get(k);
    return {
      key: `vendor:${k}`, kind: 'vendor',
      provider: { id: k, name: v.name, kind: 'vendor' },
      party: { id: null, name: ctx.tenantName || 'The company', code: '', kind: 'company', status: '' },
      customerId: null, linkId: null, vendorId: k, active: true, portal: withPortal.has(k),
      limit: limitOf(v), days: v.creditDays || 0, blockOverdue: null, isDefault: !(v.creditLimit > 0) && dflt > 0,
      outstanding, committed, used, ...figures(limitOf(v), used),
      overdue: { n: l?.n || 0, amount: l?.amount || 0 },
      pendingRequest: pendingBrief(pendBy.get(k)),
    };
  });
}

function summarise(rows) {
  const blank = () => ({ n: 0, limit: 0, used: 0, over: 0, near: 0, overdue: 0, overdueAmount: 0, pending: 0, noLimit: 0 });
  const out = { all: blank(), company: blank(), network: blank(), vendor: blank() };
  for (const r of rows) {
    for (const s of [out.all, out[r.kind]]) {
      s.n += 1; s.limit += r.limit; s.used += r.used;
      if (r.over) s.over += 1;
      if (r.near) s.near += 1;
      if (r.overdue.n) { s.overdue += 1; s.overdueAmount += r.overdue.amount; }
      if (r.pendingRequest) s.pending += 1;
      if (!r.limit) s.noLimit += 1;
    }
  }
  return out;
}

const STATE_FILTER = {
  over: (r) => r.over,
  near: (r) => r.near,
  overdue: (r) => r.overdue.n > 0,
  pending: (r) => Boolean(r.pendingRequest),
  no_limit: (r) => !r.limit,
};

/**
 * Whether the reader may change each of these rows: the pencil. The rules of the saves behind it, so that a pencil is never shown that the
 * server would refuse; worked out for the rows on the page only (one read of the customers on it, none for the rest):
 * - company: the customer's billing terms (customers.edit and billing.approve; PUT /billing/customers/:id/profile), of a customer the
 *   reader can open: someone held to a branch cannot open another branch's, and the server says not found;
 * - network: a distributor's link to a dealer, the Super Admin's (PATCH /partners/links/:id), while it is linked: the terms of a link that
 *   has ended stay as they were until it is opened again;
 * - vendor: vendors.edit (PATCH /billing/vendors/:id).
 */
async function withEditRights(ctx, rows) {
  const ids = rows.filter((r) => r.kind === 'company').map((r) => r.customerId);
  // The statement opens for an archived customer too; its terms are not changed.
  const found = ids.length ? await Customer.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).setOptions({ withDeleted: true }).select('deletedAt').lean() : [];
  const readable = new Set(found.map((c) => String(c._id)));
  const editable = new Set(can(ctx, 'customers.edit') && can(ctx, 'billing.approve') ? found.filter((c) => !c.deletedAt).map((c) => String(c._id)) : []);
  const editVendors = can(ctx, 'vendors.edit');
  return rows.map((r) => ({
    ...r,
    canEdit: r.kind === 'company' ? editable.has(r.customerId) : r.kind === 'network' ? ctx.roleKey === 'tenant_admin' && r.active : editVendors,
    ...(r.kind === 'company' && !readable.has(r.customerId) ? { open: false } : {}),
  }));
}

/**
 * Every credit account on one page, with filters (over the limit, near it, overdue, a request
 * waiting, no limit) and the figures of each kind. Vendor accounts are shown to those who may see
 * vendors. Worst first: over the limit, then by how much of the limit is used.
 */
export async function creditAccounts(ctx, q = {}) {
  const vendors = can(ctx, 'vendors.view');
  if (q.kind === 'vendor' && !vendors) throw ApiError.forbidden('Missing permission: vendors.view');
  const kinds = q.kind ? [q.kind] : ['company', 'network', ...(vendors ? ['vendor'] : [])];
  const load = { company: companyAccounts, network: networkAccounts, vendor: vendorAccounts };
  const all = (await Promise.all(kinds.map((k) => load[k](ctx)))).flat();
  const summary = summarise(all);
  const needle = (q.q || '').trim().toLowerCase();
  let rows = all;
  if (q.state) rows = rows.filter(STATE_FILTER[q.state]);
  if (needle) rows = rows.filter((r) => [r.party.name, r.party.code, r.provider.name].some((s) => String(s || '').toLowerCase().includes(needle)));
  rows.sort((a, b) => Number(b.over) - Number(a.over) || (b.usedPct ?? -1) - (a.usedPct ?? -1) || b.overdue.amount - a.overdue.amount || a.party.name.localeCompare(b.party.name));
  const page = q.page || 1;
  const limit = q.limit || 25;
  return { items: await withEditRights(ctx, rows.slice((page - 1) * limit, page * limit)), total: rows.length, page, limit, summary, kinds };
}

// ------------------------------------------------------------------------------------------------
// Requests: views and files

function requestView(r, { portal = false, files = new Map(), ctx } = {}) {
  const byCompany = !r.providerId;
  return {
    id: String(r._id), number: r.number, date: r.createdAt,
    buyer: { id: String(r.buyerId), name: r.buyerName || '', kind: r.buyerKind },
    provider: { id: r.providerId ? String(r.providerId) : 'company', name: r.providerName || '', kind: byCompany ? 'company' : 'distributor' },
    limitBefore: r.limitBefore, additional: r.additional, requestedLimit: r.requestedLimit,
    outstanding: r.outstanding || 0, overdue: r.overdue || 0, reason: r.reason || '',
    files: (r.fileIds || []).map((id) => files.get(String(id))).filter(Boolean),
    state: r.state, approvedLimit: r.approvedLimit ?? null, decisionNote: r.decisionNote || '', decidedAt: r.decidedAt || null,
    // A partner is not shown which of the company's staff decided: the company did.
    decidedByName: portal && byCompany && r.state !== 'withdrawn' ? (r.decidedAt ? r.providerName || '' : '') : r.decidedByName || '',
    createdByName: r.createdByName || '',
    ...(portal ? {} : {
      customerId: r.customerId ? String(r.customerId) : null, linkId: r.linkId ? String(r.linkId) : null,
      canDecide: byCompany && r.state === 'pending' && Boolean(ctx && can(ctx, 'billing.approve')),
    }),
  };
}

/** The files of these requests, by id. In the portal, read as the company once the rows are its own. */
async function filesOf(ctx, rows, { portal = false } = {}) {
  const ids = [...new Set(rows.flatMap((r) => (r.fileIds || []).map(String)))];
  if (!ids.length) return new Map();
  const list = portal ? await asCompany(() => loadFiles(ctx, ids)) : await loadFiles(ctx, ids);
  return new Map(list.map((f) => [f.id, f]));
}

async function views(ctx, rows, { portal = false } = {}) {
  const files = await filesOf(ctx, rows, { portal });
  return rows.map((r) => requestView(r, { portal, files, ctx }));
}

async function requestNumber(tenantId, date = new Date()) {
  const fy = fyLabel(date);
  const seq = await asCompany(() => nextSeq(tenantId, `pcr:${fy}`));
  return { seq, number: `PCR/${fy}/${String(seq).padStart(4, '0')}` };
}

/** What a decision means: the new state and the limit it gives. */
function outcome(r, input) {
  if (input.decision === 'reject') return { state: 'rejected', limit: r.limitBefore };
  if (input.decision === 'approve') return { state: 'approved', limit: r.requestedLimit };
  if (!(input.approvedLimit > r.limitBefore && input.approvedLimit < r.requestedLimit)) {
    throw ApiError.badRequest(`Approve a limit above ${rs(r.limitBefore)} and below ${rs(r.requestedLimit)}, or approve it all`, { fieldErrors: { approvedLimit: 'Between the current and the asked limit' } });
  }
  return { state: 'partly_approved', limit: input.approvedLimit };
}

// A first request (a dealer with no credit yet, limitBefore 0) asks for credit itself, not for more of it.
const decisionText = (state, r, limit, note) => (state === 'rejected'
  ? `${r.limitBefore ? `The limit stays ${rs(r.limitBefore)}` : 'No credit was approved: you pay in full'}${note ? `: ${note}` : ''}.`
  : r.limitBefore ? `Your credit limit is now ${rs(limit)} (was ${rs(r.limitBefore)})${note ? `: ${note}` : ''}.`
    : `You can now buy on credit, up to ${rs(limit)}${note ? `: ${note}` : ''}.`);
const decisionWord = { approved: 'approved', partly_approved: 'approved part of', rejected: 'rejected' };

// ------------------------------------------------------------------------------------------------
// Requests (staff)

export async function listRequests(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId };
  if (q.state) f.state = q.state;
  if (q.side === 'company') f.providerId = null;
  if (q.side === 'network') f.providerId = { $ne: null };
  if (q.partnerId) { const pid = assertId(q.partnerId); f.$or = [{ buyerId: pid }, { providerId: pid }]; }
  const page = q.page || 1;
  const limit = q.limit || 25;
  const [rows, total, waiting] = await Promise.all([
    PartnerCreditRequest.find(f).sort(q.state === 'pending' ? { createdAt: 1, _id: 1 } : { createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    PartnerCreditRequest.countDocuments(f),
    PartnerCreditRequest.aggregate([
      { $match: { tenantId: ctx.tenantId, state: 'pending' } },
      { $group: { _id: { $eq: ['$providerId', null] }, n: { $sum: 1 } } },
    ]),
  ]);
  return {
    items: await views(ctx, rows), total, page, limit,
    pending: { company: waiting.find((w) => w._id === true)?.n || 0, network: waiting.find((w) => w._id === false)?.n || 0 },
  };
}

export async function getRequest(ctx, id) {
  const r = await PartnerCreditRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!r) throw ApiError.notFound('Request not found');
  const [view] = await views(ctx, [r]);
  // The account now, beside the figures when it was asked.
  let now = null;
  if (r.customerId) {
    const b = (await customerBalances(ctx, [r.customerId])).get(String(r.customerId));
    now = { limit: b?.creditLimit || 0, outstanding: b?.balance || 0 };
    // A monthly limit: what was bought on credit this month is what it counts (billing-plus/monthly-credit.js).
    if (b?.creditPeriod === 'monthly') now = { ...now, period: 'monthly', used: (await creditBought(ctx, r.customerId)).used };
  } else if (r.linkId) {
    const l = await TradeLink.findOne({ tenantId: ctx.tenantId, _id: r.linkId }).lean();
    if (l) { const c = await linkCredit(ctx, l); now = { limit: c.creditLimit, outstanding: c.outstanding }; }
  }
  return { ...view, now };
}

/**
 * Staff decide a distributor's or dealer's request to the company (billing.approve). Approved, all
 * or part: the partner's credit limit (its customer record's billing terms) becomes the approved one
 * in the same transaction, with the change in the account's history.
 */
export async function decideCompanyRequest(ctx, id, input) {
  const r = await PartnerCreditRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(id), providerId: null }).lean();
  if (!r) throw ApiError.notFound('Request not found');
  if (r.state !== 'pending') throw ApiError.conflict(`This request is already ${STATE_WORD[r.state]}`);
  const { state, limit } = outcome(r, input);
  const at = new Date();
  await withTxn(async (session) => {
    const claim = await PartnerCreditRequest.updateOne(
      { tenantId: ctx.tenantId, _id: r._id, providerId: null, state: 'pending' },
      { $set: { state, ...(state === 'rejected' ? {} : { approvedLimit: limit }), decisionNote: input.note, decidedAt: at, decidedBy: ctx.userId, decidedByName: ctx.userName } },
      { session },
    );
    if (!claim.modifiedCount) throw ApiError.conflict('This request changed a moment ago: open it again');
    if (state === 'rejected') return;
    // A first request (no credit yet, limitBefore 0) makes the credit terms if the customer has none: its credit limit was 0 or unset.
    const first = r.limitBefore === 0;
    let p = null;
    try {
      p = await BillingProfile.findOneAndUpdate(
        { tenantId: ctx.tenantId, customerId: r.customerId, ...(first ? { $or: [{ creditLimit: 0 }, { creditLimit: null }, { creditLimit: { $exists: false } }] } : { creditLimit: r.limitBefore }) },
        { $set: { creditLimit: limit } },
        { session, returnDocument: 'after', ...(first ? { upsert: true } : {}) },
      );
    } catch (e) {
      if (e?.code !== 11000) throw e; // the upsert met its terms with a limit set meanwhile
    }
    if (!p) throw ApiError.conflict(`The credit limit changed since this request was made: reject it, and ${r.buyerName || 'the partner'} can ask again from the new limit`);
    await recordCreditChange(ctx, {
      kind: 'company', customerId: r.customerId, partnerId: r.buyerId,
      from: { limit: r.limitBefore, days: p.creditDays }, to: { limit, days: p.creditDays },
      why: 'request', requestId: r._id, requestNumber: r.number, note: input.note,
    }, { session });
  });
  await audit(ctx, 'finance.credit.decide', { entity: 'PartnerCreditRequest', entityId: r._id, summary: `${decisionWord[state][0].toUpperCase()}${decisionWord[state].slice(1)} ${r.buyerName}'s credit request ${r.number}${state === 'rejected' ? '' : `: limit ${rs(r.limitBefore)} to ${rs(limit)}`}${input.note ? ` (${input.note})` : ''}` });
  changed(ctx);
  await tellPartner(ctx.tenantId, { _id: r.buyerId }, {
    type: 'portal.credit', title: `${ctx.tenantName} ${decisionWord[state]} your request for ${r.limitBefore ? 'more credit' : 'credit'}`,
    body: `${r.number}. ${decisionText(state, r, limit, input.note)}`, link: PORTAL_LINK,
  });
  return getRequest(ctx, String(r._id));
}

/** The history of credit changes, for one account or all (vendor accounts for those who may see vendors). */
export async function creditHistory(ctx, q = {}) {
  const vendors = can(ctx, 'vendors.view');
  if (q.kind === 'vendor' && !vendors) throw ApiError.forbidden('Missing permission: vendors.view');
  const f = { tenantId: ctx.tenantId, kind: q.kind || (vendors ? { $in: ['company', 'network', 'vendor'] } : { $in: ['company', 'network'] }) };
  for (const k of ['customerId', 'linkId', 'vendorId', 'partnerId']) if (q[k]) f[k] = assertId(q[k]);
  const page = q.page || 1;
  const limit = q.limit || 25;
  const [rows, total] = await Promise.all([
    CreditChange.find(f).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    CreditChange.countDocuments(f),
  ]);
  const [names, vs] = await Promise.all([
    partnerNames(ctx.tenantId, rows.flatMap((r) => [r.partnerId, r.providerId])),
    Vendor.find({ tenantId: ctx.tenantId, _id: { $in: rows.filter((r) => r.vendorId).map((r) => r.vendorId) } }).select('name').lean(),
  ]);
  const vName = new Map(vs.map((v) => [String(v._id), v.name]));
  const company = ctx.tenantName || 'The company';
  return {
    items: rows.map((r) => ({
      ...changeView(r),
      providerName: r.kind === 'vendor' ? vName.get(String(r.vendorId)) || '—' : r.kind === 'network' ? names.get(String(r.providerId))?.name || '—' : company,
      partyName: r.kind === 'vendor' ? company : names.get(String(r.partnerId))?.name || '—',
    })),
    total, page, limit,
  };
}

// ------------------------------------------------------------------------------------------------
// The partner's portal

/** The credit a distributor or dealer gets: from the company, and a dealer's from its distributor. */
async function myAccounts(ctx, p) {
  const t = { tenantId: ctx.tenantId };
  const out = [];
  if (p.customerId) {
    const [bal, late, pending, dfltDays] = await Promise.all([
      customerBalances(ctx, [p.customerId]),
      overdueByCustomer(ctx, [p.customerId]),
      PartnerCreditRequest.findOne({ ...t, buyerId: p.id, providerId: null, state: 'pending' }).lean(),
      defaultCreditDays(ctx),
    ]);
    const b = bal.get(String(p.customerId)) || { balance: 0, creditLimit: 0, creditDays: 0, blockOverdue: null };
    const monthly = b.creditPeriod === 'monthly';
    const used = monthly ? (await creditBought(ctx, p.customerId)).used : Math.max(0, b.balance);
    out.push({
      provider: { id: 'company', name: ctx.tenantName || 'The company', kind: 'company' },
      period: monthly ? 'monthly' : 'total',
      limit: b.creditLimit || 0, days: b.creditDays || dfltDays, daysIsDefault: !b.creditDays && dfltDays > 0, outstanding: b.balance, used, ...figures(b.creditLimit || 0, used),
      overdue: late.get(String(p.customerId)) || { n: 0, amount: 0 },
      pendingRequest: pendingBrief(pending),
    });
  }
  if (p.kind === 'dealer') {
    const link = await TradeLink.findOne({ ...t, dealerId: p.id, active: true }).lean();
    if (link) {
      const [c, names, pending] = await Promise.all([
        linkCredit(ctx, link),
        partnerNames(ctx.tenantId, [link.distributorId]),
        PartnerCreditRequest.findOne({ ...t, buyerId: p.id, providerId: link.distributorId, state: 'pending' }).lean(),
      ]);
      const used = Math.max(0, c.outstanding);
      out.push({
        provider: { id: String(link.distributorId), name: names.get(String(link.distributorId))?.name || 'Your distributor', kind: 'distributor' },
        limit: c.creditLimit, days: c.creditDays, outstanding: c.outstanding, used, ...figures(c.creditLimit, used),
        overdue: { n: c.overdue.n, amount: c.overdue.amount },
        pendingRequest: pendingBrief(pending),
      });
    }
  }
  // A request can be made where there is a limit to raise and none is waiting. A dealer has no credit from the company until it is
  // approved (partners/credit-gate.js): it pays in full, and its first request asks for the credit itself.
  return out.map((a) => {
    const first = p.kind === 'dealer' && a.provider.kind === 'company' && !a.limit;
    return { ...a, firstRequest: first, canAsk: (a.limit > 0 || first) && !a.pendingRequest, why: !a.limit && !first ? `${a.provider.name} sets no limit on your credit` : a.pendingRequest ? 'Your request is waiting for an answer' : '' };
  });
}

/**
 * The portal's Credit page: the partner's own accounts, its requests, and for a distributor the
 * requests of its dealers (with each dealer's account now), and the changes of its accounts.
 */
export async function portalCredit(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  const t = { tenantId: ctx.tenantId };
  const [accounts, mine, toMe, history] = await Promise.all([
    myAccounts(ctx, p),
    PartnerCreditRequest.find({ ...t, buyerId: p.id }).sort({ createdAt: -1, _id: -1 }).limit(30).lean(),
    p.kind === 'distributor' ? PartnerCreditRequest.find({ ...t, providerId: p.id }).sort({ createdAt: -1, _id: -1 }).limit(50).lean() : [],
    CreditChange.find({ ...t, $or: [{ partnerId: p.id }, { providerId: p.id }] }).sort({ createdAt: -1, _id: -1 }).limit(30).lean(),
  ]);
  const [mineViews, toMeViews] = await Promise.all([views(ctx, mine, { portal: true }), views(ctx, toMe, { portal: true })]);
  // Each waiting request of a dealer, beside what the dealer owes now.
  const links = toMe.filter((r) => r.state === 'pending' && r.linkId);
  const linkRows = links.length ? await TradeLink.find({ ...t, distributorId: p.id, _id: { $in: links.map((r) => r.linkId) } }).lean() : [];
  const nowBy = new Map(await Promise.all(linkRows.map(async (l) => {
    const c = await linkCredit(ctx, l);
    return [String(l._id), { limit: c.creditLimit, outstanding: c.outstanding, overdue: c.overdue.amount, active: Boolean(l.active) }];
  })));
  const dealerNames = await partnerNames(ctx.tenantId, history.flatMap((h) => [h.partnerId, h.providerId]));
  return {
    kind: p.kind,
    accounts,
    requests: mineViews,
    toMe: toMeViews.map((v, i) => ({ ...v, now: toMe[i].linkId ? nowBy.get(String(toMe[i].linkId)) || null : null })),
    history: history.map((h) => ({
      ...changeView(h, { portal: true, company: ctx.tenantName || 'The company' }),
      // Whose account: the partner's own (from the company or its distributor), or a dealer's it supplies.
      account: h.kind === 'company' ? { from: ctx.tenantName || 'The company', to: 'You' }
        : String(h.providerId) === String(p.id) ? { from: 'You', to: dealerNames.get(String(h.partnerId))?.name || 'A dealer' }
          : { from: dealerNames.get(String(h.providerId))?.name || 'Your distributor', to: 'You' },
    })),
  };
}

/** A supporting document for a request (a photo or a PDF), uploaded before the request is sent. */
export async function uploadCreditFile(ctx, file) {
  me(ctx, 'distributor', 'dealer');
  if (!file) throw ApiError.badRequest('Attach the document in the "file" field');
  if (!PROOF_TYPES.includes(String(file.mimetype).split(';')[0].trim().toLowerCase())) throw ApiError.badRequest('Upload a photo (JPEG, PNG or WebP) or a PDF');
  const f = await savePortalFile(ctx, partnerOrigin(ctx), { buffer: file.buffer, name: file.originalname, mime: file.mimetype, purpose: 'portal.credit' });
  return { id: String(f._id), name: f.name, mime: f.mime, size: f.size };
}

/** The account a request is for, with its figures now. */
async function accountFor(ctx, p, provider) {
  if (provider === 'company') {
    if (!p.customerId) throw ApiError.conflict(`You have no account with ${ctx.tenantName || 'the company'} yet: ask them to open one`);
    const [bal, late] = await Promise.all([customerBalances(ctx, [p.customerId]), overdueByCustomer(ctx, [p.customerId])]);
    const b = bal.get(String(p.customerId)) || { balance: 0, creditLimit: 0 };
    return {
      providerId: null, providerName: ctx.tenantName || 'The company', customerId: p.customerId, linkId: null,
      limit: b.creditLimit || 0, outstanding: b.balance,
      overdue: late.get(String(p.customerId))?.amount || 0,
    };
  }
  if (p.kind !== 'dealer') throw ApiError.badRequest(`Ask ${ctx.tenantName || 'the company'} for more credit`);
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: p.id, distributorId: assertId(provider), active: true }).lean();
  if (!link) throw ApiError.badRequest('This distributor does not supply you');
  const [c, names] = await Promise.all([linkCredit(ctx, link), partnerNames(ctx.tenantId, [link.distributorId])]);
  return {
    providerId: link.distributorId, providerName: names.get(String(link.distributorId))?.name || 'Your distributor', customerId: null, linkId: link._id,
    limit: c.creditLimit, outstanding: c.outstanding, overdue: c.overdue.amount,
  };
}

/**
 * A distributor or dealer asks for more credit: the additional amount, why, and any supporting
 * documents. One waiting request per account; the figures when asked are kept with it.
 */
export async function raiseRequest(ctx, input) {
  const p = me(ctx, 'distributor', 'dealer');
  const t = { tenantId: ctx.tenantId };
  const a = await accountFor(ctx, p, input.provider);
  // A dealer with no credit from the company asks for it (a first request); any other account needs a limit to raise.
  const first = !a.limit && a.providerId === null && p.kind === 'dealer';
  if (!a.limit && !first) throw ApiError.conflict(`${a.providerName} sets no limit on your credit: there is no limit to raise`);
  const busy = `Your request to ${a.providerName} is still waiting for an answer`;
  if (await PartnerCreditRequest.exists({ ...t, buyerId: p.id, providerId: a.providerId, state: 'pending' })) throw ApiError.conflict(busy);
  const files = await assertFiles(ctx, input.fileIds || [], { purpose: 'portal.credit' });
  const { seq, number } = await requestNumber(ctx.tenantId);
  let r;
  try {
    r = await PartnerCreditRequest.create({
      ...t, number, seq, buyerId: p.id, buyerKind: p.kind, buyerName: p.name,
      providerId: a.providerId, providerName: a.providerName, customerId: a.customerId, linkId: a.linkId,
      limitBefore: a.limit, additional: input.additional, requestedLimit: a.limit + input.additional,
      outstanding: a.outstanding, overdue: a.overdue, reason: input.reason, fileIds: files.map((f) => f._id),
      createdBy: ctx.userId, createdByName: ctx.userName,
    });
  } catch (e) {
    if (e?.code === 11000 && e.keyPattern?.buyerId) throw ApiError.conflict(busy);
    throw e;
  }
  if (files.length) await asCompany(() => linkFiles(ctx, files, { kind: 'PartnerCreditRequest', id: r._id }));
  const body = first ? `${r.number}: wants credit of ${rs(r.requestedLimit)}; it pays in full until approved. ${input.reason}` : `${r.number}: from ${rs(a.limit)} to ${rs(r.requestedLimit)} (${rs(input.additional)} more). ${input.reason}`;
  if (a.providerId) {
    await tellPartner(ctx.tenantId, { _id: a.providerId }, { type: 'portal.credit', title: `${p.name} asks you for more credit`, body, link: PORTAL_LINK });
  } else {
    // Told to those who approve credit in the branch of the partner's customer record, and the roles that cover every branch (not another branch's).
    await tellStaff(ctx.tenantId, 'billing.approve', { type: 'finance.credit', title: first ? `${p.name} asks for credit` : `${p.name} asks for more credit`, body, link: STAFF_LINK }, { about: p.id });
  }
  await audit(ctx, 'portal.credit.request', { entity: 'PartnerCreditRequest', entityId: r._id, summary: first ? `${p.name} asked ${a.providerName} for credit of ${rs(r.requestedLimit)} (${r.number})` : `${p.name} asked ${a.providerName} for ${rs(input.additional)} more credit (${r.number}: ${rs(a.limit)} to ${rs(r.requestedLimit)})` });
  changed(ctx);
  const [view] = await views(ctx, [r.toObject()], { portal: true });
  return view;
}

/** The one who asked withdraws its request while it waits. */
export async function withdrawRequest(ctx, id) {
  const p = me(ctx, 'distributor', 'dealer');
  const r = await PartnerCreditRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(id), buyerId: p.id }).lean();
  if (!r) throw ApiError.notFound('Request not found');
  const at = new Date();
  const done = await PartnerCreditRequest.updateOne({ tenantId: ctx.tenantId, _id: r._id, buyerId: p.id, state: 'pending' }, { $set: { state: 'withdrawn', decidedAt: at, decidedBy: ctx.userId, decidedByName: ctx.userName } });
  if (!done.modifiedCount) throw ApiError.conflict(`This request is already ${STATE_WORD[r.state]}`);
  const notice = { type: r.providerId ? 'portal.credit' : 'finance.credit', title: `${p.name} withdrew ${r.number}`, body: `Its request for ${rs(r.additional)} more credit is withdrawn.` };
  if (r.providerId) await tellPartner(ctx.tenantId, { _id: r.providerId }, { ...notice, link: PORTAL_LINK });
  else await tellStaff(ctx.tenantId, 'billing.approve', { ...notice, link: STAFF_LINK }, { about: p.id });
  await audit(ctx, 'portal.credit.withdraw', { entity: 'PartnerCreditRequest', entityId: r._id, summary: `${p.name} withdrew credit request ${r.number}` });
  changed(ctx);
  const [view] = await views(ctx, [{ ...r, state: 'withdrawn', decidedAt: at, decidedByName: ctx.userName }], { portal: true });
  return view;
}

/**
 * A distributor decides its dealer's request in its portal. Approved, all or part: the credit limit
 * on their link becomes the approved one in the same transaction, if the dealer is still its own and
 * the limit is still the one asked against.
 */
export async function decideDealerRequest(ctx, id, input) {
  const p = me(ctx, 'distributor');
  const r = await PartnerCreditRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(id), providerId: p.id }).lean();
  if (!r) throw ApiError.notFound('Request not found');
  if (r.state !== 'pending') throw ApiError.conflict(`This request is already ${STATE_WORD[r.state]}`);
  const { state, limit } = outcome(r, input);
  await withTxn(async (session) => {
    const claim = await PartnerCreditRequest.updateOne(
      { tenantId: ctx.tenantId, _id: r._id, providerId: p.id, state: 'pending' },
      { $set: { state, ...(state === 'rejected' ? {} : { approvedLimit: limit }), decisionNote: input.note, decidedAt: new Date(), decidedBy: ctx.userId, decidedByName: ctx.userName } },
      { session },
    );
    if (!claim.modifiedCount) throw ApiError.conflict('This request changed a moment ago: open it again');
    if (state === 'rejected') return;
    const l = await TradeLink.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: r.linkId, distributorId: p.id, dealerId: r.buyerId, active: true, creditLimit: r.limitBefore },
      { $set: { creditLimit: limit } },
      { session, returnDocument: 'after' },
    );
    if (!l) throw ApiError.conflict('This dealer is no longer yours, or its credit limit changed since it asked: reject the request, and it can ask again');
    await recordCreditChange(ctx, {
      kind: 'network', linkId: l._id, partnerId: r.buyerId, providerId: p.id,
      from: { limit: r.limitBefore, days: l.creditDays }, to: { limit, days: l.creditDays },
      why: 'request', requestId: r._id, requestNumber: r.number, note: input.note,
    }, { session });
  });
  await audit(ctx, 'portal.credit.decide', { entity: 'PartnerCreditRequest', entityId: r._id, summary: `${p.name} ${decisionWord[state]} ${r.buyerName}'s credit request ${r.number}${state === 'rejected' ? '' : `: limit ${rs(r.limitBefore)} to ${rs(limit)}`}${input.note ? ` (${input.note})` : ''}` });
  changed(ctx);
  await tellPartner(ctx.tenantId, { _id: r.buyerId }, {
    type: 'portal.credit', title: `${p.name} ${decisionWord[state]} your request for more credit`,
    body: `${r.number}. ${decisionText(state, r, limit, input.note)}`, link: PORTAL_LINK,
  });
  return portalCredit(ctx);
}

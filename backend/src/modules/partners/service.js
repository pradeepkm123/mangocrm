import { z } from 'zod';
import { User, Role, Session, Product } from '../../models/index.js';
import { Vendor, Purchase, VendorPayment } from '../billing-plus/model.js';
import { PurchaseOrder, PurchaseRequest, GoodsReceipt, VendorQuote } from '../procure/models.js';
import { orderMoney, moneyOf } from '../procure/payments.js';
import { checkDispatch, dispatchDocs, dispatchedOf, linkInvoiceFiles, newShipmentId, saveDispatch, shipmentDocs } from '../procure/dispatch.js';
import { courierOf } from '../procure/courier.js';
import { withTxn } from '../../services/billing.service.js';
import { rs } from './notices.js';
import { staffWith, superAdminIds, tellStaff } from './common.js';
import { localDate } from '../../services/helpers.js';
import { emitToTenant, disconnectUserSockets } from '../../realtime/socket.js';
import { loginEnded, notify } from '../../services/notification.service.js';
import { vendorLedger } from '../billing-plus/parties.js';
import { vendorBalances } from '../billing-plus/balances.js';
import { isLate, lateFilter } from '../billing-plus/bill-due.js';
import { defaultVendorLimit } from '../billing-plus/settings.js';
import { renderPdf } from '../billing-plus/pdf.js';
import { TradePartner } from './model.js';
import { PARTNER_ROLE } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { createInvite } from '../../services/auth.service.js';
import { inviteMailView } from '../../services/account-mail.js';
import { audit } from '../../services/audit.service.js';
import { fields } from '../../validators/index.js';
import { escapeRegex } from '../../utils/query.js';

const X = { crossTenant: true };
const { id, ymd, email, optPhone } = fields;

/** A page of a portal list. */
const listQuery = z.object({
  status: z.string().max(30).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const S = {
  vendorParam: z.object({ vendorId: id }),
  loginParam: z.object({ vendorId: id, userId: id }),
  idParam: z.object({ id }),
  login: z.object({ name: z.string().trim().min(2, 'Enter a name').max(100), email, phone: optPhone }),
  status: z.object({ status: z.enum(['active', 'disabled']) }),
  list: listQuery,
  /** A vendor's bills; `overdue=1`: only the overdue ones, as the "Overdue" mark counts them. */
  bills: listQuery.extend({ overdue: z.enum(['0', '1']).optional() }),
  statement: z.object({ from: ymd.optional(), to: ymd.optional() }),
  vendors: z.object({ q: z.string().trim().max(100).optional() }),
  decline: z.object({ reason: z.string().trim().min(3, 'Say why you cannot take this order').max(500) }),
  dispatch: z.object({
    carrier: z.string().trim().min(2, 'Enter the transport or courier').max(80),
    trackingNo: z.string().trim().max(80).optional(),
    dispatchedOn: ymd.optional(),
    expectedOn: ymd.optional(),
    note: z.string().trim().max(300).optional(),
    // What is in it and the vendor's invoice (procure/dispatch.js).
    ...dispatchDocs,
  }).refine((v) => !v.expectedOn || !v.dispatchedOn || v.expectedOn >= v.dispatchedOn, { message: 'Delivery cannot be before dispatch', path: ['expectedOn'] }),
  pdf: z.object({ download: z.enum(['0', '1']).optional() }),
  me: z.object({ name: z.string().trim().min(2, 'Enter your name').max(100).optional(), phone: z.union([fields.phone, z.literal('')]).optional() }),
};

const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
const superAdminOnly = (ctx) => { if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin gives or changes partner portal logins'); };

// ------------------------------------------------------------------------------------------------
// Staff side: who of a vendor can sign in to the portal (the Portal access card on the vendor's page)
// ------------------------------------------------------------------------------------------------

/** The hidden role of portal logins, made the first time a company gives one. */
async function partnerRoleId(tenantId) {
  const r = await Role.findOneAndUpdate(
    { tenantId, key: PARTNER_ROLE },
    { $setOnInsert: { tenantId, key: PARTNER_ROLE, name: 'Partner portal', system: true, scope: 'own', permissions: [], worksLike: null } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );
  return r._id;
}

async function vendorOf(ctx, vendorId) {
  const v = await Vendor.findOne({ tenantId: ctx.tenantId, _id: assertId(vendorId) });
  if (!v) throw ApiError.notFound('Vendor not found');
  return v;
}

const loginView = (u) => ({
  id: String(u._id), name: u.name, email: u.email, phone: u.phone || '', status: u.status,
  lastLoginAt: u.lastLoginAt || null, createdAt: u.createdAt,
  twoFactor: Boolean(u.twoFactor?.enabled), // reset by the Super Admin from here (POST /users/:id/two-factor/reset)
  lastInviteMail: inviteMailView(u), // the last invitation email: { at, delivered, via, reason }, or null (services/account-mail.js)
});

export async function vendorAccess(ctx, vendorId) {
  const v = await vendorOf(ctx, vendorId);
  const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, vendorId: v._id }).lean();
  const logins = tp ? await User.find({ tenantId: ctx.tenantId, tradePartnerId: tp._id }).sort({ createdAt: 1 }).lean() : [];
  return {
    // blocked: it cannot be given a login (addVendorLogin refuses it), so the screen does not offer one.
    vendor: { id: String(v._id), name: v.name, blocked: v.active === false },
    partner: tp ? { id: String(tp._id), status: tp.status, createdAt: tp.createdAt } : null,
    logins: logins.map(loginView),
    canManage: isSuperAdmin(ctx),
  };
}

// The same four steps for any partner (vendor, distributor, dealer); `about` names it in the audit log.

/**
 * Gives a partner a portal login and an invitation. The Super Admin, or (delegated: true) a distributor
 * for a dealer of its own (partners/dealers.js) or a partner's administrator for its own team (staff.js),
 * which the caller has checked. Written as the company.
 */
export async function giveLogin(ctx, tp, input, about, { delegated = false, partnerRoleId: inPartner = null } = {}) {
  if (!delegated) superAdminOnly(ctx);
  if (tp.status !== 'active') throw ApiError.conflict(`Portal access for this ${tp.kind} is switched off. Switch it on first.`);
  if (await asCompany(async () => User.exists({ email: input.email }).setOptions(X))) throw ApiError.conflict('This email is already registered', { fieldErrors: { email: 'This email is already registered' } });
  const user = await asCompany(async () => User.create({
    tenantId: ctx.tenantId, name: input.name, email: input.email, phone: input.phone || undefined,
    roleId: await partnerRoleId(ctx.tenantId), status: 'invited', tradePartnerId: tp._id,
    // Its role inside the partner, when its own administrator adds it (staff.js); none: an administrator.
    partnerRoleId: inPartner,
  }));
  const invite = await asCompany(() => createInvite(user, { portalOf: ctx.tenantName, partnerName: tp.name, ctx }));
  await audit(ctx, 'partner.login.add', { ...about, summary: `Gave ${user.name} (${user.email}) a partner portal login for ${tp.kind} ${tp.name}` });
  return { login: loginView(user), ...invite };
}

async function loginOf(ctx, tp, userId) {
  const user = tp && await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId), tradePartnerId: tp._id });
  if (!user) throw ApiError.notFound('Portal login not found');
  return user;
}

export async function resendLogin(ctx, tp, userId, about, { delegated = false } = {}) {
  if (!delegated) superAdminOnly(ctx);
  const user = await asCompany(() => loginOf(ctx, tp, userId));
  if (user.status === 'disabled') throw ApiError.conflict('This login is switched off. Switch it on first.');
  if (user.status !== 'invited') throw ApiError.conflict('This person has already set their password');
  // A partner whose portal access is switched off cannot sign in, so an invitation to it would only lead to a refusal (as for giveLogin).
  if (tp.status !== 'active') throw ApiError.conflict(`Portal access for this ${tp.kind} is switched off. Switch it on first.`);
  // One email a minute and five a day per login: a faster resend answers 429 (services/account-mail.js).
  const invite = await asCompany(() => createInvite(user, { portalOf: ctx.tenantName, partnerName: tp.name, ctx }));
  await audit(ctx, 'partner.login.invite', { ...about, summary: `Sent ${user.name} a new portal invitation` });
  return invite;
}

const signOut = async (tenantId, userIds) => {
  await Session.updateMany({ tenantId, userId: { $in: userIds }, revokedAt: null }, { $set: { revokedAt: new Date() } });
  // Signed out means no open socket and no device keeps hearing for them.
  for (const id of userIds) { await disconnectUserSockets(id); loginEnded(tenantId, id); }
};

/** Switches one login off (signed out at once) or back on. */
export async function loginStatus(ctx, tp, userId, status, about) {
  superAdminOnly(ctx);
  const user = await loginOf(ctx, tp, userId);
  // Switched back on before the password was set: still waiting for them.
  user.status = status === 'active' && !user.passwordHash ? 'invited' : status;
  await user.save();
  if (status === 'disabled') await signOut(ctx.tenantId, [user._id]);
  await audit(ctx, 'partner.login.status', { ...about, summary: `${status === 'disabled' ? 'Switched off' : 'Switched on'} the portal login of ${user.name}` });
  return loginView(user);
}

/** Switches the whole partner's portal access off (every login signed out) or back on. */
export async function partnerStatus(ctx, tp, status, about) {
  superAdminOnly(ctx);
  tp.status = status;
  await tp.save();
  if (status === 'disabled') {
    const ids = (await User.find({ tenantId: ctx.tenantId, tradePartnerId: tp._id }).select('_id').lean()).map((u) => u._id);
    await signOut(ctx.tenantId, ids);
  }
  await audit(ctx, 'partner.status', { ...about, summary: `${status === 'disabled' ? 'Switched off' : 'Switched on'} portal access for ${tp.kind} ${tp.name}` });
}

export const loginsOf = async (ctx, tpId) => (await User.find({ tenantId: ctx.tenantId, tradePartnerId: tpId }).sort({ createdAt: 1 }).lean()).map(loginView);

/** Gives someone at the vendor a portal login (its partner record is made the first time). */
export async function addVendorLogin(ctx, vendorId, input) {
  superAdminOnly(ctx);
  const v = await vendorOf(ctx, vendorId);
  // Inactive is blocked (billing-plus vendorStatus): an archived vendor is not found at all.
  if (v.active === false) throw ApiError.conflict('This vendor is blocked. Put it back in use first.');
  let tp = await TradePartner.findOne({ tenantId: ctx.tenantId, vendorId: v._id });
  if (!tp) {
    if (await User.exists({ email: input.email }).setOptions(X)) throw ApiError.conflict('This email is already registered', { fieldErrors: { email: 'This email is already registered' } });
    tp = await TradePartner.create({ tenantId: ctx.tenantId, kind: 'vendor', name: v.name, vendorId: v._id, createdBy: ctx.userId });
  }
  return giveLogin(ctx, tp, input, { entity: 'Vendor', entityId: v._id });
}

async function vendorPartner(ctx, vendorId) {
  const v = await vendorOf(ctx, vendorId);
  const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, vendorId: v._id });
  return { v, tp };
}

export async function resendVendorInvite(ctx, vendorId, userId) {
  superAdminOnly(ctx);
  const { v, tp } = await vendorPartner(ctx, vendorId);
  return resendLogin(ctx, tp, userId, { entity: 'Vendor', entityId: v._id });
}

export async function setLoginStatus(ctx, vendorId, userId, { status }) {
  superAdminOnly(ctx);
  const { v, tp } = await vendorPartner(ctx, vendorId);
  return loginStatus(ctx, tp, userId, status, { entity: 'Vendor', entityId: v._id });
}

export async function setPartnerStatus(ctx, vendorId, { status }) {
  superAdminOnly(ctx);
  const { v, tp } = await vendorPartner(ctx, vendorId);
  if (!tp) throw ApiError.notFound('This vendor has no portal access yet');
  await partnerStatus(ctx, tp, status, { entity: 'Vendor', entityId: v._id });
  return vendorAccess(ctx, vendorId);
}

/**
 * Every vendor with portal access, for Billing › Partners: its logins, what the company bought from
 * it, what is still owed (and overdue), its open purchase orders and the credit it gives (limit, days). Read only; logins are given and
 * switched off on the vendor's own page (vendorAccess above).
 */
export async function listVendorPartners(ctx, q = {}) {
  const t = { tenantId: ctx.tenantId };
  const f = { ...t, kind: 'vendor' };
  if (q.q) f.name = new RegExp(escapeRegex(q.q), 'i');
  const list = await TradePartner.find(f).sort({ name: 1 }).limit(500).lean();
  const vids = list.map((x) => x.vendorId).filter(Boolean);
  // A bill is overdue from the day after its due day, India time (a bill with no pay-by date counts from its own date), the same on every page (billing-plus/bill-due.js).
  const now = new Date();
  const [vendors, bal, late, orders, logins, dflt] = await Promise.all([
    Vendor.find({ ...t, _id: { $in: vids } }).select('name active creditLimit creditDays').lean(),
    vendorBalances(ctx, vids),
    Purchase.aggregate([
      { $match: { ...t, deletedAt: null, vendorId: { $in: vids }, status: { $in: ['Unpaid', 'Partially Paid'] }, ...lateFilter(now) } },
      { $group: { _id: '$vendorId', count: { $sum: 1 }, amount: { $sum: { $max: [0, { $subtract: ['$totals.grandTotal', { $ifNull: ['$amountPaid', 0] }] }] } } } },
    ]),
    PurchaseOrder.aggregate([{ $match: { ...t, vendorId: { $in: vids }, status: { $in: ['open', 'partly_received'] } } }, { $group: { _id: '$vendorId', n: { $sum: 1 } } }]),
    User.aggregate([
      { $match: { ...t, tradePartnerId: { $in: list.map((x) => x._id) } } },
      { $group: { _id: '$tradePartnerId', n: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } }, lastLoginAt: { $max: '$lastLoginAt' } } },
    ]).option({ withPartners: true }),
    defaultVendorLimit(ctx),
  ]);
  const by = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const vn = by(vendors), ln = by(late), on = by(orders), lg = by(logins);
  return {
    items: list.map((x) => {
      const v = String(x.vendorId), b = bal.get(v) || { purchased: 0, paid: 0, balance: 0, bills: 0 }, l = lg.get(String(x._id));
      const own = vn.get(v); // none: the vendor was archived after its login was made, so the company holds no terms for it
      return {
        id: String(x._id), vendorId: v, name: own?.name || x.name, status: x.status, vendorActive: Boolean(own) && own.active !== false,
        logins: l?.n || 0, activeLogins: l?.active || 0, lastLoginAt: l?.lastLoginAt || null,
        purchased: b.purchased, paid: b.paid, outstanding: b.balance, bills: b.bills,
        overdue: { count: ln.get(v)?.count || 0, amount: ln.get(v)?.amount || 0 },
        openOrders: on.get(v)?.n || 0,
        // The credit this vendor gives the company: its own limit, else the company's starting limit for a vendor (Billing › Settings).
        creditLimit: own ? (own.creditLimit > 0 ? own.creditLimit : dflt) : null, creditDays: own ? own.creditDays || 0 : null, creditIsDefault: Boolean(own) && !(own.creditLimit > 0) && dflt > 0,
      };
    }),
    canManage: isSuperAdmin(ctx),
  };
}

// The notices to a vendor (new order, payment) live in notices.js; kept here for phase 1 callers.
export { vendorLoginIds, tellVendorOfOrder } from './notices.js';

// ------------------------------------------------------------------------------------------------
// Portal side: what a vendor's login sees. Every query below also passes the partner guard
// (models/plugins.js + scopes.js), which holds it to this vendor's records whatever the filter says.
// Each view lists its fields: nothing internal (notes, attachments, accounts, who did what) leaves.
// ------------------------------------------------------------------------------------------------

/** The portal is for these kinds of partner only (none given: any partner). */
export const requirePartner = (...kinds) => (req, _res, next) => {
  const p = req.ctx?.partner;
  if (!p) return next(ApiError.forbidden('This is the partner portal: sign in with a partner login'));
  if (kinds.length && !kinds.includes(p.kind)) return next(ApiError.forbidden('Not available for your account'));
  return next();
};

const page = (q) => ({ skip: (q.page - 1) * q.limit, limit: q.limit });
const vendorId = (ctx) => ctx.partner.vendorId;

export async function portalMe(ctx) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId }).lean();
  return {
    user: { id: String(u._id), name: u.name, email: u.email, phone: u.phone || '' },
    partner: { id: String(ctx.partner.id), kind: ctx.partner.kind, name: ctx.partner.name },
    company: { name: ctx.tenantName },
  };
}

export async function updatePortalMe(ctx, input) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: ctx.userId });
  if (input.name !== undefined) u.name = input.name;
  if (input.phone !== undefined) u.phone = input.phone || undefined;
  await u.save();
  return portalMe(ctx);
}

export const billView = (b) => ({
  id: String(b._id), number: b.number, billNo: b.billNo || '', date: b.date, dueDate: b.dueDate || null,
  status: b.status, total: b.totals?.grandTotal || 0, paid: b.amountPaid || 0,
  balance: b.status === 'Cancelled' ? 0 : Math.max(0, (b.totals?.grandTotal || 0) - (b.amountPaid || 0)),
  orderId: b.orderId ? String(b.orderId) : null,
});
/** A bill still open whose due day is over, by the India day (billing-plus/bill-due.js: the rule of every page that says so). */
const overdue = (b, now) => b.status !== 'Cancelled' && b.status !== 'Paid' && isLate(b, now);

export async function vendorSummary(ctx) {
  const vid = vendorId(ctx);
  const now = new Date();
  const [terms, bal, open, openOrders, recentBills, recentOrders, waiting, quotesWaiting] = await Promise.all([
    Vendor.findOne({ tenantId: ctx.tenantId, _id: vid }).select('creditDays creditLimit').lean(),
    vendorBalances(ctx, [vid]),
    Purchase.find({ tenantId: ctx.tenantId, vendorId: vid, status: { $in: ['Unpaid', 'Partially Paid'] } }).select('number billNo date dueDate status totals amountPaid orderId').lean(),
    PurchaseOrder.countDocuments({ tenantId: ctx.tenantId, vendorId: vid, status: { $in: ['open', 'partly_received'] } }),
    Purchase.find({ tenantId: ctx.tenantId, vendorId: vid }).sort({ date: -1 }).limit(5).select('number billNo date dueDate status totals amountPaid orderId').lean(),
    PurchaseOrder.find({ tenantId: ctx.tenantId, vendorId: vid }).sort({ date: -1 }).limit(5).lean(),
    // New orders it has not answered yet (orders made before answers existed have no vendorState).
    PurchaseOrder.countDocuments({ tenantId: ctx.tenantId, vendorId: vid, status: 'open', vendorState: { $in: ['sent', null] } }),
    // Requests for quotation it has not answered yet.
    VendorQuote.countDocuments({ tenantId: ctx.tenantId, vendorId: vid, status: 'sent' }),
  ]);
  const b = bal.get(String(vid)) || { purchased: 0, paid: 0, balance: 0, bills: 0 };
  const late = open.filter((x) => overdue(x, now));
  // Available as on its Credit page: the limit less what is owed and ordered on credit (procure/credit.js).
  const c = await (await import('../procure/credit.js')).creditOf(ctx, vid);
  return {
    purchased: b.purchased, paid: b.paid, outstanding: b.balance, bills: b.bills,
    overdue: { count: late.length, amount: late.reduce((a, x) => a + billView(x).balance, 0) },
    openOrders, waiting, quotesWaiting,
    // The credit this vendor gives the company (set on the vendor's page).
    // (Its limit is its own, else the company's starting limit for a vendor: procure/credit.js effectiveLimit.)
    credit: { days: terms?.creditDays || 0, limit: c.limit, isDefault: c.isDefault, available: c.available, committed: c.committed, requestWaiting: Boolean(c.pendingRequest) },
    recentBills: recentBills.map(billView),
    recentOrders: recentOrders.map((o) => orderRow(o)),
  };
}

export const orderRow = (o, money) => ({
  id: String(o._id), number: o.number, date: o.date, expectedAt: o.expectedAt || null, status: o.status,
  total: o.totals?.grandTotal || 0, lines: o.items.length,
  // An order closed short (goods closed as not coming) reads received or billed: nothing more is to come.
  received: ['received', 'billed'].includes(o.status) || o.items.every((i) => i.received >= i.qty) ? 'all' : o.items.some((i) => i.received > 0) ? 'part' : 'none',
  // Its side of the order (orders made before this have none: waiting for it) and how it is paid.
  vendorState: o.vendorState || 'sent', terms: o.terms || 'credit', creditDays: o.creditDays || 0,
  ...(money ? { money } : {}),
});

export async function vendorOrders(ctx, q) {
  const f = { tenantId: ctx.tenantId, vendorId: vendorId(ctx), ...(q.status ? { status: q.status } : {}) };
  const { skip, limit } = page(q);
  const [rows, total] = await Promise.all([PurchaseOrder.find(f).sort({ date: -1 }).skip(skip).limit(limit).lean(), PurchaseOrder.countDocuments(f)]);
  const money = await orderMoney(ctx.tenantId, rows);
  return { items: rows.map((o) => orderRow(o, money.get(String(o._id)))), total, page: q.page, limit };
}

// ------------------------------------------------------------------------------------------------
// The vendor's answer to an order: it accepts or declines it, then reports each dispatch (how the
// goods are coming: transport, tracking number, dates). Each step is one conditional update of an
// order of its own (the partner guard holds it there), so two clicks or two logins cannot both win.
// The company's buyers (purchases.view) are told of each step.
// ------------------------------------------------------------------------------------------------

const ORDER_LINK = (o) => `/billing?tab=buying&po=${o._id}`;
const OPEN = ['open', 'partly_received'];

async function ownOrder(ctx, orderId) {
  const o = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(orderId), vendorId: vendorId(ctx) }).lean();
  if (!o) throw ApiError.notFound('Purchase order not found');
  return o;
}

/** Why a step cannot be taken on this order now (it changed, or was never in that state). */
function refused(o, step) {
  const state = o.vendorState || 'sent';
  if (o.status === 'cancelled') return ApiError.conflict(state === 'declined' ? 'You declined this order' : 'This order was cancelled');
  if (!OPEN.includes(o.status)) return ApiError.conflict('Everything on this order has arrived');
  if (step === 'answer') return ApiError.conflict(state === 'sent' ? 'This order changed a moment ago: open it again' : 'You already approved this order. To change its price or terms, ask the company to make a new order');
  if (state === 'sent') return ApiError.conflict('Approve the order before you dispatch it');
  return ApiError.conflict('This order changed a moment ago: open it again');
}

/** Tells the company's buyers of the order's branch (and the roles that cover every branch), and refreshes their Buying page. */
const tellBuyers = (ctx, o, title, body) => {
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return tellStaff(ctx.tenantId, 'purchases.view', { type: 'purchase.order', title, body, link: ORDER_LINK(o), ...(o.branchId ? { branchId: o.branchId } : {}) });
};

/**
 * Tells the people who decide on the company's purchases that the vendor answered an order: the Super Admin,
 * whoever made the order and every login that holds purchases.edit (the permission that approves purchase
 * requests, pays and cancels orders). Each is told only if it may see purchase orders now (purchases.view) and the
 * order's branch: the guard checks both again as it sends (services/notification-guard.js). Refreshes their Buying page.
 * Never fails the answer it follows. Returns how many were told.
 */
async function tellDeciders(ctx, o, title, body) {
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  try {
    const ids = new Set([...(await superAdminIds(ctx.tenantId)), ...(await staffWith(ctx.tenantId, 'purchases.edit')), ...(o.createdBy ? [o.createdBy] : [])].map(String));
    let told = 0;
    await asCompany(async () => {
      for (const id of ids) if (await notify(ctx.tenantId, id, { type: 'purchase.order', needs: 'purchases.view', ...(o.branchId ? { branchId: o.branchId } : {}), title, body, link: ORDER_LINK(o) })) told += 1;
    });
    return told;
  } catch {
    return 0;
  }
}

/** The vendor approves the order: it will supply it at the price and terms on it. The Super Admin is told at once. */
export async function acceptVendorOrder(ctx, orderId) {
  const o = await ownOrder(ctx, orderId);
  const r = await PurchaseOrder.updateOne({ tenantId: ctx.tenantId, _id: o._id, vendorId: vendorId(ctx), status: 'open', vendorState: { $in: ['sent', null] } }, { $set: { vendorState: 'accepted', acceptedAt: new Date(), acceptedByName: ctx.userName } });
  if (!r.modifiedCount) throw refused(await ownOrder(ctx, orderId), 'answer');
  await audit(ctx, 'portal.order.accept', { entity: 'PurchaseOrder', entityId: o._id, summary: `${ctx.partner.name} approved purchase order ${o.number}` });
  await tellDeciders(ctx, o, `${ctx.partner.name} approved ${o.number}`, `${ctx.userName} approved the order worth ${rs(o.totals?.grandTotal)}${o.expectedAt ? `, wanted by ${o.expectedAt}` : ''}. Next it is dispatched.`);
  return vendorOrder(ctx, orderId);
}

/** It cannot take the order: the order is cancelled, and its purchase requests can be ordered elsewhere. */
export async function declineVendorOrder(ctx, orderId, { reason }) {
  const o = await ownOrder(ctx, orderId);
  const r = await PurchaseOrder.updateOne(
    { tenantId: ctx.tenantId, _id: o._id, vendorId: vendorId(ctx), status: 'open', vendorState: { $in: ['sent', null] }, 'items.received': { $not: { $gt: 0 } } },
    { $set: { vendorState: 'declined', vendorNote: reason, declinedAt: new Date(), status: 'cancelled' } },
  );
  if (!r.modifiedCount) throw refused(await ownOrder(ctx, orderId), 'answer');
  // The requests are the company's records, out of the partner's reach: freed as the company.
  if (o.requestIds?.length) await asCompany(() => PurchaseRequest.updateMany({ tenantId: ctx.tenantId, orderId: o._id, status: 'ordered' }, { $set: { status: 'approved', orderId: null } }));
  await audit(ctx, 'portal.order.decline', { entity: 'PurchaseOrder', entityId: o._id, summary: `${ctx.partner.name} declined purchase order ${o.number}: ${reason}` });
  await tellDeciders(ctx, o, `${ctx.partner.name} declined ${o.number}`, `Reason: ${reason}. The order is cancelled${o.requestIds?.length ? '; its requests can be ordered from another vendor' : ''}.`);
  return vendorOrder(ctx, orderId);
}

/**
 * One dispatch: transport, tracking number and dates; and, when the vendor gives them, what is in it
 * (quantity and serial numbers per line) and its invoice (procure/dispatch.js). An order can come in several.
 */
export async function dispatchVendorOrder(ctx, orderId, input) {
  const o = await ownOrder(ctx, orderId);
  const today = localDate('Asia/Kolkata');
  const dispatchedOn = input.dispatchedOn || today;
  if (dispatchedOn > today) throw ApiError.badRequest('The dispatch date cannot be in the future', { fieldErrors: { dispatchedOn: 'Not in the future' } });
  if (input.expectedOn && input.expectedOn < dispatchedOn) throw ApiError.badRequest('Delivery cannot be before dispatch', { fieldErrors: { expectedOn: 'On or after the dispatch date' } });
  if (!OPEN.includes(o.status) || !['accepted', 'dispatched'].includes(o.vendorState)) throw refused(o, 'dispatch');
  const docs = await checkDispatch(ctx, o, input);
  const shipmentId = newShipmentId();
  const shipment = { _id: shipmentId, carrier: input.carrier, trackingNo: input.trackingNo || undefined, dispatchedOn, expectedOn: input.expectedOn || undefined, note: input.note || undefined, at: new Date(), byName: ctx.userName };
  const NOT_NOW = Symbol('not now');
  try {
    await withTxn(async (session) => {
      Object.assign(shipment, await saveDispatch(ctx, o, shipmentId, docs, session));
      const r = await PurchaseOrder.updateOne(
        // Unchanged since it was checked (its dispatches too, so two dispatches cannot both take the last units).
        { tenantId: ctx.tenantId, _id: o._id, vendorId: vendorId(ctx), status: { $in: OPEN }, vendorState: { $in: ['accepted', 'dispatched'] }, 'shipments.49': { $exists: false }, updatedAt: o.updatedAt },
        { $push: { shipments: shipment }, $set: { vendorState: 'dispatched' } },
        { session },
      );
      if (!r.modifiedCount) throw NOT_NOW;
    });
  } catch (e) {
    if (e !== NOT_NOW) throw e;
    const now = await ownOrder(ctx, orderId);
    if ((now.shipments || []).length >= 50) throw ApiError.conflict('This order already has 50 dispatches');
    if (OPEN.includes(now.status) && ['accepted', 'dispatched'].includes(now.vendorState)) throw ApiError.conflict('This order changed a moment ago: open it again');
    throw refused(now, 'dispatch');
  }
  await linkInvoiceFiles(ctx, o, docs);
  const units = (docs.lines || []).reduce((a, l) => a + l.serials.length, 0);
  const what = [docs.lines?.length ? `${docs.lines.length} line${docs.lines.length === 1 ? '' : 's'}${units ? `, ${units} serial number${units === 1 ? '' : 's'}` : ''}` : '', docs.invoice ? `invoice ${docs.invoice.number}${docs.invoice.amount != null ? ` (${rs(docs.invoice.amount)})` : ''}` : ''].filter(Boolean).join('; ');
  await audit(ctx, 'portal.order.dispatch', { entity: 'PurchaseOrder', entityId: o._id, summary: `${ctx.partner.name} dispatched ${o.number} by ${input.carrier}${input.trackingNo ? ` (${input.trackingNo})` : ''}${what ? `: ${what}` : ''}` });
  await tellBuyers(ctx, o, `${o.number} dispatched by ${ctx.partner.name}`, `By ${input.carrier}${input.trackingNo ? `, tracking ${input.trackingNo}` : ''}${input.expectedOn ? `, expected ${input.expectedOn}` : ''}${what ? `. ${what[0].toUpperCase()}${what.slice(1)}` : ''}.`);
  return vendorOrder(ctx, orderId);
}

export async function vendorOrder(ctx, orderId) {
  const o = await PurchaseOrder.findOne({ tenantId: ctx.tenantId, _id: assertId(orderId), vendorId: vendorId(ctx) }).lean();
  if (!o) throw ApiError.notFound('Purchase order not found');
  const [receipts, bills, money, docs] = await Promise.all([
    GoodsReceipt.find({ tenantId: ctx.tenantId, orderId: o._id }).sort({ receivedAt: 1 }).select('number receivedAt challanNo items').lean(),
    Purchase.find({ tenantId: ctx.tenantId, orderId: o._id }).sort({ date: 1 }).select('number billNo date dueDate status totals amountPaid orderId').lean(),
    moneyOf(ctx.tenantId, o),
    shipmentDocs(ctx, [o]), // its own order (checked above): its dispatches' serials and invoices
  ]);
  const sent = dispatchedOf(o);
  // The barcodes of its own order's products (read by the company): its dispatch's serial boxes tell a
  // product's barcode from a unit's serial number.
  const pids = [...new Set(o.items.map((i) => i.productId).filter(Boolean).map(String))];
  const codes = new Map(pids.length ? (await asCompany(() => Product.find({ tenantId: ctx.tenantId, _id: { $in: pids } }).select('barcode').lean())).map((x) => [String(x._id), x.barcode || '']) : []);
  return {
    ...orderRow(o, money),
    vendorNote: o.vendorNote || '', acceptedAt: o.acceptedAt || null, acceptedByName: o.acceptedByName || '', declinedAt: o.declinedAt || null,
    // The company's note to the vendor (the "Note to the vendor" box on the order): delivery instructions and the like.
    note: o.notes || '',
    shipments: (o.shipments || []).map((s) => ({
      id: String(s._id), carrier: s.carrier, trackingNo: s.trackingNo || '', dispatchedOn: s.dispatchedOn || null, expectedOn: s.expectedOn || null, note: s.note || '', at: s.at, byName: s.byName || '',
      lines: docs.get(String(s._id))?.lines || [], invoice: docs.get(String(s._id))?.invoice || null,
      ...courierOf(s, 'vendor'),
    })),
    items: o.items.map((i) => ({ id: String(i._id), name: i.name, hsn: i.hsn || '', unit: i.unit || '', qty: i.qty, unitPrice: i.unitPrice, gstRate: i.gstRate, received: i.received || 0, dispatched: sent.get(String(i._id)) || 0, barcode: codes.get(String(i.productId)) || '' })),
    totals: { taxable: o.totals?.taxable || 0, tax: o.totals?.tax || 0, grandTotal: o.totals?.grandTotal || 0 },
    receipts: receipts.map((r) => ({ id: String(r._id), number: r.number, receivedAt: r.receivedAt, challanNo: r.challanNo || '', items: r.items.map((i) => ({ name: i.name, qty: i.qty })) })),
    bills: bills.map(billView),
  };
}

export async function vendorBills(ctx, q) {
  const now = new Date();
  // `overdue=1`: the bills `overdue` is true of, asked of the database so that the pages are pages of them.
  const late = q.overdue === '1' ? { $and: [{ status: { $nin: ['Cancelled', 'Paid'] } }, lateFilter(now)] } : {};
  const f = { tenantId: ctx.tenantId, vendorId: vendorId(ctx), ...(q.status ? { status: q.status } : {}), ...late };
  const { skip, limit } = page(q);
  const [rows, total] = await Promise.all([
    Purchase.find(f).sort({ date: -1 }).skip(skip).limit(limit).select('number billNo date dueDate status totals amountPaid orderId').lean(),
    Purchase.countDocuments(f),
  ]);
  return { items: rows.map((b) => ({ ...billView(b), overdue: Boolean(overdue(b, now)) })), total, page: q.page, limit };
}

async function ownBill(ctx, billId) {
  const b = await Purchase.findOne({ tenantId: ctx.tenantId, _id: assertId(billId), vendorId: vendorId(ctx) }).lean();
  if (!b) throw ApiError.notFound('Bill not found');
  return b;
}

export async function vendorBill(ctx, billId) {
  const b = await ownBill(ctx, billId);
  const pays = await VendorPayment.find({ tenantId: ctx.tenantId, purchaseId: b._id }).sort({ paidAt: 1 }).select('amount mode reference paidAt').lean();
  return {
    ...billView(b),
    overdue: Boolean(overdue(b, new Date())),
    items: b.items.map((i) => ({ name: i.name, hsn: i.hsn || '', qty: i.qty, unit: i.unit || '', unitPrice: i.unitPrice, discountPct: i.discountPct || 0, gstRate: i.gstRate, taxable: i.taxable || 0, total: i.total || 0 })),
    totals: { taxable: b.totals?.taxable || 0, cgst: b.totals?.cgst || 0, sgst: b.totals?.sgst || 0, igst: b.totals?.igst || 0, roundOff: b.totals?.roundOff || 0, grandTotal: b.totals?.grandTotal || 0 },
    payments: pays.map(paymentView),
  };
}

/** The company's copy of the bill as a PDF, without its own notes. */
export async function vendorBillPdf(ctx, billId) {
  const b = await ownBill(ctx, billId);
  // Print settings and the logo are the company's: read as the company, for this bill only.
  const buf = await asCompany(() => renderPdf(ctx, String(b._id), { kind: 'purchase', hideNotes: true }));
  return { name: b.number, buf };
}

const paymentView = (p) => ({ id: String(p._id), amount: p.amount, mode: p.mode, reference: p.reference || '', paidAt: p.paidAt, bill: p.purchaseId?.number ? { id: String(p.purchaseId._id), number: p.purchaseId.number, billNo: p.purchaseId.billNo || '' } : null });

export async function vendorPayments(ctx, q) {
  // Money paid to it only: debit and credit notes show on their bill, the statement and the Credit page.
  const f = { tenantId: ctx.tenantId, vendorId: vendorId(ctx), kind: { $ne: 'note' } };
  const { skip, limit } = page(q);
  const [rows, total] = await Promise.all([
    VendorPayment.find(f).sort({ paidAt: -1 }).skip(skip).limit(limit).populate({ path: 'purchaseId', select: 'number billNo' }).select('amount mode reference paidAt purchaseId').lean(),
    VendorPayment.countDocuments(f),
  ]);
  return { items: rows.map(paymentView), total, page: q.page, limit };
}

export async function vendorStatement(ctx, q) {
  const s = await vendorLedger(ctx, vendorId(ctx), q);
  return { ...s, company: { name: ctx.tenantName } };
}

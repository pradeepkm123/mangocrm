import { Product, User, Role, Customer, nextSeq } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { fyLabel } from '../../services/billing.service.js';
import { notify, notifyMany, recipientsWithPerm } from '../../services/notification.service.js';
import { TradePartner, StockBalance, SerialUnit, SerialEvent, TradeTransfer, WarrantyPolicy } from './model.js';

/** Shared pieces of the partner network: lines and totals, numbers, stock, serials, warranty. */

export const DAY = 864e5;
export const addDays = (d, n) => new Date(new Date(d).getTime() + n * DAY);
export const addMonths = (d, m) => {
  const x = new Date(d);
  x.setMonth(x.getMonth() + m);
  return x;
};
export const normSerial = (s) => String(s || '').trim().toUpperCase();
export const idOf = (x) => (x ? String(x._id || x) : null);
export const sameId = (a, b) => a != null && b != null && String(a) === String(b);
export const page = (q) => ({ skip: ((q.page || 1) - 1) * (q.limit || 25), limit: q.limit || 25 });

/** The partner a portal request is from, of one of these kinds. */
export function me(ctx, ...kinds) {
  const p = ctx.partner;
  if (!p) throw ApiError.forbidden('This is the partner portal: sign in with a partner login');
  if (kinds.length && !kinds.includes(p.kind)) throw ApiError.forbidden('Not available for your account');
  return p;
}

/** A partner's name and kind, read as the company (a partner may only read its own record). */
export async function partnerBrief(tenantId, id) {
  if (!id) return null;
  return asCompany(() => TradePartner.findOne({ tenantId, _id: assertId(String(id)) }).select('kind name status customerId vendorId').lean());
}
export async function partnerNames(tenantId, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await asCompany(() => TradePartner.find({ tenantId, _id: { $in: list.map(assertId) } }).select('name kind').lean());
  return new Map(rows.map((r) => [String(r._id), r]));
}

/** The next number of a partner's own series (sales, orders, returns, retail bills, claims). */
export async function seriesNumber(ctx, partnerId, kind, prefix, date = new Date()) {
  const fy = fyLabel(date);
  const seq = await nextSeq(ctx.tenantId, `p:${partnerId}:${kind}:${fy}`);
  return `${prefix}/${fy}/${String(seq).padStart(4, '0')}`;
}

/**
 * Lines of a sale, a return or a retail bill: products of the catalogue, at the rate given (or the
 * catalogue price when `defaultRate`), GST at the product's rate unless given. One serial per unit,
 * or none (goods without serials, such as cables, may carry a batch instead).
 */
export async function buildLines(ctx, raw, { defaultRate = false } = {}) {
  const ids = [...new Set(raw.map((l) => String(l.productId)))];
  const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) } }).select('name hsn unit price gstRate brand category').lean();
  if (products.length !== ids.length) throw ApiError.badRequest('One or more products were not found');
  const byId = new Map(products.map((p) => [String(p._id), p]));
  const seen = new Set();
  const lines = raw.map((l) => {
    const p = byId.get(String(l.productId));
    const serials = [...new Set((l.serials || []).map(normSerial).filter(Boolean))];
    for (const s of serials) {
      if (seen.has(s)) throw ApiError.badRequest(`Serial ${s} is given twice`);
      seen.add(s);
    }
    if (serials.length && serials.length !== l.qty) throw ApiError.badRequest(`${p.name}: the quantity is ${l.qty} but ${serials.length} serial number${serials.length === 1 ? ' is' : 's are'} given. Give one per unit, or none.`);
    const rate = l.rate ?? (defaultRate ? p.price : undefined);
    if (rate == null) throw ApiError.badRequest(`${p.name}: enter a price`);
    const gstRate = l.gstRate ?? p.gstRate ?? 18;
    const taxable = Math.round(l.qty * rate);
    const tax = Math.round((taxable * gstRate) / 100);
    return {
      productId: p._id, name: p.name, hsn: p.hsn || '', unit: p.unit || 'Nos', qty: l.qty, rate, gstRate, taxable, tax, total: taxable + tax,
      serials: serials.length ? serials : undefined, batch: l.batch || undefined,
      ...(l.priceList && l.rate === rate ? { priceList: l.priceList } : {}),
    };
  });
  return { lines, totals: totalsOf(lines), products: byId };
}
export const totalsOf = (lines) => lines.reduce((a, l) => ({ taxable: a.taxable + l.taxable, tax: a.tax + l.tax, grandTotal: a.grandTotal + l.total }), { taxable: 0, tax: 0, grandTotal: 0 });

/** Quantity of each product over the lines. */
const qtyBy = (lines) => {
  const m = new Map();
  for (const l of lines) m.set(String(l.productId), (m.get(String(l.productId)) || 0) + l.qty);
  return m;
};

/** The partner has this much of each product free to sell (on hand, not already reserved by a sale). */
export async function assertAvailable(ctx, partnerId, lines) {
  const need = qtyBy(lines);
  const rows = await StockBalance.find({ tenantId: ctx.tenantId, partnerId, productId: { $in: [...need.keys()].map(assertId) } }).lean();
  for (const l of lines) {
    const r = rows.find((x) => String(x.productId) === String(l.productId));
    const free = r ? r.onHand - r.reserved : 0;
    if (free < need.get(String(l.productId))) throw ApiError.badRequest(`${l.name}: only ${Math.max(0, free)} free in your stock`);
  }
}

/** Every serial on the lines is a unit of that product in the partner's stock, not on another sale. */
export async function assertOwnUnits(ctx, partnerId, lines, { exceptTransfer } = {}) {
  const serials = lines.flatMap((l) => l.serials || []);
  if (!serials.length) return;
  const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: serials }, ownerId: partnerId, status: 'in_stock' }).select('serial productId').lean();
  const have = new Map(units.map((u) => [u.serial, u]));
  for (const l of lines) {
    for (const s of l.serials || []) {
      const u = have.get(s);
      if (!u) throw ApiError.badRequest(`${s} is not in your stock`);
      if (!sameId(u.productId, l.productId)) throw ApiError.badRequest(`${s} is not a unit of ${l.name}`);
    }
  }
  const busy = await TradeTransfer.findOne({ tenantId: ctx.tenantId, sellerId: partnerId, state: 'packed', 'lines.serials': { $in: serials }, ...(exceptTransfer ? { _id: { $ne: exceptTransfer } } : {}) }).select('number').lean();
  if (busy) throw ApiError.conflict(`Some of these serial numbers are already on your sale ${busy.number}`);
}

/**
 * Changes a partner's stock of a product (made on first use). Called as the company for the other
 * side of a sale. Atomic: nothing goes below zero, and taking stock (a sale's reservation, a retail
 * bill, a return) needs that much free (on hand, not reserved), checked in the same update. Two
 * requests at once cannot both take the last units: inside a transaction the second one is re-run
 * against the first one's result and refused.
 */
export async function bumpStock(tenantId, partnerId, line, inc, session) {
  const key = { tenantId, partnerId, productId: line.productId };
  const guard = {};
  for (const [k, v] of Object.entries(inc)) if (v < 0) guard[k] = { $gte: -v };
  const take = (inc.reserved > 0 ? inc.reserved : 0) + (inc.onHand < 0 && !inc.reserved ? -inc.onHand : 0);
  if (take) guard.$expr = { $gte: [{ $subtract: ['$onHand', '$reserved'] }, take] };
  if (!Object.keys(guard).length) {
    const r = await StockBalance.updateOne(key, { $inc: inc, $setOnInsert: { name: line.name } }, { upsert: true, session });
    await notePeak(key, inc, session);
    return r;
  }
  const r = await StockBalance.updateOne({ ...key, ...guard }, { $inc: inc }, { session });
  if (!r.matchedCount) throw ApiError.conflict(`${line.name}: not that much in stock any more. Refresh and try again.`);
  await notePeak(key, inc, session);
  return r;
}
/**
 * The most a partner has held of a product, raised whenever stock comes in (stock-levels.js uses it: a product it held and has none of
 * is "out", one it was never received is not, and a fifth of it is the low level when the partner set none).
 */
const notePeak = (key, inc, session) => (inc.onHand > 0
  // As the company: the partner guard refuses a pipeline update, and the filter holds it to this one partner's row.
  ? asCompany(() => StockBalance.updateOne({ ...key, $expr: { $gt: ['$onHand', { $ifNull: ['$peak', 0] }] } }, [{ $set: { peak: '$onHand' } }], { session, updatePipeline: true }))
  : null);
export const bumpOtherStock = (tenantId, partnerId, line, inc, session) => asCompany(() => bumpStock(tenantId, partnerId, line, inc, session));

/**
 * Moves a record on from the state it was read in, inside the transaction, before anything else is
 * written. Of two requests at once (a double click, a retry) only the first gets through; the
 * second finds the record moved and is refused, so nothing is received, cancelled or credited twice.
 */
export async function moveState(Model, doc, from, to, session, also = {}) {
  const r = await Model.updateOne({ ...also, tenantId: doc.tenantId, _id: doc._id, state: { $in: [].concat(from) } }, { $set: { state: to } }, { session });
  if (!r.matchedCount) throw ApiError.conflict('This was changed a moment ago. Refresh to see it.');
  doc.state = to;
}

/**
 * Holds a sale's serial numbers for it, from packing to dispatch: each must be a unit of the
 * partner's stock that no other sale or retail bill holds. Checked and set in one update.
 */
export async function holdUnits(ctx, partnerId, lines, transferId, session) {
  const serials = lines.flatMap((l) => l.serials || []);
  if (!serials.length) return;
  const r = await SerialUnit.updateMany({ tenantId: ctx.tenantId, serial: { $in: serials }, ownerId: partnerId, status: 'in_stock', heldBy: null }, { $set: { heldBy: transferId } }, { session });
  if (r.matchedCount !== serials.length) throw ApiError.conflict('Some of these serial numbers were just sold or put on another sale. Refresh and try again.');
}
export const releaseUnits = (ctx, transferId, session) => SerialUnit.updateMany({ tenantId: ctx.tenantId, heldBy: transferId }, { $set: { heldBy: null } }, { session });

/**
 * A unit the company holds and may send into the network: in its stock (received on a purchase order
 * and passed, or received without inspection) or returned to it by a partner. Units waiting for
 * inspection or in quarantine stay where they are.
 */
export const atCompany = (u) => u.ownerId == null && ['in_stock', 'returned'].includes(u.status);

/** Why these units cannot be sent by the company, in one sentence per reason. */
export function notSendable(units) {
  const names = (list) => `${list.slice(0, 5).map((u) => u.serial).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;
  const waiting = units.filter((u) => u.ownerId == null && u.status === 'inspection');
  const held = units.filter((u) => u.ownerId == null && u.status === 'quarantined');
  const back = units.filter((u) => u.ownerId == null && u.status === 'vendor_returned');
  // Warehouses (modules/stores): on a transfer between two of the company's warehouses, or not found.
  const moving = units.filter((u) => u.ownerId == null && u.status === 'in_transit' && u.storeTransferId);
  const lost = units.filter((u) => u.ownerId == null && u.status === 'missing');
  const out = units.filter((u) => ![waiting, held, back, moving, lost].some((l) => l.includes(u)));
  return [
    waiting.length && `Waiting for inspection: ${names(waiting)}`,
    held.length && `Failed inspection and in quarantine: ${names(held)}`,
    back.length && `Sent back to the vendor: ${names(back)}`,
    moving.length && `On a transfer between warehouses: ${names(moving)}`,
    lost.length && `Missing from the warehouse: ${names(lost)}`,
    out.length && `Already sent out: ${names(out)}`,
  ].filter(Boolean).join('. ');
}

/** Adds events to units' histories (never edited afterwards). */
export async function addEvents(events, session) {
  if (!events.length) return;
  // One bulk insert, not a save per event: a receipt of thousands of serials stays fast (insertMany still validates each one).
  // Built by the server from records the caller already owns; the partner guard refuses bulk writes in a partner request, so it runs as the company.
  await asCompany(() => SerialEvent.insertMany(events, { session, ordered: true }));
}

// ---------------------------------------------------------------- warranty policy

/** Decided with the Super Admin (30 December 2026): 2 years, Option A, a 4-month dealer grace period. */
export const DEFAULT_POLICY = { months: 24, graceMonths: 4, startRule: 'sale_or_grace', replacement: 'remaining' };
export const policyKey = (scope, value) => (scope === 'default' ? '' : scope === 'product' ? String(value) : String(value || '').trim().toLowerCase());

/** The policy of a product: its own, else its category's, else its brand's, else the company default. Read as the company. */
export function policyFor(tenantId, product) {
  return asCompany(async () => {
    const or = [{ scope: 'default', value: '' }];
    if (product?._id) or.push({ scope: 'product', value: String(product._id) });
    if (product?.category) or.push({ scope: 'category', value: policyKey('category', product.category) });
    if (product?.brand) or.push({ scope: 'brand', value: policyKey('brand', product.brand) });
    const list = await WarrantyPolicy.find({ tenantId, $or: or }).lean();
    const pick = ['product', 'category', 'brand', 'default'].map((s) => list.find((x) => x.scope === s)).find(Boolean);
    return pick
      ? { policyId: pick._id, months: pick.months, graceMonths: pick.graceMonths, startRule: pick.startRule, replacement: pick.replacement }
      : { policyId: null, ...DEFAULT_POLICY };
  });
}

/**
 * A unit arrives at a partner (a receipt, or a shortage its seller said was delivered): it is the
 * partner's, in its stock, with its grace period from the policy, counted from `receivedAt` (the
 * receipt; a shortage said delivered arrived with its shipment). A grace period already over by `now`
 * (the dealer_purchase rule with the months passed, or Option A's for goods said delivered that long
 * after) starts its warranty on its last day. True when it started.
 */
export function takeIn(unit, partner, policy, now, saleDate = null, receivedAt = now) {
  unit.set({ ownerId: partner.id, toId: null, status: 'in_stock', receivedAt });
  setGrace(unit, policy, receivedAt, partner.kind === 'dealer', saleDate);
  const w = unit.warranty;
  return Boolean(w?.graceEndsAt && w.graceEndsAt <= now && startWarranty(unit, w.graceEndsAt, 'grace'));
}

/**
 * Gives a unit its policy and, for a dealer, its grace period. Option A counts it from the day the dealer
 * receives the unit; the brief's rule (dealer_purchase, 12.2) from the date of the sale to the dealer.
 */
export function setGrace(unit, policy, receivedAt, isDealer, saleDate = null) {
  if (unit.warranty?.startedAt) return;
  let graceEndsAt = null;
  if (isDealer && policy.startRule === 'sale_or_grace' && policy.graceMonths > 0) graceEndsAt = addMonths(receivedAt, policy.graceMonths);
  if (isDealer && policy.startRule === 'dealer_purchase') graceEndsAt = addMonths(saleDate || receivedAt, policy.graceMonths || 0);
  unit.set('warranty', { ...policy, graceEndsAt, startedAt: null, endsAt: null, startedBy: null });
}

/**
 * Starts a unit's warranty. Option A: at the sale to the end customer, or when the dealer's grace period
 * ends, whichever is first. dealer_purchase: always when the months after the dealer's purchase end, so a
 * sale before then leaves it scheduled. Returns how it started ('sale' / 'grace'), or null if it did not.
 */
export function startWarranty(unit, at, by) {
  const w = unit.warranty || {};
  if (w.startedAt) return null;
  let start = at;
  let how = by;
  if (by === 'sale' && w.startRule === 'sale_or_grace' && w.graceEndsAt && w.graceEndsAt < at) {
    start = w.graceEndsAt;
    how = 'grace';
  }
  if (by === 'sale' && w.startRule === 'dealer_purchase' && w.graceEndsAt) {
    if (w.graceEndsAt > at) return null; // the daily job starts it on its day
    start = w.graceEndsAt;
    how = 'grace';
  }
  unit.set('warranty.startedAt', start);
  unit.set('warranty.endsAt', addMonths(start, w.months || DEFAULT_POLICY.months));
  unit.set('warranty.startedBy', how);
  return how;
}

const daysTo = (d, now) => Math.max(0, Math.ceil((new Date(d) - now) / 86_400_000));

/**
 * Where a unit's warranty stands today (12.3), the same for staff, partners and customers: its state, its
 * start and end (known in advance under dealer_purchase: "scheduled"), the days left of the warranty or of
 * the grace period, and whether a claim can be raised (anything but expired or no warranty).
 */
export function warrantyState(w, now = new Date()) {
  if (!w || (!w.months && !w.startedAt)) return { state: 'none', eligible: false };
  const rule = w.startRule || null;
  const months = w.months || DEFAULT_POLICY.months;
  if (w.startedAt) {
    const expired = Boolean(w.endsAt && w.endsAt < now);
    return { state: expired ? 'expired' : 'active', startedAt: w.startedAt, endsAt: w.endsAt, startedBy: w.startedBy || null, months: w.months, rule, daysLeft: expired || !w.endsAt ? 0 : daysTo(w.endsAt, now), eligible: !expired };
  }
  if (w.graceEndsAt && rule === 'dealer_purchase') {
    return { state: 'scheduled', graceEndsAt: w.graceEndsAt, endsAt: addMonths(w.graceEndsAt, months), months: w.months, rule, graceDaysLeft: daysTo(w.graceEndsAt, now), eligible: true };
  }
  if (w.graceEndsAt) {
    return { state: 'grace', graceEndsAt: w.graceEndsAt, endsBy: addMonths(w.graceEndsAt, months), months: w.months, rule, graceDaysLeft: daysTo(w.graceEndsAt, now), eligible: true };
  }
  return { state: 'not_started', months: w.months || null, rule, eligible: true };
}

// ---------------------------------------------------------------- staff to tell

/**
 * Active staff with a permission (never portal logins). With `about` (the partner the notice is about) they are held to that partner's
 * account the way tellStaff holds them: the holders of its branch and of the roles that cover every branch, and its account manager.
 */
export async function staffWith(tenantId, perm, { about } = {}) {
  const account = about ? await accountOf(tenantId, about) : { branchId: null, ownerId: null };
  const ids = (await recipientsWithPerm(tenantId, perm, { branchId: account.branchId, limit: 0 })).map((u) => u._id);
  return account.ownerId && !ids.some((id) => sameId(id, account.ownerId)) ? [...ids, account.ownerId] : ids;
}
/** The Super Admins (tenant_admin), by their role: the events the brief sends to the Super Admin. */
export async function superAdminIds(tenantId) {
  return asCompany(async () => {
    const roles = await Role.find({ tenantId, key: 'tenant_admin' }).select('_id').lean();
    return (await User.find({ tenantId, status: 'active', tradePartnerId: null, roleId: { $in: roles.map((r) => r._id) } }).select('_id').lean()).map((u) => u._id);
  });
}
export async function tellSuperAdmins(tenantId, notice) {
  try {
    const ids = await superAdminIds(tenantId);
    await asCompany(async () => { for (const id of ids) await notify(tenantId, id, notice); });
  } catch { /* a notice never fails what it is called from */ }
}

/**
 * Where a partner's account sits in the company: the branch and the owner (its account manager) of the customer record behind a
 * distributor or dealer. A vendor, and a dealer that a distributor registered, have neither.
 */
export async function accountOf(tenantId, partnerId) {
  const none = { branchId: null, ownerId: null };
  const tp = partnerId ? await partnerBrief(tenantId, partnerId).catch(() => null) : null;
  if (!tp?.customerId) return none;
  const c = await asCompany(() => Customer.findOne({ tenantId, _id: tp.customerId }).select('branchId ownerId').lean());
  return { branchId: c?.branchId || null, ownerId: c?.ownerId || null };
}

/**
 * Tells the company's staff who hold `perm` right now. With `about` (the partner the notice is about) it is held to that partner's
 * account: staff held to another branch than the one of its customer record are not told (the roles that cover every branch are),
 * and its account manager, the customer's owner, is told as well when the type lets their role hear of it at all. A notice
 * that names its own `branchId` keeps it. Each is checked again as it is sent: the permission, the branch and the page the link
 * opens (services/notification-guard.js). Returns how many were told.
 */
export async function tellStaff(tenantId, perm, notice, { except, about } = {}) {
  try {
    const account = about ? await accountOf(tenantId, about) : { branchId: null, ownerId: null };
    const branchId = notice.branchId ?? account.branchId;
    const holders = (await recipientsWithPerm(tenantId, perm, { branchId, limit: 0 })).map((u) => u._id).filter((id) => !sameId(id, except));
    const told = await asCompany(() => notifyMany(tenantId, holders, { needs: perm, ...(branchId ? { branchId } : {}), ...notice }));
    const manager = account.ownerId;
    if (manager && !sameId(manager, except) && !holders.some((id) => sameId(id, manager))) {
      told.push(...await asCompany(() => notifyMany(tenantId, [manager], { ...notice, branchId: undefined })));
    }
    return told.length;
  } catch {
    return 0;
  }
}

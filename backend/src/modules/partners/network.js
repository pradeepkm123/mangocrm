import { Customer, User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { customerBalances, overdueInvoices } from '../billing-plus/balances.js';
import { BillingProfile } from '../billing-plus/model.js';
import { creditBought } from '../billing-plus/monthly-credit.js';
import { TradePartner, TradeLink, TradeTransfer, StockBalance, RetailSale, WarrantyClaim, TradeOrder, ReturnNote } from './model.js';
import { giveLogin, resendLogin, loginStatus, partnerStatus, loginsOf } from './service.js';
import { linkCredit, tradeBalances } from './trade.js';
import { idOf } from './common.js';
import { tellPartner } from './notices.js';
import { noteCreditChange } from '../finance/history.js';
import { assertCanLink, ensureCodes, nextCode } from './dealers.js';

export { reassignReview, reassignDealer } from './dealers.js';

/**
 * The Super Admin's side of the distributor and dealer network (phases 3, 4 and 8): who is a
 * partner, its logins, which distributors supply which dealer and on what terms, and how each
 * partner is doing. Everyone who sees customers sees the network; only the Super Admin changes it.
 */
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'partners' });
const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
const superAdminOnly = (ctx) => { if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin changes the partner network'); };
const about = (tp) => ({ entity: 'TradePartner', entityId: tp._id });

async function partnerOf(ctx, id) {
  const tp = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(id), kind: { $in: ['distributor', 'dealer'] } });
  if (!tp) throw ApiError.notFound('Partner not found');
  return tp;
}

/** Per partner: what it bought from the company and owes, its stock, its own sales and its open claims. */
async function figures(ctx, list) {
  const ids = list.map((x) => x._id);
  const custIds = list.map((x) => x.customerId).filter(Boolean);
  const t = { tenantId: ctx.tenantId };
  const [bal, stock, sales, retail, claims, orders, returns] = await Promise.all([
    custIds.length ? customerBalances(ctx, custIds) : new Map(),
    StockBalance.aggregate([{ $match: { ...t, partnerId: { $in: ids } } }, { $group: { _id: '$partnerId', onHand: { $sum: '$onHand' }, incoming: { $sum: '$incoming' }, low: { $sum: { $cond: [{ $and: [{ $gt: ['$lowAt', 0] }, { $lte: [{ $subtract: ['$onHand', '$reserved'] }, '$lowAt'] }] }, 1, 0] } } } }]),
    TradeTransfer.aggregate([{ $match: { ...t, sellerId: { $in: ids }, state: { $ne: 'cancelled' } } }, { $group: { _id: '$sellerId', total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
    RetailSale.aggregate([{ $match: { ...t, dealerId: { $in: ids } } }, { $group: { _id: '$dealerId', total: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } }]),
    WarrantyClaim.aggregate([{ $match: { ...t, partnerId: { $in: ids }, state: { $in: ['raised', 'forwarded', 'accepted'] } } }, { $group: { _id: '$partnerId', n: { $sum: 1 } } }]),
    TradeOrder.aggregate([{ $match: { ...t, buyerId: { $in: ids }, sellerId: null, state: 'sent' } }, { $group: { _id: '$buyerId', n: { $sum: 1 } } }]),
    ReturnNote.aggregate([{ $match: { ...t, buyerId: { $in: ids }, sellerId: null, state: 'requested' } }, { $group: { _id: '$buyerId', n: { $sum: 1 } } }]),
  ]);
  const by = (rows) => new Map(rows.map((r) => [String(r._id), r]));
  const [st, sl, rt, cl, od, rn] = [by(stock), by(sales), by(retail), by(claims), by(orders), by(returns)];
  const overdue = new Map();
  for (const x of list) {
    if (!x.customerId) continue;
    const late = await overdueInvoices(ctx, x.customerId);
    overdue.set(String(x._id), late.reduce((a, d) => a + Math.max(0, d.totals.grandTotal - (d.amountPaid || 0) - (d.amountCredited || 0)), 0));
  }
  return (x) => {
    const b = x.customerId ? bal.get(String(x.customerId)) : null;
    const k = String(x._id);
    return {
      purchased: b?.billed || 0, owes: b?.balance || 0, overdue: overdue.get(k) || 0, creditLimit: b?.creditLimit || 0, creditDays: b?.creditDays || 0,
      stock: { onHand: st.get(k)?.onHand || 0, incoming: st.get(k)?.incoming || 0, low: st.get(k)?.low || 0 },
      sales: { total: sl.get(k)?.total || 0, n: sl.get(k)?.n || 0 }, retail: { total: rt.get(k)?.total || 0, n: rt.get(k)?.n || 0 },
      openClaims: cl.get(k)?.n || 0, openOrders: od.get(k)?.n || 0, openReturns: rn.get(k)?.n || 0,
    };
  };
}

export async function listNetwork(ctx, q = {}) {
  await ensureCodes(ctx.tenantId);
  const f = { tenantId: ctx.tenantId, kind: q.kind ? q.kind : { $in: ['distributor', 'dealer'] } };
  if (q.q) f.$or = [{ name: new RegExp(escapeRegex(q.q), 'i') }, { code: new RegExp(`^${escapeRegex(q.q)}`, 'i') }];
  const list = await TradePartner.find(f).sort({ kind: 1, name: 1 }).limit(500).lean();
  const regIds = [...new Set(list.map((x) => x.registeredBy).filter(Boolean).map(String))];
  const regs = regIds.length ? new Map((await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: regIds } }).select('name').lean()).map((r) => [String(r._id), r.name])) : new Map();
  const [fig, links, logins] = await Promise.all([
    figures(ctx, list),
    TradeLink.find({ tenantId: ctx.tenantId, active: true }).select('distributorId dealerId').lean(),
    User.aggregate([{ $match: { tenantId: ctx.tenantId, tradePartnerId: { $in: list.map((x) => x._id) } } }, { $group: { _id: '$tradePartnerId', n: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$status', 'active'] }, 1, 0] } } } }]).option({ withPartners: true }),
  ]);
  const lg = new Map(logins.map((r) => [String(r._id), r]));
  // A dealer's one assigned distributor, by name.
  const dn = new Map(list.filter((x) => x.kind === 'distributor').map((x) => [String(x._id), x.name]));
  const missing = links.filter((l) => !dn.has(String(l.distributorId))).map((l) => l.distributorId);
  if (missing.length) for (const r of await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: missing } }).select('name').lean()) dn.set(String(r._id), r.name);
  const distributorOf = (dealerId) => {
    const l = links.find((k) => String(k.dealerId) === String(dealerId));
    return l ? { id: String(l.distributorId), name: dn.get(String(l.distributorId)) || '—' } : null;
  };
  return {
    items: list.map((x) => ({
      id: String(x._id), kind: x.kind, name: x.name, code: x.code || '', status: x.status, customerId: idOf(x.customerId),
      registeredBy: x.registeredBy ? { id: String(x.registeredBy), name: regs.get(String(x.registeredBy)) || '—' } : null,
      ...(x.kind === 'dealer' ? { distributor: distributorOf(x._id) } : {}),
      logins: lg.get(String(x._id))?.n || 0, activeLogins: lg.get(String(x._id))?.active || 0,
      links: links.filter((l) => String(l.distributorId) === String(x._id) || String(l.dealerId) === String(x._id)).length,
      ...fig(x),
    })),
    canManage: isSuperAdmin(ctx),
  };
}

/** The Super Admin makes one of the company's customers a distributor or a dealer. */
export async function addPartner(ctx, { customerId, kind }) {
  superAdminOnly(ctx);
  const c = await Customer.findOne({ tenantId: ctx.tenantId, _id: assertId(customerId), deletedAt: null }).select('name');
  if (!c) throw ApiError.notFound('Customer not found');
  if (await TradePartner.exists({ tenantId: ctx.tenantId, customerId: c._id })) throw ApiError.conflict(`${c.name} is already in the partner network`);
  const tp = await TradePartner.create({ tenantId: ctx.tenantId, kind, name: c.name, customerId: c._id, code: await nextCode(ctx.tenantId, kind), createdBy: ctx.userId });
  await audit(ctx, 'partner.add', { ...about(tp), summary: `Made ${c.name} a ${kind}` });
  changed(ctx);
  return getPartner(ctx, tp._id);
}

export async function getPartner(ctx, id) {
  await ensureCodes(ctx.tenantId);
  const tp = await partnerOf(ctx, id);
  const [fig, logins, links, profile] = await Promise.all([
    figures(ctx, [tp.toObject()]),
    loginsOf(ctx, tp._id),
    TradeLink.find({ tenantId: ctx.tenantId, [tp.kind === 'dealer' ? 'dealerId' : 'distributorId']: tp._id }).lean(),
    tp.customerId ? BillingProfile.findOne({ tenantId: ctx.tenantId, customerId: tp.customerId }).lean() : null,
  ]);
  const others = await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: [...links.map((l) => (tp.kind === 'dealer' ? l.distributorId : l.dealerId)), ...(tp.registeredBy ? [tp.registeredBy] : [])] } }).select('name status code').lean();
  const nm = new Map(others.map((o) => [String(o._id), o]));
  const linkRows = [];
  for (const l of links) {
    const other = tp.kind === 'dealer' ? l.distributorId : l.dealerId;
    linkRows.push({
      id: String(l._id), active: l.active, creditDays: l.creditDays, creditLimit: l.creditLimit, blockOverdue: l.blockOverdue,
      since: l.createdAt, endedAt: l.endedAt || null, endReason: l.endReason || '',
      partner: { id: String(other), name: nm.get(String(other))?.name || '—', code: nm.get(String(other))?.code || '', status: nm.get(String(other))?.status || null },
      credit: l.active ? await linkCredit(ctx, l) : null,
    });
  }
  const balances = tp.kind === 'distributor' ? await tradeBalances(ctx, 'seller', tp._id) : await tradeBalances(ctx, 'buyer', tp._id);
  // A monthly limit: what they have bought on credit so far this month.
  const bought = profile?.creditPeriod === 'monthly' && tp.customerId ? await creditBought(ctx, idOf(tp.customerId)) : null;
  return {
    id: String(tp._id), kind: tp.kind, name: tp.name, code: tp.code || '', status: tp.status, customerId: idOf(tp.customerId), createdAt: tp.createdAt,
    registeredBy: tp.registeredBy ? { id: String(tp.registeredBy), name: nm.get(String(tp.registeredBy))?.name || '—' } : null,
    figures: fig(tp.toObject()), logins, links: linkRows, balances,
    companyCredit: { creditLimit: profile?.creditLimit || 0, creditPeriod: profile?.creditPeriod === 'monthly' ? 'monthly' : 'total', creditDays: profile?.creditDays || 0, blockOverdue: profile?.blockOverdue ?? null, boughtThisMonth: bought ? bought.used : null },
    canManage: isSuperAdmin(ctx),
  };
}

export async function setNetworkStatus(ctx, id, { status }) {
  const tp = await partnerOf(ctx, id);
  await partnerStatus(ctx, tp, status, about(tp));
  changed(ctx);
  return getPartner(ctx, id);
}

export async function addNetworkLogin(ctx, id, input) {
  const tp = await partnerOf(ctx, id);
  const out = await giveLogin(ctx, tp, input, about(tp));
  changed(ctx);
  return out;
}
export async function resendNetworkInvite(ctx, id, userId) {
  return resendLogin(ctx, await partnerOf(ctx, id), userId, { entity: 'TradePartner', entityId: assertId(id) });
}
export async function setNetworkLogin(ctx, id, userId, { status }) {
  const tp = await partnerOf(ctx, id);
  return loginStatus(ctx, tp, userId, status, about(tp));
}

/** The Super Admin lets a distributor supply a dealer, on these first terms (the distributor can change them later). */
export async function addLink(ctx, input) {
  superAdminOnly(ctx);
  const [d, r] = await Promise.all([partnerOf(ctx, input.distributorId), partnerOf(ctx, input.dealerId)]);
  if (d.kind !== 'distributor' || r.kind !== 'dealer') throw ApiError.badRequest('Link a distributor to a dealer');
  // A dealer has one assigned distributor: changing it is Move dealer (reassignDealer), which closes the old link.
  await assertCanLink(ctx, r._id, d._id);
  const prev = await TradeLink.findOne({ tenantId: ctx.tenantId, distributorId: d._id, dealerId: r._id }).select('creditLimit creditDays active').lean();
  const l = await TradeLink.findOneAndUpdate(
    { tenantId: ctx.tenantId, distributorId: d._id, dealerId: r._id },
    { $unset: { endedAt: 1, endedBy: 1, endReason: 1 }, $set: { active: true, ...(input.creditDays !== undefined ? { creditDays: input.creditDays } : {}), ...(input.creditLimit !== undefined ? { creditLimit: input.creditLimit } : {}), ...(input.blockOverdue !== undefined ? { blockOverdue: input.blockOverdue } : {}) }, $setOnInsert: { createdBy: ctx.userId } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  ).catch((err) => { throw err?.code === 11000 ? ApiError.conflict('This dealer was given a distributor a moment ago. Refresh and look again.') : err; });
  if (prev) await noteCreditChange(ctx, { kind: 'network', linkId: l._id, partnerId: r._id, providerId: d._id, from: { limit: prev.creditLimit, days: prev.creditDays }, to: { limit: l.creditLimit, days: l.creditDays }, why: 'edit' });
  await audit(ctx, 'partner.link', { entity: 'TradeLink', entityId: l._id, summary: `${d.name} may supply ${r.name} (${l.creditDays} days, limit ₹${(l.creditLimit / 100).toLocaleString('en-IN')})` });
  // A dealer newly assigned (19.1): its distributor and the dealer are told.
  if (!prev?.active) {
    await tellPartner(ctx.tenantId, { _id: d._id }, { type: 'partner', title: `New dealer: ${r.name}`, body: `The company assigned ${r.name} to you.`, link: '/portal/selling?tab=dealers' });
    await tellPartner(ctx.tenantId, { _id: r._id }, { type: 'partner', title: `Your distributor is ${d.name}`, body: `The company assigned you to ${d.name}. You can buy from it and from the company.`, link: '/portal/buying?tab=suppliers' });
  }
  changed(ctx);
  return { id: String(l._id), distributorId: String(d._id), dealerId: String(r._id), creditDays: l.creditDays, creditLimit: l.creditLimit, blockOverdue: l.blockOverdue, active: l.active };
}

export async function updateLink(ctx, id, input) {
  superAdminOnly(ctx);
  const l = await TradeLink.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!l) throw ApiError.notFound('Link not found');
  const starting = input.active === true && !l.active;
  const ending = input.active === false && l.active;
  if (starting) await assertCanLink(ctx, l.dealerId, l.distributorId);
  const was = { limit: l.creditLimit, days: l.creditDays };
  for (const k of ['creditDays', 'creditLimit', 'blockOverdue', 'active']) if (input[k] !== undefined) l[k] = input[k];
  if (ending) Object.assign(l, { endedAt: new Date(), endedBy: ctx.userId, endReason: 'Ended by the company' });
  if (starting) Object.assign(l, { endedAt: undefined, endedBy: undefined, endReason: undefined });
  try {
    await l.save();
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict('This dealer already has a distributor. Use Move dealer to change it.');
    throw err;
  }
  await noteCreditChange(ctx, { kind: 'network', linkId: l._id, partnerId: l.dealerId, providerId: l.distributorId, from: was, to: { limit: l.creditLimit, days: l.creditDays }, why: 'edit', note: input.reason });
  await audit(ctx, 'partner.link_update', { entity: 'TradeLink', entityId: l._id, summary: `${l.active ? 'Changed the terms of' : 'Ended'} a distributor–dealer link` });
  changed(ctx);
  return { id: String(l._id), creditDays: l.creditDays, creditLimit: l.creditLimit, blockOverdue: l.blockOverdue, active: l.active };
}

/** Customers that can still become partners (for the "add a partner" picker). */
export async function candidateCustomers(ctx, q = {}) {
  const taken = await TradePartner.distinct('customerId', { tenantId: ctx.tenantId, customerId: { $ne: null } });
  const f = { tenantId: ctx.tenantId, deletedAt: null, _id: { $nin: taken } };
  if (q.q) f.$or = [{ name: new RegExp(escapeRegex(q.q), 'i') }, { company: new RegExp(escapeRegex(q.q), 'i') }, { phone: new RegExp(escapeRegex(q.q), 'i') }];
  const list = await Customer.find(f).sort({ name: 1 }).limit(30).select('name company phone city').lean();
  return list.map((c) => ({ id: String(c._id), name: c.name, company: c.company || '', phone: c.phone || '', city: c.city || '' }));
}

import { Product } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId, can } from '../../middleware/auth.js';
import { asCompany } from '../../utils/tenantContext.js';
import { withTxn } from '../../services/billing.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';
import { emitEvent } from '../../jobs/events.js';
import { WarrantyCase } from '../serviceops/model.js';
import { create as openCase } from '../serviceops/warranty.service.js';
import { warranty as inventoryWarranty } from '../warehouse/service.js';
import { TradePartner, TradeTransfer, RetailSale, ReturnNote, SerialUnit, SerialEvent, WarrantyPolicy, WarrantyClaim } from './model.js';
import { tellPartner, dayIst } from './notices.js';
import { ymdOf } from '../billing-plus/util.js';
import { Vendor } from '../billing-plus/model.js';
import { vendorCover, vendorLife } from '../procure/lifecycle.js';
import {
  DEFAULT_POLICY, policyKey, idOf, sameId, page, me, partnerNames, seriesNumber, addEvents, startWarranty, warrantyState, normSerial, tellStaff, addMonths, moveState,
} from './common.js';

/**
 * Warranty in the network (phases 5 to 7): the serial register's search, the warranty policies set by
 * the Super Admin, the job that starts a warranty when a dealer's grace period ends, and claims raised
 * by dealers, which the company takes into its existing warranty desk.
 */
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'partners' });
const ymd = (d) => (d ? ymdOf(d) : null); // the India-time day (the UTC day is the day before until 05:30)
const superAdminOnly = (ctx) => { if (ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only the Super Admin sets warranty policies'); };

// ------------------------------------------------------------------ policies

const RULE_TEXT = {
  sale_or_grace: (m) => `from the sale or ${m} months after the dealer receives it`,
  sale_only: () => 'from the sale only',
  dealer_purchase: (m) => `${m} months after the dealer's purchase, whatever the sale date`,
};
const policyView = (x) => ({ id: idOf(x._id), scope: x.scope, value: x.value || '', label: x.label || '', months: x.months, graceMonths: x.graceMonths, startRule: x.startRule, replacement: x.replacement, updatedAt: x.updatedAt || null });

export async function listPolicies(ctx) {
  const list = await WarrantyPolicy.find({ tenantId: ctx.tenantId }).sort({ scope: 1, label: 1 }).lean();
  const def = list.find((x) => x.scope === 'default');
  return {
    default: def ? policyView(def) : { id: null, scope: 'default', value: '', label: 'Company default', ...DEFAULT_POLICY, builtIn: true },
    items: list.filter((x) => x.scope !== 'default').map(policyView),
    canManage: ctx.roleKey === 'tenant_admin',
  };
}

export async function savePolicy(ctx, input) {
  superAdminOnly(ctx);
  let label = input.scope === 'default' ? 'Company default' : String(input.value || '').trim();
  if (input.scope === 'product') {
    const p = await Product.findOne({ tenantId: ctx.tenantId, _id: assertId(input.value) }).select('name').lean();
    if (!p) throw ApiError.badRequest('Product not found');
    label = p.name;
  } else if (input.scope !== 'default' && !label) throw ApiError.badRequest(`Enter the ${input.scope}`);
  const value = policyKey(input.scope, input.value);
  const x = await WarrantyPolicy.findOneAndUpdate(
    { tenantId: ctx.tenantId, scope: input.scope, value },
    { $set: { label, months: input.months, graceMonths: input.graceMonths, startRule: input.startRule, replacement: input.replacement, updatedBy: ctx.userId } },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
  );
  await audit(ctx, 'warranty.policy', { entity: 'WarrantyPolicy', entityId: x._id, summary: `Warranty for ${label}: ${x.months} months, ${RULE_TEXT[x.startRule]?.(x.graceMonths) || x.startRule}` });
  return policyView(x);
}

export async function removePolicy(ctx, id) {
  superAdminOnly(ctx);
  const x = await WarrantyPolicy.findOneAndDelete({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!x) throw ApiError.notFound('Policy not found');
  await audit(ctx, 'warranty.policy_remove', { entity: 'WarrantyPolicy', entityId: x._id, summary: `Removed the warranty policy for ${x.label}` });
  return { ok: true };
}

// ------------------------------------------------------------------ the activation job

/**
 * Every 6 hours: units still in a dealer's stock whose grace period has ended get their warranty
 * started on the day the grace period ended (Option A), and each dealer is told once per run.
 * Units already sold started at their sale; policies set to "from the sale only" never start here.
 * Under the brief's rule (dealer_purchase, 12.2) every unit starts on its day, wherever it is now: in the
 * dealer's stock, sold to an end customer, with service or returned.
 */
export async function activateDue({ tenantId, now = new Date() }) {
  const due = await SerialUnit.find({
    tenantId, 'warranty.startedAt': null, 'warranty.graceEndsAt': { $ne: null, $lte: now },
    $or: [
      { status: 'in_stock', 'warranty.startRule': 'sale_or_grace' },
      { status: { $in: ['in_stock', 'sold', 'with_service', 'returned', 'in_transit'] }, 'warranty.startRule': 'dealer_purchase' },
    ],
  }).limit(500);
  if (!due.length) return { started: 0 };
  const byDealer = new Map();
  for (const u of due) {
    const fixed = u.warranty.startRule === 'dealer_purchase';
    startWarranty(u, u.warranty.graceEndsAt, 'grace');
    await u.save();
    await addEvents([{ tenantId, unitId: u._id, serial: u.serial, at: u.warranty.graceEndsAt, kind: 'warranty_auto', partnerId: u.ownerId, note: fixed ? `${u.warranty.graceMonths} months after the dealer's purchase ended` : `The ${u.warranty.graceMonths}-month grace period ended unsold` }]);
    if (u.ownerId) byDealer.set(String(u.ownerId), [...(byDealer.get(String(u.ownerId)) || []), u]);
  }
  for (const [dealerId, units] of byDealer) {
    const sold = units.filter((u) => u.status !== 'in_stock').length;
    const list = `${units.slice(0, 4).map((u) => u.serial).join(', ')}${units.length > 4 ? ` and ${units.length - 4} more` : ''}`;
    await tellPartner(tenantId, { _id: dealerId }, {
      type: 'portal.warranty', title: `Warranty started on ${units.length} unit${units.length === 1 ? '' : 's'}${sold ? '' : ' in your stock'}`, link: '/portal/warranty',
      body: units.some((u) => u.warranty.startRule === 'dealer_purchase')
        ? `The months after your purchase ended: ${list}. Their warranty runs from that day${sold ? `, ${sold} of them already sold` : ''}.`
        : `The grace period ended before they were sold: ${list}. Their warranty runs from that day.`,
    });
  }
  logger.info({ tenantId: String(tenantId), started: due.length }, 'warranties started at the end of the grace period');
  return { started: due.length };
}

// ------------------------------------------------------------------ serial search

/**
 * `audited`: when a stock audit of the company's last counted the unit or missed it (its 'found' and
 * 'lost' steps, which no partner reads). `onShort`: the unit is on a shortage of this partner's still to
 * be decided. `credited`: the company's now, and found in its stock before one of this buyer's shortages
 * was decided, so credited on it (credited, or said delivered with the rest), never delivered.
 */
const unitStatus = (u, p, events = [], audited = null, onShort = false, credited = false) => {
  if (!p) return u.status;
  // Reported missing at a receipt (J3): so to its seller and its buyer, until said delivered, even once a
  // stock audit found it in the company's stock (its note is still to decide); still so to the buyer
  // once credited (written off), the seller's unit that never reached it, unless a stock audit has
  // counted it or missed it since (then it is the company's own matter).
  if (onShort) return 'missing';
  const off = [...events].reverse().find((e) => e.kind === 'written_off' && sameId(e.otherId, p.id));
  const offStill = off && !(audited && new Date(audited) > new Date(off.at));
  if (u.status === 'missing' && (sameId(u.ownerId, p.id) || sameId(u.toId, p.id) || offStill)) return 'missing';
  if (sameId(u.ownerId, p.id)) return u.status === 'sold' ? 'sold_by_you' : u.status === 'in_transit' ? 'sending' : u.status === 'with_service' ? 'with_service' : 'in_your_stock';
  if (sameId(u.toId, p.id)) return 'coming_to_you';
  // Never reached it: found in the company's stock first, then credited on its shortage (K3).
  if (credited) return 'credited';
  return 'passed_on';
};

/**
 * Staff: one serial's whole life in MangoFlo, plus what the inventory software has of it (read only).
 * A unit bought on a purchase order starts with its vendor's steps (ordered, confirmed, listed on the
 * vendor's dispatch: procure/lifecycle.js), and shows the vendor's warranty on it.
 */
export async function serialSearch(ctx, code) {
  const serial = normSerial(code);
  if (serial.length < 3) throw ApiError.badRequest('Type at least 3 characters of the serial number');
  const u = await SerialUnit.findOne({ tenantId: ctx.tenantId, serial }).lean();
  let inventory;
  try {
    inventory = await inventoryWarranty(ctx, serial);
  } catch (err) {
    inventory = { error: err?.message || 'The inventory software could not be read' };
  }
  if (!u) return { serial, found: false, inventory };
  const [events, transfers, sale, claims, life] = await Promise.all([
    SerialEvent.find({ tenantId: ctx.tenantId, unitId: u._id }).sort({ at: 1, _id: 1 }).lean(),
    TradeTransfer.find({ tenantId: ctx.tenantId, 'lines.serials': serial }).sort({ date: 1 }).select('number date sellerId buyerId state invoiceId lines.rate lines.serials').lean(),
    u.retailSaleId ? RetailSale.findOne({ tenantId: ctx.tenantId, _id: u.retailSaleId }).select('number date customer totals').lean() : null,
    WarrantyClaim.find({ tenantId: ctx.tenantId, unitId: u._id }).sort({ createdAt: -1 }).select('number state outcome problem createdAt caseId').lean(),
    vendorLife(ctx, u),
  ]);
  const names = await partnerNames(ctx.tenantId, [u.ownerId, u.toId, ...events.flatMap((e) => [e.partnerId, e.otherId]), ...transfers.flatMap((t) => [t.sellerId, t.buyerId])]);
  const nm = (id) => (id ? names.get(String(id))?.name || '—' : ctx.tenantName || 'The company');
  return {
    serial, found: true,
    unit: { id: String(u._id), serial: u.serial, name: u.name, brand: u.brand || '', category: u.category || '', status: u.status, owner: u.ownerId ? nm(u.ownerId) : null, to: u.toId ? nm(u.toId) : null, customer: u.customer?.name ? u.customer : null, receivedAt: u.receivedAt || null, soldAt: u.soldAt || null, replacedBy: u.replacedBy || null, replaces: u.replaces || null },
    warranty: warrantyState(u.warranty),
    source: life.source,
    events: [
      ...life.steps.map((s) => ({ ...s, other: null })),
      ...events.map((e) => ({ at: e.at, kind: e.kind, by: e.partnerId ? nm(e.partnerId) : ctx.tenantName, other: e.otherId ? nm(e.otherId) : null, ref: e.ref?.number || '', note: e.note || '' })),
    ].sort((a, b) => new Date(a.at) - new Date(b.at)),
    transfers: transfers.map((t) => ({ id: String(t._id), number: t.number, date: t.date, state: t.state, seller: nm(t.sellerId), buyer: nm(t.buyerId), rate: t.lines.find((l) => (l.serials || []).includes(serial))?.rate || 0, invoiceId: idOf(t.invoiceId) })),
    sale: sale ? { id: String(sale._id), number: sale.number, date: sale.date, customer: sale.customer } : null,
    claims: claims.map((c) => ({ id: String(c._id), number: c.number, state: c.state, outcome: c.outcome, problem: c.problem, createdAt: c.createdAt, caseId: idOf(c.caseId) })),
    inventory,
  };
}

/** Portal: a unit the partner holds, is getting or held, and only its own part of the history. */
export async function portalSerial(ctx, code) {
  const p = me(ctx, 'distributor', 'dealer');
  const serial = normSerial(code);
  if (serial.length < 3) throw ApiError.badRequest('Type at least 3 characters of the serial number');
  const u = await SerialUnit.findOne({ tenantId: ctx.tenantId, serial }).lean();
  if (!u) throw ApiError.notFound('This serial number is not one of yours');
  const [events, audited, onShort, credited] = await Promise.all([
    SerialEvent.find({ tenantId: ctx.tenantId, unitId: u._id }).sort({ at: 1, _id: 1 }).lean(),
    // The company's own audit steps, read only for the status: never shown to the partner.
    u.status === 'missing' ? asCompany(() => SerialEvent.findOne({ tenantId: ctx.tenantId, unitId: u._id, kind: { $in: ['found', 'lost'] } }).sort({ at: -1 }).select('at').lean()) : null,
    // Not its own and not on its way to it: on one of its shortages still to decide (a stock audit found it since).
    !sameId(u.ownerId, p.id) && !sameId(u.toId, p.id) ? ReturnNote.exists({ tenantId: ctx.tenantId, kind: 'shortage', state: 'requested', 'lines.serials': u.serial, $or: [{ buyerId: p.id }, { sellerId: p.id }] }) : null,
    // Still the company's, headed to no one: found in its stock before one of this buyer's shortages was decided, so credited on it.
    u.ownerId == null && u.toId == null ? ReturnNote.exists({ tenantId: ctx.tenantId, kind: 'shortage', buyerId: p.id, state: { $in: ['accepted', 'declined'] }, foundSerials: u.serial }) : null,
  ]);
  const names = await partnerNames(ctx.tenantId, events.flatMap((e) => [e.partnerId, e.otherId]));
  const nm = (id) => (id ? (sameId(id, p.id) ? 'You' : names.get(String(id))?.name || '—') : ctx.tenantName || 'The company');
  const holder = sameId(u.ownerId, p.id);
  const claims = await WarrantyClaim.find({ tenantId: ctx.tenantId, unitId: u._id }).sort({ createdAt: -1 }).select('number state outcome createdAt').lean();
  return {
    serial: u.serial, name: u.name, status: unitStatus(u, p, events, audited?.at, Boolean(onShort), Boolean(credited)),
    warranty: warrantyState(u.warranty),
    // The end customer only to the dealer that sold it.
    customer: holder && u.customer?.name ? u.customer : null,
    soldAt: holder ? u.soldAt || null : null,
    events: events.map((e) => ({ at: e.at, kind: e.kind, by: nm(e.partnerId), other: e.otherId ? nm(e.otherId) : null, ref: e.ref?.number || '', note: e.note || '' })),
    claims: claims.map((c) => ({ id: String(c._id), number: c.number, state: c.state, outcome: c.outcome, createdAt: c.createdAt })),
    canClaim: holder && ['in_stock', 'sold'].includes(u.status) && warrantyState(u.warranty).state !== 'expired' && !claims.some((c) => OPEN.includes(c.state)),
  };
}

/** The partner's units, by status (its stock of serial numbers). */
export async function portalUnits(ctx, q) {
  const p = me(ctx, 'distributor', 'dealer');
  const f = { tenantId: ctx.tenantId, ownerId: p.id, ...(q.status ? { status: q.status } : { status: { $in: ['in_stock', 'in_transit', 'with_service'] } }) };
  if (q.q) f.serial = { $regex: `^${normSerial(q.q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}` };
  const { skip, limit } = page(q);
  const [rows, total] = await Promise.all([SerialUnit.find(f).sort({ receivedAt: -1, _id: -1 }).skip(skip).limit(limit).select('serial name status receivedAt soldAt warranty customer').lean(), SerialUnit.countDocuments(f)]);
  return { items: rows.map((u) => ({ serial: u.serial, name: u.name, status: u.status, receivedAt: u.receivedAt || null, soldAt: u.soldAt || null, warranty: warrantyState(u.warranty), customer: u.customer?.name || '' })), total, page: q.page || 1, limit };
}

// ------------------------------------------------------------------ claims

const OPEN = ['raised', 'forwarded', 'accepted'];

async function claimViews(ctx, list, { staff = false } = {}) {
  const names = await partnerNames(ctx.tenantId, list.flatMap((c) => [c.partnerId, c.supplierId, c.withId]));
  // For staff: the vendor's warranty on units bought on a purchase order (procure/lifecycle.js).
  const units = staff && list.length ? await SerialUnit.find({ tenantId: ctx.tenantId, _id: { $in: list.map((c) => c.unitId).filter(Boolean) }, vendorId: { $ne: null } }).select('vendorId vendorWarranty').lean() : [];
  const vendors = units.length ? await Vendor.find({ tenantId: ctx.tenantId, _id: { $in: units.map((u) => u.vendorId) } }).select('name').lean() : [];
  const unitOf = new Map(units.map((u) => [String(u._id), u]));
  const vendorName = new Map(vendors.map((v) => [String(v._id), v.name]));
  const vendorWarranty = (c) => {
    const u = unitOf.get(String(c.unitId));
    return u ? vendorCover(u, vendorName.get(String(u.vendorId)), c.createdAt) : null;
  };
  const cases = list.some((c) => c.caseId) ? await asCompany(() => WarrantyCase.find({ tenantId: ctx.tenantId, _id: { $in: list.map((c) => c.caseId).filter(Boolean) } }).select('caseNo status').lean()) : [];
  const cs = new Map(cases.map((x) => [String(x._id), x]));
  const nm = (id) => (id ? names.get(String(id))?.name || '—' : ctx.tenantName || 'The company');
  return list.map((c) => ({
    id: String(c._id), number: c.number, serial: c.serial, name: c.name || '', state: c.state, outcome: c.outcome || null, replacementSerial: c.replacementSerial || '',
    // The end customer is the raising dealer's own: shown to it and to staff, never to the distributor.
    problem: c.problem, customer: c.customer?.name && (!ctx.partner || sameId(c.partnerId, ctx.partner.id)) ? c.customer : null, createdAt: c.createdAt, closedAt: c.closedAt || null,
    raisedBy: { id: String(c.partnerId), name: nm(c.partnerId) }, supplier: c.supplierId ? { id: String(c.supplierId), name: nm(c.supplierId) } : null,
    with: c.withId ? { id: String(c.withId), name: nm(c.withId) } : { id: null, name: ctx.tenantName || 'The company' },
    case: c.caseId ? { ...(staff ? { id: String(c.caseId) } : {}), no: cs.get(String(c.caseId))?.caseNo || null, status: cs.get(String(c.caseId))?.status || null } : null,
    history: (c.history || []).map((h) => ({ at: h.at, state: h.state, text: h.text, byName: h.byName })),
    ...(staff ? { vendorWarranty: vendorWarranty(c) } : {}),
  }));
}
const claimView = async (ctx, c, o) => (await claimViews(ctx, [c.toObject ? c.toObject() : c], o))[0];
const log = (c, state, text, ctx) => c.history.push({ at: new Date(), state, text, byName: ctx.partner ? `${ctx.userName} (${ctx.partner.name})` : ctx.userName });

/** Raised by the partner that holds (or sold) the unit; it goes to the distributor that supplied it, else to the company. */
export async function raiseClaim(ctx, input) {
  const p = me(ctx, 'distributor', 'dealer');
  const serial = normSerial(input.serial);
  const u = await SerialUnit.findOne({ tenantId: ctx.tenantId, serial, ownerId: p.id });
  if (!u) throw ApiError.badRequest('This serial number is not in your stock and was not sold by you');
  if (!['in_stock', 'sold'].includes(u.status)) throw ApiError.conflict(u.status === 'with_service' ? 'This unit is already with the service desk' : 'This unit is not with you');
  const ws = warrantyState(u.warranty);
  if (ws.state === 'expired') throw ApiError.conflict(`The warranty ended on ${dayIst(ws.endsAt)}`);
  // The distributor that sold it to this dealer, if any.
  const t = u.transferId ? await TradeTransfer.findOne({ tenantId: ctx.tenantId, _id: u.transferId, buyerId: p.id }).select('sellerId').lean() : null;
  const supplierId = t?.sellerId || null;
  const number = await seriesNumber(ctx, p.id, 'claim', 'WC');
  const c = new WarrantyClaim({
    tenantId: ctx.tenantId, number, unitId: u._id, serial, name: u.name, partnerId: p.id, supplierId, withId: supplierId,
    customer: u.status === 'sold' ? { name: input.customerName || u.customer?.name || '', phone: input.customerPhone || u.customer?.phone || '' } : { name: input.customerName || '', phone: input.customerPhone || '' },
    problem: input.problem, raisedBy: ctx.userId, history: [],
  });
  log(c, 'raised', `Raised: ${input.problem}`, ctx);
  await withTxn(async (session) => {
    // The unit first: a second claim on it at the same time waits, then finds this one open.
    const held = await SerialUnit.updateOne({ tenantId: ctx.tenantId, _id: u._id, status: { $in: ['in_stock', 'sold'] } }, { $set: { lastClaimAt: new Date() } }, { session });
    if (!held.matchedCount) throw ApiError.conflict('This unit is not with you any more');
    if (await WarrantyClaim.exists({ tenantId: ctx.tenantId, unitId: u._id, state: { $in: OPEN } }).session(session)) throw ApiError.conflict('This unit already has an open claim');
    await c.save({ session });
    await addEvents([{ tenantId: ctx.tenantId, unitId: u._id, serial, kind: 'claim', partnerId: p.id, otherId: supplierId, ref: { kind: 'WarrantyClaim', id: c._id, number }, note: input.problem.slice(0, 200), by: ctx.userId }], session);
  });
  const notice = { type: 'partner.claim', title: `New warranty claim ${number} from ${p.name}`, body: `${u.name} · ${serial}: ${input.problem.slice(0, 200)}` };
  // The warranty desk is picked by warranty.edit, and the Partners page opens for anyone who may see claims (the Billing page needs billing.view too).
  if (supplierId) await tellPartner(ctx.tenantId, { _id: supplierId }, { ...notice, link: '/portal/warranty?tab=claims' });
  else await tellStaff(ctx.tenantId, 'warranty.edit', { ...notice, link: '/partners?view=claims' }, { about: p.id });
  await audit(ctx, 'partner.claim', { entity: 'WarrantyClaim', entityId: c._id, summary: `${p.name} raised claim ${number} for ${serial}` });
  changed(ctx);
  return claimView(ctx, c);
}

export async function listClaims(ctx, f, q, o = {}) {
  const { skip, limit } = page(q);
  const filter = { tenantId: ctx.tenantId, ...f };
  if (q.state === 'open') filter.state = { $in: OPEN };
  else if (q.state) filter.state = q.state;
  const [rows, total] = await Promise.all([WarrantyClaim.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), WarrantyClaim.countDocuments(filter)]);
  return { items: await claimViews(ctx, rows, o), total, page: q.page || 1, limit };
}

/** The claim as the one who has it to decide sees it: a distributor's (portal) or the company's (staff). */
async function claimToDecide(ctx, id) {
  const p = ctx.partner;
  const c = await WarrantyClaim.findOne({ tenantId: ctx.tenantId, _id: assertId(id), withId: p ? p.id : null });
  if (!c) throw ApiError.notFound('Claim not found');
  return c;
}

async function tellRaiser(ctx, c, title, body) {
  // A customer's service request raised as this claim follows it (modules/mypages/requests.js).
  emitEvent('partner.claim_changed', ctx, { claimId: String(c._id), state: c.state });
  await tellPartner(ctx.tenantId, { _id: c.partnerId }, { type: 'portal.claim', title, body, link: '/portal/warranty?tab=claims' });
  if (c.supplierId && !sameId(c.supplierId, ctx.partner?.id)) await tellPartner(ctx.tenantId, { _id: c.supplierId }, { type: 'portal.claim', title, body, link: '/portal/warranty?tab=claims' });
}

/** A distributor passes a claim on to the company. */
export async function forwardClaim(ctx, id, { note }) {
  const p = me(ctx, 'distributor');
  const c = await claimToDecide(ctx, id);
  if (c.state !== 'raised') throw ApiError.conflict(`This claim is already ${c.state}`);
  await moveState(WarrantyClaim, c, 'raised', 'forwarded', undefined, { withId: c.withId });
  c.set({ withId: null });
  log(c, 'forwarded', `Passed to ${ctx.tenantName}${note ? `: ${note}` : ''}`, ctx);
  await c.save();
  await tellStaff(ctx.tenantId, 'warranty.edit', { type: 'partner.claim', title: `Warranty claim ${c.number} passed on by ${p.name}`, body: `${c.name} · ${c.serial}: ${c.problem.slice(0, 200)}`, link: '/partners?view=claims' }, { about: p.id });
  emitEvent('partner.claim_changed', ctx, { claimId: String(c._id), state: c.state });
  await tellPartner(ctx.tenantId, { _id: c.partnerId }, { type: 'portal.claim', title: `Claim ${c.number} passed to ${ctx.tenantName}`, body: note || `${p.name} sent it on for service.`, link: '/portal/warranty?tab=claims' });
  await audit(ctx, 'partner.claim_forward', { entity: 'WarrantyClaim', entityId: c._id, summary: `${p.name} passed claim ${c.number} to the company` });
  changed(ctx);
  return claimView(ctx, c);
}

/** The distributor or the company turns a claim down, with the reason. */
export async function rejectClaim(ctx, id, { note }) {
  const c = await claimToDecide(ctx, id);
  if (!['raised', 'forwarded'].includes(c.state)) throw ApiError.conflict(`This claim is already ${c.state}`);
  await moveState(WarrantyClaim, c, ['raised', 'forwarded'], 'rejected', undefined, { withId: c.withId });
  c.set({ outcome: 'rejected', closedAt: new Date() });
  log(c, 'rejected', `Rejected: ${note}`, ctx);
  await c.save();
  await addEvents([{ tenantId: ctx.tenantId, unitId: c.unitId, serial: c.serial, kind: 'claim_closed', partnerId: ctx.partner ? ctx.partner.id : null, otherId: c.partnerId, ref: { kind: 'WarrantyClaim', id: c._id, number: c.number }, note: `Rejected: ${note}`.slice(0, 300), by: ctx.userId }]);
  await tellRaiser(ctx, c, `Claim ${c.number} rejected`, note);
  await audit(ctx, 'partner.claim_reject', { entity: 'WarrantyClaim', entityId: c._id, summary: `Rejected claim ${c.number}: ${note}` });
  changed(ctx);
  return claimView(ctx, c, { staff: !ctx.partner });
}

/** Staff: the claim goes into the existing warranty desk as a warranty case, for the partner that raised it. */
export async function acceptClaim(ctx, id, input = {}) {
  if (ctx.partner) throw ApiError.forbidden('Not available for your account');
  const c = await claimToDecide(ctx, id);
  if (!['raised', 'forwarded'].includes(c.state)) throw ApiError.conflict(`This claim is already ${c.state}`);
  const [raiser, u] = await Promise.all([TradePartner.findOne({ tenantId: ctx.tenantId, _id: c.partnerId }).lean(), SerialUnit.findOne({ tenantId: ctx.tenantId, _id: c.unitId })]);
  if (!raiser?.customerId) throw ApiError.conflict('The partner that raised this claim has no customer record');
  // Taken by this request before the case is opened: a second accept at the same time opens no second case.
  const was = c.state;
  await moveState(WarrantyClaim, c, ['raised', 'forwarded'], 'accepted', undefined, { withId: null });
  let wc;
  try {
    wc = await openCase(ctx, {
      kind: 'Warranty', customerId: String(raiser.customerId), item: c.name || 'Product', brand: u?.brand || undefined, serial: c.serial,
      problem: [c.problem, c.customer?.name ? `End customer: ${c.customer.name}${c.customer.phone ? ` (${c.customer.phone})` : ''}` : ''].filter(Boolean).join('\n'),
      purchaseDate: ymd(u?.soldAt || u?.receivedAt) || undefined, customerNote: `Claim ${c.number} from ${raiser.name}`,
      ...(input.engineerId ? { engineerId: input.engineerId } : {}),
    });
  } catch (err) {
    await WarrantyClaim.updateOne({ tenantId: ctx.tenantId, _id: c._id, state: 'accepted', caseId: null }, { $set: { state: was } });
    throw err;
  }
  await withTxn(async (session) => {
    c.set({ caseId: wc._id });
    log(c, 'accepted', `Taken into the warranty desk as case #${wc.caseNo}`, ctx);
    await c.save({ session });
    if (u) { u.status = 'with_service'; await u.save({ session }); }
  });
  await addEvents([{ tenantId: ctx.tenantId, unitId: c.unitId, serial: c.serial, kind: 'claim', partnerId: null, otherId: c.partnerId, ref: { kind: 'WarrantyClaim', id: c._id, number: c.number }, note: `Accepted into the warranty desk (case #${wc.caseNo})`, by: ctx.userId }]);
  await tellRaiser(ctx, c, `Claim ${c.number} accepted`, `${ctx.tenantName} took it in for service (case #${wc.caseNo}).`);
  await audit(ctx, 'partner.claim_accept', { entity: 'WarrantyClaim', entityId: c._id, summary: `Accepted claim ${c.number} into warranty case #${wc.caseNo}` });
  changed(ctx);
  return claimView(ctx, c, { staff: true });
}

/**
 * Staff: closes an accepted claim with what was done. Repaired: the unit is back where it was.
 * Replaced: the new serial takes the old one's place with the same holder and customer; its warranty
 * is the rest of the old one, or a fresh period, by the policy's replacement setting.
 */
export async function resolveClaim(ctx, id, input) {
  if (ctx.partner) throw ApiError.forbidden('Not available for your account');
  const c = await claimToDecide(ctx, id);
  if (c.state !== 'accepted') throw ApiError.conflict('Accept the claim into the warranty desk first');
  const u = await SerialUnit.findOne({ tenantId: ctx.tenantId, _id: c.unitId });
  if (!u) throw ApiError.notFound('Unit not found');
  const back = u.soldAt ? 'sold' : 'in_stock';
  const now = new Date();
  let fresh = null;
  if (input.outcome === 'replaced') {
    const serial = normSerial(input.replacementSerial);
    if (!serial) throw ApiError.badRequest('Enter the serial number of the replacement unit');
    const clash = await SerialUnit.findOne({ tenantId: ctx.tenantId, serial }).lean();
    if (clash && !(clash.ownerId == null && clash.status === 'returned')) throw ApiError.conflict(`${serial} is already in the network`);
    fresh = { serial, clashId: clash?._id || null };
  }
  await withTxn(async (session) => {
    await moveState(WarrantyClaim, c, 'accepted', 'resolved', session); // closed once
    const events = [];
    const ref = { kind: 'WarrantyClaim', id: c._id, number: c.number };
    if (fresh) {
      const w = u.toObject().warranty || {};
      const remaining = (w.replacement || DEFAULT_POLICY.replacement) === 'remaining';
      const months = w.months || DEFAULT_POLICY.months;
      const nu = fresh.clashId ? await SerialUnit.findOne({ tenantId: ctx.tenantId, _id: fresh.clashId }).session(session) : new SerialUnit({ tenantId: ctx.tenantId, serial: fresh.serial });
      nu.set({
        productId: u.productId, name: u.name, brand: u.brand, category: u.category, ownerId: u.ownerId, toId: null, trail: u.trail, status: back,
        transferId: u.transferId, retailSaleId: u.retailSaleId, customer: u.customer, endCustomerId: u.endCustomerId || null, receivedAt: now, soldAt: u.soldAt, replaces: u.serial,
        // The rest of the old unit's warranty (or grace period), or a fresh one from today.
        warranty: remaining ? { ...w } : { ...w, graceEndsAt: null, startedAt: now, endsAt: addMonths(now, months), startedBy: 'replacement' },
      });
      await nu.save({ session });
      u.set({ status: 'replaced', replacedBy: fresh.serial });
      events.push({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'replaced', partnerId: null, otherId: c.partnerId, ref, note: `Replaced by ${fresh.serial}`, by: ctx.userId });
      events.push({ tenantId: ctx.tenantId, unitId: nu._id, serial: nu.serial, kind: 'replaced', partnerId: null, otherId: c.partnerId, ref, note: `Replacement for ${u.serial} (${remaining ? 'the rest of its warranty' : `a fresh ${months}-month warranty`})`, by: ctx.userId });
    } else u.status = back;
    await u.save({ session });
    c.set({ outcome: input.outcome, replacementSerial: fresh?.serial, closedAt: now });
    log(c, 'resolved', input.outcome === 'replaced' ? `Replaced with ${fresh.serial}${input.note ? `: ${input.note}` : ''}` : `Repaired${input.note ? `: ${input.note}` : ''}`, ctx);
    await c.save({ session });
    events.push({ tenantId: ctx.tenantId, unitId: c.unitId, serial: c.serial, kind: 'claim_closed', partnerId: null, otherId: c.partnerId, ref, note: input.outcome === 'replaced' ? `Replaced with ${fresh.serial}` : 'Repaired', by: ctx.userId });
    await addEvents(events, session);
  });
  await tellRaiser(ctx, c, `Claim ${c.number} done: ${input.outcome === 'replaced' ? `replaced with ${fresh.serial}` : 'repaired'}`, input.note || 'You can hand it back to the customer.');
  await audit(ctx, 'partner.claim_resolve', { entity: 'WarrantyClaim', entityId: c._id, summary: `Closed claim ${c.number}: ${input.outcome}${fresh ? ` (${fresh.serial})` : ''}` });
  changed(ctx);
  return claimView(ctx, c, { staff: true });
}

/** Staff may see the warranty desk's case of a claim. */
export const canSeeCases = (ctx) => can(ctx, 'warranty.view');

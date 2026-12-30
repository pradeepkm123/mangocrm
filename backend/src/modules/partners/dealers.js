import { Customer, User, Role } from '../../models/index.js';
import { nextSeq } from '../../models/core.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { withTxn } from '../../services/billing.service.js';
import { TradePartner, TradeLink, DealerInvite, TradeTransfer, TradeOrder, ReturnNote, WarrantyClaim } from './model.js';
import { giveLogin, resendLogin, loginsOf } from './service.js';
import { tellPartner, rs } from './notices.js';
import { me, partnerNames } from './common.js';
import { linkCredit } from './trade.js';

/**
 * The corrected hierarchy (docs/CHANNEL_NETWORK_PLAN.md, phase A):
 * - a dealer has at most one assigned distributor (TradeLink index `one_active_distributor`) and can
 *   always buy from the company too;
 * - a distributor registers new dealers itself, or asks a dealer with no distributor to join it;
 * - only the Super Admin moves a dealer to another distributor, and the old sales, payments, returns
 *   and claims stay with the old distributor.
 * A distributor never learns which distributor another dealer belongs to.
 */

const PREFIX = { vendor: 'VND', distributor: 'DST', dealer: 'DLR' };
const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin';
const superAdminOnly = (ctx) => { if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin moves a dealer to another distributor'); };
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'partners' });
const digits = (v) => String(v || '').replace(/\D+/g, '');
const tenDigits = (v) => digits(v).slice(-10);
// One answer for every case a distributor may not take (another distributor's dealer, a distributor,
// a partner switched off, one of the company's own customers): it learns nothing about which.
const UNAVAILABLE = 'These details are already registered with the company. Ask the company if you want this dealer to buy from you.';

/** The next partner code of a kind: DLR-001, DST-001, VND-001. */
export async function nextCode(tenantId, kind) {
  const n = await asCompany(() => nextSeq(tenantId, `partner-code:${kind}`));
  return `${PREFIX[kind] || 'PRT'}-${String(n).padStart(3, '0')}`;
}

/** Gives a code to partners added before codes existed (oldest first). Cheap when there are none. */
export async function ensureCodes(tenantId) {
  await asCompany(async () => {
    const missing = await TradePartner.find({ tenantId, $or: [{ code: { $exists: false } }, { code: null }, { code: '' }] }).sort({ createdAt: 1, _id: 1 }).select('_id kind').lean();
    for (const x of missing) {
      const code = await nextCode(tenantId, x.kind);
      await TradePartner.updateOne({ tenantId, _id: x._id, $or: [{ code: { $exists: false } }, { code: null }, { code: '' }] }, { $set: { code } });
    }
  });
}

/** Active staff who are the company's Super Admin (never portal logins). */
async function superAdminIds(tenantId) {
  return asCompany(async () => {
    const roles = await Role.find({ tenantId, key: 'tenant_admin' }).select('_id').lean();
    return (await User.find({ tenantId, status: 'active', tradePartnerId: null, roleId: { $in: roles.map((r) => r._id) } }).select('_id').lean()).map((u) => u._id);
  });
}
async function tellSuperAdmins(tenantId, notice) {
  try {
    const ids = await superAdminIds(tenantId);
    await asCompany(async () => { for (const id of ids) await notify(tenantId, id, notice); });
  } catch { /* a notice never fails what it is called from */ }
}

// ------------------------------------------------------------------ matching an existing dealer

/** Customers of the company that match a phone (last 10 digits), email or GSTIN. Read as the company. */
async function matchingCustomers(tenantId, { phone, email, gstin }) {
  const or = [];
  const ten = tenDigits(phone);
  if (ten.length === 10) or.push({ phone: { $regex: `${ten.split('').map(escapeRegex).join('\\D*')}$` } });
  if (email) or.push({ email: String(email).trim().toLowerCase() });
  if (gstin) or.push({ gstin: String(gstin).trim().toUpperCase() });
  if (!or.length) return [];
  return asCompany(() => Customer.find({ tenantId, deletedAt: null, $or: or }).select('_id name').limit(20).lean());
}

/**
 * What a distributor's contact details match: a new dealer, a dealer of its own, a dealer with no
 * distributor (it may ask it to join), or one it cannot add (never said which). One of the company's
 * own customers is one it cannot add: its record holds the company's invoices and payments, which a
 * login the distributor chose would then read. The Super Admin decides those (registerDealer tells it).
 */
async function classify(ctx, p, contact) {
  const customers = await matchingCustomers(ctx.tenantId, contact);
  if (!customers.length) return { status: 'new' };
  const partners = await asCompany(() => TradePartner.find({ tenantId: ctx.tenantId, customerId: { $in: customers.map((c) => c._id) } }).lean());
  if (!partners.length) return { status: 'unavailable', customer: customers[0] };
  if (partners.some((x) => x.kind !== 'dealer' || x.status !== 'active')) return { status: 'unavailable' };
  if (partners.length > 1) return { status: 'unavailable' };
  const dealer = partners[0];
  const link = await asCompany(() => TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: dealer._id, active: true }).lean());
  if (link && String(link.distributorId) === String(p.id)) return { status: 'yours', dealer };
  if (link) return { status: 'unavailable' };
  const pending = await asCompany(() => DealerInvite.exists({ tenantId: ctx.tenantId, distributorId: p.id, dealerId: dealer._id, state: 'pending' }));
  return { status: pending ? 'invited' : 'unassigned', dealer };
}

const brief = (d) => (d ? { id: String(d._id), name: d.name, code: d.code || '' } : undefined);
const MESSAGES = {
  new: 'No dealer has these details yet. You can register it.',
  yours: 'This dealer is already yours.',
  unassigned: 'This dealer is registered with no distributor. Send it a request to join you; it accepts in its portal.',
  invited: 'You have already asked this dealer to join you. It has not answered yet.',
  unavailable: UNAVAILABLE,
};

/** Distributor portal: check contact details before adding a dealer. */
export async function checkDealer(ctx, q) {
  const p = me(ctx, 'distributor');
  const r = await classify(ctx, p, q);
  return { status: r.status, message: MESSAGES[r.status], ...(r.status === 'yours' || r.status === 'unassigned' || r.status === 'invited' ? { dealer: brief(r.dealer) } : {}) };
}

// ------------------------------------------------------------------ a distributor registers a dealer

/**
 * A distributor registers a new dealer of its own: the dealer's customer record, the trade partner
 * and the link, in one transaction; then the first login and its invitation if asked. The Super Admin
 * is told. Details of one of the company's customers are refused, and the Super Admin is told of that.
 */
export async function registerDealer(ctx, input) {
  const p = me(ctx, 'distributor');
  const r = await classify(ctx, p, input);
  if (r.status === 'unavailable') {
    if (r.customer) {
      await tellSuperAdmins(ctx.tenantId, {
        type: 'partner', title: `${p.name} asks to add your customer ${r.customer.name} as its dealer`,
        body: `${p.name} tried to register a dealer with the details of your customer ${r.customer.name}. It was not added. If you agree, make the customer a dealer under Partners and link it to ${p.name}.`,
        link: `/customers/${r.customer._id}`,
      });
      await audit(ctx, 'partner.dealer_register_refused', { entity: 'Customer', entityId: r.customer._id, summary: `${p.name} tried to register the company's customer ${r.customer.name} as its dealer; refused` });
    }
    throw ApiError.conflict(UNAVAILABLE);
  }
  if (r.status === 'yours') throw ApiError.conflict(MESSAGES.yours);
  if (r.status === 'invited') throw ApiError.conflict(MESSAGES.invited);
  if (r.status === 'unassigned') throw new ApiError(409, 'DEALER_EXISTS', MESSAGES.unassigned, { dealer: brief(r.dealer) });
  // The login's email is checked before anything is made, so a taken email does not leave a dealer behind.
  if (input.login && await asCompany(() => User.exists({ email: input.login.email }).setOptions({ crossTenant: true }))) {
    throw ApiError.conflict('This email is already registered', { fieldErrors: { 'login.email': 'This email is already registered' } });
  }
  const code = await nextCode(ctx.tenantId, 'dealer');
  const { tp, link } = await withTxn((session) => asCompany(async () => {
    const [c] = await Customer.create([{
      tenantId: ctx.tenantId, name: input.name, company: input.company || input.name, phone: input.phone, whatsapp: input.phone,
      email: input.email || undefined, gstin: input.gstin || undefined, address: input.address || undefined,
      city: input.city || undefined, state: input.state || undefined, pincode: input.pincode || undefined, tags: ['Dealer'],
    }], { session });
    const [dealer] = await TradePartner.create([{ tenantId: ctx.tenantId, kind: 'dealer', name: input.name, customerId: c._id, code, registeredBy: p.id, createdBy: ctx.userId }], { session });
    const [l] = await TradeLink.create([{
      tenantId: ctx.tenantId, distributorId: p.id, dealerId: dealer._id, createdBy: ctx.userId,
      creditDays: input.creditDays ?? 30, creditLimit: input.creditLimit ?? 0, blockOverdue: input.blockOverdue ?? true,
    }], { session });
    return { tp: dealer, link: l };
  }));
  await audit(ctx, 'partner.dealer_register', { entity: 'TradePartner', entityId: tp._id, summary: `${p.name} registered dealer ${tp.name} (${code})` });
  let login = null;
  if (input.login) login = await giveLogin(ctx, tp, input.login, { entity: 'TradePartner', entityId: tp._id }, { delegated: true });
  await tellSuperAdmins(ctx.tenantId, {
    type: 'partner', title: `New dealer: ${tp.name}`,
    body: `${p.name} registered ${tp.name} (${code}) as its dealer.`, link: `/partners?view=network&partner=${tp._id}`,
  });
  changed(ctx);
  return {
    dealer: { id: String(tp._id), name: tp.name, code, registeredBy: String(p.id) },
    link: { id: String(link._id), creditDays: link.creditDays, creditLimit: link.creditLimit, blockOverdue: link.blockOverdue },
    ...(login ? { login: login.login, emailDelivered: login.emailDelivered, devInviteLink: login.devInviteLink } : {}),
  };
}

/** A distributor gives another login to a dealer it registered (and still supplies). */
async function ownDealer(ctx, p, dealerId) {
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, distributorId: p.id, dealerId: assertId(dealerId), active: true }).lean();
  const tp = link && await asCompany(() => TradePartner.findOne({ tenantId: ctx.tenantId, _id: link.dealerId, kind: 'dealer' }));
  if (!tp) throw ApiError.notFound('Dealer not found');
  if (String(tp.registeredBy || '') !== String(p.id)) throw ApiError.forbidden('The company manages the logins of this dealer');
  return tp;
}
export async function dealerLogins(ctx, dealerId) {
  const p = me(ctx, 'distributor');
  const tp = await ownDealer(ctx, p, dealerId);
  return { items: await asCompany(() => loginsOf(ctx, tp._id)) };
}
export async function addDealerLogin(ctx, dealerId, input) {
  const p = me(ctx, 'distributor');
  const tp = await ownDealer(ctx, p, dealerId);
  return giveLogin(ctx, tp, input, { entity: 'TradePartner', entityId: tp._id }, { delegated: true });
}
export async function resendDealerInvite(ctx, dealerId, userId) {
  const p = me(ctx, 'distributor');
  const tp = await ownDealer(ctx, p, dealerId);
  return resendLogin(ctx, tp, userId, { entity: 'TradePartner', entityId: tp._id }, { delegated: true });
}

// ------------------------------------------------------------------ asking an unassigned dealer

const inviteView = (x, names) => ({
  id: String(x._id), state: x.state, creditDays: x.creditDays, creditLimit: x.creditLimit, blockOverdue: x.blockOverdue,
  note: x.note || '', reason: x.reason || '', createdAt: x.createdAt, decidedAt: x.decidedAt || null,
  distributor: { id: String(x.distributorId), name: names.get(String(x.distributorId))?.name || '—' },
  dealer: { id: String(x.dealerId), name: names.get(String(x.dealerId))?.name || '—' },
});

/** A distributor asks a dealer with no distributor to join it (found by its contact details only). */
export async function inviteDealer(ctx, input) {
  const p = me(ctx, 'distributor');
  const r = await classify(ctx, p, input);
  if (r.status !== 'unassigned') throw ApiError.conflict(r.status === 'new' ? 'No dealer has these details. Register it instead.' : MESSAGES[r.status]);
  let inv;
  try {
    inv = await DealerInvite.create({
      tenantId: ctx.tenantId, distributorId: p.id, dealerId: r.dealer._id, createdBy: ctx.userId,
      creditDays: input.creditDays ?? 30, creditLimit: input.creditLimit ?? 0, blockOverdue: input.blockOverdue ?? true, note: input.note || undefined,
    });
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict(MESSAGES.invited);
    throw err;
  }
  await audit(ctx, 'partner.dealer_invite', { entity: 'DealerInvite', entityId: inv._id, summary: `${p.name} asked dealer ${r.dealer.name} to join it` });
  await tellPartner(ctx.tenantId, { _id: r.dealer._id }, {
    type: 'partner', title: `${p.name} asks you to join it`,
    body: `${p.name} would like to be your distributor (credit ${inv.creditDays} days${inv.creditLimit ? `, up to ${rs(inv.creditLimit)}` : ''}). Accept or decline under Buying → Suppliers.`, link: '/portal/buying?tab=suppliers',
  });
  changed(ctx);
  return inviteView(inv, new Map([[String(p.id), { name: p.name }], [String(r.dealer._id), { name: r.dealer.name }]]));
}

/** Requests sent (a distributor) or received (a dealer). */
export async function listInvites(ctx) {
  const p = me(ctx, 'distributor', 'dealer');
  const f = { tenantId: ctx.tenantId, [p.kind === 'dealer' ? 'dealerId' : 'distributorId']: p.id };
  const rows = await DealerInvite.find(f).sort({ createdAt: -1 }).limit(100).lean();
  const names = await partnerNames(ctx.tenantId, rows.flatMap((x) => [x.distributorId, x.dealerId]));
  return { items: rows.map((x) => inviteView(x, names)) };
}

export async function withdrawInvite(ctx, id) {
  const p = me(ctx, 'distributor');
  const inv = await DealerInvite.findOneAndUpdate({ tenantId: ctx.tenantId, _id: assertId(id), distributorId: p.id, state: 'pending' }, { $set: { state: 'withdrawn', decidedAt: new Date(), decidedBy: ctx.userId } }, { returnDocument: 'after' });
  if (!inv) throw ApiError.conflict('This request is no longer waiting');
  changed(ctx);
  return { id: String(inv._id), state: inv.state };
}

/** A dealer accepts (the distributor becomes its assigned distributor) or declines a request. */
export async function decideInvite(ctx, id, { accept, reason }) {
  const p = me(ctx, 'dealer');
  const inv = await DealerInvite.findOne({ tenantId: ctx.tenantId, _id: assertId(id), dealerId: p.id }).lean();
  if (!inv) throw ApiError.notFound('Request not found');
  if (inv.state !== 'pending') throw ApiError.conflict('This request is no longer waiting');
  const now = new Date();
  if (!accept) {
    const r = await DealerInvite.updateOne({ tenantId: ctx.tenantId, _id: inv._id, state: 'pending' }, { $set: { state: 'declined', decidedAt: now, decidedBy: ctx.userId, reason: reason || undefined } });
    if (!r.modifiedCount) throw ApiError.conflict('This request is no longer waiting');
    await tellPartner(ctx.tenantId, { _id: inv.distributorId }, { type: 'partner', title: `${p.name} declined your request`, body: reason ? `Reason: ${reason}` : 'The dealer declined to join you.', link: '/portal/selling?tab=dealers' });
    await audit(ctx, 'partner.dealer_invite_decline', { entity: 'DealerInvite', entityId: inv._id, summary: `${p.name} declined a distributor's request` });
    changed(ctx);
    return { id: String(inv._id), state: 'declined' };
  }
  const distributor = await asCompany(() => TradePartner.findOne({ tenantId: ctx.tenantId, _id: inv.distributorId, kind: 'distributor', status: 'active' }).lean());
  if (!distributor) throw ApiError.conflict('This distributor can no longer take dealers');
  try {
    await withTxn((session) => asCompany(async () => {
      if (await TradeLink.exists({ tenantId: ctx.tenantId, dealerId: p.id, active: true }).session(session)) throw ApiError.conflict('You already have a distributor');
      const r = await DealerInvite.updateOne({ tenantId: ctx.tenantId, _id: inv._id, state: 'pending' }, { $set: { state: 'accepted', decidedAt: now, decidedBy: ctx.userId } }, { session });
      if (!r.modifiedCount) throw ApiError.conflict('This request is no longer waiting');
      await TradeLink.findOneAndUpdate(
        { tenantId: ctx.tenantId, distributorId: inv.distributorId, dealerId: p.id },
        { $set: { active: true, creditDays: inv.creditDays, creditLimit: inv.creditLimit, blockOverdue: inv.blockOverdue }, $unset: { endedAt: 1, endedBy: 1, endReason: 1 }, $setOnInsert: { createdBy: ctx.userId } },
        { upsert: true, session, setDefaultsOnInsert: true },
      );
      // Its other waiting requests are closed: a dealer has one distributor.
      await DealerInvite.updateMany({ tenantId: ctx.tenantId, dealerId: p.id, state: 'pending', _id: { $ne: inv._id } }, { $set: { state: 'withdrawn', decidedAt: now, reason: 'The dealer joined another distributor' } }, { session });
    }));
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict('You already have a distributor');
    throw err;
  }
  await audit(ctx, 'partner.dealer_invite_accept', { entity: 'DealerInvite', entityId: inv._id, summary: `${p.name} joined distributor ${distributor.name}` });
  await tellPartner(ctx.tenantId, { _id: inv.distributorId }, { type: 'partner', title: `${p.name} joined you`, body: `${p.name} accepted your request and is now your dealer.`, link: '/portal/selling?tab=dealers' });
  await tellSuperAdmins(ctx.tenantId, { type: 'partner', title: `${p.name} joined ${distributor.name}`, body: `Dealer ${p.name} accepted ${distributor.name}'s request and is now its dealer.`, link: `/partners?view=network&partner=${p.id}` });
  changed(ctx);
  return { id: String(inv._id), state: 'accepted', distributor: { id: String(distributor._id), name: distributor.name } };
}

// ------------------------------------------------------------------ the Super Admin moves a dealer

const net = (s) => (s.totals?.grandTotal || 0) - (s.paid || 0) - (s.credited || 0);

/** What is still open between a dealer and its current distributor, before moving it. */
export async function reassignReview(ctx, dealerId) {
  const dealer = await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(dealerId), kind: 'dealer' }).lean();
  if (!dealer) throw ApiError.notFound('Dealer not found');
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, dealerId: dealer._id, active: true }).lean();
  const others = await TradePartner.find({ tenantId: ctx.tenantId, kind: 'distributor', status: 'active', ...(link ? { _id: { $ne: link.distributorId } } : {}) }).sort({ name: 1 }).select('name code').lean();
  const base = { dealer: { id: String(dealer._id), name: dealer.name, code: dealer.code || '' }, choices: others.map((o) => ({ id: String(o._id), name: o.name, code: o.code || '' })), canManage: isSuperAdmin(ctx) };
  if (!link) return { ...base, current: null, open: null };
  const t = { tenantId: ctx.tenantId };
  const [dist, sales, orders, returns, claims] = await Promise.all([
    TradePartner.findOne({ ...t, _id: link.distributorId }).select('name code').lean(),
    TradeTransfer.find({ ...t, sellerId: link.distributorId, buyerId: dealer._id, state: { $ne: 'cancelled' } }).select('number state totals paid credited dueDate').lean(),
    TradeOrder.countDocuments({ ...t, buyerId: dealer._id, sellerId: link.distributorId, state: 'sent' }),
    ReturnNote.countDocuments({ ...t, buyerId: dealer._id, sellerId: link.distributorId, state: 'requested' }),
    WarrantyClaim.countDocuments({ ...t, partnerId: dealer._id, supplierId: link.distributorId, state: { $in: ['raised', 'forwarded'] } }),
  ]);
  const unpaid = sales.filter((s) => net(s) > 0);
  const packed = sales.filter((s) => s.state === 'packed');
  return {
    ...base,
    current: { linkId: String(link._id), distributor: { id: String(link.distributorId), name: dist?.name || '—', code: dist?.code || '' }, creditDays: link.creditDays, creditLimit: link.creditLimit, since: link.createdAt, credit: await linkCredit(ctx, link) },
    open: {
      unpaid: { count: unpaid.length, amount: unpaid.reduce((a, s) => a + net(s), 0) },
      packed: packed.map((s) => s.number),
      inTransit: sales.filter((s) => s.state === 'dispatched').length,
      orders, returns, claims,
    },
  };
}

/**
 * Moves a dealer to another distributor, or to none (it then buys from the company only). Refused
 * while a sale to it is packed and not dispatched. In one transaction: the current link ends (kept,
 * with who, when and why), the dealer's waiting orders to it are cancelled, and the new link starts.
 * Bills, payments, returns and claims with the old distributor stay with it: it can still collect
 * what it is owed, decide returns and see its own past records, but sell nothing new to the dealer.
 */
export async function reassignDealer(ctx, dealerId, input) {
  superAdminOnly(ctx);
  const review = await reassignReview(ctx, dealerId);
  const target = input.distributorId ? await TradePartner.findOne({ tenantId: ctx.tenantId, _id: assertId(input.distributorId), kind: 'distributor', status: 'active' }).lean() : null;
  if (input.distributorId && !target) throw ApiError.badRequest('Pick an active distributor');
  if (review.current && target && review.current.distributor.id === String(target._id)) throw ApiError.badRequest('The dealer is already with this distributor');
  if (!review.current && !target) throw ApiError.badRequest('The dealer has no distributor to remove');
  if (review.open?.packed.length) throw ApiError.conflict(`Sales to this dealer are packed and not dispatched (${review.open.packed.join(', ')}). Ask the distributor to dispatch or cancel them first.`);
  const now = new Date();
  const dId = review.dealer.id;
  try {
    await withTxn(async (session) => {
      if (review.current) {
        const r = await TradeLink.updateOne({ tenantId: ctx.tenantId, _id: review.current.linkId, active: true }, { $set: { active: false, endedAt: now, endedBy: ctx.userId, endReason: input.reason } }, { session });
        if (!r.modifiedCount) throw ApiError.conflict('The dealer was moved a moment ago. Refresh and look again.');
        await TradeOrder.updateMany({ tenantId: ctx.tenantId, buyerId: dId, sellerId: review.current.distributor.id, state: 'sent' }, { $set: { state: 'cancelled', decidedAt: now, decidedNote: 'The dealer moved to another distributor' } }, { session });
      }
      await DealerInvite.updateMany({ tenantId: ctx.tenantId, dealerId: dId, state: 'pending' }, { $set: { state: 'withdrawn', decidedAt: now, reason: 'The company assigned the dealer' } }, { session });
      if (target) {
        await TradeLink.findOneAndUpdate(
          { tenantId: ctx.tenantId, distributorId: target._id, dealerId: dId },
          { $set: { active: true, creditDays: input.creditDays ?? 30, creditLimit: input.creditLimit ?? 0, blockOverdue: input.blockOverdue ?? true }, $unset: { endedAt: 1, endedBy: 1, endReason: 1 }, $setOnInsert: { createdBy: ctx.userId } },
          { upsert: true, session, setDefaultsOnInsert: true },
        );
      }
    });
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict('The dealer was given a distributor a moment ago. Refresh and look again.');
    throw err;
  }
  const from = review.current?.distributor;
  await audit(ctx, 'partner.dealer_reassign', {
    entity: 'TradePartner', entityId: dId,
    summary: `Moved dealer ${review.dealer.name} ${from ? `from ${from.name} ` : ''}${target ? `to ${target.name}` : 'to the company only'}: ${input.reason}${review.open?.unpaid.count ? ` (${review.open.unpaid.count} unpaid bill(s), ${rs(review.open.unpaid.amount)}, stay with ${from.name})` : ''}`,
  });
  if (from) await tellPartner(ctx.tenantId, { _id: from.id }, { type: 'partner', title: `${review.dealer.name} is no longer your dealer`, body: `The company moved ${review.dealer.name}. Your past bills, payments, returns and claims with it stay as they are, and you can still collect what it owes you.`, link: '/portal/selling?tab=dealers' });
  if (target) await tellPartner(ctx.tenantId, { _id: target._id }, { type: 'partner', title: `New dealer: ${review.dealer.name}`, body: `The company assigned ${review.dealer.name} to you.`, link: '/portal/selling?tab=dealers' });
  await tellPartner(ctx.tenantId, { _id: dId }, { type: 'partner', title: target ? `Your distributor is now ${target.name}` : 'You now buy from the company only', body: from ? `You no longer buy from ${from.name}. What you owe it stays with it.` : 'You can still buy from the company directly.', link: '/portal/buying?tab=suppliers' });
  changed(ctx);
  return reassignReview(ctx, dId);
}

/** The Super Admin links a dealer that has no distributor (an existing link with another one is refused). */
export async function assertCanLink(ctx, dealerId, distributorId) {
  const cur = await TradeLink.findOne({ tenantId: ctx.tenantId, dealerId, active: true }).lean();
  if (cur && String(cur.distributorId) !== String(distributorId)) {
    const names = await partnerNames(ctx.tenantId, [cur.distributorId]);
    throw ApiError.conflict(`This dealer is assigned to ${names.get(String(cur.distributorId))?.name || 'another distributor'}. Use Move dealer to change its distributor.`);
  }
}

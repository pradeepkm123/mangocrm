import { FileObject } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId, can } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { loadFiles } from '../../services/files.service.js';
import { savePortalFile, partnerOrigin, customerOrigin } from '../../services/portal-uploads.js';
import { emitToTenant } from '../../realtime/socket.js';
import { TradePartner, TradeLink, TradeTransfer, WarrantyClaim, RetailSale } from '../partners/model.js';
import { staffWith } from '../partners/common.js';
import { tellPartner } from '../partners/notices.js';
import { EndCustomer, ServiceRequest } from '../mypages/model.js';
import { myUnits, notice as tellCustomer } from '../mypages/service.js';
import { Conversation, ConversationMessage } from './model.js';

/**
 * Conversations between the parties the brief allows (19.2), for the three kinds of reader:
 *   staff, who read the company's conversations their permission covers: purchases.view for
 *   vendors, billing.view for distributors and dealers, warranty.view or services.view for customers;
 *   a portal login, for its own partner's conversations (messages.view; writing needs messages.manage);
 *   an end customer on their pages, for theirs.
 * Each lists only whom it may write to, and a conversation is checked again at each message: a link
 * ended or a partner switched off stops it. Messages are kept as written and carry files.
 */
const STAFF_PERM = { vendor: 'purchases.view', distributor: 'billing.view', dealer: 'billing.view', customer: ['warranty.view', 'services.view'] };
const may = (ctx, counterpart) => [STAFF_PERM[counterpart]].flat().some((x) => can(ctx, x));
const idOf = (x) => String(x?._id ?? x);
const same = (a, b) => a != null && b != null && idOf(a) === idOf(b);

/** Who is reading: staff, a portal login, or an end customer (their pages' request: { cust }). */
export function readerOf(ctx, cust = null) {
  if (cust) {
    const c = cust.customer;
    return { type: 'customer', side: 'c', key: `c:${c._id}`, tenantId: cust.tenant._id, tenantName: cust.tenant.name, customerId: c._id, name: c.name || (c.phone ? `+${c.phone}` : c.email), org: null, ctx: cust.ctx, cust };
  }
  if (ctx.partner) return { type: 'partner', side: `p${ctx.partner.id}`, key: `u:${ctx.userId}`, tenantId: ctx.tenantId, tenantName: ctx.tenantName, partner: ctx.partner, name: ctx.userName, org: ctx.partner.name, ctx };
  return { type: 'staff', side: 'company', key: `u:${ctx.userId}`, tenantId: ctx.tenantId, tenantName: ctx.tenantName, name: ctx.userName, org: ctx.tenantName, ctx };
}

/** The conversations a reader may open. */
function visible(r) {
  if (r.type === 'customer') return { customerId: r.customerId };
  if (r.type === 'partner') return { partnerIds: r.partner.id };
  const kinds = ['vendor', 'distributor', 'dealer', 'customer'].filter((k) => may(r.ctx, k));
  return { company: true, counterpart: { $in: kinds } };
}

/**
 * Whether a member of staff may read the conversation a message is in (the messages' files: the file-by-id guard,
 * services/file-guards.js). A portal login or an end customer never comes here: they get their files from their own pages.
 */
export async function mayReadConversation(ctx, messageId) {
  if (ctx.partner) return false;
  const m = await ConversationMessage.findOne({ tenantId: ctx.tenantId, _id: assertId(messageId) }).select('conversationId').lean();
  if (!m) return false;
  return Boolean(await Conversation.exists({ tenantId: ctx.tenantId, _id: m.conversationId, ...visible(readerOf(ctx)) }));
}

const partnersOf = async (tenantId, ids) => new Map((await asCompany(() => TradePartner.find({ tenantId, _id: { $in: ids } }).select('name kind status').lean())).map((p) => [String(p._id), p]));
const customersOf = async (tenantId, ids) => new Map((await asCompany(() => EndCustomer.find({ tenantId, _id: { $in: ids } }).select('name phone email').lean())).map((c) => [String(c._id), c]));
const customerName = (c) => c?.name || (c?.phone ? `Customer ••${c.phone.slice(-4)}` : c?.email || 'Customer');

/** The other side of a conversation, as this reader sees it. */
function otherSide(r, c, partners, customers) {
  const names = c.partnerIds.map((id) => partners.get(String(id))).filter(Boolean);
  const cust = c.customerId ? customers.get(String(c.customerId)) : null;
  if (r.type === 'staff') return c.customerId ? { kind: 'customer', name: customerName(cust) } : { kind: names[0]?.kind || 'partner', name: names[0]?.name || 'Partner' };
  if (r.type === 'customer') return c.company ? { kind: 'company', name: `${r.tenantName} service team` } : { kind: 'dealer', name: names[0]?.name || 'The shop' };
  if (c.company) return { kind: 'company', name: r.tenantName };
  if (c.customerId) return { kind: 'customer', name: customerName(cust) };
  const other = c.partnerIds.find((id) => !same(id, r.partner.id));
  const p = partners.get(String(other));
  return { kind: p?.kind || 'partner', name: p?.name || 'Partner' };
}

const unreadOf = (r, c) => {
  const total = c.messageCount || 0;
  const mine = (c.sideCounts instanceof Map ? c.sideCounts.get(r.side) : c.sideCounts?.[r.side]) || 0;
  const seen = c.reads?.find((x) => x.key === r.key)?.seenOthers || 0;
  return Math.max(0, total - mine - seen);
};

async function views(r, list) {
  const [partners, customers] = await Promise.all([
    partnersOf(r.tenantId, [...new Set(list.flatMap((c) => c.partnerIds.map(String)))]),
    customersOf(r.tenantId, [...new Set(list.map((c) => c.customerId).filter(Boolean).map(String))]),
  ]);
  return list.map((c) => ({
    id: String(c._id), kind: c.kind, with: otherSide(r, c, partners, customers), subject: c.subject || '', ref: c.ref?.kind ? { kind: c.ref.kind, id: String(c.ref.id), number: c.ref.number } : null,
    lastMessageAt: c.lastMessageAt || c.createdAt, lastText: c.lastText || '', lastBy: c.lastBy || '', messages: c.messageCount || 0, unread: unreadOf(r, c),
  }));
}

/** The reader's conversations, newest first, with what is unread. */
export async function list(r, q = {}) {
  const f = { tenantId: r.tenantId, ...visible(r) };
  if (r.type === 'staff' && q.with) f.counterpart = q.with === 'partners' ? { $in: ['distributor', 'dealer'].filter((k) => may(r.ctx, k)) } : q.with === 'vendors' && may(r.ctx, 'vendor') ? 'vendor' : q.with === 'customers' && may(r.ctx, 'customer') ? 'customer' : '__none__';
  const rows = await Conversation.find(f).sort({ lastMessageAt: -1, _id: -1 }).limit(200).lean();
  let items = await views(r, rows);
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q), 'i');
    items = items.filter((x) => rx.test(x.with.name) || rx.test(x.subject) || rx.test(x.ref?.number || '') || rx.test(x.lastText));
  }
  return { items, unread: items.reduce((a, x) => a + x.unread, 0) };
}

/** Unread messages, for the badge. */
export async function unread(r) {
  const rows = await Conversation.find({ tenantId: r.tenantId, ...visible(r), messageCount: { $gt: 0 } }).select('messageCount sideCounts reads').lean();
  return { unread: rows.reduce((a, c) => a + unreadOf(r, c), 0) };
}

// ------------------------------------------------------------------ whom one may write to

/** The parties this reader may start a conversation with, searched by name. */
export async function contacts(r, q = {}) {
  const tenantId = r.tenantId;
  const rx = q.q ? new RegExp(escapeRegex(q.q), 'i') : null;
  const out = [];
  if (r.type === 'staff') {
    const kinds = ['vendor', 'distributor', 'dealer'].filter((k) => may(r.ctx, k));
    if (kinds.length) {
      const ps = await TradePartner.find({ tenantId, kind: { $in: kinds }, status: 'active', ...(rx ? { name: rx } : {}) }).sort({ name: 1 }).limit(30).select('name kind').lean();
      out.push(...ps.map((p) => ({ kind: 'partner', id: String(p._id), name: p.name, partnerKind: p.kind })));
    }
    if (may(r.ctx, 'customer')) {
      const cs = await EndCustomer.find({ tenantId, ...(rx ? { $or: [{ name: rx }, { phone: rx }, { email: rx }] } : {}) }).sort({ lastSignInAt: -1 }).limit(20).select('name phone email').lean();
      out.push(...cs.map((c) => ({ kind: 'customer', id: String(c._id), name: customerName(c), partnerKind: null })));
    }
    return out;
  }
  if (r.type === 'customer') {
    out.push({ kind: 'company', id: null, name: `${r.tenantName} service team`, partnerKind: null });
    for (const d of await customerShops(r)) out.push({ kind: 'partner', id: String(d._id), name: d.name, partnerKind: 'dealer' });
    return rx ? out.filter((x) => rx.test(x.name)) : out;
  }
  const p = r.partner;
  out.push({ kind: 'company', id: null, name: r.tenantName, partnerKind: null });
  if (p.kind === 'distributor' || p.kind === 'dealer') {
    const links = await asCompany(() => TradeLink.find({ tenantId, active: true, ...(p.kind === 'distributor' ? { distributorId: p.id } : { dealerId: p.id }) }).select('dealerId distributorId').lean());
    const ids = links.map((l) => (p.kind === 'distributor' ? l.dealerId : l.distributorId));
    const ps = await asCompany(() => TradePartner.find({ tenantId, _id: { $in: ids }, status: 'active' }).sort({ name: 1 }).select('name kind').lean());
    out.push(...ps.map((x) => ({ kind: 'partner', id: String(x._id), name: x.name, partnerKind: x.kind })));
  }
  if (p.kind === 'dealer') {
    const custIds = await ServiceRequest.distinct('customerId', { tenantId, dealerId: p.id });
    const cs = await customersOf(tenantId, custIds.map(String));
    out.push(...[...cs.values()].map((c) => ({ kind: 'customer', id: String(c._id), name: customerName(c), partnerKind: null })));
  }
  return rx ? out.filter((x) => rx.test(x.name)) : out;
}

/** The shops that sold this customer something (on their bills, or a unit they registered). */
async function customerShops(r) {
  const units = await myUnits(r.cust);
  const sales = await RetailSale.find({ tenantId: r.tenantId, _id: { $in: units.map((u) => u.retailSaleId).filter(Boolean) } }).select('dealerId').lean();
  return TradePartner.find({ tenantId: r.tenantId, _id: { $in: [...new Set(sales.map((s) => String(s.dealerId)))] }, kind: 'dealer', status: 'active' }).select('name').lean();
}

/**
 * The pair for a reader writing to `to`, if the brief allows it now: { kind, pairKey, partnerIds,
 * customerId, company, counterpart }. Everything else is refused, whoever asks.
 */
async function pairFor(r, to) {
  const tenantId = r.tenantId;
  const no = (why = 'You cannot write to them') => ApiError.forbidden(why);
  const partner = async (id, kinds) => {
    const x = await asCompany(() => TradePartner.findOne({ tenantId, _id: assertId(id), status: 'active', kind: { $in: kinds } }).select('kind name').lean());
    if (!x) throw no();
    return x;
  };
  const linked = (dealerId, distributorId) => asCompany(() => TradeLink.exists({ tenantId, active: true, dealerId, distributorId }));
  if (r.type === 'staff') {
    if (to.kind === 'partner') {
      const x = await partner(to.id, ['vendor', 'distributor', 'dealer']);
      if (!may(r.ctx, x.kind)) throw no(`Your role does not include conversations with ${x.kind}s`);
      return { kind: 'company_partner', pairKey: `cp:${x._id}`, partnerIds: [x._id], customerId: null, company: true, counterpart: x.kind };
    }
    if (to.kind === 'customer') {
      if (!may(r.ctx, 'customer')) throw no('Your role does not include conversations with customers');
      const c = await EndCustomer.findOne({ tenantId, _id: assertId(to.id) }).select('_id').lean();
      if (!c) throw no();
      return { kind: 'customer_company', pairKey: `cc:${c._id}`, partnerIds: [], customerId: c._id, company: true, counterpart: 'customer' };
    }
    throw no();
  }
  if (r.type === 'customer') {
    if (to.kind === 'company') return { kind: 'customer_company', pairKey: `cc:${r.customerId}`, partnerIds: [], customerId: r.customerId, company: true, counterpart: 'customer' };
    if (to.kind === 'partner') {
      const shop = (await customerShops(r)).find((d) => same(d._id, to.id));
      if (!shop) throw no('You can write to the shops that sold you something');
      return { kind: 'customer_dealer', pairKey: `cd:${r.customerId}:${shop._id}`, partnerIds: [shop._id], customerId: r.customerId, company: false, counterpart: null };
    }
    throw no();
  }
  const p = r.partner;
  if (to.kind === 'company') return { kind: 'company_partner', pairKey: `cp:${p.id}`, partnerIds: [p.id], customerId: null, company: true, counterpart: p.kind };
  if (to.kind === 'partner' && p.kind === 'distributor') {
    const d = await partner(to.id, ['dealer']);
    if (!(await linked(d._id, p.id))) throw no('You can write to your own dealers only');
    return { kind: 'dealer_distributor', pairKey: `dd:${d._id}:${p.id}`, partnerIds: [d._id, p.id], customerId: null, company: false, counterpart: null };
  }
  if (to.kind === 'partner' && p.kind === 'dealer') {
    const d = await partner(to.id, ['distributor']);
    if (!(await linked(p.id, d._id))) throw no('You can write to your own distributor only');
    return { kind: 'dealer_distributor', pairKey: `dd:${p.id}:${d._id}`, partnerIds: [p.id, d._id], customerId: null, company: false, counterpart: null };
  }
  if (to.kind === 'customer' && p.kind === 'dealer') {
    if (!(await ServiceRequest.exists({ tenantId, dealerId: p.id, customerId: assertId(to.id) }))) throw no('You can write to customers who asked you for service');
    return { kind: 'customer_dealer', pairKey: `cd:${to.id}:${p.id}`, partnerIds: [p.id], customerId: assertId(to.id), company: false, counterpart: null };
  }
  throw no('Conversations are with the company, your own distributor or dealers, and your customers only');
}

/** The pair still allowed: the link not ended, the partners not switched off. */
async function stillAllowed(r, c) {
  const tenantId = r.tenantId;
  const ps = await asCompany(() => TradePartner.find({ tenantId, _id: { $in: c.partnerIds } }).select('status').lean());
  if (ps.length !== c.partnerIds.length || ps.some((p) => p.status !== 'active')) throw ApiError.conflict('This conversation is closed: the partner is switched off');
  if (c.kind === 'dealer_distributor' && !(await asCompany(() => TradeLink.exists({ tenantId, active: true, dealerId: c.partnerIds[0], distributorId: c.partnerIds[1] })))) {
    throw ApiError.conflict('This conversation is closed: the dealer and the distributor are no longer linked');
  }
  if (r.type === 'staff' && !may(r.ctx, c.counterpart)) throw ApiError.forbidden('Your role does not include this conversation');
}

/** A transaction it is about: one both sides are on. */
async function refFor(r, pair, ref) {
  if (!ref?.kind) return null;
  const tenantId = r.tenantId;
  const id = assertId(ref.id);
  const bad = () => ApiError.badRequest('That record is not between you two');
  if (ref.kind === 'ServiceRequest') {
    const x = await asCompany(() => ServiceRequest.findOne({ tenantId, _id: id }).select('number customerId dealerId').lean());
    if (!x || !same(x.customerId, pair.customerId) || (pair.kind === 'customer_dealer' ? !same(x.dealerId, pair.partnerIds[0]) : x.dealerId)) throw bad();
    return { kind: 'ServiceRequest', id: x._id, number: x.number };
  }
  if (ref.kind === 'TradeTransfer') {
    const x = await asCompany(() => TradeTransfer.findOne({ tenantId, _id: id }).select('number sellerId buyerId').lean());
    const ok = x && (pair.kind === 'company_partner' ? !x.sellerId && same(x.buyerId, pair.partnerIds[0]) : pair.kind === 'dealer_distributor' && same(x.buyerId, pair.partnerIds[0]) && same(x.sellerId, pair.partnerIds[1]));
    if (!ok) throw bad();
    return { kind: 'TradeTransfer', id: x._id, number: x.number };
  }
  if (ref.kind === 'WarrantyClaim') {
    const x = await asCompany(() => WarrantyClaim.findOne({ tenantId, _id: id }).select('number partnerId supplierId').lean());
    const ok = x && (pair.kind === 'company_partner' ? same(x.partnerId, pair.partnerIds[0]) || same(x.supplierId, pair.partnerIds[0]) : pair.kind === 'dealer_distributor' && same(x.partnerId, pair.partnerIds[0]) && same(x.supplierId, pair.partnerIds[1]));
    if (!ok) throw bad();
    return { kind: 'WarrantyClaim', id: x._id, number: x.number };
  }
  throw bad();
}

const REPORT = { shortage: 'Shortage', damage: 'Damage' };

/**
 * A buyer's report of a shipment received short or damaged (19.1): in the conversation about that
 * shipment, so it reaches the account that actually supplied it (the company, or the distributor).
 * The serial numbers must be on the shipment. Put right with the tools that exist: a return, a
 * credit note, the goods sent again.
 */
async function checkReport(r, ref, report) {
  if (!report) return null;
  if (r.type !== 'partner' || ref?.kind !== 'TradeTransfer') throw ApiError.badRequest('Report a shortage or damage in the conversation about a shipment you bought');
  const t = await asCompany(() => TradeTransfer.findOne({ tenantId: r.tenantId, _id: ref.id }).select('number buyerId state lines.serials').lean());
  if (!t || !same(t.buyerId, r.partner.id)) throw ApiError.forbidden('Only the buyer reports a problem with a shipment');
  if (!['dispatched', 'received'].includes(t.state)) throw ApiError.conflict('Report it once the shipment is on its way or has arrived');
  const on = new Set(t.lines.flatMap((l) => l.serials || []));
  const serials = [...new Set(report.serials.map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
  const off = serials.filter((x) => !on.has(x));
  if (off.length) throw ApiError.badRequest(`Not on ${t.number}: ${off.slice(0, 5).join(', ')}${off.length > 5 ? ` and ${off.length - 5} more` : ''}`);
  return { kind: report.kind, serials, number: t.number };
}

// ------------------------------------------------------------------ files

/** A file for a message, kept as the writer's own until it is sent. */
export async function upload(r, file) {
  if (!file) throw ApiError.badRequest('Choose a file');
  const purpose = r.type === 'customer' ? `customer.${r.customerId}` : r.type === 'partner' ? 'portal.message' : 'conversation.file';
  // A partner's and a customer's pictures count against their own daily quota (services/portal-uploads.js); staff's are held by POST /files.
  const origin = r.type === 'customer' ? customerOrigin(r.customerId) : r.type === 'partner' ? partnerOrigin(r.ctx) : null;
  const f = await savePortalFile(r.ctx, origin, { buffer: file.buffer, name: file.originalname, mime: file.mimetype, purpose });
  return (await loadFiles(r.ctx, [f._id]))[0];
}

async function ownFiles(r, ids = []) {
  const unique = [...new Set(ids.map(String))];
  if (!unique.length) return [];
  const f = { tenantId: r.tenantId, _id: { $in: unique.map(assertId) } };
  if (r.type === 'customer') f.purpose = `customer.${r.customerId}`;
  else { f.ownerId = r.ctx.userId; f.purpose = r.type === 'partner' ? 'portal.message' : 'conversation.file'; }
  const n = await asCompany(() => FileObject.countDocuments(f));
  if (n !== unique.length) throw ApiError.badRequest('Attach the files again');
  return unique.map(assertId);
}

// ------------------------------------------------------------------ writing and reading

async function conversationOf(r, id) {
  const c = await Conversation.findOne({ tenantId: r.tenantId, _id: assertId(id), ...visible(r) });
  if (!c) throw ApiError.notFound('Conversation not found');
  return c;
}

/** Adds a message: counted for its side, and the other sides are told. */
async function addMessage(r, c, { text, fileIds }, report = null) {
  const files = await ownFiles(r, fileIds);
  const tenantId = r.tenantId;
  // The number first, so two messages at once each get their own.
  const bumped = await Conversation.findOneAndUpdate(
    { tenantId, _id: c._id },
    {
      $inc: { messageCount: 1, [`sideCounts.${r.side}`]: 1 },
      $set: { lastMessageAt: new Date(), lastText: text.slice(0, 200), lastBy: r.org && r.type !== 'staff' ? `${r.name} (${r.org})` : r.name },
      ...(r.type === 'staff' ? { $addToSet: { staffIds: r.ctx.userId } } : {}),
    },
    { returnDocument: 'after' },
  );
  const m = await ConversationMessage.create({
    tenantId, conversationId: c._id, seq: bumped.messageCount, partnerIds: c.partnerIds, customerId: c.customerId,
    author: { side: r.side, userId: r.type === 'customer' ? null : r.ctx.userId, partnerId: r.partner?.id || null, customerId: r.customerId || null, name: r.name, org: r.org },
    text, fileIds: files, ...(report ? { report: { kind: report.kind, serials: report.serials } } : {}),
  });
  if (files.length) await asCompany(() => FileObject.updateMany({ tenantId, _id: { $in: files } }, { $set: { ref: { kind: 'ConversationMessage', id: m._id } } }));
  await markRead(r, bumped);
  if (report) {
    await audit(r.ctx, 'partner.shipment_report', { entity: 'TradeTransfer', entityId: c.ref.id, summary: `${r.org} reported ${report.kind === 'shortage' ? 'a shortage' : 'damage'} on ${report.number}${report.serials.length ? ` (${report.serials.length} serial${report.serials.length === 1 ? '' : 's'})` : ''}` });
  }
  await tellOthers(r, bumped, text, report);
  emitToTenant(tenantId, 'changed', { entity: 'conversations' });
  return m;
}

/** The other sides hear of it: the staff who wrote in it (else all who read such conversations), the partner's logins, the customer. */
async function tellOthers(r, c, text, report = null) {
  const tenantId = r.tenantId;
  const from = r.type === 'customer' ? r.name : `${r.name} (${r.org})`;
  const listed = report?.serials.length ? `${report.serials.slice(0, 5).join(', ')}${report.serials.length > 5 ? ` and ${report.serials.length - 5} more` : ''}. ` : '';
  const body = `${listed}${text}`.slice(0, 160);
  const subject = c.ref?.number ? ` about ${c.ref.number}` : c.subject ? `: ${c.subject}` : '';
  const title = (fallback) => (report ? `${REPORT[report.kind]} reported on ${report.number} by ${r.org}` : fallback);
  if (c.company && r.side !== 'company') {
    const staff = (c.staffIds || []).map(String);
    // needs: what opens this conversation for a member of staff (visible() above), not any conversation: someone who wrote in it
    // before their role changed is told only while their role still reads conversations with this kind of counterpart.
    const notice = { type: report ? 'partner.shipment_report' : 'conversation.message', title: title(`Message from ${from}${subject}`), body, link: `/messages?c=${c._id}`, needs: [STAFF_PERM[c.counterpart]].flat() };
    try {
      // Everyone whose role reads such conversations now (for a customer, warranty.view or services.view): the staff who wrote in it
      // are told while they still do; else (nobody wrote, or none of the writers reads them any more) all of those, so it never goes unheard.
      const perms = [STAFF_PERM[c.counterpart]].flat();
      const readers = [...new Set((await Promise.all(perms.map((p) => staffWith(tenantId, p)))).flat().map(String))];
      const writers = staff.filter((id) => readers.includes(id));
      // Nobody wrote: those who read such conversations in the branch of the partner's account, the roles that cover every branch and its account manager.
      const ids = writers.length ? writers : [...new Set((await Promise.all(perms.map((p) => staffWith(tenantId, p, { about: c.partnerIds?.[0] })))).flat().map(String))];
      await asCompany(async () => { for (const id of ids) await notify(tenantId, id, notice); });
    } catch { /* a notice never fails the message */ }
  }
  for (const pid of c.partnerIds) {
    if (r.side === `p${pid}`) continue;
    await tellPartner(tenantId, { _id: pid }, { type: report ? 'portal.shipment_report' : 'portal.message', title: title(`Message from ${from}${subject}`), body, link: `/portal/messages?c=${c._id}` });
  }
  if (c.customerId && r.side !== 'c') await tellCustomer(tenantId, c.customerId, { title: `Message from ${r.org && r.type === 'staff' ? `${r.tenantName}` : r.org || r.name}`, body, link: `/messages/${c._id}` });
}

async function markRead(r, c) {
  const seenOthers = Math.max(0, (c.messageCount || 0) - ((c.sideCounts instanceof Map ? c.sideCounts.get(r.side) : c.sideCounts?.[r.side]) || 0));
  const now = new Date();
  const set = await Conversation.updateOne({ tenantId: r.tenantId, _id: c._id, 'reads.key': r.key }, { $set: { 'reads.$.seenOthers': seenOthers, 'reads.$.at': now } });
  if (!set.matchedCount) await Conversation.updateOne({ tenantId: r.tenantId, _id: c._id, 'reads.key': { $ne: r.key } }, { $push: { reads: { key: r.key, seenOthers, at: now } } });
}

/** Starts a conversation (or adds to the one already there for this pair and subject) with its first message. */
export async function start(r, input) {
  const pair = await pairFor(r, input.to);
  const ref = await refFor(r, pair, input.ref);
  const report = await checkReport(r, ref, input.report);
  const refKey = ref ? `${ref.kind}:${ref.id}` : 'general';
  const tenantId = r.tenantId;
  let c = await asCompany(() => Conversation.findOne({ tenantId, pairKey: pair.pairKey, refKey }));
  if (!c) {
    try {
      c = await asCompany(() => Conversation.create({ tenantId, ...pair, refKey, subject: input.subject || (ref ? '' : 'General'), ref: ref || undefined }));
      await audit(r.ctx, 'conversation.start', { entity: 'Conversation', entityId: c._id, summary: `${r.name}${r.org && r.type !== 'staff' ? ` (${r.org})` : ''} started a conversation${ref ? ` about ${ref.number}` : ''}` });
    } catch (e) {
      if (e?.code !== 11000) throw e;
      c = await asCompany(() => Conversation.findOne({ tenantId, pairKey: pair.pairKey, refKey })); // started a moment ago from the other side
    }
  }
  await stillAllowed(r, c);
  await addMessage(r, c, input, report);
  return open(r, c._id);
}

export async function send(r, id, input) {
  const c = await conversationOf(r, id);
  await stillAllowed(r, c);
  const report = await checkReport(r, c.ref, input.report);
  await addMessage(r, c, input, report);
  return open(r, c._id);
}

/** A conversation with its messages (the last 200), read now. */
export async function open(r, id) {
  const c = await conversationOf(r, id);
  const msgs = await ConversationMessage.find({ tenantId: r.tenantId, conversationId: c._id }).sort({ seq: -1 }).limit(200).lean();
  msgs.reverse();
  const files = await asCompany(() => loadFiles({ tenantId: r.tenantId }, msgs.flatMap((m) => m.fileIds || [])));
  const fileOf = new Map(files.map((f) => [f.id, f]));
  await markRead(r, c);
  const [view] = await views(r, [c.toObject()]);
  let canWrite = true;
  try { await stillAllowed(r, c); } catch { canWrite = false; }
  return {
    ...view, unread: 0, canWrite,
    items: msgs.map((m) => ({
      id: String(m._id), at: m.createdAt, text: m.text, mine: m.author.side === r.side && (r.type === 'customer' || same(m.author.userId, r.ctx.userId)), ours: m.author.side === r.side,
      by: m.author.side === 'c' ? m.author.name || 'Customer' : r.type === 'customer' ? (m.author.side === 'company' ? r.tenantName : m.author.org || m.author.name) : `${m.author.name}${m.author.org ? ` · ${m.author.org}` : ''}`,
      files: (m.fileIds || []).map((f) => fileOf.get(String(f))).filter(Boolean),
      report: m.report?.kind ? { kind: m.report.kind, serials: m.report.serials || [] } : null,
    })),
  };
}

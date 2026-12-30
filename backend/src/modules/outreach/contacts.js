import mongoose from 'mongoose';
import { Customer, Service } from '../../models/index.js';
import { OPEN_SERVICE_STATUSES } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { TradePartner, TradeLink, RetailSale, SerialUnit } from '../partners/model.js';
import { warrantyState } from '../partners/common.js';
import { WaOptOut } from '../whatsapp/model.js';
import { loadSettings as waSettings, normalizePhone } from '../whatsapp/config.js';
import { Contact, ContactGroup, OutreachMessage, OutreachReply, FollowUp, OutreachCampaign, CHANNELS, PURPOSES } from './model.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'outreach' });
const SYNC_STALE_MS = 15 * 60_000;
export const MAX_AUDIENCE = 20000;

const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b);
const clean = (s, n = 140) => (s == null ? undefined : String(s).trim().slice(0, n) || undefined);
// Its end, also known before it starts under the 4-month rule (a scheduled warranty).
const warrantyEndsOf = (w) => warrantyState(w).endsAt || null;

/**
 * Rebuild the customer list from the company's customers (not the business records of its
 * partners), dealers' retail sales and the serial register, and the service jobs. One person per
 * phone (else email). What staff set on a row (consent, kind, district, notes) is kept; a row whose
 * person is in no record any more is marked gone, never deleted.
 */
export async function syncContacts(ctx) {
  const tenantId = ctx.tenantId;
  const started = new Date();
  const cc = (await waSettings(ctx)).defaultCountryCode || '91';
  const partners = await TradePartner.find({ tenantId }).select('kind customerId').lean();
  const partnerCustomers = new Set(partners.filter((p) => p.customerId).map((p) => String(p.customerId)));
  const dealerIds = new Set(partners.filter((p) => p.kind === 'dealer').map((p) => String(p._id)));
  const links = await TradeLink.find({ tenantId, active: true }).select('dealerId distributorId').lean();
  const distOf = new Map(links.map((l) => [String(l.dealerId), l.distributorId]));

  const people = new Map();
  const keyOf = (phone, email, fallback) => (phone ? `p:${phone}` : email ? `e:${email}` : fallback);
  const take = (key) => {
    if (!people.has(key)) people.set(key, { key, sources: new Set(), dealers: new Map(), products: new Map(), tags: new Set(), services: 0, openServices: 0 });
    return people.get(key);
  };
  const fill = (p, d) => {
    for (const k of ['name', 'phone', 'whatsapp', 'email', 'address', 'city', 'state', 'pincode']) if (!p[k] && d[k]) p[k] = d[k];
  };

  // 1. The company's own customers.
  const byCustomer = new Map();
  const customers = Customer.find({ tenantId }).setOptions({ allBranches: true }).select('name phone whatsapp email address city state pincode tags branchId createdAt').lean().cursor();
  for await (const c of customers) {
    if (partnerCustomers.has(String(c._id))) continue;
    const phone = normalizePhone(c.phone || c.whatsapp, cc);
    const wa = normalizePhone(c.whatsapp, cc);
    const email = clean(c.email, 160)?.toLowerCase();
    const p = take(keyOf(phone || wa, email, `c:${c._id}`));
    p.sources.add('customer');
    if (!p.customerId) Object.assign(p, { customerId: c._id, branchId: c.branchId || null });
    fill(p, { name: clean(c.name), phone: phone || wa, whatsapp: wa && wa !== phone ? wa : undefined, email, address: clean(c.address, 500), city: clean(c.city, 80), state: clean(c.state, 80), pincode: clean(c.pincode, 10) });
    for (const t of c.tags || []) p.tags.add(t);
    p.lastActivityAt = later(p.lastActivityAt, c.createdAt);
    byCustomer.set(String(c._id), p);
  }

  // 2. Dealers' end customers (retail sales) and the units they bought.
  const bySale = new Map();
  const sales = RetailSale.find({ tenantId }).select('dealerId date customer lines.name lines.serials').lean().cursor();
  for await (const s of sales) {
    const phone = normalizePhone(s.customer?.phone, cc);
    const email = clean(s.customer?.email, 160)?.toLowerCase();
    if (!phone && !email) continue;
    const p = take(keyOf(phone, email));
    p.sources.add('retail');
    fill(p, { name: clean(s.customer?.name), phone, email, address: clean(s.customer?.address, 500) });
    const d = String(s.dealerId);
    if (dealerIds.has(d) && !p.dealers.has(d)) p.dealers.set(d, { dealerId: s.dealerId, distributorId: distOf.get(d) || null });
    p.lastPurchaseAt = later(p.lastPurchaseAt, s.date);
    p.lastActivityAt = later(p.lastActivityAt, s.date);
    // Goods without serials still count as products (no warranty known).
    for (const l of s.lines || []) if (!l.serials?.length) p.products.set(`${s._id}:${l.name}`, { name: l.name, soldAt: s.date, dealerId: s.dealerId });
    bySale.set(String(s._id), p);
  }
  const units = SerialUnit.find({ tenantId, retailSaleId: { $ne: null } }).select('serial name brand category soldAt warranty retailSaleId ownerId').lean().cursor();
  for await (const u of units) {
    const p = bySale.get(String(u.retailSaleId));
    if (!p) continue;
    p.products.set(u.serial, { serial: u.serial, name: u.name, brand: u.brand, category: u.category, soldAt: u.soldAt, warrantyEndsAt: warrantyEndsOf(u.warranty), dealerId: u.ownerId || null });
  }

  // 3. Service jobs of the company's customers.
  const jobs = await Service.aggregate([
    { $match: { tenantId: new mongoose.Types.ObjectId(String(tenantId)), deletedAt: null } },
    { $group: { _id: '$customerId', n: { $sum: 1 }, open: { $sum: { $cond: [{ $in: ['$status', OPEN_SERVICE_STATUSES] }, 1, 0] } }, last: { $max: '$createdAt' } } },
  ]);
  for (const j of jobs) {
    const p = byCustomer.get(String(j._id));
    if (!p) continue;
    Object.assign(p, { services: j.n, openServices: j.open, lastServiceAt: j.last });
    p.lastActivityAt = later(p.lastActivityAt, j.last);
  }

  const ops = [...people.values()].map((p) => ({
    updateOne: {
      filter: { tenantId, key: p.key },
      update: {
        $set: {
          name: p.name || 'Customer', phone: p.phone || null, whatsapp: p.whatsapp || null, email: p.email || null,
          address: p.address, city: p.city, state: p.state, pincode: p.pincode, tags: [...p.tags],
          customerId: p.customerId || null, branchId: p.branchId || null,
          dealers: [...p.dealers.values()], products: [...p.products.values()].sort((a, b) => (b.soldAt || 0) - (a.soldAt || 0)).slice(0, 100),
          sources: [...p.sources], lastPurchaseAt: p.lastPurchaseAt || null, lastServiceAt: p.lastServiceAt || null,
          lastActivityAt: p.lastActivityAt || null, services: p.services, openServices: p.openServices, gone: false, syncedAt: started,
        },
        $setOnInsert: { tenantId, prefs: { whatsapp: {}, sms: {}, email: {} } },
      },
      upsert: true,
    },
  }));
  for (let i = 0; i < ops.length; i += 500) await Contact.bulkWrite(ops.slice(i, i + 500), { ordered: false });
  const gone = await Contact.updateMany({ tenantId, gone: false, $or: [{ syncedAt: { $lt: started } }, { syncedAt: null }] }, { $set: { gone: true } });
  return { contacts: people.size, gone: gone.modifiedCount || 0, at: started };
}

/** Rebuild when the list is older than 15 minutes (or never built). */
export async function freshen(ctx, { force = false } = {}) {
  const last = await Contact.findOne({ tenantId: ctx.tenantId }).sort({ syncedAt: -1 }).select('syncedAt').lean();
  if (!force && last?.syncedAt && Date.now() - new Date(last.syncedAt).getTime() < SYNC_STALE_MS) return null;
  return syncContacts(ctx);
}

export async function refresh(ctx) {
  const r = await syncContacts(ctx);
  changed(ctx);
  return r;
}

// ---------------- Filters ----------------

const rx = (s) => new RegExp(escapeRegex(String(s).trim()), 'i');
const exact = (s) => new RegExp(`^${escapeRegex(String(s).trim())}$`, 'i');
const oid = (v) => new mongoose.Types.ObjectId(String(assertId(v)));
const DAY = 864e5;

/**
 * The query for a set of filters (the Customers tab, groups and campaign audiences).
 * f: q, dealerId, distributorId, city, district, state, brand, model, boughtFrom, boughtTo (YYYY-MM-DD),
 *    warranty (active | ending | ended | none), openService, inactiveMonths, kind, source, tag,
 *    consent { channel, purpose, value: yes | no | unknown }, campaign { id, who: got | replied | no_reply }
 */
export async function contactQuery(ctx, f = {}, now = new Date()) {
  const q = { tenantId: ctx.tenantId, gone: false };
  const and = [];
  if (f.q?.trim()) {
    const digits = f.q.replace(/\D/g, '');
    and.push({ $or: [{ name: rx(f.q) }, { email: rx(f.q) }, ...(digits.length >= 4 ? [{ phone: new RegExp(escapeRegex(digits)) }] : [])] });
  }
  if (f.dealerId) q['dealers.dealerId'] = oid(f.dealerId);
  if (f.distributorId) q['dealers.distributorId'] = oid(f.distributorId);
  if (f.city?.trim()) q.city = exact(f.city);
  if (f.district?.trim()) q.district = exact(f.district);
  if (f.state?.trim()) q.state = exact(f.state);
  const product = {};
  if (f.brand?.trim()) product.brand = rx(f.brand);
  if (f.model?.trim()) product.name = rx(f.model);
  if (f.boughtFrom || f.boughtTo) {
    product.soldAt = {};
    if (f.boughtFrom) product.soldAt.$gte = new Date(`${f.boughtFrom}T00:00:00+05:30`);
    if (f.boughtTo) product.soldAt.$lt = new Date(new Date(`${f.boughtTo}T00:00:00+05:30`).getTime() + DAY);
  }
  if (Object.keys(product).length) q.products = { $elemMatch: product };
  if (f.warranty === 'active') and.push({ 'products.warrantyEndsAt': { $gt: now } });
  else if (f.warranty === 'ending') and.push({ products: { $elemMatch: { warrantyEndsAt: { $gt: now, $lte: new Date(now.getTime() + 30 * DAY) } } } });
  else if (f.warranty === 'ended') and.push({ 'products.warrantyEndsAt': { $lte: now } }, { products: { $not: { $elemMatch: { warrantyEndsAt: { $gt: now } } } } });
  else if (f.warranty === 'none') and.push({ products: { $not: { $elemMatch: { warrantyEndsAt: { $type: 'date' } } } } });
  if (f.openService) q.openServices = { $gt: 0 };
  if (f.inactiveMonths) {
    const before = new Date(now);
    before.setMonth(before.getMonth() - Number(f.inactiveMonths));
    and.push({ $or: [{ lastActivityAt: { $lt: before } }, { lastActivityAt: null }] });
  }
  if (f.kind) q.kind = f.kind === 'unset' ? null : f.kind;
  if (f.source) q.sources = f.source;
  if (f.tag?.trim()) q.tags = f.tag.trim();
  if (f.consent?.channel && f.consent?.purpose) {
    const path = `prefs.${f.consent.channel}.${f.consent.purpose}`;
    q[path] = f.consent.value === 'unknown' ? null : f.consent.value;
  }
  if (f.campaign?.id) {
    const cid = oid(f.campaign.id);
    const got = await OutreachMessage.distinct('contactId', { tenantId: ctx.tenantId, campaignId: cid, status: 'sent' });
    if (f.campaign.who === 'got' || !f.campaign.who) q._id = { $in: got };
    else {
      const repliedMsg = await OutreachMessage.distinct('contactId', { tenantId: ctx.tenantId, campaignId: cid, repliedAt: { $ne: null } });
      const repliedPage = await OutreachReply.distinct('contactId', { tenantId: ctx.tenantId, campaignId: cid, kind: { $in: ['rsvp', 'enquiry'] } });
      const replied = new Set([...repliedMsg, ...repliedPage].map(String));
      q._id = { $in: f.campaign.who === 'replied' ? [...replied].map((x) => new mongoose.Types.ObjectId(x)) : got.filter((x) => !replied.has(String(x))) };
    }
  }
  if (and.length) q.$and = and;
  return q;
}

const SORTS = { name: { name: 1, _id: 1 }, recent: { lastActivityAt: -1, _id: 1 }, purchase: { lastPurchaseAt: -1, _id: 1 } };

function row(c, names = new Map()) {
  const now = Date.now();
  const ends = (c.products || []).map((p) => p.warrantyEndsAt).filter(Boolean).map((d) => new Date(d).getTime());
  const active = ends.filter((t) => t > now);
  return {
    id: String(c._id), name: c.name, phone: c.phone, whatsapp: c.whatsapp, email: c.email, city: c.city, district: c.district, state: c.state,
    kind: c.kind, sources: c.sources, customerId: c.customerId ? String(c.customerId) : null,
    dealers: (c.dealers || []).map((d) => ({ id: String(d.dealerId), name: names.get(String(d.dealerId)) || null, distributor: d.distributorId ? { id: String(d.distributorId), name: names.get(String(d.distributorId)) || null } : null })),
    products: (c.products || []).length,
    product: c.products?.[0] ? { name: c.products[0].name, serial: c.products[0].serial || null, brand: c.products[0].brand || null } : null,
    warranty: !ends.length ? 'none' : active.length ? (Math.min(...active) - now <= 30 * DAY ? 'ending' : 'active') : 'ended',
    warrantyEndsAt: active.length ? new Date(Math.min(...active)) : ends.length ? new Date(Math.max(...ends)) : null,
    lastPurchaseAt: c.lastPurchaseAt, lastServiceAt: c.lastServiceAt, openServices: c.openServices || 0, services: c.services || 0,
    prefs: { whatsapp: c.prefs?.whatsapp || {}, sms: c.prefs?.sms || {}, email: c.prefs?.email || {} },
    lastMessageAt: c.lastMessageAt || null,
  };
}

async function partnerNames(ctx, contacts) {
  const ids = new Set();
  for (const c of contacts) for (const d of c.dealers || []) { ids.add(String(d.dealerId)); if (d.distributorId) ids.add(String(d.distributorId)); }
  if (!ids.size) return new Map();
  const ps = await TradePartner.find({ tenantId: ctx.tenantId, _id: { $in: [...ids] } }).select('name').lean();
  return new Map(ps.map((p) => [String(p._id), p.name]));
}

/** Filters from a saved group, a set of filters, or both (the request's own filters win). */
export async function resolveFilters(ctx, { groupId, filters } = {}) {
  let base = {};
  if (groupId) {
    const g = await ContactGroup.findOne({ tenantId: ctx.tenantId, _id: assertId(groupId) });
    if (!g) throw ApiError.badRequest('That group was not found');
    base = g.filters || {};
  }
  return { ...base, ...(filters || {}) };
}

export async function listContacts(ctx, query = {}) {
  await freshen(ctx);
  const filters = await resolveFilters(ctx, { groupId: query.groupId, filters: query });
  const f = await contactQuery(ctx, filters);
  const paging = parsePaging(query, { defaultLimit: 50, maxLimit: 200 });
  const [rows, total, everyone] = await Promise.all([
    Contact.find(f).sort(SORTS[query.sort] || SORTS.name).skip(paging.skip).limit(paging.limit).lean(),
    Contact.countDocuments(f),
    Contact.countDocuments({ tenantId: ctx.tenantId, gone: false }),
  ]);
  const names = await partnerNames(ctx, rows);
  const synced = await Contact.findOne({ tenantId: ctx.tenantId }).sort({ syncedAt: -1 }).select('syncedAt').lean();
  return { data: rows.map((c) => row(c, names)), meta: { ...pageMeta(total, paging), everyone, syncedAt: synced?.syncedAt || null } };
}

/** Ids of everyone matching the filters (a campaign audience, consent for many at once). */
export async function audienceIds(ctx, { groupId, filters, contactIds } = {}) {
  if (contactIds?.length) {
    const ids = contactIds.map((x) => assertId(x));
    return (await Contact.find({ tenantId: ctx.tenantId, _id: { $in: ids }, gone: false }).select('_id').lean()).map((c) => c._id);
  }
  const f = await contactQuery(ctx, await resolveFilters(ctx, { groupId, filters }));
  const rows = await Contact.find(f).select('_id').limit(MAX_AUDIENCE + 1).lean();
  if (rows.length > MAX_AUDIENCE) throw ApiError.badRequest(`At most ${MAX_AUDIENCE.toLocaleString('en-IN')} people at once. Narrow the filters.`);
  return rows.map((c) => c._id);
}

export async function getContact(ctx, id) {
  const c = await Contact.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).lean();
  if (!c) throw ApiError.notFound('Customer not found');
  const names = await partnerNames(ctx, [c]);
  const [messages, replies, followUps, services] = await Promise.all([
    OutreachMessage.find({ tenantId: ctx.tenantId, contactId: c._id }).sort({ createdAt: -1 }).limit(50).lean(),
    OutreachReply.find({ tenantId: ctx.tenantId, contactId: c._id }).sort({ createdAt: -1 }).limit(20).lean(),
    FollowUp.find({ tenantId: ctx.tenantId, contactId: c._id }).sort({ dueOn: -1 }).limit(20).lean(),
    c.customerId ? Service.find({ tenantId: ctx.tenantId, customerId: c.customerId }).setOptions({ allBranches: true }).sort({ createdAt: -1 }).limit(10).select('ticketNo status product issueType createdAt').lean() : [],
  ]);
  const campaigns = await OutreachCampaign.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(messages.map((m) => m.campaignId).filter(Boolean).map(String))] } }).select('name').lean();
  const cname = new Map(campaigns.map((x) => [String(x._id), x.name]));
  return {
    ...row(c, names),
    address: c.address, pincode: c.pincode, notes: c.notes || '', tags: c.tags || [], gone: c.gone,
    productList: (c.products || []).map((p) => ({ ...p, dealer: p.dealerId ? names.get(String(p.dealerId)) || null : null, dealerId: p.dealerId ? String(p.dealerId) : null })),
    consentLog: [...(c.consentLog || [])].reverse().slice(0, 30),
    messages: messages.map((m) => ({ id: String(m._id), channel: m.channel, purpose: m.purpose, status: m.status, skip: m.skip, error: m.error, delivery: m.delivery, subject: m.subject, body: m.body, sentAt: m.sentAt, createdAt: m.createdAt, campaign: m.campaignId ? { id: String(m.campaignId), name: cname.get(String(m.campaignId)) || null } : null, followUpId: m.followUpId ? String(m.followUpId) : null })),
    replies: replies.map((r) => ({ id: String(r._id), kind: r.kind, answer: r.answer, guests: r.guests, text: r.text, channels: r.channels, scope: r.scope, leadId: r.leadId ? String(r.leadId) : null, at: r.createdAt, campaignId: r.campaignId ? String(r.campaignId) : null })),
    followUps: followUps.map((x) => ({ id: String(x._id), kind: x.kind, title: x.title, dueOn: x.dueOn, status: x.status, outcome: x.outcome, note: x.note })),
    serviceJobs: services.map((s) => ({ id: String(s._id), ticketNo: s.ticketNo, status: s.status, product: s.product, issueType: s.issueType, at: s.createdAt })),
  };
}

export async function updateContact(ctx, id, body) {
  const c = await Contact.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!c) throw ApiError.notFound('Customer not found');
  for (const k of ['kind', 'district', 'notes']) if (k in body) c[k] = body[k] || null;
  await c.save();
  await audit(ctx, 'outreach.contact_update', { entity: 'Contact', entityId: c._id, summary: `Updated ${c.name} in the customer list` });
  changed(ctx);
  return getContact(ctx, c._id);
}

// ---------------- Consent ----------------

/**
 * Record answers on one person or many: { channels, purposes, value: yes | no | null, how }.
 * The log keeps who changed what, when and how it was given.
 */
async function setPrefs(ctx, ids, { channels, purposes, value, how }, source = 'staff') {
  const set = {};
  for (const ch of channels) for (const p of purposes) set[`prefs.${ch}.${p}`] = value ?? null;
  const log = channels.flatMap((ch) => purposes.map((p) => ({ at: new Date(), channel: ch, purpose: p, value: value ?? null, source, how: how || undefined, byName: ctx.userName || undefined })));
  const r = await Contact.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids } }, { $set: set, $push: { consentLog: { $each: log, $slice: -60 } } });
  return r.modifiedCount || 0;
}
export { setPrefs };

export async function setContactPrefs(ctx, id, body) {
  const c = await Contact.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).select('name');
  if (!c) throw ApiError.notFound('Customer not found');
  await setPrefs(ctx, [c._id], body);
  await audit(ctx, 'outreach.consent', { entity: 'Contact', entityId: c._id, summary: `${c.name}: ${body.channels.join(', ')} ${body.purposes.join(' and ')} messages set to ${body.value || 'not asked'}${body.how ? ` (${body.how})` : ''}` });
  changed(ctx);
  return getContact(ctx, c._id);
}

/** Consent for everyone in an audience (or picked by hand), for example "agreed at purchase". */
export async function bulkConsent(ctx, body) {
  const ids = await audienceIds(ctx, body.audience || {});
  if (!ids.length) throw ApiError.badRequest('Nobody matches these filters');
  const n = await setPrefs(ctx, ids, body);
  await audit(ctx, 'outreach.consent_bulk', { entity: 'Contact', summary: `Set ${body.channels.join(', ')} ${body.purposes.join(' and ')} messages to ${body.value || 'not asked'} for ${ids.length} customers${body.how ? ` (${body.how})` : ''}` });
  changed(ctx);
  return { people: ids.length, changed: n };
}

/**
 * Whether a message for this purpose may go to this person on this channel: { to } or { skip }.
 * Service messages go unless they said no; promotional ones only where they said yes, or (the
 * Super Admin's choice) to everyone who has not said no. A WhatsApp STOP stops all WhatsApp.
 */
export function reach(contact, channel, purpose, { promoDefault = 'ask', stopped = new Set() } = {}) {
  const to = channel === 'email' ? contact.email : channel === 'whatsapp' ? contact.whatsapp || contact.phone : contact.phone;
  if (!to) return { skip: 'no_address' };
  if (channel === 'whatsapp' && stopped.has(to)) return { skip: 'stopped' };
  const p = contact.prefs?.[channel] || {};
  if (purpose === 'service') return p.service === 'no' ? { skip: 'said_no' } : { to };
  if (p.promo === 'no') return { skip: 'said_no' };
  if (p.promo === 'yes' || promoDefault === 'send') return { to };
  return { skip: 'no_consent' };
}

/** WhatsApp numbers on the company's do-not-message list (STOP), of these people. */
export async function stoppedPhones(ctx, contacts) {
  const phones = [...new Set(contacts.flatMap((c) => [c.whatsapp, c.phone]).filter(Boolean))];
  if (!phones.length) return new Set();
  return new Set((await WaOptOut.find({ tenantId: ctx.tenantId, phone: { $in: phones } }).select('phone').lean()).map((o) => o.phone));
}

// ---------------- Groups and filter choices ----------------

export async function listGroups(ctx) {
  const gs = await ContactGroup.find({ tenantId: ctx.tenantId }).sort({ name: 1 }).lean();
  const out = [];
  for (const g of gs) out.push({ id: String(g._id), name: g.name, filters: g.filters || {}, people: await Contact.countDocuments(await contactQuery(ctx, g.filters || {})), createdByName: g.createdByName, updatedAt: g.updatedAt });
  return out;
}

export async function saveGroup(ctx, id, { name, filters }) {
  await contactQuery(ctx, filters); // refuses a bad id in the filters now, not when the group is used
  let g;
  if (id) {
    g = await ContactGroup.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
    if (!g) throw ApiError.notFound('Group not found');
    Object.assign(g, { name, filters });
    g.markModified('filters');
    await g.save();
  } else g = await ContactGroup.create({ tenantId: ctx.tenantId, name, filters, createdBy: ctx.userId, createdByName: ctx.userName });
  await audit(ctx, id ? 'outreach.group_update' : 'outreach.group_create', { entity: 'ContactGroup', entityId: g._id, summary: `${id ? 'Updated' : 'Saved'} the customer group "${name}"` });
  changed(ctx);
  return { id: String(g._id), name: g.name, filters: g.filters };
}

export async function removeGroup(ctx, id) {
  const g = await ContactGroup.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!g) throw ApiError.notFound('Group not found');
  g.deletedAt = new Date();
  g.deletedBy = ctx.userId;
  await g.save();
  await audit(ctx, 'outreach.group_remove', { entity: 'ContactGroup', entityId: g._id, summary: `Removed the customer group "${g.name}"` });
  changed(ctx);
}

/** Choices for the filter bar, from the list itself. */
export async function filterOptions(ctx) {
  await freshen(ctx);
  const t = { tenantId: ctx.tenantId, gone: false };
  const [cities, districts, states, brands, partners, campaigns] = await Promise.all([
    Contact.distinct('city', t), Contact.distinct('district', t), Contact.distinct('state', t), Contact.distinct('products.brand', t),
    TradePartner.find({ tenantId: ctx.tenantId, kind: { $in: ['dealer', 'distributor'] } }).select('name kind code').sort({ name: 1 }).lean(),
    OutreachCampaign.find({ tenantId: ctx.tenantId, status: { $in: ['sending', 'sent', 'stopped'] } }).sort({ createdAt: -1 }).limit(100).select('name createdAt').lean(),
  ]);
  const list = (xs) => [...new Set(xs.filter(Boolean).map((x) => String(x).trim()))].sort((a, b) => a.localeCompare(b)).slice(0, 500);
  return {
    cities: list(cities), districts: list(districts), states: list(states), brands: list(brands),
    dealers: partners.filter((p) => p.kind === 'dealer').map((p) => ({ id: String(p._id), name: p.name, code: p.code || null })),
    distributors: partners.filter((p) => p.kind === 'distributor').map((p) => ({ id: String(p._id), name: p.name, code: p.code || null })),
    campaigns: campaigns.map((c) => ({ id: String(c._id), name: c.name, at: c.createdAt })),
    channels: CHANNELS, purposes: PURPOSES,
  };
}

/** A lead for a product enquiry from a person's page (public.js), assigned the usual way. */
export async function enquiryLead(ctx, contact, { text, campaign }) {
  const { create } = await import('../../services/lead.service.js');
  const [first, ...rest] = String(contact.name || 'Customer').trim().split(/\s+/);
  const phone = contact.phone ? `+${contact.phone}` : undefined;
  const lead = await create({ ...ctx, permissions: new Set() }, {
    firstName: first.slice(0, 80), lastName: rest.join(' ').slice(0, 80) || undefined,
    phone, whatsapp: contact.whatsapp ? `+${contact.whatsapp}` : phone, email: contact.email || undefined,
    location: contact.city || undefined, source: 'Campaign', interest: campaign?.name?.slice(0, 140),
    note: text ? `Enquiry from the campaign "${campaign?.name || ''}": ${text}` : `Enquiry from the campaign "${campaign?.name || ''}"`,
  }, { skipDuplicateCheck: true });
  return lead;
}

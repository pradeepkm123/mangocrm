import { nextSeq, Service, FileObject } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { escapeRegex } from '../../utils/query.js';
import { asCompany } from '../../utils/tenantContext.js';
import { audit } from '../../services/audit.service.js';
import { loadFiles } from '../../services/files.service.js';
import { savePortalFile, customerOrigin } from '../../services/portal-uploads.js';
import { emitToTenant } from '../../realtime/socket.js';
import { normalizePhone, loadSettings as waSettings } from '../whatsapp/config.js';
import { Contact } from '../outreach/model.js';
import { RetailSale, SerialUnit, TradePartner, WarrantyClaim } from '../partners/model.js';
import { warrantyState, tellStaff } from '../partners/common.js';
import { tellPartner } from '../partners/notices.js';
import { EndCustomer, ServiceRequest, CustomerNotice, OPEN_REQUEST } from './model.js';

/**
 * What an end customer sees on their pages: the units sold to their proved phone or email (or that
 * they registered with the bill number), each unit's warranty, the dealers' bills to them, their
 * service requests and what became of them, and notices. Never shown: what a partner paid, credit
 * limits, or who supplied whom; a unit says only the shop that sold it.
 */
const SOLD = ['sold', 'with_service', 'replaced'];
const REGISTER_FAILS = 5;

const idOf = (x) => String(x?._id ?? x);

/** The warranty, as a customer is told it: no grace periods, no dealer dates, only the start, the end and the time left. */
export function warrantyForCustomer(w) {
  const s = warrantyState(w);
  if (s.state === 'active' || s.state === 'expired') return { state: s.state, startsAt: s.startedAt, endsAt: s.endsAt || null, months: s.months || null, daysLeft: s.daysLeft ?? null, covered: s.state === 'active' };
  if (s.state === 'scheduled') return { state: 'scheduled', startsAt: s.graceEndsAt, endsAt: s.endsAt, months: s.months || null, daysLeft: null, covered: true };
  if (s.state === 'grace' || s.state === 'not_started') return { state: 'not_started', startsAt: null, endsAt: null, months: s.months || null, daysLeft: null, covered: true };
  return { state: 'none', startsAt: null, endsAt: null, months: null, daysLeft: null, covered: false };
}

/** A retail bill's phone, matched the way the code was sent: the same country code, the same number. */
const phoneRx = (phone) => new RegExp(`${phone.slice(-10).split('').join('[\\s-]*')}\\s*$`);

/** The dealers' bills to this customer, by the phone or email they proved. */
export async function mySales(cust, { select } = {}) {
  const c = cust.customer;
  const or = [];
  if (c.phone) or.push({ 'customer.phone': phoneRx(c.phone) });
  if (c.email) or.push({ 'customer.email': new RegExp(`^${escapeRegex(c.email)}$`, 'i') });
  if (!or.length) return [];
  const cc = (await waSettings(cust.ctx)).defaultCountryCode || '91';
  let q = RetailSale.find({ tenantId: cust.tenant._id, $or: or }).sort({ date: -1, _id: -1 });
  if (select) q = q.select(`${select} customer`);
  const rows = await q.lean();
  return rows.filter((s) => (c.phone && normalizePhone(s.customer?.phone, cc) === c.phone) || (c.email && String(s.customer?.email || '').toLowerCase() === c.email));
}

/** Their units: on their bills (unless someone else registered it since), or registered to them. */
export async function myUnits(cust, extra = {}) {
  const saleIds = (await mySales(cust, { select: '_id' })).map((s) => s._id);
  return SerialUnit.find({
    tenantId: cust.tenant._id, status: { $in: SOLD }, ...extra,
    $or: [{ endCustomerId: cust.customer._id }, ...(saleIds.length ? [{ retailSaleId: { $in: saleIds }, endCustomerId: null }] : [])],
  }).sort({ soldAt: -1, _id: -1 }).lean();
}

async function shopNames(tenantId, ids) {
  const list = await TradePartner.find({ tenantId, _id: { $in: [...new Set(ids.filter(Boolean).map(String))] } }).select('name').lean();
  return new Map(list.map((p) => [String(p._id), p.name]));
}

const unitView = (u, { sale, shop, open }) => ({
  id: String(u._id), serial: u.serial, name: u.name || 'Product', brand: u.brand || '', category: u.category || '',
  status: u.status, soldAt: u.soldAt || null, replacedBy: u.replacedBy || null, replaces: u.replaces || null,
  shop: shop || null, bill: sale ? { number: sale.number, date: sale.date } : null, registered: Boolean(u.endCustomerId),
  warranty: warrantyForCustomer(u.warranty),
  openRequest: open ? { id: String(open._id), number: open.number, state: open.state } : null,
  canRequest: u.status === 'sold' && !open,
});

/** My products. */
export async function products(cust) {
  const units = await myUnits(cust);
  const tenantId = cust.tenant._id;
  const [sales, open] = await Promise.all([
    RetailSale.find({ tenantId, _id: { $in: units.map((u) => u.retailSaleId).filter(Boolean) } }).select('number date dealerId').lean(),
    ServiceRequest.find({ tenantId, customerId: cust.customer._id, unitId: { $in: units.map((u) => u._id) }, state: { $in: OPEN_REQUEST } }).select('number state unitId').lean(),
  ]);
  const saleOf = new Map(sales.map((s) => [String(s._id), s]));
  const shops = await shopNames(tenantId, sales.map((s) => s.dealerId));
  return units.map((u) => {
    const sale = saleOf.get(String(u.retailSaleId));
    return unitView(u, { sale, shop: sale ? shops.get(String(sale.dealerId)) : null, open: open.find((r) => idOf(r.unitId) === String(u._id)) });
  });
}

/**
 * Product registration: a serial number and the number of the bill it was sold on make the unit
 * theirs (a gift, a second owner, a bill with another phone on it). Not one someone else registered.
 */
export async function register(cust, { serial, billNumber }) {
  const c = cust.customer;
  const tenantId = cust.tenant._id;
  const day = 86_400_000;
  const fails = c.registerFails?.since && Date.now() - c.registerFails.since < day ? c.registerFails.count : 0;
  if (fails >= REGISTER_FAILS) throw new ApiError(429, 'RATE_LIMITED', 'Too many tries today. Try again tomorrow, or ask the shop that sold it.');
  const wrong = async () => {
    await EndCustomer.updateOne({ tenantId, _id: c._id }, fails ? { $inc: { 'registerFails.count': 1 } } : { $set: { registerFails: { count: 1, since: new Date() } } });
    return ApiError.badRequest('This serial number was not sold on that bill. Check both on your bill.');
  };
  const u = await SerialUnit.findOne({ tenantId, serial: String(serial).trim().toUpperCase(), status: { $in: ['sold', 'with_service'] }, retailSaleId: { $ne: null } });
  if (!u) throw await wrong();
  const sale = await RetailSale.findOne({ tenantId, _id: u.retailSaleId }).select('number').lean();
  const norm = (s) => String(s || '').replace(/\s+/g, '').toUpperCase();
  if (!sale || norm(sale.number) !== norm(billNumber)) throw await wrong();
  if (u.endCustomerId && String(u.endCustomerId) !== String(c._id)) throw ApiError.conflict('Someone else has registered this product. Ask the shop that sold it.');
  if (!u.endCustomerId) {
    const took = await SerialUnit.updateOne({ tenantId, _id: u._id, endCustomerId: null }, { $set: { endCustomerId: c._id, registeredAt: new Date() } });
    if (!took.modifiedCount) throw ApiError.conflict('Someone else has registered this product. Ask the shop that sold it.');
    await audit(cust.ctx, 'customer_pages.register', { entity: 'SerialUnit', entityId: u._id, summary: `${cust.ctx.userName} registered ${u.serial} (${u.name}) with bill ${sale.number}` });
  }
  return (await products(cust)).find((x) => x.id === String(u._id));
}

const lineView = (l) => ({ name: l.name, qty: l.qty, rate: l.rate, gstRate: l.gstRate, total: l.total, serials: l.serials || [] });
const saleView = (s, shop) => ({
  id: String(s._id), number: s.number, date: s.date, shop: shop || null,
  lines: s.lines.map(lineView), items: s.lines.reduce((a, l) => a + l.qty, 0),
  taxable: s.totals?.taxable || 0, tax: s.totals?.tax || 0, total: s.totals?.grandTotal || 0, paid: s.paid || 0, mode: s.mode,
});

/** My invoices: the dealers' bills to their proved phone or email (a registered unit's bill stays its buyer's). */
export async function invoices(cust) {
  const sales = await mySales(cust);
  const shops = await shopNames(cust.tenant._id, sales.map((s) => s.dealerId));
  return sales.map((s) => saleView(s, shops.get(String(s.dealerId))));
}

export async function invoice(cust, id) {
  const sale = (await mySales(cust)).find((s) => String(s._id) === String(assertId(id)));
  if (!sale) throw ApiError.notFound('Invoice not found');
  const shop = await TradePartner.findOne({ tenantId: cust.tenant._id, _id: sale.dealerId }).select('name customerId').lean();
  return { sale, shop };
}

// ---------------------------------------------------------------- service requests

const STATE_TEXT = { open: 'Sent', claim_raised: 'Warranty claim raised', in_service: 'With the service team', resolved: 'Done', closed: 'Closed', rejected: 'Turned down' };
const CLAIM_TEXT = { raised: 'raised', forwarded: 'passed to the company', accepted: 'accepted for service', resolved: 'done', rejected: 'turned down' };
// Written as the company: a dealer's portal request may tell its customer, never read their notices.
export const notice = (tenantId, customerId, n) => asCompany(() => CustomerNotice.create({ tenantId, customerId, ...n })).catch(() => null);

/**
 * The end customer a bill was made out to, if they have signed in on the pages: by the bill's phone
 * (the same country code, however typed) or its email. Null when they have not.
 */
export async function customerOfBill(ctx, customer) {
  try {
    return await asCompany(async () => {
      const cc = (await waSettings({ tenantId: ctx.tenantId })).defaultCountryCode || '91';
      const or = [];
      const phone = customer?.phone ? normalizePhone(customer.phone, cc) : null;
      if (phone) or.push({ phone });
      if (customer?.email) or.push({ email: String(customer.email).trim().toLowerCase() });
      return or.length ? EndCustomer.findOne({ tenantId: ctx.tenantId, $or: or }).select('_id').lean() : null;
    });
  } catch {
    return null;
  }
}

/** A request as its customer sees it, with the claim or ticket it became, read now. */
export async function requestViews(tenantId, rows, { forCustomer = true } = {}) {
  const [claims, tickets, shops] = await Promise.all([
    WarrantyClaim.find({ tenantId, _id: { $in: rows.map((r) => r.claimId).filter(Boolean) } }).select('number state outcome replacementSerial').lean(),
    Service.find({ tenantId, _id: { $in: rows.map((r) => r.serviceId).filter(Boolean) } }).setOptions({ allBranches: true }).select('ticketNo status').lean(),
    shopNames(tenantId, rows.map((r) => r.dealerId)),
  ]);
  const out = [];
  for (const r of rows) {
    const cl = claims.find((x) => idOf(x) === idOf(r.claimId));
    const tk = tickets.find((x) => idOf(x) === idOf(r.serviceId));
    out.push({
      id: String(r._id), number: r.number, createdAt: r.createdAt, serial: r.serial, name: r.name || 'Product',
      kind: r.kind, problem: r.problem, method: r.method, state: r.state, stateText: STATE_TEXT[r.state],
      to: r.dealerId ? { kind: 'dealer', name: shops.get(String(r.dealerId)) || 'The shop' } : { kind: 'company', name: 'Service team' },
      claim: cl ? { number: cl.number, state: cl.state, stateText: CLAIM_TEXT[cl.state], outcome: cl.outcome || null, replacementSerial: cl.replacementSerial || null } : null,
      ticket: tk ? { number: tk.ticketNo, status: tk.status } : null,
      history: (r.history || []).map((h) => ({ at: h.at, state: h.state, text: h.text, ...(forCustomer ? {} : { byName: h.byName }) })),
      files: await loadFiles({ tenantId }, r.fileIds || []),
      contact: r.contact || {},
      closedAt: r.closedAt || null,
      ...(forCustomer ? {} : { customerId: String(r.customerId), unitId: String(r.unitId), claimId: r.claimId ? String(r.claimId) : null, serviceId: r.serviceId ? String(r.serviceId) : null, dealerId: r.dealerId ? String(r.dealerId) : null }),
    });
  }
  return out;
}

/** A photo or a document for a request, theirs only (its purpose names them). */
export async function upload(cust, file) {
  if (!file) throw ApiError.badRequest('Choose a file');
  if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(file.mimetype)) throw ApiError.badRequest('Add a photo (JPG, PNG or WebP) or a PDF');
  // Counted against this customer's own daily quota and their company's customer pages together (services/portal-uploads.js).
  const f = await savePortalFile(cust.ctx, customerOrigin(cust.customer._id), { buffer: file.buffer, name: file.originalname, mime: file.mimetype, purpose: `customer.${cust.customer._id}` });
  return (await loadFiles(cust.ctx, [f._id]))[0];
}

/**
 * A service request for one of their units. It goes to the shop that sold it (which raises the
 * warranty claim from it), or to the company's service team when they choose it or there is no shop.
 */
export async function createRequest(cust, input) {
  const tenantId = cust.tenant._id;
  const c = cust.customer;
  const [u] = await myUnits(cust, { _id: assertId(input.unitId) });
  if (!u) throw ApiError.notFound('This product is not one of yours');
  if (u.status !== 'sold') throw ApiError.conflict(u.status === 'with_service' ? 'This product is already with the service team' : 'This product was replaced; ask about the new one');
  if (await ServiceRequest.exists({ tenantId, unitId: u._id, state: { $in: OPEN_REQUEST } })) throw ApiError.conflict('This product already has an open service request');
  const files = [...new Set((input.fileIds || []).map(String))];
  if (files.length) {
    const own = await FileObject.countDocuments({ tenantId, _id: { $in: files.map(assertId) }, purpose: `customer.${c._id}` });
    if (own !== files.length) throw ApiError.badRequest('Add the photos again');
  }
  const sale = u.retailSaleId ? await RetailSale.findOne({ tenantId, _id: u.retailSaleId }).select('dealerId').lean() : null;
  const shop = sale ? await TradePartner.findOne({ tenantId, _id: sale.dealerId, status: 'active' }).select('name').lean() : null;
  const dealerId = input.to === 'company' || !shop ? null : shop._id;
  const number = `SR-${String(await nextSeq(tenantId, 'service_request')).padStart(4, '0')}`;
  const toName = dealerId ? shop.name : `${cust.tenant.name} service team`;
  const r = await ServiceRequest.create({
    tenantId, number, customerId: c._id, unitId: u._id, serial: u.serial, name: u.name, dealerId,
    kind: input.kind, problem: input.problem, method: input.method, fileIds: files,
    contact: { name: input.contact.name, phone: input.contact.phone, email: input.contact.email || undefined, address: input.contact.address || undefined },
    history: [{ state: 'open', text: `Sent to ${toName}`, byName: cust.ctx.userName }],
  });
  if (files.length) {
    await FileObject.updateMany({ tenantId, _id: { $in: files.map(assertId) } }, { $set: { ref: { kind: 'ServiceRequest', id: r._id } } });
  }
  // Their name, for the shop and the next request, if they had not given one.
  if (!c.name && input.contact.name) await EndCustomer.updateOne({ tenantId, _id: c._id, name: { $in: [null, ''] } }, { $set: { name: input.contact.name } });
  const what = `${u.name} · ${u.serial}: ${input.kind === 'replacement' ? 'replacement' : 'repair'}, ${input.problem.slice(0, 160)}`;
  // To the company's service team, it is told as the shop that sold the unit is held: its branch and its account manager (the shop may be gone or switched off, the sale is still there).
  if (dealerId) await tellPartner(tenantId, { _id: dealerId }, { type: 'portal.customer_request', title: `Service request ${number} from ${input.contact.name}`, body: what, link: '/portal/warranty?tab=requests' });
  else await tellStaff(tenantId, 'services.view', { type: 'customer.request', title: `Service request ${number} from ${input.contact.name}`, body: what, link: '/customer-requests' }, { about: sale?.dealerId });
  await notice(tenantId, c._id, { title: `Request ${number} sent`, body: `${toName} has your request about ${u.name}.`, link: `/requests/${r._id}` });
  await audit(cust.ctx, 'customer_pages.request', { entity: 'ServiceRequest', entityId: r._id, summary: `${cust.ctx.userName} asked for service on ${u.serial} (${number}), to ${toName}` });
  emitToTenant(tenantId, 'changed', { entity: 'customer-requests' });
  return (await requestViews(tenantId, [r.toObject()]))[0];
}

export async function myRequests(cust) {
  const rows = await ServiceRequest.find({ tenantId: cust.tenant._id, customerId: cust.customer._id }).sort({ createdAt: -1 }).limit(200).lean();
  return requestViews(cust.tenant._id, rows);
}

export async function myRequest(cust, id) {
  const r = await ServiceRequest.findOne({ tenantId: cust.tenant._id, customerId: cust.customer._id, _id: assertId(id) }).lean();
  if (!r) throw ApiError.notFound('Request not found');
  return (await requestViews(cust.tenant._id, [r]))[0];
}

// ---------------------------------------------------------------- notices and profile

export async function notices(cust) {
  const rows = await CustomerNotice.find({ tenantId: cust.tenant._id, customerId: cust.customer._id }).sort({ createdAt: -1 }).limit(100).lean();
  return rows.map((n) => ({ id: String(n._id), title: n.title, body: n.body || '', link: n.link || null, at: n.createdAt, read: Boolean(n.readAt) }));
}

export async function readNotices(cust) {
  await CustomerNotice.updateMany({ tenantId: cust.tenant._id, customerId: cust.customer._id, readAt: null }, { $set: { readAt: new Date() } });
  return { read: true };
}

export async function profile(cust) {
  const c = cust.customer;
  const unread = await CustomerNotice.countDocuments({ tenantId: cust.tenant._id, customerId: c._id, readAt: null });
  return {
    name: c.name || '', phone: c.phone ? `+${c.phone}` : null, email: c.email || null,
    contact: { phone: c.contact?.phone || '', email: c.contact?.email || '' }, address: c.address || '', promo: c.promo ?? null,
    signedInBy: c.phone ? 'phone' : 'email', company: { name: cust.tenant.name, phone: cust.tenant.settings?.phone || '', email: cust.tenant.settings?.email || '' }, unread,
  };
}

/**
 * Name, the other contact detail, the address, and whether they want offers and invitations. That
 * choice is also kept on the company's customer list (outreach), for every channel, as theirs.
 */
export async function updateProfile(cust, input) {
  const c = cust.customer;
  const tenantId = cust.tenant._id;
  const set = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.address !== undefined) set.address = input.address;
  if (input.contactPhone !== undefined && !c.phone) set['contact.phone'] = input.contactPhone;
  if (input.contactEmail !== undefined && !c.email) set['contact.email'] = input.contactEmail;
  if (input.promo !== undefined) set.promo = input.promo;
  await EndCustomer.updateOne({ tenantId, _id: c._id }, { $set: set });
  if (input.promo !== undefined && input.promo !== c.promo) {
    const keys = [c.phone && `p:${c.phone}`, c.email && `e:${c.email}`].filter(Boolean);
    const contacts = await Contact.find({ tenantId, key: { $in: keys } });
    for (const k of contacts) {
      for (const ch of ['sms', 'email', 'whatsapp']) {
        k.set(`prefs.${ch}.promo`, input.promo);
        k.consentLog.push({ channel: ch, purpose: 'promo', value: input.promo, source: 'page', how: 'Their customer pages profile', byName: cust.ctx.userName });
      }
      await k.save();
    }
    await audit(cust.ctx, 'customer_pages.consent', { entity: 'EndCustomer', entityId: c._id, summary: `${cust.ctx.userName} ${input.promo === 'yes' ? 'agreed to' : 'refused'} offers and invitations` });
  }
  Object.assign(c, { name: set.name ?? c.name, address: set.address ?? c.address, promo: set.promo !== undefined ? set.promo : c.promo });
  if (set['contact.phone'] !== undefined || set['contact.email'] !== undefined) c.contact = { phone: set['contact.phone'] ?? c.contact?.phone, email: set['contact.email'] ?? c.contact?.email };
  return profile(cust);
}

/** The public warranty check: a serial number gives its product and warranty, nothing about who held it or for how much. */
export async function verify(tenant, serial) {
  const s = String(serial || '').trim().toUpperCase();
  if (!s) throw ApiError.badRequest('Enter the serial number');
  const u = await SerialUnit.findOne({ tenantId: tenant._id, serial: s }).select('serial name brand category status warranty replacedBy').lean();
  if (!u || ['inspection', 'quarantined', 'vendor_returned', 'missing'].includes(u.status)) throw ApiError.notFound('No product has this serial number. Check it on the product or its box.');
  const sold = SOLD.includes(u.status);
  return {
    serial: u.serial, name: u.name || 'Product', brand: u.brand || '', category: u.category || '', sold,
    replacedBy: u.status === 'replaced' ? u.replacedBy || null : null,
    warranty: sold ? warrantyForCustomer(u.warranty) : { ...warrantyForCustomer(u.warranty), state: warrantyState(u.warranty).state === 'scheduled' ? 'scheduled' : 'not_sold' },
  };
}

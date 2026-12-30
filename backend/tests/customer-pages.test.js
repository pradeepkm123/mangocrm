import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification, Service } from '../src/models/index.js';
import { WarrantyClaim } from '../src/modules/partners/model.js';
import { Contact } from '../src/modules/outreach/model.js';
import { http } from '../src/modules/outreach/channels.js';
import { CustomerCode, EndCustomer, ServiceRequest, CustomerNotice } from '../src/modules/mypages/model.js';
import { eventsSaved } from '../src/jobs/events.js';

useTestApp();

/**
 * Phase I4: the end customer's own pages (brief 17, 12.3, 12.4): a one-time code by SMS or email
 * through the company's own channels only; their products and warranty, registration with the bill
 * number, the public warranty check, their bills, service requests to the shop or the service team
 * and how they go, notices and the profile. Nothing about prices paid, credit or who supplied whom.
 */
const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  for (;;) {
    await eventsSaved();
    if (await fn()) return;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
};

let mails = [];
let sms = [];
let smsAnswer = () => ({ status: 200, body: '{"type":"success"}' });
let original;
beforeEach(async () => {
  mails = [];
  sms = [];
  smsAnswer = () => ({ status: 200, body: '{"type":"success"}' });
  const { factories } = await import('../src/modules/mail/transport.js');
  original = { ...factories };
  factories.smtp = async () => ({
    verify: async () => true,
    sendMail: async (mail) => { mails.push(mail); return { messageId: `<m${mails.length}@relay.test>`, accepted: [mail.to], rejected: [] }; },
    close() {},
  });
  vi.spyOn(http, 'fetch').mockImplementation(async (url) => {
    sms.push(new URL(url));
    const a = smsAnswer();
    return new Response(a.body, { status: a.status });
  });
});
afterEach(async () => {
  const { factories } = await import('../src/modules/mail/transport.js');
  Object.assign(factories, original);
  vi.restoreAllMocks();
});
const lastSmsCode = () => /(\d{6}) is your/.exec(sms.at(-1)?.searchParams.get('message') || '')?.[1];
const lastMailCode = () => /(\d{6}) is your/.exec(mails.at(-1)?.text || '')?.[1];

async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  return { id: add.login.id, auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
}

describe('the end customer’s pages', () => {
  let org, tenantId, slug, cam, dealer, other, R1, R2, sales, my, asha, sale1, sale2;
  const MY = () => `${V}/my/${slug}`;
  /** Signs in by the code that just went out. */
  const signIn = async (to, codeOf = lastSmsCode) => {
    ok(await api.post(`${MY()}/code`).send({ to }));
    return bearer(ok(await api.post(`${MY()}/sign-in`).send({ to, code: codeOf() })).token);
  };

  beforeAll(async () => {
    org = await newOrg('Customer Pages Co');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    slug = (await mongoose.model('Tenant').findById(tenantId).select('slug').lean()).slug;
    sales = await addMember(org, 'technician'); // services, but no tickets of its own and no settings
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'CP-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 20, brand: 'Brand X', category: 'Cameras' }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer('CP Dealer', '9840094001')).id, kind: 'dealer' }), 201);
    other = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer('CP Other Dealer', '9840094002')).id, kind: 'dealer' }), 201);
    R1 = await tradeLogin(org, dealer.id, 'Person at CP Dealer');
    R2 = await tradeLogin(org, other.id, 'Person at CP Other Dealer');
    const t = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 5, serials: ['CP-0001', 'CP-0002', 'CP-0003', 'CP-0004', 'CP-0005'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(R1.auth).send({}));
    // Asha's bill has her phone typed with spaces, and her email; another buyer has another phone.
    sale1 = ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: 'Asha', phone: '98400 92001', email: 'Asha@Example.com' }, lines: [{ productId: cam.id, qty: 2, rate: 3200, serials: ['CP-0001', 'CP-0002'] }] }), 201);
    sale2 = ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: 'Balu', phone: '9840092002' }, lines: [{ productId: cam.id, qty: 1, rate: 3100, serials: ['CP-0003'] }] }), 201);
  });

  it('closed until the Super Admin opens them; a code goes only through a channel that is set up', async () => {
    expect((await api.get(MY())).status).toBe(404);
    expect((await api.put(`${V}/settings/customer-pages`).set(sales.auth).send({ enabled: true })).status).toBe(403);
    expect(ok(await api.put(`${V}/settings/customer-pages`).set(org.auth).send({ enabled: true, smsTemplateId: '1107160000000000099' }))).toMatchObject({ enabled: true });
    expect(await AuditLog.exists({ tenantId, action: 'settings.customer_pages' })).toBeTruthy();
    const s = ok(await api.get(`${V}/settings/customer-pages`).set(org.auth));
    expect(s).toMatchObject({ enabled: true, link: expect.stringMatching(new RegExp(`/my/${slug}$`)), signIn: { sms: false } });

    expect(ok(await api.get(MY())).company.name).toMatch(/^Customer Pages Co/);
    const no = await api.post(`${MY()}/code`).send({ to: '9840092001' });
    expect(no.status).toBe(409);
    expect(no.body.error.code).toBe('CHANNEL_NOT_READY');
    expect(sms).toHaveLength(0);
    expect(await CustomerCode.countDocuments({ tenantId })).toBe(0);
    expect((await api.get(`${V}/my/no-such-company`)).status).toBe(404);
  });

  it('a code by SMS: one at a time, used once, 5 tries; a gateway that fails sends no code', async () => {
    ok(await api.put(`${V}/outreach/settings`).set(org.auth).send({ sms: {
      enabled: true, url: 'https://api.sms-gateway.test/send', method: 'GET', senderId: 'MNGFLO', successText: 'success',
      params: [{ name: 'mobiles', value: '{to}' }, { name: 'message', value: '{message}' }, { name: 'DLT_TE_ID', value: '{template_id}' }],
    } }));
    expect(ok(await api.get(MY())).signIn).toMatchObject({ sms: true });

    smsAnswer = () => ({ status: 500, body: 'down' });
    const fail = await api.post(`${MY()}/code`).send({ to: '9840092001' });
    expect(fail.status).toBe(502);
    expect(fail.body.error.message).toMatch(/could not be sent/);
    expect(await CustomerCode.countDocuments({ tenantId })).toBe(0);
    smsAnswer = () => ({ status: 200, body: '{"type":"success"}' });

    expect(ok(await api.post(`${MY()}/code`).send({ to: '+91 98400 92001' }))).toMatchObject({ sent: true, channel: 'sms', to: '••••••2001' });
    expect(Object.fromEntries(sms.at(-1).searchParams)).toMatchObject({ mobiles: '919840092001', DLT_TE_ID: '1107160000000000099' });
    const code = lastSmsCode();
    expect(code).toMatch(/^\d{6}$/);
    expect(JSON.stringify(await CustomerCode.findOne({ tenantId }).lean())).not.toContain(code);
    expect((await api.post(`${MY()}/code`).send({ to: '9840092001' })).status).toBe(429);
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await api.post(`${MY()}/sign-in`).send({ to: '9840092001', code: wrong })).status).toBe(400);
    const s = ok(await api.post(`${MY()}/sign-in`).send({ to: '9840092001', code }));
    expect(s.first).toBe(true);
    asha = bearer(s.token);
    expect((await api.post(`${MY()}/sign-in`).send({ to: '9840092001', code })).status).toBe(400);
    expect(await EndCustomer.findOne({ tenantId, phone: '919840092001' }).lean()).toBeTruthy();

    // Five wrong tries end a code.
    await CustomerCode.updateMany({ tenantId }, { $set: { createdAt: new Date(Date.now() - 120_000) } });
    ok(await api.post(`${MY()}/code`).send({ to: '9840092009' }));
    const good = lastSmsCode();
    for (let i = 0; i < 5; i++) await api.post(`${MY()}/sign-in`).send({ to: '9840092009', code: good === '000000' ? '111111' : '000000' });
    expect((await api.post(`${MY()}/sign-in`).send({ to: '9840092009', code: good })).status).toBe(400);
  });

  it('a customer’s session is its own: not a staff or partner session, and the other way round', async () => {
    expect((await api.get(`${V}/auth/me`).set(asha)).status).toBe(401);
    expect((await api.get(`${MY()}/me`).set(org.auth)).status).toBe(401);
    expect((await api.get(`${MY()}/me`).set(R1.auth)).status).toBe(401);
    expect((await api.get(`${MY()}/me`)).status).toBe(401);
    my = ok(await api.get(`${MY()}/me`).set(asha));
    expect(my).toMatchObject({ phone: '+919840092001', email: null, signedInBy: 'phone', company: { name: expect.stringMatching(/^Customer Pages Co/) }, unread: 0 });
  });

  it('my products and my bills: found by the proved phone, the shop named, no prices paid or supply chain', async () => {
    const products = ok(await api.get(`${MY()}/products`).set(asha));
    expect(products.map((p) => p.serial).sort()).toEqual(['CP-0001', 'CP-0002']);
    expect(products[0]).toMatchObject({ name: 'Camera', brand: 'Brand X', status: 'sold', shop: 'CP Dealer', bill: { number: sale1.number }, warranty: { state: 'active', covered: true, months: 24 }, canRequest: true });
    const text = JSON.stringify(products);
    for (const word of ['rate', 'price', 'transfer', 'trail', 'ownerId', 'graceEndsAt', 'credit']) expect(text).not.toContain(word);

    const bills = ok(await api.get(`${MY()}/invoices`).set(asha));
    expect(bills).toHaveLength(1);
    expect(bills[0]).toMatchObject({ number: sale1.number, shop: 'CP Dealer', total: sale1.total, lines: [{ name: 'Camera', qty: 2, serials: ['CP-0001', 'CP-0002'] }] });
    const pdf = await api.get(`${MY()}/invoices/${bills[0].id}/pdf`).set(asha).buffer(true);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/application\/pdf/);
    expect(pdf.body.subarray(0, 4).toString()).toBe('%PDF');
    expect((await api.get(`${MY()}/invoices/${sale2.id}/pdf`).set(asha)).status).toBe(404);

    // Her email finds the same bill once she proves it (the company's mail relay sends the code).
    const { setSetting, setSecret } = await import('../src/services/settings.service.js');
    await setSetting({ tenantId }, 'mail.relay', { enabled: true, host: 'smtp-relay.example.com', port: 587, security: 'starttls', username: 'relay', fromEmail: 'crm@pages.example', fromName: 'Pages' });
    await setSecret({ tenantId }, 'mail.relay', { password: 'relay-pass' });
    ok(await api.post(`${MY()}/code`).send({ to: 'asha@example.com' }));
    expect(mails.at(-1)).toMatchObject({ to: 'asha@example.com' });
    const byMail = bearer(ok(await api.post(`${MY()}/sign-in`).send({ to: 'asha@example.com', code: lastMailCode() })).token);
    expect(ok(await api.get(`${MY()}/invoices`).set(byMail)).map((b) => b.number)).toEqual([sale1.number]);
  });

  it('the public warranty check: product and warranty only', async () => {
    const w = ok(await api.get(`${MY()}/warranty/cp-0001`));
    expect(w).toMatchObject({ serial: 'CP-0001', name: 'Camera', sold: true, warranty: { state: 'active', covered: true } });
    expect(JSON.stringify(w)).not.toMatch(/CP Dealer|Asha|rate|9840/);
    expect(ok(await api.get(`${MY()}/warranty/CP-0005`)).warranty.state).toBe('not_sold');
    expect((await api.get(`${MY()}/warranty/NOPE-1`)).status).toBe(404);
  });

  it('product registration: the serial and its bill number; not someone else’s; 5 wrong tries a day', async () => {
    const ravi = await (async () => {
      await CustomerCode.updateMany({ tenantId }, { $set: { createdAt: new Date(Date.now() - 120_000) } });
      return signIn('9840092003');
    })();
    expect(ok(await api.get(`${MY()}/products`).set(ravi))).toEqual([]);
    expect((await api.post(`${MY()}/products/register`).set(ravi).send({ serial: 'CP-0003', billNumber: sale1.number })).status).toBe(400);
    const got = ok(await api.post(`${MY()}/products/register`).set(ravi).send({ serial: 'cp-0003', billNumber: ` ${sale2.number.toLowerCase()} ` }));
    expect(got).toMatchObject({ serial: 'CP-0003', registered: true });
    expect(ok(await api.get(`${MY()}/invoices`).set(ravi))).toEqual([]); // the bill stays its buyer's
    expect(await AuditLog.exists({ tenantId, action: 'customer_pages.register' })).toBeTruthy();
    // Balu proves the bill's phone later: the unit is Ravi's now, the bill still Balu's.
    await CustomerCode.updateMany({ tenantId }, { $set: { createdAt: new Date(Date.now() - 120_000) } });
    const balu = await signIn('9840092002');
    expect(ok(await api.get(`${MY()}/products`).set(balu))).toEqual([]);
    expect(ok(await api.get(`${MY()}/invoices`).set(balu))).toHaveLength(1);
    expect((await api.post(`${MY()}/products/register`).set(balu).send({ serial: 'CP-0003', billNumber: sale2.number })).status).toBe(409);
    for (let i = 0; i < 4; i++) await api.post(`${MY()}/products/register`).set(balu).send({ serial: 'CP-0001', billNumber: 'WRONG' });
    expect((await api.post(`${MY()}/products/register`).set(balu).send({ serial: 'CP-0001', billNumber: 'WRONG' })).status).toBe(400);
    expect((await api.post(`${MY()}/products/register`).set(balu).send({ serial: 'CP-0001', billNumber: sale1.number })).status).toBe(429);
  });

  it('a service request to the shop: the shop raises the claim, and the claim’s steps tell the customer', async () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const photo = ok(await api.post(`${MY()}/files`).set(asha).attach('file', png, { filename: 'fault.png', contentType: 'image/png' }), 201);
    const [unit] = ok(await api.get(`${MY()}/products`).set(asha)).filter((p) => p.serial === 'CP-0001');
    const body = { unitId: unit.id, kind: 'repair', problem: 'The lens does not focus any more', method: 'carry_in', contact: { name: 'Asha', phone: '9840092001' }, fileIds: [photo.id] };
    const req1 = ok(await api.post(`${MY()}/requests`).set(asha).send(body), 201);
    expect(req1).toMatchObject({ number: expect.stringMatching(/^SR-\d{4}$/), state: 'open', to: { kind: 'dealer', name: 'CP Dealer' }, files: [expect.objectContaining({ name: 'fault.png' })] });
    expect((await api.post(`${MY()}/requests`).set(asha).send(body)).status).toBe(409);
    expect(await Notification.exists({ tenantId, userId: R1.id, title: new RegExp(req1.number) })).toBeTruthy();

    // Only the shop that sold it sees it.
    const list = ok(await api.get(`${V}/portal/trade/customer-requests`).set(R1.auth));
    expect(list.items).toEqual([expect.objectContaining({ number: req1.number, contact: expect.objectContaining({ phone: '9840092001' }), files: [expect.objectContaining({ name: 'fault.png' })] })]);
    expect(ok(await api.get(`${V}/portal/trade/customer-requests`).set(R2.auth)).items).toEqual([]);
    expect((await api.post(`${V}/portal/trade/customer-requests/${req1.id}/claim`).set(R2.auth).send({})).status).toBe(404);

    const raised = ok(await api.post(`${V}/portal/trade/customer-requests/${req1.id}/claim`).set(R1.auth).send({}));
    expect(raised).toMatchObject({ state: 'claim_raised', claim: { state: 'raised' } });
    // The shop's step reaches the customer (written as the company, not through the portal's guard).
    expect(await CustomerNotice.exists({ tenantId, title: `${req1.number}: warranty claim raised` })).toBeTruthy();
    const claim = await WarrantyClaim.findOne({ tenantId, serial: 'CP-0001' }).lean();
    expect(claim).toMatchObject({ customer: { name: 'Asha', phone: '9840092001' } });
    expect(claim.problem).toContain(req1.number);
    expect((await api.post(`${V}/portal/trade/customer-requests/${req1.id}/close`).set(R1.auth).send({ state: 'resolved' })).status).toBe(409);

    ok(await api.post(`${V}/partners/claims/${claim._id}/accept`).set(org.auth).send({}));
    await until(async () => (await CustomerNotice.countDocuments({ tenantId, title: `${req1.number}: accepted` })) === 1);
    ok(await api.post(`${V}/partners/claims/${claim._id}/resolve`).set(org.auth).send({ outcome: 'repaired', note: 'New lens' }));
    await until(async () => (await CustomerNotice.countDocuments({ tenantId, title: `${req1.number}: done` })) === 1);
    expect((await ServiceRequest.findOne({ tenantId, _id: req1.id }).lean()).state).toBe('resolved');
    const seen = ok(await api.get(`${MY()}/requests/${req1.id}`).set(asha));
    expect(seen).toMatchObject({ state: 'resolved', claim: { state: 'resolved', outcome: 'repaired' } });
    expect(seen.history.map((h) => h.text)).toEqual(['Sent to CP Dealer', `Warranty claim ${claim.number} raised`, 'Warranty claim accepted', 'Warranty claim done']);
    expect(seen.history[0].byName).toBeUndefined();
  });

  it('a service request to the service team becomes a ticket; the ticket closing closes it', async () => {
    const [unit] = ok(await api.get(`${MY()}/products`).set(asha)).filter((p) => p.serial === 'CP-0002');
    const r = ok(await api.post(`${MY()}/requests`).set(asha).send({ unitId: unit.id, kind: 'replacement', problem: 'Dead on arrival, will not switch on', method: 'pickup', to: 'company', contact: { name: 'Asha', phone: '9840092001', address: '12 Lake Road' } }), 201);
    expect(r.to).toEqual({ kind: 'company', name: 'Service team' });
    expect(ok(await api.get(`${V}/portal/trade/customer-requests`).set(R1.auth)).items.some((x) => x.id === r.id)).toBe(false);
    expect(ok(await api.get(`${V}/customer-requests?to=company`).set(org.auth)).items.map((x) => x.id)).toEqual([r.id]);
    expect((await api.post(`${V}/customer-requests/${r.id}/ticket`).set(sales.auth).send({})).status).toBe(403);
    const t = ok(await api.post(`${V}/customer-requests/${r.id}/ticket`).set(org.auth).send({}));
    expect(t).toMatchObject({ state: 'in_service', ticket: { status: 'New' } });
    expect((await api.post(`${V}/customer-requests/${r.id}/ticket`).set(org.auth).send({})).status).toBe(409);
    const s = await Service.findOne({ tenantId, _id: t.serviceId }).setOptions({ allBranches: true }).lean();
    expect(s).toMatchObject({ issueType: 'Replacement', product: 'Camera (CP-0002)' });
    ok(await api.post(`${V}/services/${s._id}/status`).set(org.auth).send({ status: 'Cancelled', cancelReason: 'Replaced at the counter' }));
    await until(async () => (await CustomerNotice.countDocuments({ tenantId, title: `${r.number}: closed` })) === 1);
    expect((await ServiceRequest.findOne({ tenantId, _id: r.id }).lean()).state).toBe('closed');
    expect(ok(await api.get(`${MY()}/requests/${r.id}`).set(asha))).toMatchObject({ state: 'closed', ticket: { status: 'Cancelled' } });
  });

  it('notices, the profile and consent, and signing out everywhere', async () => {
    const n = ok(await api.get(`${MY()}/notices`).set(asha));
    expect(n.length).toBeGreaterThanOrEqual(4);
    expect(ok(await api.get(`${MY()}/me`).set(asha)).unread).toBe(n.filter((x) => !x.read).length);
    ok(await api.post(`${MY()}/notices/read`).set(asha));
    expect(ok(await api.get(`${MY()}/me`).set(asha)).unread).toBe(0);

    ok(await api.post(`${V}/outreach/contacts/refresh`).set(org.auth));
    const p = ok(await api.patch(`${MY()}/me`).set(asha).send({ name: 'Asha K', address: '12 Lake Road', contactEmail: 'asha.k@example.com', promo: 'no' }));
    expect(p).toMatchObject({ name: 'Asha K', contact: { email: 'asha.k@example.com' }, promo: 'no' });
    const c = await Contact.findOne({ tenantId, key: 'p:919840092001' }).lean();
    expect(c.prefs).toMatchObject({ sms: { promo: 'no' }, email: { promo: 'no' }, whatsapp: { promo: 'no' } });
    expect(c.consentLog.at(-1)).toMatchObject({ source: 'page', value: 'no' });

    ok(await api.post(`${MY()}/sign-out`).set(asha));
    expect((await api.get(`${MY()}/me`).set(asha)).status).toBe(401);
  });
});

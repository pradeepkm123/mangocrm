import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Notification } from '../src/models/index.js';
import { TradeLink } from '../src/modules/partners/model.js';
import { http } from '../src/modules/outreach/channels.js';
import { CustomerNotice, EndCustomer } from '../src/modules/mypages/model.js';
import { Conversation, ConversationMessage } from '../src/modules/conversations/model.js';

useTestApp();

/**
 * Phase I5: conversations between the parties the brief allows (19.2): vendor, distributor and
 * dealer with the company; a dealer with its own distributor; a customer with the shop that sold
 * them something or the service team. No distributor to distributor, no dealer to another
 * distributor, no finding partners one is not linked to. Staff read by their permission.
 */
const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
const accept = async (link) => {
  const token = new URL(link).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

let sms = [];
beforeEach(() => {
  sms = [];
  vi.spyOn(http, 'fetch').mockImplementation(async (url) => {
    sms.push(new URL(url));
    return new Response('{"type":"success"}', { status: 200 });
  });
});
afterEach(() => vi.restoreAllMocks());
const lastSmsCode = () => /(\d{6}) is your/.exec(sms.at(-1)?.searchParams.get('message') || '')?.[1];

describe('conversations', () => {
  let org, tenantId, slug, cam, dist, dist2, dealer, dealer2, D, D2, R, R2, VL, vendorPartnerId, sales, tech, asha, ashaId, toDist;
  const MY = () => `${V}/my/${slug}`;
  const give = async (pid, name) => {
    const add = ok(await api.post(`${V}/partners/network/${pid}/logins`).set(org.auth).send({ name, email: mail('login') }), 201);
    return { id: add.login.id, auth: await accept(add.devInviteLink) };
  };
  const start = (auth, body, base = `${V}/portal/messages`) => api.post(base).set(auth).send(body);
  const unread = async (auth, base = `${V}/portal/messages`) => ok(await api.get(`${base}/unread`).set(auth)).unread;

  beforeAll(async () => {
    org = await newOrg('Conversations Co');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    slug = (await mongoose.model('Tenant').findById(tenantId).select('slug').lean()).slug;
    sales = await addMember(org, 'sales_executive'); // billing.view: distributors and dealers only
    tech = await addMember(org, 'technician'); // services.view: customers only
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'CV-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 30 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const partner = async (name, phone, kind) => ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: (await customer(name, phone)).id, kind }), 201);
    dist = await partner('CV Distributor', '9840095001', 'distributor');
    dist2 = await partner('CV Other Distributor', '9840095002', 'distributor');
    dealer = await partner('CV Dealer', '9840095003', 'dealer');
    dealer2 = await partner('CV Other Dealer', '9840095004', 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist2.id, dealerId: dealer2.id }), 201);
    D = await give(dist.id, 'Person at CV Distributor');
    D2 = await give(dist2.id, 'Person at CV Other Distributor');
    R = await give(dealer.id, 'Person at CV Dealer');
    R2 = await give(dealer2.id, 'Person at CV Other Dealer');
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'CV Vendor' }), 201);
    const vAdd = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Person at CV Vendor', email: mail('vendor') }), 201);
    VL = { id: vAdd.login.id, auth: await accept(vAdd.devInviteLink) };
    vendorPartnerId = String(ok(await api.get(`${V}/auth/me`).set(VL.auth)).partner.id);

    // Goods to the distributor (a transfer to talk about), and to the dealer, which sells one to Asha.
    toDist = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 2, serials: ['CV-0101', 'CV-0102'] }] }), 201);
    const t = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 2, serials: ['CV-0001', 'CV-0002'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(R.auth).send({}));
    ok(await api.post(`${V}/portal/trade/retail`).set(R.auth).send({ customer: { name: 'Asha', phone: '9840096001' }, lines: [{ productId: cam.id, qty: 1, rate: 3200, serials: ['CV-0001'] }] }), 201);

    // Asha signs in on the company's pages, by a code over the company's SMS gateway (stubbed).
    ok(await api.put(`${V}/settings/customer-pages`).set(org.auth).send({ enabled: true, smsTemplateId: '1107160000000000099' }));
    ok(await api.put(`${V}/outreach/settings`).set(org.auth).send({ sms: {
      enabled: true, url: 'https://api.sms-gateway.test/send', method: 'GET', senderId: 'MNGFLO', successText: 'success',
      params: [{ name: 'mobiles', value: '{to}' }, { name: 'message', value: '{message}' }],
    } }));
    vi.spyOn(http, 'fetch').mockImplementation(async (url) => { sms.push(new URL(url)); return new Response('{"type":"success"}', { status: 200 }); });
    ok(await api.post(`${MY()}/code`).send({ to: '9840096001' }));
    asha = bearer(ok(await api.post(`${MY()}/sign-in`).send({ to: '9840096001', code: lastSmsCode() })).token);
    ok(await api.patch(`${MY()}/me`).set(asha).send({ name: 'Asha' }));
    ashaId = String((await EndCustomer.findOne({ tenantId, phone: '919840096001' }).lean())._id);
    vi.restoreAllMocks();
  });

  it('a dealer and its own distributor: no other distributor, no dealer to dealer, no distributor to distributor', async () => {
    const dc = ok(await api.get(`${V}/portal/messages/contacts`).set(D.auth));
    expect(dc.map((c) => c.name)).toEqual([expect.stringMatching(/^Conversations Co/), 'CV Dealer']);
    const rc = ok(await api.get(`${V}/portal/messages/contacts`).set(R.auth));
    expect(rc.map((c) => c.name)).toEqual([expect.stringMatching(/^Conversations Co/), 'CV Distributor']);
    expect(ok(await api.get(`${V}/portal/messages/contacts`).set(VL.auth)).map((c) => c.kind)).toEqual(['company']);

    const text = 'Hello there';
    expect((await start(D.auth, { to: { kind: 'partner', id: dist2.id }, text })).status).toBe(403); // distributor to distributor
    expect((await start(D.auth, { to: { kind: 'partner', id: dealer2.id }, text })).status).toBe(403); // someone else's dealer
    expect((await start(R.auth, { to: { kind: 'partner', id: dist2.id }, text })).status).toBe(403); // another distributor
    expect((await start(R.auth, { to: { kind: 'partner', id: dealer2.id }, text })).status).toBe(403); // dealer to dealer
    expect((await start(VL.auth, { to: { kind: 'partner', id: dist.id }, text })).status).toBe(403); // a vendor to the network
    expect((await start(R.auth, { to: { kind: 'customer', id: ashaId }, text })).status).toBe(403); // no request from her yet
    expect(await Conversation.countDocuments({ tenantId })).toBe(0);

    const c = ok(await start(R.auth, { to: { kind: 'partner', id: dist.id }, text: 'Can you send 10 more cameras this week?' }), 201);
    expect(c).toMatchObject({ kind: 'dealer_distributor', with: { kind: 'distributor', name: 'CV Distributor' }, canWrite: true, items: [expect.objectContaining({ mine: true, text: 'Can you send 10 more cameras this week?' })] });
    expect(await unread(D.auth)).toBe(1);
    expect(await unread(R.auth)).toBe(0);
    expect(await Notification.exists({ tenantId, userId: D.id, type: 'portal.message', link: `/portal/messages?c=${c.id}` })).toBeTruthy();
    const list = ok(await api.get(`${V}/portal/messages`).set(D.auth));
    expect(list.items).toEqual([expect.objectContaining({ id: c.id, with: { kind: 'dealer', name: 'CV Dealer' }, unread: 1 })]);

    const seen = ok(await api.get(`${V}/portal/messages/${c.id}`).set(D.auth));
    expect(seen.items[0]).toMatchObject({ mine: false, by: 'Person at CV Dealer · CV Dealer' });
    expect(await unread(D.auth)).toBe(0);
    ok(await api.post(`${V}/portal/messages/${c.id}`).set(D.auth).send({ text: 'Yes, on Thursday.' }));
    expect(await unread(R.auth)).toBe(1);

    // The other side starting the same pair adds to the same conversation.
    const again = ok(await start(D.auth, { to: { kind: 'partner', id: dealer.id }, text: 'And the stands too.' }), 201);
    expect(again.id).toBe(c.id);
    expect(again.items).toHaveLength(3);

    // Nobody else reads it: another distributor, the company's staff.
    expect((await api.get(`${V}/portal/messages/${c.id}`).set(D2.auth)).status).toBe(404);
    expect((await api.post(`${V}/portal/messages/${c.id}`).set(R2.auth).send({ text: 'Me too' })).status).toBe(404);
    expect((await api.get(`${V}/conversations/${c.id}`).set(org.auth)).status).toBe(404);
    expect(ok(await api.get(`${V}/portal/messages`).set(D2.auth)).items).toEqual([]);
    expect(await AuditLog.exists({ tenantId, action: 'conversation.start', entityId: c.id })).toBeTruthy();
  });

  it('the company and a partner, read by the staff whose role covers that kind of partner', async () => {
    const c = ok(await start(D.auth, { to: { kind: 'company' }, subject: 'Price list', text: 'When does the new price list start?' }), 201);
    expect(c).toMatchObject({ kind: 'company_partner', with: { kind: 'company', name: expect.stringMatching(/^Conversations Co/) }, subject: 'Price list' });
    // No one at the company wrote in it yet: everyone who reads such conversations hears of it.
    expect(await Notification.exists({ tenantId, userId: org.user.id, type: 'conversation.message', link: `/messages?c=${c.id}` })).toBeTruthy();
    expect(await Notification.exists({ tenantId, userId: sales.id, type: 'conversation.message' })).toBeTruthy();
    expect(await Notification.exists({ tenantId, userId: tech.id, type: 'conversation.message' })).toBeFalsy();

    expect(ok(await api.get(`${V}/conversations`).set(sales.auth)).items.map((x) => x.id)).toContain(c.id);
    expect(ok(await api.get(`${V}/conversations`).set(tech.auth)).items.map((x) => x.id)).not.toContain(c.id);
    expect((await api.get(`${V}/conversations/${c.id}`).set(tech.auth)).status).toBe(404);
    expect(await unread(sales.auth, `${V}/conversations`)).toBe(1);

    const reply = ok(await api.post(`${V}/conversations/${c.id}/messages`).set(sales.auth).send({ text: 'From the 1st.' }));
    expect(reply.items.at(-1)).toMatchObject({ mine: true, text: 'From the 1st.' });
    expect(await unread(sales.auth, `${V}/conversations`)).toBe(0);
    expect(await unread(org.auth, `${V}/conversations`)).toBeGreaterThanOrEqual(1); // the Super Admin has not read it
    expect(await Notification.exists({ tenantId, userId: D.id, type: 'portal.message', link: `/portal/messages?c=${c.id}` })).toBeTruthy();
    const theirs = ok(await api.get(`${V}/portal/messages/${c.id}`).set(D.auth));
    expect(theirs.items.at(-1)).toMatchObject({ mine: false, by: expect.stringMatching(/^.+ · Conversations Co/) });

    // Now someone at the company wrote in it, the next message goes to them only.
    await Notification.deleteMany({ tenantId });
    ok(await api.post(`${V}/portal/messages/${c.id}`).set(D.auth).send({ text: 'Thanks' }));
    expect(await Notification.exists({ tenantId, userId: sales.id, type: 'conversation.message' })).toBeTruthy();
    expect(await Notification.exists({ tenantId, userId: org.user.id, type: 'conversation.message' })).toBeFalsy();

    // A vendor's conversations are read by purchases.view: not by a sales executive.
    const vc = ok(await start(VL.auth, { to: { kind: 'company' }, text: 'Dispatching your order tomorrow' }), 201);
    expect(ok(await api.get(`${V}/conversations`).set(sales.auth)).items.map((x) => x.id)).not.toContain(vc.id);
    expect(ok(await api.get(`${V}/conversations?with=vendors`).set(org.auth)).items.map((x) => x.id)).toEqual([vc.id]);
    expect((await start(sales.auth, { to: { kind: 'partner', id: vendorPartnerId }, text: 'Hi' }, `${V}/conversations`)).status).toBe(403);
    expect(ok(await api.get(`${V}/conversations/contacts`).set(sales.auth)).map((x) => x.partnerKind)).not.toContain('vendor');
    // The Super Admin starts one with a dealer.
    const sc = ok(await start(org.auth, { to: { kind: 'partner', id: dealer.id }, text: 'Your claim is approved' }, `${V}/conversations`), 201);
    expect(sc).toMatchObject({ kind: 'company_partner', with: { kind: 'dealer', name: 'CV Dealer' } });
    expect(ok(await api.get(`${V}/portal/messages`).set(R.auth)).items.map((x) => x.id)).toContain(sc.id);
    // Staff with none of the four permissions have no Messages.
    const hr = await addMember(org, 'hr');
    expect((await api.get(`${V}/conversations`).set(hr.auth)).status).toBe(403);
    // A portal login is held to its own routes.
    expect((await api.get(`${V}/conversations`).set(D.auth)).status).toBe(403);
  });

  it('about a transaction both sides are on, with files of the writer’s own', async () => {
    const c = ok(await start(D.auth, { to: { kind: 'company' }, ref: { kind: 'TradeTransfer', id: toDist.id }, text: 'Is this one packed?' }), 201);
    expect(c.ref).toEqual({ kind: 'TradeTransfer', id: toDist.id, number: toDist.number });
    expect(c.subject).toBe('');
    // A record between other people is refused.
    expect((await start(R.auth, { to: { kind: 'company' }, ref: { kind: 'TradeTransfer', id: toDist.id }, text: 'Mine?' })).status).toBe(400);
    expect((await start(R.auth, { to: { kind: 'partner', id: dist.id }, ref: { kind: 'TradeTransfer', id: toDist.id }, text: 'Mine?' })).status).toBe(400);

    const file = ok(await api.post(`${V}/portal/messages/files`).set(D.auth).attach('file', png, { filename: 'label.png', contentType: 'image/png' }), 201);
    expect((await api.post(`${V}/portal/messages/files`).set(D.auth).attach('file', Buffer.from('MZ'), { filename: 'x.exe', contentType: 'application/x-msdownload' })).status).toBe(400);
    expect((await api.post(`${V}/portal/messages/${c.id}`).set(R.auth).send({ text: 'Look', fileIds: [file.id] })).status).toBe(404);
    const withFile = ok(await api.post(`${V}/portal/messages/${c.id}`).set(D.auth).send({ text: 'The label', fileIds: [file.id] }));
    expect(withFile.items.at(-1).files).toEqual([expect.objectContaining({ name: 'label.png' })]);
    // Another conversation of its own cannot reuse someone else's upload.
    const R1file = ok(await api.post(`${V}/portal/messages/files`).set(R.auth).attach('file', png, { filename: 'r.png', contentType: 'image/png' }), 201);
    expect((await api.post(`${V}/portal/messages/${c.id}`).set(D.auth).send({ text: 'Again', fileIds: [R1file.id] })).status).toBe(400);
    const staffView = ok(await api.get(`${V}/conversations/${c.id}`).set(org.auth));
    expect(staffView.items.at(-1).files).toEqual([expect.objectContaining({ name: 'label.png', url: expect.any(String) })]);

    // Staff attach their own upload (POST /files, purpose conversation.file).
    const sf = ok(await api.post(`${V}/files`).set(org.auth).field('purpose', 'conversation.file').attach('file', png, { filename: 'reply.png', contentType: 'image/png' }), 201);
    const sr = ok(await api.post(`${V}/conversations/${c.id}/messages`).set(org.auth).send({ text: 'Packed, see photo', fileIds: [sf.id] }));
    expect(sr.items.at(-1).files).toEqual([expect.objectContaining({ name: 'reply.png' })]);
    expect(ok(await api.get(`${V}/portal/messages/${c.id}`).set(D.auth)).items.at(-1).files).toEqual([expect.objectContaining({ name: 'reply.png' })]);
    // Messages stay as written.
    expect(await ConversationMessage.countDocuments({ tenantId, conversationId: c.id })).toBe(3);
  });

  it('a shipment received short or damaged is reported to the account that supplied it', async () => {
    const c = (await Conversation.findOne({ tenantId, refKey: `TradeTransfer:${toDist.id}` }).lean());
    const report = (auth, body, id = c._id) => api.post(`${V}/portal/messages/${id}`).set(auth).send(body);
    // Not before it is on its way.
    expect((await report(D.auth, { text: 'One missing', report: { kind: 'shortage', serials: ['CV-0102'] } })).status).toBe(409);
    ok(await api.post(`${V}/partners/transfers/${toDist.id}/dispatch`).set(org.auth).send({}));
    expect((await report(D.auth, { text: 'One missing', report: { kind: 'shortage', serials: ['CV-9999'] } })).status).toBe(400); // not on it
    const general = await Conversation.findOne({ tenantId, kind: 'company_partner', refKey: 'general', partnerIds: dist.id }).lean();
    expect((await report(D.auth, { text: 'One missing', report: { kind: 'shortage', serials: [] } }, general._id)).status).toBe(400);
    expect((await start(org.auth, { to: { kind: 'partner', id: dist.id }, ref: { kind: 'TradeTransfer', id: toDist.id }, text: 'x', report: { kind: 'damage', serials: [] } }, `${V}/conversations`)).status).toBe(400); // the seller does not report

    await Notification.deleteMany({ tenantId });
    const photo = ok(await api.post(`${V}/portal/messages/files`).set(D.auth).attach('file', png, { filename: 'box.png', contentType: 'image/png' }), 201);
    const sent = ok(await report(D.auth, { text: 'The box came with one camera.', fileIds: [photo.id], report: { kind: 'shortage', serials: ['cv-0102'] } }));
    expect(sent.items.at(-1)).toMatchObject({ report: { kind: 'shortage', serials: ['CV-0102'] }, files: [expect.objectContaining({ name: 'box.png' })] });
    // The Super Admin wrote in this conversation, so is told first.
    expect(await Notification.findOne({ tenantId, userId: org.user.id }).lean()).toMatchObject({ type: 'partner.shipment_report', title: `Shortage reported on ${toDist.number} by CV Distributor`, body: 'CV-0102. The box came with one camera.' });
    expect(await AuditLog.exists({ tenantId, action: 'partner.shipment_report', entityId: toDist.id })).toBeTruthy();
    expect(ok(await api.get(`${V}/conversations/${c._id}`).set(org.auth)).items.at(-1).report).toEqual({ kind: 'shortage', serials: ['CV-0102'] });
  });

  it('a link ended or a partner switched off closes the conversation', async () => {
    const c = (await Conversation.findOne({ tenantId, kind: 'dealer_distributor' }).lean());
    const link = await TradeLink.findOne({ tenantId, distributorId: dist.id, dealerId: dealer.id, active: true }).lean();
    ok(await api.patch(`${V}/partners/links/${link._id}`).set(org.auth).send({ active: false }));
    const closed = await api.post(`${V}/portal/messages/${c._id}`).set(R.auth).send({ text: 'Still there?' });
    expect(closed.status).toBe(409);
    expect(ok(await api.get(`${V}/portal/messages/${c._id}`).set(D.auth))).toMatchObject({ canWrite: false });
    expect(ok(await api.get(`${V}/portal/messages/contacts`).set(D.auth)).map((x) => x.name)).not.toContain('CV Dealer');
    expect((await start(R.auth, { to: { kind: 'partner', id: dist.id }, text: 'Hello?' })).status).toBe(403);

    ok(await api.patch(`${V}/partners/network/${dealer2.id}`).set(org.auth).send({ status: 'disabled' }));
    const sc = await start(org.auth, { to: { kind: 'partner', id: dealer2.id }, text: 'Hi' }, `${V}/conversations`);
    expect(sc.status).toBe(403);
  });

  it('an end customer with the shop that sold to them and with the service team', async () => {
    const cc = ok(await api.get(`${MY()}/messages/contacts`).set(asha));
    expect(cc).toEqual([
      expect.objectContaining({ kind: 'company', name: expect.stringMatching(/service team$/) }),
      expect.objectContaining({ kind: 'partner', id: dealer.id, name: 'CV Dealer' }),
    ]);
    expect((await api.post(`${MY()}/messages`).set(asha).send({ to: { kind: 'partner', id: dealer2.id }, text: 'Hi' })).status).toBe(403);
    expect((await api.post(`${MY()}/messages`).set(asha).send({ to: { kind: 'partner', id: dist.id }, text: 'Hi' })).status).toBe(403);

    const shop = ok(await api.post(`${MY()}/messages`).set(asha).send({ to: { kind: 'partner', id: dealer.id }, text: 'Do you have the camera bag?' }), 201);
    expect(shop).toMatchObject({ kind: 'customer_dealer', with: { kind: 'dealer', name: 'CV Dealer' } });
    expect(await Notification.exists({ tenantId, userId: R.id, type: 'portal.message', title: /^Message from Asha/ })).toBeTruthy();
    const rv = ok(await api.get(`${V}/portal/messages`).set(R.auth)).items.find((x) => x.id === shop.id);
    expect(rv).toMatchObject({ with: { kind: 'customer', name: 'Asha' }, unread: 1 });
    ok(await api.post(`${V}/portal/messages/${shop.id}`).set(R.auth).send({ text: 'Yes, come by.' }));
    expect(await CustomerNotice.exists({ tenantId, customerId: ashaId, title: 'Message from CV Dealer', link: `/messages/${shop.id}` })).toBeTruthy();
    expect(await unread(asha, `${MY()}/messages`)).toBe(1);
    const mine = ok(await api.get(`${MY()}/messages/${shop.id}`).set(asha));
    expect(mine.items.map((m) => [m.by, m.mine])).toEqual([['Asha', true], ['CV Dealer', false]]);
    expect(await unread(asha, `${MY()}/messages`)).toBe(0);
    // The company's staff do not read the customer's conversations with the shop.
    expect((await api.get(`${V}/conversations/${shop.id}`).set(org.auth)).status).toBe(404);

    // With the service team: read by services.view or warranty.view, not by a sales executive.
    const team = ok(await api.post(`${MY()}/messages`).set(asha).send({ to: { kind: 'company' }, text: 'Where is my repair?' }), 201);
    expect(team.with).toMatchObject({ kind: 'company', name: expect.stringMatching(/service team$/) });
    // No one replied yet: everyone who reads customers' conversations hears of it (services.view too).
    expect(await Notification.exists({ tenantId, userId: tech.id, type: 'conversation.message', link: `/messages?c=${team.id}` })).toBeTruthy();
    expect(await Notification.exists({ tenantId, userId: sales.id, link: `/messages?c=${team.id}` })).toBeFalsy();
    expect(ok(await api.get(`${V}/conversations?with=customers`).set(tech.auth)).items.map((x) => x.id)).toEqual([team.id]);
    expect((await api.get(`${V}/conversations/${team.id}`).set(sales.auth)).status).toBe(404);
    ok(await api.post(`${V}/conversations/${team.id}/messages`).set(tech.auth).send({ text: 'It is ready.' }));
    expect(await CustomerNotice.exists({ tenantId, customerId: ashaId, link: `/messages/${team.id}` })).toBeTruthy();
    // The staff side is found by the customer, never the other way about a stranger.
    expect(ok(await api.get(`${V}/conversations/contacts`).set(tech.auth)).map((x) => x.kind)).toEqual(['customer']);
    expect((await start(tech.auth, { to: { kind: 'customer', id: new mongoose.Types.ObjectId().toString() }, text: 'Hi' }, `${V}/conversations`)).status).toBe(403);
    // Someone else's conversations are not hers.
    const other = await Conversation.findOne({ tenantId, kind: 'company_partner' }).lean();
    expect((await api.get(`${MY()}/messages/${other._id}`).set(asha)).status).toBe(404);
  });

  it('a portal role without Messages has no Messages', async () => {
    const role = ok(await api.post(`${V}/portal/team/roles`).set(R.auth).send({ name: 'Stock only', permissions: ['stock.view'] }), 201);
    const add = ok(await api.post(`${V}/portal/team`).set(R.auth).send({ name: 'Stock Person', email: mail('stock'), roleId: role.id }), 201);
    const S = await accept(add.devInviteLink);
    expect((await api.get(`${V}/portal/messages`).set(S)).status).toBe(403);
    expect((await start(S, { to: { kind: 'company' }, text: 'Hi' })).status).toBe(403);
    const reader = ok(await api.post(`${V}/portal/team/roles`).set(R.auth).send({ name: 'Reads messages', permissions: ['messages.view'] }), 201);
    const add2 = ok(await api.post(`${V}/portal/team`).set(R.auth).send({ name: 'Reader Person', email: mail('reader'), roleId: reader.id }), 201);
    const M = await accept(add2.devInviteLink);
    expect(ok(await api.get(`${V}/portal/messages`).set(M)).items.length).toBeGreaterThan(0);
    expect((await start(M, { to: { kind: 'company' }, text: 'Hi' })).status).toBe(403);
  });
});

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { Lead } from '../src/models/index.js';
import { RetailSale, SerialUnit } from '../src/modules/partners/model.js';
import { WaMessage } from '../src/modules/whatsapp/model.js';
import { Contact, OutreachMessage, FollowUp } from '../src/modules/outreach/model.js';
import { reach } from '../src/modules/outreach/contacts.js';
import { render, usedFields, tokenFor } from '../src/modules/outreach/fields.js';
import { http } from '../src/modules/outreach/channels.js';
import { runOutreach, syncWhatsApp } from '../src/modules/outreach/campaigns.js';
import { runAutomations } from '../src/modules/outreach/followups.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

/**
 * Customer CRM (docs/CHANNEL_NETWORK_PLAN.md, phase C): one list of the company's customers and its
 * dealers' end customers; consent per channel and purpose; campaigns on SMS, email and WhatsApp
 * that send only through a set-up provider; the customer's page; follow-ups and their automations.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const PHONE_ID = '109876543219901';
const WABA = '200000000009901';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const accept = async (devInviteLink) => {
  const token = new URL(devInviteLink).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
const job = (org, fn, now = new Date()) => runWithTenant(org.user.tenantId, () => fn({ tenantId: org.user.tenantId, now, everyMs: 600_000 }));

// A stand-in SMTP server: the real one is never called.
let mails = [];
let original;
beforeEach(async () => {
  mails = [];
  const { factories } = await import('../src/modules/mail/transport.js');
  original = { ...factories };
  factories.smtp = async () => ({
    verify: async () => true,
    sendMail: async (mail) => { mails.push(mail); return { messageId: `<m${mails.length}@relay.test>`, accepted: [mail.to], rejected: [] }; },
    close() {},
  });
});
afterEach(async () => {
  const { factories } = await import('../src/modules/mail/transport.js');
  Object.assign(factories, original);
  vi.restoreAllMocks();
});

/** A stand-in SMS gateway: records each call; `answer` decides the reply. */
function gateway(answer = () => ({ status: 200, body: '{"type":"success","message":"queued"}' })) {
  const calls = [];
  vi.spyOn(http, 'fetch').mockImplementation(async (url, init = {}) => {
    calls.push({ url: new URL(url), init });
    const a = answer(calls.length);
    return new Response(a.body, { status: a.status });
  });
  return calls;
}

describe('customer CRM: the rules', () => {
  it('service messages go unless refused; promotional ones need a yes (or the Super Admin’s "send"); WhatsApp STOP stops all', () => {
    const c = { phone: '919840070001', email: 'a@example.com', prefs: { sms: { service: null, promo: null }, email: { promo: 'yes' }, whatsapp: { service: 'no' } } };
    expect(reach(c, 'sms', 'service')).toEqual({ to: '919840070001' });
    expect(reach(c, 'sms', 'promo')).toEqual({ skip: 'no_consent' });
    expect(reach(c, 'sms', 'promo', { promoDefault: 'send' })).toEqual({ to: '919840070001' });
    expect(reach(c, 'email', 'promo')).toEqual({ to: 'a@example.com' });
    expect(reach(c, 'whatsapp', 'service')).toEqual({ skip: 'said_no' });
    expect(reach({ ...c, prefs: {} }, 'whatsapp', 'service', { stopped: new Set(['919840070001']) })).toEqual({ skip: 'stopped' });
    expect(reach({ name: 'No phone' }, 'sms', 'service')).toEqual({ skip: 'no_address' });
  });

  it('fills {fields} and refuses a message whose field is empty for the person', () => {
    expect(usedFields('Hi {first_name}, your {product} ({serial}) {unknown}')).toEqual(['first_name', 'product', 'serial']);
    expect(render('Hi {first_name}, see {link}', { first_name: 'Ravi', link: 'https://x/c/1' })).toEqual({ text: 'Hi Ravi, see https://x/c/1' });
    expect(render('Your {product}', { product: '' })).toEqual({ missing: 'product' });
  });
});

describe('customer CRM: list, consent, campaigns, the customer page and follow-ups', () => {
  let org, tenantId, finance, branchAdmin, dist, dealer, ravi, D, R;
  const soon = new Date(Date.now() + 20 * DAY);

  beforeAll(async () => {
    org = await newOrg('Outreach');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    finance = await addMember(org, 'finance');
    const branch = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' }), 201);
    branchAdmin = await addMember(org, 'branch_admin', { branchId: branch.id });
    const customer = async (body) => ok(await api.post(`${V}/customers`).set(org.auth).send(body), 201);
    ravi = await customer({ name: 'Ravi Kumar', phone: '98400 70001', email: 'ravi@example.com', city: 'Chennai', state: 'Tamil Nadu' });
    await customer({ name: 'Anita Shah', email: 'anita@example.com', city: 'Pune', state: 'Maharashtra' });
    // The partners' own business records are customers too, but never in this list.
    const cd = await customer({ name: 'East Distributor', phone: '98400 70101', company: 'East Distributor' });
    const cr = await customer({ name: 'Mani Dealer', phone: '98400 70102', company: 'Mani Dealer' });
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cr.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 30 }), 201);
    const login = async (id, name) => {
      const add = ok(await api.post(`${V}/partners/network/${id}/logins`).set(org.auth).send({ name, email: `${name.replace(/\W+/g, '.').toLowerCase()}.${Date.now()}@example.com` }), 201);
      return { auth: await accept(add.devInviteLink) };
    };
    [D, R] = [await login(dist.id, 'Out Dist'), await login(dealer.id, 'Out Dealer')];
    // The dealer's retail sales: Ravi again (same phone, written differently), with a camera whose warranty ends soon; Meena, a cable.
    const productId = new mongoose.Types.ObjectId();
    const s1 = await RetailSale.create({ tenantId, number: 'RS-1', dealerId: dealer.id, date: new Date(Date.now() - 340 * DAY), customer: { name: 'Ravi K', phone: '+91 9840070001' }, lines: [{ productId, name: 'Dome camera 4MP', qty: 1, rate: 300000, serials: ['CAM-0001'] }] });
    await RetailSale.create({ tenantId, number: 'RS-2', dealerId: dealer.id, date: new Date(Date.now() - 5 * DAY), customer: { name: 'Meena Iyer', phone: '9840070002' }, lines: [{ productId, name: 'Cat6 cable', qty: 2, rate: 50000 }] });
    await SerialUnit.create({ tenantId, serial: 'CAM-0001', name: 'Dome camera 4MP', brand: 'Visiona', status: 'sold', ownerId: dealer.id, retailSaleId: s1._id, soldAt: s1.date, customer: { name: 'Ravi K', phone: '9840070001' }, warranty: { months: 12, startedAt: s1.date, endsAt: soon } });
  });

  it('one list across the company’s customers and the dealer’s, matched on the phone; the partners’ own records are left out', async () => {
    expect((await api.get(`${V}/outreach/contacts`).set(branchAdmin.auth)).status).toBe(403);
    expect((await api.get(`${V}/outreach/contacts`).set(R.auth)).status).toBe(403);
    expect((await api.get(`${V}/outreach/contacts`).set(D.auth)).status).toBe(403);
    ok(await api.post(`${V}/outreach/contacts/refresh`).set(org.auth));
    const all = (await api.get(`${V}/outreach/contacts`).set(org.auth)).body;
    expect(all.data.map((c) => c.name).sort()).toEqual(['Anita Shah', 'Meena Iyer', 'Ravi Kumar']);
    const r = all.data.find((c) => c.name === 'Ravi Kumar');
    expect(r).toMatchObject({ phone: '919840070001', email: 'ravi@example.com', customerId: ravi.id, warranty: 'ending', product: { name: 'Dome camera 4MP', serial: 'CAM-0001' } });
    expect(r.sources.sort()).toEqual(['customer', 'retail']);
    expect(r.dealers).toEqual([{ id: dealer.id, name: 'Mani Dealer', distributor: { id: dist.id, name: 'East Distributor' } }]);
    const names = async (qs) => (await api.get(`${V}/outreach/contacts?${qs}`).set(org.auth)).body.data.map((c) => c.name).sort();
    expect(await names(`distributorId=${dist.id}`)).toEqual(['Meena Iyer', 'Ravi Kumar']);
    expect(await names('warranty=ending')).toEqual(['Ravi Kumar']);
    expect(await names('warranty=none')).toEqual(['Anita Shah', 'Meena Iyer']);
    expect(await names('brand=visiona')).toEqual(['Ravi Kumar']);
    expect(await names('state=maharashtra')).toEqual(['Anita Shah']);
    expect(await names('source=retail')).toEqual(['Meena Iyer', 'Ravi Kumar']);
    // A saved group, then staff set the type and district; a rebuild keeps them.
    const g = ok(await api.post(`${V}/outreach/groups`).set(org.auth).send({ name: 'East dealer customers', filters: { distributorId: dist.id } }), 201);
    expect((await api.get(`${V}/outreach/groups`).set(org.auth)).body.data.find((x) => x.id === g.id).people).toBe(2);
    ok(await api.patch(`${V}/outreach/contacts/${r.id}`).set(org.auth).send({ kind: 'residential', district: 'Chennai' }));
    ok(await api.post(`${V}/outreach/contacts/refresh`).set(org.auth));
    const again = ok(await api.get(`${V}/outreach/contacts/${r.id}`).set(org.auth));
    expect(again).toMatchObject({ kind: 'residential', district: 'Chennai', productList: [expect.objectContaining({ serial: 'CAM-0001', brand: 'Visiona', dealer: 'Mani Dealer' })] });
  });

  it('consent: recorded with how it was given, for one or many; nobody but the Super Admin changes the rule', async () => {
    const list = (await api.get(`${V}/outreach/contacts`).set(org.auth)).body.data;
    const r = list.find((c) => c.name === 'Ravi Kumar');
    expect((await api.post(`${V}/outreach/contacts/consent`).set(org.auth).send({ channels: ['sms', 'email'], purposes: ['promo'], value: 'yes', audience: { contactIds: [r.id] } })).status).toBe(422);
    expect(ok(await api.post(`${V}/outreach/contacts/consent`).set(org.auth).send({ channels: ['sms', 'email', 'whatsapp'], purposes: ['promo'], value: 'yes', how: 'Signed at purchase', audience: { contactIds: [r.id] } }))).toMatchObject({ people: 1 });
    const c = ok(await api.get(`${V}/outreach/contacts/${r.id}`).set(org.auth));
    expect(c.prefs).toMatchObject({ sms: { promo: 'yes' }, email: { promo: 'yes' }, whatsapp: { promo: 'yes' } });
    expect(c.consentLog[0]).toMatchObject({ value: 'yes', source: 'staff', how: 'Signed at purchase' });
    expect((await api.put(`${V}/outreach/settings`).set(finance.auth).send({ promoDefault: 'send' })).status).toBe(403);
    ok(await api.post(`${V}/outreach/contacts/refresh`).set(org.auth));
    expect((await Contact.findOne({ tenantId, name: 'Ravi Kumar' }).lean()).prefs.sms.promo).toBe('yes');
  });

  it('a campaign sends only on channels that are set up, to people who agreed; SMS through the company’s gateway, email through its relay', async () => {
    const tpl = ok(await api.post(`${V}/outreach/templates`).set(org.auth).send({
      name: 'Diwali offer', category: 'festival',
      sms: { text: 'Hi {first_name}, Diwali offers at {company}. Details: {link}', dltTemplateId: '1107160000000000001' },
      email: { subject: 'Diwali offers for you, {first_name}', body: 'Dear {name},\n\nOur Diwali offers are here. See {link}' },
    }), 201);
    expect(tpl).toMatchObject({ purpose: 'promo', channels: ['sms', 'email'] });
    const body = { templateId: tpl.id, channels: ['sms', 'email'], audience: { filters: {} } };
    // Nothing set up yet: the preview says so; the campaign is refused.
    const p0 = ok(await api.post(`${V}/outreach/campaigns/preview`).set(org.auth).send(body));
    expect(p0.channels.sms).toMatchObject({ ready: false, queued: 0, skipped: { not_ready: 3 } });
    expect((await api.post(`${V}/outreach/campaigns`).set(org.auth).send(body)).status).toBe(409);

    // The Super Admin sets the gateway (the key is kept secret) and the relay.
    expect((await api.put(`${V}/outreach/settings`).set(org.auth).send({ sms: { enabled: true, url: 'http://10.0.0.5/send', method: 'GET', params: [{ name: 'to', value: '{to}' }, { name: 'text', value: '{message}' }] } })).status).toBe(400);
    const saved = ok(await api.put(`${V}/outreach/settings`).set(org.auth).send({ sms: {
      enabled: true, url: 'https://api.sms-gateway.test/send', method: 'GET', senderId: 'MNGFLO', entityId: '1101000000000001', successText: 'success', apiKey: 'sms-secret-key',
      params: [{ name: 'authkey', value: '{api_key}' }, { name: 'mobiles', value: '{to}' }, { name: 'message', value: '{message}' }, { name: 'sender', value: '{sender}' }, { name: 'DLT_TE_ID', value: '{template_id}' }],
    } }));
    expect(saved.sms).toMatchObject({ apiKeySet: true });
    expect(JSON.stringify(saved)).not.toContain('sms-secret-key');
    expect((await api.get(`${V}/outreach/settings`).set(finance.auth)).status).toBe(403); // Finance has no Customer CRM access by default
    const { setSetting, setSecret } = await import('../src/services/settings.service.js');
    await setSetting({ tenantId }, 'mail.relay', { enabled: true, host: 'smtp-relay.example.com', port: 587, security: 'starttls', username: 'relay', fromEmail: 'crm@outreach.example', fromName: 'Outreach' });
    await setSecret({ tenantId }, 'mail.relay', { password: 'relay-pass' });

    // Only Ravi agreed; the others are left out and counted.
    const p1 = ok(await api.post(`${V}/outreach/campaigns/preview`).set(org.auth).send(body));
    expect(p1.channels.sms).toMatchObject({ ready: true, queued: 1, skipped: { no_consent: 1, no_address: 1 } });
    expect(p1.channels.email).toMatchObject({ ready: true, queued: 1, skipped: { no_consent: 1, no_address: 1 } });
    expect(p1.sample.find((s) => s.channel === 'sms').body).toMatch(/^Hi Ravi, Diwali offers at Outreach[ \d]*\. Details: http:\/\/localhost:5173\/c\/[a-f0-9]{24}\.[\w-]{22}$/);

    const calls = gateway();
    const camp = ok(await api.post(`${V}/outreach/campaigns`).set(org.auth).send({ ...body, name: 'Diwali 2026' }), 201);
    expect(camp).toMatchObject({ status: 'sending', people: 3, stats: { queued: 2, skipped: 4 } });
    await job(org, runOutreach);
    expect(calls).toHaveLength(1);
    expect(Object.fromEntries(calls[0].url.searchParams)).toMatchObject({ authkey: 'sms-secret-key', mobiles: '919840070001', sender: 'MNGFLO', DLT_TE_ID: '1107160000000000001', message: expect.stringMatching(/^Hi Ravi, Diwali offers/) });
    expect(calls[0].init.redirect).toBe('error');
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: 'ravi@example.com', subject: 'Diwali offers for you, Ravi', list: { unsubscribe: { url: expect.stringContaining('/c/') } } });
    expect(mails[0].text).toMatch(/To stop these emails: http/);
    const done = ok(await api.get(`${V}/outreach/campaigns/${camp.id}`).set(org.auth));
    expect(done.campaign).toMatchObject({ status: 'sent', stats: { sent: 2, failed: 0, delivered: 0 } });
    expect(done.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ channel: 'sms', reason: 'no_consent', n: 1 })]));

    // The gateway refuses: the message fails with its answer (the key never shows); nothing is called "sent".
    gateway(() => ({ status: 401, body: 'invalid authkey sms-secret-key' }));
    const c2 = ok(await api.post(`${V}/outreach/campaigns`).set(org.auth).send({ ...body, channels: ['sms'], name: 'Diwali retry' }), 201);
    await job(org, runOutreach);
    const failed = await OutreachMessage.findOne({ tenantId, campaignId: c2.id, status: 'failed' }).lean();
    expect(failed.error).toMatch(/answered 401: invalid authkey ••••/);

    // A month's limit: the campaign is refused before anything is queued.
    ok(await api.put(`${V}/outreach/settings`).set(org.auth).send({ smsMonthlyLimit: 1 }));
    const lim = await api.post(`${V}/outreach/campaigns`).set(org.auth).send({ ...body, channels: ['sms'] });
    expect(lim.status).toBe(409);
    expect(lim.body.error.code).toBe('MONTHLY_LIMIT');
    ok(await api.put(`${V}/outreach/settings`).set(org.auth).send({ smsMonthlyLimit: 1000, promoDefault: 'send' }));
    // "Everyone who has not said no": Meena gets promotional SMS now.
    expect(ok(await api.post(`${V}/outreach/campaigns/preview`).set(org.auth).send({ ...body, channels: ['sms'] })).channels.sms).toMatchObject({ queued: 2, skipped: { no_address: 1 } });
    ok(await api.put(`${V}/outreach/settings`).set(org.auth).send({ promoDefault: 'ask' }));
  });

  it('the customer’s page: a signed link per message; replying to an invitation, an enquiry that becomes a lead, stopping messages', async () => {
    const tpl = ok(await api.post(`${V}/outreach/templates`).set(org.auth).send({ name: 'Showroom launch', category: 'invitation', email: { subject: 'You are invited, {first_name}', body: 'Join us on {event_date} at {event_place}. Reply: {link}' } }), 201);
    const body = { templateId: tpl.id, channels: ['email'], audience: { filters: {} } };
    expect((await api.post(`${V}/outreach/campaigns`).set(org.auth).send(body)).status).toBe(400); // the event is needed
    const camp = ok(await api.post(`${V}/outreach/campaigns`).set(org.auth).send({ ...body, name: 'Launch', event: { date: new Date(Date.now() + 10 * DAY).toISOString(), place: 'Anna Nagar showroom' } }), 201);
    await job(org, runOutreach);
    expect(mails).toHaveLength(1);
    expect(mails[0].text).toMatch(/at Anna Nagar showroom/);
    const m = await OutreachMessage.findOne({ tenantId, campaignId: camp.id, status: 'sent' }).lean();
    const token = tokenFor(tenantId, m._id);
    expect(mails[0].text).toContain(`/c/${token}`);

    expect((await api.get(`${V}/public/c/${token.slice(0, -1)}x`)).status).toBe(404);
    expect((await api.get(`${V}/public/c/${new mongoose.Types.ObjectId()}.${token.split('.')[1]}`)).status).toBe(404);
    const page = ok(await api.get(`${V}/public/c/${token}`));
    expect(page).toMatchObject({ company: expect.stringMatching(/^Outreach/), name: 'Ravi', category: 'invitation', event: { place: 'Anna Nagar showroom' }, rsvp: { answer: null } });
    expect(JSON.stringify(page)).not.toContain('ravi@example.com');
    expect(page.prefs.find((p) => p.channel === 'email').to).toMatch(/^ra•+@example\.com$/);

    expect(ok(await api.post(`${V}/public/c/${token}/rsvp`).send({ answer: 'attending', guests: 3 })).rsvp).toEqual({ answer: 'attending', guests: 3 });
    ok(await api.post(`${V}/public/c/${token}/rsvp`).send({ answer: 'interested' })); // a second answer replaces the first
    ok(await api.post(`${V}/public/c/${token}/enquiry`).send({ text: 'Do you have a 2-camera kit?' }));
    const lead = await Lead.findOne({ tenantId, source: 'Campaign' }).lean();
    expect(lead).toMatchObject({ firstName: 'Ravi', lastName: 'Kumar', email: 'ravi@example.com', interest: 'Launch' });
    const stats = ok(await api.get(`${V}/outreach/campaigns/${camp.id}`).set(org.auth)).campaign;
    expect(stats.replies).toMatchObject({ attending: 0, interested: 1, enquiries: 1 });

    // Stopping promotional email: the next promotional campaign leaves Ravi out, service messages still go.
    const after = ok(await api.post(`${V}/public/c/${token}/stop`).send({ channel: 'email', scope: 'promo' }));
    expect(after.prefs.find((p) => p.channel === 'email')).toMatchObject({ promo: 'no', service: null });
    const p = ok(await api.post(`${V}/outreach/campaigns/preview`).set(org.auth).send({ ...body, event: { date: new Date(Date.now() + 10 * DAY).toISOString(), place: 'X' } }));
    expect(p.channels.email).toMatchObject({ queued: 0, skipped: { said_no: 1 } });
    const log = ok(await api.get(`${V}/outreach/contacts/${String(m.contactId)}`).set(org.auth)).consentLog[0];
    expect(log).toMatchObject({ channel: 'email', purpose: 'promo', value: 'no', source: 'page' });
  });

  it('WhatsApp: an approved template with its blanks filled per person; delivered and read only as Meta reports them', async () => {
    const graphCalls = [];
    let n = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
      const url = new URL(String(input));
      const b = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
      graphCalls.push({ path: url.pathname, body: b });
      let json = { error: { message: 'not mocked', code: 100 } };
      let status = 404;
      if (url.pathname.endsWith(`/${WABA}/message_templates`)) {
        json = { data: [{ id: '880001', name: 'service_due', language: 'en', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Hello {{1}}, your {{2}} (serial {{3}}) is due for service.', example: { body_text: [['Ravi', 'camera', 'CAM-1']] } }] }] };
        status = 200;
      } else if (init.method === 'POST' && url.pathname.endsWith('/messages')) {
        json = { messaging_product: 'whatsapp', messages: [{ id: `wamid.OUT${++n}` }] };
        status = 200;
      }
      return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
    });
    const num = ok(await api.post(`${V}/whatsapp/numbers`).set(org.auth).send({ label: 'Service', phoneNumberId: PHONE_ID, wabaId: WABA, displayNumber: '+91 98000 09901' }), 201);
    ok(await api.put(`${V}/whatsapp/settings`).set(org.auth).send({ accessToken: 'EAAG-test-token', appSecret: 'test-app-secret-value' }));
    ok(await api.post(`${V}/whatsapp/templates/sync`).set(org.auth).send({}));
    const settings = ok(await api.get(`${V}/outreach/settings`).set(org.auth));
    expect(settings.status.whatsapp).toEqual({ ready: true });
    const wt = settings.whatsapp.templates.find((t) => t.name === 'service_due');
    expect(wt.paramCount).toBe(3); // more than the two Birthday Automation allows
    expect((await api.post(`${V}/outreach/templates`).set(org.auth).send({ name: 'Bad', category: 'service_followup', whatsapp: { numberId: num.id, templateId: wt.id, fields: ['first_name'] } })).status).toBe(400);
    const tpl = ok(await api.post(`${V}/outreach/templates`).set(org.auth).send({ name: 'Service due', category: 'service_followup', whatsapp: { numberId: num.id, templateId: wt.id, fields: ['first_name', 'product', 'serial'] } }), 201);
    expect(tpl.purpose).toBe('service');
    const pre = ok(await api.post(`${V}/outreach/campaigns/preview`).set(org.auth).send({ templateId: tpl.id, channels: ['whatsapp'], audience: { filters: { source: 'retail' } } }));
    // Meena's cable has no serial: her message would have an empty blank, so it is left out.
    expect(pre.channels.whatsapp).toMatchObject({ queued: 1, skipped: { no_value: 1 } });
    expect(pre.sample[0].body).toBe('Hello Ravi, your Dome camera 4MP (serial CAM-0001) is due for service.');
    const camp = ok(await api.post(`${V}/outreach/campaigns`).set(org.auth).send({ templateId: tpl.id, channels: ['whatsapp'], audience: { filters: { source: 'retail' } } }), 201);
    await job(org, runOutreach);
    const sendCall = graphCalls.find((c) => c.path.endsWith('/messages'));
    expect(sendCall.body).toMatchObject({ to: '919840070001', type: 'template', template: { name: 'service_due', components: [{ type: 'body', parameters: [{ text: 'Ravi' }, { text: 'Dome camera 4MP' }, { text: 'CAM-0001' }] }] } });
    const m = await OutreachMessage.findOne({ tenantId, campaignId: camp.id, status: 'sent' }).lean();
    expect(m.delivery).toBeNull();
    await WaMessage.updateOne({ tenantId, _id: m.ref }, { $set: { status: 'read', deliveredAt: new Date(), readAt: new Date() } });
    await job(org, syncWhatsApp);
    expect((await OutreachMessage.findOne({ tenantId, _id: m._id }).lean()).delivery).toBe('read');
    expect(ok(await api.get(`${V}/outreach/campaigns/${camp.id}`).set(org.auth)).campaign.stats).toMatchObject({ sent: 1, delivered: 1, read: 1 });
    // Picked by hand: one person only.
    const meena = (await Contact.findOne({ tenantId, name: 'Meena Iyer' }).lean())._id;
    const one = ok(await api.post(`${V}/outreach/campaigns/preview`).set(org.auth).send({ templateId: tpl.id, channels: ['whatsapp'], audience: { contactIds: [String(meena)] } }));
    expect(one.people).toBe(1);
  });

  it('follow-ups: made by the automations once per unit; the person given one works it and sets the next', async () => {
    const tpl = ok(await api.post(`${V}/outreach/templates`).set(org.auth).send({ name: 'Warranty ending', category: 'warranty', sms: { text: 'Dear {first_name}, the warranty of your {product} ends on {warranty_end}. Call {company}.' } }), 201);
    const promo = (await api.get(`${V}/outreach/templates`).set(org.auth)).body.data.find((t) => t.name === 'Diwali offer');
    const rules = (warranty) => ({ installation: { enabled: false, days: 2 }, maintenance: { enabled: false, months: 6 }, feedback: { enabled: false, days: 1 }, warranty_end: { enabled: true, days: 30, assigneeId: branchAdmin.id, ...warranty } });
    expect((await api.put(`${V}/outreach/automations`).set(org.auth).send(rules({ templateId: promo.id, channels: ['sms'] }))).status).toBe(400); // promotional: not for automations
    expect((await api.put(`${V}/outreach/automations`).set(finance.auth).send(rules({}))).status).toBe(403);
    ok(await api.put(`${V}/outreach/automations`).set(org.auth).send(rules({ templateId: tpl.id, channels: ['sms'] })));

    const [a, b] = await Promise.all([job(org, runAutomations), job(org, runAutomations)]);
    expect(a.created + b.created).toBe(1);
    expect((await job(org, runAutomations)).created).toBe(0);
    const f = await FollowUp.findOne({ tenantId, kind: 'warranty_end' }).lean();
    expect(f).toMatchObject({ key: expect.stringMatching(/^warranty_end:CAM-0001:/), assigneeId: new mongoose.Types.ObjectId(branchAdmin.id), auto: true, about: { serial: 'CAM-0001' } });
    const calls = gateway();
    await job(org, runOutreach);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.searchParams.get('message')).toMatch(/^Dear Ravi, the warranty of your Dome camera 4MP ends on \d+ \w+ \d{4}\. Call Outreach[ \d]*\.$/);
    expect(await OutreachMessage.countDocuments({ tenantId, followUpId: f._id, status: 'sent' })).toBe(1);

    // The branch admin sees only the ones given to it, cannot add one by hand, and works this one.
    const mine = (await api.get(`${V}/outreach/followups?tab=due`).set(branchAdmin.auth)).body;
    expect(mine.data.map((x) => x.id)).toEqual([String(f._id)]);
    expect(mine.data[0].contact).toMatchObject({ name: 'Ravi Kumar', phone: '919840070001' });
    expect((await api.post(`${V}/outreach/followups`).set(branchAdmin.auth).send({ contactId: String(f.contactId), dueOn: '2027-01-15', title: 'Call again' })).status).toBe(403);
    const next = new Date(Date.now() + 7 * DAY).toISOString().slice(0, 10);
    const r = ok(await api.post(`${V}/outreach/followups/${f._id}/done`).set(branchAdmin.auth).send({ outcome: 'service_booked', note: 'Extended warranty offered', next: { dueOn: next, title: 'Check the extension was paid' } }));
    expect(r.followUp).toMatchObject({ status: 'done', outcome: 'service_booked', doneByName: expect.any(String) });
    expect(r.next).toMatchObject({ dueOn: next, kind: 'warranty_end', assignee: { id: branchAdmin.id }, previousId: String(f._id) });
    expect((await api.post(`${V}/outreach/followups/${f._id}/done`).set(branchAdmin.auth).send({ outcome: 'reached' })).status).toBe(409);
    expect((await api.get(`${V}/outreach/followups/${r.next.id}`).set(finance.auth)).status).toBe(403);
    // Moving it: the branch admin moves its own to another day, but cannot give it to someone else; the Super Admin can.
    const later = new Date(Date.now() + 14 * DAY).toISOString().slice(0, 10);
    expect(ok(await api.put(`${V}/outreach/followups/${r.next.id}`).set(branchAdmin.auth).send({ dueOn: later }))).toMatchObject({ dueOn: later, assignee: { id: branchAdmin.id } });
    expect((await api.put(`${V}/outreach/followups/${r.next.id}`).set(branchAdmin.auth).send({ assigneeId: org.user.id })).status).toBe(403);
    expect(ok(await api.put(`${V}/outreach/followups/${r.next.id}`).set(org.auth).send({ assigneeId: null })).assignee).toBeNull();
    expect((await api.get(`${V}/outreach/followups/${r.next.id}`).set(branchAdmin.auth)).status).toBe(404); // no longer the branch admin's
    expect((await api.put(`${V}/outreach/followups/${f._id}`).set(org.auth).send({ dueOn: later })).status).toBe(400); // closed

    const a2 = ok(await api.get(`${V}/outreach/analytics?range=month`).set(org.auth));
    expect(a2.byChannel.sms.sent).toBeGreaterThanOrEqual(2);
    expect(a2.byChannel.whatsapp).toMatchObject({ sent: 1, read: 1 });
    expect(a2.replies).toMatchObject({ rsvp: 1, enquiries: 1, unsubscribes: 1 });
    expect(ok(await api.get(`${V}/outreach/overview`).set(org.auth))).toMatchObject({ contacts: 3, followUps: { due: 0 } });
  });
});

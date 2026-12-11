import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const V = '/api/v1';
const today = localDate('Asia/Kolkata');
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const md = (ymd) => ymd.slice(5);
const bornToday = `1996-${md(today)}`; // 1996 is a leap year, so 29 February works too
const PHONE_ID = '109876543210001';
const WABA = '200000000000001';

async function job(org, hm, date = today) {
  const { runBirthdayAutomation } = await import('../src/modules/birthdays/jobs.js');
  const { runWithTenant } = await import('../src/utils/tenantContext.js');
  const tenantId = org.user.tenantId;
  return runWithTenant(tenantId, () => runBirthdayAutomation({ tenantId, now: new Date(`${date}T${hm}:00+05:30`) }));
}
const models = async () => ({
  ...(await import('../src/models/index.js')),
  ...(await import('../src/modules/birthdays/model.js')),
});

// A fake SMTP server (the real one is never called in tests) and the organisation relay.
let mails = [];
let original;
beforeEach(async () => {
  mails = [];
  const { factories } = await import('../src/modules/mail/transport.js');
  original = { ...factories };
  factories.smtp = async () => ({
    verify: async () => true,
    sendMail: async (mail) => {
      if (String(mail.to).includes('bounce@')) throw Object.assign(new Error('Message rejected'), { response: '550 5.1.1 Recipient address rejected' });
      mails.push(mail);
      return { messageId: `<m${mails.length}@relay.test>`, accepted: [mail.to], rejected: [] };
    },
    close() {},
  });
});
afterEach(async () => {
  const { factories } = await import('../src/modules/mail/transport.js');
  Object.assign(factories, original);
  vi.restoreAllMocks();
});
async function withRelay(org) {
  const { setSetting, setSecret } = await import('../src/services/settings.service.js');
  const ctx = { tenantId: org.user.tenantId };
  await setSetting(ctx, 'mail.relay', { enabled: true, host: 'smtp-relay.example.com', port: 587, security: 'starttls', username: 'relay-user', fromEmail: 'crm@demo.example', fromName: 'Demo Services' });
  await setSecret(ctx, 'mail.relay', { password: 'relay-pass' });
}

/** Mock Meta's Graph API; `send(body)` answers message sends. Every call is recorded. */
function graph(send) {
  const calls = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init = {}) => {
    const url = new URL(String(input));
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body;
    calls.push({ path: url.pathname, method: init.method || 'GET', body });
    let r = null;
    if (url.pathname.endsWith(`/${WABA}/message_templates`)) {
      r = { json: { data: [{ id: '777001', name: 'birthday_wish', language: 'en', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Dear {{1}}, happy birthday from all of us at {{2}}!', example: { body_text: [['Priya', 'Demo']] } }] }] } };
    } else if (init.method === 'POST' && url.pathname.endsWith('/messages')) r = send(body);
    r ||= { status: 404, json: { error: { message: `not mocked: ${url.pathname}`, code: 100 } } };
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status || 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}
let seq = 0;
const accept = () => ({ json: { messaging_product: 'whatsapp', messages: [{ id: `wamid.BDAY${++seq}` }] } });
const reject = () => ({ status: 400, json: { error: { message: 'Message undeliverable', code: 131026 } } });

/** A connected WhatsApp number with an approved two-blank template, chosen in the automation settings. */
async function withWhatsApp(org) {
  const n = await api.post(`${V}/whatsapp/numbers`).set(org.auth).send({ label: 'HR', phoneNumberId: PHONE_ID, wabaId: WABA, displayNumber: '+91 98000 00000' });
  expect(n.status).toBe(201);
  expect((await api.put(`${V}/whatsapp/settings`).set(org.auth).send({ accessToken: 'EAAG-test-token', appSecret: 'test-app-secret-value' })).status).toBe(200);
  graph(accept);
  expect((await api.post(`${V}/whatsapp/templates/sync`).set(org.auth).send({})).body.data.synced).toBe(1);
  vi.restoreAllMocks();
  const o = await api.get(`${V}/birthday-automation`).set(org.auth);
  const tpl = o.body.data.whatsapp.templates.find((t) => t.name === 'birthday_wish');
  expect(tpl).toBeTruthy();
  return { numberId: n.body.data.id, templateId: tpl.id };
}
const settings = (extra = {}) => ({
  enabled: true, time: '09:00', timezone: 'Asia/Kolkata', channels: { whatsapp: true, email: true },
  subject: 'Happy Birthday, {first_name}!', message: 'Dear {name},\n\nHappy birthday from {company}!', ...extra,
});

describe('birthday automation: the daily job', () => {
  it('wishes the person in the app, tells everyone else, and records honest failures when nothing is set up', async () => {
    const org = await newOrg('BdayNothing');
    const star = await addMember(org, 'technician', { dob: bornToday, phone: '98400 11111' });
    const other = await addMember(org, 'sales_executive', { dob: `1990-${md(addDays(today, 1))}` });
    const gone = await addMember(org, 'staff', { dob: bornToday });
    expect((await api.patch(`${V}/users/${gone.id}`).set(org.auth).send({ status: 'disabled' })).status).toBe(200);
    const spy = vi.spyOn(globalThis, 'fetch');

    expect(await job(org, '08:59')).toEqual({ wished: 0, sent: 0, failed: 0 });
    const [a, b] = await Promise.all([job(org, '09:00'), job(org, '09:00')]);
    expect(a.wished + b.wished).toBe(1);
    expect(await job(org, '12:00')).toEqual({ wished: 0, sent: 0, failed: 0 });

    const { Notification, User, BirthdayWish } = await models();
    const tenantId = org.user.tenantId;
    const name = (await User.findOne({ tenantId, _id: star.id })).name;
    const wish = await Notification.find({ tenantId, type: 'birthday.wish' });
    expect(wish.map((n) => String(n.userId))).toEqual([star.id]);
    expect(wish[0].title).toBe(`Happy birthday, ${name.split(/\s+/)[0]}!`);
    const heads = await Notification.find({ tenantId, type: 'birthday.today' });
    expect(heads.map((n) => String(n.userId)).sort()).toEqual([org.user.id, other.id].sort()); // not the person, not someone who left

    const rows = await BirthdayWish.find({ tenantId }).sort({ channel: 1 });
    expect(rows.map((r) => [r.channel, r.status])).toEqual([['email', 'failed'], ['whatsapp', 'failed']]);
    expect(rows[0].error).toMatch(/mail relay is not set up/);
    expect(rows[1].error).toMatch(/No WhatsApp number and template chosen/);
    expect(mails).toHaveLength(0);
    expect(spy).not.toHaveBeenCalled();

    const o = (await api.get(`${V}/birthday-automation`).set(org.auth)).body.data;
    expect(o.tiles).toMatchObject({ today: 1, upcoming: 1, sent: 0, failed: 2, samples: 0 });
    expect(o.todayList[0]).toMatchObject({ user: { id: star.id }, wished: true });
    expect(o.channels.email.ready).toBe(false);
    expect(o.channels.whatsapp.ready).toBe(false);
  });

  it('sends the email through the relay and WhatsApp through the approved template, at the chosen time', async () => {
    const org = await newOrg('BdaySend');
    await withRelay(org);
    const wa = await withWhatsApp(org);
    expect((await api.put(`${V}/birthday-automation/settings`).set(org.auth).send(settings({ time: '10:30', whatsapp: wa }))).status).toBe(200);
    const star = await addMember(org, 'sales_executive', { dob: bornToday, phone: '98400 22222' });
    const { User, BirthdayWish, Tenant } = await models();
    const tenantId = org.user.tenantId;
    const person = await User.findOne({ tenantId, _id: star.id });
    const company = (await Tenant.findById(tenantId)).name;
    const first = person.name.split(/\s+/)[0];

    const calls = graph(accept);
    expect(await job(org, '10:00')).toMatchObject({ wished: 0 }); // before the sending time
    expect(await job(org, '10:30')).toEqual({ wished: 1, sent: 2, failed: 0 });

    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: star.email, subject: `Happy Birthday, ${first}!`, text: `Dear ${person.name},\n\nHappy birthday from ${company}!` });
    expect(mails[0].from).toContain('crm@demo.example');
    expect(mails[0].html).toContain('Happy Birthday!');
    const sends = calls.filter((c) => c.path.endsWith('/messages'));
    expect(sends).toHaveLength(1);
    expect(sends[0].body).toMatchObject({ to: '919840022222', type: 'template', template: { name: 'birthday_wish', components: [{ type: 'body', parameters: [{ text: first }, { text: company }] }] } });

    const rows = await BirthdayWish.find({ tenantId }).sort({ channel: 1 });
    expect(rows.map((r) => [r.channel, r.status, r.to])).toEqual([['email', 'sent', star.email], ['whatsapp', 'sent', '98400 22222']]);
    expect(rows[1].preview).toBe(`Dear ${first}, happy birthday from all of us at ${company}!`);
    const o = (await api.get(`${V}/birthday-automation`).set(org.auth)).body.data;
    expect(o.tiles).toMatchObject({ today: 1, sent: 2, failed: 0 });
    expect(o.channels.email.ready).toBe(true);
    expect(o.channels.whatsapp.ready).toBe(true);
  });

  it('keeps what Meta or the mail server answered when it fails, and sends it again on request', async () => {
    const org = await newOrg('BdayRetry');
    await withRelay(org);
    const wa = await withWhatsApp(org);
    expect((await api.put(`${V}/birthday-automation/settings`).set(org.auth).send(settings({ whatsapp: wa }))).status).toBe(200);
    await addMember(org, 'technician', { dob: bornToday, phone: '98400 33333' });
    const { BirthdayWish } = await models();
    const tenantId = org.user.tenantId;

    graph(reject);
    expect(await job(org, '09:05')).toEqual({ wished: 1, sent: 1, failed: 1 });
    const failed = await BirthdayWish.findOne({ tenantId, channel: 'whatsapp' });
    expect(failed.status).toBe('failed');
    expect(failed.error).toMatch(/WhatsApp did not accept it: .*undeliverable/i);
    const list = await api.get(`${V}/birthday-automation/history?status=failed`).set(org.auth);
    expect(list.body.data.map((r) => r.id)).toEqual([String(failed._id)]);

    vi.restoreAllMocks();
    graph(accept);
    const again = await api.post(`${V}/birthday-automation/history/${failed._id}/retry`).set(org.auth);
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ status: 'sent', attempts: 2 });
    const sent = await BirthdayWish.findOne({ tenantId, channel: 'email' });
    expect((await api.post(`${V}/birthday-automation/history/${sent._id}/retry`).set(org.auth)).status).toBe(400); // already sent
    const sample = await BirthdayWish.create({ tenantId, userId: org.user.id, name: 'Sample', date: addDays(today, -40), channel: 'email', status: 'failed', error: 'x', sample: true });
    expect((await api.post(`${V}/birthday-automation/history/${sample._id}/retry`).set(org.auth)).status).toBe(400);
    const other = await newOrg('BdayRetryOther');
    expect((await api.post(`${V}/birthday-automation/history/${failed._id}/retry`).set(other.auth)).status).toBe(404);
  });

  it('sends nothing when switched off, and only the app wish when every channel is off', async () => {
    const org = await newOrg('BdayOff');
    await addMember(org, 'staff', { dob: bornToday, phone: '98400 44444' });
    expect((await api.put(`${V}/birthday-automation/settings`).set(org.auth).send(settings({ enabled: false }))).status).toBe(200);
    expect(await job(org, '09:30')).toEqual({ wished: 0, sent: 0, failed: 0 });
    expect((await api.put(`${V}/birthday-automation/settings`).set(org.auth).send(settings({ channels: { whatsapp: false, email: false } }))).status).toBe(200);
    expect(await job(org, '09:30')).toEqual({ wished: 1, sent: 0, failed: 0 });
    const { BirthdayWish, Notification } = await models();
    expect(await BirthdayWish.countDocuments({ tenantId: org.user.tenantId })).toBe(0);
    expect(await Notification.countDocuments({ tenantId: org.user.tenantId, type: 'birthday.wish' })).toBe(1);
  });

  it('keeps a 29 February birthday on 28 February outside leap years', async () => {
    const org = await newOrg('BdayLeap');
    await addMember(org, 'staff', { dob: '1996-02-29' });
    expect((await api.put(`${V}/birthday-automation/settings`).set(org.auth).send(settings({ channels: { whatsapp: false, email: false } }))).status).toBe(200);
    const { birthdayOn } = await import('../src/modules/holidays/service.js');
    expect(birthdayOn(2027, '1996-02-29')).toBe('2027-02-28');
    expect(birthdayOn(2028, '1996-02-29')).toBe('2028-02-29');
    expect(await job(org, '09:00', '2027-02-28')).toMatchObject({ wished: 1 });
    expect(await job(org, '09:00', '2028-02-28')).toMatchObject({ wished: 0 });
    expect(await job(org, '09:00', '2028-02-29')).toMatchObject({ wished: 1 });
  });
});

describe('birthday automation: settings and access', () => {
  it('is for the Super Admin by default and checks what it is given', async () => {
    const org = await newOrg('BdaySettings');
    const o = await api.get(`${V}/birthday-automation`).set(org.auth);
    expect(o.status).toBe(200);
    expect(o.body.data.settings).toMatchObject({ enabled: true, time: '09:00', timezone: 'Asia/Kolkata', channels: { whatsapp: true, email: true } });
    expect(o.body.data.settings.message).toContain('Wishing you a wonderful birthday filled with happiness, success and beautiful memories.');

    const branch = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' })).body.data.id;
    const admin = await addMember(org, 'branch_admin', { branchId: branch });
    const sales = await addMember(org, 'sales_admin', { branchId: branch });
    for (const who of [admin, sales]) {
      expect((await api.get(`${V}/birthday-automation`).set(who.auth)).status).toBe(403);
      expect((await api.put(`${V}/birthday-automation/settings`).set(who.auth).send(settings())).status).toBe(403);
      expect((await api.get(`${V}/birthday-automation/history`).set(who.auth)).status).toBe(403);
    }
    const put = (body) => api.put(`${V}/birthday-automation/settings`).set(org.auth).send(body);
    expect((await put(settings({ timezone: 'Mars/Olympus' }))).status).toBe(422);
    expect((await put(settings({ time: '9 am' }))).status).toBe(422);
    expect((await put(settings({ message: '' }))).status).toBe(422);
    expect((await put(settings({ whatsapp: { numberId: '0123456789abcdef01234567', templateId: null } }))).status).toBe(400);
    const saved = await put(settings({ time: '07:15', timezone: 'Asia/Dubai', channels: { whatsapp: false, email: true } }));
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ time: '07:15', timezone: 'Asia/Dubai', channels: { whatsapp: false, email: true } });
  });

  it('saves the date of birth with the member, shows it only to people who edit members', async () => {
    const org = await newOrg('BdayTeam');
    const branch = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'West' })).body.data.id;
    const admin = await addMember(org, 'branch_admin', { branchId: branch });
    const m = await addMember(org, 'technician', { dob: '1991-08-20', phone: '98400 55555', branchId: branch });
    const list = async (who) => (await api.get(`${V}/users`).set(who.auth)).body.data.find((u) => u.id === m.id);
    expect((await list(org)).dob).toBe('1991-08-20');
    expect((await list(admin)).dob).toBe('1991-08-20'); // Admin staff edit their branch's people

    expect((await api.patch(`${V}/users/${m.id}`).set(org.auth).send({ dob: addDays(today, 2) })).status).toBe(422);
    expect((await api.patch(`${V}/users/${m.id}`).set(org.auth).send({ dob: '1992-01-05' })).status).toBe(200);
    expect((await api.get(`${V}/birthdays/me`).set(m.auth)).body.data.dob).toBe('1992-01-05');
    expect((await api.patch(`${V}/users/${m.id}`).set(org.auth).send({ dob: '' })).status).toBe(200);
    expect((await list(org)).dob).toBeNull();
    expect((await api.post(`${V}/users`).set(org.auth).send({ name: 'Future Kid', email: `kid-${Date.now()}@example.com`, roleId: (await api.get(`${V}/roles`).set(org.auth)).body.data.roles.find((r) => r.key === 'staff').id, password: 'Passw0rd!', dob: addDays(today, 5) })).status).toBe(422);
  });
});

import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

useTestApp();

/**
 * Closing round, item A1: the phone (Firebase) shows a notification message on the lock screen in plain text, so a notice of the HR module
 * (every type that starts `hrms.`) reaches a phone with a generic title and a generic line, never the text that names a person, a case, an
 * amount or a document. The tag and the link stay. Every other notice is sent as it was (push-native.test.js holds that).
 */
const V = '/api/v1';
const TOKEN = (s) => `fcm-${s}:APA91b${'x'.repeat(140)}`;

describe('phone notifications of the HR module carry no private text', () => {
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const seen = [];
  let server;
  let env;
  let keep;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/token') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'google-access', expires_in: 3600 }));
        if (!/^\/v1\/projects\/[^/]+\/messages:send$/.test(req.url)) return res.writeHead(404).end('{}');
        seen.push(JSON.parse(body).message);
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: 'projects/x/messages/1' }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    env = (await import('../src/config/env.js')).default;
    keep = { account: env.FCM_SERVICE_ACCOUNT, base: process.env.FCM_API_BASE };
    process.env.FCM_API_BASE = base;
    const account = {
      type: 'service_account',
      project_id: 'mangoflo-test',
      client_email: 'push@mangoflo-test.iam.gserviceaccount.com',
      private_key: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      token_uri: `${base}/token`,
    };
    env.FCM_SERVICE_ACCOUNT = Buffer.from(JSON.stringify(account)).toString('base64');
  });

  afterAll(async () => {
    env.FCM_SERVICE_ACCOUNT = keep.account;
    if (keep.base === undefined) delete process.env.FCM_API_BASE;
    else process.env.FCM_API_BASE = keep.base;
    await new Promise((r) => server.close(r));
  });

  const waitFor = async (check) => {
    for (let i = 0; i < 150; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('timed out');
  };
  const sentTo = (token) => seen.filter((m) => m.token === token);

  it('sends a generic title and line for every HR area, keeping the tag and the link', async () => {
    const org = await newOrg('PhoneHr');
    const token = TOKEN('hr-areas');
    await api.post(`${V}/push/native`).set(org.auth).send({ token }).expect(201);
    const { notify } = await import('../src/services/notification.service.js');
    const secrets = ['Asha Verma', 'EXIT-0007', 'Rs. 48,250', 'Offer letter of Ravi Kumar'];
    // One real-looking notice for each area the module writes: its type, a title and a body that hold a name, a case, an amount or a document.
    const types = [
      'hrms.exit.new', 'hrms.exit.approved', 'hrms.exit.completed', 'hrms.exit.reminder',
      'hrms.settlement.approval', 'hrms.settlement.paid',
      'hrms.asset.return', 'hrms.asset.warranty',
      'hrms.document.ready',
      'hrms.grievance.new', 'hrms.grievance.reply', 'hrms.grievance.activity',
      'hrms.announcement', 'hrms.announcement.reminder', 'hrms.event.invite', 'hrms.event.reminder', 'hrms.event.cancel',
      'hrms.access.assign',
    ];
    for (const type of types) {
      await notify(org.user.tenantId, org.user.id, { type, title: `${secrets[0]} resigned (${secrets[1]})`, body: `${secrets[2]} for ${secrets[3]}`, link: `/hrms/somewhere?id=${type}` });
    }
    await waitFor(() => sentTo(token).length >= types.length);
    const mine = sentTo(token);
    expect(mine).toHaveLength(types.length);
    for (const type of types) {
      const m = mine.find((x) => x.data.tag === type);
      expect(m, type).toBeTruthy();
      expect(m.notification, type).toEqual({ title: 'HR update', body: 'Open MangoFlo to read it' });
      expect(m.data, type).toEqual({ link: `/hrms/somewhere?id=${type}`, tag: type });
    }
    // Not one byte of the private text is anywhere in what was sent to Firebase.
    const wire = JSON.stringify(mine);
    for (const s of secrets) expect(wire).not.toContain(s);
  });

  it('leaves every notice that is not the HR module as it was, and a tag that only looks like one', async () => {
    const org = await newOrg('PhoneOther');
    const token = TOKEN('other-areas');
    await api.post(`${V}/push/native`).set(org.auth).send({ token }).expect(201);
    const { notify } = await import('../src/services/notification.service.js');
    await notify(org.user.tenantId, org.user.id, { type: 'chat.message', title: 'Ravi', body: 'Is the AC service free?', link: '/chat' });
    await notify(org.user.tenantId, org.user.id, { type: 'hr.leave', title: 'Leave approved', body: 'Your leave on 3 March is approved', link: '/hr' });
    await notify(org.user.tenantId, org.user.id, { type: 'xhrms.exit.new', title: 'Not an HR notice', body: 'a body', link: '/x' });
    await waitFor(() => sentTo(token).length >= 3);
    const by = (tag) => sentTo(token).find((m) => m.data.tag === tag);
    expect(by('chat.message').notification).toEqual({ title: 'Ravi', body: 'Is the AC service free?' });
    expect(by('hr.leave').notification).toEqual({ title: 'Leave approved', body: 'Your leave on 3 March is approved' });
    expect(by('xhrms.exit.new').notification).toEqual({ title: 'Not an HR notice', body: 'a body' });
  });

  it('holds for a real flow: HR publishes an announcement, the employee\'s phone is told without its title or text', async () => {
    const org = await newOrg('PhoneFlow');
    await setOrgPlan(org, 'enterprise');
    const hr = await addMember(org, 'hr');
    const staff = await addMember(org, 'staff');
    const token = TOKEN('real-flow');
    await api.post(`${V}/push/native`).set(staff.auth).send({ token }).expect(201);
    const made = await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Secret bonus for Priya', body: 'Priya gets Rs. 90,000', category: 'company_news', publish: 'now' });
    expect(made.status).toBe(201);
    await waitFor(() => sentTo(token).length >= 1);
    const m = sentTo(token)[0];
    expect(m.notification).toEqual({ title: 'HR update', body: 'Open MangoFlo to read it' });
    expect(m.data.tag).toBe('hrms.announcement');
    expect(m.data.link).toContain('/hrms/updates?post=');
    expect(JSON.stringify(m)).not.toMatch(/Priya|90,000|bonus/i);
  });

  it('the bell inside the app still holds the whole text', async () => {
    const org = await newOrg('PhoneBell');
    const { notify } = await import('../src/services/notification.service.js');
    await notify(org.user.tenantId, org.user.id, { type: 'hrms.exit.new', title: 'A resignation was recorded', body: 'Asha Verma (EXIT-0007)', link: '/hrms/exits' });
    const list = await api.get(`${V}/notifications`).set(org.auth);
    expect(list.status).toBe(200);
    const row = (list.body.data.items || list.body.data).find((n) => n.type === 'hrms.exit.new');
    expect(row).toMatchObject({ title: 'A resignation was recorded', body: 'Asha Verma (EXIT-0007)' });
  });
});

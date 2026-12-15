import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestApp, api, newOrg } from './helpers.js';

useTestApp();

const TOKEN = (s) => `fcm-${s}:APA91b${'x'.repeat(140)}`;

describe('phone notifications (Android app) without Firebase', () => {
  it('says it is not set up and never pretends to register or send', async () => {
    const a = await newOrg('PhonePushOff');
    expect((await api.get('/api/v1/push/native').set(a.auth)).body.data).toEqual({ configured: false });
    // The web push answer keeps its shape.
    expect((await api.get('/api/v1/push/key').set(a.auth)).body.data).toEqual({ configured: false, publicKey: null });
    const reg = await api.post('/api/v1/push/native').set(a.auth).send({ token: TOKEN('off') });
    expect(reg.status).toBe(200);
    expect(reg.body.data).toEqual({ registered: false, reason: 'Phone notifications are not configured on the server' });
    const { PushDevice } = await import('../src/modules/push/index.js');
    expect(await PushDevice.countDocuments({ token: TOKEN('off') }).setOptions({ crossTenant: true })).toBe(0);
    expect((await api.post('/api/v1/push/test').set(a.auth)).body.data).toEqual({ sent: 0, configured: false });
    expect((await api.get('/api/v1/push/native')).status).toBe(401);
  });
});

describe('phone notifications (Android app) with Firebase', () => {
  const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const seen = { tokenCalls: 0, assertions: [], messages: [] };
  const gone = new Set();
  let server;
  let base;
  let env;
  let keep;

  beforeAll(async () => {
    // Stand-ins for Google's token endpoint and FCM.
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/token') {
          seen.tokenCalls++;
          seen.assertions.push(new URLSearchParams(body).get('assertion'));
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'google-access', expires_in: 3600 }));
          return;
        }
        const m = /^\/v1\/projects\/([^/]+)\/messages:send$/.exec(req.url);
        if (!m || req.headers.authorization !== 'Bearer google-access') return res.writeHead(401).end('{}');
        const msg = JSON.parse(body).message;
        seen.messages.push({ project: m[1], ...msg });
        if (gone.has(msg.token)) {
          res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: `projects/${m[1]}/messages/1` }));
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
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
    // Base64 of the key file, as it is easiest to paste into Render.
    env.FCM_SERVICE_ACCOUNT = Buffer.from(JSON.stringify(account)).toString('base64');
  });

  afterAll(async () => {
    env.FCM_SERVICE_ACCOUNT = keep.account;
    if (keep.base === undefined) delete process.env.FCM_API_BASE;
    else process.env.FCM_API_BASE = keep.base;
    await new Promise((r) => server.close(r));
  });

  const waitFor = async (check) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('timed out');
  };

  it('registers a phone, moves its token to whoever signs in next, and sends bell notifications to it', async () => {
    const a = await newOrg('PhonePushA');
    const b = await newOrg('PhonePushB');
    expect((await api.get('/api/v1/push/native').set(a.auth)).body.data).toEqual({ configured: true });
    const t = TOKEN('move');
    expect((await api.post('/api/v1/push/native').set(a.auth).send({ token: t, appVersion: '1.0.0' })).status).toBe(201);
    // The same phone, now signed in by someone in another organization.
    expect((await api.post('/api/v1/push/native').set(b.auth).send({ token: t })).status).toBe(201);
    const { PushDevice } = await import('../src/modules/push/index.js');
    const rows = await PushDevice.find({ token: t }).setOptions({ crossTenant: true });
    expect(rows).toHaveLength(1);
    expect(String(rows[0].userId)).toBe(b.user.id);

    const { notify } = await import('../src/services/notification.service.js');
    const before = seen.messages.length;
    await notify(b.user.tenantId, b.user.id, { type: 'whatsapp.message', title: 'WhatsApp from Ravi', body: 'Is the AC service free?', link: '/whatsapp?t=abc' });
    await waitFor(() => seen.messages.length > before);
    const msg = seen.messages.at(-1);
    expect(msg).toMatchObject({
      project: 'mangoflo-test',
      token: t,
      notification: { title: 'WhatsApp from Ravi', body: 'Is the AC service free?' },
      data: { link: '/whatsapp?t=abc', tag: 'whatsapp.message' },
      android: { priority: 'high', notification: { channel_id: 'mangoflo_alerts' } },
    });
    // Nothing for the person who used the phone before.
    await notify(a.user.tenantId, a.user.id, { type: 'chat.message', title: 'For A only' });
    await new Promise((r) => setTimeout(r, 150));
    expect(seen.messages.some((m) => m.notification.title === 'For A only')).toBe(false);
    await waitFor(async () => (await PushDevice.findOne({ token: t }).setOptions({ crossTenant: true }))?.lastSuccessAt);
  });

  it('signs in to Google with a JWT signed by the service account, and reuses the access token', async () => {
    expect(seen.tokenCalls).toBe(1);
    const [head, claims, sig] = seen.assertions[0].split('.');
    expect(JSON.parse(Buffer.from(head, 'base64url'))).toEqual({ alg: 'RS256', typ: 'JWT' });
    const c = JSON.parse(Buffer.from(claims, 'base64url'));
    expect(c).toMatchObject({ iss: 'push@mangoflo-test.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: `${base}/token` });
    expect(c.exp - c.iat).toBe(3600);
    expect(crypto.verify('RSA-SHA256', Buffer.from(`${head}.${claims}`), keys.publicKey, Buffer.from(sig, 'base64url'))).toBe(true);
  });

  it('forgets phones Firebase no longer knows, unregisters on sign-out, and checks tokens', async () => {
    const a = await newOrg('PhonePushGone');
    const { PushDevice } = await import('../src/modules/push/index.js');
    const old = TOKEN('gone');
    const kept = TOKEN('kept');
    gone.add(old);
    await api.post('/api/v1/push/native').set(a.auth).send({ token: old }).expect(201);
    await api.post('/api/v1/push/native').set(a.auth).send({ token: kept }).expect(201);
    const test = await api.post('/api/v1/push/test').set(a.auth);
    expect(test.body.data).toEqual({ sent: 1, configured: true });
    expect(await PushDevice.countDocuments({ token: old }).setOptions({ crossTenant: true })).toBe(0);
    expect(await PushDevice.countDocuments({ token: kept }).setOptions({ crossTenant: true })).toBe(1);

    // Someone else cannot remove this person's phone.
    const other = await newOrg('PhonePushOther');
    await api.post('/api/v1/push/native/unregister').set(other.auth).send({ token: kept }).expect(204);
    expect(await PushDevice.countDocuments({ token: kept }).setOptions({ crossTenant: true })).toBe(1);
    await api.post('/api/v1/push/native/unregister').set(a.auth).send({ token: kept }).expect(204);
    expect(await PushDevice.countDocuments({ token: kept }).setOptions({ crossTenant: true })).toBe(0);

    for (const token of ['short', 'has spaces in it but is long enough', `${'x'.repeat(4097)}`]) {
      expect((await api.post('/api/v1/push/native').set(a.auth).send({ token })).status).toBe(422);
    }
    expect((await api.post('/api/v1/push/native').set(a.auth).send({ token: TOKEN('ios'), platform: 'ios' })).status).toBe(422);
  });

  it('keeps phone tokens out of backups', async () => {
    const { backupModels } = await import('../src/modules/backup/service.js');
    expect(backupModels().map((m) => m.modelName)).not.toContain('PushDevice');
  });
});

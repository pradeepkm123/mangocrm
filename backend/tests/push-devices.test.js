import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useTestApp, api, app, newOrg, addMember, setOrgPlan } from './helpers.js';
import env from '../src/config/env.js';
import { PushDevice, PushSubscription } from '../src/modules/push/index.js';
import { notify } from '../src/services/notification.service.js';
import { initSocket } from '../src/realtime/socket.js';

/**
 * A browser or a phone belongs to one login at a time (docs/modules/notifications.md, "Shared devices"). The push service itself
 * (web-push) is stood in for: what matters here is which login's devices a notice is sent to, and which logins keep a device.
 */
const { sent } = vi.hoisted(() => ({ sent: [] }));
vi.mock('web-push', () => ({
  setVapidDetails: () => {},
  sendNotification: async (sub, body) => {
    sent.push({ endpoint: sub.endpoint, ...JSON.parse(body) });
    return { statusCode: 201 };
  },
}));

useTestApp();

const V = '/api/v1';
const X = { crossTenant: true };
const KEYS = { p256dh: 'p'.repeat(24), auth: 'a'.repeat(16) };
const settle = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const until = async (check, what = 'condition') => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await settle(30);
  }
  throw new Error(`timed out waiting for ${what}`);
};
const subscribe = (who, endpoint) => api.post(`${V}/push/subscribe`).set(who.auth).send({ endpoint, keys: KEYS });
const holders = async (endpoint) => (await PushSubscription.find({ endpoint }).setOptions(X).lean()).map((r) => String(r.userId));
const token = (s) => `fcm-${s}:APA91b${'x'.repeat(140)}`;

describe('browsers: one endpoint belongs to one login at a time', () => {
  let org, tenantId, sales, finance;
  let keep;

  beforeAll(async () => {
    keep = { pub: env.VAPID_PUBLIC_KEY, priv: env.VAPID_PRIVATE_KEY };
    // Push is "set up" for these tests; the push service is the stand-in above.
    env.VAPID_PUBLIC_KEY = 'BTestPublicKeyOnlyForTheTestStandIn';
    env.VAPID_PRIVATE_KEY = 'TestPrivateKeyOnlyForTheTestStandIn';
    org = await newOrg('PushDevices');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    sales = await addMember(org, 'sales_executive');
    finance = await addMember(org, 'finance');
  });
  afterAll(() => {
    env.VAPID_PUBLIC_KEY = keep.pub;
    env.VAPID_PRIVATE_KEY = keep.priv;
  });

  it('hands a browser to whoever signs in on it last, and a notice then goes to that login only', async () => {
    const E = 'https://push.example.com/send/shared-browser';
    expect((await subscribe(sales, E)).status).toBe(201);
    expect(await holders(E)).toEqual([sales.id]);
    // Sales receives a notice on it.
    await notify(tenantId, sales.id, { type: 'lead.assigned', title: 'For Sales 1', link: '/leads' });
    await until(() => sent.some((s) => s.title === 'For Sales 1'), 'the first push');
    expect(sent.find((s) => s.title === 'For Sales 1').endpoint).toBe(E);
    // Finance signs in on the same browser: the endpoint moves, it is not copied.
    expect((await subscribe(finance, E)).status).toBe(201);
    expect(await holders(E)).toEqual([finance.id]);
    sent.length = 0;
    await notify(tenantId, sales.id, { type: 'lead.assigned', title: 'For Sales 2', link: '/leads' });
    await notify(tenantId, finance.id, { type: 'billing.credit_decision', title: 'For Finance 1', link: '/billing' });
    await until(() => sent.some((s) => s.title === 'For Finance 1'), 'the finance push');
    await settle();
    // Nothing of sales reaches the browser any more; finance's does.
    expect(sent.filter((s) => s.title === 'For Sales 2')).toEqual([]);
    expect(sent.filter((s) => s.title === 'For Finance 1').map((s) => s.endpoint)).toEqual([E]);
  });

  it('sends a notice to the browsers of its own login and to no one else\'s', async () => {
    const mine = 'https://push.example.com/send/sales-laptop';
    const theirs = 'https://push.example.com/send/finance-desktop';
    await subscribe(sales, mine);
    await subscribe(finance, theirs);
    sent.length = 0;
    await notify(tenantId, sales.id, { type: 'lead.assigned', title: 'Only for sales', link: '/leads' });
    await until(() => sent.some((s) => s.title === 'Only for sales'), 'the push');
    await settle();
    expect(sent.filter((s) => s.title === 'Only for sales').map((s) => s.endpoint)).toEqual([mine]);
  });

  it('lets only the login that holds a browser take it off (sign-out), and the others leave it alone', async () => {
    const E = 'https://push.example.com/send/unsubscribe-rules';
    await subscribe(finance, E);
    // Sales cannot remove finance's browser by naming its endpoint.
    expect((await api.post(`${V}/push/unsubscribe`).set(sales.auth).send({ endpoint: E })).status).toBe(204);
    expect(await holders(E)).toEqual([finance.id]);
    expect((await api.post(`${V}/push/unsubscribe`).set(finance.auth).send({ endpoint: E })).status).toBe(204);
    expect(await holders(E)).toEqual([]);
    // Nothing is stored for a login that is not signed in.
    expect((await api.post(`${V}/push/subscribe`).send({ endpoint: E, keys: KEYS })).status).toBe(401);
    expect((await api.post(`${V}/push/unsubscribe`).send({ endpoint: E })).status).toBe(401);
  });

  it('keeps no browser when push is not set up on the server', async () => {
    const off = env.VAPID_PUBLIC_KEY;
    env.VAPID_PUBLIC_KEY = '';
    const E = 'https://push.example.com/send/not-configured';
    const r = await subscribe(sales, E);
    expect(r.body.data).toEqual({ subscribed: false, reason: 'Push notifications are not configured on the server' });
    expect(await holders(E)).toEqual([]);
    env.VAPID_PUBLIC_KEY = off;
  });
});

describe('signing out everywhere, and a new password, end the devices of that login', () => {
  let org, tenantId, sales, finance, server, io, port;

  beforeAll(async () => {
    env.VAPID_PUBLIC_KEY ||= 'BTestPublicKeyOnlyForTheTestStandIn';
    env.VAPID_PRIVATE_KEY ||= 'TestPrivateKeyOnlyForTheTestStandIn';
    server = http.createServer(app);
    io = initSocket(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    org = await newOrg('PushEnded');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    sales = await addMember(org, 'sales_executive');
    finance = await addMember(org, 'finance');
  });
  afterAll(async () => { await io?.close(); });

  const giveDevices = async (who, tag) => {
    await PushSubscription.create({ tenantId, userId: who.id, endpoint: `https://push.example.com/send/${tag}-${Date.now()}`, keys: KEYS });
    await PushDevice.create({ tenantId, userId: who.id, token: token(tag + Date.now()) });
  };
  const devices = async (who) => ({
    browsers: await PushSubscription.countDocuments({ tenantId, userId: who.id }).setOptions(X),
    phones: await PushDevice.countDocuments({ tenantId, userId: who.id }).setOptions(X),
  });

  it('"sign out everywhere" forgets every browser and phone of that login, and only that login', async () => {
    await giveDevices(sales, 'out-all');
    await giveDevices(finance, 'out-all');
    expect(await devices(sales)).toEqual({ browsers: 1, phones: 1 });
    expect((await api.post(`${V}/auth/logout-all`).set(sales.auth)).status).toBe(200);
    await until(async () => (await devices(sales)).browsers === 0 && (await devices(sales)).phones === 0, 'the devices to be forgotten');
    expect(await devices(finance)).toEqual({ browsers: 1, phones: 1 });
  });

  it('a password reset by the Super Admin forgets the devices of that login only', async () => {
    await giveDevices(sales, 'admin-reset');
    await giveDevices(finance, 'admin-reset');
    expect((await api.post(`${V}/users/${sales.id}/reset-password`).set(org.auth)).status).toBe(200);
    await until(async () => (await devices(sales)).browsers === 0 && (await devices(sales)).phones === 0, 'the devices to be forgotten');
    expect((await devices(finance)).browsers).toBeGreaterThan(0);
  });

  it('a password reset by the emailed link forgets the devices and closes the open connection', async () => {
    await giveDevices({ id: org.user.id }, 'link-reset');
    // An open live connection of the same login.
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
    let closed = false;
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('socket did not connect')), 8000);
      ws.onmessage = (m) => {
        const d = String(m.data);
        if (d[0] === '0') ws.send(`40${JSON.stringify({ token: org.token })}`);
        else if (d === '2') ws.send('3');
        else if (d.startsWith('40')) { clearTimeout(timer); resolve(); }
        else if (d.startsWith('44')) { clearTimeout(timer); reject(new Error(`refused ${d}`)); }
      };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('socket error')); };
    });
    ws.onclose = () => { closed = true; };
    await ready;
    expect(closed).toBe(false);
    const forgot = await api.post(`${V}/auth/forgot-password`).send({ email: org.email });
    const rt = new URL(forgot.body.data.devResetLink).searchParams.get('token');
    expect((await api.post(`${V}/auth/reset-password`).send({ token: rt, password: 'N3wPassword!' })).status).toBe(200);
    await until(() => closed, 'the live connection to be closed');
    await until(async () => (await devices({ id: org.user.id })).browsers === 0 && (await devices({ id: org.user.id })).phones === 0, 'the devices to be forgotten');
  });
});

describe('a partner portal login has no browser and no phone', () => {
  let org, tenantId, vendor, sales;

  beforeAll(async () => {
    env.VAPID_PUBLIC_KEY ||= 'BTestPublicKeyOnlyForTheTestStandIn';
    env.VAPID_PRIVATE_KEY ||= 'TestPrivateKeyOnlyForTheTestStandIn';
    org = await newOrg('PushPortal');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    sales = await addMember(org, 'sales_executive');
    const v = await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Push Vendor', phone: '9840066001' });
    const add = await api.post(`${V}/partners/vendor/${v.body.data.id}/logins`).set(org.auth).send({ name: 'Push Vendor Login', email: `pushvendor.${Date.now()}@example.com` });
    expect(add.status).toBe(201);
    const accepted = await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.body.data.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' });
    expect(accepted.status).toBe(200);
    vendor = { id: String(add.body.data.login.id), auth: { Authorization: `Bearer ${accepted.body.data.accessToken}` } };
  });

  // The app relies on this: it never hands a browser or a phone to a portal login, and lets go of what the login before left
  // (lib/pwa.ts syncWebPush, lib/native.ts syncNativePush) instead of asking the server, which would refuse.
  it('refuses every push route, and stores nothing for it', async () => {
    const E = 'https://push.example.com/send/portal-login';
    const calls = [
      ['get', '/push/key'],
      ['post', '/push/subscribe', { endpoint: E, keys: KEYS }],
      ['post', '/push/unsubscribe', { endpoint: E }],
      ['get', '/push/native'],
      ['post', '/push/native', { token: token('portal') }],
      ['post', '/push/native/unregister', { token: token('portal') }],
      ['post', '/push/test', {}],
    ];
    for (const [method, path, body] of calls) {
      const r = await api[method](`${V}${path}`).set(vendor.auth).send(body);
      expect(r.status, `${method.toUpperCase()} ${path}`).toBe(403);
    }
    expect(await holders(E)).toEqual([]);
    expect(await PushDevice.countDocuments({ tenantId, userId: vendor.id }).setOptions(X)).toBe(0);
  });

  it('cannot take a browser a staff login holds, and its own notices stay in its bell and go to no device', async () => {
    // A staff login holds a browser; the portal login signs in on it and cannot take it (the app then lets that subscription go by itself).
    const E = 'https://push.example.com/send/left-behind';
    expect((await subscribe(sales, E)).status).toBe(201);
    expect(await holders(E)).toEqual([sales.id]);
    expect((await api.post(`${V}/push/subscribe`).set(vendor.auth).send({ endpoint: E, keys: KEYS })).status).toBe(403);
    expect(await holders(E), 'the refused request moved nothing').toEqual([sales.id]);
    // The portal login's own bell is its own: a notice for it is stored and shown there, and nothing of it is sent to a device.
    sent.length = 0;
    await notify(tenantId, vendor.id, { type: 'portal.message', title: 'For the vendor', body: 'Hello', link: '/portal/messages' });
    await settle(400);
    expect(sent.filter((x) => x.title === 'For the vendor')).toEqual([]);
    const bell = await api.get(`${V}/notifications`).set(vendor.auth);
    expect(bell.status).toBe(200);
    expect(bell.body.data.items.map((i) => i.title)).toContain('For the vendor');
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import router from '../src/routes/index.js';

useTestApp();

/**
 * Every answer under /portal is a partner's own money, orders, stock and people: `Cache-Control: private, no-store`, so that a shared
 * computer keeps none of it in the browser's cache after sign-out (JSON with no Cache-Control carries an ETag, which a browser keeps on
 * disk, and a later `fetch(..., { cache: 'only-if-cached' })` reads it with no sign-in at all). ONE mount, ahead of every module's /portal
 * route, so a new portal route cannot forget it. Staff routes are not changed. All names and numbers here are made up.
 */
const V = '/api/v1';
const NO_STORE = 'private, no-store';
const NOBODY = '507f1f77bcf86cd799439011';
const DAY = 864e5;
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

let n = 0;
async function login(org, path, name) {
  n += 1;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email: `cache.${Date.now()}.${n}@example.com` }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { Authorization: `Bearer ${acc.accessToken}` };
}

let org, vendor, dist, vendorAuth, distAuth, bill;

beforeAll(async () => {
  org = await newOrg('Portal cache');
  await setOrgPlan(org, 'enterprise');
  vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme Traders', phone: '9840078001', creditDays: 30 }), 201);
  vendorAuth = await login(org, `vendor/${vendor.id}`, 'Owner at Acme');
  const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Eastern Distributors', phone: '9840078005', company: 'Eastern Distributors' }), 201);
  dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
  distAuth = await login(org, `network/${dist.id}`, 'Person at Eastern');
  bill = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, date: new Date().toISOString(), dueDate: new Date(Date.now() + 20 * DAY).toISOString(), items: [{ name: 'Lot', qty: 1, unitPrice: 500, gstRate: 0 }] }), 201);
});

describe('no portal answer is kept by the browser', () => {
  const paths = [
    '/portal/me', '/portal/team', '/portal/vendor/dashboard', '/portal/vendor/summary', '/portal/vendor/profile', '/portal/vendor/credit', '/portal/vendor/bills',
    '/portal/vendor/payments', '/portal/vendor/orders', '/portal/vendor/stock', '/portal/vendor/claims', '/portal/vendor/sales-through', '/portal/vendor/quotes',
    // A route of a module that loads before the partners module (alphabetically): the mount is ahead of them all.
    '/portal/messages/unread',
  ];

  it.each(paths)('%s', async (path) => {
    const r = await api.get(`${V}${path}`).set(vendorAuth);
    expect(r.status, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
    expect(r.headers['cache-control']).toBe(NO_STORE);
  });

  it('the pages of a distributor carry it too', async () => {
    for (const path of ['/portal/me', '/portal/trade/summary']) {
      const r = await api.get(`${V}${path}`).set(distAuth);
      expect(r.status, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
      expect(r.headers['cache-control'], path).toBe(NO_STORE);
    }
  });

  it('a record by id, and its PDF, are never stored', async () => {
    for (const path of [`/portal/vendor/bills/${bill.id}`, `/portal/vendor/bills/${bill.id}/pdf`]) {
      const r = await api.get(`${V}${path}`).set(vendorAuth);
      expect(r.status, path).toBe(200);
      expect(r.headers['cache-control'], path).toBe(NO_STORE);
    }
  });

  it('a write, and a refusal, carry it too (403, 404, 401)', async () => {
    const wrote = await api.patch(`${V}/portal/me`).set(vendorAuth).send({ name: 'Owner at Acme Traders' });
    expect(wrote.status).toBe(200);
    expect(wrote.headers['cache-control']).toBe(NO_STORE);
    const refused = await api.get(`${V}/portal/vendor/dashboard`).set(distAuth);
    expect(refused.status).toBe(403);
    expect(refused.headers['cache-control']).toBe(NO_STORE);
    const missing = await api.get(`${V}/portal/vendor/bills/${NOBODY}`).set(vendorAuth);
    expect(missing.status).toBe(404);
    expect(missing.headers['cache-control']).toBe(NO_STORE);
    const anonymous = await api.get(`${V}/portal/vendor/dashboard`);
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers['cache-control']).toBe(NO_STORE);
  });

  it('every /portal route that is registered is under the one mount (asked with no token: refused, and never stored)', async () => {
    const routes = router.stack.filter((l) => l.route && typeof l.route.path === 'string' && l.route.path.startsWith('/portal'))
      .flatMap((l) => Object.keys(l.route.methods).map((method) => ({ method, path: l.route.path.replace(/:[A-Za-z]+/g, NOBODY) })));
    expect(routes.length).toBeGreaterThan(100);
    for (const { method, path } of routes) {
      const r = await api[method](`${V}${path}`);
      expect(r.headers['cache-control'], `${method.toUpperCase()} ${path} → ${r.status}`).toBe(NO_STORE);
    }
  });

  it('routes outside /portal are not changed', async () => {
    for (const path of ['/auth/me', '/notifications']) {
      const r = await api.get(`${V}${path}`).set(org.auth);
      expect(r.status, path).toBe(200);
      expect(r.headers['cache-control'], path).not.toBe(NO_STORE);
    }
    const staff = await api.get(`${V}/partners/vendors`).set(org.auth);
    expect(staff.status).toBe(200);
    expect(staff.headers['cache-control']).not.toBe(NO_STORE);
    const other = await api.get(`${V}/portalx`).set(org.auth);
    expect(other.status).toBe(404);
    expect(other.headers['cache-control']).not.toBe(NO_STORE);
  });
});

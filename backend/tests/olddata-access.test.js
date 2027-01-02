import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Role, Tenant } from '../src/models/index.js';
import env from '../src/config/env.js';
import router from '../src/routes/index.js';
import { PDF } from './olddata-fixtures.js';

useTestApp();

/**
 * Who may do what in Old Data: every staff login sends in (olddata.upload); only Finance and the Super Admin handle
 * (olddata.manage, locked to them); vendors, distributors, dealers and customers have nothing at all.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const NOBODY = String(new mongoose.Types.ObjectId());
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const me = async (who) => (await api.get(`${V}/auth/me`).set(who.auth)).body.data;
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;

/** Every route of the module, with the permission it needs. The test below fails when a route is added or removed without this list. */
const ROUTES = [
  ['GET', '/old-data/meta', 'upload'],
  ['GET', '/old-data/mine', 'upload'],
  ['POST', '/old-data', 'upload'],
  ['POST', '/old-data/:id/withdraw', 'upload'],
  ['GET', '/old-data/archive', 'manage'],
  ['GET', '/old-data/records', 'manage'],
  ['GET', '/old-data/records/export', 'manage'],
  ['GET', '/old-data', 'manage'],
  ['GET', '/old-data/:id', 'manage'],
  ['POST', '/old-data/:id/status', 'manage'],
  ['DELETE', '/old-data/:id', 'manage'],
  ['GET', '/old-data/:id/files/:fileId/open', 'manage'],
  ['POST', '/old-data/:id/files/:fileId/file', 'manage'],
  ['DELETE', '/old-data/:id/files/:fileId/file', 'manage'],
  ['GET', '/old-data/:id/files/:fileId/sheets', 'manage'],
  ['POST', '/old-data/:id/files/:fileId/import/preview', 'manage'],
  ['POST', '/old-data/:id/files/:fileId/import/commit', 'manage'],
  ['DELETE', '/old-data/:id/import/:batchId', 'manage'],
];
const bodyFor = (method, path) => {
  if (path === '/old-data' && method === 'POST') return { kind: 'invoice', fileIds: [NOBODY] };
  if (path.endsWith('/status')) return { status: 'in_review' };
  if (path.endsWith('/file') && method === 'POST') return { reference: 'check' };
  return {};
};
const call = (who, method, path, ids = { id: NOBODY, fileId: NOBODY, batchId: NOBODY }) => {
  const url = `${V}${path.replace(':id', ids.id).replace(':fileId', ids.fileId).replace(':batchId', ids.batchId)}`;
  const req = api[method.toLowerCase()](url);
  if (who) req.set(who.auth);
  return ['GET', 'DELETE'].includes(method) ? req : req.send(bodyFor(method, path));
};

let org, admin, finance, hr, mgr, sales, tech, staff, oldSalesManager, likeFinance, likeStaff, granted, vendor, distributor, dealer, other, otherAdmin;

async function partnerLogins(o) {
  const accept = async (link) => {
    const token = new URL(link).searchParams.get('token');
    return { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
  };
  const v = ok(await api.post(`${V}/billing/vendors`).set(o.auth).send({ name: 'Access Vendor', phone: '9840077001' }), 201);
  const addV = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(o.auth).send({ name: 'Vendor Login', email: mail('vendor') }), 201);
  const make = async (kind, name, phone) => {
    const c = ok(await api.post(`${V}/customers`).set(o.auth).send({ name, phone, company: name }), 201);
    const p = ok(await api.post(`${V}/partners/network`).set(o.auth).send({ customerId: c.id, kind }), 201);
    const add = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(o.auth).send({ name: `${name} Login`, email: mail(kind) }), 201);
    return accept(add.devInviteLink);
  };
  return { vendor: await accept(addV.devInviteLink), distributor: await make('distributor', 'Access Distributor', '9840077002'), dealer: await make('dealer', 'Access Dealer', '9840077003') };
}

async function memberOf(o, roleId, name) {
  const email = mail(name);
  const created = ok(await api.post(`${V}/users`).set(o.auth).send({ name, email, roleId, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: created.user.id, email, auth: bearer(login.accessToken) };
}

beforeAll(async () => {
  org = await newOrg('OldAccess');
  await setOrgPlan(org, 'enterprise');
  admin = { ...org, id: org.user.id };
  const north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201).id;
  finance = await addMember(org, 'finance');
  hr = await addMember(org, 'hr');
  mgr = await addMember(org, 'branch_admin', { branchId: north });
  sales = await addMember(org, 'sales_executive');
  tech = await addMember(org, 'technician');
  staff = await addMember(org, 'staff');
  oldSalesManager = await addMember(org, 'sales_manager');
  granted = await addMember(org, 'sales_executive');
  const likeFinanceRole = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Accounts Desk', worksLike: 'finance' }), 201);
  const likeStaffRole = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Helpers', worksLike: 'staff', permissions: ['olddata.upload', 'olddata.manage', 'attendance.mark'] }), 201);
  likeFinance = await memberOf(org, likeFinanceRole.id, 'likefinance');
  likeStaff = await memberOf(org, likeStaffRole.id, 'likestaff');
  ({ vendor, distributor, dealer } = await partnerLogins(org));
  other = await newOrg('OldNeighbour');
  await setOrgPlan(other, 'enterprise');
  otherAdmin = other;
});

describe('the routes and who they are for', () => {
  const mine = () => router.stack.filter((l) => l.route && typeof l.route.path === 'string' && l.route.path.startsWith('/old-data'));

  it('every registered route is on the list, and the list has no stale entry; each is behind the permission it is listed under', () => {
    const registered = mine().flatMap((l) => Object.keys(l.route.methods).map((m) => `${m.toUpperCase()} ${l.route.path}`));
    expect([...registered].sort()).toEqual(ROUTES.map(([m, p]) => `${m} ${p}`).sort());
    for (const l of mine()) {
      const [method] = Object.keys(l.route.methods);
      const want = ROUTES.find(([m, p]) => m === method.toUpperCase() && p === l.route.path)[2];
      const perms = l.route.stack.flatMap((s) => s.handle.permissions || []);
      expect(perms, `${method} ${l.route.path}`).toEqual([`olddata.${want}`]);
    }
  });

  it('the fixed paths are registered before /:id, so that they are never read as an upload id', () => {
    const order = mine().map((l) => `${Object.keys(l.route.methods)[0].toUpperCase()} ${l.route.path}`);
    for (const [method, path] of [['GET', '/old-data/meta'], ['GET', '/old-data/mine'], ['GET', '/old-data/archive'], ['GET', '/old-data/records'], ['GET', '/old-data/records/export']]) {
      expect(order.indexOf(`${method} ${path}`), path).toBeLessThan(order.indexOf('GET /old-data/:id'));
    }
  });

  it('every staff login reaches the upload routes; the Super Admin, Finance and a role that works like Finance reach every route', async () => {
    for (const who of [admin, finance, hr, mgr, sales, tech, staff, likeFinance, likeStaff]) {
      for (const [method, path, kind] of ROUTES.filter((r) => r[2] === 'upload')) {
        const r = await call(who, method, path);
        expect([401, 402, 403], `${who.email} ${method} ${path} → ${r.status}`).not.toContain(r.status);
        void kind;
      }
    }
    for (const who of [admin, finance, likeFinance]) {
      for (const [method, path] of ROUTES.filter((r) => r[2] === 'manage')) {
        const r = await call(who, method, path);
        expect([401, 402, 403], `${who.email} ${method} ${path} → ${r.status}`).not.toContain(r.status);
      }
    }
  }, 120_000);

  it('every other staff login gets 403 on each handling route', async () => {
    for (const who of [hr, mgr, sales, tech, staff, likeStaff, granted]) {
      for (const [method, path] of ROUTES.filter((r) => r[2] === 'manage')) {
        const r = await call(who, method, path);
        expect(r.status, `${who.email} ${method} ${path}`).toBe(403);
        expect(r.body.error.message).toMatch(/olddata\.manage/);
      }
    }
  }, 120_000);

  it('who holds what, as the app reads it from /auth/me', async () => {
    for (const who of [admin, finance, hr, mgr, sales, tech, staff, likeFinance, likeStaff]) expect((await me(who)).permissions, who.email).toContain('olddata.upload');
    for (const who of [admin, finance, likeFinance]) expect((await me(who)).permissions, who.email).toContain('olddata.manage');
    for (const who of [hr, mgr, sales, tech, staff, oldSalesManager, likeStaff, granted]) expect((await me(who)).permissions, who.email).not.toContain('olddata.manage');
  });

  it('a company role made from its own list, without olddata.upload, has neither permission: it is the company\'s choice', async () => {
    expect((await me(oldSalesManager)).permissions).not.toContain('olddata.upload');
    for (const [method, path, kind] of ROUTES) {
      const r = await call(oldSalesManager, method, path);
      expect(r.status, `${method} ${path}`).toBe(403);
      expect(r.body.error.message).toMatch(new RegExp(`olddata\\.${kind}`));
    }
  });
});

describe('nobody can grant olddata.manage through the Roles or Team pages', () => {
  it('a personal grant to one person does nothing', async () => {
    const base = ok(await api.get(`${V}/users/${granted.id}/features`).set(org.auth));
    ok(await api.put(`${V}/users/${granted.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'olddata.manage'] }));
    expect((await me(granted)).permissions).not.toContain('olddata.manage');
    expect((await me(granted)).permissions).toContain('olddata.upload');
    expect((await api.get(`${V}/old-data`).set(granted.auth)).status).toBe(403);
    const after = ok(await api.get(`${V}/users/${granted.id}/features`).set(org.auth));
    expect(after.effective).not.toContain('olddata.manage');
  });

  it('saving a built-in role with it drops it (the Roles page)', async () => {
    const roles = ok(await api.get(`${V}/roles`).set(org.auth));
    const sm = roles.roles.find((r) => r.key === 'branch_admin');
    const saved = ok(await api.put(`${V}/roles`).set(org.auth).send({ roles: [{ id: sm.id, permissions: [...sm.permissions, 'olddata.manage'] }] }));
    expect(saved.roles.find((r) => r.key === 'branch_admin').permissions).not.toContain('olddata.manage');
    expect((await api.get(`${V}/old-data`).set(mgr.auth)).status).toBe(403);
    // The stored role has not got it either.
    const row = await Role.findOne({ tenantId: org.user.tenantId, key: 'branch_admin' }).setOptions(X).lean();
    expect(row.permissions).not.toContain('olddata.manage');
  });

  it('a company role carries it only when it works like Finance, even if its checklist says so', async () => {
    expect((await me(likeStaff)).permissions).not.toContain('olddata.manage');
    expect((await me(likeStaff)).permissions).toContain('olddata.upload');
    expect((await api.get(`${V}/old-data`).set(likeStaff.auth)).status).toBe(403);
    expect((await api.get(`${V}/old-data`).set(likeFinance.auth)).status).toBe(200);
    // A new role that works like HR asks for it and does not get it.
    const made = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'People Desk', worksLike: 'hr', permissions: ['olddata.manage', 'olddata.upload'] }), 201);
    expect(made.permissions).not.toContain('olddata.manage');
    expect(made.permissions).toContain('olddata.upload');
  });

  it('the checklist shows it locked to Finance, and the sending permission with the features', async () => {
    const roles = ok(await api.get(`${V}/roles`).set(org.auth));
    const item = (key) => roles.catalog.items.find((i) => i.key === key);
    expect(item('olddata.manage')).toMatchObject({ group: 'Administration', only: ['finance'], onlyLabel: 'Finance and Super Admin only', feature: 'billing' });
    expect(item('olddata.upload')).toMatchObject({ group: 'Features', feature: 'billing' });
    expect(item('olddata.upload').only).toBeUndefined();
  });

  it('the Super Admin may take the sending permission from one person; every route then says 403', async () => {
    const o = await newOrg('TakenAway');
    await setOrgPlan(o, 'enterprise');
    const w = await addMember(o, 'sales_executive');
    expect((await api.get(`${V}/old-data/meta`).set(w.auth)).status).toBe(200);
    const base = ok(await api.get(`${V}/users/${w.id}/features`).set(o.auth));
    ok(await api.put(`${V}/users/${w.id}/features`).set(o.auth).send({ permissions: base.effective.filter((p) => p !== 'olddata.upload') }));
    for (const [method, path] of ROUTES.filter((r) => r[2] === 'upload')) expect((await call(w, method, path)).status, `${method} ${path}`).toBe(403);
    const up = await api.post(`${V}/files`).set(w.auth).field('purpose', 'olddata.file').attach('file', PDF, 'a.pdf');
    expect(up.status).toBe(403);
  });
});

describe('vendors, distributors, dealers, customers and strangers', () => {
  it('a vendor, a distributor and a dealer login get 404 on every route, as if the page did not exist', async () => {
    for (const [name, who] of Object.entries({ vendor, distributor, dealer })) {
      for (const [method, path] of ROUTES) {
        const r = await call(who, method, path);
        expect(r.status, `${name} ${method} ${path}`).toBe(404);
        expect(r.body.error.code).toBe('NOT_FOUND');
        expect(r.body.error.message).toBe('Route not found');
      }
    }
    // An upload through the file route with the purpose is closed to them as every other route of the portal is.
    const up = await api.post(`${V}/files`).set(vendor.auth).field('purpose', 'olddata.file').attach('file', PDF, 'a.pdf');
    expect(up.status).toBe(403);
    // A partner login holds no permission: what /auth/me says of it has no olddata permission.
    expect((await me(vendor)).permissions ?? []).not.toContain('olddata.upload');
  }, 120_000);

  it('a request with no sign-in, a made-up token and a customer token are refused (401)', async () => {
    for (const [method, path] of ROUTES) expect((await call(null, method, path)).status, `${method} ${path}`).toBe(401);
    const junk = { auth: bearer('not.a.token') };
    for (const [method, path] of ROUTES) expect((await call(junk, method, path)).status, `${method} ${path}`).toBe(401);
    // A customer of the company pages (its own kind of token, another audience): a staff route does not know it.
    const key = crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update('mangoflo:end-customer-pages').digest();
    const tenant = await Tenant.findById(org.user.tenantId).setOptions(X).lean();
    const token = jwt.sign({ sub: String(new mongoose.Types.ObjectId()), tid: String(tenant._id), v: 0 }, key, { algorithm: 'HS256', audience: 'end-customer', expiresIn: '5m' });
    for (const [method, path] of ROUTES) expect((await call({ auth: bearer(token) }, method, path)).status, `${method} ${path}`).toBe(401);
  }, 120_000);

  it('a company on a plan without billing gets 402 on every route', async () => {
    const o = await newOrg('NoBilling');
    await setOrgPlan(o, 'free');
    for (const [method, path] of ROUTES) expect((await call(o, method, path)).status, `${method} ${path}`).toBe(402);
    const up = await api.post(`${V}/files`).set(o.auth).field('purpose', 'olddata.file').attach('file', PDF, 'a.pdf');
    expect(up.status).toBe(403);
  });

  it('another company finds nothing by id and sees no list of ours', async () => {
    for (const [method, path] of ROUTES.filter((r) => r[1].includes(':id'))) {
      const r = await call(otherAdmin, method, path);
      expect([404, 400, 422], `${method} ${path} → ${r.status}`).toContain(r.status);
      expect(r.status).not.toBe(403);
    }
    expect(ok(await api.get(`${V}/old-data`).set(otherAdmin.auth))).toEqual([]);
  });
});

describe('the permission upgrade (version 19)', () => {
  it('gives Finance and the Super Admin olddata.manage and every role olddata.upload, once, and no partner role either', async () => {
    const o = await newOrg('UpgradeOld');
    await setOrgPlan(o, 'enterprise');
    const t = o.user.tenantId;
    await partnerLogins(o);
    const own = ok(await api.post(`${V}/roles`).set(o.auth).send({ name: 'Drivers', scope: 'own', permissions: ['attendance.mark'] }), 201);
    const likeFinanceRole = ok(await api.post(`${V}/roles`).set(o.auth).send({ name: 'Accounts Desk', worksLike: 'finance' }), 201);
    // As it was before version 19: nobody had either.
    await Role.updateMany({ tenantId: t }, { $pull: { permissions: { $in: ['olddata.upload', 'olddata.manage'] } } }).setOptions(X);
    await Tenant.updateOne({ _id: t }, { $set: { 'settings.permVersion': 18 } });
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const all = await Role.find({ tenantId: t }).setOptions(X).lean();
    for (const r of all.filter((x) => x.key !== 'trade_partner')) expect(r.permissions, r.name).toContain('olddata.upload');
    expect(all.filter((r) => r.permissions.includes('olddata.manage')).map((r) => r.key).sort()).toEqual(['finance', 'tenant_admin']);
    expect(all.find((r) => r.key === 'trade_partner').permissions).toEqual([]);
    expect(all.find((r) => String(r._id) === own.id).permissions).toContain('olddata.upload');
    // A company role that works like Finance is not given it by the upgrade (the Super Admin ticks it in Roles & features).
    expect(all.find((r) => String(r._id) === likeFinanceRole.id).permissions).not.toContain('olddata.manage');
    expect((await Tenant.findById(t).setOptions(X).lean()).settings.permVersion).toBeGreaterThanOrEqual(19);
    // Once only: a role the administrator takes it from later keeps it off.
    await Role.updateOne({ _id: own.id }, { $pull: { permissions: 'olddata.upload' } }).setOptions(X);
    await upgradeTenantRoles();
    expect((await Role.findById(own.id).setOptions(X).lean()).permissions).not.toContain('olddata.upload');
    // And what the upgrade gave works at once.
    const f = await addMember(o, 'finance');
    expect((await api.get(`${V}/old-data`).set(f.auth)).status).toBe(200);
  });

  it('a new company has it from the start: Finance and the Super Admin handle, every role sends, the partner role nothing', async () => {
    const o = await newOrg('FreshOld');
    await setOrgPlan(o, 'enterprise');
    await partnerLogins(o);
    const roles = await Role.find({ tenantId: o.user.tenantId }).setOptions(X).lean();
    for (const r of roles.filter((x) => x.key !== 'trade_partner')) expect(r.permissions, r.key).toContain('olddata.upload');
    expect(roles.filter((r) => r.permissions.includes('olddata.manage')).map((r) => r.key).sort()).toEqual(['finance', 'tenant_admin']);
    expect(roles.find((r) => r.key === 'trade_partner').permissions).toEqual([]);
  });
});

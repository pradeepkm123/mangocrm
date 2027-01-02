import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { AuditLog } from '../src/models/index.js';
import router from '../src/routes/index.js';
import { ruleFor, permissionsOf, portalGuard, BUILT_IN } from '../src/modules/partners/staff.js';

useTestApp();

/** Phase I3: a partner's own people and their roles (brief 20.1, 20.2). */
const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const accept = async (link) => {
  const token = new URL(link).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;

describe('every portal route has an area', () => {
  it('each registered /portal route matches a rule, so none is reachable without its permission', () => {
    const routes = router.stack.filter((l) => l.route && typeof l.route.path === 'string' && l.route.path.startsWith('/portal'));
    expect(routes.length).toBeGreaterThan(100);
    const missing = routes.flatMap((l) => Object.keys(l.route.methods).filter((m) => !ruleFor(m, l.route.path.replace(/:[A-Za-z]+/g, '507f1f77bcf86cd799439011'))).map((m) => `${m} ${l.route.path}`));
    expect(missing).toEqual([]);
    // Nothing unknown gets through.
    expect(ruleFor('GET', '/portal/trade/something-new')).toBeNull();
    expect(permissionsOf('dealer')).toContain('money.approve');
    expect(permissionsOf('vendor')).not.toContain('selling.view');
  });
});

/**
 * The rules of the supplier-format invoice and the two ledgers, and of the vendor's own "invoice details". A /portal route with no rule is
 * refused to every portal login that is not the business administrator, and the test above fails for everybody, so every rule is written
 * before the route that needs it; a rule with no route yet is harmless. Each is pinned here, with who may pass it.
 */
describe('the rules of the invoice, the vendor’s invoice details and the ledger sheets', () => {
  const ID = '507f1f77bcf86cd799439011';
  const shipment = `/portal/vendor/orders/${ID}/shipments/${ID}`;
  const VENDOR = [
    ['PUT', `${shipment}/invoice`, ['orders.manage']],
    ['GET', `${shipment}/invoice`, ['orders.view']],
    ['GET', `${shipment}/invoice/pdf`, ['orders.view']],
    ['GET', '/portal/vendor/invoice-details', ['orders.view', 'money.view']],
    ['PATCH', '/portal/vendor/invoice-details', ['users.manage']],
    ['GET', '/portal/vendor/statement/sheet', ['money.view']],
    ['GET', '/portal/vendor/statement/pdf', ['money.view']],
  ];
  const TRADE = [
    ['GET', `/portal/trade/transfers/${ID}/invoice`, ['buying.view', 'selling.view', 'stock.view', 'money.view']],
    ['GET', `/portal/trade/transfers/${ID}/pdf`, ['buying.view', 'selling.view', 'stock.view', 'money.view']],
    ['GET', `/portal/trade/bills/${ID}/invoice`, ['money.view']],
    ['GET', '/portal/trade/ledger/sheet', ['money.view']],
    ['GET', '/portal/trade/ledger/pdf', ['money.view']],
  ];

  it.each([...VENDOR, ...TRADE])('%s %s needs %j', (method, path, need) => {
    expect(ruleFor(method, path)?.need).toEqual(need);
  });

  it('the vendor ledger has its own rule, not the bills rule that matches it by accident', () => {
    for (const end of ['sheet', 'pdf']) {
      const rule = ruleFor('GET', `/portal/vendor/statement/${end}`);
      expect(rule.re.test(`/portal/vendor/statement/${end}`)).toBe(true);
      expect(rule.re.source).toContain('sheet|pdf');
    }
    // the older pages keep their rule
    expect(ruleFor('GET', `/portal/vendor/statement`)?.need).toEqual(['money.view']);
    expect(ruleFor('GET', `/portal/vendor/bills/${ID}/pdf`)?.need).toEqual(['money.view']);
    expect(ruleFor('GET', `/portal/trade/bills/${ID}/pdf`)?.need).toEqual(['money.view']);
    expect(ruleFor('GET', '/portal/trade/ledger/months')?.need).toEqual(['money.view']);
  });

  it('no other way in: nothing else is opened by these rules', () => {
    const none = [
      ['GET', '/portal/trade/something-new'], ['GET', '/portal/vendor/something-new'],
      // the vendor's profile stays read only; the invoice details are changed by PATCH and nothing else
      ['PATCH', '/portal/vendor/profile'], ['PUT', '/portal/vendor/profile'], ['POST', '/portal/vendor/invoice-details'], ['PUT', '/portal/vendor/invoice-details'], ['DELETE', '/portal/vendor/invoice-details'],
      // an invoice is made or changed with PUT only, read with GET only, never posted or deleted
      ['POST', `${shipment}/invoice`], ['PATCH', `${shipment}/invoice`], ['DELETE', `${shipment}/invoice`], ['PUT', `${shipment}/invoice/pdf`],
      ['GET', `${shipment}/invoice/other`], ['GET', `${shipment}/invoices`],
      // a partner's copy and a ledger are read, never written
      ['POST', `/portal/trade/transfers/${ID}/invoice`], ['PUT', `/portal/trade/transfers/${ID}/pdf`], ['POST', `/portal/trade/bills/${ID}/invoice`], ['POST', '/portal/trade/ledger/sheet'],
      ['GET', `/portal/trade/transfers/${ID}/invoice/extra`], ['GET', '/portal/trade/ledger/other'], ['POST', '/portal/vendor/statement/sheet'],
    ];
    const open = none.filter(([method, path]) => ruleFor(method, path)).map(([method, path]) => `${method} ${path}`);
    expect(open).toEqual([]);
  });

  /** Runs the guard as a portal login holding exactly these permissions (or the business administrator): true when the request may go on. */
  const passes = (who, method, path) => {
    let refused = null;
    portalGuard({ ctx: { partner: { admin: who === 'admin', perms: new Set(who === 'admin' ? [] : who) } }, method, path, query: {} }, {}, (err) => { refused = err || null; });
    return !refused;
  };
  const role = (side, key) => BUILT_IN[side].find((r) => r.key === key).permissions;

  it('a vendor’s roles: the administrator changes the invoice details, a sales or warehouse login makes the invoice, an accountant reads the ledger', () => {
    const can = (who) => VENDOR.map(([method, path]) => passes(who, method, path));
    //                                     PUT   GET inv  GET pdf  GET details  PATCH details  ledger sheet  ledger pdf
    expect(can('admin')).toEqual([true, true, true, true, true, true, true]);
    expect(can(role('vendor', 'sales'))).toEqual([true, true, true, true, false, false, false]);
    expect(can(role('vendor', 'warehouse'))).toEqual([true, true, true, true, false, false, false]);
    expect(can(role('vendor', 'accountant'))).toEqual([false, true, true, true, false, true, true]);
    expect(can(role('vendor', 'technician'))).toEqual([false, false, false, false, false, false, false]);
    // Only "Team: change" changes the details; it does not read them
    expect(can(['users.manage'])).toEqual([false, false, false, false, true, false, false]);
    // A login that only sees Money reads the details (it prints the ledger's header) but cannot make or read an invoice
    expect(can(['money.view'])).toEqual([false, false, false, true, false, true, true]);
  });

  it('a distributor’s or a dealer’s roles: the sale and its invoice by the area of the page, the bill’s invoice and the ledger by Money', () => {
    const can = (who) => TRADE.map(([method, path]) => passes(who, method, path));
    //                                      transfer inv  transfer pdf  bill inv  ledger sheet  ledger pdf
    expect(can('admin')).toEqual([true, true, true, true, true]);
    expect(can(role('trade', 'sales'))).toEqual([true, true, false, false, false]);
    expect(can(role('trade', 'warehouse'))).toEqual([true, true, false, false, false]);
    expect(can(role('trade', 'accountant'))).toEqual([true, true, true, true, true]);
    expect(can(role('trade', 'technician'))).toEqual([true, true, false, false, false]); // Stock: see opens the sale it received
    expect(can(['warranty.view'])).toEqual([false, false, false, false, false]);
    expect(can(['money.view'])).toEqual([true, true, true, true, true]); // the old defect: a page open without Money: see, a button that needed it
  });
});

describe('a distributor’s own team', () => {
  let org, tenantId, cam, dist, dealer, D, R1, roles;
  const role = (key) => roles.find((r) => r.key === key);
  /** Its administrator adds someone in a role; they accept the invitation. */
  const hire = async (roleId, name = 'Someone') => {
    const email = mail(name.toLowerCase().replace(/\W+/g, '.'));
    const add = ok(await api.post(`${V}/portal/team`).set(D.auth).send({ name, email, roleId }), 201);
    return { id: add.login.id, email, auth: await accept(add.devInviteLink) };
  };

  beforeAll(async () => {
    org = await newOrg('Partner staff');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Camera', sku: 'PS-CAM', price: 2000, gstRate: 18, trackStock: true, openingStock: 20 }), 201);
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1] = [await customer('PS Distributor', '9840093001'), await customer('PS Dealer', '9840093002')];
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id }), 201);
    const give = async (pid, name) => {
      const add = ok(await api.post(`${V}/partners/network/${pid}/logins`).set(org.auth).send({ name, email: mail('login') }), 201);
      return { id: add.login.id, auth: await accept(add.devInviteLink) };
    };
    D = await give(dist.id, 'PS Owner');
    R1 = await give(dealer.id, 'PS Dealer Owner');
  });

  it('a login the company gave is the business administrator, and sees the built-in roles', async () => {
    expect(ok(await api.get(`${V}/auth/me`).set(D.auth)).partner.role).toEqual({ name: 'Business administrator', admin: true, can: null });
    const t = ok(await api.get(`${V}/portal/team`).set(D.auth));
    roles = t.roles;
    expect(t.roles.map((r) => r.name)).toEqual(['Business administrator', 'Accountant', 'Sales employee', 'Service technician', 'Warehouse employee']);
    expect(role('admin').permissions).toEqual(permissionsOf('distributor'));
    expect(t.members).toEqual([expect.objectContaining({ id: D.id, you: true, role: expect.objectContaining({ name: 'Business administrator', admin: true }) })]);
    expect(t.areas.map((a) => a.key)).toEqual(['buying', 'selling', 'stock', 'money', 'warranty', 'rewards', 'reports', 'messages', 'users']);
  });

  it('a sales employee sells but sees no money, no team and a trimmed overview', async () => {
    const S = await hire(role('sales').id, 'Sales Person');
    expect(ok(await api.get(`${V}/auth/me`).set(S.auth)).partner.role).toMatchObject({ name: 'Sales employee', admin: false, can: expect.arrayContaining(['selling.manage']) });
    expect((await api.get(`${V}/portal/trade/sales`).set(S.auth)).status).toBe(200);
    expect((await api.get(`${V}/portal/trade/purchases`).set(S.auth)).status).toBe(200);
    const bills = await api.get(`${V}/portal/trade/bills`).set(S.auth);
    expect(bills.status).toBe(403);
    expect(bills.body.error.message).toMatch(/Money: see/);
    expect((await api.get(`${V}/portal/team`).set(S.auth)).status).toBe(403);
    expect((await api.post(`${V}/portal/trade/payments`).set(S.auth).send({})).status).toBe(403);
    const sum = ok(await api.get(`${V}/portal/trade/summary`).set(S.auth));
    expect(sum).toMatchObject({ company: null, owe: null, owed: null, suppliers: [], stock: { onHand: 0 } });
    // The administrator's overview is whole.
    expect(ok(await api.get(`${V}/portal/trade/summary`).set(D.auth)).company).not.toBeNull();
  });

  it('an accountant handles money but cannot sell; a warehouse employee receives stock', async () => {
    const A = await hire(role('accountant').id, 'Accounts Person');
    expect((await api.get(`${V}/portal/trade/bills`).set(A.auth)).status).toBe(200);
    expect((await api.get(`${V}/portal/finance/credit`).set(A.auth)).status).toBe(200);
    expect((await api.post(`${V}/portal/trade/sales`).set(A.auth).send({ buyerId: dealer.id, lines: [] })).status).toBe(403);

    const W = await hire(role('warehouse').id, 'Store Person');
    const t = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 2 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({}));
    expect(ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(W.auth).send({}))).toMatchObject({ state: 'received' });
    expect((await api.get(`${V}/portal/trade/stock`).set(W.auth)).status).toBe(200);
    expect((await api.get(`${V}/portal/trade/bills`).set(W.auth)).status).toBe(403);
    expect((await api.post(`${V}/portal/trade/sales`).set(W.auth).send({ buyerId: dealer.id, lines: [] })).status).toBe(403);
  });

  it('its own roles: only its portal’s permissions, effective at the next request, files only with export', async () => {
    expect((await api.post(`${V}/portal/team/roles`).set(D.auth).send({ name: 'Odd', permissions: ['billing.view'] })).status).toBe(400);
    const own = ok(await api.post(`${V}/portal/team/roles`).set(D.auth).send({ name: 'Reports only', permissions: ['reports.view', 'reports.view'] }), 201);
    expect(own).toMatchObject({ builtIn: false, permissions: ['reports.view'], members: 0 });
    const X = await hire(role('sales').id, 'Moving Person');
    expect((await api.get(`${V}/portal/trade/business-reports`).set(X.auth)).status).toBe(200);
    ok(await api.patch(`${V}/portal/team/${X.id}`).set(D.auth).send({ roleId: own.id }));
    expect((await api.get(`${V}/portal/trade/sales`).set(X.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/trade/business-reports/purchases`).set(X.auth)).status).toBe(200);
    expect((await api.get(`${V}/portal/trade/business-reports/purchases?format=csv`).set(X.auth)).status).toBe(403);
    ok(await api.patch(`${V}/portal/team/roles/${own.id}`).set(D.auth).send({ permissions: ['reports.view', 'reports.export'] }));
    expect((await api.get(`${V}/portal/trade/business-reports/purchases?format=csv`).set(X.auth)).status).toBe(200);
    // A role with people cannot go; once they have another, it can.
    expect((await api.delete(`${V}/portal/team/roles/${own.id}`).set(D.auth)).status).toBe(409);
    ok(await api.patch(`${V}/portal/team/${X.id}`).set(D.auth).send({ roleId: role('technician').id }));
    expect(ok(await api.delete(`${V}/portal/team/roles/${own.id}`).set(D.auth))).toEqual({ removed: true });
    expect(await AuditLog.exists({ tenantId, action: 'partner.team.role' })).toBeTruthy();
  });

  it('built-in roles can be changed, the administrator’s cannot, nor can a built-in role be removed', async () => {
    expect((await api.patch(`${V}/portal/team/roles/${role('admin').id}`).set(D.auth).send({ permissions: [] })).status).toBe(400);
    expect((await api.delete(`${V}/portal/team/roles/${role('sales').id}`).set(D.auth)).status).toBe(400);
    const S = await hire(role('sales').id, 'Second Sales');
    ok(await api.patch(`${V}/portal/team/roles/${role('sales').id}`).set(D.auth).send({ permissions: ['selling.view'] }));
    expect((await api.post(`${V}/portal/trade/retail`).set(S.auth).send({})).status).toBe(403);
    expect((await api.get(`${V}/portal/trade/sales`).set(S.auth)).status).toBe(200);
    ok(await api.patch(`${V}/portal/team/roles/${role('sales').id}`).set(D.auth).send({ permissions: role('sales').permissions }));
  });

  it('nobody changes their own role; administrators change administrators; a login switched off is signed out', async () => {
    expect((await api.patch(`${V}/portal/team/${D.id}`).set(D.auth).send({ status: 'disabled' })).status).toBe(400);
    const A2 = await hire(role('admin').id, 'Second Owner');
    expect(ok(await api.get(`${V}/auth/me`).set(A2.auth)).partner.role).toMatchObject({ admin: true });
    ok(await api.patch(`${V}/portal/team/${D.id}`).set(A2.auth).send({ roleId: role('sales').id }));
    expect(ok(await api.get(`${V}/auth/me`).set(D.auth)).partner.role).toMatchObject({ name: 'Sales employee', admin: false });
    ok(await api.patch(`${V}/portal/team/${D.id}`).set(A2.auth).send({ roleId: role('admin').id }));
    const lead = ok(await api.post(`${V}/portal/team/roles`).set(D.auth).send({ name: 'Team lead', permissions: ['users.manage', 'selling.view'] }), 201);
    const L = await hire(lead.id, 'Team Lead');
    expect((await api.patch(`${V}/portal/team/${L.id}`).set(L.auth).send({ roleId: role('sales').id })).status).toBe(400);
    expect(ok(await api.patch(`${V}/portal/team/${L.id}`).set(D.auth).send({ status: 'disabled' }))).toMatchObject({ status: 'disabled' });
    expect((await api.get(`${V}/portal/team`).set(L.auth)).status).toBe(401);
    expect(await AuditLog.findOne({ tenantId, action: 'partner.team.update', summary: /switched off/ }).lean()).toBeTruthy();
  });

  it('someone who manages users without being an administrator cannot raise anyone above themselves', async () => {
    const lead = ok(await api.post(`${V}/portal/team/roles`).set(D.auth).send({ name: 'Shift lead', permissions: ['users.manage', 'selling.view', 'stock.view'] }), 201);
    const L = await hire(lead.id, 'Shift Lead');
    const refused = async (res, re) => {
      expect(res.status).toBe(403);
      expect(res.body.error.message).toMatch(re);
    };
    // No administrators: not made, not changed.
    await refused(await api.post(`${V}/portal/team`).set(L.auth).send({ name: 'Sneaky Owner', email: mail('sneaky'), roleId: role('admin').id }), /Only a business administrator can give the business administrator role/);
    await refused(await api.patch(`${V}/portal/team/${D.id}`).set(L.auth).send({ status: 'disabled' }), /change a business administrator/);
    // No role allowing more than theirs, and not their own role.
    await refused(await api.post(`${V}/portal/team`).set(L.auth).send({ name: 'Too Much', email: mail('much'), roleId: role('sales').id }), /allows more than yours \(Buying: see, Selling: create and change/);
    await refused(await api.post(`${V}/portal/team/roles`).set(L.auth).send({ name: 'Money too', permissions: ['money.view'] }), /does not \(Money: see\)/);
    await refused(await api.patch(`${V}/portal/team/roles/${lead.id}`).set(L.auth).send({ permissions: ['users.manage', 'selling.view', 'money.view'] }), /the role you have yourself/);
    await refused(await api.patch(`${V}/portal/team/roles/${role('accountant').id}`).set(L.auth).send({ permissions: [] }), /a role that allows more than yours/);
    const A = await hire(role('accountant').id, 'Books Person');
    await refused(await api.patch(`${V}/portal/team/${A.id}`).set(L.auth).send({ status: 'disabled' }), /someone whose role allows more than yours/);
    // Within their own: a narrower role of their making, and the people in it.
    const view = ok(await api.post(`${V}/portal/team/roles`).set(L.auth).send({ name: 'Stock viewer', permissions: ['stock.view'] }), 201);
    const V1 = await hire(role('technician').id, 'Fixer');
    ok(await api.patch(`${V}/portal/team/${V1.id}`).set(D.auth).send({ roleId: view.id }));
    expect(ok(await api.patch(`${V}/portal/team/${V1.id}`).set(L.auth).send({ status: 'disabled' }))).toMatchObject({ status: 'disabled' });
    const add = await api.post(`${V}/portal/team`).set(L.auth).send({ name: 'New Viewer', email: mail('viewer'), roleId: view.id });
    expect(add.status).toBe(201);
  });

  it('a team is its own: no one else’s people or roles', async () => {
    const dealerTeam = ok(await api.get(`${V}/portal/team`).set(R1.auth));
    expect(dealerTeam.members.map((m) => m.id)).toEqual([R1.id]);
    expect((await api.patch(`${V}/portal/team/${R1.id}`).set(D.auth).send({ status: 'disabled' })).status).toBe(404);
    const theirs = dealerTeam.roles.find((r) => r.key === 'sales');
    expect((await api.post(`${V}/portal/team`).set(D.auth).send({ name: 'Wrong Role', email: mail('wrong'), roleId: theirs.id })).status).toBe(400);
    expect((await api.patch(`${V}/portal/team/roles/${theirs.id}`).set(D.auth).send({ permissions: [] })).status).toBe(400);
    expect(ok(await api.get(`${V}/portal/team`).set(D.auth)).members.some((m) => m.id === R1.id)).toBe(false);
  });
});

describe('a vendor’s own team', () => {
  it('works the same, with its own areas', async () => {
    const org = await newOrg('Vendor staff');
    await setOrgPlan(org, 'enterprise');
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'PS Vendor' }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vendor Owner', email: mail('vendor') }), 201);
    const owner = await accept(add.devInviteLink);
    const t = ok(await api.get(`${V}/portal/team`).set(owner));
    expect(t.areas.map((a) => a.key)).toEqual(['orders', 'money', 'warranty', 'reports', 'messages', 'users']);
    const tech = t.roles.find((r) => r.key === 'technician');
    const hire = ok(await api.post(`${V}/portal/team`).set(owner).send({ name: 'Claims Person', email: mail('claims'), roleId: tech.id }), 201);
    const C = await accept(hire.devInviteLink);
    expect((await api.get(`${V}/portal/vendor/claims`).set(C)).status).toBe(200);
    expect((await api.get(`${V}/portal/vendor/orders`).set(C)).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/bills`).set(C)).status).toBe(403);
    expect(ok(await api.get(`${V}/portal/vendor/summary`).set(C))).toMatchObject({ outstanding: null, credit: null, openOrders: null, recentBills: [], recentOrders: [] });
    expect(ok(await api.get(`${V}/portal/vendor/summary`).set(owner)).outstanding).toBe(0);
  });
});

describe('a vendor role with Orders but not Money', () => {
  it('reads the order and its value, but not what was paid and billed on it', async () => {
    const org = await newOrg('Vendor orders money');
    await setOrgPlan(org, 'enterprise');
    const cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Cat6 roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'PS Order Vendor', creditDays: 30 }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Order Vendor Owner', email: mail('ordervendor') }), 201);
    const owner = await accept(add.devInviteLink);
    const roles = ok(await api.get(`${V}/portal/team`).set(owner)).roles;
    const hire = async (key, name) => accept(ok(await api.post(`${V}/portal/team`).set(owner).send({ name, email: mail(name.toLowerCase().replace(/\W+/g, '.')), roleId: roles.find((r) => r.key === key).id }), 201).devInviteLink);
    const [warehouse, accountant] = [await hire('warehouse', 'Order Warehouse'), await hire('accountant', 'Order Accountant')];

    // An order of ₹472, ₹100 paid on it, both units received and billed.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.id, items: [{ productId: cable.id, qty: 2, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/pay`).set(org.auth).send({ amount: 100, mode: 'Bank transfer' }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'PS-1' }), 201);

    for (const [who, sees] of [[owner, true], [accountant, true], [warehouse, false]]) {
      const sheet = ok(await api.get(`${V}/portal/vendor/orders/${o.id}`).set(who));
      const row = ok(await api.get(`${V}/portal/vendor/orders`).set(who)).items.find((x) => x.id === o.id);
      // The order itself is Orders: see, for every role that has it.
      expect(sheet).toMatchObject({ total: 47200, totals: { grandTotal: 47200 }, terms: 'credit' });
      expect(row).toMatchObject({ total: 47200, terms: 'credit' });
      if (sees) {
        expect(sheet.money).toMatchObject({ billed: 47200, paid: 10000 });
        expect(row.money).toMatchObject({ billed: 47200, paid: 10000 });
        expect(sheet.bills).toHaveLength(1);
      } else {
        // What was paid and billed on it is Money: see, as its Bills and Payments pages are.
        expect(sheet).not.toHaveProperty('money');
        expect(row).not.toHaveProperty('money');
        expect(sheet.bills).toEqual([]);
      }
    }
    expect((await api.get(`${V}/portal/vendor/bills`).set(warehouse)).status).toBe(403);
    // A step it may take answers without the money too.
    const next = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.id, items: [{ productId: cable.id, qty: 1, unitPrice: 200, gstRate: 18 }] }), 201);
    const accepted = ok(await api.post(`${V}/portal/vendor/orders/${next.id}/accept`).set(warehouse));
    expect(accepted).toMatchObject({ vendorState: 'accepted', total: 23600 });
    expect(accepted).not.toHaveProperty('money');
  });
});

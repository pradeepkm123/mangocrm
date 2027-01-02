import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, BillingDoc, Customer, Notification } from '../src/models/index.js';
import { BillingProfile, Vendor } from '../src/modules/billing-plus/model.js';
import { PurchaseOrder } from '../src/modules/procure/models.js';
import { TradeLink } from '../src/modules/partners/model.js';
import { CreditChange } from '../src/modules/finance/model.js';

/**
 * The Super Admin keeps the credit of every vendor, distributor and dealer on one page (Finance & Credit › Credit accounts, the pencil of
 * each row) and sees the same terms where the partners are listed (Partners › Our credit and Their credit). Checked here, from the server
 * side: that each pencil (`canEdit`) is there exactly when the route behind it would accept the save, for every kind of login and for
 * someone of another company; what the three saves refuse; what is kept and told afterwards; and that the screens agree on every figure.
 * The tests share one company and run in order: the figures are read before the history tests change the partners they read.
 */
useTestApp();
// Each test here sends tens of requests to one company (a role matrix, a run of refusals): on a busy machine that is longer than 30 seconds.
vi.setConfig({ testTimeout: 120000 });

const V = '/api/v1';
const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const ahead = (d) => new Date(Date.now() + d * DAY).toISOString();
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

/** Gives a distributor or a dealer a portal login as the Super Admin and signs it in through the invitation. */
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}
/** The same for a vendor. */
async function vendorLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}
/** How many database calls `fn` makes. */
async function queriesFor(fn) {
  let n = 0;
  mongoose.set('debug', () => { n += 1; });
  try { await fn(); } finally { mongoose.set('debug', false); }
  return n;
}

describe('the Super Admin maintains the credit of vendors, distributors and dealers', () => {
  let org, other, tenantId, tenantName, north, east;
  let finance, manager, sales, support, hr, eastAdmin;
  const P = {}; // the partners by short name: { id, customerId }
  const L = {}; // the distributor-dealer links: { id }
  const VE = {}; // the vendors by short name: { id }
  let dealerLogin, distLogin, vendorPortalLogin, vendorPortalDefLogin;

  const get = (who, path, query = {}) => api.get(`${V}${path}`).query(query).set(who.auth);
  const accounts = async (who = org, query = {}, branch = null) => {
    const req = api.get(`${V}/finance/credit-accounts`).query({ limit: 100, ...query }).set(who.auth);
    return ok(branch ? await req.set('X-Branch', branch) : await req);
  };
  const row = (list, key) => list.items.find((r) => r.key === key);
  const network = async (who = org, branch = null) => {
    const req = api.get(`${V}/partners/network`).set(who.auth);
    return Object.fromEntries(ok(branch ? await req.set('X-Branch', branch) : await req).items.map((x) => [x.name, x]));
  };
  const vendorList = async (who = org) => Object.fromEntries(ok(await api.get(`${V}/partners/vendors`).set(who.auth)).items.map((x) => [x.name, x]));
  const vendorCredit = async (who, id) => ok(await api.get(`${V}/procure/vendors/${id}/credit`).set(who.auth));
  const putProfile = (who, customerId, body) => api.put(`${V}/billing/customers/${customerId}/profile`).set(who.auth).send(body);
  const patchLink = (who, id, body) => api.patch(`${V}/partners/links/${id}`).set(who.auth).send(body);
  const patchVendor = (who, id, body) => api.patch(`${V}/billing/vendors/${id}`).set(who.auth).send(body);
  const askMore = (who, vendorId, body) => api.post(`${V}/procure/vendors/${vendorId}/credit-requests`).set(who.auth).send(body);
  const history = (filter) => CreditChange.find({ tenantId, ...filter }).sort({ createdAt: 1, _id: 1 }).lean();
  const audits = (action, entityId) => AuditLog.find({ tenantId, action, entityId }).sort({ createdAt: 1 }).lean();
  const told = (userId, type) => Notification.find({ tenantId, userId, type }).sort({ createdAt: 1 }).lean();
  const portalHistory = async (who) => ok(await api.get(`${V}/portal/finance/credit`).set(who.auth)).history;

  beforeAll(async () => {
    org = await newOrg('Credit maintain');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    tenantName = ok(await api.get(`${V}/auth/me`).set(org.auth)).tenant.name;
    other = await newOrg('Other company');
    await setOrgPlan(other, 'enterprise');
    north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201);
    east = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' }), 201);
    finance = await addMember(org, 'finance');
    manager = await addMember(org, 'sales_admin', { branchId: north.id });
    sales = await addMember(org, 'sales_executive');
    support = await addMember(org, 'branch_admin', { branchId: north.id });
    hr = await addMember(org, 'hr');
    eastAdmin = await addMember(org, 'branch_admin', { branchId: east.id });

    // Partners: a monthly distributor, a distributor with many overdue bills, and dealers near, over, without, ahead of, and off the limit.
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const partner = async (name, phone, kind) => {
      const c = await customer(name, phone);
      return ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    };
    const invoice = async (customerId, rupees, { due = 30, date } = {}) => ok(await api.post(`${V}/billing/docs`).set(org.auth).send({
      type: 'invoice', customerId, ...(date ? { date } : {}), dueDate: due >= 0 ? ahead(due) : ago(-due), items: [{ name: 'Camera', qty: 1, unitPrice: rupees, gstRate: 0 }],
    }), 201);
    P.kavi = await partner('Kavi Distributors', '9840093001', 'distributor');
    P.many = await partner('Many Bills Traders', '9840093002', 'distributor');
    P.near = await partner('Near Dealer', '9840093003', 'dealer');
    P.over = await partner('Over Dealer', '9840093004', 'dealer');
    P.none = await partner('No Limit Dealer', '9840093005', 'dealer');
    P.ahead = await partner('Ahead Dealer', '9840093006', 'dealer');
    P.off = await partner('Off Dealer', '9840093007', 'dealer');
    P.scratch = await partner('Scratch Dealer', '9840093008', 'dealer');
    await invoice(P.kavi.customerId, 50000);
    // 52 bills of ₹100, all overdue: more than the 50 a list of them would show. Written as the records the API would write, in one call instead of 52.
    await BillingDoc.insertMany(Array.from({ length: 52 }, (_, i) => ({
      tenantId, type: 'invoice', number: `MB/${String(i + 1).padStart(3, '0')}`, seq: i + 1, customerId: P.many.customerId, customerSnapshot: { name: 'Many Bills Traders' },
      items: [{ name: 'Camera', qty: 1, unitPrice: 10000 }], totals: { grandTotal: 10000 }, status: 'Unpaid', date: new Date(ago(40)), dueDate: new Date(ago(10)),
    })));
    await invoice(P.near.customerId, 80000, { due: 15 });
    await invoice(P.near.customerId, 5000, { date: ago(40), due: -10 });
    await invoice(P.over.customerId, 20000, { due: 5 });
    await invoice(P.over.customerId, 40000, { date: ago(60), due: -30 });
    await invoice(P.none.customerId, 5000);
    const small = await invoice(P.ahead.customerId, 5000);
    ok(await api.post(`${V}/billing/customers/${P.ahead.customerId}/receive`).set(org.auth).send({ amount: 15000, mode: 'UPI', reference: 'UTR-AHEAD', docIds: [small.id] }), 201);
    await invoice(P.off.customerId, 2000);
    ok(await putProfile(org, P.kavi.customerId, { creditLimit: 200000, creditDays: 30, creditPeriod: 'monthly' }));
    ok(await putProfile(org, P.many.customerId, { creditLimit: 100000, creditDays: 30 }));
    ok(await putProfile(org, P.near.customerId, { creditLimit: 100000, creditDays: 15 }));
    ok(await putProfile(org, P.over.customerId, { creditLimit: 50000, creditDays: 10 }));
    ok(await putProfile(org, P.ahead.customerId, { creditLimit: 30000, creditDays: 7 }));
    ok(await putProfile(org, P.off.customerId, { creditLimit: 10000, creditDays: 5 }));
    ok(await putProfile(org, P.scratch.customerId, { creditLimit: 10000, creditDays: 5 }));
    const link = async (d, r, creditDays, creditLimit) => ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: d.id, dealerId: r.id, creditDays, creditLimit, blockOverdue: false }), 201);
    L.near = await link(P.kavi, P.near, 20, 50000);
    L.over = await link(P.kavi, P.over, 10, 20000);
    L.off = await link(P.kavi, P.off, 5, 10000);
    L.scratch = await link(P.many, P.scratch, 30, 10000);
    ok(await api.patch(`${V}/partners/network/${P.off.id}`).set(org.auth).send({ status: 'disabled' }));
    // Two of the dealers are North's customers, with North's bills: someone held to East cannot open them.
    await Customer.updateMany({ tenantId, _id: { $in: [P.over.customerId, P.off.customerId] } }, { $set: { branchId: north.id } });
    await BillingDoc.updateMany({ tenantId, customerId: P.over.customerId }, { $set: { branchId: north.id } });

    // Vendors: its own limit, the company's default, with a portal login (its own limit and the default), near its limit, archived, blocked.
    const vendor = async (body, n) => ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ phone: `98400940${String(n).padStart(2, '0')}`, ...body }), 201);
    VE.own = await vendor({ name: 'Own Limit Vendor', creditLimit: 200000, creditDays: 15 }, 1);
    VE.def = await vendor({ name: 'Default Vendor' }, 2);
    VE.portal = await vendor({ name: 'Portal Vendor', creditLimit: 100000, creditDays: 10 }, 3);
    VE.portalDef = await vendor({ name: 'Portal Default Vendor' }, 4);
    VE.near = await vendor({ name: 'Near Vendor', creditLimit: 100000 }, 5);
    VE.arch = await vendor({ name: 'Archived Vendor', creditLimit: 100000 }, 6);
    VE.block = await vendor({ name: 'Blocked Vendor', creditLimit: 100000, creditDays: 5 }, 7);
    VE.scratch = await vendor({ name: 'Scratch Vendor', creditLimit: 100000, creditDays: 5 }, 8);
    const order = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: VE.def.id, terms: 'credit', items: [{ name: 'Camera', qty: 1, unitPrice: 100000, gstRate: 0 }] }), 201);
    await PurchaseOrder.updateOne({ tenantId, _id: order.id }, { $set: { branchId: north.id } });
    ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: VE.near.id, items: [{ name: 'Lot', qty: 1, unitPrice: 75000, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/billing/vendors/${VE.block.id}/status`).set(org.auth).send({ status: 'blocked', reason: 'Quality problems' }));
    vendorPortalLogin = await vendorLogin(org, VE.portal.id, 'Person at Portal Vendor');
    vendorPortalDefLogin = await vendorLogin(org, VE.portalDef.id, 'Person at Portal Default Vendor');
    dealerLogin = await tradeLogin(org, P.near.id, 'Person at Near Dealer');
    distLogin = await tradeLogin(org, P.kavi.id, 'Person at Kavi');
    expect((await api.delete(`${V}/billing/vendors/${VE.arch.id}`).set(org.auth)).status).toBeLessThan(300);
  }, 240000);

  // ----------------------------------------------------------------------------------------------
  // Who may change what: the pencil (canEdit) and the server agree, on every row, for every login
  // ----------------------------------------------------------------------------------------------
  /** The save behind a row's pencil, with the values the row already has: a change of nothing, made as `who`. */
  const saveOf = (who, r) => {
    if (r.kind === 'company') return putProfile(who, r.customerId, { creditLimit: r.limit / 100, ...(r.daysIsDefault ? {} : { creditDays: r.days }), creditPeriod: r.period, blockOverdue: r.blockOverdue });
    if (r.kind === 'network') return patchLink(who, r.linkId, { creditLimit: r.limit / 100, creditDays: r.days, blockOverdue: r.blockOverdue });
    return patchVendor(who, r.vendorId, { creditDays: r.days });
  };

  it('each pencil is there exactly when the server accepts the save, for every role, including someone held to another branch', async () => {
    const roles = { admin: org, finance, manager, sales, support, hr, eastAdmin };
    const seen = {};
    const sheets = {};
    for (const [name, who] of Object.entries(roles)) {
      const me = ok(await api.get(`${V}/auth/me`).set(who.auth));
      const perms = new Set(me.permissions);
      const list = await get(who, '/finance/credit-accounts', { limit: 100 });
      if (!perms.has('billing.view')) { expect(list.status, `${name}: credit accounts`).toBe(403); continue; }
      const rows = ok(list).items;
      expect((await get(who, '/partners/network')).status, `${name}: the partners`).toBe(perms.has('customers.view') ? 200 : 403);
      expect((await get(who, '/partners/vendors')).status, `${name}: the vendors with a login`).toBe(perms.has('vendors.view') ? 200 : 403);
      expect((await get(who, '/finance/credit-accounts', { kind: 'vendor' })).status, `${name}: vendor accounts`).toBe(perms.has('vendors.view') ? 200 : 403);
      expect(rows.some((r) => r.kind === 'vendor'), `${name}: vendor rows only for who may see vendors`).toBe(perms.has('vendors.view'));
      seen[name] = { company: 0, network: 0, vendor: 0 };
      for (const r of rows) {
        expect(typeof r.canEdit, `${name}: ${r.key} says whether it can be edited`).toBe('boolean');
        const res = await saveOf(who, r);
        expect(res.status === 200, `${name} ${r.key} (${r.party.name}): pencil ${r.canEdit}, the server said ${res.status} ${JSON.stringify(res.body?.error?.message || '')}`).toBe(r.canEdit);
        if (res.status !== 200) expect([403, 404, 409], `${name} ${r.key}: a refusal, never a failure`).toContain(res.status);
        if (r.canEdit) seen[name][r.kind] += 1;
      }
      // The button on a partner's own sheet (Partners › Our credit terms) follows the same rule as the pencil of its row.
      if (perms.has('customers.view')) {
        sheets[name] = {};
        for (const [short, p] of Object.entries({ near: P.near, over: P.over, kavi: P.kavi })) {
          const sheet = ok(await get(who, `/partners/network/${p.id}`));
          const res = await putProfile(who, p.customerId, { creditLimit: sheet.companyCredit.creditLimit / 100 });
          expect(res.status === 200, `${name}: the sheet of ${short} says ${sheet.canEditTerms}, the server said ${res.status}`).toBe(sheet.canEditTerms);
          sheets[name][short] = sheet.canEditTerms;
        }
      }
    }
    // Known facts, so that agreeing about nothing cannot pass.
    expect(seen.admin).toEqual({ company: 8, network: 4, vendor: 7 });
    expect(seen.finance).toEqual({ company: 0, network: 0, vendor: 7 });
    expect(seen.support).toEqual({ company: 8, network: 0, vendor: 0 });
    expect(seen.manager).toEqual({ company: 0, network: 0, vendor: 0 });
    expect(seen.sales).toEqual({ company: 0, network: 0, vendor: 0 });
    // Held to East: the two dealers that are North's customers are not theirs to open, so no pencil, and the server says not found.
    expect(seen.eastAdmin).toEqual({ company: 6, network: 0, vendor: 0 });
    expect(sheets.admin).toEqual({ near: true, over: true, kavi: true });
    expect(sheets.finance).toEqual({ near: false, over: false, kavi: false });
    expect(sheets.support).toEqual({ near: true, over: true, kavi: true });
    expect(sheets.eastAdmin).toEqual({ near: true, over: false, kavi: true });
    expect((await putProfile(eastAdmin, P.over.customerId, { creditDays: 10 })).status).toBe(404);
    expect((await putProfile(eastAdmin, P.near.customerId, { creditDays: 15 })).status).toBe(200);
    // The Super Admin with one branch open can still open every customer: the pencils stay.
    const viewing = await accounts(org, {}, east.id);
    expect(viewing.items.every((r) => r.canEdit)).toBe(true);
  }, 180000);

  it('a login of the vendor, the distributor or the dealer meets a refusal on every staff route', async () => {
    const logins = { vendor: vendorPortalLogin, distributor: distLogin, dealer: dealerLogin };
    for (const [name, who] of Object.entries(logins)) {
      const calls = {
        accounts: get(who, '/finance/credit-accounts'),
        network: get(who, '/partners/network'),
        vendors: get(who, '/partners/vendors'),
        profile: putProfile(who, P.near.customerId, { creditLimit: 999999 }),
        link: patchLink(who, L.near.id, { creditLimit: 999999 }),
        vendor: patchVendor(who, VE.portal.id, { creditDays: 99 }),
        ask: askMore(who, VE.portal.id, { additional: 1000 }),
        credit: get(who, `/procure/vendors/${VE.portal.id}/credit`),
      };
      for (const [what, res] of Object.entries(calls)) expect((await res).status, `${name}: ${what}`).toBe(403);
    }
    expect((await BillingProfile.findOne({ tenantId, customerId: P.near.customerId }).lean()).creditLimit).toBe(10000000);
    expect((await TradeLink.findOne({ tenantId, _id: L.near.id }).lean()).creditLimit).toBe(5000000);
  });

  it('someone of another company finds nothing: every id of this company is not found, and the answer says nothing of it', async () => {
    const names = ['Kavi', 'Near Dealer', 'Over Dealer', 'Own Limit Vendor', 'Portal Vendor', 'Default Vendor', 'Credit maintain'];
    const calls = {
      profile: putProfile(other, P.near.customerId, { creditLimit: 1 }),
      profileGet: get(other, `/billing/customers/${P.near.customerId}/profile`),
      link: patchLink(other, L.near.id, { creditLimit: 1 }),
      vendor: patchVendor(other, VE.own.id, { creditDays: 1 }),
      credit: get(other, `/procure/vendors/${VE.portal.id}/credit`),
      ask: askMore(other, VE.portal.id, { additional: 1000 }),
      askArchived: askMore(other, VE.arch.id, { additional: 1000 }),
      partner: get(other, `/partners/network/${P.near.id}`),
    };
    for (const [what, res] of Object.entries(calls)) {
      const r = await res;
      expect(r.status, `${what}: ${JSON.stringify(r.body)}`).toBe(404);
      for (const n of names) expect(JSON.stringify(r.body), `${what} leaks ${n}`).not.toContain(n);
    }
    // Its own lists hold none of ours.
    expect((await accounts(other)).items).toEqual([]);
    expect(ok(await get(other, '/partners/network')).items).toEqual([]);
    expect(ok(await get(other, '/partners/vendors')).items).toEqual([]);
    // And nothing here changed.
    expect((await BillingProfile.findOne({ tenantId, customerId: P.near.customerId }).lean()).creditLimit).toBe(10000000);
    expect((await Vendor.findOne({ tenantId, _id: VE.own.id }).lean()).creditDays).toBe(15);
  });

  // ----------------------------------------------------------------------------------------------
  // What the three saves refuse
  // ----------------------------------------------------------------------------------------------
  it('refuses a wrong number of days or a wrong limit on all three saves, and changes nothing', async () => {
    const bad = [{ creditDays: -1 }, { creditDays: 31 }, { creditDays: 366 }, { creditDays: 'abc' }, { creditDays: 1000 }, { creditDays: 1.5 },
      { creditLimit: -1 }, { creditLimit: 1e15 }, { creditLimit: 'abc' }, { creditLimit: 'Infinity' }, { creditLimit: 'NaN' }];
    const routes = {
      profile: (b) => putProfile(org, P.near.customerId, b),
      link: (b) => patchLink(org, L.over.id, b),
      vendor: (b) => patchVendor(org, VE.own.id, b),
    };
    const snap = async () => JSON.stringify([
      await BillingProfile.findOne({ tenantId, customerId: P.near.customerId }).select('creditLimit creditDays creditPeriod').lean(),
      await TradeLink.findOne({ tenantId, _id: L.over.id }).select('creditLimit creditDays blockOverdue active').lean(),
      await Vendor.findOne({ tenantId, _id: VE.own.id }).select('creditLimit creditDays').lean(),
    ]);
    const before = await snap();
    const changes = await CreditChange.countDocuments({ tenantId });
    for (const [name, call] of Object.entries(routes)) {
      for (const b of bad) expect((await call(b)).status, `${name} ${JSON.stringify(b)}`).toBe(422);
    }
    expect((await patchLink(org, L.over.id, { blockOverdue: 'yes' })).status).toBe(422);
    expect((await putProfile(org, P.near.customerId, { creditPeriod: 'weekly' })).status).toBe(422);
    expect(await snap()).toBe(before);
    expect(await CreditChange.countDocuments({ tenantId })).toBe(changes);
  });

  it('a blank number of days is a clean zero, a number typed as text is read, a fraction of a paisa is rounded, and nothing else is writable', async () => {
    const one = async (call, read, body) => { const r = await call(body); expect([200, 422], JSON.stringify(r.body)).toContain(r.status); return r.status === 200 ? read() : null; };
    const prof = () => BillingProfile.findOne({ tenantId, customerId: P.scratch.customerId }).lean();
    const lnk = () => TradeLink.findOne({ tenantId, _id: L.scratch.id }).lean();
    const vnd = () => Vendor.findOne({ tenantId, _id: VE.scratch.id }).lean();
    for (const [call, read] of [[(b) => putProfile(org, P.scratch.customerId, b), prof], [(b) => patchLink(org, L.scratch.id, b), lnk], [(b) => patchVendor(org, VE.scratch.id, b), vnd]]) {
      const blank = await one(call, read, { creditDays: '' });
      if (blank) expect(blank.creditDays).toBe(0);
      const text = await one(call, read, { creditDays: '30', creditLimit: '5000' });
      expect(text.creditDays).toBe(30);
      expect(text.creditLimit).toBe(500000);
      const fraction = await one(call, read, { creditLimit: 1000.005 });
      expect(Number.isInteger(fraction.creditLimit)).toBe(true);
      expect(Math.abs(fraction.creditLimit - 100000)).toBeLessThanOrEqual(1);
    }
    // Other fields of the record are not part of any of the three saves.
    const foreign = String(other.user.tenantId);
    expect((await patchLink(org, L.scratch.id, { creditDays: 6, distributorId: P.kavi.id, dealerId: P.kavi.id, tenantId: foreign, endedAt: '2020-01-01' })).status).toBe(200);
    const l = await TradeLink.findOne({ tenantId, _id: L.scratch.id }).lean();
    expect([String(l.distributorId), String(l.dealerId), l.creditDays, l.active, l.endedAt || null]).toEqual([P.many.id, P.scratch.id, 6, true, null]);
    expect((await patchVendor(org, VE.scratch.id, { creditDays: 6, tenantId: foreign })).status).toBe(200);
    expect(await Vendor.countDocuments({ tenantId: other.user.tenantId })).toBe(0);
    expect((await Vendor.findOne({ tenantId, _id: VE.scratch.id }).lean()).creditDays).toBe(6);
  });

  // ----------------------------------------------------------------------------------------------
  // A link that has ended, a distributor or dealer that is switched off
  // ----------------------------------------------------------------------------------------------
  it('the terms of a link that has ended stay as they were until it is opened again, and the audit says what happened', async () => {
    L.ended = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: P.many.id, dealerId: P.none.id, creditDays: 15, creditLimit: 20000, blockOverdue: false }), 201);
    ok(await patchLink(org, L.ended.id, { active: false }));
    const changes = await CreditChange.countDocuments({ tenantId, linkId: L.ended.id });
    const refused = await patchLink(org, L.ended.id, { creditLimit: 5000, reason: 'Trying' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.error.message).toMatch(/ended/);
    expect(await TradeLink.findOne({ tenantId, _id: L.ended.id }).lean()).toMatchObject({ active: false, creditLimit: 2000000, creditDays: 15 });
    expect(await CreditChange.countDocuments({ tenantId, linkId: L.ended.id })).toBe(changes);
    // Ending it again changes nothing, and is not written down as an ending.
    ok(await patchLink(org, L.ended.id, { active: false }));
    const log = await audits('partner.link_update', L.ended.id);
    expect(log.map((a) => a.summary)).toEqual([expect.stringMatching(/^Ended the link Many Bills Traders → No Limit Dealer/), expect.stringMatching(/with no change/)]);
    expect(log[1].summary).not.toMatch(/Ended/);
    // Opened again with new terms in the same save: allowed, with its history.
    const again = ok(await patchLink(org, L.ended.id, { active: true, creditLimit: 5000, creditDays: 20, reason: 'Back on' }));
    expect(again).toMatchObject({ active: true, creditLimit: 500000, creditDays: 20 });
    const rows = await history({ linkId: L.ended.id });
    expect(rows.at(-1)).toMatchObject({ from: { limit: 2000000, days: 15 }, to: { limit: 500000, days: 20 }, note: 'Back on', why: 'edit' });
    const last = (await audits('partner.link_update', L.ended.id)).at(-1);
    expect(last.summary).toMatch(/^Opened the link Many Bills Traders → No Limit Dealer again: limit ₹20,000 to ₹5,000, 15 to 20 days \(Back on\)$/);
    expect(last.changes).toMatchObject({ creditLimit: { from: 2000000, to: 500000 }, creditDays: { from: 15, to: 20 }, active: { from: false, to: true } });
  });

  it('a distributor or a dealer that is switched off still has its terms kept by the Super Admin, and nobody is told', async () => {
    const before = await Notification.countDocuments({ tenantId });
    const done = ok(await patchLink(org, L.off.id, { creditLimit: 12000, creditDays: 9, reason: 'Clearing its dues' }));
    expect(done).toMatchObject({ creditLimit: 1200000, creditDays: 9, active: true });
    ok(await putProfile(org, P.off.customerId, { creditLimit: 11000, creditDays: 6, reason: 'Clearing its dues' }));
    expect((await history({ linkId: L.off.id })).at(-1)).toMatchObject({ to: { limit: 1200000, days: 9 }, note: 'Clearing its dues' });
    expect(await Notification.countDocuments({ tenantId })).toBe(before);
    // The row still shows, as switched off, with the new terms.
    const list = await accounts();
    expect(row(list, `company:${P.off.id}`)).toMatchObject({ active: false, limit: 1100000, days: 6, canEdit: true });
    expect(row(list, `network:${L.off.id}`)).toMatchObject({ limit: 1200000, days: 9, canEdit: true });
  });

  // ----------------------------------------------------------------------------------------------
  // A vendor with a login decides its own limit; archived and blocked vendors
  // ----------------------------------------------------------------------------------------------
  it('a vendor with a login: a new limit is refused (409) and a new number of days goes through, with nobody told', async () => {
    const before = await told(vendorPortalLogin.id, 'portal.credit');
    const limit = await patchVendor(org, VE.portal.id, { creditLimit: 5000, creditDays: 25 });
    expect(limit.status, JSON.stringify(limit.body)).toBe(409);
    expect(limit.body.error.message).toMatch(/approves it|approve/);
    // Not even its days were taken with the refused limit.
    expect(await Vendor.findOne({ tenantId, _id: VE.portal.id }).lean()).toMatchObject({ creditLimit: 10000000, creditDays: 10 });
    const days = ok(await patchVendor(org, VE.portal.id, { creditDays: 25 }));
    expect(days).toMatchObject({ creditDays: 25, creditLimit: 10000000 });
    const rows = await history({ vendorId: VE.portal.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'vendor', why: 'edit', from: { limit: 10000000, days: 10 }, to: { limit: 10000000, days: 25 }, byName: org.user.name });
    expect(await told(vendorPortalLogin.id, 'portal.credit')).toHaveLength(before.length);
    // The same limit it already has is not a change of the limit.
    ok(await patchVendor(org, VE.portal.id, { creditLimit: 100000, creditDays: 25 }));
    expect(await history({ vendorId: VE.portal.id })).toHaveLength(1);
  });

  it('asking a vendor for more credit: one request, the vendor told once, a vendor without a login and an archived vendor refused', async () => {
    const before = await told(vendorPortalLogin.id, 'portal.credit');
    const made = ok(await askMore(finance, VE.portal.id, { additional: 50000, reason: 'Festive season stock' }), 201);
    expect(made).toMatchObject({ currentLimit: 10000000, additional: 5000000, requestedLimit: 15000000, status: 'pending', told: 1 });
    const after = await told(vendorPortalLogin.id, 'portal.credit');
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1).title).toBe(`${tenantName} asks for more credit`);
    expect(JSON.stringify(after.at(-1))).not.toContain(finance.email);
    expect((await askMore(org, VE.portal.id, { additional: 1000 })).status).toBe(409);
    expect(await told(vendorPortalLogin.id, 'portal.credit')).toHaveLength(before.length + 1);
    // The vendor's own page does not say which of the staff asked.
    const mine = ok(await api.get(`${V}/portal/vendor/credit`).set(vendorPortalLogin.auth));
    expect(JSON.stringify(mine.pendingRequest)).not.toMatch(/raisedByName/);
    // Nor which of them withdrew it: the company did.
    const financeName = ok(await api.get(`${V}/auth/me`).set(finance.auth)).user.name;
    expect(ok(await api.post(`${V}/procure/credit-requests/${made.id}/withdraw`).set(finance.auth).send({}))).toMatchObject({ status: 'withdrawn', decidedByName: financeName });
    const gone = ok(await api.get(`${V}/portal/vendor/credit`).set(vendorPortalLogin.auth)).requests.find((r) => r.id === made.id);
    expect(gone).toMatchObject({ status: 'withdrawn', decidedByName: '' });
    expect(JSON.stringify(gone)).not.toContain(financeName);
    const noLogin = await askMore(org, VE.own.id, { additional: 1000 });
    expect(noLogin.status).toBe(409);
    expect(noLogin.body.error.message).toMatch(/no portal access/);
    for (const [what, res] of Object.entries({ ask: askMore(org, VE.arch.id, { additional: 1000 }), patch: patchVendor(org, VE.arch.id, { creditDays: 3 }), credit: get(org, `/procure/vendors/${VE.arch.id}/credit`) })) {
      expect((await res).status, `an archived vendor: ${what}`).toBe(404);
    }
    expect((await accounts(org, { kind: 'vendor' })).items.some((r) => r.vendorId === VE.arch.id)).toBe(false);
  });

  it('a blocked vendor keeps its credit terms in the same way', async () => {
    expect(ok(await patchVendor(org, VE.block.id, { creditDays: 12 }))).toMatchObject({ creditDays: 12 });
    const list = await accounts(org, { kind: 'vendor' });
    expect(row(list, `vendor:${VE.block.id}`)).toMatchObject({ days: 12, canEdit: true, limit: 10000000 });
  });

  // ----------------------------------------------------------------------------------------------
  // The screens agree on every figure
  // ----------------------------------------------------------------------------------------------
  /** What Partners › Our credit says for a partner (frontend/src/features/partners/PartnersTab.tsx CreditCell), as data. */
  const cell = (x) => {
    if (!x.creditLimit) return { noCredit: x.kind === 'dealer', noLimit: x.kind !== 'dealer' };
    const monthly = x.creditPeriod === 'monthly';
    const used = Math.max(0, x.owes);
    const over = !monthly && used > x.creditLimit;
    const near = !monthly && !over && used >= x.creditLimit * 0.8;
    return { monthly, over, near, overBy: over ? used - x.creditLimit : 0, pct: near ? Math.round((used / x.creditLimit) * 100) : null, left: !monthly && !over && !near ? x.creditLimit - used : null };
  };

  it('Our credit and Credit accounts say the same for a partner: limit, days, period, used, over, near and what is left', async () => {
    const list = await network();
    const acc = await accounts(org, { kind: 'company' });
    const partners = { 'Kavi Distributors': P.kavi, 'Many Bills Traders': P.many, 'Near Dealer': P.near, 'Over Dealer': P.over, 'No Limit Dealer': P.none, 'Ahead Dealer': P.ahead, 'Off Dealer': P.off };
    for (const [name, p] of Object.entries(partners)) {
      const x = list[name];
      const a = row(acc, `company:${p.id}`);
      expect(x, name).toBeTruthy();
      expect(a, name).toBeTruthy();
      expect({ limit: x.creditLimit, days: x.creditDays, period: x.creditPeriod, owes: x.owes, overdue: x.overdue }, `${name}: limit, days, period, owes, overdue`)
        .toEqual({ limit: a.limit, days: a.days, period: a.period, owes: a.outstanding, overdue: a.overdue.amount });
      const c = cell(x);
      if (!a.limit) { expect(c, name).toEqual({ noCredit: x.kind === 'dealer', noLimit: x.kind !== 'dealer' }); continue; }
      if (a.period === 'monthly') { expect(c.monthly, name).toBe(true); continue; }
      expect({ over: c.over, near: c.near }, `${name}: over, near`).toEqual({ over: a.over, near: a.near });
      if (c.left !== null) expect(c.left, `${name}: left`).toBe(a.available);
      if (c.over) expect(c.overBy, `${name}: over by`).toBe(-a.available);
      if (c.near) expect(c.pct, `${name}: used`).toBe(a.usedPct);
    }
    // The cases behind it.
    expect(cell(list['Near Dealer'])).toMatchObject({ near: true, pct: 85 });
    expect(cell(list['Over Dealer'])).toMatchObject({ over: true, overBy: 1000000 });
    expect(cell(list['No Limit Dealer'])).toEqual({ noCredit: true, noLimit: false });
    expect(list['Ahead Dealer']).toMatchObject({ owes: -1000000, creditLimit: 3000000 });
    expect(row(acc, `company:${P.ahead.id}`)).toMatchObject({ outstanding: -1000000, used: 0, available: 3000000, over: false, near: false });
    expect(cell(list['Ahead Dealer']).left).toBe(3000000);
    expect(list['Off Dealer']).toMatchObject({ status: 'disabled', creditLimit: 1100000, creditDays: 6 });
    expect(row(acc, `company:${P.off.id}`)).toMatchObject({ active: false, limit: 1100000, days: 6 });
    // A monthly limit counts what was bought on credit this month; the partner's own sheet says the same.
    const kavi = row(acc, `company:${P.kavi.id}`);
    expect(kavi).toMatchObject({ period: 'monthly', limit: 20000000, used: 5000000 });
    expect(ok(await get(org, `/partners/network/${P.kavi.id}`)).companyCredit).toMatchObject({ creditPeriod: 'monthly', creditLimit: 20000000, boughtThisMonth: kavi.used });
  });

  it('Owes us › overdue is every overdue bill, as Credit accounts counts it: not cut at 50 bills, and not narrowed to one branch', async () => {
    const acc = await accounts(org, { kind: 'company' });
    expect(row(acc, `company:${P.many.id}`).overdue).toEqual({ n: 52, amount: 520000 });
    expect((await network())['Many Bills Traders'].overdue).toBe(520000);
    // Someone held to East, and the Super Admin viewing East, read the same figures for a dealer whose bills are North's.
    for (const [name, list] of [['held to East', await network(eastAdmin)], ['viewing East', await network(org, east.id)]]) {
      expect(list['Over Dealer'].overdue, name).toBe(row(acc, `company:${P.over.id}`).overdue.amount);
      expect(list['Over Dealer'].overdue, name).toBe(4000000);
      expect(list['Many Bills Traders'].overdue, name).toBe(520000);
    }
    // The partner's own pages say the same as the company's: all 52 of its overdue bills, not the first 50.
    const own = await tradeLogin(org, P.many.id, 'Person at Many Bills');
    expect(ok(await api.get(`${V}/portal/finance/credit`).set(own.auth)).accounts[0].overdue).toEqual({ n: 52, amount: 520000 });
    expect(ok(await api.get(`${V}/portal/trade/summary`).set(own.auth)).company.overdue).toEqual({ count: 52, amount: 520000 });
  });

  it('Their credit, the vendor’s own page and Credit accounts say the same for a vendor with a login, follow the company default, and say nothing for an archived one', async () => {
    const dflt = ok(await api.get(`${V}/billing/settings`).set(org.auth)).vendorCredit.defaultLimit;
    const check = async () => {
      const listed = await vendorList();
      const acc = await accounts(org, { kind: 'vendor' });
      for (const v of [VE.portal, VE.portalDef]) {
        const x = listed[v.name];
        const c = await vendorCredit(org, v.id);
        const a = row(acc, `vendor:${v.id}`);
        expect({ limit: x.creditLimit, days: x.creditDays, isDefault: x.creditIsDefault }, `${v.name}: the list`).toEqual({ limit: c.limit, days: c.days, isDefault: c.isDefault });
        expect({ limit: a.limit, days: a.days, isDefault: a.isDefault }, `${v.name}: Credit accounts`).toEqual({ limit: c.limit, days: c.days, isDefault: c.isDefault });
        expect({ used: a.used, available: a.available, over: a.over, near: a.near }, `${v.name}: the figures`).toEqual({ used: c.after, available: c.available, over: c.over, near: c.near });
      }
      return listed;
    };
    let listed = await check();
    expect(listed['Portal Default Vendor']).toMatchObject({ creditLimit: dflt, creditIsDefault: true });
    expect(listed['Portal Vendor']).toMatchObject({ creditLimit: 10000000, creditIsDefault: false });
    // The company changes its default: the vendor with no limit of its own follows it, on all three; the one with its own does not.
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ vendorCredit: { defaultLimit: 800000 } }));
    listed = await check();
    expect(listed['Portal Default Vendor']).toMatchObject({ creditLimit: 80000000, creditIsDefault: true });
    expect(listed['Portal Vendor']).toMatchObject({ creditLimit: 10000000 });
    ok(await patchVendor(org, VE.portalDef.id, { creditDays: 27 }));
    expect((await check())['Portal Default Vendor']).toMatchObject({ creditDays: 27 });
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ vendorCredit: { defaultLimit: dflt / 100 } }));
    // A vendor with a login that is archived afterwards: the company no longer has its terms, so the list does not show the default as its credit.
    const gone = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Gone Vendor', phone: '9840094099', creditLimit: 100000, creditDays: 9 }), 201);
    await vendorLogin(org, gone.id, 'Person at Gone Vendor');
    expect((await api.delete(`${V}/billing/vendors/${gone.id}`).set(org.auth)).status).toBeLessThan(300);
    const item = Object.values(await vendorList()).find((x) => x.vendorId === gone.id);
    expect(item).toBeTruthy();
    expect(item.creditLimit).toBeNull();
    expect(item.creditDays).toBeNull();
    expect(item.creditIsDefault).toBe(false);
    expect(item.vendorActive).toBe(false);
  });

  it('what Credit accounts counts as ordered on credit is the whole company’s, as the vendor’s own page counts it, whoever looks', async () => {
    const whole = await vendorCredit(org, VE.def.id);
    expect(whole.committed).toBe(10000000);
    for (const [name, who, branch] of [['held to East', eastAdmin, null], ['viewing East', org, east.id]]) {
      const a = row(await accounts(who, { kind: 'vendor' }, branch), `vendor:${VE.def.id}`);
      const req = api.get(`${V}/procure/vendors/${VE.def.id}/credit`).set(who.auth);
      const c = ok(branch ? await req.set('X-Branch', branch) : await req);
      expect({ committed: a.committed, used: a.used, available: a.available }, name).toEqual({ committed: c.committed, used: c.after, available: c.available });
      expect(a.committed, name).toBe(whole.committed);
    }
  });

  it('a bill due today is not overdue on the vendor list, the vendor’s own page or Credit accounts: all three count from the day after', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Due Day Vendor', phone: '9840094200', creditLimit: 500000 }), 201);
    await vendorLogin(org, v.id, 'Person at Due Day Vendor');
    const day = (offset) => new Date(Date.now() + 5.5 * 3600e3 + offset * DAY).toISOString().slice(0, 10); // a day in India time
    const bill = async (rupees, dueDate) => ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: v.id, dueDate, items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }] }), 201);
    await bill(1000, day(0)); // due today: not late yet
    await bill(2000, day(-1)); // due yesterday: late
    const listed = (await vendorList())['Due Day Vendor'];
    const own = await vendorCredit(org, v.id);
    const account = row(await accounts(org, { kind: 'vendor' }), `vendor:${v.id}`);
    expect(own.overdue).toEqual({ count: 1, amount: 200000 });
    expect(account.overdue).toEqual({ n: 1, amount: 200000 });
    expect(listed.overdue).toEqual({ count: 1, amount: 200000 });
  });

  // ----------------------------------------------------------------------------------------------
  // What is kept and told afterwards
  // ----------------------------------------------------------------------------------------------
  it('each save keeps who, before and after, and why, and is audited once', async () => {
    const auditsOf = async (action, id) => (await audits(action, id)).length;
    const a0 = await auditsOf('customer.credit', P.near.customerId);
    ok(await putProfile(org, P.near.customerId, { creditLimit: 120000, creditDays: 20, reason: 'Season' }));
    const company = (await history({ kind: 'company', customerId: P.near.customerId })).at(-1);
    expect(company).toMatchObject({ why: 'edit', from: { limit: 10000000, days: 15 }, to: { limit: 12000000, days: 20 }, note: 'Season', byName: org.user.name });
    expect([String(company.partnerId), String(company.byId)]).toEqual([P.near.id, String(org.user.id)]);
    expect(await auditsOf('customer.credit', P.near.customerId)).toBe(a0 + 1);
    // Saved again with the same values: an audit row for the save, and no change to keep.
    const h = (await history({ kind: 'company', customerId: P.near.customerId })).length;
    ok(await putProfile(org, P.near.customerId, { creditLimit: 120000, creditDays: 20, reason: 'Again' }));
    expect((await history({ kind: 'company', customerId: P.near.customerId })).length).toBe(h);
    expect(await auditsOf('customer.credit', P.near.customerId)).toBe(a0 + 2);

    const l0 = await auditsOf('partner.link_update', L.near.id);
    ok(await patchLink(org, L.near.id, { creditLimit: 60000, reason: 'Good payer' }));
    expect((await history({ linkId: L.near.id })).at(-1)).toMatchObject({ kind: 'network', why: 'edit', from: { limit: 5000000, days: 20 }, to: { limit: 6000000, days: 20 }, note: 'Good payer', byName: org.user.name });
    const linkLog = (await audits('partner.link_update', L.near.id)).at(-1);
    expect(await auditsOf('partner.link_update', L.near.id)).toBe(l0 + 1);
    expect(linkLog).toMatchObject({ userName: org.user.name });
    expect(linkLog.summary).toBe('Changed the credit terms of Kavi Distributors → Near Dealer: limit ₹50,000 to ₹60,000 (Good payer)');

    const v0 = await auditsOf('vendor.update', VE.own.id);
    ok(await patchVendor(org, VE.own.id, { creditLimit: 250000, creditDays: 20 }));
    expect((await history({ vendorId: VE.own.id })).at(-1)).toMatchObject({ why: 'edit', from: { limit: 20000000, days: 15 }, to: { limit: 25000000, days: 20 }, byName: org.user.name });
    expect(await auditsOf('vendor.update', VE.own.id)).toBe(v0 + 1);
    expect((await audits('vendor.update', VE.own.id)).at(-1).changes).toMatchObject({ creditLimit: { from: 20000000, to: 25000000 }, creditDays: { from: 15, to: 20 } });
  });

  it('a vendor on the company default has the default in its history, as the Credit accounts page showed it', async () => {
    const dflt = ok(await api.get(`${V}/billing/settings`).set(org.auth)).vendorCredit.defaultLimit;
    expect(dflt).toBeGreaterThan(0);
    ok(await patchVendor(org, VE.def.id, { creditLimit: 200000 }));
    ok(await patchVendor(org, VE.def.id, { creditDays: 30 }));
    ok(await patchVendor(org, VE.def.id, { creditLimit: 0 }));
    const rows = await history({ vendorId: VE.def.id });
    expect(rows.map((x) => [x.from.limit, x.to.limit, x.from.days, x.to.days])).toEqual([[dflt, 20000000, 0, 0], [20000000, 20000000, 0, 30], [20000000, dflt, 30, 30]]);
    // An own limit equal to the default is no change in force.
    ok(await patchVendor(org, VE.def.id, { creditLimit: dflt / 100 }));
    expect(await history({ vendorId: VE.def.id })).toHaveLength(3);
    ok(await patchVendor(org, VE.def.id, { creditLimit: 0, creditDays: 0 }));
  });

  it('what the company decides reaches the partner as the company, never as one of its staff', async () => {
    // A hand edit by staff, a hand edit by the distributor, and a request the company decides.
    ok(await patchLink(org, L.near.id, { creditLimit: 70000, reason: 'Internal: he is slow to pay' }));
    ok(await api.patch(`${V}/portal/trade/dealers/${L.near.id}`).set(distLogin.auth).send({ creditLimit: 65000, reason: 'Paid early' }));
    ok(await putProfile(org, P.near.customerId, { creditLimit: 130000, reason: 'Internal: owner asked' }));
    const asked = ok(await api.post(`${V}/portal/finance/credit-requests`).set(dealerLogin.auth).send({ provider: 'company', additional: 10000, reason: 'Festival stock' }), 201);
    ok(await api.post(`${V}/finance/credit-requests/${asked.id}/decide`).set(org.auth).send({ decision: 'approve', note: 'Approved for the season' }));
    const staffNames = [org.user.name, finance.email, 'finance'];
    const view = await portalHistory(dealerLogin);
    expect(view.length).toBeGreaterThanOrEqual(4);
    for (const h of view) for (const s of staffNames) expect(`${h.byName} ${h.note}`, JSON.stringify(h)).not.toContain(s);
    // A hand edit by the company: the company is named, and the staff's own reason stays on the staff side.
    const byStaff = view.filter((h) => h.why === 'edit' && h.byName === tenantName);
    expect(byStaff.length).toBeGreaterThanOrEqual(2);
    for (const h of byStaff) expect(h.note).toBe('');
    // The distributor's own change, and the decision of a request: the reasons are for the partner to read.
    expect(view.filter((h) => h.note === 'Paid early')).toEqual([expect.objectContaining({ why: 'edit', byName: 'Kavi Distributors' })]);
    expect(view.filter((h) => h.note === 'Approved for the season')).toEqual([expect.objectContaining({ why: 'request', byName: tenantName })]);
    // The distributor reads the same of the company's changes of its dealers' terms.
    const dist = await portalHistory(distLogin);
    for (const h of dist) for (const s of staffNames) expect(`${h.byName} ${h.note}`, JSON.stringify(h)).not.toContain(s);
    expect(dist.some((h) => h.byName === tenantName && h.note === '')).toBe(true);
    // Staff still read who did it, and why.
    const staff = ok(await get(org, '/finance/credit-history', { linkId: L.near.id })).items;
    expect(staff.find((h) => h.note === 'Internal: he is slow to pay')).toMatchObject({ byName: org.user.name, auto: false });
    // None of the notices the partners hold names a member of staff.
    for (const who of [dealerLogin, distLogin, vendorPortalLogin, vendorPortalDefLogin]) {
      for (const n of await Notification.find({ tenantId, userId: who.id }).lean()) for (const s of staffNames) expect(`${n.title} ${n.body}`).not.toContain(s);
    }
  });

  it('a limit put below what is owed tells the buyers once for each crossing, with true figures; days, the same limit and a higher limit tell nobody', async () => {
    const id = org.user.id;
    const count = async () => (await told(id, 'vendor.credit')).length;
    const start = await count();
    const limit = (rupees) => patchVendor(org, VE.near.id, { creditLimit: rupees });
    ok(await limit(90000)); // 75,000 of 90,000: 83%, near
    expect(await count()).toBe(start + 1);
    const near = (await told(id, 'vendor.credit')).at(-1);
    expect(near.title).toBe("83% of Near Vendor's credit limit is used");
    expect(near.body).toMatch(/₹75,000 owed or ordered on credit against a limit of ₹90,000: ₹15,000 left/);
    ok(await limit(90000)); // the same limit
    ok(await limit(80000)); // still near
    expect(await count()).toBe(start + 1);
    ok(await limit(70000)); // 75,000 of 70,000: over
    expect(await count()).toBe(start + 2);
    const over = (await told(id, 'vendor.credit')).at(-1);
    expect(over.title).toBe("Over Near Vendor's credit limit");
    expect(over.body).toMatch(/₹75,000 owed or ordered on credit against a limit of ₹70,000: ₹5,000 over/);
    ok(await limit(200000)); // higher
    ok(await patchVendor(org, VE.near.id, { creditDays: 30 })); // days only
    expect(await count()).toBe(start + 2);
    ok(await limit(70000)); // a new crossing
    expect(await count()).toBe(start + 3);
    ok(await limit(100000));
    // The history holds each limit in force.
    expect((await history({ vendorId: VE.near.id })).map((x) => x.to.limit)).toEqual([9000000, 8000000, 7000000, 20000000, 20000000, 7000000, 10000000]);
  });

  it('changing terms by hand tells no partner anything', async () => {
    const logins = [dealerLogin.id, distLogin.id, vendorPortalLogin.id, vendorPortalDefLogin.id];
    const before = await Notification.countDocuments({ tenantId, userId: { $in: logins } });
    ok(await putProfile(org, P.kavi.customerId, { creditLimit: 200000, creditDays: 28, creditPeriod: 'monthly' }));
    ok(await patchLink(org, L.over.id, { creditDays: 11 }));
    ok(await patchVendor(org, VE.portalDef.id, { creditDays: 22 }));
    expect(await Notification.countDocuments({ tenantId, userId: { $in: logins } })).toBe(before);
  });

  // ----------------------------------------------------------------------------------------------
  // Cost
  // ----------------------------------------------------------------------------------------------
  it('the partner lists make the same number of database calls for more partners', async () => {
    await network(); // warm-up: the partner codes are made once
    const n1 = await queriesFor(() => network());
    const v1 = await queriesFor(() => vendorList());
    const a1 = await queriesFor(() => accounts(org, { limit: 5 }));
    for (let i = 0; i < 4; i += 1) {
      const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: `Cost Dealer ${i}`, phone: `984009510${i}`, company: `Cost Dealer ${i}` }), 201);
      ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
      ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: c.id, date: ago(30), dueDate: ago(5), items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
    }
    for (let i = 0; i < 3; i += 1) {
      const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: `Cost Vendor ${i}`, phone: `984009520${i}` }), 201);
      await vendorLogin(org, v.id, `Person at Cost Vendor ${i}`);
    }
    await network();
    const n2 = await queriesFor(() => network());
    const v2 = await queriesFor(() => vendorList());
    const a2 = await queriesFor(() => accounts(org, { limit: 25 }));
    expect(n2, `the partner list: ${n1} calls for 8 partners, ${n2} for 12`).toBeLessThanOrEqual(n1 + 1);
    expect(v2, `the vendors with a login: ${v1} calls before, ${v2} with 3 more`).toBeLessThanOrEqual(v1 + 1);
    expect(a2, `credit accounts: ${a1} calls for a page of 5, ${a2} for 25`).toBeLessThanOrEqual(a1 + 1);
  });

  // ----------------------------------------------------------------------------------------------
  // Saves of one row at the same moment
  // ----------------------------------------------------------------------------------------------
  it('saves of one row at the same moment: all are kept, the last write stands, and nothing is corrupt', async () => {
    const paise = [60000, 70000, 80000].map((n) => n * 100);
    const since = new Date();
    const run = async (calls, read, filter, action, entityId) => {
      const res = await Promise.all(calls);
      expect(res.map((r) => r.status), JSON.stringify(res.map((r) => r.body?.error))).toEqual([200, 200, 200]);
      expect(paise).toContain(await read());
      const rows = await CreditChange.find({ tenantId, ...filter, createdAt: { $gte: since } }).lean();
      expect(rows).toHaveLength(3);
      for (const r of rows) {
        expect(paise).toContain(r.to.limit);
        expect(Number.isInteger(r.from.limit)).toBe(true);
        expect(r.from.limit === r.to.limit && r.from.days === r.to.days).toBe(false);
      }
      expect(await AuditLog.countDocuments({ tenantId, action, entityId, createdAt: { $gte: since } })).toBe(3);
    };
    await run(paise.map((n) => putProfile(org, P.ahead.customerId, { creditLimit: n / 100 })), async () => (await BillingProfile.findOne({ tenantId, customerId: P.ahead.customerId }).lean()).creditLimit,
      { kind: 'company', customerId: P.ahead.customerId }, 'customer.credit', P.ahead.customerId);
    await run(paise.map((n) => patchLink(org, L.over.id, { creditLimit: n / 100 })), async () => (await TradeLink.findOne({ tenantId, _id: L.over.id }).lean()).creditLimit,
      { linkId: L.over.id }, 'partner.link_update', L.over.id);
    await run(paise.map((n) => patchVendor(org, VE.own.id, { creditLimit: n / 100 })), async () => (await Vendor.findOne({ tenantId, _id: VE.own.id }).lean()).creditLimit,
      { vendorId: VE.own.id }, 'vendor.update', VE.own.id);
  }, 60000);

  // ----------------------------------------------------------------------------------------------
  // A monthly limit is the whole company's, whoever looks (last: it moves a partner's bills to another branch)
  // ----------------------------------------------------------------------------------------------
  it('a monthly limit counts what was bought on credit in every branch: the same for the Super Admin, for someone held to another branch and for the partner’s sheet', async () => {
    await BillingDoc.updateMany({ tenantId, customerId: P.kavi.customerId }, { $set: { branchId: north.id } });
    const whole = row(await accounts(org, { kind: 'company' }), `company:${P.kavi.id}`);
    expect(whole).toMatchObject({ period: 'monthly', used: 5000000 });
    for (const [name, who, branch] of [['held to East', eastAdmin, null], ['viewing East', org, east.id]]) {
      expect(row(await accounts(who, { kind: 'company' }, branch), `company:${P.kavi.id}`).used, name).toBe(whole.used);
    }
    expect(ok(await get(eastAdmin, `/partners/network/${P.kavi.id}`)).companyCredit.boughtThisMonth).toBe(whole.used);
    // The same count is what holds the limit when the next invoice is raised: someone held to East cannot take the partner over it
    // because the bills were written in North (₹50,000 bought + ₹1,60,000 is over the ₹2,00,000 a month; ₹1,00,000 is not).
    const check = async (amount) => ok(await get(eastAdmin, '/billing/credit-check', { customerId: P.kavi.customerId, amount }));
    expect(await check(160000)).toMatchObject({ overLimit: true, period: 'monthly', monthly: { used: whole.used } });
    expect(await check(100000)).toMatchObject({ overLimit: false, monthly: { used: whole.used } });
  });

  it('the overdue bills that stop a new invoice are the whole company’s too: someone held to East is stopped by bills written in North, and sees the same count as the Super Admin', async () => {
    await BillingDoc.updateMany({ tenantId, customerId: P.many.customerId }, { $set: { branchId: north.id } });
    ok(await putProfile(org, P.many.customerId, { creditLimit: 100000, creditDays: 30, blockOverdue: true }));
    const check = async (who) => ok(await get(who, '/billing/credit-check', { customerId: P.many.customerId, amount: 100 }));
    const whole = await check(org);
    expect(whole).toMatchObject({ overdueBlock: true, blocked: true, overdue: { n: 52, amount: 52 * 10000 } });
    const held = await check(eastAdmin);
    expect(held).toMatchObject({ overdueBlock: true, blocked: true, overdue: { n: 52, amount: 52 * 10000 } });
    // Only the count and the money: the bills themselves (their numbers) stay with the branch that wrote them.
    expect(held.overdue.bills).toEqual([]);
    expect(whole.overdue.bills).toHaveLength(5);
  });
});

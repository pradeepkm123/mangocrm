import { describe, it, expect, beforeAll, vi } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Vendor, Purchase } from '../src/modules/billing-plus/model.js';
import { CreditLimitRequest, PurchaseOrder, VendorClaim } from '../src/modules/procure/models.js';
import { purchasingAuditHidden, PURCHASING_AUDIT_ACTIONS, VENDOR_AUDIT_ACTIONS } from '../src/modules/procure/audit-scope.js';

useTestApp();
// Many calls in a test, and the suite runs beside others: the default 30 s is not enough on a busy machine.
vi.setConfig({ testTimeout: 180000, hookTimeout: 180000 });

/**
 * The second look at the owner's vendor story, as someone who wants to break it (docs/VENDOR_SCM_PLAN.md, decisions 4 and 6):
 * the credit limit cannot be slipped under (a bill of an order edited upward, an order moved to another vendor, many small
 * orders at once, a request decided twice), and the vendor's invoice and courier are read by that vendor and the company's
 * buyers only, in every place a company login or another login can look: the dashboard's recent activity, the audit viewer,
 * the staff report, files, the serial search, and the lists.
 */

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

async function portalLogin(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('the credit limit cannot be slipped under', () => {
  let org, tenantId, finance, sales;
  const vendor = async (body) => ok(await api.post(`${V}/billing/vendors`).set(org.auth).send(body), 201);
  const order = (vendorId, rupees, terms = 'credit', extra = {}, qty = 1) => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId, terms, items: [{ name: 'Camera', qty, unitPrice: rupees, gstRate: 0 }], ...extra });
  const bill = (vendorId, rupees) => api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId, items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }] });
  const credit = async (vendorId) => ok(await api.get(`${V}/procure/vendors/${vendorId}/credit`).set(org.auth));
  const edit = (id, body) => api.patch(`${V}/billing/purchases/${id}`).set(org.auth).send(body);
  const lot = (rupees) => [{ name: 'Camera', qty: 1, unitPrice: rupees, gstRate: 0 }];
  /** An order received and billed: its bill. */
  const billed = async (vendorId, rupees, qty = 1) => {
    const o = ok(await order(vendorId, rupees, 'credit', {}, qty), 201);
    const got = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty }] }));
    expect(got.status).toMatch(/received|billed/);
    const b = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({}), 201);
    return { order: o, bill: b.bill || b };
  };

  beforeAll(async () => {
    org = await newOrg('Security credit');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    finance = await addMember(org, 'finance');
    sales = await addMember(org, 'sales_executive');
  });

  it('a bill made from an order cannot be edited past the limit, and the order\'s own room is not taken twice', async () => {
    const v = await vendor({ name: 'Edit Vendor', phone: '9840075001', creditLimit: 100000 });
    const { bill: b } = await billed(v.id, 90000);
    expect((await credit(v.id)).used).toBe(9000000);

    // The bill made bigger by the typist: 9,00,000 on a limit of 1,00,000 is refused, and nothing changed.
    const big = await edit(b.id, { items: lot(900000) });
    expect(big.status).toBe(409);
    expect(big.body.error.code).toBe('CREDIT_LIMIT');
    expect(big.body.error.details.credit).toMatchObject({ limit: 10000000, adding: 81000000, room: 1000000 });
    expect((await Purchase.findOne({ tenantId, _id: b.id }).lean()).totals.grandTotal).toBe(9000000);
    expect((await credit(v.id)).used).toBe(9000000);

    // Within the room left (1,00,000 - 90,000 = 10,000): fine; one rupee past it: refused.
    expect((await edit(b.id, { items: lot(95000) })).status).toBe(200);
    const past = await edit(b.id, { items: lot(100001) });
    expect(past.status).toBe(409);
    expect(past.body.error.code).toBe('CREDIT_LIMIT');
    expect((await credit(v.id)).used).toBe(9500000);
    // Down is never refused, and neither is a change that does not make the bill bigger (a note, the bill number).
    expect((await edit(b.id, { items: lot(80000) })).status).toBe(200);
    expect((await edit(b.id, { billNo: 'VENDOR-77' })).status).toBe(200);
    expect((await credit(v.id)).used).toBe(8000000);
  });

  it('what the order itself still holds unbilled is room it already took: a part-received order\'s bill may grow into it, not beyond it', async () => {
    const v = await vendor({ name: 'Part Vendor', phone: '9840075002', creditLimit: 150000 });
    // 2 units at 60,000 on credit (1,20,000); one comes and is billed (60,000); 60,000 stays counted as ordered.
    const o = ok(await order(v.id, 60000, 'credit', {}, 2), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty: 1 }] }));
    const b = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({}), 201).bill;
    expect(b.grandTotal).toBe(6000000);
    expect((await credit(v.id)).after).toBe(12000000);
    // 70,000 on the bill: the extra 10,000 is taken from the order's unbilled 60,000: nothing new is owed.
    expect((await edit(b.id, { items: lot(70000) })).status).toBe(200);
    expect((await credit(v.id)).after).toBe(12000000);
    // Up to the order's whole value (1,20,000): still nothing new. Past it, the bill is owed beyond what the order took, and that binds.
    expect((await edit(b.id, { items: lot(120000) })).status).toBe(200);
    expect((await credit(v.id)).after).toBe(12000000);
    expect((await edit(b.id, { items: lot(150000) })).status).toBe(200); // exactly the limit
    expect((await credit(v.id)).after).toBe(15000000);
    const beyond = await edit(b.id, { items: lot(150001) });
    expect(beyond.status).toBe(409);
    expect(beyond.body.error.code).toBe('CREDIT_LIMIT');
    expect((await credit(v.id)).after).toBe(15000000);
  });

  it('a bill made from an order stays with the order\'s vendor; a bill typed in that is moved is checked against the vendor it goes to', async () => {
    const a = await vendor({ name: 'Origin Vendor', phone: '9840075003', creditLimit: 100000 });
    const z = await vendor({ name: 'Target Vendor', phone: '9840075004', creditLimit: 100000 });
    const { bill: b } = await billed(a.id, 50000);
    const move = await edit(b.id, { vendorId: z.id });
    expect(move.status).toBe(409);
    expect((await Purchase.findOne({ tenantId, _id: b.id }).lean()).vendorId.toString()).toBe(a.id);
    expect((await credit(z.id)).used).toBe(0);

    const typed = ok(await bill(a.id, 20000), 201);
    expect((await edit(typed.id, { vendorId: z.id, items: lot(900000) })).status).toBe(409);
    expect((await edit(typed.id, { vendorId: z.id })).status).toBe(200);
    expect((await credit(z.id)).used).toBe(2000000);
  });

  it('many small orders at once, or an order and a bill at once, can never add up past the limit', async () => {
    const v = await vendor({ name: 'Crowd Vendor', phone: '9840075005' }); // the default: Rs 5,00,000
    const res = await Promise.all(Array.from({ length: 14 }, () => order(v.id, 50000)));
    const made = res.filter((r) => r.status === 201).length;
    expect(res.filter((r) => r.status === 409).every((r) => r.body.error.code === 'CREDIT_LIMIT')).toBe(true);
    expect(made + res.filter((r) => r.status === 409).length).toBe(14);
    expect(made).toBe(10); // 10 x 50,000 = 5,00,000 exactly; the rest are refused
    expect((await credit(v.id)).after).toBe(50000000);

    const w = await vendor({ name: 'Race Vendor', phone: '9840075006', creditLimit: 100000 });
    const two = await Promise.all([order(w.id, 60000), bill(w.id, 60000)]);
    expect(two.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await credit(w.id)).after).toBe(6000000);
  });

  it('cancelling or declining an order gives its room back once; a declined or cancelled order is not counted again', async () => {
    const v = await vendor({ name: 'Release Vendor', phone: '9840075007', creditLimit: 100000 });
    const o = ok(await order(v.id, 80000), 201);
    expect((await credit(v.id)).committed).toBe(8000000);
    expect((await order(v.id, 30000)).status).toBe(409);
    ok(await api.post(`${V}/procure/orders/${o.id}/cancel`).set(org.auth));
    expect((await credit(v.id)).committed).toBe(0);
    // Again: nothing more happens (the order is read back as it is), and its room is not given back twice.
    expect((await api.post(`${V}/procure/orders/${o.id}/cancel`).set(org.auth)).status).toBe(200);
    expect((await credit(v.id)).committed).toBe(0);
    expect((await credit(v.id)).available).toBe(10000000);
    expect((await order(v.id, 30000)).status).toBe(201);

    const w = await vendor({ name: 'Decline Vendor', phone: '9840075008', creditLimit: 100000 });
    const login = await portalLogin(org, `vendor/${w.id}`, 'Decline login');
    const d = ok(await order(w.id, 70000), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${d.id}/decline`).set(login.auth).send({ reason: 'Out of stock' }));
    expect((await credit(w.id)).committed).toBe(0);
    expect((await api.post(`${V}/portal/vendor/orders/${d.id}/decline`).set(login.auth).send({ reason: 'again' })).status).toBe(409);
    expect((await credit(w.id)).committed).toBe(0);
    expect((await PurchaseOrder.findOne({ tenantId, _id: d.id }).lean()).status).not.toBe('open');
  });

  it('a limit request: only the vendor it is for answers it, once; a company login cannot answer it; a raise needs vendors.edit', async () => {
    const v = await vendor({ name: 'Ask Vendor', phone: '9840075009', creditLimit: 100000 });
    const other = await vendor({ name: 'Bystander Vendor', phone: '9840075010', creditLimit: 100000 });
    const mine = await portalLogin(org, `vendor/${v.id}`, 'Ask login');
    const theirs = await portalLogin(org, `vendor/${other.id}`, 'Bystander login');
    const ask = (who, vendorId, body) => api.post(`${V}/procure/vendors/${vendorId}/credit-requests`).set(who.auth).send(body);

    expect((await ask(sales, v.id, { additional: 50000 })).status).toBe(403);
    expect((await ask(org, v.id, { additional: 0 })).status).toBe(422);
    expect((await ask(org, v.id, { additional: -5 })).status).toBe(422);
    expect((await ask(org, v.id, { additional: 'lots' })).status).toBe(422);
    expect((await ask(org, v.id, { additional: 1e12 })).status).toBe(422);
    // Two raises at once: one request waits, the other is told so.
    const both = await Promise.all([ask(org, v.id, { additional: 50000, reason: 'Big season' }), ask(finance, v.id, { additional: 90000 })]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const req = both.find((r) => r.status === 201).body.data;
    expect(req.requestedLimit).toBe(req.currentLimit + req.additional);

    const decide = (who, body) => api.post(`${V}/portal/vendor/credit-requests/${req.id}/decide`).set(who.auth).send(body);
    expect((await decide(org, { decision: 'approve' })).status).toBe(403); // a company login is not the vendor
    expect((await decide(finance, { decision: 'approve' })).status).toBe(403);
    expect((await decide(theirs, { decision: 'approve' })).status).toBe(404); // another vendor's request does not exist for it
    expect((await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditLimit).toBe(10000000);
    // Approve and reject at the same moment: one answer stands, the limit is the one it says.
    const race = await Promise.all([decide(mine, { decision: 'approve' }), decide(mine, { decision: 'reject', note: 'No' })]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    const stored = await CreditLimitRequest.findOne({ tenantId, _id: req.id }).lean();
    const limit = (await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditLimit;
    expect(limit).toBe(stored.status === 'approved' ? req.requestedLimit : 10000000);
    expect((await decide(mine, { decision: 'approve' })).status).toBe(409); // not a third time
  });

  it('the vendor\'s own limit is the only way its limit moves while it has a portal: staff cannot edit it, whatever else they send', async () => {
    const v = await vendor({ name: 'Locked Vendor', phone: '9840075011', creditLimit: 100000 });
    await portalLogin(org, `vendor/${v.id}`, 'Locked login');
    const r = await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ creditLimit: 99999999 });
    expect(r.status).toBe(409);
    expect((await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditLimit).toBe(10000000);
    // The counter behind the atomic check is not something a request can write.
    await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ name: 'Locked Vendor 2', creditGate: -99999, creditLimitEffective: 1 });
    const row = await Vendor.findOne({ tenantId, _id: v.id }).select('+creditGate creditLimit name').lean();
    expect(row.name).toBe('Locked Vendor 2');
    expect(row.creditLimit).toBe(10000000);
    expect(row.creditGate || 0).toBeGreaterThanOrEqual(0);
    void VendorClaim;
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Who reads the vendor's invoice and courier: that vendor and the company's buyers, also where the whole log is listed
// ---------------------------------------------------------------------------------------------------------------------
describe('the vendor\'s invoice and courier are not in the lists that show everything the company did', () => {
  let org, hr, finance, auditor, sales, ram, order;
  const grant = async (who, perm) => {
    const base = ok(await api.get(`${V}/users/${who.id}/features`).set(org.auth));
    ok(await api.put(`${V}/users/${who.id}/features`).set(org.auth).send({ permissions: [...base.effective, perm] }));
  };
  const TRACES = ['RC/26-27/0001', 'BD-9001-77', 'Blue Dart', 'Chennai hub'];
  const traces = (body) => TRACES.filter((t) => JSON.stringify(body).includes(t));

  beforeAll(async () => {
    org = await newOrg('Security visibility');
    await setOrgPlan(org, 'enterprise');
    hr = await addMember(org, 'hr');
    finance = await addMember(org, 'finance');
    sales = await addMember(org, 'sales_executive');
    auditor = await addMember(org, 'sales_executive'); // may read the audit log, may not see purchasing
    await grant(auditor, 'audit.view');
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'RamCO Dealer Pvt Ltd', phone: '9840076001', creditDays: 30 }), 201);
    ram = await portalLogin(org, `vendor/${vendor.id}`, 'Ram at RamCO');
    order = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ name: 'Turret Camera', qty: 3, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${order.id}/accept`).set(ram.auth));
    const shipped = ok(await api.post(`${V}/portal/vendor/orders/${order.id}/dispatch`).set(ram.auth).send({
      carrier: 'Blue Dart', trackingNo: 'BD-9001-77', lines: [{ lineId: order.items[0].id, qty: 3, serials: ['SV-001', 'SV-002', 'SV-003'] }],
      invoiceNo: 'RC/26-27/0001', invoiceDate: new Date().toISOString().slice(0, 10), invoiceAmount: 354,
    }));
    ok(await api.post(`${V}/portal/vendor/orders/${order.id}/shipments/${shipped.shipments[0].id}/status`).set(ram.auth).send({ status: 'in_transit', note: 'At the Chennai hub' }));
  });

  it('the dashboard\'s recent activity: the buyers read the dispatch and the courier steps, HR and a reader of the audit log without purchasing do not', async () => {
    // The Super Admin and Finance (who buy) see them: the check below is not empty.
    for (const who of [org, finance]) {
      const feed = ok(await api.get(`${V}/dashboard`).set(who.auth)).activity;
      expect(feed.map((a) => a.summary).join('\n')).toMatch(/Blue Dart \(BD-9001-77\)/);
      expect(feed.map((a) => a.summary).join('\n')).toMatch(/RC\/26-27\/0001/);
    }
    // HR sees every branch's activity, but is not a buyer.
    const hrFeed = ok(await api.get(`${V}/dashboard`).set(hr.auth));
    expect(traces(hrFeed)).toEqual([]);
    expect(hrFeed.activity.map((a) => a.action).filter((x) => /^(purchase|portal|vendor)\./.test(x))).toEqual([]);
    const auditorFeed = await api.get(`${V}/dashboard`).set(auditor.auth);
    expect(traces(auditorFeed.body)).toEqual([]);
  });

  it('the audit log viewer: the buyers read the entries, someone who may read the log but may not see purchasing does not', async () => {
    const all = ok(await api.get(`${V}/audit-logs?limit=100`).set(org.auth).then((r) => ({ status: r.status, body: { data: r.body.data } }))) ;
    expect(JSON.stringify(all)).toMatch(/BD-9001-77/);
    const seen = await api.get(`${V}/audit-logs?limit=100`).set(auditor.auth);
    expect(seen.status).toBe(200);
    expect(traces(seen.body)).toEqual([]);
    expect(seen.body.data.filter((a) => /^(purchase|portal|vendor)\./.test(a.action))).toEqual([]);
    // A search cannot find them either.
    const searched = await api.get(`${V}/audit-logs?q=${encodeURIComponent('BD-9001-77')}`).set(auditor.auth);
    expect(searched.body.data).toEqual([]);
    // Someone who buys and is given the viewer reads them.
    await grant(finance, 'audit.view');
    expect(JSON.stringify((await api.get(`${V}/audit-logs?limit=100`).set(finance.auth)).body)).toMatch(/BD-9001-77/);
    void sales;
  });

  it('the notifications, the receipts, the serial search and the lists: the invoice and the courier are read by purchasing only', async () => {
    // Notifications: the buyers were told of the dispatch and of the courier step; nobody else was.
    expect(traces((await api.get(`${V}/notifications`).set(org.auth)).body).length).toBeGreaterThan(0);
    for (const who of [hr, sales, auditor]) expect(traces((await api.get(`${V}/notifications`).set(who.auth)).body)).toEqual([]);
    // The order and what hangs on it, and the invoice file: refused to everyone without purchasing.
    for (const who of [hr, sales, auditor]) {
      for (const path of [`/procure/orders/${order.id}`, `/procure/orders/${order.id}/journey`, '/procure/orders', '/procure/claims', '/procure/quotes', '/billing/purchases']) {
        const res = await api.get(`${V}${path}`).set(who.auth);
        expect(res.status, path).toBe(403);
      }
    }
    // The serial search names the vendor's dispatch, not how the parcel travelled, to billing or warranty staff.
    const unit = await api.get(`${V}/partners/serials/SV-001`).set(sales.auth);
    expect(traces(unit.body)).toEqual([]);
    // Global search is held to what the person may see.
    for (const q of ['BD-9001-77', 'Blue Dart', 'RC%2F26-27']) {
      for (const who of [hr, sales, auditor]) expect(traces((await api.get(`${V}/search?q=${q}`).set(who.auth)).body), q).toEqual([]);
    }
  });
});

describe('a request for more credit is decided against the limit it was made against', () => {
  it('when the company moves its default while a request waits, the vendor\'s approval cannot lower the limit: it is asked again', async () => {
    const org = await newOrg('Security stale request');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Stale Vendor', phone: '9840075020' }), 201); // the default: Rs 5,00,000
    const login = await portalLogin(org, `vendor/${v.id}`, 'Stale login');
    const setDefault = (rupees) => api.put(`${V}/billing/settings`).set(org.auth).send({ vendorCredit: { defaultLimit: rupees } });
    const effective = async () => ok(await api.get(`${V}/procure/vendors/${v.id}/credit`).set(org.auth)).limit;
    const ask = (additional) => api.post(`${V}/procure/vendors/${v.id}/credit-requests`).set(org.auth).send({ additional, reason: 'Season' });
    const decide = (id, body) => api.post(`${V}/portal/vendor/credit-requests/${id}/decide`).set(login.auth).send(body);

    const req = ok(await ask(100000), 201);
    expect(req).toMatchObject({ currentLimit: 50000000, requestedLimit: 60000000 });
    expect((await setDefault(800000)).status).toBe(200);
    expect(await effective()).toBe(80000000);
    // Approving "from 5,00,000 to 6,00,000" now would leave the vendor's own limit at 6,00,000, below the 8,00,000 in force: refused.
    for (const body of [{ decision: 'approve' }, { decision: 'partial', approvedLimit: 55000 }]) {
      const res = await decide(req.id, body);
      expect(res.status).toBe(409);
    }
    expect(await effective()).toBe(80000000);
    expect((await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditLimit).toBe(0);
    // Saying no is always open to it (nothing changes).
    // The company withdraws it and asks again from the limit in force; the vendor approves that one.
    ok(await api.post(`${V}/procure/credit-requests/${req.id}/withdraw`).set(org.auth));
    const again = ok(await ask(100000), 201);
    expect(again).toMatchObject({ currentLimit: 80000000, requestedLimit: 90000000 });
    expect((await decide(again.id, { decision: 'approve' })).status).toBe(200);
    expect(await effective()).toBe(90000000);
    expect((await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditLimit).toBe(90000000);
  });
});

describe('the claims of a delivery: nothing is claimed twice, whoever presses and whenever a unit turns up', () => {
  it('two presses of "Report to vendor now" at once raise one claim of each kind; a serial reported missing that arrives later on another receipt is claimed only for what is wrong with it', async () => {
    const org = await newOrg('Security claims');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Claims Vendor', phone: '9840075030' }), 201);
    const login = await portalLogin(org, `vendor/${v.id}`, 'Claims login');
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.id, terms: 'credit', items: [{ name: 'Camera', qty: 4, unitPrice: 100, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(login.auth));
    const line = o.items[0].id;
    const shipped = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(login.auth).send({ carrier: 'DTDC', trackingNo: 'DT-55', lines: [{ lineId: line, qty: 4, serials: ['CS-1', 'CS-2', 'CS-3', 'CS-4'] }] }));
    const ship = shipped.shipments[0].id;
    const receive = async (serials) => {
      const r = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: ship, inspection: true, partial: false, items: [{ lineId: line, qty: serials.length, serials }] }));
      return r.receipts[r.receipts.length - 1].id;
    };
    const first = await receive(['CS-1', 'CS-2']); // CS-3 and CS-4 did not come
    ok(await api.post(`${V}/procure/receipts/${first}/inspect`).set(org.auth).send({ units: [{ serial: 'CS-1', result: 'damaged', reason: '<img src=x onerror=alert(1)>' }, { serial: 'CS-2', result: 'passed' }] }));

    const report = (rid) => api.post(`${V}/procure/receipts/${rid}/report`).set(org.auth).send({});
    const [x, y] = await Promise.all([report(first), report(first)]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const claims = () => VendorClaim.find({ tenantId, orderId: o.id, state: { $ne: 'cancelled' } }).select('kind receiptId lines.serials').sort({ seq: 1 }).lean();
    let made = await claims();
    expect(made.map((c) => c.kind).sort()).toEqual(['damage', 'shortage']);
    expect(made.find((c) => c.kind === 'damage').lines.flatMap((l) => l.serials)).toEqual(['CS-1']);
    expect(made.find((c) => c.kind === 'shortage').lines.flatMap((l) => l.serials).sort()).toEqual(['CS-3', 'CS-4']);
    expect((await report(first)).status).toBe(409); // nothing new to report

    // CS-3 turns up later, broken.
    const second = await receive(['CS-3']);
    ok(await api.post(`${V}/procure/receipts/${second}/inspect`).set(org.auth).send({ units: [{ serial: 'CS-3', result: 'damaged', reason: '=HYPERLINK("http://evil.example","x")' }] }));
    const [p, q] = await Promise.all([report(second), report(second)]);
    expect([p.status, q.status].sort()).toEqual([201, 409]);
    made = await claims();
    // One claim more, for the damage of CS-3 only: CS-3 is not claimed missing a second time, nor CS-1 damaged a second time.
    expect(made.filter((c) => c.kind === 'damage').flatMap((c) => c.lines.flatMap((l) => l.serials)).sort()).toEqual(['CS-1', 'CS-3']);
    expect(made.filter((c) => c.kind === 'shortage')).toHaveLength(1);
    expect((await report(second)).status).toBe(409);
    expect((await report(first)).status).toBe(409);

    // The vendor reads the claims with the text as plain text (nothing is made of it): it is data, shown escaped by the page.
    const mine = ok(await api.get(`${V}/portal/vendor/claims`).set(login.auth));
    expect((mine.items || mine).length).toBe(made.length);
  });
});

describe('a branch admin is not handed a file of another branch by its id', () => {
  it('the vendor\'s invoice, an inspection photo, a claim photo and a purchase bill open for their own branch and the Super Admin, and are not found by the other branch', async () => {
    const org = await newOrg('Security branch files');
    await setOrgPlan(org, 'enterprise');
    const east = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' }), 201).id;
    const west = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'West' }), 201).id;
    const eastAdmin = await addMember(org, 'branch_admin', { branchId: east });
    const westAdmin = await addMember(org, 'branch_admin', { branchId: west });
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'RamCO Dealer Pvt Ltd', phone: '9840075040', creditDays: 30 }), 201);
    const ram = await portalLogin(org, `vendor/${v.id}`, 'Ram at RamCO');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const photo = async (who, name) => ok(await api.post(`${V}/files`).set(who.auth).field('purpose', 'grn.photo').attach('file', png, { filename: name, contentType: 'image/png' }), 201);

    // East raises the order; the vendor accepts it and dispatches with its invoice paper.
    const o = ok(await api.post(`${V}/procure/orders`).set(eastAdmin.auth).send({ vendorId: v.id, terms: 'credit', items: [{ name: 'Turret Camera', qty: 2, unitPrice: 100, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(ram.auth));
    const invoice = ok(await api.post(`${V}/portal/vendor/files`).set(ram.auth).attach('file', Buffer.from('%PDF-1.4\n% invoice\n'), { filename: 'RC-INV-1.pdf', contentType: 'application/pdf' }), 201);
    const shipped = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(ram.auth).send({
      carrier: 'Blue Dart', trackingNo: 'BD-1', lines: [{ lineId: o.items[0].id, qty: 2, serials: ['BF-1', 'BF-2'] }],
      invoiceNo: 'RC/BF/1', invoiceDate: new Date().toISOString().slice(0, 10), invoiceAmount: 200, fileIds: [invoice.id],
    }));
    // East receives it, inspects with a photo, and reports the damaged unit with another.
    const got = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(eastAdmin.auth).send({ shipmentId: shipped.shipments[0].id, inspection: true, items: [{ lineId: o.items[0].id, qty: 2, serials: ['BF-1', 'BF-2'] }] }));
    const grn = got.receipts[got.receipts.length - 1];
    const inspectPhoto = await photo(eastAdmin, 'inspect-photo.png');
    ok(await api.post(`${V}/procure/receipts/${grn.id}/inspect`).set(eastAdmin.auth).send({ units: [{ serial: 'BF-1', result: 'passed' }, { serial: 'BF-2', result: 'damaged', reason: 'Cracked' }], fileIds: [inspectPhoto.id] }));
    const claimPhoto = await photo(eastAdmin, 'claim-photo.png');
    ok(await api.post(`${V}/procure/receipts/${grn.id}/report`).set(eastAdmin.auth).send({ note: 'Cracked on arrival', fileIds: [claimPhoto.id] }), 201);
    // East files the vendor's paper bill on a purchase.
    const scan = ok(await api.post(`${V}/files`).set(eastAdmin.auth).field('purpose', 'purchase.bill').attach('file', png, { filename: 'bill-scan.png', contentType: 'image/png' }), 201);
    const entry = ok(await api.post(`${V}/billing/purchases`).set(eastAdmin.auth).send({ vendorId: v.id, items: [{ name: 'Lot', qty: 1, unitPrice: 10, gstRate: 0 }], attachmentIds: [scan.id] }), 201);

    // The record pages already refuse the other branch (the branch plugin): the files must follow.
    expect((await api.get(`${V}/procure/orders/${o.id}`).set(westAdmin.auth)).status).toBe(404);
    expect((await api.get(`${V}/procure/receipts/${grn.id}`).set(westAdmin.auth)).status).toBe(404);
    expect((await api.get(`${V}/billing/purchases/${entry.id}`).set(westAdmin.auth)).status).toBe(404);

    const files = { 'the invoice': invoice, 'the inspection photo': inspectPhoto, 'the claim photo': claimPhoto, 'the purchase bill': scan };
    for (const [what, f] of Object.entries(files)) {
      // Their own branch and the Super Admin read them (the uploader keeps its own, which is the vendor's for the invoice).
      for (const [who, login] of [['the branch admin of the order', eastAdmin], ['the Super Admin', org]]) {
        const res = await api.get(`${V}/files/${f.id}`).set(login.auth);
        expect(res.status, `${what} for ${who}`).toBe(200);
      }
      // Another branch's admin holds the permission (purchases.view) but the record is not theirs: not found, and no name or link.
      const other = await api.get(`${V}/files/${f.id}`).set(westAdmin.auth);
      expect(other.status, `${what} for the other branch`).toBe(404);
      expect(JSON.stringify(other.body)).not.toMatch(/RC-INV-1|inspect-photo|claim-photo|bill-scan|signature=|sig=|token=/i);
    }
    // And the other branch's admin cannot delete it either.
    expect((await api.delete(`${V}/files/${invoice.id}`).set(westAdmin.auth)).status).toBe(404);
  });
});

describe('the purchasing entries of the audit log leave the general readers unless the login may see purchasing', () => {
  const ctx = (...perms) => ({ permissions: new Set(perms) });
  const BOTH = { $nor: [{ action: PURCHASING_AUDIT_ACTIONS }, { action: VENDOR_AUDIT_ACTIONS }] };

  it('a buyer reads everything; vendors.view alone reads the vendor entries only; anyone else, and a missing login, neither', () => {
    expect(purchasingAuditHidden(ctx('purchases.view'))).toEqual({});
    expect(purchasingAuditHidden(ctx('purchases.view', 'audit.view'))).toEqual({});
    expect(purchasingAuditHidden(ctx('vendors.view'))).toEqual({ $nor: [{ action: PURCHASING_AUDIT_ACTIONS }] });
    expect(purchasingAuditHidden(ctx('audit.view', 'dashboard.view'))).toEqual(BOTH);
    expect(purchasingAuditHidden(ctx())).toEqual(BOTH);
    expect(purchasingAuditHidden(undefined)).toEqual(BOTH);
    expect(purchasingAuditHidden({})).toEqual(BOTH);
  });

  it('the patterns cover what the vendor flow writes, and not the rest of the log', () => {
    const written = ['purchase.order', 'purchase.order.courier', 'purchase.claim.report', 'purchase.inspect', 'purchase.receive', 'portal.order.courier', 'portal.quote.answer', 'portal.credit.decide', 'portal.claim.answer'];
    for (const action of written) expect(PURCHASING_AUDIT_ACTIONS.test(action), action).toBe(true);
    for (const action of ['vendor.credit.request', 'vendor.credit.withdraw', 'vendor.note.create', 'vendor.note.approve']) expect(VENDOR_AUDIT_ACTIONS.test(action), action).toBe(true);
    for (const action of ['auth.login', 'billing.invoice.create', 'lead.update', 'hr.leave.apply', 'user.create', 'purchased.thing', 'vendorless.x', 'my.purchase.order']) {
      expect(PURCHASING_AUDIT_ACTIONS.test(action) || VENDOR_AUDIT_ACTIONS.test(action), action).toBe(false);
    }
  });
});

describe('the credit limit is the company\'s, not each branch\'s', () => {
  it('two branch admins cannot each spend the whole limit: orders and bills of both branches count together', async () => {
    const org = await newOrg('Security branch credit');
    await setOrgPlan(org, 'enterprise');
    const east = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' }), 201).id;
    const west = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'West' }), 201).id;
    const eastAdmin = await addMember(org, 'branch_admin', { branchId: east });
    const westAdmin = await addMember(org, 'branch_admin', { branchId: west });
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Branch Vendor', phone: '9840075050', creditLimit: 100000 }), 201);
    const order = (who, rupees) => api.post(`${V}/procure/orders`).set(who.auth).send({ vendorId: v.id, terms: 'credit', items: [{ name: 'Camera', qty: 1, unitPrice: rupees, gstRate: 0 }] });
    const bill = (who, rupees) => api.post(`${V}/billing/purchases`).set(who.auth).send({ vendorId: v.id, items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }] });
    // Owed plus ordered on credit (the account's `after`), for the whole company.
    const exposure = async () => ok(await api.get(`${V}/procure/vendors/${v.id}/credit`).set(org.auth)).after;

    // East takes 60,000; West cannot take another 60,000 of the same 1,00,000, whichever way it asks for it.
    ok(await order(eastAdmin, 60000), 201);
    const refusedOrder = await order(westAdmin, 60000);
    expect(refusedOrder.status).toBe(409);
    expect(refusedOrder.body.error.code).toBe('CREDIT_LIMIT');
    expect(refusedOrder.body.error.details.credit).toMatchObject({ limit: 10000000, used: 6000000, room: 4000000 });
    expect((await bill(westAdmin, 60000)).status).toBe(409);
    // What is left (40,000) is the company's: West may take it, and then East has none.
    ok(await bill(westAdmin, 40000), 201);
    expect((await order(eastAdmin, 1)).status).toBe(409);
    expect(await exposure()).toBe(10000000);
  });
});

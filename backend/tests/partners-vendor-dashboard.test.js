import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { SerialUnit } from '../src/modules/partners/model.js';
import { ruleFor } from '../src/modules/partners/staff.js';

/**
 * A vendor's overview, GET /portal/vendor/dashboard: every block is counted from the records and equals what the page it leads to says;
 * each block is sent only to a login whose role may open that page; and it is always the login's own vendor, of the login's own company.
 * All the names and numbers here are made up.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const iso = (days) => new Date(Date.now() + days * DAY).toISOString();
/** A day in India `days` from now, YYYY-MM-DD. */
const ymd = (days) => new Date(Date.now() + 5.5 * 36e5 + days * DAY).toISOString().slice(0, 10);
const istMidnight = (ms) => Math.floor((ms + 5.5 * 36e5) / DAY);
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;

async function login(org, path, name) {
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email: mail(name.toLowerCase().replace(/\W+/g, '.')) }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, auth: bearer(acc.accessToken) };
}

describe('the vendor overview: one reply, every block counted from the records', () => {
  let org, tenantId, vendor, a, hire, cam, cable, dealer, partnerId, bills, orders;
  const dash = async (who = a) => ok(await api.get(`${V}/portal/vendor/dashboard`).set(who.auth));
  const summary = async (who = a) => ok(await api.get(`${V}/portal/vendor/summary`).set(who.auth));
  const order = async (items, extra = {}) => ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items, ...extra }), 201);
  const accept = (po) => api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(a.auth);
  const dispatch = (po, body) => api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(a.auth).send({ carrier: 'Road transport', ...body });
  const receive = (po, body) => api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send(body);
  const bill = async (rupees, { date = 0, due, name = 'Lot' } = {}) => ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, date: iso(date), dueDate: iso(due), items: [{ name, qty: 1, unitPrice: rupees, gstRate: 0 }] }), 201);
  const pay = (b, rupees) => api.post(`${V}/billing/purchases/${b.id}/payments`).set(org.auth).send({ amount: rupees, mode: 'Bank transfer' });

  beforeAll(async () => {
    org = await newOrg('Vendor overview');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme Traders', phone: '9840078001', creditDays: 30, creditLimit: 50000 }), 201);
    a = await login(org, `vendor/${vendor.id}`, 'Owner at Acme');
    partnerId = String(ok(await api.get(`${V}/auth/me`).set(a.auth)).partner.id);
    const roles = ok(await api.get(`${V}/portal/team`).set(a.auth)).roles;
    hire = async (key, name) => {
      const add = ok(await api.post(`${V}/portal/team`).set(a.auth).send({ name, email: mail(name.toLowerCase().replace(/\W+/g, '.')), roleId: roles.find((r) => r.key === key).id }), 201);
      const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
      return { id: add.id, auth: bearer(acc.accessToken) };
    };
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Coax roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer Zenith Traders', phone: '9840078003', company: 'Dealer Zenith Traders' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);

    // Six bills of Acme, made up: two not due yet (one falls due in 6 days), one 5 days late, one 35 days late, one 80 days late, one paid in full.
    bills = {
      late35: await bill(2000, { date: -40, due: -35 }),
      late5: await bill(1000, { date: -20, due: -5 }),
      later: await bill(3000, { date: -3, due: 27 }),
      soon: await bill(800, { date: -1, due: 6 }),
      paid: await bill(1200, { date: -10, due: 20 }),
      late80: await bill(5000, { date: -100, due: -80 }),
    };
    expect((await pay(bills.late35, 500)).status).toBe(201); // part paid: 1,500 left
    expect((await pay(bills.paid, 1200)).status).toBe(201);

    // Orders of Acme, each in a different place: waiting, approved, part dispatched, on the way, part received (with a claim), received (with serials), declined.
    const oWait = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }, { productId: cable.id, qty: 2, unitPrice: 200 }]);
    const oAcc = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }]);
    const oPart = await order([{ productId: cam.id, qty: 3, unitPrice: 1000 }]);
    const oWay = await order([{ productId: cam.id, qty: 2, unitPrice: 1000 }]);
    const oRecv = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }]);
    const oDecl = await order([{ productId: cam.id, qty: 1, unitPrice: 1000 }]);
    const oClaim = await order([{ productId: cam.id, qty: 2, unitPrice: 1000 }]);
    const oSale = await order([{ productId: cam.id, qty: 3, unitPrice: 1000 }]);
    orders = { oWait, oAcc, oPart, oWay, oRecv, oDecl, oClaim, oSale };
    for (const po of [oAcc, oPart, oWay, oRecv, oClaim, oSale]) expect((await accept(po)).status).toBe(200);
    expect((await api.post(`${V}/portal/vendor/orders/${oDecl.id}/decline`).set(a.auth).send({ reason: 'Out of stock until March' })).status).toBe(200);
    expect((await dispatch(oPart, { lines: [{ lineId: oPart.items[0].id, qty: 1 }], dispatchedOn: ymd(-6), expectedOn: ymd(-3) })).status).toBe(200); // late, no invoice
    expect((await dispatch(oWay, { lines: [{ lineId: oWay.items[0].id, qty: 2 }], expectedOn: ymd(4), invoiceNo: 'ACME-1' })).status).toBe(200);
    expect((await receive(oRecv, { items: [{ lineId: oRecv.items[0].id, qty: 1 }] })).status).toBe(200);
    const sent = ok(await dispatch(oClaim, { lines: [{ lineId: oClaim.items[0].id, qty: 2, serials: ['C-1', 'C-2'] }], invoiceNo: 'ACME-2' }));
    const got = ok(await receive(oClaim, { shipmentId: sent.shipments[0].id, items: [{ lineId: oClaim.items[0].id, qty: 1, serials: ['C-1'] }] }));
    expect((await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: got.receipts[0].id, kind: 'shortage', lines: [{ lineId: oClaim.items[0].id, serials: ['C-2'] }] })).status).toBe(201);
    ok(await receive(oSale, { items: [{ lineId: oSale.items[0].id, qty: 3, serials: ['V-1', 'V-2', 'V-3'] }] }));
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dealer.id, lines: [{ productId: cam.id, qty: 3, rate: 2777, serials: ['V-1', 'V-2', 'V-3'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'Road transport' }));
    await SerialUnit.updateOne({ tenantId, serial: 'V-1' }, { $set: { status: 'sold', soldAt: new Date() } }); // the dealer sold one to a customer

    // A request for quotation, a request for more credit and a message, all waiting for Acme.
    ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, askVendor: true, neededBy: ymd(10), items: [{ productId: cam.id, qty: 10 }] }), 201);
    ok(await api.post(`${V}/procure/vendors/${vendor.id}/credit-requests`).set(org.auth).send({ additional: 20000, reason: 'A big job' }), 201);
    ok(await api.post(`${V}/conversations`).set(org.auth).send({ to: { kind: 'partner', id: partnerId }, subject: 'Dates', text: 'Please confirm the dates.' }), 201);
  });

  it('the money: the same numbers as the overview, the Bills, Payments and Credit pages', async () => {
    const d = await dash();
    const s = await summary();
    const m = d.money;
    // As the overview has always counted them.
    expect(m).toMatchObject({ purchased: s.purchased, paid: s.paid, outstanding: s.outstanding, bills: s.bills, overdue: s.overdue });
    expect(m.outstanding).toBe(1500 * 100 + 1000 * 100 + 3000 * 100 + 800 * 100 + 5000 * 100);
    // The overdue total is what the Bills page marks as overdue, bill by bill.
    const page = ok(await api.get(`${V}/portal/vendor/bills?limit=100`).set(a.auth)).items;
    const late = page.filter((b) => b.overdue);
    expect(m.overdue).toEqual({ count: late.length, amount: late.reduce((x, b) => x + b.balance, 0) });
    expect(m.overdue).toEqual({ count: 3, amount: (1500 + 1000 + 5000) * 100 });
    expect(m.recentBills.map((b) => b.id)).toEqual([...page].sort((x, y) => new Date(y.date) - new Date(x.date)).slice(0, 6).map((b) => b.id));
    // By age: 5 days late, 35 days late, 80 days late, and the two not due yet.
    expect(m.age).toEqual([
      { key: 'not_due', count: 2, amount: (3000 + 800) * 100 },
      { key: 'late_1_30', count: 1, amount: 1000 * 100 },
      { key: 'late_31_60', count: 1, amount: 1500 * 100 },
      { key: 'late_over_60', count: 1, amount: 5000 * 100 },
    ]);
    // The oldest unpaid bill is the one of 100 days ago.
    expect(m.oldestUnpaid).toMatchObject({ id: bills.late80.id, balance: 5000 * 100 });
    expect(m.oldestUnpaid.days).toBe(istMidnight(Date.now()) - istMidnight(Date.now() - 100 * DAY));
    // Falling due in the next 14 days: only the bill due in 6 days.
    expect(m.dueSoon).toMatchObject({ days: 14, count: 1, amount: 800 * 100, items: [{ id: bills.soon.id, balance: 800 * 100 }] });
    // Six months, oldest first, ending with this one; the money billed and paid add up to the records.
    expect(m.months).toHaveLength(6);
    const thisMonth = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 7);
    expect(m.months[5].month).toBe(thisMonth);
    expect(m.months.reduce((x, r) => x + r.billed, 0)).toBe((2000 + 1000 + 3000 + 800 + 1200 + 5000) * 100);
    expect(m.months.reduce((x, r) => x + r.paid, 0)).toBe((500 + 1200) * 100);
    expect(m.paidThisMonth).toEqual({ amount: (500 + 1200) * 100, count: 2 });
    // The company paid the bill of 10 days ago on the day it was asked: 10 days.
    expect(m.payPace).toEqual({ days: 10, bills: 1, capped: false });
    // The latest payments are the Payments page's own first ones (each one a payment of one row here, so each is one bill's: `bills` 1, not on account).
    const paid = ok(await api.get(`${V}/portal/vendor/payments?limit=8`).set(a.auth)).items;
    expect(m.payments.map((p) => ({ id: p.id, amount: p.amount, mode: p.mode, reference: p.reference, paidAt: p.paidAt, bill: p.bill }))).toEqual(paid);
    expect(m.payments.map((p) => [p.bills, p.onAccount])).toEqual(paid.map(() => [1, false]));
    expect(m.paymentsMore).toBe(false);
    // What is owed, by its parts: the bills still open, and nothing brought forward, paid before a bill or credited here.
    expect(m.reconcile).toEqual({ opening: 0, paidBefore: 0, other: 0 });
    expect(m.credited).toBe(0);
    expect(m.ahead).toEqual({ bills: { count: 0, amount: 0, from: null }, payments: { count: 0, amount: 0, from: null } });
    // The credit: the Credit page's own account.
    const c = ok(await api.get(`${V}/portal/vendor/credit`).set(a.auth));
    expect(m.credit).toEqual({ days: c.days, limit: c.limit, isDefault: c.isDefault, available: c.available, used: c.used, committed: c.committed, after: c.after, usedPct: c.usedPct, over: c.over, near: c.near, requestWaiting: true });
    expect(m.credit.limit).toBe(5000000);
  });

  it('the orders: where each stands, what is on the way, and the same counts as the overview', async () => {
    const d = await dash();
    const s = await summary();
    const o = d.orders;
    expect(o.open).toBe(s.openOrders);
    expect(o.waiting).toBe(s.waiting);
    expect(o.quotes).toEqual({ toQuote: s.quotesWaiting, quoted: 0 });
    expect(Object.fromEntries(o.pipeline.map((x) => [x.key, x.count]))).toEqual({ waiting: 1, approved: 1, part_dispatched: 1, on_the_way: 1, part_received: 1, received: 2, billed: 0, closed: 1 });
    // The value of a stage is its orders' totals: the order of 2 cameras at ₹1,000 and 18% GST.
    expect(o.pipeline.find((x) => x.key === 'on_the_way').value).toBe(2 * 100000 * 1.18);
    expect(o.pipeline.reduce((x, r) => x + r.count, 0)).toBe(ok(await api.get(`${V}/portal/vendor/orders?limit=100`).set(a.auth)).total);
    // On the way: the late one first, with no invoice yet; then the one with its invoice.
    expect(o.transit.total).toBe(2);
    expect(o.transit.late).toBe(1);
    expect(o.transit.items.map((x) => [x.orderId, x.late, x.hasInvoice, x.status])).toEqual([[orders.oPart.id, true, false, 'dispatched'], [orders.oWay.id, false, true, 'dispatched']]);
    expect(o.transit.items[0]).toMatchObject({ orderNumber: orders.oPart.number, carrier: 'Road transport', expectedOn: ymd(-3) });
    // The latest orders are the overview's own.
    expect(o.recent.slice(0, 5)).toEqual(s.recentOrders);
    // Most ordered, by value before GST, over the last 90 days: 12 cameras at ₹1,000 (the declined order is not one), and 2 rolls at ₹200.
    expect(o.topItems.items[0]).toMatchObject({ name: 'Bullet Camera', qty: 13, value: 13 * 100000 });
    expect(o.topItems.items[1]).toMatchObject({ name: 'Coax roll', qty: 2, value: 2 * 20000 });
  });

  it('the stock and the sales-through are the pages’ own figures', async () => {
    const d = await dash();
    const st = ok(await api.get(`${V}/portal/vendor/stock`).set(a.auth));
    expect(d.stock.totals).toEqual({ products: st.totals.products, out: st.totals.out, low: st.totals.low, onOrder: st.totals.onOrder });
    expect(d.stock.items.map((x) => x.productId)).toEqual(st.items.filter((x) => x.level !== 'ok').map((x) => x.productId));
    expect(d.stock.items).toEqual([expect.objectContaining({ name: 'Coax roll', level: 'out', available: 0, onOrder: 2 })]);
    const sales = ok(await api.get(`${V}/portal/vendor/sales-through`).set(a.auth));
    expect(d.sales.totals).toEqual(sales.totals);
    expect(d.sales.totals).toEqual({ sent: 3, market: 2, sold: 1, back: 0 });
    expect(d.sales.soldPct).toBe(33);
    expect(d.sales.last30).toEqual({ days: 30, sent: 3, sold: 1 });
    expect(d.sales.top).toEqual([{ productId: cam.id, name: 'Bullet Camera', sent: 3, sold: 1 }]);
    // Quantities only: no buyer, no price.
    expect(JSON.stringify(d.sales)).not.toMatch(/Zenith|2777|dealer/i);
  });

  it('the claims and what waits for the login', async () => {
    const d = await dash();
    const claims = ok(await api.get(`${V}/portal/vendor/claims`).set(a.auth));
    expect(d.claims.toAnswer.count).toBe(claims.waiting);
    expect(d.claims.open.count).toBe(claims.items.length);
    expect(d.claims.open.amount).toBe(claims.items.reduce((x, c) => x + c.amount, 0));
    expect(d.claims.items.map((c) => c.id)).toEqual(claims.items.map((c) => c.id));
    const unread = ok(await api.get(`${V}/portal/messages/unread`).set(a.auth)).unread;
    expect(unread).toBe(1);
    // The business administrator can act on everything: the order to answer (one, so it opens that order), the credit request, the request for quotation (one), the claim (one), the dispatch with no invoice (one, so that order) and the message.
    expect(d.attention).toEqual([
      { key: 'orders', count: 1, id: orders.oWait.id },
      { key: 'credit', count: 1 },
      { key: 'quotes', count: 1, id: expect.any(String) },
      { key: 'claims', count: 1, id: claims.items[0].id },
      { key: 'invoices', count: 1, id: orders.oPart.id },
      { key: 'messages', count: unread },
    ]);
  });

  it('each role gets only its blocks, and only what it can act on', async () => {
    const accountant = await hire('accountant', 'Accounts at Acme');
    const sales = await hire('sales', 'Sales at Acme');
    const technician = await hire('technician', 'Service at Acme');
    const warehouse = await hire('warehouse', 'Stores at Acme');
    const keys = (d) => d.attention.map((x) => x.key);

    const acc = await dash(accountant);
    expect(acc.money).not.toBeNull();
    expect(acc.orders).not.toBeNull(); // Orders: see
    expect(acc.claims).toBeNull();
    expect(acc.sales).not.toBeNull(); // Reports: see
    expect(keys(acc)).toEqual(['credit', 'messages']); // Money: approve, Messages: see; it cannot answer orders or claims
    // What it can see and not answer is told apart, so the screen does not say nothing waits: the order, the request for quotation, the dispatch with no invoice.
    expect(acc.others).toEqual([{ key: 'orders', count: 1 }, { key: 'quotes', count: 1 }, { key: 'invoices', count: 1 }]);

    const sal = await dash(sales);
    expect([sal.money, sal.claims]).toEqual([null, null]);
    expect(sal.orders).not.toBeNull();
    expect(sal.stock).not.toBeNull();
    expect(sal.sales).not.toBeNull();
    expect(keys(sal)).toEqual(['orders', 'quotes', 'invoices', 'messages']);
    expect(sal.others).toEqual([]); // it can answer all it sees (and sees no money)
    // Nothing of the money is in what it is sent, not even in a name.
    const text = JSON.stringify(sal);
    for (const w of ['outstanding', 'purchased', 'recentBills', 'payPace', 'dueSoon', 'credit', 'months']) expect(text).not.toContain(`"${w}":`);

    const tech = await dash(technician);
    expect([tech.money, tech.orders, tech.stock, tech.sales]).toEqual([null, null, null, null]);
    expect(tech.claims).not.toBeNull();
    expect(keys(tech)).toEqual(['claims', 'messages']);
    expect(tech.others).toEqual([]);
    expect(JSON.stringify(tech)).not.toContain('Coax roll');

    const wh = await dash(warehouse);
    expect([wh.money, wh.claims, wh.sales]).toEqual([null, null, null]);
    expect(keys(wh)).toEqual(['orders', 'quotes', 'invoices', 'messages']);

    // A role of its own with nothing at all still gets the page: empty blocks, nothing waiting.
    const roles = ok(await api.get(`${V}/portal/team`).set(a.auth)).roles;
    const none = ok(await api.post(`${V}/portal/team/roles`).set(a.auth).send({ name: 'Nothing', permissions: [] }), 201);
    const add = ok(await api.post(`${V}/portal/team`).set(a.auth).send({ name: 'Guest at Acme', email: mail('guest'), roleId: none.id }), 201);
    const guest = bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken);
    expect(roles.length).toBeGreaterThan(0);
    expect(ok(await api.get(`${V}/portal/vendor/dashboard`).set(guest))).toEqual({ today: ymd(0), attention: [], others: [], money: null, orders: null, stock: null, claims: null, sales: null });
  });

  it('it is always the login’s own vendor of its own company', async () => {
    // Another vendor of the same company, and a vendor of another company: their own (empty) overview, none of Acme's numbers.
    const other = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Beta Supplies', phone: '9840078002' }), 201);
    const b = await login(org, `vendor/${other.id}`, 'Owner at Beta');
    const org2 = await newOrg('Another company');
    await setOrgPlan(org2, 'enterprise');
    const v2 = ok(await api.post(`${V}/billing/vendors`).set(org2.auth).send({ name: 'Gamma Works', phone: '9840078004' }), 201);
    const g = await login(org2, `vendor/${v2.id}`, 'Owner at Gamma');
    for (const who of [b, g]) {
      // Whatever is asked for: an id in the address or the query changes nothing.
      const mine = await dash(who);
      const forged = ok(await api.get(`${V}/portal/vendor/dashboard?vendorId=${vendor.id}&tenantId=${tenantId}`).set(who.auth));
      expect(forged).toEqual(mine);
      expect(mine.money).toMatchObject({ purchased: 0, paid: 0, outstanding: 0, bills: 0, overdue: { count: 0, amount: 0 }, recentBills: [], payments: [], oldestUnpaid: null, payPace: null });
      expect(mine.orders).toMatchObject({ open: 0, waiting: 0, recent: [] });
      expect(mine.orders.transit).toEqual({ total: 0, late: 0, items: [] });
      expect(mine.claims).toMatchObject({ open: { count: 0, amount: 0 }, items: [] });
      expect(mine.sales).toMatchObject({ totals: { sent: 0, market: 0, sold: 0, back: 0 }, soldPct: null, top: [] });
      expect(mine.attention).toEqual([]);
      expect(JSON.stringify(mine)).not.toMatch(/Acme|Bullet Camera|ACME-|PUR\//);
    }
    // There is no route with an id, and a staff login is not a portal login.
    expect((await api.get(`${V}/portal/vendor/dashboard/${vendor.id}`).set(b.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/vendor/dashboard`).set(org.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/vendor/dashboard`)).status).toBe(401);
  });

  it('a distributor or a dealer has no vendor overview, and every vendor role may ask for it', async () => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Eastern Distributors', phone: '9840078005', company: 'Eastern Distributors' }), 201);
    const dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'distributor' }), 201);
    const D = await login(org, `network/${dist.id}`, 'Person at Eastern');
    expect((await api.get(`${V}/portal/vendor/dashboard`).set(D.auth)).status).toBe(403);
    expect(ruleFor('GET', '/portal/vendor/dashboard')?.need).toBe('open');
    expect(ruleFor('POST', '/portal/vendor/dashboard')).toBeNull();
  });
});

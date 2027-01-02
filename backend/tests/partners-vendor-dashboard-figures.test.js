import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { PurchaseOrder } from '../src/modules/procure/models.js';

/**
 * The vendor overview, the figures that were said more simply than they are: what "Due to you" is made of, the orders really on the way
 * (however many orders the vendor has), what a login that cannot answer is told, how long the company takes to pay, and a transfer paid
 * across several bills counted as one payment. Every number is worked out here from what was done, not from the code under test.
 * All the names and numbers here are made up.
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const iso = (days) => new Date(Date.now() + days * DAY).toISOString();
/** A day in India `days` from now, YYYY-MM-DD. */
const ymd = (days) => new Date(Date.now() + 5.5 * 36e5 + days * DAY).toISOString().slice(0, 10);
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
const PASS = `${globalThis.crypto.randomUUID()}Aa1!`;

describe('the vendor overview: the figures, counted as a person would', () => {
  let org, tenantId;
  const get = async (who, p) => ok(await api.get(`${V}${p}`).set(who.auth));
  const dash = (who) => get(who, '/portal/vendor/dashboard');

  async function vendorWith(name, extra = {}) {
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone: '9840078001', creditDays: 30, creditLimit: 5000000, ...extra }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: `Owner at ${name}`, email: mail(name.toLowerCase().replace(/\W+/g, '.')) }), 201);
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: PASS }));
    return { vendor, auth: bearer(acc.accessToken) };
  }
  const bill = async (s, rupees, { date = 0, due, name = 'Lot' } = {}) => {
    const body = { vendorId: s.vendor.id, date: iso(date), items: [{ name, qty: 1, unitPrice: rupees, gstRate: 0 }] };
    if (due !== undefined) body.dueDate = iso(due);
    return ok(await api.post(`${V}/billing/purchases`).set(org.auth).send(body), 201);
  };
  const pay = async (b, rupees, extra = {}) => ok(await api.post(`${V}/billing/purchases/${b.id}/payments`).set(org.auth).send({ amount: rupees, mode: 'Bank transfer', ...extra }), 201);
  const line = (name, qty, price = 1000) => ({ name, qty, unitPrice: price, gstRate: 0 });

  beforeAll(async () => {
    org = await newOrg('Vendor overview figures');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
  });

  it('what "Due to you" is made of: the bills still open, what it brought forward, what was paid before a bill, what was credited', async () => {
    const s = await vendorWith('Books Traders', { openingBalance: 5000 });
    const open = await bill(s, 2000, { date: -3, due: 5 });
    const old = await bill(s, 10000, { date: -30, due: -10 });
    await pay(old, 6000);
    const note = ok(await api.post(`${V}/procure/vendor-notes`).set(org.auth).send({ kind: 'credit_note', vendorId: s.vendor.id, purchaseId: old.id, taxable: 2000, gstRate: 0, reason: 'Goods taken back' }), 201);
    if (note.status !== 'approved') ok(await api.post(`${V}/procure/vendor-notes/${note.id}/approve`).set(org.auth).send({}));
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: s.vendor.id, terms: 'advance', items: [line('Next lot', 1, 1500)] }), 201);
    ok(await api.post(`${V}/procure/orders/${po.id}/pay`).set(org.auth).send({ amount: 1500, mode: 'Bank transfer' }), 201);

    const m = (await dash(s)).money;
    expect(m.purchased).toBe(1200000);
    expect(m.paid).toBe(600000 + 150000); // money only: 6,000 on the bill and 1,500 before a bill
    expect(m.credited).toBe(200000); // the credit note, which is not money
    expect(m.outstanding).toBe(500000 + 1200000 - 750000 - 200000);
    expect(m.age).toEqual([
      { key: 'not_due', count: 1, amount: 200000 },
      { key: 'late_1_30', count: 1, amount: 200000 }, // 10,000 less 6,000 paid and 2,000 credited
      { key: 'late_31_60', count: 0, amount: 0 },
      { key: 'late_over_60', count: 0, amount: 0 },
    ]);
    // The bills still open, plus what it brought forward, less what was paid before a bill, is what is due to you: nothing is left out.
    expect(m.reconcile).toEqual({ opening: 500000, paidBefore: 150000, other: 0 });
    const open$ = m.age.reduce((a, x) => a + x.amount, 0);
    expect(open$ + m.reconcile.opening - m.reconcile.paidBefore + m.reconcile.other).toBe(m.outstanding);
    // The Credit page says the same about what was paid before a bill.
    const credit = await get(s, '/portal/vendor/credit');
    expect(credit.advance.onAccount + credit.advance.onOrders).toBe(m.reconcile.paidBefore);
    expect(open.number).toBeTruthy();
  });

  it('money paid before a bill, while an older bill is overdue: the bills add up to more than is due, and the reply says by how much', async () => {
    const s = await vendorWith('Ahead Co');
    await bill(s, 10000, { date: -40, due: -10 });
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: s.vendor.id, terms: 'advance', items: [line('New lot', 1, 10000)] }), 201);
    ok(await api.post(`${V}/procure/orders/${po.id}/pay`).set(org.auth).send({ amount: 10000, mode: 'Bank transfer' }), 201);
    const m = (await dash(s)).money;
    expect(m.outstanding).toBe(0);
    expect(m.overdue).toEqual({ count: 1, amount: 1000000 });
    expect(m.reconcile).toEqual({ opening: 0, paidBefore: 1000000, other: 0 });
    expect(m.credited).toBe(0);
  });

  it('how long it takes to pay is the last payment date window, counted from the bill date', async () => {
    const s = await vendorWith('Pace Co');
    const mk = async (rupees, date, paidAt) => pay(await bill(s, rupees, { date, due: date + 30 }), rupees, paidAt === undefined ? {} : { paidAt: iso(paidAt) });
    await mk(100, -400); // dated 400 days ago, paid in full now: the company took 400 days
    await mk(100, -364);
    await mk(100, -366);
    await mk(100, -10);
    await mk(100, -450, -430); // paid in full 430 days ago: a year ago, not counted
    await bill(s, 100, { date: -5, due: 20 }); // not paid: not counted
    const m = (await dash(s)).money;
    expect(m.payPace).toMatchObject({ days: 285, bills: 4 });
    expect(m.payPace.capped).toBeFalsy();
  });

  it('a transfer paid across three bills is one payment; a dozen payments list the latest eight and say there are more', async () => {
    const s = await vendorWith('Transfers Ltd');
    const big = await bill(s, 5000, { date: -30, due: 20 });
    for (let i = 0; i < 9; i += 1) await pay(big, 10); // nine small payments, no reference
    const three = [await bill(s, 1000, { date: -20, due: 10 }), await bill(s, 1000, { date: -19, due: 11 }), await bill(s, 1000, { date: -18, due: 12 })];
    // One ₹3,000 transfer, put on the three bills: the company's books keep one row for each bill.
    const ref = `UTR-${Date.now()}`;
    ok(await api.post(`${V}/billing/vendor-payments`).set(org.auth).send({ vendorId: s.vendor.id, amount: 3000, mode: 'Bank transfer', reference: ref }), 201);
    ok(await api.post(`${V}/procure/vendors/${s.vendor.id}/apply-credit`).set(org.auth).send({ billIds: three.map((b) => b.id) }));
    const pages = (await get(s, '/portal/vendor/payments?limit=100')).items;
    expect(pages.filter((p) => p.reference === ref)).toHaveLength(3);
    const m = (await dash(s)).money;
    expect(m.paid).toBe(9 * 1000 + 300000);
    // Ten payments this month as a person counts them: nine small ones and the transfer.
    expect(m.paidThisMonth).toEqual({ amount: 9 * 1000 + 300000, count: 10 });
    expect(m.payments).toHaveLength(8);
    expect(m.paymentsMore).toBe(true);
    expect(m.payments[0]).toMatchObject({ amount: 300000, reference: ref, bills: 3, bill: null, onAccount: false, mode: 'Bank transfer' });
    expect(m.payments.slice(1).every((p) => p.amount === 1000 && p.bills === 1 && p.bill?.number)).toBe(true);
    // Every line is the money of one payment: the lines of the page, taken together, are the lines here.
    expect(new Set(m.payments.map((p) => p.id)).size).toBe(8);
  });

  it('a dozen bills falling due: the count says twelve, the list the first ten', async () => {
    const s = await vendorWith('Soon Co');
    for (let i = 1; i <= 12; i += 1) await bill(s, 100, { date: -2, due: i });
    const m = (await dash(s)).money;
    expect(m.dueSoon.count).toBe(12);
    expect(m.dueSoon.amount).toBe(12 * 10000);
    expect(m.dueSoon.items).toHaveLength(10);
    expect(m.payments).toEqual([]);
    expect(m.paymentsMore).toBe(false);
  });

  it('the dispatches on the way are all of them, however many orders the vendor has', async () => {
    const s = await vendorWith('Big Vendor');
    const base = { tenantId, vendorId: s.vendor.id, vendorState: 'dispatched', terms: 'credit', creditDays: 30 };
    const mk = (i, status, date, ship) => ({
      ...base, number: `PO/BIG/${String(i).padStart(4, '0')}`, seq: 9000 + i, date, status,
      items: [{ name: 'Lot', qty: 1, unitPrice: 100000, gstRate: 0, received: status === 'received' ? 1 : 0 }],
      totals: { taxable: 100000, tax: 0, grandTotal: 100000 },
      shipments: [{ carrier: 'Courier', dispatchedOn: ymd(-200), expectedOn: ship.expectedOn, status: ship.status, lines: [{ qty: 1, serialCount: 0 }] }],
    });
    // One old open order whose dispatch never came, 24 newer open ones still on the way, and 301 newer received ones.
    const docs = [mk(0, 'open', new Date(Date.now() - 400 * DAY), { expectedOn: ymd(-390), status: 'in_transit' })];
    for (let i = 1; i <= 24; i += 1) docs.push(mk(i, 'open', new Date(Date.now() - (200 - i) * DAY), { expectedOn: ymd(i), status: 'dispatched' }));
    for (let i = 25; i <= 325; i += 1) docs.push(mk(i, 'received', new Date(Date.now() - (300 - i) * DAY), { expectedOn: ymd(-100), status: 'received' }));
    await PurchaseOrder.insertMany(docs, { ordered: false });
    const o = (await dash(s)).orders;
    expect(o.open).toBe(25);
    // Every dispatch still on the way is counted, the soonest expected first (the long late one); the list holds the first twenty.
    expect(o.transit.total).toBe(25);
    expect(o.transit.late).toBe(1);
    expect(o.transit.items).toHaveLength(20);
    expect(o.transit.items[0]).toMatchObject({ orderNumber: 'PO/BIG/0000', late: true, status: 'in_transit' });
    expect(o.transit.items[1]).toMatchObject({ orderNumber: 'PO/BIG/0001', late: false });
  });

  it('the strip and the card count the same dispatches: the ones on the way that list goods and have no invoice', async () => {
    const s = await vendorWith('Dispatch Co');
    const mk = async (name) => ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: s.vendor.id, terms: 'credit', items: [line(name, 2)] }), 201);
    const accept = (po) => api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(s.auth);
    const send = async (po, body) => ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(s.auth).send({ carrier: 'Courier', ...body }));
    const [o1, o2, o3, o4] = [await mk('N1'), await mk('N2'), await mk('N3'), await mk('N4')];
    for (const o of [o1, o2, o3, o4]) ok(await accept(o));
    await send(o1, { lines: [{ lineId: o1.items[0].id, qty: 2 }], expectedOn: ymd(2) }); // goods listed, no invoice: needs one
    await send(o2, { expectedOn: ymd(3) }); // no goods listed: there is nothing to invoice
    await send(o3, { lines: [{ lineId: o3.items[0].id, qty: 2 }], expectedOn: ymd(4), invoiceNo: 'DSP-3' }); // invoice recorded
    const s4 = await send(o4, { lines: [{ lineId: o4.items[0].id, qty: 2 }], dispatchedOn: ymd(-5), expectedOn: ymd(-2) }); // no invoice, then the courier delivered it
    ok(await api.post(`${V}/portal/vendor/orders/${o4.id}/shipments/${s4.shipments[0].id}/status`).set(s.auth).send({ status: 'delivered' }));
    const d = await dash(s);
    expect(d.orders.transit.items.map((x) => [x.orderId, x.hasInvoice, x.needsInvoice])).toEqual([[o1.id, false, true], [o2.id, false, false], [o3.id, true, false]]);
    expect(d.orders.transit.total).toBe(3);
    const badges = d.orders.transit.items.filter((x) => x.needsInvoice).length;
    expect(d.attention.find((x) => x.key === 'invoices')).toEqual({ key: 'invoices', count: badges, id: o1.id });
    expect(badges).toBe(1);
  });

  it('a login that may see orders but not answer them is told what waits for someone else', async () => {
    const s = await vendorWith('Roles Co');
    const roles = ok(await api.get(`${V}/portal/team`).set(s.auth)).roles;
    const hireAs = async (roleId, name) => {
      const add = ok(await api.post(`${V}/portal/team`).set(s.auth).send({ name, email: mail(name.toLowerCase().replace(/\W+/g, '.')), roleId }), 201);
      const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: PASS }));
      return { auth: bearer(acc.accessToken) };
    };
    const viewer = ok(await api.post(`${V}/portal/team/roles`).set(s.auth).send({ name: 'Order viewer', permissions: ['orders.view', 'money.view'] }), 201);
    const none = ok(await api.post(`${V}/portal/team/roles`).set(s.auth).send({ name: 'Nobody', permissions: [] }), 201);
    const see = await hireAs(viewer.id, 'Viewer at Roles');
    const guest = await hireAs(none.id, 'Guest at Roles');
    const accountant = await hireAs(roles.find((r) => r.key === 'accountant').id, 'Accounts at Roles');
    ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: s.vendor.id, terms: 'credit', items: [line('Z', 1)] }), 201);
    ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: s.vendor.id, askVendor: true, neededBy: ymd(10), items: [{ name: 'Z', qty: 1 }] }), 201);
    ok(await api.post(`${V}/procure/vendors/${s.vendor.id}/credit-requests`).set(org.auth).send({ additional: 20000, reason: 'A big job' }), 201);

    // The owner can answer all of it: it is on the strip, and nothing is left for anyone else.
    const mine = await dash(s);
    expect(mine.attention.map((x) => x.key)).toEqual(['orders', 'credit', 'quotes']);
    expect(mine.others).toEqual([]);
    // It may see orders and money but answer neither: the strip is empty, and what waits is told, in the strip's order.
    const v = await dash(see);
    expect(v.attention).toEqual([]);
    expect(v.others).toEqual([{ key: 'orders', count: 1 }, { key: 'credit', count: 1 }, { key: 'quotes', count: 1 }]);
    // The accountant may answer the credit request, not the orders.
    const a = await dash(accountant);
    expect(a.attention.map((x) => x.key)).toEqual(['credit']);
    expect(a.others).toEqual([{ key: 'orders', count: 1 }, { key: 'quotes', count: 1 }]);
    // A login that sees none of it is told nothing of it.
    const g = await dash(guest);
    expect(g.attention).toEqual([]);
    expect(g.others).toEqual([]);
  });
});

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';

/**
 * The vendor overview counts a bill late by the India day, the way every other page does, at any hour of the day: a bill is late from the day
 * after its pay-by day (a bill with no pay-by date counts from its own date), and the overview, the vendor's Bills, Credit and Overview pages,
 * the company's Partners > Vendors, its Buying list and its Payables aging all say the same thing, whatever the clock says.
 * The clock is moved (only `Date`) to four moments of one India day and the next one. All names and numbers here are made up.
 */
// A login made at 10:00 must still be good days later on the clock this test moves: set before the app starts.
process.env.ACCESS_TOKEN_TTL = '10d';
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const IST_MS = 330 * 60000;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const istYmd = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
/** Noon India time of the India day `k` days from `base`: what the staff screen sends for a typed day. */
const noon = (base, k) => new Date(`${istYmd(base + k * DAY)}T12:00:00+05:30`).toISOString();
const PASS = `${randomUUID()}Aa1!`;
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;

// 10:00, 13:00 and 23:30 India time on Saturday 2 January 2027, and 00:30 on the 3rd.
const AT = {
  morning: Date.parse('2027-01-02T04:30:00Z'),
  afternoon: Date.parse('2027-01-02T07:30:00Z'),
  night: Date.parse('2027-01-02T18:00:00Z'),
  nextDay: Date.parse('2027-01-02T19:00:00Z'),
};

describe('one India day rule for a late bill, on every page and at every hour', () => {
  let org;
  const setClock = (ms) => vi.setSystemTime(new Date(ms));

  async function vendorWith(name, extra = {}) {
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone: '9840078001', creditDays: 30, creditLimit: 5000000, ...extra }), 201);
    const add = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: `Owner at ${name}`, email: mail(name.toLowerCase().replace(/\W+/g, '.')) }), 201);
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: PASS }));
    return { vendor, auth: bearer(acc.accessToken) };
  }
  const bill = async (s, rupees, { date, due }) => {
    const body = { vendorId: s.vendor.id, date, items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }] };
    if (due) body.dueDate = due;
    return ok(await api.post(`${V}/billing/purchases`).set(org.auth).send(body), 201);
  };
  const get = async (s, p) => ok(await api.get(`${V}${p}`).set(s.auth));

  /** What each page says about lateness right now, for one vendor. */
  async function read(s) {
    const dash = (await get(s, '/portal/vendor/dashboard')).money;
    const summary = await get(s, '/portal/vendor/summary');
    const page = (await get(s, '/portal/vendor/bills?limit=100')).items;
    const credit = await get(s, '/portal/vendor/credit');
    const partners = ok(await api.get(`${V}/partners/vendors`).set(org.auth)).items.find((x) => x.vendorId === s.vendor.id);
    const staff = (await api.get(`${V}/billing/purchases?vendorId=${s.vendor.id}&summary=1&limit=100`).set(org.auth)).body;
    const tab = (await api.get(`${V}/billing/purchases?vendorId=${s.vendor.id}&tab=overdue&limit=100`).set(org.auth)).body.data.map((p) => p.number).sort();
    const aging = ok(await api.get(`${V}/finance/aging?side=payable&limit=100`).set(org.auth)).items.find((x) => x.vendorId === s.vendor.id);
    const flagged = (rows) => rows.filter((b) => b.overdue).map((b) => b.number).sort();
    return { dash, summary, page, credit, partners, staff, tab, aging, flagged };
  }
  const by = (m, key) => m.age.find((x) => x.key === key);
  const sum = (list) => list.reduce((a, b) => a + b.paise, 0);

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    setClock(AT.morning);
    org = await newOrg('Vendor overview days');
    await setOrgPlan(org, 'enterprise');
  });
  afterAll(() => vi.useRealTimers());

  it('four bills of one vendor: due today, 30 days ago, in 14 days and tomorrow, read at four moments', async () => {
    const s = await vendorWith('Clock Traders');
    const base = AT.morning;
    const A = { ...(await bill(s, 1000, { date: noon(base, -20), due: noon(base, 0) })), paise: 100000 }; // due today
    const B = { ...(await bill(s, 2000, { date: noon(base, -60), due: noon(base, -30) })), paise: 200000 }; // due 30 days ago
    const C = { ...(await bill(s, 3000, { date: noon(base, -12), due: noon(base, 14) })), paise: 300000 }; // due in 14 days
    const D = { ...(await bill(s, 4000, { date: noon(base, -12), due: noon(base, 1) })), paise: 400000 }; // due tomorrow
    const nums = (...l) => l.map((b) => b.number).sort();

    // Before noon, after noon and at the end of the due day: the same one bill is late, and the day's own bill is not.
    for (const [label, at] of [['10:00', AT.morning], ['13:00', AT.afternoon], ['23:30', AT.night]]) {
      setClock(at);
      const r = await read(s);
      const m = r.dash;
      const why = `at ${label} India time on the due day`;
      expect(m.overdue, why).toEqual({ count: 1, amount: B.paise });
      expect(m.age, why).toEqual([
        { key: 'not_due', count: 3, amount: sum([A, C, D]) },
        { key: 'late_1_30', count: 1, amount: B.paise },
        { key: 'late_31_60', count: 0, amount: 0 },
        { key: 'late_over_60', count: 0, amount: 0 },
      ]);
      // Falling due in the next 14 days, counting today and the 14th day ahead whole: A today, D tomorrow, C on the 14th.
      expect(m.dueSoon.count, why).toBe(3);
      expect(m.dueSoon.amount, why).toBe(sum([A, C, D]));
      expect(m.dueSoon.items.map((x) => x.number), why).toEqual([A.number, D.number, C.number]);
      expect(r.flagged(m.recentBills), why).toEqual(nums(B));
      // The same on every other page.
      expect(r.summary.overdue, why).toEqual(m.overdue);
      expect(r.flagged(r.page), why).toEqual(nums(B));
      expect(r.credit.overdue, why).toEqual(m.overdue);
      expect(r.flagged(r.credit.bills), why).toEqual(nums(B));
      expect(r.partners.overdue, why).toEqual(m.overdue);
      expect(r.staff.meta.tabs.overdue, why).toBe(1);
      expect(r.tab, why).toEqual(nums(B));
      expect(r.aging.overdue, why).toBe(B.paise);
      expect(r.aging.buckets.d1_30, why).toBe(B.paise);
    }

    // Just after midnight the due day is over: A is a day late, B is 31 days late (31 to 60), D falls due today.
    setClock(AT.nextDay);
    const r = await read(s);
    const m = r.dash;
    expect(m.overdue).toEqual({ count: 2, amount: sum([A, B]) });
    expect(m.age).toEqual([
      { key: 'not_due', count: 2, amount: sum([C, D]) },
      { key: 'late_1_30', count: 1, amount: A.paise },
      { key: 'late_31_60', count: 1, amount: B.paise },
      { key: 'late_over_60', count: 0, amount: 0 },
    ]);
    expect(m.dueSoon.items.map((x) => x.number)).toEqual([D.number, C.number]);
    expect(m.dueSoon.amount).toBe(sum([C, D]));
    expect(r.flagged(m.recentBills)).toEqual(nums(A, B));
    expect(r.summary.overdue).toEqual(m.overdue);
    expect(r.flagged(r.page)).toEqual(nums(A, B));
    expect(r.credit.overdue).toEqual(m.overdue);
    expect(r.partners.overdue).toEqual(m.overdue);
    expect(r.staff.meta.tabs.overdue).toBe(2);
    expect(r.tab).toEqual(nums(A, B));
    expect(r.aging.overdue).toBe(sum([A, B]));
    expect([r.aging.buckets.d1_30, r.aging.buckets.d31_60]).toEqual([A.paise, B.paise]);
    // The days-late of the oldest bills does not change the oldest unpaid bill: it is counted from the bill's own date.
    expect(m.oldestUnpaid.id).toBe(B.id);
  });

  it('a bill with no pay-by date counts from its own date on every page', async () => {
    setClock(AT.afternoon);
    const base = AT.afternoon;
    const s = await vendorWith('Undated Traders', { creditDays: 0 });
    const old = { ...(await bill(s, 5000, { date: noon(base, -90) })), paise: 500000 }; // no pay-by date, 90 days old
    const today = { ...(await bill(s, 700, { date: noon(base, 0) })), paise: 70000 }; // no pay-by date, dated today
    const dated = { ...(await bill(s, 300, { date: noon(base, -10), due: noon(base, 5) })), paise: 30000 };
    expect(old.dueDate).toBeFalsy();
    const r = await read(s);
    const m = r.dash;
    // Over 60 days late, not "not due yet"; the one dated today is due today, not late.
    expect(m.overdue).toEqual({ count: 1, amount: old.paise });
    expect(by(m, 'late_over_60')).toEqual({ key: 'late_over_60', count: 1, amount: old.paise });
    expect(by(m, 'not_due')).toEqual({ key: 'not_due', count: 2, amount: today.paise + dated.paise });
    // It falls due on its own date: the bill dated today is due today and the dated one in 5 days.
    expect(m.dueSoon.items.map((x) => x.number)).toEqual([today.number, dated.number]);
    expect(r.flagged(m.recentBills)).toEqual([old.number]);
    expect(r.summary.overdue).toEqual(m.overdue);
    expect(r.flagged(r.page)).toEqual([old.number]);
    expect(r.credit.overdue).toEqual(m.overdue);
    expect(r.credit.pending).toEqual({ count: 2, amount: today.paise + dated.paise });
    expect(r.credit.nextDue).toBe(istYmd(base));
    expect(r.partners.overdue).toEqual(m.overdue);
    expect(r.staff.meta.tabs.overdue).toBe(1);
    expect(r.tab).toEqual([old.number]);
    // The company's own Payables aging counts it the same way: 90 days from its date is in 61 to 90.
    expect(r.aging.overdue).toBe(old.paise);
    expect(r.aging.buckets.d61_90).toBe(old.paise);
  });

  it('a bill made from an order paid on delivery is not late on the day it is made, and is a day late the next', async () => {
    setClock(AT.morning);
    const s = await vendorWith('Delivery Traders');
    const line = { name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 };
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: s.vendor.id, terms: 'on_delivery', items: [line] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(s.auth));
    const sent = ok(await api.post(`${V}/portal/vendor/orders/${po.id}/dispatch`).set(s.auth).send({ carrier: 'Courier', lines: [{ lineId: po.items[0].id, qty: 1 }], invoiceNo: 'DEL-1' }));
    ok(await api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ items: [{ lineId: po.items[0].id, qty: 1 }], shipmentId: sent.shipments[0].id }));
    const made = ok(await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'DEL-1' }), 201).bill;
    // Made seconds after the order came in: its pay-by date is the bill's own moment, which is today.
    setClock(AT.afternoon);
    let r = await read(s);
    expect(r.dash.overdue).toEqual({ count: 0, amount: 0 });
    expect(r.flagged(r.page)).toEqual([]);
    expect(r.credit.overdue).toEqual({ count: 0, amount: 0 });
    expect(r.partners.overdue).toEqual({ count: 0, amount: 0 });
    expect(r.staff.meta.tabs.overdue).toBe(0);
    expect(r.dash.oldestUnpaid.id).toBe(made.id);
    setClock(AT.nextDay);
    r = await read(s);
    expect(r.dash.overdue).toEqual({ count: 1, amount: 100000 });
    expect(r.dash.age.find((x) => x.key === 'late_1_30')).toEqual({ key: 'late_1_30', count: 1, amount: 100000 });
    expect(r.flagged(r.page)).toEqual([made.number]);
    expect(r.credit.overdue).toEqual(r.dash.overdue);
    expect(r.partners.overdue).toEqual(r.dash.overdue);
    expect(r.staff.meta.tabs.overdue).toBe(1);
  });

  it('rows dated ahead are not "this month" yet: they are counted in what is owed and in a note, not in the month or the latest payments', async () => {
    setClock(AT.morning);
    const base = AT.morning;
    const s = await vendorWith('Ahead Traders');
    const past = await bill(s, 1000, { date: noon(base, -1), due: noon(base, 20) }); // 1 January: this month
    ok(await api.post(`${V}/billing/purchases/${past.id}/payments`).set(org.auth).send({ amount: 400, mode: 'Bank transfer', paidAt: noon(base, -1) }), 201);
    const ahead = await bill(s, 700, { date: noon(base, 1), due: noon(base, 25) }); // dated tomorrow
    ok(await api.post(`${V}/billing/vendor-payments`).set(org.auth).send({ vendorId: s.vendor.id, amount: 300, mode: 'Cheque', reference: `CHQ-${n}`, paidAt: noon(base, 2) }), 201); // a cheque dated the day after
    const m = (await get(s, '/portal/vendor/dashboard')).money;
    const summary = await get(s, '/portal/vendor/summary');
    // What is owed counts everything recorded, whatever its date, as the Credit and Bills pages do: 1,000 + 700 - 400 - 300.
    expect(m.purchased).toBe(170000);
    expect(m.paid).toBe(70000);
    expect(m.outstanding).toBe(100000);
    expect(summary.outstanding).toBe(m.outstanding);
    // This month so far: only what is dated by now.
    expect(m.billedThisMonth).toEqual({ amount: 100000, count: 1 });
    expect(m.paidThisMonth).toEqual({ amount: 40000, count: 1 });
    expect(m.months.at(-1)).toMatchObject({ billed: 100000, paid: 40000 });
    expect(m.payments.map((p) => p.amount)).toEqual([40000]);
    // What is dated ahead is said, with its first day.
    expect(m.ahead).toEqual({
      bills: { count: 1, amount: 70000, from: new Date(noon(base, 1)).toISOString() },
      payments: { count: 1, amount: 30000, from: new Date(noon(base, 2)).toISOString() },
    });
    expect(ahead.number).toBeTruthy();
    // Once the days come, they are this month's and the note is gone.
    setClock(Date.parse(noon(base, 3)) + 3 * 36e5);
    const later = (await get(s, '/portal/vendor/dashboard')).money;
    expect(later.ahead).toEqual({ bills: { count: 0, amount: 0, from: null }, payments: { count: 0, amount: 0, from: null } });
    expect(later.billedThisMonth).toEqual({ amount: 170000, count: 2 });
    expect(later.paidThisMonth).toEqual({ amount: 70000, count: 2 });
    expect(later.payments.map((p) => p.amount)).toEqual([30000, 40000]);
  });
});

describe('the company’s own payables figures count a late bill by the same India day', () => {
  let org;
  let vendor;
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(AT.morning));
    org = await newOrg('Payables figures days');
    await setOrgPlan(org, 'enterprise');
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Tiles Traders', phone: '9840078002', creditDays: 0 }), 201);
    const make = async (rupees, body) => ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }], ...body }), 201);
    const base = AT.morning;
    await make(1000, { date: noon(base, -3), dueDate: noon(base, 0) }); // due today, at noon
    await make(2000, { date: noon(base, -3), dueDate: noon(base, -1) }); // due yesterday
    await make(500, { date: noon(base, -5) }); // no pay-by date, 5 days old
  });
  afterAll(() => vi.useRealTimers());

  /** Before noon, after it and at the end of the due day the bill due today is not late at any hour; just after midnight it is a day late. */
  async function atEveryHour(read) {
    for (const [label, at] of [['10:00', AT.morning], ['13:00', AT.afternoon], ['23:30', AT.night]]) {
      vi.setSystemTime(new Date(at));
      expect(await read(), `at ${label} India time on the due day: the bill due yesterday and the one with no pay-by date`).toEqual({ n: 2, amount: 250000 });
    }
    vi.setSystemTime(new Date(AT.nextDay));
    expect(await read(), 'just after midnight: the bill due today too').toEqual({ n: 3, amount: 350000 });
  }

  it('Billing’s Overview: Payables overdue', () => atEveryHour(async () => {
    const p = ok(await api.get(`${V}/billing/overview`).set(org.auth)).payables;
    return { n: p.overdueBills, amount: p.overdue };
  }));

  it('the partner dashboard: Payables overdue', () => atEveryHour(async () => {
    const base = AT.morning;
    const p = ok(await api.get(`${V}/partners/dashboard?range=custom&from=${istYmd(base - 30 * DAY)}&to=${istYmd(base + DAY)}`).set(org.auth)).purchases;
    return { n: p.overdueBills, amount: p.overdue };
  }));

  it('Finance > Credit accounts: the vendor’s overdue bills', () => atEveryHour(async () => {
    const row = ok(await api.get(`${V}/finance/credit-accounts`).query({ kind: 'vendor' }).set(org.auth)).items.find((r) => r.vendorId === vendor.id);
    return { n: row.overdue.n, amount: row.overdue.amount };
  }));

  it('Buying: the Overdue tab', () => atEveryHour(async () => {
    const r = (await api.get(`${V}/billing/purchases?vendorId=${vendor.id}&tab=overdue&limit=100`).set(org.auth)).body;
    return { n: r.meta.total, amount: r.data.reduce((a, p) => a + (p.totals.grandTotal - (p.amountPaid || 0)), 0) };
  }));
});

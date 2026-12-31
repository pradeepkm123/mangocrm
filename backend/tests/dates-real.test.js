import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { fields, isRealDay } from '../src/validators/index.js';

/**
 * A day that is not on the calendar (30 February, month 13) fitted the pattern of the shared `ymd`, so it
 * was either accepted and moved to 2 March, or reached Mongoose / `new Date()` as an Invalid Date and ended
 * as a 500. The shared rule (validators/index.js) now refuses it with 422 'Enter a real date', wherever a
 * day, a moment written as a day, or a month is asked for. A leap day (2028-02-29) is a real day.
 */
useTestApp();

const V = '/api/v1';
const BAD = ['2027-02-30', '2027-13-45'];
const REAL = 'Enter a real date';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const fieldErrors = (r) => r.body.error?.details?.fieldErrors || {};
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

describe('the rule itself', () => {
  it('knows the days of a calendar, leap years included', () => {
    for (const real of ['2028-02-29', '2000-02-29', '2027-02-28', '2027-12-31', '2027-04-30', '2026-01-01']) expect(isRealDay(real), real).toBe(true);
    for (const bad of ['2027-02-29', '2100-02-29', '2027-02-30', '2027-04-31', '2027-13-45', '2027-00-10', '2027-01-00', '2027-01-32', '2027-1-1', '31/12/2027', '', undefined]) expect(isRealDay(bad), String(bad)).toBe(false);
  });

  it('a day stays the text it was; the wrong shape and the impossible day are each told once', () => {
    expect(fields.ymd.parse('2028-02-29')).toBe('2028-02-29');
    const message = (v) => { const r = fields.ymd.safeParse(v); return r.success ? null : r.error.issues.map((i) => i.message); };
    for (const bad of [...BAD, '2027-02-29', '2027-04-31', '2027-00-10']) expect(message(bad), bad).toEqual([REAL]);
    expect(message('31/12/2027')).toEqual(['Use YYYY-MM-DD']);
    expect(fields.day('A date as YYYY-MM-DD').safeParse('2027-1-1').error.issues.map((i) => i.message)).toEqual(['A date as YYYY-MM-DD']);
    expect(fields.ymd.optional().parse(undefined)).toBeUndefined();
  });

  it('a moment keeps its time and is a Date, but text that starts with an impossible day is refused instead of moved to the next month', () => {
    expect(fields.when.parse('2028-02-29')).toEqual(new Date('2028-02-29'));
    expect(fields.when.parse('2026-12-31T10:00:00+05:30').toISOString()).toBe('2026-12-31T04:30:00.000Z');
    expect(fields.when.parse(Date.UTC(2026, 11, 31))).toEqual(new Date(Date.UTC(2026, 11, 31)));
    expect(fields.when.optional().parse(undefined)).toBeUndefined();
    for (const bad of ['2027-02-30', '2027-02-30T10:00:00+05:30', '2027-04-31 08:00']) expect(fields.when.safeParse(bad).error.issues.map((i) => i.message), bad).toEqual([REAL]);
    expect(fields.when.safeParse('not a date').success).toBe(false);
  });

  it('a month is 01 to 12', () => {
    for (const real of ['2027-01', '2027-12', '2028-02']) expect(fields.month.safeParse(real).success, real).toBe(true);
    for (const bad of ['2027-13', '2027-00', '2027-1', '27-01']) expect(fields.month.safeParse(bad).success, bad).toBe(false);
  });
});

describe('over the API: 422, not a rolled-over day and not a 500', () => {
  let org, lead, vendorAuth, tradeAuth;
  const tell = (r, field, bad) => {
    expect(r.status, `${r.req?.method} ${r.req?.path}`).toBe(422);
    expect(fieldErrors(r)[field], `${field} ${bad}`).toEqual([REAL]);
  };

  beforeAll(async () => {
    org = await newOrg('Real days org');
    await setOrgPlan(org, 'enterprise');
    lead = ok(await api.post(`${V}/leads`).set(org.auth).send({ firstName: 'Calendar', phone: '9876500021' }), 201);
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Calendar Vendor' }), 201);
    const customer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Calendar Distributor', phone: '9876500022' }), 201);
    const partner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: customer.id, kind: 'distributor' }), 201);
    const login = async (path, name) => {
      const add = ok(await api.post(`${V}${path}/logins`).set(org.auth).send({ name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com` }), 201);
      const token = new URL(add.devInviteLink).searchParams.get('token');
      return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
    };
    vendorAuth = await login(`/partners/vendor/${vendor.id}`, 'Calendar Vendor Login');
    tradeAuth = await login(`/partners/network/${partner.id}`, 'Calendar Distributor Login');
  });

  it('a range in a query (a list, a report, the books, the staff report): from and to', async () => {
    for (const bad of BAD) {
      tell(await api.get(`${V}/leads`).query({ from: bad, to: '2027-12-31' }).set(org.auth), 'from', bad);
      tell(await api.get(`${V}/billing/insights`).query({ from: '2027-01-01', to: bad }).set(org.auth), 'to', bad);
      tell(await api.get(`${V}/billing/timeline`).query({ from: bad }).set(org.auth), 'from', bad);
      tell(await api.get(`${V}/staff-report`).query({ from: '2027-01-01', to: bad }).set(org.auth), 'to', bad);
    }
    ok(await api.get(`${V}/leads`).query({ from: '2028-02-29', to: '2028-03-31' }).set(org.auth));
    ok(await api.get(`${V}/billing/insights`).query({ from: '2028-02-01', to: '2028-02-29' }).set(org.auth));
    ok(await api.get(`${V}/billing/timeline`).query({ from: '2028-02-29', to: '2028-02-29' }).set(org.auth));
  });

  it('a month in a query', async () => {
    for (const bad of ['2027-13', '2027-00']) {
      const r = await api.get(`${V}/field/month`).query({ month: bad }).set(org.auth);
      expect(r.status, bad).toBe(422);
      expect(fieldErrors(r).month, bad).toEqual(['Use YYYY-MM']);
    }
    ok(await api.get(`${V}/field/month`).query({ month: '2028-02' }).set(org.auth));
  });

  it('a day in a body: a to-do, a lead’s follow-up (cleared by an empty one), a purchase request', async () => {
    for (const bad of BAD) {
      tell(await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Call back', date: bad }), 'date', bad);
      tell(await api.patch(`${V}/leads/${lead.id}`).set(org.auth).send({ followUp: bad }), 'followUp', bad);
      tell(await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ name: 'Cable', qty: 1 }], neededBy: bad }), 'neededBy', bad);
    }
    // Nothing was made on the day it would have rolled over to, and the lead has no follow-up.
    expect(ok(await api.get(`${V}/tasks`).query({ date: '2027-03-02' }).set(org.auth)).items).toEqual([]);
    expect(ok(await api.get(`${V}/leads/${lead.id}`).set(org.auth)).followUp ?? null).toBeNull();

    // The leap day is a day, and is kept as the text it was.
    expect(ok(await api.post(`${V}/tasks`).set(org.auth).send({ title: 'Leap day', date: '2028-02-29' }), 201).date).toBe('2028-02-29');
    expect(ok(await api.patch(`${V}/leads/${lead.id}`).set(org.auth).send({ followUp: '2028-02-29' })).followUp).toBe('2028-02-29');
    expect(ok(await api.patch(`${V}/leads/${lead.id}`).set(org.auth).send({ followUp: '' })).followUp ?? null).toBeNull();
    ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ name: 'Cable', qty: 1 }], neededBy: '2028-02-29' }), 201);
  });

  it('the date of a document or a payment (a moment): an impossible day is refused, a real day or a time of day is not', async () => {
    const customer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Calendar Buyer', phone: '9876500023' }), 201);
    const invoice = (extra) => api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: customer.id, items: [{ name: 'Item', qty: 1, unitPrice: 100, gstRate: 0 }], ...extra });
    for (const bad of [...BAD, '2027-02-30T10:00:00+05:30']) {
      tell(await invoice({ date: bad }), 'date', bad);
      tell(await invoice({ dueDate: bad }), 'dueDate', bad);
    }
    const leap = ok(await invoice({ date: '2028-02-29', dueDate: '2028-03-29' }), 201);
    expect(leap.date.slice(0, 10)).toBe('2028-02-29');
    ok(await invoice({ date: '2026-12-31T10:00:00+05:30' }), 201);
  });

  it('a partner’s statement: the vendor’s portal and the distributor’s portal', async () => {
    for (const [who, path] of [[vendorAuth, 'vendor'], [tradeAuth, 'trade']]) {
      for (const bad of BAD) {
        tell(await api.get(`${V}/portal/${path}/statement`).query({ from: bad, to: '2027-12-31' }).set(who), 'from', bad);
        tell(await api.get(`${V}/portal/${path}/statement`).query({ from: '2027-01-01', to: bad }).set(who), 'to', bad);
      }
      ok(await api.get(`${V}/portal/${path}/statement`).query({ from: '2028-02-29', to: '2028-03-31' }).set(who));
    }
    tell(await api.get(`${V}/portal/trade/reports`).query({ from: '2027-02-30' }).set(tradeAuth), 'from', '2027-02-30');
  });
});

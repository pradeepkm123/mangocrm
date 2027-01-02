import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';

useTestApp();

/**
 * GET /portal/vendor/bills?overdue=1: the vendor's overdue bills only, the ones its overview counts, however many newer bills there are
 * (the overview's "N overdue bills" opens this). The same rule as the "Overdue" mark on each bill, and only the login's own bills.
 * All names and numbers here are made up.
 */
const V = '/api/v1';
const DAY = 864e5;
const iso = (days) => new Date(Date.now() + days * DAY).toISOString();
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const NEWER = 26;

let org, auth, otherAuth, late = [];
const bills = async (query = {}, who = auth) => ok(await api.get(`${V}/portal/vendor/bills`).query(query).set(who));
const dash = async (who = auth) => ok(await api.get(`${V}/portal/vendor/dashboard`).set(who));

async function vendorWithLogin(name, phone) {
  const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone }), 201);
  const add = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: `Owner of ${name}`, email: `overdue.${phone}.${Date.now()}@example.com` }), 201);
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
  return { id: v.id, auth: { Authorization: `Bearer ${acc.accessToken}` } };
}
const bill = async (vendorId, rupees, date, due) => ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId, date: iso(date), dueDate: iso(due), items: [{ name: 'Lot', qty: 1, unitPrice: rupees, gstRate: 0 }] }), 201);
const pay = async (b, rupees) => ok(await api.post(`${V}/billing/purchases/${b.id}/payments`).set(org.auth).send({ amount: rupees, mode: 'Bank transfer' }), 201);

beforeAll(async () => {
  org = await newOrg('Overdue filter');
  await setOrgPlan(org, 'enterprise');
  const a = await vendorWithLogin('Acme Traders', '9840078001');
  const b = await vendorWithLogin('Beta Supplies', '9840078002');
  auth = a.auth;
  otherAuth = b.auth;
  // Overdue: one unpaid, one part paid. Not overdue: one paid late bill, one cancelled late bill, one due today, then a page full of newer ones.
  const unpaid = await bill(a.id, 2000, -60, -30);
  const part = await bill(a.id, 3000, -50, -20);
  await pay(part, 1000);
  const paid = await bill(a.id, 400, -45, -15);
  await pay(paid, 400);
  const cancelled = await bill(a.id, 900, -40, -10);
  ok(await api.post(`${V}/billing/purchases/${cancelled.id}/cancel`).set(org.auth));
  // Due at noon today, India time.
  ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: a.id, date: iso(-5), dueDate: `${new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10)}T12:00:00+05:30`, items: [{ name: 'Lot', qty: 1, unitPrice: 50, gstRate: 0 }] }), 201);
  for (let i = 0; i < NEWER; i += 1) await bill(a.id, 100, -1, 20);
  late = [unpaid.id, part.id];
  await bill(b.id, 700, -60, -30); // another vendor's overdue bill
});

describe('the overdue bills alone', () => {
  it('the first page of all the bills does not show them; the overdue list does, and it is what the overview counts', async () => {
    const all = await bills();
    expect(all.items.filter((x) => late.includes(x.id))).toEqual([]);
    const d = await dash();
    const list = await bills({ overdue: '1' });
    expect(list.total).toBe(d.money.overdue.count);
    expect(list.items).toHaveLength(d.money.overdue.count);
    expect(list.items.every((x) => x.overdue)).toBe(true);
    expect(list.items.reduce((x, b) => x + b.balance, 0)).toBe(d.money.overdue.amount);
    // The two, and only they: not the paid one, not the cancelled one, not the one due today (it is late from tomorrow).
    expect(list.items.map((x) => x.id).sort()).toEqual([...late].sort());
  });

  it('it is paged like the whole list, and overdue=0 is the whole list', async () => {
    const d = await dash();
    const first = await bills({ overdue: '1', limit: 1 });
    const second = await bills({ overdue: '1', limit: 1, page: 2 });
    expect([first.total, second.total]).toEqual([d.money.overdue.count, d.money.overdue.count]);
    expect(first.items[0].id).not.toBe(second.items[0].id);
    expect((await bills({ overdue: '0' })).total).toBe((await bills()).total);
    expect((await api.get(`${V}/portal/vendor/bills`).query({ overdue: 'yes' }).set(auth)).status).toBe(422);
  });

  it('only the login’s own bills', async () => {
    const other = await bills({ overdue: '1' }, otherAuth);
    expect(other.total).toBe(1);
    expect(other.items.map((x) => x.id)).not.toEqual(expect.arrayContaining(late));
    expect((await api.get(`${V}/portal/vendor/bills`).query({ overdue: '1' }).set(org.auth)).status).toBe(403);
  });
});

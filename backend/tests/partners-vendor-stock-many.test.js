import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { Product } from '../src/models/index.js';

useTestApp();

/**
 * A vendor that supplies more than 500 products: the levels and totals are counted over every one of them (a product far down the
 * alphabet that is out of stock is still counted, on the Stock page and on the overview), and only the rows sent are capped, the worst
 * first. All names and numbers here are made up.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const PRODUCTS = 520;
const OUT = 10;
const LOW = 3;
const FULL = PRODUCTS - OUT - LOW;
const ROWS = 500;

let auth, last;
const dash = async () => ok(await api.get(`${V}/portal/vendor/dashboard`).set(auth));
const stock = async (query = {}) => ok(await api.get(`${V}/portal/vendor/stock`).query(query).set(auth));

beforeAll(async () => {
  const org = await newOrg('Many products');
  await setOrgPlan(org, 'enterprise');
  const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme Traders', phone: '9840078001' }), 201);
  const add = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: 'Owner at Acme', email: `many.${Date.now()}@example.com` }), 201);
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
  auth = { Authorization: `Bearer ${acc.accessToken}` };
  // By name: 507 in stock, then 3 running low, then 10 out of stock, so every one that is not "in stock" is past the first 500.
  const ids = Array.from({ length: PRODUCTS }, () => new mongoose.Types.ObjectId());
  await Product.insertMany(ids.map((_id, i) => ({
    _id, tenantId: org.user.tenantId, name: `Item ${String(i + 1).padStart(3, '0')}`, price: 10000, vendorId: vendor.id, trackStock: true,
    stock: i < FULL ? 10 : i < FULL + LOW ? 1 : 0, lowStockAt: i >= FULL && i < FULL + LOW ? 5 : 0,
  })));
  // Four more of the last product by name are on order.
  last = String(ids[PRODUCTS - 1]);
  ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ productId: last, qty: 4, unitPrice: 100 }] }), 201);
});

describe('more than 500 supplied products', () => {
  it('the Stock page counts every product and sends the first 500 rows, the worst first', async () => {
    const st = await stock();
    expect(st.totals).toEqual({ products: PRODUCTS, out: OUT, low: LOW, balance: FULL * 10 + LOW, available: FULL * 10 + LOW, onOrder: 4 });
    expect(st.items).toHaveLength(ROWS);
    expect(st.items.slice(0, OUT).every((x) => x.level === 'out')).toBe(true);
    expect(st.items.slice(OUT, OUT + LOW).every((x) => x.level === 'low')).toBe(true);
    expect(st.items.find((x) => x.productId === last)).toMatchObject({ level: 'out', onOrder: 4 });
  });

  it('a level shows all of its own (capped the same way), with the totals still of everything', async () => {
    const out = await stock({ level: 'out' });
    expect(out.items).toHaveLength(OUT);
    expect(out.totals).toMatchObject({ products: PRODUCTS, out: OUT, low: LOW });
    expect((await stock({ level: 'low' })).items).toHaveLength(LOW);
    expect((await stock({ level: 'ok' })).items).toHaveLength(ROWS);
  });

  it('a search counts what it finds', async () => {
    const found = await stock({ q: 'Item 52' });
    // Item 520 (out), and no other name holds "Item 52".
    expect(found.totals).toMatchObject({ products: 1, out: 1, low: 0 });
    expect(found.items.map((x) => x.name)).toEqual(['Item 520']);
  });

  it('the overview says the same', async () => {
    const d = await dash();
    expect(d.stock.totals).toEqual({ products: PRODUCTS, out: OUT, low: LOW, onOrder: 4 });
    expect(d.stock.items).toHaveLength(12);
    expect(d.stock.items.map((x) => x.level)).toEqual([...Array(OUT).fill('out'), 'low', 'low']);
  });
});

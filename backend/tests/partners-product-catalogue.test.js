import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';

/**
 * The products page a distributor's or dealer's login opens on: its own prices, browsing by category,
 * brand and new arrivals, one product's page, and never a purchase price, a vendor or a stock quantity of
 * the company.
 */
useTestApp();

const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: { Authorization: `Bearer ${acc.accessToken}` } };
}

describe('Partner product catalogue', () => {
  let org, cam, cable, off, D, Vd;
  const list = async (query = {}) => ok(await api.get(`${V}/portal/trade/catalog`).query(query).set(D.auth));

  beforeAll(async () => {
    org = await newOrg('Catalogue org');
    await setOrgPlan(org, 'enterprise');
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, ...body }), 201);
    cam = await product({ name: 'Dome camera', sku: 'CT-CAM', price: 3000, purchasePrice: 1700, brand: 'Leo', category: 'Cameras', description: 'For shops and offices.', specs: [{ name: 'Resolution', value: '4 MP' }], trackStock: true, openingStock: 37 });
    cable = await product({ name: 'Cable roll', sku: 'CT-CBL', price: 400, brand: 'Wirex', category: 'Cables', trackStock: true });
    off = await product({ name: 'Retired recorder', price: 900, brand: 'Old', category: 'Recorders', active: false });
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Shop Dealer', phone: '9840066001', company: 'Shop Dealer' }), 201);
    const dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    D = await login(org, `network/${dealer.id}`, 'Person at Shop Dealer');
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Shop Vendor', phone: '9840066002' }), 201);
    Vd = await login(org, `vendor/${vendor.id}`, 'Person at Shop Vendor');
  });

  it('browses by category, brand and new arrivals, and lists only what is on sale', async () => {
    const all = await list();
    expect(all.items.map((i) => i.id)).toEqual([cable.id, cam.id]);
    expect(all.categories).toEqual(['Cables', 'Cameras']);
    expect(all.brands).toEqual(['Leo', 'Wirex']);
    expect((await list({ category: 'Cameras' })).items.map((i) => i.id)).toEqual([cam.id]);
    expect((await list({ brand: 'Wirex' })).items.map((i) => i.id)).toEqual([cable.id]);
    const fresh = await list({ fresh: '1', sort: 'new' });
    expect(fresh.items.map((i) => [i.id, i.isNew])).toEqual([[cable.id, true], [cam.id, true]]);
  });

  it('shows one product with its description and specifications, and never a cost, a vendor or the company’s quantity', async () => {
    const one = ok(await api.get(`${V}/portal/trade/catalog/${cam.id}`).set(D.auth));
    expect(one).toMatchObject({ name: 'Dome camera', description: 'For shops and offices.', specs: [{ name: 'Resolution', value: '4 MP' }], companyStock: 'in', available: 0 });
    expect(one.prices[0]).toMatchObject({ from: 'company', price: 300000 });
    const everything = JSON.stringify([one, await list()]);
    expect(everything).not.toMatch(/purchase|vendor|170000|"stock"|37/i);
    expect((await list({ category: 'Cables' })).items[0].companyStock).toBe('out');
  });

  it('refuses a switched-off product and a vendor’s login', async () => {
    expect((await api.get(`${V}/portal/trade/catalog/${off.id}`).set(D.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/catalog/${cam.id}`).set(Vd.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/trade/catalog`).set(Vd.auth)).status).toBe(403);
  });
});

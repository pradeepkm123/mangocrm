import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';

/**
 * A product's page for a distributor or dealer: shelves by series, pictures and PDF documents, accessories,
 * favourites, and the shared link, which carries no price, stock or partner.
 */
useTestApp();

const V = '/api/v1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

describe('Partner product pages', () => {
  let org, D, D2, cam, dome, bracket;
  const upload = async (purpose, name, mime, buffer = PNG) =>
    ok(await api.post(`${V}/files`).set(org.auth).field('purpose', purpose).attach('file', buffer, { filename: name, contentType: mime }), 201);
  const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, price: 100, ...body }), 201);
  const page = async (id, who = D) => ok(await api.get(`${V}/portal/trade/catalog/${id}`).set(who.auth));
  async function dealer(name, phone) {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const p = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
    const add = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(org.auth).send({ name, email }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
    return { auth: { Authorization: `Bearer ${acc.accessToken}` } };
  }

  beforeAll(async () => {
    org = await newOrg('Page org');
    await setOrgPlan(org, 'enterprise');
    const front = await upload('product.photo', 'front.png', 'image/png');
    const side = await upload('product.photo', 'side.png', 'image/png');
    const manual = await upload('product.document', 'manual.pdf', 'application/pdf', Buffer.from('%PDF-1.4 made up'));
    bracket = await product({ name: 'Bracket', category: 'Cameras', brand: 'Leo' });
    cam = await product({ name: 'Alpha camera', category: 'Cameras', brand: 'Leo', series: 'Pro', purchasePrice: 61 });
    dome = await product({
      name: 'Dome camera', category: 'Cameras', brand: 'Leo', series: 'Pro', purchasePrice: 61, photoId: front.id, photoIds: [side.id], sellingPoints: 'Sees at night\nBuilt-in mic',
      specs: [{ group: 'Power', name: 'Supply', value: '12 V' }], manuals: [{ fileId: manual.id, name: 'User manual' }], accessoryIds: [bracket.id],
    });
    D = await dealer('First Dealer', '9840055001');
    D2 = await dealer('Second Dealer', '9840055002');
  });

  it('shelves the products of a category by series, else by brand', async () => {
    const r = ok(await api.get(`${V}/portal/trade/shelves?category=Cameras`).set(D.auth));
    expect(r.categories).toEqual(['Cameras']);
    expect(r.shelves.map((s) => [s.series, s.total, s.items.map((i) => i.name)])).toEqual([['Leo', 1, ['Bracket']], ['Pro', 2, ['Alpha camera', 'Dome camera']]]);
    expect(ok(await api.get(`${V}/portal/trade/catalog?series=Leo`).set(D.auth)).items.map((i) => i.name)).toEqual(['Bracket']);
  });

  it('gives the page its pictures, documents, accessories and neighbours, and the documents open', async () => {
    const p = await page(dome.id);
    expect(p.photos).toHaveLength(2);
    expect(p).toMatchObject({ sellingPoints: 'Sees at night\nBuilt-in mic', specs: [{ group: 'Power', name: 'Supply', value: '12 V' }], previousId: bracket.id, nextId: null });
    expect(p.accessories.map((a) => a.name)).toEqual(['Bracket']);
    expect(p.manuals).toEqual([{ name: 'User manual', url: expect.stringContaining('/files/') }]);
    const file = await api.get(p.manuals[0].url.slice(p.manuals[0].url.indexOf('/api/')));
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/application\/pdf/);
    expect(JSON.stringify(p)).not.toMatch(/purchase|vendor|6100/i);
  });

  it('keeps each partner its own favourites and shows only how many marked a product', async () => {
    expect(ok(await api.post(`${V}/portal/trade/catalog/${dome.id}/favourite`).set(D.auth))).toEqual({ favourite: true, favourites: 1 });
    ok(await api.post(`${V}/portal/trade/catalog/${dome.id}/favourite`).set(D.auth)); // again: still one
    expect(await page(dome.id, D2)).toMatchObject({ favourite: false, favourites: 1 });
    expect(ok(await api.get(`${V}/portal/trade/catalog?fav=1`).set(D.auth)).items.map((i) => i.id)).toEqual([dome.id]);
    expect(ok(await api.get(`${V}/portal/trade/catalog?fav=1`).set(D2.auth)).items).toEqual([]);
    expect(ok(await api.delete(`${V}/portal/trade/catalog/${dome.id}/favourite`).set(D.auth))).toEqual({ favourite: false, favourites: 0 });
  });

  it('shares a product with anyone, without price or stock, until it is switched off', async () => {
    const { share } = await page(dome.id);
    const open = await api.get(`${V}/public/products/${share}`);
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    expect(open.body.data.name).toBe('Dome camera');
    expect(Object.keys(open.body.data).sort()).toEqual(['brand', 'category', 'description', 'installDocs', 'manuals', 'name', 'photos', 'sellingPoints', 'series', 'sku', 'specs']);
    expect((await api.get(`${V}/public/products/${cam.id}.${share.split('.')[1]}`)).status).toBe(404);
    ok(await api.patch(`${V}/products/${dome.id}`).set(org.auth).send({ active: false }));
    expect((await api.get(`${V}/public/products/${share}`)).status).toBe(404);
  });

  it('refuses a document that is not a PDF and a product as its own accessory', async () => {
    const pic = await upload('product.document', 'x.png', 'image/png');
    expect((await api.patch(`${V}/products/${cam.id}`).set(org.auth).send({ manuals: [{ fileId: pic.id, name: 'x' }] })).status).toBe(400);
    expect((await api.patch(`${V}/products/${cam.id}`).set(org.auth).send({ accessoryIds: [cam.id] })).status).toBe(400);
  });
});

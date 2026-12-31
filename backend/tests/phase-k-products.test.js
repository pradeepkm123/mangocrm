import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { parseCsvRows } from '../src/services/helpers.js';

/**
 * Phase K2 (brief §6), through the API: a product's specifications and its barcode. Specifications:
 * validated, saved in order, shown on the product's view, in the CSV export and read back on import.
 * Barcodes: EAN-13 / UPC-A / EAN-8 check digits, Code 128 text, one per product and unique in the
 * company among products not deleted; the lookup by barcode, the pickers' search and the partner
 * portal's catalogue (an exact barcode first), the vendor's own order lines, the CSV.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const msg = (r) => r.body.error?.message || '';
const fieldError = (r, k) => {
  const v = r.body.error?.details?.fieldErrors?.[k];
  return Array.isArray(v) ? v[0] : v || '';
};
const as = (who) => ({
  get: (p) => api.get(V + p).set(who.auth),
  post: (p, b = {}) => api.post(V + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V + p).set(who.auth).send(b),
  del: (p) => api.delete(V + p).set(who.auth),
});

let seq = 0;
async function member(org, name, permissions) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name, scope: 'all', permissions }), 201);
  seq += 1;
  const email = `phasek2-${seq}-${Date.now()}@example.com`;
  ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!' }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { auth: bearer(login.accessToken) };
}
/** A portal login for a vendor (`vendor/<id>`) or a distributor or dealer (`network/<id>`). */
async function portalLogin(org, path, name) {
  seq += 1;
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.k2.${seq}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/${path}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}

// Known-good codes: EAN-13, UPC-A and EAN-8 with their check digits.
const EAN13 = '4006381333931';
const UPCA = '036000291452';
const EAN8 = '96385074';

describe('K2 product specifications', () => {
  let A;
  beforeAll(async () => {
    A = as(await newOrg('Specs'));
  });

  it('saves the specifications trimmed and in order, shows them on the product, and replaces the list on an edit', async () => {
    const p = ok(await A.post('/products', {
      name: 'Bullet Camera 4MP', price: 3200, gstRate: 18,
      specs: [{ name: ' Resolution ', value: ' 4 MP ' }, { name: 'Lens', value: '2.8 mm' }, { name: 'Night vision' }],
    }), 201);
    expect(p.specs).toEqual([{ name: 'Resolution', value: '4 MP' }, { name: 'Lens', value: '2.8 mm' }, { name: 'Night vision', value: '' }]);
    const view = ok(await A.get(`/billing/products/${p.id}/detail`));
    expect(view.product.specs).toEqual(p.specs);
    const listed = ok(await A.get('/products?q=Bullet Camera 4MP'))[0];
    expect(listed.specs).toHaveLength(3);

    // An edit sends the whole list: a removed one goes, the order is the one sent.
    const edited = ok(await A.patch(`/products/${p.id}`, { specs: [{ name: 'Lens', value: '3.6 mm' }, { name: 'Resolution', value: '4 MP' }] }));
    expect(edited.specs).toEqual([{ name: 'Lens', value: '3.6 mm' }, { name: 'Resolution', value: '4 MP' }]);
    // An edit without specs keeps them; an empty list clears them.
    expect(ok(await A.patch(`/products/${p.id}`, { price: 3300 })).specs).toHaveLength(2);
    expect(ok(await A.patch(`/products/${p.id}`, { specs: [] })).specs).toEqual([]);
    // A product made without specifications has none.
    expect(ok(await A.post('/products', { name: 'Plain item', price: 10 }), 201).specs).toEqual([]);
  });

  it('refuses an empty name, a name twice (any case), more than 30, and the characters that would break the CSV column', async () => {
    const bad = async (specs) => {
      const r = await A.post('/products', { name: 'Spec check', price: 10, specs });
      expect(r.status).toBe(422);
      return fieldError(r, 'specs');
    };
    expect(await bad([{ name: '  ', value: '4 MP' }])).toMatch(/Give each specification a name/);
    expect(await bad([{ name: 'Lens', value: '2.8 mm' }, { name: 'lens', value: '3.6 mm' }])).toMatch(/only once/);
    expect(await bad(Array.from({ length: 31 }, (_, i) => ({ name: `Spec ${i}`, value: 'x' })))).toMatch(/Up to 30/);
    expect(await bad([{ name: 'Ratio: wide', value: '16:9' }])).toMatch(/cannot have : or ;/);
    expect(await bad([{ name: 'Power', value: '12V; 1A' }])).toMatch(/not ;/);
    // Thirty is fine, and a colon inside a value is fine.
    const thirty = Array.from({ length: 30 }, (_, i) => ({ name: `Spec ${i}`, value: i === 0 ? '16:9' : 'x' }));
    expect(ok(await A.post('/products', { name: 'Thirty specs', price: 10, specs: thirty }), 201).specs).toHaveLength(30);
  });
});

describe('K2 barcodes: check digits, uniqueness, lookup and search', () => {
  let org, A, B, cam, dome;
  beforeAll(async () => {
    org = await newOrg('Barcodes');
    A = as(org);
    B = as(await newOrg('Other company'));
    cam = ok(await A.post('/products', { name: 'Zoom Camera', sku: 'ZC-1', price: 5000, barcode: ` ${EAN13} ` }), 201);
    dome = ok(await A.post('/products', { name: 'Dome Camera', price: 2500, barcode: 'CAM-2MP/04' }), 201);
  });

  it('checks the EAN-13, UPC-A and EAN-8 check digit and allows Code 128 text of 4 to 48 printable characters', async () => {
    expect(cam.barcode).toBe(EAN13); // trimmed
    const make = (barcode) => A.post('/products', { name: `Item ${barcode}`, price: 10, barcode });
    // Good codes of each kind.
    expect(ok(await make(UPCA), 201).barcode).toBe(UPCA);
    expect(ok(await make(EAN8), 201).barcode).toBe(EAN8);
    expect(ok(await make('5901234123457'), 201).barcode).toBe('5901234123457');
    // A wrong last digit is refused, with the digit it should be.
    const e13 = await make('4006381333932');
    expect(e13.status).toBe(422);
    expect(fieldError(e13, 'barcode')).toMatch(/EAN-13.*should be 1/);
    const upc = await make('036000291453');
    expect(upc.status).toBe(422);
    expect(fieldError(upc, 'barcode')).toMatch(/UPC-A.*should be 2/);
    const e8 = await make('96385075');
    expect(e8.status).toBe(422);
    expect(fieldError(e8, 'barcode')).toMatch(/EAN-8.*should be 4/);
    // Other lengths of digits are Code 128 text; too short, too long or not printable is refused.
    expect(ok(await make('1234567890'), 201).barcode).toBe('1234567890');
    expect((await make('AB1')).status).toBe(422);
    expect((await make('X'.repeat(49))).status).toBe(422);
    expect(fieldError(await make('CAMÉRA-01'), 'barcode')).toMatch(/keyboard symbols/);
  });

  it('keeps a barcode in one form: a number’s spaces and hyphens dropped, an EAN-13 starting with 0 as its UPC-A; takes a UPC-E; refuses a spreadsheet’s number', async () => {
    // Typed as printed under the bars: kept as the scanner sends it, found by it, and one barcode with it.
    const typed = ok(await A.post('/products', { name: 'Printed code', price: 10, barcode: '8 901234 567890' }), 201);
    expect(typed.barcode).toBe('8901234567890');
    expect(ok(await A.get('/products/barcode?code=8901234567890')).id).toBe(typed.id);
    expect(ok(await A.get(`/products/barcode?code=${encodeURIComponent('890-1234-56789-0')}`)).id).toBe(typed.id);
    const dup = await A.post('/products', { name: 'Hyphen copy', price: 10, barcode: '890-1234-56789-0' });
    expect(dup.status).toBe(409);
    expect(msg(dup)).toBe('The barcode 8901234567890 is already on Printed code');
    // A UPC-A and the EAN-13 a scanner may send for it are one barcode, found either way.
    const upc = ok(await A.post('/products', { name: 'Import pack', price: 10, barcode: '0012345678905' }), 201);
    expect(upc.barcode).toBe('012345678905');
    expect(ok(await A.get('/products/barcode?code=0012345678905')).id).toBe(upc.id);
    expect(ok(await A.get('/products/barcode?code=012345678905')).id).toBe(upc.id);
    expect(ok(await A.get('/products?q=0012345678905'))[0].id).toBe(upc.id);
    expect(msg(await A.post('/products', { name: 'Other pack', price: 10, barcode: '012345678905' }))).toBe('The barcode 012345678905 is already on Import pack');
    // A UPC-E (its check digit is its UPC-A's), kept as the UPC-A it stands for; a wrong one names both check digits.
    expect(ok(await A.post('/products', { name: 'Small pack', price: 10, barcode: '04252614' }), 201).barcode).toBe('042100005264');
    expect(fieldError(await A.post('/products', { name: 'Small pack 2', price: 10, barcode: '04252615' }), 'barcode')).toMatch(/EAN-8 or UPC-E barcode.*should be 0 for an EAN-8 or 4 for a UPC-E/);
    // A spreadsheet's scientific notation is no barcode.
    expect(fieldError(await A.post('/products', { name: 'Sheet item', price: 10, barcode: '8.90123E+12' }), 'barcode')).toMatch(/spreadsheet turned this barcode into a number/);
  });

  it('keeps one barcode per product in the company, with a clear 409 naming the other product', async () => {
    const r = await A.post('/products', { name: 'Copy camera', price: 10, barcode: EAN13 });
    expect(r.status).toBe(409);
    expect(msg(r)).toBe(`The barcode ${EAN13} is already on Zoom Camera (SKU ZC-1)`);
    expect(fieldError(r, 'barcode')).toBe(msg(r));
    expect(r.body.error.details.productId).toBe(cam.id);
    // An edit to another product's barcode is refused the same way; saving its own again is fine.
    const u = await A.patch(`/products/${dome.id}`, { barcode: EAN13 });
    expect(u.status).toBe(409);
    expect(msg(u)).toMatch(/already on Zoom Camera/);
    expect(ok(await A.patch(`/products/${cam.id}`, { barcode: EAN13, price: 5100 })).barcode).toBe(EAN13);
    // Another company may use the same barcode.
    expect(ok(await B.post('/products', { name: 'Their camera', price: 10, barcode: EAN13 }), 201).barcode).toBe(EAN13);
    // Two saves of one new barcode at the same moment: one wins, the other is told which product has it.
    const both = await Promise.all(['Race one', 'Race two'].map((name) => A.post('/products', { name, price: 10, barcode: 'RACE-0001' })));
    expect(both.map((x) => x.status).sort()).toEqual([201, 409]);
    const won = both.find((x) => x.status === 201).body.data;
    expect(msg(both.find((x) => x.status === 409))).toBe(`The barcode RACE-0001 is already on ${won.name}`);
  });

  it('lets a deleted product’s barcode be used again, and many products have none', async () => {
    const old = ok(await A.post('/products', { name: 'Old recorder', price: 10, barcode: 'NVR-OLD-8' }), 201);
    expect((await A.post('/products', { name: 'New recorder', price: 10, barcode: 'NVR-OLD-8' })).status).toBe(409);
    expect((await A.del(`/products/${old.id}`)).status).toBe(204);
    const fresh = ok(await A.post('/products', { name: 'New recorder', price: 10, barcode: 'NVR-OLD-8' }), 201);
    expect(fresh.barcode).toBe('NVR-OLD-8');

    // Empty or missing barcodes never clash.
    const none = [];
    for (const barcode of ['', undefined, null, '   ']) none.push(ok(await A.post('/products', { name: `No code ${none.length}`, price: 10, ...(barcode === undefined ? {} : { barcode }) }), 201));
    expect(none.every((p) => p.barcode === undefined)).toBe(true);
    // Clearing a barcode ('' or null) unsets it and frees it.
    expect(ok(await A.patch(`/products/${fresh.id}`, { barcode: '' })).barcode).toBeUndefined();
    const again = ok(await A.patch(`/products/${none[0].id}`, { barcode: 'NVR-OLD-8' }));
    expect(again.barcode).toBe('NVR-OLD-8');
    expect(ok(await A.patch(`/products/${again.id}`, { barcode: null })).barcode).toBeUndefined();
  });

  it('finds the product of a scanned barcode (exact, else in another case), only in the company and with products.view', async () => {
    const hit = ok(await A.get(`/products/barcode?code=${EAN13}`));
    expect(hit).toMatchObject({ id: cam.id, name: 'Zoom Camera', barcode: EAN13 });
    // A camera reads Code 128 letters as capitals: matched in another case too.
    expect(ok(await A.get(`/products/barcode?code=${encodeURIComponent('cam-2mp/04')}`)).id).toBe(dome.id);
    const none = await A.get('/products/barcode?code=5901234123450');
    expect(none.status).toBe(404);
    expect(msg(none)).toBe('No product has the barcode 5901234123450');
    expect((await A.get('/products/barcode')).status).toBe(422);
    // The other company's product with the same code is its own.
    expect(ok(await B.get(`/products/barcode?code=${EAN13}`)).name).toBe('Their camera');
    expect((await B.get('/products/barcode?code=CAM-2MP/04')).status).toBe(404);
    const noProducts = await member(org, 'Billing view only', ['billing.view']);
    expect((await api.get(`${V}/products/barcode?code=${EAN13}`).set(noProducts.auth)).status).toBe(403);
  });

  it('puts the barcode’s product first in the pickers’ search, then the rest by name, across pages', async () => {
    // A product whose name holds the code sorts before it by name; the barcode's product still comes first.
    const named = ok(await A.post('/products', { name: `Adapter for ${EAN13}`, price: 10 }), 201);
    const s = (await A.get(`/products?q=${EAN13}&active=true`)).body;
    expect(s.data.map((p) => p.id)).toEqual([cam.id, named.id]);
    expect(s.meta.total).toBe(2);
    const p1 = (await A.get(`/products?q=${EAN13}&limit=1&page=1`)).body;
    const p2 = (await A.get(`/products?q=${EAN13}&limit=1&page=2`)).body;
    expect([p1.data[0].id, p2.data[0].id]).toEqual([cam.id, named.id]);
    expect(p2.meta.total).toBe(2);
    // A partial barcode is no match (only the whole code is).
    expect((await A.get(`/products?q=${EAN13.slice(0, 9)}`)).body.data.map((p) => p.id)).toEqual([named.id]);
    // The inventory list (stock-tracked products) is searched the same way.
    ok(await A.patch(`/products/${cam.id}`, { trackStock: true }));
    expect(ok(await A.get(`/billing/inventory?q=${EAN13}`)).data.map((p) => p.id)).toEqual([cam.id]);
  });
});

describe('K2 the partner portal: the catalogue search and the vendor’s order lines', () => {
  let org, cam, hidden, dealer, vendor, D, Vd;
  beforeAll(async () => {
    org = await newOrg('Portal barcodes');
    await setOrgPlan(org, 'enterprise');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Zeta Camera', price: 2500, purchasePrice: 1000, gstRate: 18, barcode: EAN13 }), 201);
    ok(await api.post(`${V}/products`).set(org.auth).send({ name: `A ${EAN13} bracket`, price: 100, gstRate: 18 }), 201);
    hidden = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Retired camera', price: 100, gstRate: 18, barcode: UPCA, active: false }), 201);
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Scan Dealer', phone: '9840079001', company: 'Scan Dealer' }), 201);
    dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind: 'dealer' }), 201);
    D = await portalLogin(org, `network/${dealer.id}`, 'Person at Scan Dealer');
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Scan Vendor', phone: '9840079002' }), 201);
    Vd = await portalLogin(org, `vendor/${vendor.id}`, 'Person at Scan Vendor');
  });

  it('a dealer’s catalogue search finds an exact barcode first and shows it; never a product switched off; never for a vendor', async () => {
    const r = ok(await api.get(`${V}/portal/trade/catalog?q=${EAN13}`).set(D.auth));
    expect(r.items.map((i) => i.name)).toEqual(['Zeta Camera', `A ${EAN13} bracket`]);
    expect(r.items[0]).toMatchObject({ id: cam.id, barcode: EAN13 });
    expect(r.total).toBe(2);
    // The partner guard keeps the catalogue to active products: a switched-off product's barcode finds nothing.
    expect(ok(await api.get(`${V}/portal/trade/catalog?q=${UPCA}`).set(D.auth)).items).toEqual([]);
    expect(hidden.active).toBe(false);
    expect((await api.get(`${V}/portal/trade/catalog?q=${EAN13}`).set(Vd.auth)).status).toBe(403);
    // Partners never reach the staff lookup.
    expect((await api.get(`${V}/products/barcode?code=${EAN13}`).set(D.auth)).status).toBe(403);
  });

  it('a dealer’s catalogue finds a UPC-A product by the EAN-13 a scanner sends for it', async () => {
    const pack = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Imported pack', price: 100, gstRate: 18, barcode: '012345678905' }), 201);
    expect(ok(await api.get(`${V}/portal/trade/catalog?q=0012345678905`).set(D.auth)).items.map((i) => [i.id, i.barcode])).toEqual([[pack.id, '012345678905']]);
  });

  it('a vendor sees the barcodes of its own order’s products (its dispatch tells them from serial numbers)', async () => {
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', items: [{ productId: cam.id, qty: 2, unitPrice: 1000, gstRate: 18 }] }), 201);
    const view = ok(await api.get(`${V}/portal/vendor/orders/${po.id}`).set(Vd.auth));
    expect(view.items).toEqual([expect.objectContaining({ name: 'Zeta Camera', barcode: EAN13 })]);
  });
});

describe('K2 the product CSV: specifications and barcodes out and back in', () => {
  let A, existing;
  const preview = (csv, extra = {}) => A.post('/billing/import/products/preview', { csv, ...extra });
  const commit = (csv, extra = {}) => A.post('/billing/import/products/commit', { csv, ...extra });
  beforeAll(async () => {
    A = as(await newOrg('Product CSV'));
    existing = ok(await A.post('/products', { name: 'Existing NVR', sku: 'NVR-8', price: 6000, barcode: EAN8 }), 201);
  });

  it('imports both columns with the same checks as the form, and refuses a barcode another product or an earlier row has', async () => {
    const csv = [
      'Name,SKU,Selling price,Barcode,Specifications',
      `Turret Camera,TC-1,2800,${EAN13},Resolution: 4 MP; Lens: 2.8 mm; Night vision`,
      'Bad check,BC-1,100,4006381333932,',
      `Clash with NVR,CN-1,100,${EAN8},`,
      `Same code again,SC-1,100,${EAN13},`,
      'Doubled spec,DS-1,100,,Lens: 2.8 mm; lens: 3.6 mm',
      'No code,NC-1,100,,',
    ].join('\n');
    const pv = ok(await preview(csv));
    expect(pv.matched).toMatchObject({ barcode: 'barcode', specs: 'specifications' });
    expect(pv.rows.map((r) => r.action)).toEqual(['create', 'error', 'error', 'error', 'error', 'create']);
    expect(pv.rows[1].errors.join()).toMatch(/^Barcode: Not a valid EAN-13 barcode/);
    expect(pv.rows[2].errors).toEqual([`Barcode: ${EAN8} is already on Existing NVR`]);
    expect(pv.rows[3].errors).toEqual([`Barcode: ${EAN13} is already on an earlier row of this file`]);
    expect(pv.rows[4].errors.join()).toMatch(/^Specifications: Each specification name only once/);
    expect(pv.fields.map((f) => f.key)).toEqual(expect.arrayContaining(['barcode', 'specs']));

    const cm = ok(await commit(csv));
    expect(cm).toMatchObject({ created: 2, invalid: 4 });
    expect(cm.errors.map((e) => e.row)).toEqual([3, 4, 5, 6]);
    const turret = ok(await A.get(`/products/barcode?code=${EAN13}`));
    expect(turret).toMatchObject({ name: 'Turret Camera', sku: 'TC-1', specs: [{ name: 'Resolution', value: '4 MP' }, { name: 'Lens', value: '2.8 mm' }, { name: 'Night vision', value: '' }] });
    expect(ok(await A.get('/products?q=NC-1'))[0].barcode).toBeUndefined();

    // Updating by SKU: the matched product may keep or change its barcode, a blank cell changes nothing.
    const upd = 'SKU,Name,Selling price,Barcode,Specifications\nNVR-8,Existing NVR,6100,,Channels: 8\nTC-1,Turret Camera,2900,73513537,\n';
    expect(ok(await commit(upd, { update: true }))).toMatchObject({ updated: 2, invalid: 0 });
    const nvr = ok(await A.get(`/billing/products/${existing.id}/detail`)).product;
    expect(nvr).toMatchObject({ barcode: EAN8, price: 610000, specs: [{ name: 'Channels', value: '8' }] });
    expect(ok(await A.get('/products/barcode?code=73513537'))).toMatchObject({ name: 'Turret Camera', specs: expect.arrayContaining([{ name: 'Lens', value: '2.8 mm' }]) });
  });

  it('exports the barcode and the specifications, and the exported file reads back unchanged', async () => {
    const ex = await A.get('/billing/products/export');
    expect(ex.status).toBe(200);
    const rows = parseCsvRows(ex.text);
    const head = rows[0].map((h) => h.trim());
    expect(head.slice(0, 3)).toEqual(['Name', 'SKU', 'Barcode']);
    expect(head).toContain('Specifications');
    const turret = rows.find((r) => r[0] === 'Turret Camera');
    expect(turret[head.indexOf('Barcode')]).toBe('73513537');
    expect(turret[head.indexOf('Specifications')]).toBe('Resolution: 4 MP; Lens: 2.8 mm; Night vision');
    // Back in with updates: every product is matched, nothing is refused, and the specifications stay as they were.
    const back = ok(await commit(ex.text, { update: true }));
    expect(back).toMatchObject({ created: 0, invalid: 0 });
    expect(ok(await A.get('/products/barcode?code=73513537')).specs).toEqual([{ name: 'Resolution', value: '4 MP' }, { name: 'Lens', value: '2.8 mm' }, { name: 'Night vision', value: '' }]);
    // The template shows both columns.
    const t = await A.get('/billing/import/products/template');
    expect(t.text).toMatch(/Barcode,Specifications/);
    expect(t.text).toContain('Resolution: 2 MP; Lens: 3.6 mm');
  });

  it('refuses a barcode a spreadsheet mangled, reads a placeholder as no barcode, and keeps a long specification as its details', async () => {
    const LONG = '2MP bullet camera with 30 m smart IR, IP67 weatherproof housing, 3.6 mm fixed lens, H.265+';
    const csv = [
      'Name,SKU,Selling price,Barcode,Specifications',
      'Sci row,SR-1,100,8.90123E+12,',
      'Lost zero,LZ-1,100,12345678905,',
      'Dash row,DR-1,100,-,',
      'Na row,NR-1,100,N/A,',
      'None row,NO-1,100,none,',
      'Zeros row,ZR-1,100,0000,',
      `Long spec,LS-1,100,,"${LONG}"`,
    ].join('\n');
    const pv = ok(await preview(csv));
    expect(pv.rows.map((r) => r.action)).toEqual(['error', 'error', 'create', 'create', 'create', 'create', 'create']);
    expect(pv.rows[0].errors.join()).toMatch(/^Barcode: A spreadsheet turned this barcode into a number \(8\.90123E\+12\)/);
    expect(pv.rows[1].errors).toEqual(['Barcode: This looks like the barcode 012345678905 with its leading 0 cut off by a spreadsheet: format the column as Text and type the barcode again']);
    const cm = ok(await commit(csv));
    expect(cm).toMatchObject({ created: 5, invalid: 2 });
    for (const sku of ['DR-1', 'NR-1', 'NO-1', 'ZR-1']) expect(ok(await A.get(`/products?q=${sku}`))[0].barcode).toBeUndefined();
    expect(ok(await A.get('/products?q=LS-1'))[0].specs).toEqual([{ name: 'Details', value: LONG }]);
  });

  it('lets a later row take the barcode an earlier update row moved a product off', async () => {
    ok(await A.post('/products', { name: 'Mover', sku: 'MV-1', price: 10, barcode: 'MOVE-OLD-1' }), 201);
    const swap = 'SKU,Name,Selling price,Barcode\nMV-1,Mover,10,MOVE-NEW-1\nTK-1,Taker,10,MOVE-OLD-1\n';
    expect(ok(await preview(swap, { update: true })).rows.map((r) => [r.action, r.errors])).toEqual([['update', []], ['create', []]]);
    expect(ok(await commit(swap, { update: true }))).toMatchObject({ updated: 1, created: 1, invalid: 0 });
    expect(ok(await A.get('/products/barcode?code=MOVE-OLD-1')).name).toBe('Taker');
    expect(ok(await A.get('/products/barcode?code=MOVE-NEW-1')).name).toBe('Mover');
    // The other way round (the taker first), the barcode is still the mover's: refused.
    ok(await A.post('/products', { name: 'Mover two', sku: 'MV-2', price: 10, barcode: 'MOVE-OLD-2' }), 201);
    const early = 'SKU,Name,Selling price,Barcode\nTK-2,Taker two,10,MOVE-OLD-2\nMV-2,Mover two,10,MOVE-NEW-2\n';
    expect(ok(await preview(early, { update: true })).rows[0].errors).toEqual(['Barcode: MOVE-OLD-2 is already on Mover two']);
  });
});

describe('K2 barcodes after the review: numbered labels, GTIN-14 and UPC-E forms, case, and the CSV', () => {
  let A;
  const make = (name, barcode) => A.post('/products', { name, price: 10, barcode });
  const preview = (csv, extra = {}) => A.post('/billing/import/products/preview', { csv, ...extra });
  const commit = (csv, extra = {}) => A.post('/billing/import/products/commit', { csv, ...extra });
  beforeAll(async () => {
    A = as(await newOrg('Barcode forms'));
  });

  it('keeps a numbered label with hyphens or spaces as printed (Code 128), and a GTIN typed with them as the GTIN', async () => {
    expect(ok(await make('Label one', '2024-0001'), 201).barcode).toBe('2024-0001');
    expect(ok(await make('Label two', '1234-5678'), 201).barcode).toBe('1234-5678');
    expect(ok(await make('Label three', '100 200 300 400'), 201).barcode).toBe('100 200 300 400');
    expect(ok(await A.get(`/products/barcode?code=${encodeURIComponent('2024-0001')}`)).name).toBe('Label one');
    // The same digits with no hyphen are a number of EAN-8 length: their check digit must be right.
    expect(fieldError(await make('Label bare', '20240001'), 'barcode')).toMatch(/EAN-8.*should be 4/);
    // A real GTIN typed with hyphens is still the GTIN.
    expect(ok(await make('Printed GTIN', '590-1234-12345-7'), 201).barcode).toBe('5901234123457');
  });

  it('keeps a GTIN-14 starting with 0 as the EAN-13 after it, found by either, and checks its check digit', async () => {
    const p = ok(await make('Case pack', '08901234567890'), 201);
    expect(p.barcode).toBe('8901234567890');
    expect(ok(await A.get('/products/barcode?code=8901234567890')).id).toBe(p.id);
    expect(ok(await A.get('/products/barcode?code=08901234567890')).id).toBe(p.id);
    expect((await make('Case pack copy', '8901234567890')).status).toBe(409);
    expect(fieldError(await make('Mistyped pack', '08901234567891'), 'barcode')).toMatch(/GTIN-14.*should be 0/);
    // Two zeros before a UPC-A: the UPC-A.
    expect(ok(await make('Zero pack', '00036000291452'), 201).barcode).toBe('036000291452');
    // Fourteen digits starting with another digit stay as they are (an internal label, or another trade item).
    expect(ok(await make('Outer case', '18901234567897'), 201).barcode).toBe('18901234567897');
  });

  it('keeps a UPC-E as the UPC-A it stands for: one barcode, found by either', async () => {
    const p = ok(await make('Small UPC-E pack', '04252614'), 201);
    expect(p.barcode).toBe('042100005264');
    expect(ok(await A.get('/products/barcode?code=04252614')).id).toBe(p.id);
    expect(ok(await A.get('/products/barcode?code=042100005264')).id).toBe(p.id);
    expect(ok(await A.get('/products?q=04252614'))[0].id).toBe(p.id);
    expect(msg(await make('Its UPC-A', '042100005264'))).toBe('The barcode 042100005264 is already on Small UPC-E pack');
  });

  it('refuses a barcode another product has in another case, as the lookup matches it', async () => {
    ok(await make('Alpha dome', 'abc-123'), 201);
    const r = await make('Beta dome', 'ABC-123');
    expect(r.status).toBe(409);
    expect(msg(r)).toBe('The barcode ABC-123 is already on Alpha dome');
    expect(ok(await A.get('/products/barcode?code=Abc-123')).name).toBe('Alpha dome');
    // Its own barcode in another case is fine.
    const own = ok(await A.get('/products/barcode?code=abc-123'));
    expect(ok(await A.patch(`/products/${own.id}`, { barcode: 'ABC-123' })).barcode).toBe('ABC-123');
    // In the CSV too.
    const pv = ok(await preview('Name,SKU,Selling price,Barcode\nGamma dome,GD-1,10,abc-123\n'));
    expect(pv.rows[0].errors).toEqual(['Barcode: abc-123 is already on Alpha dome']);
  });

  it('reads #N/A, NULL and nan as no barcode, refuses a spreadsheet error, and a refused row leaves its SKU to a later one', async () => {
    const taken = ok(await make('Holder', '96385074'), 201);
    const csv = [
      'Name,SKU,Selling price,Barcode',
      'Lookup miss,LM-1,10,#N/A',
      'Db null,DN-1,10,NULL',
      'Pandas nan,PN-1,10,nan',
      'Broken cell,BK-1,10,#REF!',
      `Retry item,RT-1,10,${taken.barcode}`,
      'Retry item,RT-1,10,',
    ].join('\n');
    const pv = ok(await preview(csv));
    expect(pv.rows.map((r) => r.action)).toEqual(['create', 'create', 'create', 'error', 'error', 'create']);
    expect(pv.rows[3].errors).toEqual(['Barcode: The cell holds a spreadsheet error (#REF!), not a barcode: fix the column and import again']);
    expect(pv.rows[4].errors).toEqual(['Barcode: 96385074 is already on Holder']);
    const cm = ok(await commit(csv));
    expect(cm).toMatchObject({ created: 4, invalid: 2, skipped: 0 });
    for (const sku of ['LM-1', 'DN-1', 'PN-1', 'RT-1']) expect(ok(await A.get(`/products?q=${sku}`))[0].barcode).toBeUndefined();
    // On an update, a placeholder changes nothing.
    ok(await A.patch(`/products/${ok(await A.get('/products?q=LM-1'))[0].id}`, { barcode: 'LM-CODE-1' }));
    expect(ok(await commit('SKU,Name,Selling price,Barcode\nLM-1,Lookup miss,12,#N/A\n', { update: true }))).toMatchObject({ updated: 1, invalid: 0 });
    expect(ok(await A.get('/products?q=LM-1'))[0]).toMatchObject({ barcode: 'LM-CODE-1', price: 1200 });
  });

  it('reads back a short number a product already has, and catches a UPC-A that lost two zeros', async () => {
    // Seven digits are Code 128 text in the form; 01234565 would be a valid EAN-8.
    const p = ok(await make('Seven digit label', '1234565'), 201);
    expect(p.barcode).toBe('1234565');
    const back = ok(await commit('SKU,Name,Selling price,Barcode\n,Seven digit label,11,1234565\n', { update: true }));
    expect(back).toMatchObject({ updated: 1, invalid: 0 });
    // A new row with such a number is still asked about; so is a UPC-A with both its zeros cut.
    const pv = ok(await preview('Name,SKU,Selling price,Barcode\nNew seven,NS-1,10,7654325\nTwo zeros,TZ-1,10,1234567895\n'));
    expect(pv.rows[0].errors).toEqual(['Barcode: This looks like the barcode 07654325 with its leading 0 cut off by a spreadsheet: format the column as Text and type the barcode again']);
    expect(pv.rows[1].errors).toEqual(['Barcode: This looks like the barcode 001234567895 with its leading zeros cut off by a spreadsheet: format the column as Text and type the barcode again']);
  });
});

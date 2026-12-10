import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
});

describe('billing import: column matching and updating existing records', () => {
  let A;
  beforeAll(async () => {
    const org = await newOrg('Importer');
    A = as(org);
  });

  it('lists the file headings, the fields and which column each field was read from', async () => {
    const csv = 'Item Name,Code,MRP,Tax %,Shelf\nPatch Cord 1m,PC-1,120,18,A1\n';
    const pv = (await A.post('/billing/import/products/preview', { csv })).body.data;
    expect(pv.headers.map((h) => h.label)).toEqual(['Item Name', 'Code', 'MRP', 'Tax %', 'Shelf']);
    expect(pv.matched).toMatchObject({ name: 'itemname', sku: 'code', gstRate: 'tax', price: null });
    expect(pv.unmatched).toEqual(['MRP', 'Shelf']);
    expect(pv.fields.find((f) => f.key === 'name')).toMatchObject({ label: 'Name', required: true });
    // "MRP" is not a name we know, so the price is missing until the person matches it
    expect(pv.rows[0].errors.join()).toMatch(/Selling price/);
    expect(pv.valid).toBe(0);

    const fixed = (await A.post('/billing/import/products/preview', { csv, mapping: { price: 'MRP' } })).body.data;
    expect(fixed.matched.price).toBe('mrp');
    expect(fixed).toMatchObject({ valid: 1, creates: 1, invalid: 0 });
    // a field can also be switched off
    const off = (await A.post('/billing/import/products/preview', { csv, mapping: { price: 'MRP', sku: '' } })).body.data;
    expect(off.matched.sku).toBeNull();
    expect(off.rows[0].data.sku).toBeUndefined();

    const cm = (await A.post('/billing/import/products/commit', { csv, mapping: { price: 'MRP' } })).body.data;
    expect(cm).toMatchObject({ created: 1, updated: 0, skipped: 0, invalid: 0 });
    const p = (await A.get('/products?q=Patch Cord')).body.data[0];
    expect(p).toMatchObject({ sku: 'PC-1', price: 12000, gstRate: 18 });
  });

  it('skips rows that already exist, or updates only the columns the file has', async () => {
    const made = (await A.post('/products', { name: 'Hard Disk 1TB', sku: 'HD-1', price: 4200, purchasePrice: 3500, gstRate: 18, brand: 'Seagate', trackStock: true, openingStock: 6 })).body.data;
    const csv = 'SKU,Name,Selling price,Opening stock\nHD-1,Hard Disk 1TB,4500,50\nHD-2,Hard Disk 2TB,6100,3\nHD-2,Hard Disk 2TB again,6100,3\n';

    const skip = (await A.post('/billing/import/products/preview', { csv })).body.data;
    expect(skip).toMatchObject({ total: 3, creates: 1, updates: 0, duplicates: 2 });
    expect(skip.rows.map((r) => r.action)).toEqual(['skip', 'create', 'repeat']);

    const upd = (await A.post('/billing/import/products/preview', { csv, update: true })).body.data;
    expect(upd).toMatchObject({ creates: 1, updates: 1, duplicates: 1, valid: 2 });
    expect(upd.rows.map((r) => r.action)).toEqual(['update', 'create', 'repeat']);

    const cm = (await A.post('/billing/import/products/commit', { csv, update: true })).body.data;
    expect(cm).toMatchObject({ created: 1, updated: 1, skipped: 1, invalid: 0 });
    const after = (await A.get(`/billing/inventory/${made.id}/log`)).body.data.product;
    // price updated; brand and purchase price untouched (not in the file); stock never changed by an update
    expect(after).toMatchObject({ price: 450000, purchasePrice: 350000, brand: 'Seagate', stock: 6 });
    // a new product's opening stock says it came from an import
    const hd2 = (await A.get('/products?q=Hard Disk 2TB')).body.data[0];
    const log = (await A.get(`/billing/inventory/${hd2.id}/log`)).body.data;
    expect(log.product.stock).toBe(3);
    expect(JSON.stringify(log)).toContain('"note":"Import"');
  });

  it('updates customers by phone (with their billing terms) and vendors by GSTIN', async () => {
    const c = (await A.post('/customers', { name: 'Kavya Stores', phone: '9800011122', city: 'Madurai' })).body.data;
    const ccsv = 'Name,Phone,Email,Credit limit,Credit days\nKavya Stores,9800011122,kavya@example.com,40000,30\nNew Buyer,9800011199,,,\n';
    const cm = (await A.post('/billing/import/customers/commit', { csv: ccsv, update: true })).body.data;
    expect(cm).toMatchObject({ created: 1, updated: 1, invalid: 0 });
    const cust = (await A.get(`/customers/${c.id}`)).body.data;
    expect(cust).toMatchObject({ email: 'kavya@example.com', city: 'Madurai' });
    const prof = (await A.get(`/billing/customers/${c.id}/profile`)).body.data;
    expect(prof).toMatchObject({ creditLimit: 4000000, creditDays: 30 });

    await A.post('/billing/vendors', { name: 'Old Name Traders', gstin: '33AAACO1234A1Z5', state: 'Tamil Nadu' });
    const vcsv = 'Supplier name,GSTIN,City\nNew Name Traders,33AAACO1234A1Z5,Salem\n';
    const kept = (await A.post('/billing/import/vendors/commit', { csv: vcsv })).body.data;
    expect(kept).toMatchObject({ created: 0, skipped: 1 });
    const vu = (await A.post('/billing/import/vendors/commit', { csv: vcsv, update: true })).body.data;
    expect(vu).toMatchObject({ updated: 1 });
    const v = (await A.get('/billing/vendors?q=Name Traders')).body.data;
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ name: 'New Name Traders', city: 'Salem', state: 'Tamil Nadu' });
  });

  it('rejects odd mapping keys and keeps the create permission per kind', async () => {
    const r = await A.post('/billing/import/products/preview', { csv: 'Name,Price\nA,1\n', mapping: { __proto__x: 'Name' } });
    expect(r.status).toBe(422);
    const org = await newOrg('ImportPerms');
    const exec = as(await addMember(org, 'sales_executive'));
    // the same check as the plain import: no products.create, no preview, whatever the options
    const res = await exec.post('/billing/import/products/preview', { csv: 'Name,Price\nA,1\n', update: true });
    expect(res.status).toBe(403);
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';

useTestApp();

const V1 = '/api/v1';
const as = (who) => ({
  get: (p) => api.get(V1 + p).set(who.auth),
  post: (p, b = {}) => api.post(V1 + p).set(who.auth).send(b),
  patch: (p, b) => api.patch(V1 + p).set(who.auth).send(b),
  put: (p, b) => api.put(V1 + p).set(who.auth).send(b),
});
const item = (p, qty) => ({ productId: p.id, name: p.name, qty, unitPrice: p.price / 100, gstRate: p.gstRate });

describe('products: prices with GST, services, product window, facets, inventory and stock timeline', () => {
  let org, A, cust, cable, cam, box, svc;
  beforeAll(async () => {
    org = await newOrg('Catalogue');
    A = as(org);
    await A.patch('/settings/organization', { state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5', legalName: 'Catalogue Pvt Ltd' });
    cust = (await A.post('/customers', { name: 'Shop Buyer', state: 'Tamil Nadu', phone: `9${String(Date.now()).slice(-9)}` })).body.data;
    // Selling price typed with GST: ₹1,180 at 18% is ₹1,000 + ₹180 GST.
    cable = (await A.post('/products', { name: 'CAT6 Cable', sku: 'CBL-6', hsn: '854449', category: 'Cables', unit: 'Mtr', price: 1180, priceInclGst: true, purchasePrice: 500, gstRate: 18, trackStock: true, openingStock: 100, lowStockAt: 20 })).body.data;
    cam = (await A.post('/products', { name: 'Dome Camera', sku: 'CAM-1', category: 'Cameras', price: 2000, purchasePrice: 2360, purchaseInclGst: true, gstRate: 18, trackStock: true, openingStock: 4, lowStockAt: 5 })).body.data;
    box = (await A.post('/products', { name: 'Junction Box', sku: 'JB-1', price: 100, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    svc = (await A.post('/products', { name: 'Installation', sku: 'SRV-1', hsn: '998732', category: 'Services', unit: 'Job', kind: 'service', price: 1500, gstRate: 18, trackStock: true, openingStock: 5, lowStockAt: 2 })).body.data;
  });

  it('stores prices without GST, keeps the typed price and the final price when the GST rate changes', async () => {
    expect(cable).toMatchObject({ price: 100000, priceInclGst: true, priceGross: 118000, purchasePrice: 50000, purchaseInclGst: false, purchaseGross: null });
    expect(cam).toMatchObject({ price: 200000, priceInclGst: false, purchasePrice: 200000, purchaseInclGst: true, purchaseGross: 236000 });
    const d = (await A.get(`/billing/products/${cable.id}/detail`)).body.data;
    expect(d.selling).toEqual({ without: 100000, withGst: 118000, gst: 18000, savedWithGst: true });
    expect(d.purchase).toEqual({ without: 50000, withGst: 59000, gst: 9000, savedWithGst: false });
    expect(d.margin).toEqual({ amount: 50000, pctOnCost: 100 });
    // 12% GST: the customer still pays ₹1,180, so the price without GST goes up.
    const r = await A.patch(`/products/${cable.id}`, { gstRate: 12 });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ gstRate: 12, price: 105357, priceGross: 118000 });
    // Typing a price without GST clears the typed amount.
    const back = (await A.patch(`/products/${cable.id}`, { gstRate: 18, price: 1000, priceInclGst: false })).body.data;
    expect(back).toMatchObject({ price: 100000, priceInclGst: false, priceGross: null });
    // Same margin rule: a selling price under cost shows a negative margin.
    const camD = (await A.get(`/billing/products/${cam.id}/detail`)).body.data;
    expect(camD.margin).toEqual({ amount: 0, pctOnCost: 0 });
    expect(camD.purchase).toMatchObject({ withGst: 236000, savedWithGst: true });
    const loss = (await A.patch(`/products/${box.id}`, { purchasePrice: 150 })).body.data;
    expect((await A.get(`/billing/products/${loss.id}/detail`)).body.data.margin).toEqual({ amount: -5000, pctOnCost: -33.3 });
  });

  it('never tracks stock for a service, and refuses to turn stocked goods into a service', async () => {
    expect(svc).toMatchObject({ kind: 'service', trackStock: false, stock: 0, lowStockAt: 0 });
    const d = (await A.get(`/billing/products/${svc.id}/detail`)).body.data;
    expect(d.product.kind).toBe('service');
    expect(d.movesTotal).toBe(0);
    const r = await A.patch(`/products/${cam.id}`, { kind: 'service' });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/Bring the stock to zero/);
    expect((await A.patch(`/products/${box.id}`, { kind: 'service' })).body.data).toMatchObject({ kind: 'service', trackStock: false });
    expect((await A.patch(`/products/${box.id}`, { kind: 'product', trackStock: true })).body.data).toMatchObject({ kind: 'product', trackStock: true });
  });

  it('counts sold in 30 days from invoices less goods-returning credit notes, and lists the stock history with links', async () => {
    const inv = (await A.post('/billing/docs', { type: 'invoice', customerId: cust.id, items: [item(cam, 3)] })).body.data;
    expect(inv.status).not.toBe('Draft');
    expect((await A.post('/billing/docs', { type: 'credit_note', customerId: cust.id, againstDocId: inv.id, issue: true, items: [item(cam, 1)] })).status).toBe(201);
    // A price-only credit note takes no goods back and does not reduce the quantity sold.
    expect((await A.post('/billing/docs', { type: 'credit_note', customerId: cust.id, againstDocId: inv.id, issue: true, stockMode: 'none', items: [{ productId: cam.id, name: cam.name, qty: 1, unitPrice: 50, gstRate: 18 }] })).status).toBe(201);
    // A draft invoice is not a sale.
    expect((await A.post('/billing/docs', { type: 'invoice', customerId: cust.id, items: [item(cam, 1)], saveAs: 'draft' })).body.data.status).toBe('Draft');
    const d = (await A.get(`/billing/products/${cam.id}/detail`)).body.data;
    expect(d.sold).toEqual({ qty: 2, invoices: 1, returned: 1 });
    expect(d.product.stock).toBe(2);
    expect(d.moves.map((m) => [m.kind, m.qty, m.balance])).toEqual([['sale_return', 1, 2], ['sale', -3, 1], ['opening', 4, 4]]);
    expect(d.moves[1]).toMatchObject({ link: { kind: 'doc', id: inv.id }, ref: { kind: 'BillingDoc', label: inv.number }, by: { name: expect.any(String) } });
    expect(d.moves[2].link).toBeNull();
    expect(d.movesTotal).toBe(3);
    expect((await A.get(`/billing/products/${cam.id}/detail?moves=1`)).body.data.moves).toHaveLength(1);
    expect((await A.get(`/billing/products/${cam.id}/detail?moves=0`)).status).toBe(422);
  });

  it('adds up materials given to engineers on service tickets, per ticket, within the ticket scope', async () => {
    const tech = await addMember(org, 'technician');
    const other = await addMember(org, 'technician');
    const ticket = async (techUser) => {
      const t = (await A.post('/services', { customerId: cust.id, issueType: 'Cabling', charges: 1000 })).body.data;
      expect((await A.post(`/services/${t.id}/assign`, { technicianId: techUser.id })).status).toBe(200);
      return t;
    };
    const t1 = await ticket(tech);
    const t2 = await ticket(other);
    expect((await A.post(`/services/${t1.id}/materials`, { items: [{ productId: cable.id, qty: 10 }] })).status).toBe(200);
    expect((await A.post(`/services/${t2.id}/materials`, { items: [{ productId: cable.id, qty: 5 }] })).status).toBe(200);
    expect((await api.post(`${V1}/services/${t1.id}/start`).set(tech.auth).send({ lat: 13.06, lng: 80.25, accuracy: 12 })).status).toBe(200);
    const line = (await A.get(`/services/${t1.id}`)).body.data.materials.find((m) => String(m.productId?.id || m.productId) === cable.id);
    expect((await api.post(`${V1}/services/${t1.id}/materials/usage`).set(tech.auth).send({ items: [{ id: line.id, used: 6 }] })).status).toBe(200);
    expect((await A.post(`/services/${t1.id}/materials/return`, { items: [{ id: line.id, qty: 1 }], note: 'Spare length' })).status).toBe(200);

    const d = (await A.get(`/billing/products/${cable.id}/detail`)).body.data;
    expect(d.service.totals).toEqual({ given: 15, used: 6, returned: 1, withEngineers: 8 });
    const row = d.service.tickets.find((t) => t.id === t1.id);
    expect(row).toMatchObject({ ticketNo: t1.ticketNo, customer: 'Shop Buyer', engineer: tech.user?.name || expect.any(String), given: 10, used: 6, returned: 1, withEngineer: 3 });
    expect(d.service.tickets).toHaveLength(2);
    expect(d.product.stock).toBe(86); // 100 − 10 − 5 + 1
    expect(d.moves.slice(0, 3).map((m) => [m.kind, m.qty, m.link?.kind])).toEqual([['job_return', 1, 'ticket'], ['job_issue', -5, 'ticket'], ['job_issue', -10, 'ticket']]);

    // A sales executive sees the stock and the totals but not the tickets (no services.view).
    const exec = await addMember(org, 'sales_executive');
    const e = (await as(exec).get(`/billing/products/${cable.id}/detail`)).body.data;
    expect(e.canSeeStock).toBe(true);
    expect(e.service).toMatchObject({ totals: { given: 15 }, tickets: [], hiddenTickets: 2 });
    // Someone who may see products but not inventory gets prices without stock history or ticket figures.
    const staff = await addMember(org, 'staff');
    expect((await A.put(`/users/${staff.id}/features`, { permissions: ['products.view'] })).status).toBe(200);
    const s = (await as(staff).get(`/billing/products/${cable.id}/detail`)).body.data;
    expect(s).toMatchObject({ canSeeStock: false, moves: [], movesTotal: 0, service: null, selling: { without: 100000 } });
    expect((await as(staff).get('/billing/inventory/timeline')).status).toBe(403);
    expect((await as(tech).get(`/billing/products/${cable.id}/detail`)).status).toBe(403);
  });

  it('pages the stock timeline across products with type and text filters', async () => {
    const all = (await A.get('/billing/inventory/timeline?limit=2')).body.data;
    expect(all.data).toHaveLength(2);
    expect(all.meta).toMatchObject({ page: 1, limit: 2 });
    const total = Object.values(all.kinds).reduce((a, b) => a + b, 0);
    expect(all.meta.total).toBe(total);
    expect(all.data[0].product).toMatchObject({ name: expect.any(String), unit: expect.any(String) });
    const issues = (await A.get('/billing/inventory/timeline?kind=job_issue')).body.data;
    expect(issues.data.map((m) => m.qty).sort((a, b) => a - b)).toEqual([-10, -5]);
    expect(issues.data.every((m) => m.product.name === 'CAT6 Cable' && m.ref.label.startsWith('Ticket #'))).toBe(true);
    const byName = (await A.get('/billing/inventory/timeline?q=dome')).body.data;
    expect(byName.data.length).toBe(3);
    expect(byName.data.every((m) => m.product.name === 'Dome Camera')).toBe(true);
    const byDoc = (await A.get(`/billing/inventory/timeline?q=${encodeURIComponent('Ticket #')}`)).body.data;
    expect(byDoc.meta.total).toBe(3);
    const one = (await A.get(`/billing/inventory/timeline?productId=${box.id}`)).body.data;
    expect(one.meta.total).toBe(0);
    const page2 = (await A.get('/billing/inventory/timeline?limit=2&page=2')).body.data;
    expect(page2.data[0].id).not.toBe(all.data[0].id);
    expect((await A.get('/billing/inventory/timeline?kind=nope')).status).toBe(422);
  });

  it('counts products per category and stock state for the chips, and filters products without a category', async () => {
    const f = (await A.get('/billing/products/facets')).body.data;
    expect(f).toMatchObject({ total: 4, low: 1, out: 1 });
    expect(f.categories).toEqual([{ name: '', count: 1 }, { name: 'Cables', count: 1 }, { name: 'Cameras', count: 1 }, { name: 'Services', count: 1 }]);
    expect(f.categoryNames).toEqual(['Cables', 'Cameras', 'Services']);
    expect(f.stock).toMatchObject({ tracked: 3, inStock: 2, value: 86 * 50000 + 2 * 200000, saleValue: 86 * 100000 + 2 * 200000 });
    const none = await api.get(`${V1}/products?category=__none`).set(org.auth);
    expect(none.body.data.map((p) => p.sku)).toEqual(['JB-1']);
    const low = await api.get(`${V1}/products?stock=low`).set(org.auth);
    expect(low.body.data.map((p) => p.sku)).toEqual(['CAM-1']);
  });

  it('pages inventory, sorts by stock value and reports low and positive stock', async () => {
    const inv = (await A.get('/billing/inventory?page=1&limit=2')).body.data;
    expect(inv.data).toHaveLength(2);
    expect(inv.meta).toMatchObject({ total: 3, page: 1, pages: 2 });
    expect(inv.summary).toMatchObject({ products: 3, low: 1, lowUnits: 2, out: 1, positive: 2, units: 88 });
    expect(inv.categories).toEqual([{ name: '', count: 1 }, { name: 'Cables', count: 1 }, { name: 'Cameras', count: 1 }]);
    const bySale = (await A.get('/billing/inventory?stock=positive&sort=saleValue')).body.data.data;
    expect(bySale.map((p) => [p.sku, p.saleValue])).toEqual([['CBL-6', 8600000], ['CAM-1', 400000]]);
    const byCost = (await A.get('/billing/inventory?stock=positive&sort=value')).body.data.data;
    expect(byCost.map((p) => p.sku)).toEqual(['CBL-6', 'CAM-1']);
    expect((await A.get('/billing/inventory?category=Cameras')).body.data.data.map((p) => p.sku)).toEqual(['CAM-1']);
    // The whole list without paging still works as before (no meta).
    expect((await A.get('/billing/inventory')).body.data).not.toHaveProperty('meta');
    // Stock in and out from the Inventory tab go through the adjust endpoint with a note.
    const r = await A.post('/billing/inventory/adjust', { productId: cam.id, mode: 'add', qty: 5, reason: 'Received from supplier' });
    expect(r.body.data.product.stock).toBe(7);
    const adj = (await A.get('/billing/inventory/timeline?kind=adjustment')).body.data.data[0];
    expect(adj).toMatchObject({ qty: 5, balance: 7, note: 'Received from supplier', link: null, product: { name: 'Dome Camera' } });
  });
});

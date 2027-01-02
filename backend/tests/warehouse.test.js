import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

// A short wait for an address that does not answer (read when connection.js loads, in beforeAll).
process.env.INVENTORY_TIMEOUT_MS = '1500';

useTestApp();

const V = '/api/v1';
const DAY = 86_400_000;
const me = async (who) => (await api.get(`${V}/auth/me`).set(who.auth)).body.data;
const ymdIst = (d) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
const ago = (days) => new Date(Date.now() - days * DAY);

/** A small made-up inventory database in the inventory software's shape (the real one is only read). */
const INV = 'inv_test';
const accountId = new mongoose.Types.ObjectId();
function fixture() {
  return {
    products: [
      { brand: 'Acme', model: 'AC-IP4', productDescriptions: '4 MP dome', category: 'IP CAMERA', subCategory: 'IP (Color)', reorderLevel: 100, stockStatus: 'In Stock', warranty: 2, dealerPrice: 2100, mrp: 9500, uom: 'NOS', createdAt: ago(10) },
      { brand: 'Acme', model: 'AC-IP2', category: 'IP CAMERA', subCategory: 'ip (color)', reorderLevel: 20, stockStatus: 'Low Stock', warranty: 24, dealerPrice: 1500.5, mrp: 4000, uom: 'Nos', createdAt: ago(9) },
      { brand: 'Beta', model: 'BT-N08', category: 'NVR', subCategory: 'NVR', reorderLevel: 0, stockStatus: 'Out of Stock', warranty: null, dealerPrice: 5200, mrp: 14000, uom: '', createdAt: ago(8) },
      { brand: 'Beta', model: 'BT-HD2', category: 'HD CAMERA', subCategory: '', reorderLevel: 7, stockStatus: '', warranty: 1, dealerPrice: 950, mrp: 2500, uom: 'NOS', createdAt: ago(7) },
    ],
    categories: [
      { name: 'NVR', createdOn: ago(30) },
      { name: 'IP CAMERA', createdOn: ago(29) },
      { name: 'HD CAMERA', createdOn: ago(28) },
    ],
    warehouses: [
      { warehouse: 'NORTH', contactPerson: 'Person A', city: 'Delhi', status: true },
      { warehouse: 'river side', contactPerson: 'Person B', city: 'Pune', status: true },
      { warehouse: 'EMPTY', contactPerson: '', city: 'Goa', status: false },
    ],
    users: [
      { _id: accountId, name: 'North Account', role: 'Warehouse', warehouseName: 'north', assignedLocation: 'Delhi', email: 'secret-account@example.com', password: 'stored-password-hash' },
      { name: 'Someone', role: 'Staff', email: 'someone@example.com', password: 'another-hash' },
    ],
    storeinwards: [
      { userId: String(accountId), storeName: 'North Store', modelNo: 'AC-IP4', subCategory: 'IP (Color)', category: 'IP CAMERA', quantity: 30, scannedBarcode: ['SN-A2'], invoiceNumber: 'INV1', createdAt: ago(48) },
      { userId: String(accountId), storeName: 'North Store', modelNo: 'BT-N08', subCategory: 'NVR', category: 'NVR', quantity: 5, scannedBarcode: [], createdAt: ago(18) },
      { userId: 'someone-else', storeName: 'river side shop', modelNo: 'XX-D04', subCategory: 'DVR', category: 'DVR', quantity: 4, scannedBarcode: [], createdAt: ago(15) },
    ],
    stockoutwards: [
      { userId: String(accountId), storeName: 'North Store', modelNo: 'AC-IP4', subCategory: 'IP (Color)', category: 'IP CAMERA', quantity: 12, customerName: 'Buyer One', customerMobile: '90000 55555', customerAddress: 'Buyer street', scannedList: ['SN-SOLD-1'], price: 2500, salePerson: 'Seller', reference: 'S-1', createdAt: ago(5) },
    ],
    dispatches: [
      { invoiceNumber: 'INV1', customerName: 'Cust A', customerAddress: 'Addr A', phoneNumber: '90000 00001', mailId: 'a@example.com', modelNo: 'AC-IP4', category: 'IP CAMERA', subCategory: 'IP (Color)', quantity: 10, price: 2100, salePerson: 'Ravi', barcodes: ['SN-A1', 'SN-A2', 'SN-SOLD-1'], dispatchDate: ago(50), storeName: 'NORTH STORE', status: 'Dispatched' },
      { invoiceNumber: 'INV2', customerName: 'Cust B', customerAddress: 'Addr B', phoneNumber: '90000 00002', modelNo: 'BT-N08', category: 'NVR', subCategory: 'NVR', quantity: 2, price: 5200.5, salePerson: 'Sita', barcodes: ['SN-B1', 'SN-B2'], dispatchDate: ago(20), storeName: 'PUNE' },
      { invoiceNumber: 'INV3', customerName: 'Cust A', customerAddress: 'Addr A', phoneNumber: '90000 00001', modelNo: 'BT-HD2', category: 'HD CAMERA', subCategory: '', quantity: 1, price: 950, salePerson: 'Ravi', barcodes: ['SN-OLD-1'], dispatchDate: new Date('2023-01-10T06:30:00Z'), storeName: 'NORTH STORE' },
      // No quantity on the line: its value counts once, like the inventory software's own total.
      { invoiceNumber: 'INV4', customerName: 'Cust B', customerAddress: 'Addr B', phoneNumber: '90000 00002', modelNo: 'BT-N08', category: 'NVR', subCategory: 'NVR', quantity: 0, price: 7500, salePerson: 'Sita', barcodes: ['SN-Z1', 'SN-Z2'], dispatchDate: ago(15), storeName: 'PUNE' },
    ],
    inventories: [
      { location: 'Chennai', brand: 'Acme', modelNo: 'AC-IP4', category: 'IP CAMERA', subCategory: 'IP (Color)', quantity: 10, currentStock: 10, dealerPrice: 2000, createdAt: ago(40) },
      { location: 'Chennai', brand: 'Beta', modelNo: 'BT-N08', category: 'NVR', subCategory: 'NVR', quantity: 3, currentStock: 3, dealerPrice: 5000, createdAt: ago(30) },
      { location: 'Chennai', brand: 'Acme', modelNo: 'AC-IP2', category: 'IP CAMERA', subCategory: 'IP (Color)', quantity: 7_892_026_089_665, currentStock: 0, dealerPrice: 1500, createdAt: ago(20) },
    ],
    warranties: [
      {
        serialNumber: 'SN-REC-1', barcode: 'SN-REC-1', modelNo: 'AC-IP4', currentStatus: 'DISPATCHED', status: 'NOT_STARTED',
        customerWarranty: { period: 24, periodUnit: 'MONTHS', startDate: null, endDate: null },
        dispatch: { date: ago(50), dispatchNo: 'INV1', destinationStore: 'NORTH STORE', salesPerson: 'Ravi' }, sale: { sold: false }, createdAt: ago(60), updatedAt: ago(50),
      },
      { serialNumber: 'SN-STOCK-1', barcode: 'SN-STOCK-1', modelNo: 'AC-IP4', currentStatus: 'IN_STOCK', status: 'NOT_STARTED', customerWarranty: { period: 24, periodUnit: 'MONTHS' }, sale: { sold: false }, createdAt: ago(3), updatedAt: ago(3) },
    ],
    services: [{ serviceId: 'SRV-1', serialNo: 'SN-A1', modelNo: 'AC-IP4', status: 'COMPLETED', warrantyStatus: 'IN_WARRANTY', receivedDate: ago(10), problemDescription: 'No video at night' }],
    servicerequests: [],
    rmas: [],
  };
}

/** Every document of the inventory database, hashed: to prove the CRM changed nothing. */
async function snapshot(db) {
  const h = crypto.createHash('sha256');
  for (const c of (await db.listCollections({}, { nameOnly: true }).toArray()).map((x) => x.name).sort()) {
    h.update(c);
    for (const d of await db.collection(c).find({}).sort({ _id: 1 }).toArray()) h.update(JSON.stringify(d));
  }
  return h.digest('hex');
}

describe('Inventory (the inventory software, read only)', () => {
  let org, inv, before, uri, branchAdmin, tech, sales;
  const get = (path, who = org) => api.get(`${V}${path}`).set(who.auth);

  beforeAll(async () => {
    inv = mongoose.connection.getClient().db(INV);
    for (const [name, docs] of Object.entries(fixture())) if (docs.length) await inv.collection(name).insertMany(docs);
    before = await snapshot(inv);
    const { host, port } = mongoose.connection;
    uri = `mongodb://${host}:${port}/${INV}?directConnection=true`;
    org = await newOrg('Stockists');
    await setOrgPlan(org, 'enterprise');
    const branchId = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' })).body.data.id;
    branchAdmin = await addMember(org, 'branch_admin', { branchId });
    tech = await addMember(org, 'technician');
    sales = await addMember(org, 'sales_executive');
  });

  afterAll(async () => {
    const { closeAll } = await import('../src/modules/warehouse/connection.js');
    await closeAll();
  });

  it('only the Super Admin has it; connecting stays with the Super Admin and Roles & features does not offer it', async () => {
    expect((await me(org)).permissions).toEqual(expect.arrayContaining(['warehouse.view', 'warehouse.manage']));
    for (const who of [branchAdmin, tech, sales]) {
      const perms = (await me(who)).permissions;
      expect(perms).not.toContain('warehouse.view');
      expect(perms).not.toContain('warehouse.manage');
    }
    const catalog = (await get('/roles')).body.data.catalog.items;
    expect(catalog.find((i) => i.key === 'warehouse.view')?.group).toBe('Menus');
    expect(catalog.map((i) => i.key)).not.toContain('warehouse.manage');
    // The CRM's own stock (Billing → Inventory) is a different permission and stays as it was.
    expect((await me(branchAdmin)).permissions).toContain('inventory.view');
  });

  it('is not connected at first; the page says so', async () => {
    expect((await get('/warehouse/connection')).body.data).toEqual({ connected: false });
    const r = await get('/warehouse/stock');
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INVENTORY_NOT_CONNECTED');
  });

  it('refuses addresses it cannot use, in plain words, and saves nothing', async () => {
    const put = (u, who = org) => api.put(`${V}/warehouse/connection`).set(who.auth).send({ uri: u });
    let r = await put('https://example.com/inventory');
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/not a MongoDB address/);
    r = await put(`mongodb://${mongoose.connection.host}:${mongoose.connection.port}/?directConnection=true`);
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/database name/);
    r = await put(`${uri}&tlsCAFile=/etc/hosts`);
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/Remove “tlsCAFile”/);
    r = await put('mongodb://user:pw@127.0.0.1:1/inventory?directConnection=true');
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVENTORY_UNREACHABLE');
    expect(r.body.error.message).toMatch(/did not answer/);
    expect(JSON.stringify(r.body)).not.toContain('pw@');
    r = await put(uri.replace(INV, 'empty_db'));
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('INVENTORY_NOT_FOUND');
    // Only the Super Admin connects it.
    expect((await put(uri, branchAdmin)).status).toBe(403);
    expect((await get('/warehouse/connection')).body.data).toEqual({ connected: false });
  });

  it('the Super Admin connects it: checked, stored encrypted, never shown again', async () => {
    const r = await api.put(`${V}/warehouse/connection`).set(org.auth).send({ uri });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ connected: true, demo: false, host: mongoose.connection.host, database: INV, counts: { products: 4, warehouses: 3, dispatches: 4, warranties: 2 } });
    expect(JSON.stringify((await get('/warehouse/connection')).body)).not.toContain('mongodb://');
    const { Setting, AuditLog } = await import('../src/models/index.js');
    const raw = await Setting.collection.findOne({ tenantId: new mongoose.Types.ObjectId(org.user.tenantId), key: 'warehouse.connection' });
    expect(raw.secret).toBeTruthy();
    expect(raw.secret).not.toContain(INV);
    expect(JSON.stringify(raw.value)).not.toContain('mongodb://');
    const actions = (await AuditLog.find({ tenantId: org.user.tenantId }).setOptions({ crossTenant: true }).lean()).map((a) => a.action);
    expect(actions).toContain('warehouse.connect');
    // Another company sees nothing of it.
    const other = await newOrg('Elsewhere');
    expect((await get('/warehouse/connection', other)).body.data).toEqual({ connected: false });
    expect((await get('/warehouse/stock', other)).status).toBe(409);
  });

  it('stock details: the whole company by sub-category, and each warehouse account', async () => {
    const r = await get('/warehouse/stock');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const { accounts, view } = r.body.data;
    expect(view).toMatchObject({ id: 'all', stock: 127, products: 4 });
    // A product with no sub-category counts under its category, marked general (shown in a row of its own).
    expect(view.groups).toEqual([
      { name: 'IP (COLOR)', stock: 120, products: 2, general: false },
      { name: 'HD CAMERA', stock: 7, products: 1, general: true },
      { name: 'NVR', stock: 0, products: 1, general: false },
    ]);
    // The account comes first; then the others by name. No e-mail addresses or passwords.
    expect(accounts.map((a) => [a.name, a.account, a.place, a.by, a.active])).toEqual([
      ['NORTH', 'North Account', 'Delhi', 'account', true],
      ['EMPTY', null, 'Goa', 'store', false],
      ['river side', 'Person B', 'Pune', 'store', true],
    ]);
    expect(JSON.stringify(r.body)).not.toMatch(/secret-account|stored-password-hash|someone@example/);

    const north = (await get(`/warehouse/stock?account=${accounts[0].id}`)).body.data.view;
    expect(north).toMatchObject({ received: 35, sold: 12, balance: 23, entries: 2 });
    expect(north.groups).toEqual([
      { name: 'IP (COLOR)', received: 30, sold: 12, balance: 18, general: false },
      { name: 'NVR', received: 5, sold: 0, balance: 5, general: false },
    ]);
    // A warehouse without an account: its store's receipts, by store name.
    const river = (await get(`/warehouse/stock?account=${accounts[2].id}`)).body.data.view;
    expect(river.groups).toEqual([{ name: 'DVR', received: 4, sold: 0, balance: 4, general: false }]);
    expect((await get('/warehouse/stock?account=nope')).status).toBe(404);
  });

  it('products: category tiles with in-stock / low / out counts, search, filters and pages', async () => {
    const d = (await get('/warehouse/products')).body.data;
    expect(d.categories.map((c) => [c.name, c.total, c.inStock, c.low, c.out])).toEqual([
      ['NVR', 1, 0, 0, 1],
      ['IP CAMERA', 2, 1, 1, 0],
      ['HD CAMERA', 1, 1, 0, 0],
    ]);
    expect(d.all).toEqual({ total: 4, inStock: 2, low: 1, out: 1 });
    expect(d.total).toBe(4);
    // Newest first; prices in paise; warranty in words (small numbers are years, 24 is months).
    expect(d.items[0]).toMatchObject({ model: 'BT-HD2', stock: 7, state: 'in', warranty: '1 year', dealerPrice: 95000, mrp: 250000, unit: 'NOS' });
    const ip2 = d.items.find((p) => p.model === 'AC-IP2');
    expect(ip2).toMatchObject({ state: 'low', warranty: '2 years', dealerPrice: 150050, unit: 'NOS' });
    expect(d.items.find((p) => p.model === 'BT-N08')).toMatchObject({ state: 'out', warranty: null, unit: 'NOS' });
    expect((await get('/warehouse/products?category=IP%20CAMERA')).body.data.items.map((p) => p.model).sort()).toEqual(['AC-IP2', 'AC-IP4']);
    expect((await get('/warehouse/products?state=out')).body.data.items.map((p) => p.model)).toEqual(['BT-N08']);
    expect((await get('/warehouse/products?q=4%20mp')).body.data.items.map((p) => p.model)).toEqual(['AC-IP4']);
    const p2 = (await get('/warehouse/products?limit=3&page=2')).body.data;
    expect(p2.items).toHaveLength(1);
    expect(p2.total).toBe(4);
  });

  it('invoices & dispatches: totals for the filter, customers and sales people, search by barcode, dates and sorting', async () => {
    const all = (await get('/warehouse/dispatches')).body.data;
    // 10 × 2,100 + 2 × 5,200.50 + 1 × 950 + 7,500 (no quantity: counts once) = 39,851 rupees.
    expect(all.totals).toEqual({ invoices: 4, value: 3985100, units: 13, customers: 2 });
    expect(all.customers).toEqual([{ name: 'Cust A', count: 2 }, { name: 'Cust B', count: 2 }]);
    expect(all.salesPeople).toEqual([{ name: 'Ravi', count: 2 }, { name: 'Sita', count: 2 }]);
    expect(all.items.map((i) => i.invoiceNumber)).toEqual(['INV4', 'INV2', 'INV1', 'INV3']);
    expect(all.items[2]).toMatchObject({ customerName: 'Cust A', phone: '90000 00001', quantity: 10, price: 210000, value: 2100000, barcodes: ['SN-A1', 'SN-A2', 'SN-SOLD-1'] });
    expect(all.items[0]).toMatchObject({ quantity: 0, price: 750000, value: 750000 });

    expect((await get('/warehouse/dispatches?customer=Cust%20A')).body.data.totals).toEqual({ invoices: 2, value: 2195000, units: 11, customers: 1 });
    expect((await get('/warehouse/dispatches?q=sn-b2')).body.data.items.map((i) => i.invoiceNumber)).toEqual(['INV2']);
    expect((await get('/warehouse/dispatches?salesPerson=Sita')).body.data.total).toBe(2);
    const day = ymdIst(ago(50));
    expect((await get(`/warehouse/dispatches?from=${day}&to=${day}`)).body.data.items.map((i) => i.invoiceNumber)).toEqual(['INV1']);
    expect((await get('/warehouse/dispatches?sort=value')).body.data.items.map((i) => i.invoiceNumber)).toEqual(['INV1', 'INV2', 'INV4', 'INV3']);
    expect((await get('/warehouse/dispatches?from=22-12-2026')).status).toBe(422);

    const csv = await get('/warehouse/dispatches/export?customer=Cust%20A');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = csv.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^Invoice,Dispatch date,Customer/);
    expect(lines[1]).toContain('INV1');
    expect(lines[1]).toContain('21000.00');
  });

  it('reports: inward, outward and store sales, with an impossible quantity kept out of the totals', async () => {
    const inward = (await get('/warehouse/reports/inward')).body.data;
    expect(inward.totals).toEqual({ entries: 3, quantity: 13, value: 3500000, left: 1 });
    expect(inward.odd.map((o) => o.model)).toEqual(['AC-IP2']);
    expect(inward.items.find((i) => i.model === 'AC-IP2')).toMatchObject({ odd: true, value: null });
    expect(inward.brands).toEqual(['Acme', 'Beta']);
    expect(inward.categories).toEqual(['IP CAMERA', 'NVR']);
    expect((await get('/warehouse/reports/inward?brand=Beta')).body.data.totals).toEqual({ entries: 1, quantity: 3, value: 1500000, left: 0 });

    // Outward (dispatches) take the brand from the product of the same model.
    const out = (await get('/warehouse/reports/outward?brand=Beta')).body.data;
    expect(out.totals).toEqual({ entries: 3, quantity: 3, value: 1885100, left: 0 });
    expect(out.items.map((i) => [i.ref, i.brand, i.party])).toEqual([['INV4', 'Beta', 'Cust B'], ['INV2', 'Beta', 'Cust B'], ['INV3', 'Beta', 'Cust A']]);
    const sold = (await get('/warehouse/reports/sales')).body.data;
    expect(sold.items).toHaveLength(1);
    expect(sold.items[0]).toMatchObject({ brand: 'Acme', party: 'Buyer One', location: 'North Store', quantity: 12, price: 250000, person: 'Seller' });
    expect((await get('/warehouse/reports/everything')).status).toBe(422);

    const csv = (await get('/warehouse/reports/inward/export')).text.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    expect(csv).toHaveLength(4);
    expect(csv.find((l) => l.includes('AC-IP2'))).toContain('left out of the totals');
  });

  it('warranty by serial number or barcode: from the sale, else the dispatch; expired, not started and unknown too', async () => {
    const w = async (code, who = org) => {
      const r = await get(`/warehouse/warranty?code=${encodeURIComponent(code)}`, who);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.data;
    };
    const months = (from, n) => {
      const x = new Date(from);
      x.setMonth(x.getMonth() + n);
      return x.toISOString();
    };
    const a1 = await w('SN-A1');
    expect(a1).toMatchObject({ found: true, product: { model: 'AC-IP4', brand: 'Acme', category: 'IP CAMERA' }, customer: { name: 'Cust A', phone: '90000 00001' } });
    expect(a1.warranty).toMatchObject({ state: 'active', months: 24, from: 'dispatch' });
    expect(a1.dispatch).toMatchObject({ invoice: 'INV1', price: 210000 });
    expect(a1.warranty.start).toBe(a1.dispatch.date);
    expect(a1.warranty.end).toBe(months(a1.warranty.start, 24));
    expect(a1.warranty.daysLeft).toBeGreaterThan(600);
    expect(a1.events.map((e) => e.kind)).toEqual(['dispatch', 'service']);
    expect(a1.events[1].title).toBe('Service SRV-1: completed');

    // Sold on by the store: the warranty starts at the sale. Lower case works too.
    const sold = await w('sn-sold-1');
    expect(sold.warranty).toMatchObject({ state: 'active', from: 'sale' });
    expect(sold.customer.name).toBe('Buyer One');
    expect(sold.events.map((e) => e.kind)).toEqual(['dispatch', 'sale']);
    expect((await w('SN-A2')).events.map((e) => e.kind)).toEqual(['dispatch', 'store']);

    expect((await w('SN-OLD-1')).warranty).toMatchObject({ state: 'expired', months: 12, from: 'dispatch' });
    // A QR code's text: the serial is the part before the first comma. No warranty on the product: unknown.
    expect((await w('SN-B1,BT-N08,Network video recorder')).warranty).toMatchObject({ state: 'unknown', months: null, from: 'dispatch' });
    // The serial record itself (dispatch date on the record).
    expect((await w('SN-REC-1')).warranty).toMatchObject({ state: 'active', months: 24, from: 'dispatch' });
    const shelf = await w('SN-STOCK-1');
    expect(shelf.warranty).toMatchObject({ state: 'not_started', start: null });
    expect(shelf.unit).toEqual({ status: 'IN_STOCK', location: null });
    expect(await w('NOPE-123')).toEqual({ code: 'NOPE-123', found: false });
    expect((await get('/warehouse/warranty?code=ab')).status).toBe(422);
  });

  it('the warranty desk checks warranties too, without phone numbers or prices; the rest stays closed to them', async () => {
    expect((await me(tech)).permissions).toContain('warranty.view');
    expect((await get('/warehouse/connection', tech)).body.data).toEqual({ connected: true });
    const r = (await get('/warehouse/warranty?code=SN-A1', tech)).body.data;
    expect(r.warranty.state).toBe('active');
    expect(r.customer).toEqual({ name: 'Cust A' });
    expect(r.dispatch.price).toBeUndefined();
    for (const path of ['/warehouse/stock', '/warehouse/products', '/warehouse/dispatches', '/warehouse/reports/inward']) expect((await get(path, tech)).status, path).toBe(403);
    // Neither inventory nor warranty: nothing.
    expect((await get('/warehouse/connection', sales)).status).toBe(403);
    expect((await get('/warehouse/warranty?code=SN-A1', sales)).status).toBe(403);
  });

  it('a role given Inventory in Roles & features sees the page, but still cannot change the connection', async () => {
    const own = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Store keepers', scope: 'own', permissions: ['warehouse.view', 'warehouse.manage'] });
    expect(own.status).toBe(201);
    const email = `keeper-${Date.now()}@example.com`;
    expect((await api.post(`${V}/users`).set(org.auth).send({ name: 'Store Keeper', email, roleId: own.body.data.id, password: 'Passw0rd!' })).status).toBe(201);
    const login = await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' });
    const keeper = { auth: { Authorization: `Bearer ${login.body.data.accessToken}` } };
    expect((await me(keeper)).permissions).toContain('warehouse.view');
    expect((await me(keeper)).permissions).not.toContain('warehouse.manage');
    expect((await get('/warehouse/stock', keeper)).body.data.view.stock).toBe(127);
    expect((await api.delete(`${V}/warehouse/connection`).set(keeper.auth)).status).toBe(403);
  });

  it('one store’s sales and its fastest-moving products, found by a few words; the whole company without one', async () => {
    const today = ymdIst(new Date());
    const look = async (q, who = org) => {
      const r = await get(`/warehouse/store-sales?${new URLSearchParams(q)}`, who);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.data;
    };
    // The NORTH warehouse account: its store sales, what it received and what was dispatched to it.
    const north = await look({ store: 'north', from: ymdIst(ago(30)), to: today });
    expect(north).toMatchObject({
      found: true,
      basis: 'store',
      store: { name: 'NORTH', account: 'North Account', place: 'Delhi' },
      sales: { entries: 1, units: 12, value: 12 * 2500 * 100 },
      received: { entries: 1, units: 5 },
      dispatched: { entries: 0, units: 0, value: 0 },
      topAllTime: false,
    });
    expect(north.top).toEqual([expect.objectContaining({ model: 'AC-IP4', brand: 'Acme', units: 12, value: 3_000_000 })]);
    expect(north.people).toEqual([{ name: 'Seller', units: 12, value: 3_000_000 }]);
    expect(Math.abs(new Date(north.last) - ago(5))).toBeLessThan(DAY);
    // Its place finds it too; a period without sales still names its best sellers, from all its sales.
    expect((await look({ store: 'Delhi' })).store.name).toBe('NORTH');
    // Extra words and marks do not stop it: every word in its name or place, else one word of its name.
    expect((await look({ store: '[North]' })).store.name).toBe('NORTH');
    expect((await look({ store: 'river, pune' })).store.name).toBe('river side');
    expect((await look({ store: 'kindly river' })).store.name).toBe('river side');
    const quiet = await look({ store: 'north', from: ymdIst(ago(55)), to: ymdIst(ago(45)) });
    expect(quiet).toMatchObject({ sales: { entries: 0, units: 0 }, topAllTime: true, received: { entries: 1, units: 30 }, dispatched: { entries: 1, units: 10 } });
    expect(quiet.top[0].model).toBe('AC-IP4');
    // A store name in the receipts or dispatches, and a name that is nowhere.
    expect((await look({ store: 'pune' })).store.name).toBe('river side');
    expect(await look({ store: 'Nowhere Mart' })).toMatchObject({ found: false, store: 'Nowhere Mart', known: expect.arrayContaining(['NORTH', 'river side']) });
    // No store: the whole company's dispatches (a line with no quantity counts its price once).
    const company = await look({ from: ymdIst(ago(30)), to: today });
    expect(company).toMatchObject({ found: true, basis: 'company', store: null, sales: { entries: 2, units: 2, value: 1_040_100 + 750_000 } });
    expect(company.top[0]).toMatchObject({ model: 'BT-N08', brand: 'Beta', units: 2 });
    expect(company.people[0].name).toBe('Sita');
    // Only those who see Inventory Sales.
    for (const who of [tech, branchAdmin, sales]) expect((await get('/warehouse/store-sales?store=north', who)).status).toBe(403);
  });

  it('only reads: the inventory database is exactly as it was, and writes are refused', async () => {
    expect(await snapshot(inv)).toBe(before);
    const { readOnly } = await import('../src/modules/warehouse/connection.js');
    const ro = readOnly(inv).collection('products');
    expect(ro.insertOne).toBeUndefined();
    expect(ro.updateMany).toBeUndefined();
    expect(ro.deleteMany).toBeUndefined();
    expect(() => ro.aggregate([{ $match: {} }, { $out: 'copy' }])).toThrow(/only reads/);
    expect(() => ro.aggregate([{ $merge: { into: 'copy' } }])).toThrow(/only reads/);
    expect(await inv.listCollections({ name: 'copy' }).toArray()).toHaveLength(0);
  });

  it('the Super Admin disconnects it', async () => {
    expect((await api.delete(`${V}/warehouse/connection`).set(org.auth)).status).toBe(204);
    expect((await get('/warehouse/connection')).body.data).toEqual({ connected: false });
    expect((await get('/warehouse/products')).status).toBe(409);
    const { AuditLog } = await import('../src/models/index.js');
    const actions = (await AuditLog.find({ tenantId: org.user.tenantId }).setOptions({ crossTenant: true }).lean()).map((a) => a.action);
    expect(actions).toContain('warehouse.disconnect');
    expect(await snapshot(inv)).toBe(before);
  });

  it('a company that saved no address reads the one in the server settings (INVENTORY_MONGO_URI)', async () => {
    const other = await newOrg('Server Side');
    await setOrgPlan(other, 'enterprise');
    const otherTech = await addMember(other, 'technician');
    const { Tenant } = await import('../src/models/index.js');
    const name = (await Tenant.findById(other.user.tenantId).setOptions({ crossTenant: true }).lean()).name;
    const state = async (who = other) => (await get('/warehouse/connection', who)).body.data;
    try {
      process.env.INVENTORY_MONGO_URI = uri;
      const s = await state();
      expect(s).toMatchObject({ connected: true, demo: false, server: true, host: mongoose.connection.host, database: INV, savedAt: null });
      expect(JSON.stringify(s)).not.toContain('mongodb://');
      expect((await get('/warehouse/stock', other)).body.data.view.stock).toBe(127);
      expect(await state(otherTech)).toEqual({ connected: true });
      expect((await get('/warehouse/warranty?code=SN-A1', otherTech)).body.data.warranty.state).toBe('active');
      // Nothing is saved for the company, so Disconnect leaves it on the server's address.
      expect((await api.delete(`${V}/warehouse/connection`).set(other.auth)).status).toBe(204);
      expect((await state()).server).toBe(true);
      // An address the company saves itself comes first.
      expect((await api.put(`${V}/warehouse/connection`).set(org.auth).send({ uri })).status).toBe(200);
      expect(await state(org)).toMatchObject({ connected: true, server: false });
      // INVENTORY_COMPANY keeps it to the companies named there (by name or id).
      process.env.INVENTORY_COMPANY = 'Someone Else Ltd';
      expect(await state()).toEqual({ connected: false });
      expect((await get('/warehouse/stock', other)).status).toBe(409);
      expect((await state(org)).connected).toBe(true);
      process.env.INVENTORY_COMPANY = ` someone else ltd , ${name.toUpperCase()} `;
      expect((await state()).server).toBe(true);
      process.env.INVENTORY_COMPANY = String(other.user.tenantId);
      expect((await state()).server).toBe(true);
      // Something that is not a MongoDB address is not used.
      process.env.INVENTORY_COMPANY = '';
      process.env.INVENTORY_MONGO_URI = 'not an address';
      expect(await state()).toEqual({ connected: false });
    } finally {
      process.env.INVENTORY_MONGO_URI = '';
      process.env.INVENTORY_COMPANY = '';
    }
    expect(await state()).toEqual({ connected: false });
    expect(await snapshot(inv)).toBe(before);
  });

  it("the demo sample gives way to the database in the server settings, and shows only while there is none", async () => {
    const demo = await newOrg('Sample Co');
    await setOrgPlan(demo, 'enterprise');
    const { seedInventory } = await import('../src/modules/warehouse/seed.js');
    await seedInventory({ ctx: { tenantId: demo.user.tenantId, userName: 'Seed' } });
    const state = async () => (await get('/warehouse/connection', demo)).body.data;
    const stock = async () => (await get('/warehouse/stock', demo)).body.data.view.stock;
    expect(await state()).toMatchObject({ connected: true, demo: true, server: false });
    const sample = await stock();
    try {
      process.env.INVENTORY_MONGO_URI = uri;
      expect(await state()).toMatchObject({ connected: true, demo: false, server: true, database: INV });
      expect(await stock()).toBe(127); // the server's database, not the sample
    } finally {
      process.env.INVENTORY_MONGO_URI = '';
    }
    expect(await state()).toMatchObject({ connected: true, demo: true, server: false });
    expect(await stock()).toBe(sample);
    expect(sample).not.toBe(127);
    expect(await snapshot(inv)).toBe(before);
  });

  it("brings the inventory's products into the product list once, never overwrites one, and only for the Super Admin", async () => {
    const shop = await newOrg('Import Co');
    await setOrgPlan(shop, 'enterprise');
    const mine = (await api.post(`${V}/products`).set(shop.auth).send({ name: 'Acme AC-IP2', price: 999, gstRate: 18 })).body.data;
    const products = async () => (await api.get(`${V}/products?limit=100`).set(shop.auth)).body.data;
    try {
      process.env.INVENTORY_MONGO_URI = uri;
      expect((await get('/warehouse/import', shop)).body.data).toEqual({ total: 4, new: 3, already: 1, skipped: 0, noPrice: 0 });
      expect((await products()).length).toBe(1); // looking adds nothing
      const first = await api.post(`${V}/warehouse/import`).set(shop.auth);
      expect(first.body.data, JSON.stringify(first.body)).toMatchObject({ added: 3, failed: [] });
      const again = await api.post(`${V}/warehouse/import`).set(shop.auth);
      expect(again.body.data).toMatchObject({ added: 0, already: 4 });
      const list = await products();
      expect(list.map((p) => p.name).sort()).toEqual(['Acme AC-IP2', 'Acme AC-IP4', 'Beta BT-HD2', 'Beta BT-N08']);
      expect(list.find((p) => p.name === 'Acme AC-IP4')).toMatchObject({ price: 210000, sku: 'AC-IP4', brand: 'Acme', category: 'IP (Color)', trackStock: false, active: true, specs: [{ name: 'Warranty', value: '2 years' }, { name: 'MRP', value: '₹9,500' }] });
      expect(list.find((p) => p.id === mine.id).price).toBe(99900);
      const other = await addMember(shop, 'sales_executive');
      expect((await api.post(`${V}/warehouse/import`).set(other.auth)).status).toBe(403);
    } finally {
      process.env.INVENTORY_MONGO_URI = '';
    }
    expect(await snapshot(inv)).toBe(before);
  });
});

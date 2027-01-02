import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { AuditLog, FileObject, Notification, User } from '../src/models/index.js';
import { Purchase, Vendor } from '../src/modules/billing-plus/model.js';
import { PurchaseOrder, VendorInvoice } from '../src/modules/procure/models.js';
import { remindExpiring } from '../src/modules/billing-plus/vendor-docs.js';
import { refreshShortOrders } from '../src/modules/procure/service.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

/**
 * Phase K1, end to end through the API: the vendor's profile (PAN against its GSTIN, the bank account
 * kept encrypted and shown masked, its brands, its standing and its documents), the vendor page's tabs
 * read by vendor, the brands in asking for quotes, and two leftovers of phase J (an order with nothing
 * more to come is received or billed; a bill filed under another branch counts as billed for someone
 * held to a branch, shown only as billed in another branch).
 */
useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const day = (n, from = Date.now()) => new Date(from + 5.5 * 36e5 + n * DAY).toISOString().slice(0, 10); // a day in India
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const msg = (r) => r.body.error?.message || '';
const fieldErrors = (r) => r.body.error?.details?.fieldErrors || {};
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let seq = 0;
/** A member with a role of exactly these permissions, signed in (scope 'branch' and a branch: held to it). */
async function member(org, name, permissions, { branchId } = {}) {
  const role = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: `${name} ${seq}`, scope: branchId ? 'branch' : 'all', permissions }), 201);
  seq += 1;
  const email = `phasek${seq}-${Date.now()}@example.com`;
  const made = ok(await api.post(`${V}/users`).set(org.auth).send({ name, email, roleId: role.id, password: 'Passw0rd!', ...(branchId ? { branchId } : {}) }), 201);
  const login = ok(await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' }));
  return { id: made.user.id, auth: bearer(login.accessToken) };
}
/** A portal login for a vendor, signed in through its invitation. */
async function vendorLogin(org, vendorId, name) {
  seq += 1;
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${seq}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { auth: bearer(acc.accessToken) };
}
const upload = (who, { purpose = 'vendor.document', type = 'image/png', name = 'paper.png' } = {}) => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', PNG, { filename: name, contentType: type });

// ------------------------------------------------------------------------------------------------
describe('K1 the vendor profile: PAN, bank account, brands', () => {
  let org, tenantId, viewer, editor, buyer;
  const ACCOUNT = '123456789012';
  const NEW_ACCOUNT = '998877665544';

  beforeAll(async () => {
    org = await newOrg('Vendor profile org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    viewer = await member(org, 'Vendor viewer', ['vendors.view']);
    editor = await member(org, 'Vendor editor', ['vendors.view', 'vendors.edit']);
    buyer = await member(org, 'Vendor payer', ['purchases.view', 'purchases.edit']);
  });

  it('checks the PAN (upper-cased) and that it is characters 3 to 12 of the GSTIN, on adding and on editing', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Pan Traders', gstin: '29abcde1234f1z5', pan: 'abcde1234f' }), 201);
    expect(v).toMatchObject({ gstin: '29ABCDE1234F1Z5', pan: 'ABCDE1234F', status: 'active' });

    const bad = await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Bad Pan', pan: 'ABCDE1234' });
    expect(bad.status).toBe(422);
    expect(fieldErrors(bad).pan).toBeTruthy();

    const other = await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Other Pan', gstin: '27PQRSX6789K1Z2', pan: 'ZZZZZ9999Z' });
    expect(other.status).toBe(422);
    expect(msg(other)).toMatch(/The PAN does not match the GSTIN: characters 3 to 12 of 27PQRSX6789K1Z2 are PQRSX6789K/);
    expect(fieldErrors(other).pan).toMatch(/PQRSX6789K/);

    // A new GSTIN that does not carry the PAN saved: said so.
    const edit = await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ gstin: '29PQRSX6789K1Z2' });
    expect(edit.status).toBe(422);
    expect(fieldErrors(edit).pan).toBeTruthy();
    // Both changed together: fine. The PAN cleared: fine.
    expect(ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ gstin: '29PQRSX6789K1Z2', pan: 'pqrsx6789k' }))).toMatchObject({ pan: 'PQRSX6789K' });
    expect(ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ pan: '' })).pan).toBeNull();
  });

  it('clearing the GSTIN while changing the PAN in one save checks the new PAN alone', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Unregistered Co', gstin: '33LMNOP4321Q1Z8', pan: 'LMNOP4321Q' }), 201);
    // The GSTIN kept: a PAN it does not carry is refused.
    expect((await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ pan: 'STUVW5678X' })).status).toBe(422);
    const both = ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ gstin: '', pan: 'stuvw5678x' }));
    expect(both.pan).toBe('STUVW5678X');
    expect(both.gstin ?? null).toBeNull();
  });

  it('the vendor import’s preview checks the PAN against the GSTIN, also against the GSTIN of the vendor an update matches', async () => {
    ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Csv Pan Co', phone: '9840079301', gstin: '27KLMNO1234P1Z3', pan: 'KLMNO1234P' }), 201);
    const csv = [
      'Name,Phone,GSTIN,PAN',
      'Mismatch Co,9840079302,27PQRSX6789K1Z2,ZZZZZ9999Z',
      'Fine Co,9840079303,27FGHIJ1234K1Z2,FGHIJ1234K',
      // Matched by name and phone; no GSTIN in the file: the saved one carries another PAN.
      'Csv Pan Co,9840079301,,ZZZZZ9999Z',
    ].join('\n');
    const pv = ok(await api.post(`${V}/billing/import/vendors/preview`).set(org.auth).send({ csv, update: true }));
    expect(pv.rows.map((r) => r.action)).toEqual(['error', 'create', 'error']);
    expect(pv.rows[0].errors).toEqual(['PAN: Does not match the GSTIN (its PAN part is PQRSX6789K)']);
    expect(pv.rows[2].errors).toEqual(['PAN: Does not match the GSTIN (its PAN part is KLMNO1234P)']);
    // The commit refuses the same rows, as the preview said.
    const cm = ok(await api.post(`${V}/billing/import/vendors/commit`).set(org.auth).send({ csv, update: true }));
    expect(cm).toMatchObject({ created: 1, updated: 0, invalid: 2 });
    expect(cm.errors.map((e) => e.row)).toEqual([2, 4]);
  });

  it('checks the IFSC and the account number, keeps the number encrypted, shows it masked, and lets only vendor editors see it whole (audited)', async () => {
    const badIfsc = await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Bad Bank', bank: { holder: 'Bad Bank', accountNo: ACCOUNT, ifsc: 'HDFC1001234' } });
    expect(badIfsc.status).toBe(422);
    expect(fieldErrors(badIfsc).bank).toBeTruthy();
    const shortNo = await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Bad Bank', bank: { holder: 'Bad Bank', accountNo: '12345678', ifsc: 'HDFC0001234' } });
    expect(shortNo.status).toBe(422);
    const noNumber = await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Bad Bank', bank: { holder: 'Bad Bank', ifsc: 'HDFC0001234' } });
    expect(noNumber.status).toBe(422);
    expect(msg(noNumber)).toBe('Enter the account number');

    const made = await api.post(`${V}/billing/vendors`).set(org.auth).send({
      name: 'Acme Supplies', bank: { holder: 'Acme Supplies Pvt Ltd', accountNo: '1234 5678 9012', ifsc: 'hdfc0001234', bankName: 'HDFC Bank', branch: 'Anna Nagar', upiId: 'acme@hdfc' },
    });
    const v = ok(made, 201);
    expect(v.bank).toMatchObject({ holder: 'Acme Supplies Pvt Ltd', accountMasked: 'XXXX9012', last4: '9012', ifsc: 'HDFC0001234', bankName: 'HDFC Bank', branch: 'Anna Nagar', upiId: 'acme@hdfc' });
    expect(JSON.stringify(made.body)).not.toContain(ACCOUNT);
    // Kept encrypted; never in the vendor, the list or the export.
    const raw = await Vendor.findOne({ tenantId, _id: v.id }).select('+bank.accountEnc').lean();
    expect(raw.bank.accountEnc).toBeTruthy();
    expect(raw.bank.accountEnc).not.toContain(ACCOUNT);
    const one = await api.get(`${V}/billing/vendors/${v.id}`).set(viewer.auth);
    expect(one.body.data.bank.accountMasked).toBe('XXXX9012');
    expect(JSON.stringify(one.body)).not.toContain(ACCOUNT);
    const list = await api.get(`${V}/billing/vendors`).set(viewer.auth);
    expect(JSON.stringify(list.body)).not.toContain(ACCOUNT);
    const csv = await api.get(`${V}/billing/vendors/export`).set(org.auth);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Acme Supplies');
    expect(csv.text).toContain('PAN');
    expect(csv.text).not.toContain(ACCOUNT);
    expect(csv.text).not.toContain('HDFC0001234');

    // The whole number: vendor editors only, each look audited without it.
    expect((await api.get(`${V}/billing/vendors/${v.id}/bank-account`).set(viewer.auth)).status).toBe(403);
    const seen = await api.get(`${V}/billing/vendors/${v.id}/bank-account`).set(editor.auth);
    expect(ok(seen)).toEqual({ accountNo: ACCOUNT, accountMasked: 'XXXX9012' });
    expect(seen.headers['cache-control']).toMatch(/no-store/);
    const looked = await AuditLog.find({ tenantId, entityId: v.id, action: 'vendor.bank.view' }).lean();
    expect(looked).toHaveLength(1);
    const logs = await AuditLog.find({ tenantId, entityId: v.id }).lean();
    expect(JSON.stringify(logs)).not.toContain(ACCOUNT);
    // Added with the vendor: audited, nobody told.
    expect(logs.find((l) => l.action === 'vendor.bank').summary).toMatch(/^Added the bank details of Acme Supplies/);
    expect(await Notification.countDocuments({ tenantId, type: 'vendor.bank' })).toBe(0);
  });

  it('a change of the bank account is audited (masked only) and told to the Super Admins and the staff who pay vendors, never the one who made it', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Bank Change Co', bank: { holder: 'Bank Change Co', accountNo: ACCOUNT, ifsc: 'ICIC0000123' } }), 201);
    // The editor (not a Super Admin, does not pay) changes the number.
    const changed = ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(editor.auth).send({ bank: { holder: 'Bank Change Co', accountNo: NEW_ACCOUNT, ifsc: 'ICIC0000123' } }));
    expect(changed.bank).toMatchObject({ accountMasked: 'XXXX5544', changedByName: 'Vendor editor' });
    const audit = await AuditLog.findOne({ tenantId, entityId: v.id, action: 'vendor.bank', summary: /^Changed/ }).lean();
    expect(audit.summary).toBe('Changed the bank details of Bank Change Co (account number)');
    expect(audit.changes).toEqual({ account: { from: 'XXXX9012', to: 'XXXX5544' } });
    expect(JSON.stringify(await AuditLog.find({ tenantId, entityId: v.id }).lean())).not.toMatch(new RegExp(`${ACCOUNT}|${NEW_ACCOUNT}`));
    const told = await Notification.find({ tenantId, type: 'vendor.bank' }).lean();
    const to = told.map((n) => String(n.userId));
    expect(to).toContain(String(org.user.id)); // the Super Admin
    expect(to).toContain(buyer.id); // pays vendors
    expect(to).not.toContain(editor.id); // made the change
    expect(to).not.toContain(viewer.id);
    expect(told[0]).toMatchObject({ title: 'Bank details of Bank Change Co changed by Vendor editor', link: `/billing?tab=vendors&vendor=${v.id}` });
    expect(told[0].body).not.toContain(NEW_ACCOUNT);

    // The number left out keeps the one saved; the same details again change nothing.
    ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ bank: { holder: 'Bank Change Co', ifsc: 'ICIC0000123', branch: 'T Nagar' } }));
    expect(ok(await api.get(`${V}/billing/vendors/${v.id}/bank-account`).set(editor.auth)).accountNo).toBe(NEW_ACCOUNT);
    const before = await AuditLog.countDocuments({ tenantId, entityId: v.id, action: 'vendor.bank' });
    ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ bank: { holder: 'Bank Change Co', ifsc: 'ICIC0000123', branch: 'T Nagar' } }));
    expect(await AuditLog.countDocuments({ tenantId, entityId: v.id, action: 'vendor.bank' })).toBe(before);
    // Removed: audited and told.
    expect(ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ bank: null })).bank).toBeNull();
    expect(await AuditLog.countDocuments({ tenantId, entityId: v.id, action: 'vendor.bank' })).toBe(before + 1);
  });

  it('says every problem of the bank details at once, so the form can show them together (the account number, the IFSC, the UPI ID)', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Many Mistakes Co' }), 201);
    const bad = await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ bank: { holder: 'Many Mistakes Co', accountNo: '1234', ifsc: 'HDFC1001234', upiId: 'bad' } });
    expect(bad.status).toBe(422);
    const said = fieldErrors(bad).bank;
    expect(said).toHaveLength(3);
    expect(said.join(' | ')).toMatch(/account number is 9 to 18 digits.*IFSC.*UPI/);
    // Nothing was saved.
    expect(ok(await api.get(`${V}/billing/vendors/${v.id}`).set(org.auth)).bank).toBeNull();
  });

  it('spells the brands as the products do, and offers the products’ brands', async () => {
    ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome camera', price: 1800, gstRate: 18, brand: 'Hikvision' }), 201);
    ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Bullet camera', price: 2200, gstRate: 18, brand: 'CP Plus' }), 201);
    expect(ok(await api.get(`${V}/billing/vendors/brands`).set(viewer.auth))).toEqual(expect.arrayContaining(['CP Plus', 'Hikvision']));
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Brand House', brands: ['hikvision', ' cp plus', 'CP PLUS', 'Dahua'] }), 201);
    expect(v.brands).toEqual(['Hikvision', 'CP Plus', 'Dahua']);
    // Found by its brand.
    expect(ok(await api.get(`${V}/billing/vendors`).query({ q: 'dahua' }).set(viewer.auth)).map((x) => x.name)).toEqual(['Brand House']);
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 a vendor on hold or blocked', () => {
  let org, tenantId, vendor, item, viewer;

  beforeAll(async () => {
    org = await newOrg('Vendor standing org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Standing Vendor', phone: '9840079001' }), 201);
    item = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Router', price: 1500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    viewer = await member(org, 'Standing viewer', ['vendors.view']);
  });

  it('refuses new requests for quotation and purchase orders, while what is open finishes and its bills are paid', async () => {
    // An order made before: received in part, billed.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 4, unitPrice: 1000, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    const bill = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'SV-1' }), 201).bill;

    expect((await api.post(`${V}/billing/vendors/${vendor.id}/status`).set(org.auth).send({ status: 'on_hold' })).status).toBe(422);
    expect((await api.post(`${V}/billing/vendors/${vendor.id}/status`).set(viewer.auth).send({ status: 'on_hold', reason: 'Late deliveries' })).status).toBe(403);
    const held = ok(await api.post(`${V}/billing/vendors/${vendor.id}/status`).set(org.auth).send({ status: 'on_hold', reason: 'Late deliveries' }));
    expect(held).toMatchObject({ status: 'on_hold', statusReason: 'Late deliveries', active: true, statusByName: expect.stringMatching(/^Admin/) });
    expect((await AuditLog.findOne({ tenantId, entityId: vendor.id, action: 'vendor.status' }).lean()).summary).toBe('Standing Vendor: Active → On hold (Late deliveries)');

    const order = await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 1, unitPrice: 1000, gstRate: 18 }] });
    expect(order.status).toBe(409);
    expect(msg(order)).toBe('Standing Vendor is on hold: Late deliveries. No new requests for quotation or purchase orders go to it until it is active again.');
    const rfq = await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendor.id], items: [{ productId: item.id, qty: 1 }] });
    expect(rfq.status).toBe(409);
    expect(msg(rfq)).toMatch(/is on hold: Late deliveries/);
    // A request sent straight to the vendor is a request for quotation: refused before it is made.
    const before = await api.get(`${V}/procure/requests`).set(org.auth);
    const straight = await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, askVendor: true, items: [{ productId: item.id, qty: 1 }] });
    expect(straight.status).toBe(409);
    expect(ok(await api.get(`${V}/procure/requests`).set(org.auth))).toHaveLength(ok(before).length);

    // The open order finishes: the rest comes in and is billed; bills are paid.
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'SV-2' }), 201);
    ok(await api.post(`${V}/billing/purchases/${bill.id}/payments`).set(org.auth).send({ amount: 100, mode: 'Bank transfer', reference: 'HOLD-PAY' }), 201);

    // Still in use: in the pickers' list, and in the on-hold one.
    expect(ok(await api.get(`${V}/billing/vendors`).query({ status: 'active' }).set(org.auth)).map((x) => x.id)).toContain(vendor.id);
    expect(ok(await api.get(`${V}/billing/vendors`).query({ status: 'on_hold' }).set(org.auth)).map((x) => x.id)).toEqual([vendor.id]);
  });

  it('a blocked vendor is out of the pickers unless already chosen, refuses new orders, and its bills are still paid', async () => {
    const o = ok(await api.post(`${V}/billing/vendors/${vendor.id}/status`).set(org.auth).send({ status: 'active' }));
    expect(o).toMatchObject({ status: 'active', statusReason: '' });
    const b = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, billNo: 'SV-DIRECT', items: [{ productId: item.id, name: 'Router', qty: 1, unitPrice: 1000, gstRate: 18 }] }), 201);
    const blocked = ok(await api.post(`${V}/billing/vendors/${vendor.id}/status`).set(org.auth).send({ status: 'blocked', reason: 'Fake invoices' }));
    expect(blocked).toMatchObject({ status: 'blocked', active: false });
    expect((await Vendor.findOne({ tenantId, _id: vendor.id }).lean()).active).toBe(false);

    const pick = ok(await api.get(`${V}/billing/vendors`).query({ status: 'active' }).set(org.auth)).map((x) => x.id);
    expect(pick).not.toContain(vendor.id);
    expect(ok(await api.get(`${V}/billing/vendors`).query({ status: 'active', include: vendor.id }).set(org.auth)).map((x) => x.id)).toContain(vendor.id);
    expect(ok(await api.get(`${V}/billing/vendors`).query({ status: 'blocked' }).set(org.auth)).map((x) => x.id)).toEqual([vendor.id]);

    const order = await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 1, unitPrice: 1000, gstRate: 18 }] });
    expect(order.status).toBe(409);
    expect(msg(order)).toMatch(/^Standing Vendor is blocked: Fake invoices\./);
    const req = await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 1 }] });
    expect(req.status).toBe(409);
    ok(await api.post(`${V}/billing/vendor-payments`).set(org.auth).send({ vendorId: vendor.id, amount: 50, mode: 'Cash' }), 201);
    ok(await api.post(`${V}/billing/purchases/${b.id}/payments`).set(org.auth).send({ amount: 10, mode: 'Cash' }), 201);

    // Active again: orders go to it.
    ok(await api.post(`${V}/billing/vendors/${vendor.id}/status`).set(org.auth).send({ status: 'active' }));
    ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: item.id, qty: 1, unitPrice: 1000, gstRate: 18 }] }), 201);
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 a login for a vendor that is on hold or blocked', () => {
  let org;
  const login = (vendorId, n) => api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name: `Person ${n}`, email: `standing-login-${n}-${Date.now()}@example.com` });

  beforeAll(async () => {
    org = await newOrg('Vendor standing login org');
    await setOrgPlan(org, 'enterprise');
  });

  it('is refused for a blocked vendor in words that say it is blocked (it is not archived), and still given while it is on hold', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Standing Login Vendor' }), 201);
    ok(await api.post(`${V}/billing/vendors/${v.id}/status`).set(org.auth).send({ status: 'on_hold', reason: 'Late deliveries' }));
    ok(await login(v.id, 1), 201);
    // The vendor's access page is told whether the vendor is blocked, so it can hide "Give a login" (not shown while on hold).
    expect(ok(await api.get(`${V}/partners/vendor/${v.id}`).set(org.auth)).vendor).toMatchObject({ id: v.id, blocked: false });

    ok(await api.post(`${V}/billing/vendors/${v.id}/status`).set(org.auth).send({ status: 'blocked', reason: 'Fake invoices' }));
    expect(ok(await api.get(`${V}/partners/vendor/${v.id}`).set(org.auth)).vendor).toMatchObject({ id: v.id, blocked: true });
    const refused = await login(v.id, 2);
    expect(refused.status).toBe(409);
    expect(msg(refused)).toBe('This vendor is blocked. Put it back in use first.');

    // Put back in use: the login is given.
    ok(await api.post(`${V}/billing/vendors/${v.id}/status`).set(org.auth).send({ status: 'active' }));
    expect(ok(await api.get(`${V}/partners/vendor/${v.id}`).set(org.auth)).vendor.blocked).toBe(false);
    ok(await login(v.id, 3), 201);
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 a vendor’s documents', () => {
  let org, tenantId, vendor, editor, viewer;
  const base = Date.now();
  const run = (n) => runWithTenant(tenantId, () => remindExpiring({ tenantId, now: new Date(base + n * DAY) }));
  const told = (who) => Notification.find({ tenantId, userId: who.id, type: 'vendor.document' }).sort({ createdAt: 1 }).lean();

  beforeAll(async () => {
    org = await newOrg('Vendor docs org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Paper Vendor' }), 201);
    // The Vendors tab is on the Billing page, so whoever edits vendors can open Billing (billing.view): the link in a notice is theirs to follow.
    editor = await member(org, 'Docs editor', ['vendors.view', 'vendors.edit', 'billing.view']);
    viewer = await member(org, 'Docs viewer', ['vendors.view']);
  });

  it('adds, replaces and removes documents with a PDF or an image, audited; only vendor editors change them', async () => {
    const f = ok(await upload(editor), 201);
    const added = await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'gst', number: '29ABCDE1234F1Z5', expiresOn: day(10, base), fileId: f.id });
    const list = ok(added, 201);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'gst', label: 'GST certificate', number: '29ABCDE1234F1Z5', state: 'expiring', daysLeft: 10, addedByName: 'Docs editor', file: { id: f.id, mime: 'image/png' } });
    expect(list[0].file.url).toMatch(/sig=/);
    expect(added.body.meta).toMatchObject({ count: 1, expiring: 1, expired: 0 });

    // Not a PDF or an image; uploaded for something else; by someone who may not edit vendors.
    const text = ok(await upload(editor, { type: 'text/plain', name: 'notes.txt' }), 201);
    expect((await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'other', fileId: text.id })).status).toBe(422);
    const photo = ok(await upload(editor, { purpose: 'user.photo' }), 201);
    expect((await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'other', fileId: photo.id })).status).toBe(400);
    const mine = ok(await upload(viewer), 201);
    expect((await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth).send({ kind: 'other', fileId: mine.id })).status).toBe(403);
    expect(ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth))).toHaveLength(1);

    for (const [kind, expiresOn] of [['agreement', day(-2, base)], ['pan', null], ['msme', day(90, base)]]) {
      const file = ok(await upload(editor), 201);
      ok(await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind, expiresOn, fileId: file.id }), 201);
    }
    const all = ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth));
    expect(Object.fromEntries(all.map((d) => [d.kind, d.state]))).toEqual({ gst: 'expiring', agreement: 'expired', pan: 'no_expiry', msme: 'valid' });
    expect(ok(await api.get(`${V}/billing/vendors/${vendor.id}`).set(viewer.auth)).docs).toEqual({ count: 4, expired: 1, expiring: 1 });

    // Replaced: a new file.
    const gst = all.find((d) => d.kind === 'gst');
    const next = ok(await upload(editor, { type: 'application/pdf', name: 'gst.pdf' }), 201);
    const after = ok(await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${gst.id}`).set(editor.auth).send({ fileId: next.id }));
    expect(after.find((d) => d.id === gst.id).file).toMatchObject({ id: next.id, mime: 'application/pdf' });
    const logs = await AuditLog.find({ tenantId, entityId: vendor.id, action: /^vendor\.document/ }).sort({ createdAt: 1 }).lean();
    expect(logs.map((l) => l.action)).toEqual(['vendor.document.add', 'vendor.document.add', 'vendor.document.add', 'vendor.document.add', 'vendor.document.update']);
    expect(logs[4].summary).toBe('Replaced the GST certificate 29ABCDE1234F1Z5 of Paper Vendor');

    // Removed.
    const pan = all.find((d) => d.kind === 'pan');
    expect(ok(await api.delete(`${V}/billing/vendors/${vendor.id}/documents/${pan.id}`).set(editor.auth))).toHaveLength(3);
    expect((await AuditLog.findOne({ tenantId, entityId: vendor.id, action: 'vendor.document.remove' }).lean()).summary).toBe('Removed the PAN card of Paper Vendor');
  });

  it('refuses an expiry that is not a day on the calendar (30 February, month 13), on adding and on changing; a leap day is fine', async () => {
    const f = ok(await upload(editor), 201);
    const add = (expiresOn) => api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'other', expiresOn, fileId: f.id });
    const before = ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth)).length;
    for (const bad of ['2027-02-30', '2027-13-45', '2027-04-31', '2027-02-29', '2027-00-10']) {
      const r = await add(bad);
      expect(r.status, bad).toBe(422);
      expect(fieldErrors(r).expiresOn, bad).toEqual(['Enter a real date']);
    }
    // A date that does not even look like one is told once, as before.
    expect(fieldErrors(await add('31/12/2027')).expiresOn).toEqual(['Use YYYY-MM-DD']);
    expect(ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth))).toHaveLength(before);

    const made = ok(await add('2028-02-29'), 201);
    const doc = made.find((d) => d.expiresOn === '2028-02-29');
    expect(doc).toBeTruthy();
    const changed = await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${doc.id}`).set(editor.auth).send({ expiresOn: '2027-02-30' });
    expect(changed.status).toBe(422);
    expect(fieldErrors(changed).expiresOn).toEqual(['Enter a real date']);
    expect(ok(await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${doc.id}`).set(editor.auth).send({ expiresOn: null })).find((d) => d.id === doc.id).expiresOn).toBeNull();
  });

  it('tells the vendor editors once a day of documents expiring within 30 days or expired, once per document for each', async () => {
    expect(await run(0)).toEqual({ told: 2, ran: true });
    const first = await told(editor);
    expect(first.map((n) => n.title).sort()).toEqual([
      `Paper Vendor: Agreement expired on ${new Date(`${day(-2, base)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}`,
      expect.stringMatching(/^Paper Vendor: GST certificate 29ABCDE1234F1Z5 expires on .+ \(in 10 days\)$/),
    ].sort());
    expect(first[0].link).toBe(`/billing?tab=vendors&vendor=${vendor.id}&view=documents`);
    expect(await told(viewer)).toHaveLength(0);
    // Once a day; and the next day nothing new.
    expect(await run(0)).toEqual({ told: 0, ran: false });
    expect(await run(1)).toEqual({ told: 0, ran: true });
    // A new expiry starts its notices again.
    const gst = ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth)).find((d) => d.kind === 'gst');
    ok(await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${gst.id}`).set(editor.auth).send({ expiresOn: day(5, base) }));
    expect(await run(2)).toEqual({ told: 1, ran: true });
    // And once it has passed, the expired notice.
    expect(await run(6)).toEqual({ told: 1, ran: true });
    expect((await told(editor)).map((n) => n.title).filter((t) => t.startsWith('Paper Vendor: GST certificate'))).toHaveLength(3);
    // A blocked vendor's documents are not followed.
    ok(await api.post(`${V}/billing/vendors/${vendor.id}/status`).set(org.auth).send({ status: 'blocked', reason: 'Stopped buying' }));
    ok(await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${gst.id}`).set(editor.auth).send({ expiresOn: day(20, base) }));
    expect(await run(7)).toEqual({ told: 0, ran: true });
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 a cancelled cheque, files of documents gone, a notice nobody got', () => {
  let org, tenantId, vendor, editor, viewer;
  const CHEQUE_NO = '123456789012';
  const rawPath = (url) => { const u = new URL(url, 'http://local'); return u.pathname + u.search; };
  const deleted = async (id) => Boolean((await FileObject.findOne({ tenantId, _id: id, deletedAt: { $ne: null } }).lean())?.deletedAt);

  beforeAll(async () => {
    org = await newOrg('Cheque org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Cheque Vendor' }), 201);
    editor = await member(org, 'Cheque editor', ['vendors.view', 'vendors.edit']);
    viewer = await member(org, 'Cheque viewer', ['vendors.view']);
  });

  it('a cancelled cheque is opened only by vendor editors, one look at a time and audited; never through its file id', async () => {
    const f = ok(await upload(editor), 201);
    ok(await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'cheque', number: CHEQUE_NO, fileId: f.id }), 201);
    const g = ok(await upload(editor), 201);
    ok(await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'gst', number: '29ABCDE1234F1Z5', fileId: g.id }), 201);

    // Someone who only reads vendors: the cheque listed without its file or number; other papers as before.
    const seen = await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth);
    const cheque = ok(seen).find((d) => d.kind === 'cheque');
    expect(cheque).toMatchObject({ guarded: true, file: null, number: '' });
    expect(JSON.stringify(seen.body)).not.toMatch(new RegExp(`${f.id}|${CHEQUE_NO}`));
    expect(ok(seen).find((d) => d.kind === 'gst')).toMatchObject({ guarded: false, number: '29ABCDE1234F1Z5', file: { id: g.id } });
    expect((await api.get(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}/file`).set(viewer.auth)).status).toBe(403);
    // Nor by the file's id (a vendor's papers open from its documents), not even by its uploader once it is on the vendor.
    expect((await api.get(`${V}/files/${f.id}`).set(viewer.auth)).status).toBe(403);
    expect((await api.get(`${V}/files/${g.id}`).set(viewer.auth)).status).toBe(403);
    expect((await api.get(`${V}/files/${f.id}`).set(editor.auth)).status).toBe(403);

    // A vendor editor: the number in the list, the file asked for on each look, each look audited without the number.
    expect(ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth)).find((d) => d.kind === 'cheque')).toMatchObject({ guarded: true, file: null, number: CHEQUE_NO });
    const opened = await api.get(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}/file`).set(editor.auth);
    expect(ok(opened)).toMatchObject({ id: f.id, mime: 'image/png', url: expect.stringMatching(/sig=/) });
    expect(opened.headers['cache-control']).toMatch(/no-store/);
    expect((await api.get(rawPath(opened.body.data.url))).status).toBe(200);
    const looks = await AuditLog.find({ tenantId, entityId: vendor.id, action: 'vendor.document.view' }).lean();
    expect(looks.map((l) => l.summary)).toEqual(['Opened the Cancelled cheque of Cheque Vendor']);
    expect(JSON.stringify(await AuditLog.find({ tenantId, entityId: vendor.id }).lean())).not.toContain(CHEQUE_NO);

    // Removed: its file is deleted and its link stops working.
    ok(await api.delete(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}`).set(editor.auth));
    expect(await deleted(f.id)).toBe(true);
    expect((await api.get(rawPath(opened.body.data.url))).status).toBe(404);
  });

  it('a replaced file is deleted, so its link stops working', async () => {
    const gst = ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth)).find((d) => d.kind === 'gst');
    const next = ok(await upload(editor, { type: 'application/pdf', name: 'gst-new.pdf' }), 201);
    ok(await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${gst.id}`).set(editor.auth).send({ fileId: next.id }));
    expect(await deleted(gst.file.id)).toBe(true);
    expect((await api.get(rawPath(gst.file.url))).status).toBe(404);
    expect(await deleted(next.id)).toBe(false);
  });

  it('a document’s notice nobody could get is told on a later day, not lost (the vendor also has a document with no expiry)', async () => {
    const f = ok(await upload(editor), 201);
    const base = Date.now();
    ok(await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'agreement', expiresOn: day(10, base), fileId: f.id }), 201);
    const run = (n) => runWithTenant(tenantId, () => remindExpiring({ tenantId, now: new Date(base + n * DAY) }));
    // Nobody who edits vendors is active: no one is told, and the document is not marked told.
    const editors = [org.user.id, editor.id];
    await User.updateMany({ tenantId, _id: { $in: editors } }, { $set: { status: 'disabled' } });
    try {
      expect(await run(0)).toEqual({ told: 0, ran: true });
      const doc = (await Vendor.findOne({ tenantId, _id: vendor.id }).lean()).documents.find((d) => d.kind === 'agreement');
      expect(doc.toldSoonAt ?? null).toBeNull();
      expect(await run(0)).toEqual({ told: 0, ran: false });
    } finally {
      await User.updateMany({ tenantId, _id: { $in: editors } }, { $set: { status: 'active' } });
    }
    // The next day it is told.
    expect(await run(1)).toEqual({ told: 1, ran: true });
    expect(await Notification.countDocuments({ tenantId, userId: editor.id, type: 'vendor.document', title: /^Cheque Vendor: Agreement expires on/ })).toBe(1);
  });

  it('a cheque’s link works for a few minutes and is never cached; once on the vendor its file is not reached or removed by its id', async () => {
    const f = ok(await upload(editor), 201);
    // Before it is on a vendor, its uploader reaches it, and nobody else.
    expect(ok(await api.get(`${V}/files/${f.id}`).set(editor.auth)).id).toBe(f.id);
    // (A vendor reader used to be sent to the vendor's documents with a 403 here; an unattached file is its uploader's alone
    // now, so a colleague is told it is not found: tests/file-guards.test.js.)
    expect((await api.get(`${V}/files/${f.id}`).set(viewer.auth)).status).toBe(404);
    const cheque = ok(await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'cheque', number: CHEQUE_NO, fileId: f.id }), 201).find((d) => d.kind === 'cheque');
    const opened = ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}/file`).set(editor.auth));
    const left = Number(new URL(opened.url, 'http://local').searchParams.get('exp')) * 1000 - Date.now();
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThanOrEqual(5 * 60_000 + 1000);
    const raw = await api.get(rawPath(opened.url));
    expect(raw.status).toBe(200);
    expect(raw.headers['cache-control']).toBe('private, no-store');
    // A file that is no vendor's paper is cached as before.
    const photo = ok(await upload(editor, { purpose: 'user.photo' }), 201);
    expect((await api.get(rawPath(photo.url))).headers['cache-control']).toBe('private, max-age=3600');
    // On the vendor: not by its id, even for its uploader; not removed by its id, even by an administrator.
    expect((await api.get(`${V}/files/${f.id}`).set(editor.auth)).status).toBe(403);
    expect((await api.delete(`${V}/files/${f.id}`).set(editor.auth)).status).toBe(403);
    expect((await api.delete(`${V}/files/${f.id}`).set(org.auth)).status).toBe(403);
    expect(await deleted(f.id)).toBe(false);
    // Removing the document removes it.
    ok(await api.delete(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}`).set(editor.auth));
    expect(await deleted(f.id)).toBe(true);
  });

  it('a cheque cannot be given another kind (phase L1: it would show its number and file to everyone who reads vendors); nothing is audited or changed', async () => {
    const f = ok(await upload(editor), 201);
    const cheque = ok(await api.post(`${V}/billing/vendors/${vendor.id}/documents`).set(editor.auth).send({ kind: 'cheque', number: CHEQUE_NO, fileId: f.id }), 201).find((d) => d.kind === 'cheque');
    const before = await AuditLog.countDocuments({ tenantId, entityId: vendor.id, action: 'vendor.document.update' });
    const refused = await api.patch(`${V}/billing/vendors/${vendor.id}/documents/${cheque.id}`).set(editor.auth).send({ kind: 'other' });
    expect(refused.status).toBe(422);
    expect(msg(refused)).toBe('Remove this cheque and add the document again');
    expect(await AuditLog.countDocuments({ tenantId, entityId: vendor.id, action: 'vendor.document.update' })).toBe(before);
    // Still a cheque, still guarded, and its number and file still go to vendor editors only.
    expect(ok(await api.get(`${V}/billing/vendors/${vendor.id}/documents`).set(viewer.auth)).find((d) => d.id === cheque.id)).toMatchObject({ kind: 'cheque', guarded: true, number: '', file: null });
    expect(JSON.stringify(await AuditLog.find({ tenantId, entityId: vendor.id }).lean())).not.toContain(CHEQUE_NO);
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 the vendor import: a refused row', () => {
  let org;
  beforeAll(async () => {
    org = await newOrg('Vendor import retry org');
    await setOrgPlan(org, 'enterprise');
  });

  it('a row refused for its PAN leaves the vendor’s GSTIN to a later row of the same vendor', async () => {
    const csv = [
      'Name,Phone,GSTIN,PAN',
      'Retry Co,9840079311,29ABCDE1234F1Z5,ABCDF1234F',
      'Retry Co,9840079311,29ABCDE1234F1Z5,ABCDE1234F',
    ].join('\n');
    const pv = ok(await api.post(`${V}/billing/import/vendors/preview`).set(org.auth).send({ csv }));
    expect(pv.rows.map((r) => r.action)).toEqual(['error', 'create']);
    expect(pv.rows[0].errors).toEqual(['PAN: Does not match the GSTIN (its PAN part is ABCDE1234F)']);
    expect(ok(await api.post(`${V}/billing/import/vendors/commit`).set(org.auth).send({ csv }))).toMatchObject({ created: 1, invalid: 1, skipped: 0 });
    expect(ok(await api.get(`${V}/billing/vendors`).query({ q: 'Retry Co' }).set(org.auth)).map((v) => [v.name, v.pan])).toEqual([['Retry Co', 'ABCDE1234F']]);
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 brands in asking for quotes, and the vendor page’s tabs by vendor', () => {
  let org, cam, carrier, plain, blocked, held, pr;

  beforeAll(async () => {
    org = await newOrg('Vendor brands org');
    await setOrgPlan(org, 'enterprise');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Turret camera', price: 2400, purchasePrice: 1600, gstRate: 18, brand: 'Hikvision', trackStock: true, openingStock: 0 }), 201);
    plain = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Alpha Traders' }), 201);
    carrier = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Zeta Supplies', brands: ['HIKVISION'] }), 201);
    blocked = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Blocked Distributors', brands: ['Hikvision'] }), 201);
    held = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Held Imports', brands: ['Hikvision'] }), 201);
    ok(await api.post(`${V}/billing/vendors/${blocked.id}/status`).set(org.auth).send({ status: 'blocked', reason: 'Closed down' }));
    ok(await api.post(`${V}/billing/vendors/${held.id}/status`).set(org.auth).send({ status: 'on_hold', reason: 'GST return not filed' }));
    pr = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ items: [{ productId: cam.id, qty: 3 }] }), 201);
    ok(await api.post(`${V}/procure/requests/${pr.id}/decide`).set(org.auth).send({ approve: true }));
  });

  it('lists the vendors that carry the request’s brands first and marked, the blocked ones left out', async () => {
    const r = ok(await api.get(`${V}/procure/quote-vendors`).query({ requestId: pr.id }).set(org.auth));
    expect(r.brands).toEqual(['Hikvision']);
    expect(r.vendors.map((v) => [v.name, v.carries, v.status])).toEqual([
      ['Held Imports', ['Hikvision'], 'on_hold'],
      ['Zeta Supplies', ['Hikvision'], 'active'],
      ['Alpha Traders', [], 'active'],
    ]);
    expect(r.vendors[0].statusReason).toBe('GST return not filed');
    // By products picked, too.
    expect(ok(await api.get(`${V}/procure/quote-vendors`).query({ productIds: cam.id }).set(org.auth)).vendors[0].carries).toEqual(['Hikvision']);
    // Asking the one on hold is refused; the carrier is asked.
    expect((await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [held.id], requestId: pr.id })).status).toBe(409);
    ok(await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [carrier.id, plain.id], requestId: pr.id }), 201);
  });

  it('reads each tab of a vendor’s page by that vendor: orders, bills, payments, quotes, claims and the statement', async () => {
    const vl = await vendorLogin(org, carrier.id, 'Person at Zeta');
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: carrier.id, items: [{ productId: cam.id, qty: 3, unitPrice: 1600, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: plain.id, items: [{ productId: cam.id, qty: 1, unitPrice: 1600, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(vl.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(vl.auth).send({ carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty: 3 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: 2 }] })).receipts[0];
    ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: o.items[0].id, qty: 1 }] }), 201);
    const bill = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'ZS-1' }), 201).bill;
    ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: plain.id, billNo: 'AT-1', items: [{ productId: cam.id, name: 'Turret camera', qty: 1, unitPrice: 1600, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/billing/purchases/${bill.id}/payments`).set(org.auth).send({ amount: 500, mode: 'Bank transfer', reference: 'ZS-PAY' }), 201);
    ok(await api.post(`${V}/billing/vendor-payments`).set(org.auth).send({ vendorId: plain.id, amount: 100, mode: 'Cash' }), 201);

    const orders = ok(await api.get(`${V}/procure/orders`).query({ vendorId: carrier.id }).set(org.auth));
    expect(orders.map((x) => x.id)).toEqual([o.id]);
    expect(ok(await api.get(`${V}/procure/orders`).query({ vendorId: plain.id }).set(org.auth))).toHaveLength(1);
    const bills = ok(await api.get(`${V}/billing/purchases`).query({ vendorId: carrier.id }).set(org.auth));
    expect(bills.map((x) => x.id)).toEqual([bill.id]);
    const pays = ok(await api.get(`${V}/billing/vendor-payments`).query({ vendorId: carrier.id }).set(org.auth));
    expect(pays.map((x) => x.vendorId.id)).toEqual([carrier.id]);
    const quotes = ok(await api.get(`${V}/procure/quotes`).query({ vendorId: carrier.id }).set(org.auth));
    expect(quotes.every((x) => x.vendorId === carrier.id) && quotes.length === 1).toBe(true);
    expect(ok(await api.get(`${V}/procure/claims`).query({ vendorId: carrier.id }).set(org.auth)).items).toHaveLength(1);
    expect(ok(await api.get(`${V}/procure/claims`).query({ vendorId: plain.id }).set(org.auth)).items).toHaveLength(0);
    const statement = ok(await api.get(`${V}/billing/ledger/vendor/${carrier.id}`).set(org.auth));
    expect(statement.rows.map((r) => r.kind)).toEqual(['purchase', 'payment']);
    expect(statement.party).toMatchObject({ id: carrier.id, kind: 'vendor' });
  });

  it('a vendor that carries the brands is listed first even when 500 others come before it by name', async () => {
    const tenantId = org.user.tenantId;
    await Vendor.insertMany(Array.from({ length: 500 }, (_, i) => ({ tenantId, name: `Aaa Bulk ${String(i).padStart(3, '0')}`, active: true })));
    ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Zzz Hik Supplies', brands: ['hikvision'] }), 201);
    const r = ok(await api.get(`${V}/procure/quote-vendors`).query({ requestId: pr.id }).set(org.auth));
    expect(r.vendors).toHaveLength(500);
    expect(r.vendors.slice(0, 3).map((v) => [v.name, v.carries])).toEqual([
      ['Held Imports', ['Hikvision']],
      ['Zeta Supplies', ['Hikvision']],
      ['Zzz Hik Supplies', ['Hikvision']],
    ]);
    expect(r.vendors.slice(3).every((v) => !v.carries.length)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 phase J leftovers: an order with nothing more to come; a bill in another branch', () => {
  let org, tenantId, vendor, vl, cable, A, B;
  const unit = 23600; // ₹200 + 18% GST, in paise
  const at = (branch) => ({ ...org.auth, 'X-Branch': branch });

  beforeAll(async () => {
    org = await newOrg('Leftover org');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Leftover Vendor', phone: '9840079101' }), 201);
    vl = await vendorLogin(org, vendor.id, 'Person at Leftover');
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Cat6 roll', price: 500, purchasePrice: 200, gstRate: 18, trackStock: true, openingStock: 0 }), 201);
    A = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Anna Nagar', code: 'ANN' }), 201).id;
    B = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Besant Nagar', code: 'BES' }), 201).id;
  });

  /** Ten ordered, ten dispatched, nine received: the receipt. */
  const nineOfTen = async () => {
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(vl.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(vl.auth).send({ carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty: 10 }] })).shipments[0];
    const g = ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: 9 }] })).receipts[0];
    return { o, g };
  };
  const short = async (o, g) => {
    const c = ok(await api.post(`${V}/procure/claims`).set(org.auth).send({ receiptId: g.id, kind: 'shortage', lines: [{ lineId: o.items[0].id, qty: 1 }] }), 201);
    ok(await api.post(`${V}/procure/claims/${c.id}/short`).set(org.auth).send({ note: 'The vendor has no more' }));
  };
  const statusEverywhere = async (id) => [
    ok(await api.get(`${V}/procure/orders/${id}`).set(org.auth)).status,
    ok(await api.get(`${V}/procure/orders`).set(org.auth)).find((x) => x.id === id).status,
    ok(await api.get(`${V}/procure/orders/${id}/journey`).set(org.auth)).order.status,
    ok(await api.get(`${V}/portal/vendor/orders/${id}`).set(vl.auth)).status,
  ];

  it('the rest closed as not coming: received, then billed once billed, on the sheet, the list, the journey and the vendor’s portal', async () => {
    const { o, g } = await nineOfTen();
    expect((await statusEverywhere(o.id))[0]).toBe('partly_received');
    await short(o, g);
    expect(await statusEverywhere(o.id)).toEqual(['received', 'received', 'received', 'received']);
    // Nothing more can be dispatched or is on order; the bill makes it billed.
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'LV-1' }), 201);
    expect(await statusEverywhere(o.id)).toEqual(['billed', 'billed', 'billed', 'billed']);
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth)).money).toMatchObject({ billed: 9 * unit, balance: 9 * unit });
  });

  it('billed before the rest was closed as not coming: billed at once; orders left behind are put right by the job', async () => {
    const { o, g } = await nineOfTen();
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'LV-2' }), 201);
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth)).status).toBe('partly_received');
    await short(o, g);
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth)).status).toBe('billed');
    // As an order closed short before this phase was left.
    await PurchaseOrder.updateOne({ tenantId, _id: o.id }, { $set: { status: 'partly_received' } }).setOptions({ allBranches: true });
    expect(await runWithTenant(tenantId, () => refreshShortOrders({ tenantId }))).toEqual({ fixed: 1 });
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth)).status).toBe('billed');
    expect(await runWithTenant(tenantId, () => refreshShortOrders({ tenantId }))).toEqual({ fixed: 0 });
  });

  it('a bill of a short-closed order cancelled or deleted puts the order back to received, owing it again', async () => {
    const { o, g } = await nineOfTen();
    await short(o, g);
    const first = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'LV-C1' }), 201).bill;
    expect(await statusEverywhere(o.id)).toEqual(['billed', 'billed', 'billed', 'billed']);
    ok(await api.post(`${V}/billing/purchases/${first.id}/cancel`).set(org.auth));
    expect(await statusEverywhere(o.id)).toEqual(['received', 'received', 'received', 'received']);
    const sheet = ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth));
    // Owing again what came (nine of the ten: the tenth is not coming, so the order's whole total is not owed; phase L).
    expect(sheet.money).toMatchObject({ billed: 0, balance: 9 * unit, notComing: unit });
    expect(sheet.money.state).not.toBe('none');
    // Billed again, then the bill deleted: received again.
    const second = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'LV-C2' }), 201).bill;
    expect((await statusEverywhere(o.id))[0]).toBe('billed');
    expect((await api.delete(`${V}/billing/purchases/${second.id}`).set(org.auth)).status).toBeLessThan(300);
    expect((await statusEverywhere(o.id))[0]).toBe('received');
  });

  it('the job looks at every order left partly received, not only the first few', async () => {
    // First an order rightly still partly received (one more to come after one closed as not coming)…
    const a = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty: 10, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${a.id}/accept`).set(vl.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${a.id}/dispatch`).set(vl.auth).send({ carrier: 'Courier', lines: [{ lineId: a.items[0].id, qty: 9 }] })).shipments[0];
    const ga = ok(await api.post(`${V}/procure/orders/${a.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: a.items[0].id, qty: 8 }] })).receipts[0];
    await short(a, ga);
    expect(ok(await api.get(`${V}/procure/orders/${a.id}`).set(org.auth)).status).toBe('partly_received');
    // …then two left behind, as orders closed short before this phase were.
    const late = [];
    for (let i = 0; i < 2; i += 1) {
      const { o, g } = await nineOfTen();
      await short(o, g);
      await PurchaseOrder.updateOne({ tenantId, _id: o.id }, { $set: { status: 'partly_received' } }).setOptions({ allBranches: true });
      late.push(o.id);
    }
    expect(await runWithTenant(tenantId, () => refreshShortOrders({ tenantId, batch: 1 }))).toEqual({ fixed: 2 });
    for (const id of late) expect(ok(await api.get(`${V}/procure/orders/${id}`).set(org.auth)).status).toBe('received');
    expect(ok(await api.get(`${V}/procure/orders/${a.id}`).set(org.auth)).status).toBe('partly_received');
  });

  it('someone held to a branch sees what another branch billed as billed (in another branch, without its number) and cannot bill it again', async () => {
    const L = await member(org, 'Anna Nagar buyer', ['purchases.view', 'purchases.create'], { branchId: A });
    // Ordered with all branches viewed (no branch); received and billed while viewing branch B.
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty: 2, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(at(B)).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    const bill = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(at(B)).send({ billNo: 'LV-BR' }), 201).bill;

    const sheet = ok(await api.get(`${V}/procure/orders/${o.id}`).set(L.auth));
    expect(sheet.items[0]).toMatchObject({ received: 2, billed: 2 });
    expect(sheet.bills).toEqual([{ id: null, otherBranch: true }]);
    expect(JSON.stringify(sheet.bills)).not.toContain(bill.number);
    // The order's own money counts that bill: billed and owed (not "nothing to pay"), on the sheet, the list and the journey.
    const owed = { billed: 2 * unit, paid: 0, balance: 2 * unit };
    expect(sheet.money).toMatchObject(owed);
    expect(sheet.money.state).not.toBe('none');
    expect(ok(await api.get(`${V}/procure/orders`).set(L.auth)).find((x) => x.id === o.id).money).toMatchObject(owed);
    const again = await api.post(`${V}/procure/orders/${o.id}/bill`).set(L.auth).send({ billNo: 'LV-BR-2' });
    expect(again.status).toBe(409);
    const j = ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(L.auth));
    expect(j.events.filter((e) => e.kind === 'bill')).toEqual([expect.objectContaining({ title: 'Billed in another branch', detail: '', link: null })]);
    expect(j.stages.find((s) => s.key === 'billed').state).toBe('done');
    expect(j.money).toMatchObject(owed);
    expect(JSON.stringify(j.events)).not.toContain(bill.number);

    // The Super Admin, viewing any branch, sees the bill itself.
    const all = ok(await api.get(`${V}/procure/orders/${o.id}`).set(at(A)));
    expect(all.bills).toEqual([expect.objectContaining({ id: bill.id, number: bill.number })]);
    expect(ok(await api.get(`${V}/procure/orders/${o.id}/journey`).set(org.auth)).events.find((e) => e.kind === 'bill').title).toBe(`Bill ${bill.number} recorded`);
  });

  it('someone held to a branch is offered, and may pay, only what is not on a bill filed under another branch', async () => {
    const P = await member(org, 'Anna Nagar payer', ['purchases.view', 'purchases.edit'], { branchId: A });
    const order = async (qty) => ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty, unitPrice: 200, gstRate: 18 }] }), 201);
    const pay = (id, amount, reference) => api.post(`${V}/procure/orders/${id}/pay`).set(P.auth).send({ amount: amount / 100, mode: 'Bank transfer', reference });
    const sheet = async (id, who = P) => ok(await api.get(`${V}/procure/orders/${id}`).set(who.auth));

    // Only branch B's bill, not paid: owed, but nothing to pay here.
    const o = await order(2);
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(at(B)).send({ items: [{ lineId: o.items[0].id, qty: 2 }] }));
    ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(at(B)).send({ billNo: 'LV-PB-1' }), 201);
    expect((await sheet(o.id)).money).toMatchObject({ balance: 2 * unit, payable: 0 });
    expect((await sheet(o.id, org)).money).toMatchObject({ balance: 2 * unit, payable: 2 * unit });
    const no = await pay(o.id, 2 * unit, 'LV-PB-1');
    expect(no.status).toBe(403);
    expect(msg(no)).toMatch(/^You can only work in your own branch: .+ is on a bill filed under another branch and is paid there$/);

    // Branch B's bill first, then branch A's: A's buyer pays A's bill, never reaching B's.
    const o2 = await order(3);
    ok(await api.post(`${V}/procure/orders/${o2.id}/receive`).set(at(B)).send({ items: [{ lineId: o2.items[0].id, qty: 1 }] }));
    const bBill = ok(await api.post(`${V}/procure/orders/${o2.id}/bill`).set(at(B)).send({ billNo: 'LV-PB-2B' }), 201).bill;
    ok(await api.post(`${V}/procure/orders/${o2.id}/receive`).set(at(A)).send({ items: [{ lineId: o2.items[0].id, qty: 2 }] }));
    const aBill = ok(await api.post(`${V}/procure/orders/${o2.id}/bill`).set(at(A)).send({ billNo: 'LV-PB-2A' }), 201).bill;
    expect((await sheet(o2.id)).money).toMatchObject({ balance: 3 * unit, payable: 2 * unit });
    const over = await pay(o2.id, 3 * unit, 'LV-PB-2X');
    expect(over.status).toBe(403);
    expect(msg(over)).toMatch(/; up to .+ can be paid here$/);
    ok(await pay(o2.id, 2 * unit, 'LV-PB-2'), 201);
    const paidOn = async (id) => (await Purchase.findOne({ tenantId, _id: id }).setOptions({ allBranches: true }).lean()).amountPaid;
    expect(await paidOn(aBill.id)).toBe(2 * unit);
    expect(await paidOn(bBill.id)).toBe(0);
    expect((await sheet(o2.id)).money).toMatchObject({ balance: unit, payable: 0 });
  });

  it('the match tells someone held to a branch that a bill filed under another branch does not agree with the vendor’s invoice', async () => {
    const L = await member(org, 'Anna Nagar checker', ['purchases.view'], { branchId: A });
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty: 2, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(vl.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(vl.auth).send({ carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty: 2 }], invoiceNo: 'LV-INV-9', invoiceAmount: 400 })).shipments[0];
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(at(B)).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: 2 }] }));
    const bill = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(at(B)).send({ billNo: 'LV-INV-9' }), 201).bill;
    expect(ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth)).match.issues).toContain(`Bill ${bill.number} is ₹472; the vendor's invoice LV-INV-9 is ₹400`);
    const mine = ok(await api.get(`${V}/procure/orders/${o.id}`).set(L.auth)).match;
    expect(mine.ok).toBe(false);
    expect(mine.issues).toContain("A bill filed under another branch does not agree with the vendor's invoice LV-INV-9 (₹400)");
    expect(JSON.stringify(mine.issues)).not.toContain(bill.number);
  });

  it('a cancelled bill gives the vendor’s invoice it billed back to the order: offered again, and billed by the next bill', async () => {
    const o = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, items: [{ productId: cable.id, qty: 2, unitPrice: 200, gstRate: 18 }] }), 201);
    ok(await api.post(`${V}/portal/vendor/orders/${o.id}/accept`).set(vl.auth));
    const sh = ok(await api.post(`${V}/portal/vendor/orders/${o.id}/dispatch`).set(vl.auth).send({ carrier: 'Courier', lines: [{ lineId: o.items[0].id, qty: 2 }], invoiceNo: 'LV-INV-7', invoiceAmount: 472 })).shipments[0];
    ok(await api.post(`${V}/procure/orders/${o.id}/receive`).set(org.auth).send({ shipmentId: sh.id, items: [{ lineId: o.items[0].id, qty: 2 }] }));
    const first = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'LV-INV-7' }), 201).bill;
    const sheet = async () => ok(await api.get(`${V}/procure/orders/${o.id}`).set(org.auth));
    expect((await sheet()).openInvoices).toEqual([]);
    expect((await sheet()).shipments[0].invoice).toMatchObject({ number: 'LV-INV-7', billed: true });
    ok(await api.post(`${V}/billing/purchases/${first.id}/cancel`).set(org.auth));
    const after = await sheet();
    expect(after.status).toBe('received');
    expect(after.openInvoices.map((i) => i.number)).toEqual(['LV-INV-7']);
    expect(after.shipments[0].invoice.billed).toBe(false);
    const second = ok(await api.post(`${V}/procure/orders/${o.id}/bill`).set(org.auth).send({ billNo: 'LV-INV-7' }), 201).bill;
    expect((await sheet()).openInvoices).toEqual([]);
    expect(String((await VendorInvoice.findOne({ tenantId, orderId: o.id }).lean()).purchaseId)).toBe(second.id);
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 a vendor’s own notes, and the total of its debit and credit notes', () => {
  let org, editor;
  const NOTE = 'Slow payer: ring before ordering';

  beforeAll(async () => {
    org = await newOrg('Vendor notes org');
    await setOrgPlan(org, 'enterprise');
    editor = await member(org, 'Notes editor', ['vendors.view', 'vendors.edit']);
  });

  const listed = async (who, id) => ok(await api.get(`${V}/billing/vendors`).query({ q: 'Noted Vendor' }).set(who.auth)).find((x) => x.id === id);

  it('keeps the notes the company wrote in the vendor and in the list, whatever debit or credit notes there are; the total of those notes has a key of its own', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Noted Vendor', notes: NOTE }), 201);
    // No bill, no note yet: the notes are still the text (they came back as the number 0).
    expect(ok(await api.get(`${V}/billing/vendors/${v.id}`).set(org.auth))).toMatchObject({ notes: NOTE, noteTotal: 0, balance: 0 });
    expect((await listed(org, v.id)).notes).toBe(NOTE);

    const bill = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: v.id, billNo: 'NV-1', items: [{ name: 'Lot', qty: 1, unitPrice: 10000, gstRate: 0 }] }), 201);
    const dn = ok(await api.post(`${V}/procure/vendor-notes`).set(org.auth).send({ vendorId: v.id, kind: 'debit_note', purchaseId: bill.id, taxable: 500, gstRate: 18, reason: 'Two units damaged' }), 201);
    expect(dn.status).toBe('approved'); // the Super Admin's own note needs no one else's approval

    // 500 plus 18% GST = ₹590 of notes: a figure of its own, and the balance takes it off.
    const one = ok(await api.get(`${V}/billing/vendors/${v.id}`).set(org.auth));
    expect(one).toMatchObject({ notes: NOTE, noteTotal: 59000, purchased: 1000000, paid: 0, balance: 1000000 - 59000 });
    const row = await listed(org, v.id);
    expect(row).toMatchObject({ notes: NOTE, noteTotal: 59000, balance: 1000000 - 59000 });
    expect((await listed(editor, v.id)).notes).toBe(NOTE);
  });

  it('a save that does not send the notes leaves them, and one that sends them changes them', async () => {
    // Its own vendor, with a bill and a debit note, so this test does not rely on the one before it.
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Noted Vendor Two', notes: NOTE }), 201);
    const bill = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: v.id, billNo: 'NV-2', items: [{ name: 'Lot', qty: 1, unitPrice: 10000, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/procure/vendor-notes`).set(org.auth).send({ vendorId: v.id, kind: 'debit_note', purchaseId: bill.id, taxable: 500, gstRate: 18, reason: 'Two units damaged' }), 201);
    const same = ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(editor.auth).send({ phone: '9840011223' }));
    expect(same).toMatchObject({ phone: '9840011223', notes: NOTE });
    expect((await Vendor.findOne({ tenantId: org.user.tenantId, _id: v.id }).lean()).notes).toBe(NOTE);
    // What the edit form sends back after a plain open and save is what it was given: the text.
    const given = ok(await api.get(`${V}/billing/vendors/${v.id}`).set(org.auth));
    expect(ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(editor.auth).send({ notes: given.notes })).notes).toBe(NOTE);
    expect(ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(editor.auth).send({ notes: 'Pays within a week now' })).notes).toBe('Pays within a week now');
    expect(ok(await api.get(`${V}/billing/vendors/${v.id}`).set(org.auth))).toMatchObject({ notes: 'Pays within a week now', noteTotal: 59000 });
  });
});

// ------------------------------------------------------------------------------------------------
describe('K1 the vendor’s statement and payments, asked for a day that is not on the calendar', () => {
  it('are refused with 422 (an end date in month 13 was a server error); real days, a leap day too, still work', async () => {
    const org = await newOrg('Vendor days org');
    await setOrgPlan(org, 'enterprise');
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Calendar Vendor' }), 201);
    for (const q of ['from=2027-02-30', 'to=2027-13-45', 'from=2027-04-31&to=2027-05-01']) {
      const r = await api.get(`${V}/billing/ledger/vendor/${v.id}?${q}`).set(org.auth);
      expect(r.status, q).toBe(422);
      expect(JSON.stringify(fieldErrors(r)), q).toContain('Enter a real date');
      expect((await api.get(`${V}/billing/vendor-payments?${q}&vendorId=${v.id}`).set(org.auth)).status, q).toBe(422);
    }
    ok(await api.get(`${V}/billing/ledger/vendor/${v.id}?from=2028-02-29&to=2028-03-31`).set(org.auth));
    ok(await api.get(`${V}/billing/vendor-payments?from=2028-02-29&to=2028-03-31&vendorId=${v.id}`).set(org.auth));
  });
});

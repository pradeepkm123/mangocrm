import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, AuditLog, Notification, Setting, Customer, User } from '../src/models/index.js';
import { Vendor, BillingProfile, Purchase } from '../src/modules/billing-plus/model.js';
import { TradePartner, TradeLink, DealerInvite } from '../src/modules/partners/model.js';
import { PurchaseOrder, VendorQuote } from '../src/modules/procure/models.js';
import { CreditChange } from '../src/modules/finance/model.js';
import { creditDaysFor } from '../src/modules/billing-plus/credit.js';
import { limitCreditDays } from '../src/services/migrations.service.js';
import { sheetFile } from './olddata-fixtures.js';

/**
 * Reviewer A's own checks of the 30-day credit limit (server side): every value on every route that writes credit days, as the roles
 * and as another company; the typed due date on old and new documents; the start-up clean-up on dirty and odd data, and what it costs.
 * Written apart from credit-days-cap.test.js so that what the builders believed is not what is tested.
 */
useTestApp();
vi.setConfig({ testTimeout: 240000, hookTimeout: 240000 });

const V = '/api/v1';
const DAY = 864e5;
const MAX = 'Credit days can be 30 at most.';
const SHAPE = 'Credit days must be a whole number from 0 to 30.';
const DUE = 'The due date can be at most 30 days after the invoice date.';
const say = (text) => process.stdout.write(`${text}\n`);
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const body = (r, ...statuses) => {
  if (!statuses.includes(r.status)) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ok = (r, status = 200) => body(r, status);
let seq = 0;
const phone = () => `9841${String(++seq).padStart(6, '0')}`;
const iso = (ms) => new Date(ms).toISOString();

const accept = async (link) => bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(link).searchParams.get('token'), password: 'Passw0rd!' })).accessToken);
async function login(org, path, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}.${++seq}@example.com`;
  const add = ok(await api.post(path).set(org.auth).send({ name, email }), 201);
  return { id: add.login.id, auth: await accept(add.devInviteLink) };
}
const customer = async (org, name) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone: phone(), company: name }), 201);
const partner = async (org, name, kind) => {
  const c = await customer(org, name);
  return { ...ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201), customerId: c.id, phone: c.phone };
};
const vendorOf = async (org, name, extra = {}) => ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone: phone(), ...extra }), 201);
const item = { name: 'Review line', qty: 1, unitPrice: 1000, gstRate: 0 };
const rawProfile = (tenantId, customerId, creditDays, extra = {}) => BillingProfile.collection.insertOne({
  tenantId, customerId: oid(customerId), openingBalance: 0, creditLimit: 0, creditPeriod: 'total', creditDays, createdAt: new Date(), updatedAt: new Date(), ...extra,
});

// What was typed, as JSON can carry it. 2 ** 53 + 1 (9007199254740993) becomes 9007199254740992 on the wire.
const VALUES = [0, 1, 29, 30, 31, 45, 365, 366, -1, 30.5, '30', '30 ', 'abc', '', null, 1e2, [30], {}, true, 2 ** 53 + 1];
/** What the field must do with a value: the number it stands for (0 to 30 whole) or the reason it is refused. */
function expected(v) {
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 30) return { days: n };
  // Past 9007199254740991 a number is no longer a whole number that can be counted, so the field says "a whole number" rather than "30 at most".
  return { refused: Number.isSafeInteger(n) && n > 30 ? MAX : SHAPE };
}

/**
 * Sends each value to a route. `read()` gives what the route stored last; a value the field takes must be stored as its number with a
 * 2xx, any other is a 422 with the reason on `field`, never a 500, and changes nothing stored.
 */
async function matrix(label, send, read, field = 'creditDays') {
  const seen = [];
  for (const v of VALUES) {
    const was = JSON.stringify(await read());
    const r = await send(v);
    const e = expected(v);
    const at = `${label} ${JSON.stringify(v)} → ${r.status} ${JSON.stringify(r.body?.error || r.body?.data?.creditDays)}`;
    expect(r.status, at).toBeLessThan(500);
    if (e.days !== undefined) {
      expect([200, 201], at).toContain(r.status);
      const now = await read();
      expect(now.days, at).toBe(e.days);
      expect(now.days).toBeLessThanOrEqual(30);
    } else {
      expect(r.status, at).toBe(422);
      expect(r.body.error.code, at).toBe('VALIDATION_ERROR');
      expect(r.body.error.details.fieldErrors[field], at).toEqual([e.refused]);
      expect(JSON.stringify(await read()), `${at}: nothing stored`).toBe(was);
    }
    seen.push(`${JSON.stringify(v)}:${e.days ?? 'x'}`);
  }
  return seen;
}

describe('review A: every value on every route that writes credit days (Super Admin)', () => {
  let org, tenantId, cust, dist, DIST, vendor, VL, cam, dealers, n = 0;
  const fresh = async (kind = 'dealer') => partner(org, `Review ${kind} ${++n}`, kind);

  beforeAll(async () => {
    org = await newOrg('Review matrix');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Review Camera', sku: 'REV-1', price: 2000, gstRate: 0, trackStock: true, openingStock: 100 }), 201);
    cust = await customer(org, 'Review Customer');
    dist = await partner(org, 'Review Distributor', 'distributor');
    DIST = await login(org, `${V}/partners/network/${dist.id}/logins`, 'Person at Review Distributor');
    dealers = [];
    for (let i = 0; i < 3; i += 1) dealers.push(await fresh());
    vendor = await vendorOf(org, 'Review Vendor', { creditDays: 30 });
    VL = await login(org, `${V}/partners/vendor/${vendor.id}/logins`, 'Person at Review Vendor');
  });

  it('vendor: create and edit', async () => {
    await matrix('POST vendor', (d) => api.post(`${V}/billing/vendors`).set(org.auth).send({ name: `Rv ${++n}`, phone: phone(), creditDays: d }),
      async () => ({ n: await Vendor.countDocuments({ tenantId }), days: (await Vendor.findOne({ tenantId }).sort({ createdAt: -1, _id: -1 }).lean())?.creditDays }));
    const v = await vendorOf(org, 'Review Edited Vendor', { creditDays: 10 });
    await matrix('PATCH vendor', (d) => api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ creditDays: d }),
      async () => ({ days: (await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditDays }));
    // A vendor with a portal login: its days are still changed by the company, its limit only by its own approval (409).
    const before = (await Vendor.findOne({ tenantId, _id: vendor.id }).lean());
    const r = await api.patch(`${V}/billing/vendors/${vendor.id}`).set(org.auth).send({ creditLimit: 99999 });
    expect(r.status).toBe(409);
    expect((await Vendor.findOne({ tenantId, _id: vendor.id }).lean()).creditLimit ?? 0).toBe(before.creditLimit ?? 0);
    ok(await api.patch(`${V}/billing/vendors/${vendor.id}`).set(org.auth).send({ creditDays: 30 }));
    const refused = await api.patch(`${V}/billing/vendors/${vendor.id}`).set(org.auth).send({ creditDays: 31, creditLimit: 99999 });
    expect(refused.status).toBe(422);
  });

  it('customer terms and the Billing default', async () => {
    await matrix('PUT profile', (d) => api.put(`${V}/billing/customers/${cust.id}/profile`).set(org.auth).send({ creditDays: d }),
      async () => ({ days: (await BillingProfile.findOne({ tenantId, customerId: cust.id }).lean())?.creditDays }));
    await matrix('PUT settings', (d) => api.put(`${V}/billing/settings`).set(org.auth).send({ credit: { defaultDays: d } }),
      async () => ({ days: (await Setting.findOne({ tenantId, key: 'billing.settings', userId: null }).lean())?.value?.credit?.defaultDays }), 'credit');
    // The two together: the good one is not kept when the other is refused.
    const r = await api.put(`${V}/billing/customers/${cust.id}/profile`).set(org.auth).send({ creditDays: 31, creditLimit: 12345 });
    expect(r.status).toBe(422);
    expect((await BillingProfile.findOne({ tenantId, customerId: cust.id }).lean()).creditLimit).not.toBe(1234500);
  });

  it('links: create, edit, the distributor’s terms for its dealer, register, invite and move', async () => {
    const [d1, d2] = dealers;
    await matrix('POST link', (d) => api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: d }),
      async () => ({ days: (await TradeLink.findOne({ tenantId, dealerId: d1.id }).lean())?.creditDays }));
    const link = await TradeLink.findOne({ tenantId, dealerId: d1.id }).lean();
    await matrix('PATCH link', (d) => api.patch(`${V}/partners/links/${link._id}`).set(org.auth).send({ creditDays: d }),
      async () => ({ days: (await TradeLink.findOne({ tenantId, _id: link._id }).lean()).creditDays }));
    await matrix('PATCH portal terms', (d) => api.patch(`${V}/portal/trade/dealers/${link._id}`).set(DIST.auth).send({ creditDays: d }),
      async () => ({ days: (await TradeLink.findOne({ tenantId, _id: link._id }).lean()).creditDays }));
    await matrix('POST register dealer', (d) => api.post(`${V}/portal/trade/dealers`).set(DIST.auth).send({ name: `Reg ${++n}`, phone: phone(), creditDays: d }),
      async () => ({ n: await TradePartner.countDocuments({ tenantId }), days: (await TradeLink.findOne({ tenantId }).sort({ createdAt: -1, _id: -1 }).lean())?.creditDays }));
    // A request to a dealer: one waiting request at a time, so a new dealer each time.
    await matrix('POST invite', async (d) => { const asked = await fresh(); return api.post(`${V}/portal/trade/dealer-invites`).set(DIST.auth).send({ phone: asked.phone, creditDays: d }); },
      async () => ({ n: await DealerInvite.countDocuments({ tenantId }), days: (await DealerInvite.findOne({ tenantId }).sort({ createdAt: -1, _id: -1 }).lean())?.creditDays }));
    // Move a dealer (the Super Admin): to one distributor, and then the other, so each good value is a real move.
    const dist2 = await partner(org, 'Review Second Distributor', 'distributor');
    const move = async (d) => {
      const now = await TradeLink.findOne({ tenantId, dealerId: d2.id, active: true }).lean();
      const to = String(now?.distributorId) === String(dist.id) ? dist2.id : dist.id;
      return api.post(`${V}/partners/network/${d2.id}/reassign`).set(org.auth).send({ distributorId: to, reason: 'Review move', creditDays: d });
    };
    await matrix('POST reassign', move, async () => ({ days: (await TradeLink.findOne({ tenantId, dealerId: d2.id, active: true }).lean())?.creditDays }));
  });

  it('purchase orders and a vendor’s quote', async () => {
    await matrix('POST order', (d) => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', creditDays: d, items: [{ name: 'Cable', qty: 1, unitPrice: 100 }] }),
      async () => ({ n: await PurchaseOrder.countDocuments({ tenantId }), days: (await PurchaseOrder.findOne({ tenantId }).sort({ createdAt: -1, _id: -1 }).lean())?.creditDays }));
    const asked = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, askVendor: true, items: [{ productId: cam.id, qty: 5 }] }), 201);
    const line = ok(await api.get(`${V}/portal/vendor/quotes/${asked.quote.id}`).set(VL.auth)).items[0].id;
    await matrix('POST quote answer', (d) => api.post(`${V}/portal/vendor/quotes/${asked.quote.id}/answer`).set(VL.auth).send({ terms: 'credit', creditDays: d, items: [{ lineId: line, available: 5, unitPrice: 900 }] }),
      async () => ({ days: (await VendorQuote.findOne({ tenantId, _id: asked.quote.id }).lean()).creditDays }));
  });

  it('a new link, a registered dealer or a request with no days typed keeps the default of 30', async () => {
    const d = await fresh();
    const made = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d.id }), 201);
    expect(made.creditDays).toBe(30);
    const reg = ok(await api.post(`${V}/portal/trade/dealers`).set(DIST.auth).send({ name: `Default dealer ${++n}`, phone: phone() }), 201);
    expect(reg.link.creditDays).toBe(30);
    const asked = await fresh();
    expect(ok(await api.post(`${V}/portal/trade/dealer-invites`).set(DIST.auth).send({ phone: asked.phone }), 201).creditDays).toBe(30);
    const order = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'advance', items: [{ name: 'Cable', qty: 1, unitPrice: 100 }] }), 201);
    expect(order.creditDays).toBe(0);
  });

  it('a field that is not sent leaves the stored days alone, on every route that edits', async () => {
    const v = await vendorOf(org, 'Review Quiet Vendor', { creditDays: 17 });
    ok(await api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ notes: 'no days sent' }));
    expect((await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditDays).toBe(17);
    const c = await customer(org, 'Review Quiet Customer');
    ok(await api.put(`${V}/billing/customers/${c.id}/profile`).set(org.auth).send({ creditDays: 12, creditLimit: 5000 }));
    ok(await api.put(`${V}/billing/customers/${c.id}/profile`).set(org.auth).send({ creditLimit: 6000 }));
    expect((await BillingProfile.findOne({ tenantId, customerId: c.id }).lean()).creditDays).toBe(12);
  });

  it('the customers sheet and the Old Data sheet: the row says why, the rows that are fine go in, nothing above 30 is stored', async () => {
    const csv = ['Name,Phone,Credit days', `Sheet Zero,${phone()},0`, `Sheet Thirty,${phone()},30`, `Sheet Over,${phone()},31`, `Sheet Big,${phone()},365`,
      `Sheet Minus,${phone()},-1`, `Sheet Fraction,${phone()},30.5`, `Sheet Text,${phone()},Net 45`, `Sheet Blank,${phone()},`].join('\n');
    const p = ok(await api.post(`${V}/billing/import/customers/preview`).set(org.auth).send({ csv }));
    expect(p.rows.map((r) => r.errors.length)).toEqual([0, 0, 1, 1, 1, 1, 1, 0]);
    expect(p.rows[2].errors[0]).toBe(`Credit period (days): ${MAX}`);
    expect(p.rows[3].errors[0]).toBe(`Credit period (days): ${MAX}`);
    for (const i of [4, 5, 6]) expect(p.rows[i].errors[0]).toBe(`Credit period (days): ${SHAPE}`);
    const made = ok(await api.post(`${V}/billing/import/customers/commit`).set(org.auth).send({ csv }));
    expect(made).toMatchObject({ created: 3, invalid: 5 });
    expect(await BillingProfile.countDocuments({ tenantId, creditDays: { $gt: 30 } })).toBe(0);
    // "Update existing": the same sheet with a column that is too long changes nothing on the customer that is there.
    const one = await Customer.findOne({ tenantId, name: 'Sheet Thirty' }).lean();
    const upd = `Name,Phone,Credit days\nSheet Thirty,${one.phone},90`;
    const u = ok(await api.post(`${V}/billing/import/customers/commit`).set(org.auth).send({ csv: upd, update: true }));
    expect(u).toMatchObject({ updated: 0, invalid: 1 });
    expect((await BillingProfile.findOne({ tenantId, customerId: one._id }).lean()).creditDays).toBe(30);

    // Old Data: the same engine, through the upload.
    const sendFile = (buf, name) => api.post(`${V}/files`).set(org.auth).field('purpose', 'olddata.file').field('name', name).attach('file', buf, name);
    const f = ok(await sendFile(sheetFile([['Customer Name', 'Mobile', 'Credit Days'], ['Old Thirty', phone(), 30], ['Old Forty Five', phone(), 45]]), 'c.xlsx'), 201);
    const up = ok(await api.post(`${V}/old-data`).set(org.auth).send({ kind: 'customer', fileIds: [f.id] }), 201);
    const pv = ok(await api.post(`${V}/old-data/${up.id}/files/${f.id}/import/preview`).set(org.auth).send({}));
    expect(pv).toMatchObject({ creates: 1, invalid: 1 });
    expect(pv.rows.find((r) => r.errors.length).errors.join(' ')).toContain(MAX);
    ok(await api.post(`${V}/old-data/${up.id}/files/${f.id}/import/commit`).set(org.auth).send({}));
    expect(await Customer.countDocuments({ tenantId, name: 'Old Forty Five' })).toBe(0);
    expect(await BillingProfile.countDocuments({ tenantId, creditDays: { $gt: 30 } })).toBe(0);
  });

  it('the Mongoose check holds for every credit-days path when the request check is bypassed', async () => {
    const vend = await vendorOf(org, 'Review Bypass Vendor', { creditDays: 5 });
    // A write that skips the request check (a bug elsewhere, a script): it never stores more than 30.
    await expect(Vendor.create({ tenantId, name: 'Bypass', creditDays: 31 })).rejects.toThrow(MAX);
    await expect(Vendor.create({ tenantId, name: 'Bypass', creditDays: 5.5 })).rejects.toThrow(SHAPE);
    await expect(BillingProfile.create({ tenantId, customerId: cust.id, creditDays: 100 })).rejects.toThrow(MAX);
    await expect(TradeLink.create({ tenantId, distributorId: dist.id, dealerId: dealers[2].id, creditDays: 99 })).rejects.toThrow(MAX);
    const v = await Vendor.findOne({ tenantId, _id: vend.id });
    v.creditDays = 31;
    await expect(v.save()).rejects.toThrow(MAX);
    // findOneAndUpdate with runValidators also refuses (the validator must not read `this` as a document there).
    await expect(Vendor.findOneAndUpdate({ tenantId, _id: vend.id }, { $set: { creditDays: 70 } }, { runValidators: true })).rejects.toThrow();
    expect((await Vendor.findOne({ tenantId, _id: vend.id }).lean()).creditDays).toBe(5);
    await Vendor.findOneAndUpdate({ tenantId, _id: vend.id }, { $set: { creditDays: 12 } }, { runValidators: true });
    expect((await Vendor.findOne({ tenantId, _id: vend.id }).lean()).creditDays).toBe(12);
  });
});

describe('review A: roles and another company see the same permissions as before', () => {
  let org, other, tenantId, members, dist, DIST, dealer, DEALER, vendor, VL, link, cust, cam;
  const hit = {
    'POST vendor': (who, d) => api.post(`${V}/billing/vendors`).set(who.auth).send({ name: `Role Vendor ${++seq}`, phone: phone(), creditDays: d }),
    'PATCH vendor': (who, d) => api.patch(`${V}/billing/vendors/${vendor.id}`).set(who.auth).send({ creditDays: d }),
    'PUT profile': (who, d) => api.put(`${V}/billing/customers/${cust.id}/profile`).set(who.auth).send({ creditDays: d }),
    'PUT settings': (who, d) => api.put(`${V}/billing/settings`).set(who.auth).send({ credit: { defaultDays: d } }),
    'POST link': (who, d) => api.post(`${V}/partners/links`).set(who.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: d }),
    'PATCH link': (who, d) => api.patch(`${V}/partners/links/${link.id}`).set(who.auth).send({ creditDays: d }),
    'POST order': (who, d) => api.post(`${V}/procure/orders`).set(who.auth).send({ vendorId: vendor.id, terms: 'credit', creditDays: d, items: [{ name: 'Cable', qty: 1, unitPrice: 100 }] }),
    'PATCH portal terms': (who, d) => api.patch(`${V}/portal/trade/dealers/${link.id}`).set(who.auth).send({ creditDays: d }),
    'POST quote answer': (who, d) => api.post(`${V}/portal/vendor/quotes/${hit.quoteId}/answer`).set(who.auth).send({ terms: 'credit', creditDays: d, items: [{ lineId: hit.lineId, available: 5, unitPrice: 900 }] }),
  };
  const snapshot = async () => JSON.stringify([
    await Vendor.find({ tenantId }).sort({ _id: 1 }).lean(), await BillingProfile.find({ tenantId }).sort({ _id: 1 }).lean(), await TradeLink.find({ tenantId }).sort({ _id: 1 }).lean(),
    await Setting.find({ tenantId, key: 'billing.settings' }).lean(), await PurchaseOrder.find({ tenantId }).sort({ _id: 1 }).lean(), await VendorQuote.find({ tenantId }).sort({ _id: 1 }).lean(),
  ].map((rows) => rows.map(({ updatedAt: _changed, ...r }) => r)));

  beforeAll(async () => {
    org = await newOrg('Review roles');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    other = await newOrg('Review roles other');
    await setOrgPlan(other, 'enterprise');
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Role Camera', sku: 'ROLE-1', price: 2000, gstRate: 0, trackStock: true, openingStock: 100 }), 201);
    cust = await customer(org, 'Role Customer');
    dist = await partner(org, 'Role Distributor', 'distributor');
    dealer = await partner(org, 'Role Dealer', 'dealer');
    DIST = await login(org, `${V}/partners/network/${dist.id}/logins`, 'Person at Role Distributor');
    DEALER = await login(org, `${V}/partners/network/${dealer.id}/logins`, 'Person at Role Dealer');
    vendor = await vendorOf(org, 'Role Vendor', { creditDays: 20 });
    VL = await login(org, `${V}/partners/vendor/${vendor.id}/logins`, 'Person at Role Vendor');
    link = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 20 }), 201);
    const asked = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, askVendor: true, items: [{ productId: cam.id, qty: 5 }] }), 201);
    hit.quoteId = asked.quote.id;
    hit.lineId = ok(await api.get(`${V}/portal/vendor/quotes/${asked.quote.id}`).set(VL.auth)).items[0].id;
    const roles = ok(await api.get(`${V}/roles`).set(org.auth)).roles.map((r) => r.key).filter((k) => k !== 'tenant_admin' && !/partner/i.test(k));
    // A role held to one branch needs one.
    const branch = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Review Branch', code: 'RVB' }), 201);
    members = [];
    for (const key of roles) members.push({ key, ...(await addMember(org, key, { branchId: branch.id })) });
    say(`roles tried: ${roles.join(', ')}`);
  });

  it('a role that may not write a route gets 403 for 30 and for 45; one that may gets 2xx/409 for 30 and 422 for 45; nothing is stored on the refusals', async () => {
    const table = [];
    for (const who of [...members, { key: 'distributor login', ...DIST }, { key: 'dealer login', ...DEALER }, { key: 'vendor login', ...VL }]) {
      for (const [route, send] of Object.entries(hit)) {
        if (typeof send !== 'function') continue;
        const before = await snapshot();
        const r45 = await send(who, 45);
        const after = await snapshot();
        expect(after, `${who.key} ${route} 45: nothing stored`).toBe(before);
        expect(r45.status, `${who.key} ${route} 45`).toBeLessThan(500);
        expect([403, 404, 422], `${who.key} ${route} 45 → ${r45.status}`).toContain(r45.status);
        const r30 = await send(who, 30);
        expect(r30.status, `${who.key} ${route} 30`).toBeLessThan(500);
        // 403 for one is 403 for the other; a 422 for 45 is a route the role may use (30 goes through, or says something other than the days).
        // The link routes check for the Super Admin inside the service, after the request check (as before): a bad number reads 422 to a person who then gets 403 for a good one.
        const late = ['POST link', 'PATCH link'].includes(route);
        if (r45.status === 403) expect(r30.status, `${who.key} ${route}`).toBe(403);
        else if (!late) expect(r30.status, `${who.key} ${route}`).not.toBe(403);
        table.push(`${who.key} ${route}: 30→${r30.status} 45→${r45.status}`);
      }
    }
    // The shape of the matrix that comes out, for the review notes.
    say(table.join('\n'));
    // The partner logins cannot write the company's records, whatever they send.
    for (const who of [DIST, DEALER, VL]) for (const route of ['POST vendor', 'PATCH vendor', 'PUT profile', 'PUT settings', 'POST link', 'PATCH link', 'POST order']) {
      expect((await hit[route](who, 30)).status, `partner login ${route}`).toBe(403);
    }
  });

  it('only the people who may, in the roles the demo has: the Super Admin does all of it', async () => {
    for (const route of ['POST vendor', 'PATCH vendor', 'PUT profile', 'PUT settings', 'POST link', 'PATCH link', 'POST order']) {
      const r = await hit[route](org, 30);
      expect([200, 201], `${route} ${r.status} ${JSON.stringify(r.body)}`).toContain(r.status);
      expect((await hit[route](org, 31)).status).toBe(422);
    }
    expect((await hit['PATCH portal terms'](DIST, 30)).status).toBe(200);
    expect((await hit['PATCH portal terms'](DIST, 31)).status).toBe(422);
    expect((await hit['POST quote answer'](VL, 30)).status).toBe(200);
    expect((await hit['POST quote answer'](VL, 31)).status).toBe(422);
    // A dealer with no credit limit: the terms it was given by the link do not give it credit the company has not approved.
    expect((await hit['PATCH portal terms'](DEALER, 30)).status).toBe(403);
  });

  it('a user of another company cannot reach, or change, this company’s records with a good or a bad number', async () => {
    const before = await snapshot();
    for (const [route, send] of Object.entries(hit)) {
      if (typeof send !== 'function' || route === 'POST vendor' || route === 'PUT settings' || route === 'POST link') continue;
      for (const d of [30, 45]) {
        const r = await send(other, d);
        expect([400, 403, 404, 422], `${route} ${d} → ${r.status} ${JSON.stringify(r.body)}`).toContain(r.status);
        expect(r.status).not.toBe(200);
        expect(r.status).not.toBe(201);
      }
    }
    // A company's own POSTs land in that company only.
    const r = await hit['POST vendor'](other, 30);
    expect(r.status).toBe(201);
    expect(await Vendor.countDocuments({ tenantId, name: r.body.data.name })).toBe(0);
    const s = await hit['PUT settings'](other, 25);
    expect(s.status).toBe(200);
    expect((await Setting.findOne({ tenantId: oid(other.user.tenantId), key: 'billing.settings', userId: null }).lean()).value.credit.defaultDays).toBe(25);
    expect(await snapshot()).toBe(before);
  });
});

describe('review A: the typed due date on old and new invoices', () => {
  let org, tenantId, cust;
  const DATE = '2026-11-10T10:00:00+05:30';
  const mk = (b = {}) => api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, date: DATE, items: [item], ...b });
  const tooLate = (r) => { expect(r.status, JSON.stringify(r.body)).toBe(422); expect(r.body.error.details.fieldErrors.dueDate).toEqual([DUE]); };

  beforeAll(async () => {
    org = await newOrg('Review due');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    cust = await customer(org, 'Review Due Customer');
  });

  it('the edges of a day in India time and date-only values', async () => {
    // Dated just after midnight India time (still the previous day in UTC); the 30th day late in the evening is fine, the 31st day is not.
    ok(await mk({ date: '2026-11-10T00:10:00+05:30', dueDate: '2026-12-10T23:50:00+05:30' }), 201);
    tooLate(await mk({ date: '2026-11-10T00:10:00+05:30', dueDate: '2026-12-11T00:05:00+05:30' }));
    // Dated late in the evening (the same UTC day as the next morning in India): 30 days on, at the start of that day.
    ok(await mk({ date: '2026-11-10T23:50:00+05:30', dueDate: '2026-12-10T00:05:00+05:30' }), 201);
    tooLate(await mk({ date: '2026-11-10T23:50:00+05:30', dueDate: '2026-12-11T00:05:00+05:30' }));
    // The same in UTC and with a zone the other way.
    ok(await mk({ date: '2026-11-10T18:40:00Z', dueDate: '2026-12-11T18:29:00Z' }), 201); // 11 Nov 00:10 IST -> 11 Dec 23:59 IST: the 30th day
    tooLate(await mk({ date: '2026-11-10T18:40:00Z', dueDate: '2026-12-11T18:30:00Z' })); // -> 12 Dec 00:00 IST: the 31st
    // Days only, as some callers send them.
    ok(await mk({ date: '2026-11-10', dueDate: '2026-12-10' }), 201);
    tooLate(await mk({ date: '2026-11-10', dueDate: '2026-12-11' }));
    // A date in the past, the same day, none, null.
    ok(await mk({ dueDate: '2026-10-01T10:00:00+05:30' }), 201);
    ok(await mk({ dueDate: DATE }), 201);
    ok(await mk({}), 201);
    ok(await mk({ dueDate: null }), 201);
    // No invoice date typed: it is dated now, and 30 days from now is fine, 31 is not.
    ok(await mk({ date: undefined, dueDate: iso(Date.now() + 29 * DAY) }), 201);
    tooLate(await mk({ date: undefined, dueDate: iso(Date.now() + 33 * DAY) }));
  });

  it('an old invoice with a long due date: saved, printed, paid, credited, cancelled, issued from a draft', async () => {
    const old = async (days, extra = {}) => {
      const made = ok(await mk({ dueDate: '2026-11-20T10:00:00+05:30', ...extra }), 201);
      await BillingDoc.updateOne({ tenantId, _id: made.id }, { $set: { dueDate: new Date(new Date(DATE).getTime() + days * DAY) } });
      return made.id;
    };
    // Printed.
    const a = await old(90);
    const pdf = await api.get(`${V}/billing/docs/${a}/pdf`).set(org.auth).buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(pdf.status, String(pdf.body).slice(0, 200)).toBe(200);
    expect(String(pdf.headers['content-type'])).toContain('pdf');
    expect(Buffer.from(pdf.body).subarray(0, 5).toString()).toBe('%PDF-');
    ok(await api.get(`${V}/billing/docs/${a}/print-data`).set(org.auth));
    // A credit note against it, for part, and saved.
    const cn = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'credit_note', customerId: cust.id, againstDocId: a, issue: true, date: '2026-11-15T10:00:00+05:30', items: [{ name: 'Return', qty: 1, unitPrice: 300, gstRate: 0 }] }), 201);
    expect(cn.type).toBe('credit_note');
    // Edited for something else, the screen sending every field back: the date and due date as the screen shows them (noon), another note.
    // (Once a credit note is on it, it can no longer be edited at all; that is the rule from before.)
    const blocked = await api.patch(`${V}/billing/docs/${a}`).set(org.auth).send({ notes: 'x' });
    expect(blocked.status).toBe(409);
    // A draft with a long due date typed before the rule: opened, edited for something else, issued.
    const d = await old(75, { saveAs: 'draft' });
    const kept = ok(await api.patch(`${V}/billing/docs/${d}`).set(org.auth).send({ notes: 'draft note', dueDate: iso(new Date(DATE).getTime() + 75 * DAY) }));
    expect(kept.notes).toBe('draft note');
    const issued = ok(await api.patch(`${V}/billing/docs/${d}`).set(org.auth).send({ saveAs: 'final', dueDate: iso(new Date(DATE).getTime() + 75 * DAY + 3 * 36e5) }));
    expect(issued.status).not.toBe('Draft');
    expect((await BillingDoc.findOne({ tenantId, _id: d }).lean()).dueDate.toISOString()).toBe(iso(new Date(DATE).getTime() + 75 * DAY + 3 * 36e5));
    // Part paid, then paid in full, then nothing more to do.
    const p = await old(120);
    body(await api.post(`${V}/payments`).set(org.auth).send({ docId: p, amount: 400, mode: 'Cash' }), 200, 201);
    expect((await BillingDoc.findOne({ tenantId, _id: p }).lean()).status).toBe('Partially Paid');
    body(await api.post(`${V}/payments`).set(org.auth).send({ docId: p, amount: 600, mode: 'Cash' }), 200, 201);
    expect((await BillingDoc.findOne({ tenantId, _id: p }).lean()).status).toBe('Paid');
    // Cancelled.
    const c = await old(200);
    ok(await api.post(`${V}/billing/docs/${c}/status`).set(org.auth).send({ status: 'Cancelled' }));
    // A pro forma typed with a long due date (before the rule), converted to an invoice: the invoice is due by the customer's days, not the old date.
    const pf = await old(60, { type: 'proforma' });
    const conv = body(await api.post(`${V}/billing/docs/${pf}/convert`).set(org.auth).send({ to: 'invoice' }), 200, 201);
    expect(conv.type).toBe('invoice');
    const convDoc = await BillingDoc.findOne({ tenantId, _id: conv.id }).lean();
    expect((new Date(convDoc.dueDate ?? convDoc.date) - new Date(convDoc.date)) / DAY).toBeLessThanOrEqual(30);
  });

  it('a long due date cannot come back in by an edit that moves the invoice date, and a moved date is judged against the new date', async () => {
    const made = ok(await mk({ dueDate: '2026-12-05T10:00:00+05:30' }), 201);
    // Same due date sent back while the date moves earlier (34 days apart now): judged too, so a long gap cannot come back in by moving the date.
    tooLate(await api.patch(`${V}/billing/docs/${made.id}`).set(org.auth).send({ date: '2026-11-01T10:00:00+05:30', dueDate: '2026-12-05T10:00:00+05:30' }));
    // Moved a little (29 days apart): fine.
    ok(await api.patch(`${V}/billing/docs/${made.id}`).set(org.auth).send({ date: '2026-11-06T10:00:00+05:30', dueDate: '2026-12-05T10:00:00+05:30' }));
    // A new due date more than 30 days after the new invoice date: refused.
    tooLate(await api.patch(`${V}/billing/docs/${made.id}`).set(org.auth).send({ date: '2026-11-01T10:00:00+05:30', dueDate: '2026-12-08T10:00:00+05:30' }));
    expect((await BillingDoc.findOne({ tenantId, _id: made.id }).lean()).dueDate.toISOString()).toBe(iso(new Date('2026-12-05T10:00:00+05:30')));
  });

  it('days from the customer’s own terms are cut to 30, whatever a raw profile, the default or a string holds', async () => {
    const odd = [[90, 30], [45.5, 30], ['75', 30], [-5, 0], [null, 0], [Number.POSITIVE_INFINITY, 0]]; // not a usable number: no credit, never more than 30
    for (const [raw, want] of odd) {
      const c = await customer(org, `Raw ${String(raw)} ${++seq}`);
      await rawProfile(tenantId, c.id, raw);
      const days = await creditDaysFor({ tenantId }, oid(c.id), { credit: { defaultDays: 0 } });
      expect(days, `raw ${String(raw)}`).toBe(want);
      const inv = ok(await mk({ customerId: c.id }), 201);
      const gap = inv.dueDate ? Math.round((new Date(inv.dueDate) - new Date(inv.date)) / DAY) : 0;
      expect(gap, `raw ${String(raw)}`).toBe(want);
    }
  });
});

describe('review A: the start-up clean-up on odd data, and what it costs', () => {
  let org, tenantId, other, otherTenant;

  beforeAll(async () => {
    await limitCreditDays(); // whatever the files before left
    org = await newOrg('Review clean');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    other = await newOrg('Review clean other');
    otherTenant = oid(other.user.tenantId);
  });

  it('odd stored values: what is over 30 becomes 30, what is not a number over 30 is left (and never used as more than 30)', async () => {
    const vendors = {};
    for (const [k, v] of Object.entries({ over: 45.5, big: 1e9, inf: Number.POSITIVE_INFINITY, edge: 30, just: 31, neg: -7, nul: null, str: '90', nan: Number.NaN, zero: 0 })) {
      vendors[k] = await vendorOf(org, `Odd ${k}`, { creditDays: 5 });
      await Vendor.collection.updateOne({ _id: oid(vendors[k].id) }, { $set: { creditDays: v } });
    }
    const theirs = await vendorOf(other, 'Odd other', { creditDays: 5 });
    await Vendor.collection.updateOne({ _id: oid(theirs.id) }, { $set: { creditDays: 60 } });
    const run = await limitCreditDays();
    expect(run.vendors).toBe(5); // over, big, inf, just, and the other company's
    const days = async (k) => (await Vendor.findOne({ _id: vendors[k].id }).setOptions({ crossTenant: true }).lean()).creditDays;
    expect([await days('over'), await days('big'), await days('inf'), await days('edge'), await days('just')]).toEqual([30, 30, 30, 30, 30]);
    expect(await days('neg')).toBe(-7);
    expect(await days('nul')).toBeNull();
    expect(await days('str')).toBe('90');
    expect(Number.isNaN(await days('nan'))).toBe(true);
    expect(await days('zero')).toBe(0);
    // A string that the query did not see is still never more than 30 where a due date is worked out from it.
    const v = await vendorOf(org, 'Odd bill vendor', { creditDays: 5 });
    await Vendor.collection.updateOne({ _id: oid(v.id) }, { $set: { creditDays: '90' } });
    const bill = body(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: v.id, date: '2026-11-10T10:00:00+05:30', items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 200, 201);
    const stored = await Purchase.findOne({ tenantId, _id: bill.id }).lean();
    expect(Math.round((new Date(stored.dueDate) - new Date(stored.date)) / DAY)).toBe(30);
    // Their vendor was changed in their company, with their own history row.
    expect(await CreditChange.countDocuments({ tenantId: otherTenant, vendorId: theirs.id }).setOptions({ crossTenant: true })).toBe(1);
    expect(await CreditChange.countDocuments({ tenantId, vendorId: theirs.id }).setOptions({ crossTenant: true })).toBe(0);
  });

  it('a vendor with a portal login is brought to 30 too, and the login is not told (it is not a dealer)', async () => {
    const v = await vendorOf(org, 'Login vendor', { creditDays: 5 });
    const VL = await login(org, `${V}/partners/vendor/${v.id}/logins`, 'Person at Login vendor');
    await Vendor.collection.updateOne({ _id: oid(v.id) }, { $set: { creditDays: 120 } });
    await limitCreditDays();
    expect((await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditDays).toBe(30);
    expect(await Notification.countDocuments({ tenantId, userId: VL.id, type: 'portal.credit' })).toBe(0);
    const h = await CreditChange.findOne({ tenantId, vendorId: v.id }).lean();
    expect(h).toMatchObject({ kind: 'vendor', from: { days: 120 }, to: { days: 30 }, note: 'Credit days are limited to 30 days' });
    expect(h.byId ?? null).toBeNull();
  });

  it('the reads do not grow with the number of rows: 200 vendors, 200 customers and 200 active links', async () => {
    const N = 200;
    const now = new Date();
    await Vendor.collection.insertMany(Array.from({ length: N }, (_, i) => ({ tenantId, name: `Bulk Vendor ${i}`, phone: `9000${String(i).padStart(6, '0')}`, creditDays: 45 + (i % 7), status: 'active', deletedAt: null, createdAt: now, updatedAt: now })));
    const custs = await Customer.collection.insertMany(Array.from({ length: N * 2 }, (_, i) => ({ tenantId, name: `Bulk ${i}`, phone: `9100${String(i).padStart(6, '0')}`, createdAt: now, updatedAt: now, deletedAt: null })));
    const ids = Object.values(custs.insertedIds);
    await BillingProfile.collection.insertMany(ids.slice(0, N).map((id) => ({ tenantId, customerId: id, openingBalance: 0, creditLimit: 0, creditPeriod: 'total', creditDays: 60, createdAt: now, updatedAt: now })));
    const dists = await TradePartner.collection.insertOne({ tenantId, kind: 'distributor', name: 'Bulk Distributor', customerId: ids[N], status: 'active', code: 'BULK-D', createdAt: now, updatedAt: now });
    const dealerDocs = ids.slice(N + 1).map((id, i) => ({ tenantId, kind: 'dealer', name: `Bulk Dealer ${i}`, customerId: id, status: 'active', code: `BULK-${i}`, createdAt: now, updatedAt: now }));
    const dealers = await TradePartner.collection.insertMany(dealerDocs);
    await TradeLink.collection.insertMany(Object.values(dealers.insertedIds).map((id) => ({ tenantId, distributorId: dists.insertedId, dealerId: id, creditDays: 90, creditLimit: 0, blockOverdue: true, active: true, createdAt: now, updatedAt: now })));

    const counts = { reads: 0, writes: 0, byCollection: {} };
    const READ = new Set(['find', 'findOne', 'countDocuments', 'aggregate', 'distinct', 'estimatedDocumentCount']);
    mongoose.set('debug', (collection, method) => {
      const kind = READ.has(method) ? 'reads' : 'writes';
      counts[kind] += 1;
      const c = (counts.byCollection[collection] ||= { reads: 0, writes: 0 });
      c[kind] += 1;
    });
    let run;
    try {
      run = await limitCreditDays();
    } finally {
      mongoose.set('debug', false);
    }
    expect(run).toMatchObject({ vendors: N, customers: N, links: N - 1 });
    say(`clean-up of ${N} vendors + ${N} customers + ${N - 1} active links: ${JSON.stringify(counts)}`);
    // Reading what is over 30 is a handful of queries whatever the count; only the links' notices look at a partner each.
    const vendorReads = counts.byCollection.vendors?.reads || 0;
    const profileReads = counts.byCollection.billingprofiles?.reads || 0;
    expect(vendorReads).toBeLessThanOrEqual(3);
    expect(profileReads).toBeLessThanOrEqual(3);
    // Telling the dealers of the links that were brought down: their logins are looked up together, not one dealer at a time.
    expect(counts.byCollection.tradepartners?.reads || 0).toBeLessThanOrEqual(3);
    expect(counts.byCollection.users?.reads || 0).toBeLessThanOrEqual(3);
    // Nothing is left over 30, and a second run touches nothing.
    expect(await Vendor.countDocuments({ tenantId, creditDays: { $gt: 30 } })).toBe(0);
    counts.reads = 0; counts.writes = 0;
    mongoose.set('debug', (collection, method) => { counts[READ.has(method) ? 'reads' : 'writes'] += 1; });
    try {
      await limitCreditDays();
    } finally {
      mongoose.set('debug', false);
    }
    expect(counts.writes).toBe(0);
    expect(counts.reads).toBeLessThanOrEqual(6);
  });

  it('a dealer’s logins, on an active link, are told once and only by the company: the text has no staff name', async () => {
    const d = await partner(org, 'Told Dealer', 'dealer');
    const di = await partner(org, 'Told Distributor', 'distributor');
    const DL = await login(org, `${V}/partners/network/${d.id}/logins`, 'Person at Told Dealer');
    const DD = await login(org, `${V}/partners/network/${di.id}/logins`, 'Person at Told Distributor');
    const link = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: di.id, dealerId: d.id, creditDays: 30 }), 201);
    await TradeLink.collection.updateOne({ _id: oid(link.id) }, { $set: { creditDays: 75 } });
    await limitCreditDays();
    await limitCreditDays();
    const rows = await Notification.find({ tenantId, userId: { $in: [DL.id, DD.id].map(oid) }, type: 'portal.credit' }).lean();
    expect(rows).toHaveLength(1);
    expect(String(rows[0].userId)).toBe(DL.id);
    const staff = await User.find({ tenantId, tradePartnerId: null }).select('name').lean();
    for (const s of staff) expect(JSON.stringify(rows[0])).not.toContain(s.name);
    // And the partner's own page reads the history entry with the company as the author, no person.
    const hist = ok(await api.get(`${V}/portal/finance/credit`).set(DL.auth));
    expect(JSON.stringify(hist)).not.toContain(org.user.name);
  });

  it('two servers starting at the same moment change and record each row once, and tell each dealer once', async () => {
    const d = await partner(org, 'Twice Dealer', 'dealer');
    const di = await partner(org, 'Twice Distributor', 'distributor');
    const DL = await login(org, `${V}/partners/network/${d.id}/logins`, 'Person at Twice Dealer');
    const link = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: di.id, dealerId: d.id, creditDays: 30 }), 201);
    await TradeLink.collection.updateOne({ _id: oid(link.id) }, { $set: { creditDays: 80 } });
    const vendors = [];
    for (let i = 0; i < 6; i += 1) {
      const v = await vendorOf(org, `Twice vendor ${i}`, { creditDays: 5 });
      await Vendor.collection.updateOne({ _id: oid(v.id) }, { $set: { creditDays: 40 + i } });
      vendors.push(v.id);
    }
    await Setting.collection.updateOne({ tenantId, key: 'billing.settings', userId: null }, { $set: { 'value.credit.defaultDays': 90 } }, { upsert: true });
    const auditsBefore = await AuditLog.countDocuments({ tenantId, action: 'credit.days_limited' });
    const [a, b] = await Promise.all([limitCreditDays(), limitCreditDays()]);
    // Between them every row was changed once.
    expect(a.vendors + b.vendors).toBe(6);
    expect(a.links + b.links).toBe(1);
    expect(a.defaults + b.defaults).toBe(1);
    expect(a.told + b.told).toBe(1);
    expect(await CreditChange.countDocuments({ tenantId, vendorId: { $in: vendors } })).toBe(6);
    expect(await CreditChange.countDocuments({ tenantId, linkId: link.id })).toBe(1);
    expect(await Notification.countDocuments({ tenantId, userId: DL.id, type: 'portal.credit' })).toBe(1);
    // Each server that changed something wrote one audit row, and their rows add up to what was changed.
    const rows = (await AuditLog.find({ tenantId, action: 'credit.days_limited' }).sort({ createdAt: 1 }).lean()).slice(auditsBefore);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows.length).toBeLessThanOrEqual(2);
    expect(rows.map((r) => Number(/(\d+) vendors?/.exec(r.summary)?.[1] || 0)).reduce((x, y) => x + y, 0)).toBe(6);
  });

  it('the audit row of a company that changed exactly one thing says so, and a restored old backup is healed at the next start', async () => {
    await limitCreditDays();
    const before = await AuditLog.countDocuments({ tenantId, action: 'credit.days_limited' });
    await Setting.collection.updateOne({ tenantId, key: 'billing.settings', userId: null }, { $set: { 'value.credit.defaultDays': 200 } }, { upsert: true });
    const run = await limitCreditDays();
    expect(run).toMatchObject({ defaults: 1, vendors: 0 });
    expect(await AuditLog.countDocuments({ tenantId, action: 'credit.days_limited' })).toBe(before + 1);
    const last = await AuditLog.findOne({ tenantId, action: 'credit.days_limited' }).sort({ createdAt: -1 }).lean();
    expect(last.summary).toBe('Credit days were limited to 30 days: the default credit days');
  });
});

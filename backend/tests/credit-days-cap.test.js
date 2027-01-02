import { describe, it, expect, beforeAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { BillingDoc, AuditLog, Notification, Setting, Customer } from '../src/models/index.js';
import { Vendor, BillingProfile, Purchase } from '../src/modules/billing-plus/model.js';
import { TradePartner, TradeLink, DealerInvite, TradeTransfer } from '../src/modules/partners/model.js';
import { PurchaseOrder, VendorQuote } from '../src/modules/procure/models.js';
import { CreditChange } from '../src/modules/finance/model.js';
import { creditDaysFor } from '../src/modules/billing-plus/credit.js';
import { limitCreditDays } from '../src/services/migrations.service.js';

/**
 * The owner's rule: credit days are 30 at most. A number of days is a whole number from 0 to 30 on every route that types, stores or
 * defaults it; the due date typed on a sales invoice is at most 30 days after its date; what was stored above 30 before the rule is
 * brought down at the next start (with its history, one audit row a company and a word to each dealer), and whatever works out a due
 * date from stored days cuts it to 30 as it is used. Invoices, orders, bills and quotes already issued are never rewritten.
 */
useTestApp();
// Each test makes a good many requests (every route is tried with five refused values); a busy machine takes its time.
vi.setConfig({ testTimeout: 180000, hookTimeout: 180000 });

const V = '/api/v1';
const DAY = 864e5;
const MAX = 'Credit days can be 30 at most.';
const SHAPE = 'Credit days must be a whole number from 0 to 30.';
const DUE = 'The due date can be at most 30 days after the invoice date.';
const REASON = 'Credit days are limited to 30 days';
const NOTICE = 'The company now allows at most 30 days to pay. Your credit period is now 30 days.';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const done = (r) => {
  if (r.status >= 300) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let seq = 0;
const phone = () => `9840${String(++seq).padStart(6, '0')}`;
const iso = (ms) => new Date(ms).toISOString();

const accept = async (devInviteLink) => {
  const token = new URL(devInviteLink).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}.${++seq}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  return { id: add.login.id, auth: await accept(add.devInviteLink) };
}
async function vendorLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}.${++seq}@example.com`;
  const add = ok(await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email }), 201);
  return { id: add.login.id, auth: await accept(add.devInviteLink) };
}
const customer = async (org, name) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone: phone(), company: name }), 201);
const partner = async (org, name, kind) => {
  const c = await customer(org, name);
  return { ...ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201), customerId: c.id, phone: c.phone };
};
const product = async (org, body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 0, trackStock: true, openingStock: 1000, ...body }), 201);
const vendorOf = async (org, name, extra = {}) => ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone: phone(), ...extra }), 201);
const item = { name: 'Cap line', qty: 1, unitPrice: 1000, gstRate: 0 };
/** A billing profile stored as an old company has it: days above 30, written past every check. */
const rawProfile = (tenantId, customerId, creditDays, extra = {}) => BillingProfile.collection.insertOne({
  tenantId, customerId: oid(customerId), openingBalance: 0, creditLimit: 0, creditPeriod: 'total', creditDays, createdAt: new Date(), updatedAt: new Date(), ...extra,
});
const settingOf = (tenantId) => Setting.findOne({ tenantId, key: 'billing.settings', userId: null }).lean();

/** What is refused on a route: 31 and more say "30 at most", a minus, a fraction and text say "a whole number"; a 422, never a 500. */
const BAD = [[31, MAX], [1e3, MAX], [-1, SHAPE], [30.5, SHAPE], ['abc', SHAPE]];
async function refuses(send, stored, field = 'creditDays') {
  const before = JSON.stringify(await stored());
  for (const [value, message] of BAD) {
    const r = await send(value);
    expect(r.status, `${JSON.stringify(value)}: ${JSON.stringify(r.body)}`).toBe(422);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
    expect(r.body.error.details.fieldErrors[field], JSON.stringify(value)).toEqual([message]);
  }
  expect(JSON.stringify(await stored()), 'nothing was stored').toBe(before);
}

describe('credit days typed anywhere are 0 to 30', () => {
  let org, tenantId, cust, dist, DIST, dealers, vendor, VL, cam;

  beforeAll(async () => {
    org = await newOrg('Credit cap');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    cam = await product(org, { name: 'Cap Camera', sku: 'CAP-1', price: 2000 });
    cust = await customer(org, 'Cap Customer');
    dist = await partner(org, 'Cap Distributor', 'distributor');
    dealers = [];
    for (let i = 1; i <= 6; i += 1) dealers.push(await partner(org, `Cap Dealer ${i}`, 'dealer'));
    DIST = await tradeLogin(org, dist.id, 'Person at Cap Distributor');
    vendor = await vendorOf(org, 'Cap Vendor', { creditDays: 30 });
    VL = await vendorLogin(org, vendor.id, 'Person at Cap Vendor');
  });

  it('a vendor: 0 and 30 are saved on create and on edit; everything else is refused with the reason and nothing is stored', async () => {
    const make = (creditDays, name) => api.post(`${V}/billing/vendors`).set(org.auth).send({ name, phone: phone(), creditDays });
    expect(ok(await make(0, 'Zero Days Vendor'), 201).creditDays).toBe(0);
    expect(ok(await make(30, 'Thirty Days Vendor'), 201).creditDays).toBe(30);
    await refuses((d) => make(d, 'Refused Vendor'), () => Vendor.countDocuments({ tenantId, name: 'Refused Vendor' }));

    const v = ok(await make(10, 'Edited Vendor'), 201);
    const edit = (creditDays) => api.patch(`${V}/billing/vendors/${v.id}`).set(org.auth).send({ creditDays });
    expect(ok(await edit(0)).creditDays).toBe(0);
    expect(ok(await edit(30)).creditDays).toBe(30);
    expect(ok(await edit('25')).creditDays).toBe(25); // typed as text in a form
    await refuses(edit, async () => (await Vendor.findOne({ tenantId, _id: v.id }).lean()).creditDays);
  });

  it('a customer’s billing terms (credit days on its billing profile)', async () => {
    const put = (creditDays) => api.put(`${V}/billing/customers/${cust.id}/profile`).set(org.auth).send({ creditDays });
    expect(ok(await put(0)).creditDays).toBe(0);
    expect(ok(await put(30)).creditDays).toBe(30);
    await refuses(put, async () => (await BillingProfile.findOne({ tenantId, customerId: cust.id }).lean()).creditDays);
  });

  it('the Billing setting "default credit days"', async () => {
    const put = (defaultDays) => api.put(`${V}/billing/settings`).set(org.auth).send({ credit: { defaultDays } });
    const read = async () => ok(await api.get(`${V}/billing/settings`).set(org.auth)).credit.defaultDays;
    ok(await put(30));
    expect(await read()).toBe(30);
    ok(await put(0));
    expect(await read()).toBe(0);
    // A nested field: the answer names the group it is in.
    await refuses(put, read, 'credit');
  });

  it('a link the Super Admin makes or edits, and the terms a distributor sets for its dealer', async () => {
    const [d1, d2, d3] = dealers;
    const make = (dealerId, creditDays) => api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId, creditDays });
    const zero = ok(await make(d1.id, 0), 201);
    expect(zero.creditDays).toBe(0);
    const thirty = ok(await make(d2.id, 30), 201);
    expect(thirty.creditDays).toBe(30);
    await refuses((d) => make(d3.id, d), () => TradeLink.countDocuments({ tenantId, dealerId: d3.id }));

    const edit = (creditDays) => api.patch(`${V}/partners/links/${thirty.id}`).set(org.auth).send({ creditDays });
    expect(ok(await edit(0)).creditDays).toBe(0);
    expect(ok(await edit(30)).creditDays).toBe(30);
    await refuses(edit, async () => (await TradeLink.findOne({ tenantId, _id: thirty.id }).lean()).creditDays);

    // The distributor's own portal: the terms for its dealer.
    const terms = (creditDays) => api.patch(`${V}/portal/trade/dealers/${thirty.id}`).set(DIST.auth).send({ creditDays });
    expect(ok(await terms(0)).creditDays).toBe(0);
    expect(ok(await terms(30)).creditDays).toBe(30);
    await refuses(terms, async () => (await TradeLink.findOne({ tenantId, _id: thirty.id }).lean()).creditDays);
  });

  it('a dealer a distributor registers or asks to join it, and a dealer the Super Admin moves', async () => {
    const register = (creditDays, name) => api.post(`${V}/portal/trade/dealers`).set(DIST.auth).send({ name, phone: phone(), creditDays });
    expect(ok(await register(30, 'Registered Thirty Dealer'), 201).link.creditDays).toBe(30);
    expect(ok(await register(0, 'Registered Zero Dealer'), 201).link.creditDays).toBe(0);
    await refuses((d) => register(d, 'Refused Dealer'), () => TradePartner.countDocuments({ tenantId, name: 'Refused Dealer' }));

    // A request to a dealer with no distributor: 0 first (withdrawn), then 30.
    const [, , , d4, d5] = dealers;
    const invite = (creditDays) => api.post(`${V}/portal/trade/dealer-invites`).set(DIST.auth).send({ phone: d4.phone, creditDays });
    const zero = ok(await invite(0), 201);
    expect(zero.creditDays).toBe(0);
    ok(await api.post(`${V}/portal/trade/dealer-invites/${zero.id}/withdraw`).set(DIST.auth));
    expect(ok(await invite(30), 201).creditDays).toBe(30);
    await refuses(invite, () => DealerInvite.countDocuments({ tenantId }));

    const move = (creditDays) => api.post(`${V}/partners/network/${d5.id}/reassign`).set(org.auth).send({ distributorId: dist.id, reason: 'Closer to it', creditDays });
    await refuses(move, () => TradeLink.countDocuments({ tenantId, dealerId: d5.id }));
    expect(ok(await move(30)).current).toMatchObject({ creditDays: 30 });
  });

  it('a purchase order, and the quote a vendor gives in its portal', async () => {
    const order = (creditDays) => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', creditDays, items: [{ name: 'Cable', qty: 1, unitPrice: 100 }] });
    expect(ok(await order(0), 201).creditDays).toBe(0);
    expect(ok(await order(30), 201).creditDays).toBe(30);
    await refuses(order, () => PurchaseOrder.countDocuments({ tenantId }));

    const asked = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, askVendor: true, items: [{ productId: cam.id, qty: 5 }] }), 201);
    const q = asked.quote;
    const line = ok(await api.get(`${V}/portal/vendor/quotes/${q.id}`).set(VL.auth)).items[0].id;
    const answer = (creditDays) => api.post(`${V}/portal/vendor/quotes/${q.id}/answer`).set(VL.auth).send({ terms: 'credit', creditDays, items: [{ lineId: line, available: 5, unitPrice: 900 }] });
    expect(ok(await answer(0)).creditDays).toBe(0);
    expect(ok(await answer(30)).creditDays).toBe(30);
    await refuses(answer, async () => (await VendorQuote.findOne({ tenantId, _id: q.id }).lean()).creditDays);
  });

  it('the customers sheet (Import, and Old data): a row with more than 30 days is refused with the reason, the others go in', async () => {
    const csv = 'Name,Phone,Credit days\nCap Import Ok,9840020001,30\nCap Import Zero,9840020002,0\nCap Import Over,9840020003,45\nCap Import Fraction,9840020004,30.5\n';
    const preview = done(await api.post(`${V}/billing/import/customers/preview`).set(org.auth).send({ csv }));
    expect(preview.rows.map((r) => r.errors)).toEqual([
      [], [], ['Credit period (days): Credit days can be 30 at most.'], ['Credit period (days): Credit days must be a whole number from 0 to 30.'],
    ]);
    const made = done(await api.post(`${V}/billing/import/customers/commit`).set(org.auth).send({ csv }));
    expect(made).toMatchObject({ created: 2, invalid: 2 });
    expect(await Customer.countDocuments({ tenantId, name: { $in: ['Cap Import Over', 'Cap Import Fraction'] } })).toBe(0);
    const okRow = await Customer.findOne({ tenantId, name: 'Cap Import Ok' }).lean();
    expect((await BillingProfile.findOne({ tenantId, customerId: okRow._id }).lean()).creditDays).toBe(30);
  });

  it('the API description says 0 to 30 on each of these fields', async () => {
    const { openapi: spec } = await import('../src/config/openapi.js');
    const body = (path, method) => spec.paths[`/api/v1${path}`][method].requestBody.content['application/json'].schema;
    const days = { type: 'integer', minimum: 0, maximum: 30 };
    expect(body('/billing/vendors', 'post').properties.creditDays).toMatchObject(days);
    expect(body('/billing/vendors/{id}', 'patch').properties.creditDays).toMatchObject(days);
    expect(body('/billing/customers/{id}/profile', 'put').properties.creditDays).toMatchObject(days);
    expect(body('/billing/settings', 'put').properties.credit.properties.defaultDays).toMatchObject(days);
    expect(body('/partners/links', 'post').properties.creditDays).toMatchObject(days);
    expect(body('/partners/links/{id}', 'patch').properties.creditDays).toMatchObject(days);
    expect(body('/portal/trade/dealers', 'post').properties.creditDays).toMatchObject(days);
    expect(body('/portal/trade/dealers/{id}', 'patch').properties.creditDays).toMatchObject(days);
    expect(body('/portal/trade/dealer-invites', 'post').properties.creditDays).toMatchObject(days);
    expect(body('/partners/network/{id}/reassign', 'post').properties.creditDays).toMatchObject(days);
    expect(body('/procure/orders', 'post').properties.creditDays).toMatchObject(days);
    expect(body('/portal/vendor/quotes/{id}/answer', 'post').properties.creditDays).toMatchObject(days);
  });

  it('the stored record refuses it too: a new or changed value is checked, an old one left alone is not', async () => {
    await expect(new Vendor({ tenantId, name: 'Guarded', creditDays: 45 }).validate()).rejects.toThrow(MAX);
    await expect(new BillingProfile({ tenantId, customerId: cust.id, creditDays: 30.5 }).validate()).rejects.toThrow(SHAPE);
    await expect(new BillingProfile({ tenantId, customerId: cust.id, creditDays: -1 }).validate()).rejects.toThrow(/creditDays/);
    await expect(new TradeLink({ tenantId, distributorId: dist.id, dealerId: dealers[2].id, creditDays: 31 }).validate()).rejects.toThrow(MAX);
    await expect(new DealerInvite({ tenantId, distributorId: dist.id, dealerId: dealers[2].id, creditDays: 2.5 }).validate()).rejects.toThrow(SHAPE);
    await expect(new PurchaseOrder({ tenantId, vendorId: vendor.id, creditDays: 90 }).validate()).rejects.toThrow(MAX);

    // A vendor stored with 45 before the rule: saved again for something else it is fine; set to another number it must be 0 to 30.
    const legacy = await Vendor.collection.insertOne({ tenantId, name: 'Legacy Vendor', phone: phone(), creditDays: 45, status: 'active', deletedAt: null, createdAt: new Date(), updatedAt: new Date() });
    const v = await Vendor.findOne({ tenantId, _id: legacy.insertedId });
    v.notes = 'Spoke to the accounts team';
    await v.save();
    expect((await Vendor.findOne({ tenantId, _id: legacy.insertedId }).lean()).creditDays).toBe(45);
    v.creditDays = 50;
    await expect(v.save()).rejects.toThrow(MAX);
    v.creditDays = 30;
    await v.save();
    expect((await Vendor.findOne({ tenantId, _id: legacy.insertedId }).lean()).creditDays).toBe(30);
  });
});

describe('the due date typed on a sales invoice is at most 30 days after its date', () => {
  let org, tenantId, cust, vendor;
  // 10 Nov 2026, 10:00 in India.
  const DATE = '2026-11-10T10:00:00+05:30';
  const doc = (body = {}) => api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, date: DATE, items: [item], ...body });
  const tooLate = (r) => {
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.error).toMatchObject({ code: 'VALIDATION_ERROR', message: DUE, details: { fieldErrors: { dueDate: [DUE] } } });
  };
  const stored = (id) => BillingDoc.findOne({ tenantId, _id: id }).lean();

  beforeAll(async () => {
    org = await newOrg('Due dates');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    cust = await customer(org, 'Due Customer');
    vendor = await vendorOf(org, 'Due Vendor');
  });

  it('30 calendar days (India time) is fine, the 31st day is refused, and a date before the invoice is fine', async () => {
    ok(await doc({ dueDate: '2026-12-10T23:30:00+05:30' }), 201); // the 30th day, late in the evening
    ok(await doc({ dueDate: '2026-12-10T00:00:00+05:30' }), 201);
    ok(await doc({ dueDate: DATE }), 201); // the same day
    ok(await doc({ dueDate: '2026-11-05T10:00:00+05:30' }), 201); // before it
    const before = await BillingDoc.countDocuments({ tenantId });
    tooLate(await doc({ dueDate: '2026-12-11T00:10:00+05:30' })); // the 31st day, just past midnight
    tooLate(await doc({ dueDate: '2027-03-01T10:00:00+05:30' }));
    tooLate(await doc({ dueDate: '2026-12-15T10:00:00+05:30', saveAs: 'draft' })); // a draft too
    expect(await BillingDoc.countDocuments({ tenantId })).toBe(before); // nothing was made
  });

  it('a pro forma is held to it as well; a quotation’s "valid until" and a vendor’s purchase bill are not', async () => {
    ok(await doc({ type: 'proforma', dueDate: '2026-12-10T10:00:00+05:30' }), 201);
    tooLate(await doc({ type: 'proforma', dueDate: '2026-12-11T10:00:00+05:30' }));
    ok(await doc({ type: 'quotation', validUntil: '2027-02-10T10:00:00+05:30' }), 201);
    // A bill from a vendor carries the vendor’s own due date, whatever it is.
    const bill = done(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: vendor.id, date: DATE, dueDate: '2027-02-10T10:00:00+05:30', items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }));
    expect((await Purchase.findOne({ tenantId, _id: bill.id }).lean()).dueDate.toISOString()).toBe(iso(new Date('2027-02-10T10:00:00+05:30')));
  });

  it('an edit is checked only when the due date is new or another day', async () => {
    const made = ok(await doc({ dueDate: '2026-11-30T10:00:00+05:30' }), 201);
    const edit = (body) => api.patch(`${V}/billing/docs/${made.id}`).set(org.auth).send(body);
    tooLate(await edit({ dueDate: '2026-12-11T10:00:00+05:30' }));
    expect(iso((await stored(made.id)).dueDate)).toBe(iso(new Date('2026-11-30T10:00:00+05:30')));
    ok(await edit({ dueDate: '2026-12-10T10:00:00+05:30' }));
    // Moving the invoice date: the new due day is judged against the date the invoice now has.
    tooLate(await edit({ date: '2026-11-01T10:00:00+05:30', dueDate: '2026-12-09T10:00:00+05:30' }));
    ok(await edit({ date: '2026-11-15T10:00:00+05:30', dueDate: '2026-12-15T12:00:00+05:30' }));
    // The same due day kept while the invoice date moves earlier (40 days apart) is judged too; the same date sent back again is not.
    tooLate(await edit({ date: '2026-11-05T10:00:00+05:30', dueDate: '2026-12-15T12:00:00+05:30' }));
    ok(await edit({ date: '2026-11-15T12:00:00+05:30', dueDate: '2026-12-15T12:00:00+05:30' }));
    // Taking it off is fine.
    await edit({ dueDate: null }).then((r) => expect(r.status).toBe(200));
    expect((await stored(made.id)).dueDate ?? null).toBeNull();
  });

  it('an invoice made before the rule, with a longer due date, can still be edited, paid, cancelled and opened', async () => {
    const old = async (days) => {
      const made = ok(await doc({ dueDate: '2026-11-20T10:00:00+05:30' }), 201);
      const due = new Date(new Date(DATE).getTime() + days * DAY);
      await BillingDoc.updateOne({ tenantId, _id: made.id }, { $set: { dueDate: due } });
      return { id: made.id, due };
    };
    // Edited: the screen sends the invoice date and the due date back as they were (noon of each day) with what changed.
    const a = await old(60); // due 9 Jan 2027
    const saved = ok(await api.patch(`${V}/billing/docs/${a.id}`).set(org.auth).send({ date: '2026-11-10T12:00:00+05:30', dueDate: '2027-01-09T12:00:00+05:30', notes: 'Customer asked for a copy' }));
    expect(saved.notes).toBe('Customer asked for a copy');
    expect(iso(new Date(saved.dueDate))).toBe(iso(new Date('2027-01-09T12:00:00+05:30'))); // the day it had
    // Another long day is a new due date and is refused; a day inside 30 days is taken.
    tooLate(await api.patch(`${V}/billing/docs/${a.id}`).set(org.auth).send({ dueDate: '2027-01-24T10:00:00+05:30' }));
    ok(await api.patch(`${V}/billing/docs/${a.id}`).set(org.auth).send({ dueDate: '2026-12-05T10:00:00+05:30' }));
    // Paid, cancelled and opened.
    const b = await old(90);
    expect(ok(await api.get(`${V}/billing/docs/${b.id}`).set(org.auth)).dueDate).toBe(iso(b.due));
    done(await api.post(`${V}/payments`).set(org.auth).send({ docId: b.id, amount: 1000, mode: 'Cash' }));
    expect((await stored(b.id)).status).toBe('Paid');
    const c = await old(90);
    ok(await api.post(`${V}/billing/docs/${c.id}/status`).set(org.auth).send({ status: 'Cancelled' }));
    expect((await stored(c.id)).status).toBe('Cancelled');
    expect(iso((await stored(c.id)).dueDate)).toBe(iso(c.due));
  });

  it('the company’s sale to a distributor is held to it, and nothing is made when it is refused', async () => {
    const dist = await partner(org, 'Due Distributor', 'distributor');
    const cable = await product(org, { name: 'Sale Cable', sku: 'SALE-1', price: 300 });
    const send = (dueDate) => api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, dueDate, lines: [{ productId: cable.id, qty: 2 }] });
    const day = (n) => iso(Date.now() + n * DAY);
    const count = async () => ({ sales: await TradeTransfer.countDocuments({ tenantId }), invoices: await BillingDoc.countDocuments({ tenantId }) });
    const before = await count();
    tooLate(await send(day(31)));
    tooLate(await send(day(60)));
    expect(await count()).toEqual(before);
    ok(await send(day(30)), 201);
    ok(await send(day(10)), 201);
    expect((await count()).sales).toBe(before.sales + 2);
  });
});

describe('days stored above 30 before the rule are cut to 30 wherever a due date is worked out from them', () => {
  let org, tenantId, vendor, VL, cam;
  const DATE = '2026-11-10T10:00:00+05:30';
  const days = (d) => (new Date(d.dueDate) - new Date(d.date)) / DAY;

  beforeAll(async () => {
    org = await newOrg('Old terms');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    cam = await product(org, { name: 'Old Camera', sku: 'OLD-1', price: 2000 });
    vendor = await vendorOf(org, 'Old Terms Vendor', { creditDays: 30 });
    VL = await vendorLogin(org, vendor.id, 'Person at Old Terms Vendor');
  });

  it('a customer’s own days, and the company’s default days when it has none', async () => {
    const c1 = await customer(org, 'Old Terms Customer');
    await rawProfile(tenantId, c1.id, 60);
    expect(await creditDaysFor({ tenantId }, oid(c1.id), { credit: { defaultDays: 0 } })).toBe(30);
    const inv = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: c1.id, date: DATE, items: [item] }), 201);
    expect(days(inv)).toBe(30);

    const c2 = await customer(org, 'Default Days Customer'); // none of its own
    expect(await creditDaysFor({ tenantId }, oid(c2.id), { credit: { defaultDays: 90 } })).toBe(30);
    expect(await creditDaysFor({ tenantId }, oid(c2.id), { credit: { defaultDays: 12 } })).toBe(12);
    expect(await creditDaysFor({ tenantId }, oid(c2.id), {})).toBe(0);
    // The default itself stored too large, as an old company has it.
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ credit: { defaultDays: 15 } }));
    await Setting.collection.updateOne({ tenantId, key: 'billing.settings', userId: null }, { $set: { 'value.credit.defaultDays': 90 } });
    const inv2 = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: c2.id, date: DATE, items: [item] }), 201);
    expect(days(inv2)).toBe(30);
    await Setting.collection.updateOne({ tenantId, key: 'billing.settings', userId: null }, { $set: { 'value.credit.defaultDays': 0 } });
  });

  it('a vendor’s days on a bill typed without a due date, and on a purchase order made from it', async () => {
    const v = await vendorOf(org, 'Old Days Vendor');
    await Vendor.collection.updateOne({ _id: oid(v.id) }, { $set: { creditDays: 45 } });
    const bill = done(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: v.id, date: DATE, items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }));
    expect(days(await Purchase.findOne({ tenantId, _id: bill.id }).lean())).toBe(30);
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.id, terms: 'credit', items: [{ name: 'Cable', qty: 1, unitPrice: 100 }] }), 201);
    expect(po.creditDays).toBe(30);
    expect((await PurchaseOrder.findOne({ tenantId, _id: po.id }).lean()).creditDays).toBe(30);
  });

  it('an order made before the rule is still received, billed and cancelled: its bill is due 30 days on, and the order keeps its days', async () => {
    const make = async () => {
      const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: vendor.id, terms: 'credit', creditDays: 30, items: [{ productId: cam.id, qty: 2, unitPrice: 1000 }] }), 201);
      await PurchaseOrder.collection.updateOne({ _id: oid(po.id) }, { $set: { creditDays: 60 } });
      ok(await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(VL.auth));
      return po;
    };
    const receive = (po) => api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ items: [{ lineId: po.items[0].id, qty: 2 }] });
    const po = await make();
    done(await receive(po));
    const billed = done(await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'OLD-1', date: DATE }));
    expect(days(await Purchase.findOne({ tenantId, _id: billed.bill.id }).lean())).toBe(30);
    expect((await PurchaseOrder.findOne({ tenantId, _id: po.id }).lean()).creditDays).toBe(60); // never rewritten

    // A due date typed on the vendor's bill is the vendor's own, and is kept.
    const po2 = await make();
    done(await receive(po2));
    const typed = done(await api.post(`${V}/procure/orders/${po2.id}/bill`).set(org.auth).send({ billNo: 'OLD-2', date: DATE, dueDate: '2027-02-10T10:00:00+05:30' }));
    expect(days(await Purchase.findOne({ tenantId, _id: typed.bill.id }).lean())).toBe(92);

    const po3 = await make();
    done(await api.post(`${V}/procure/orders/${po3.id}/cancel`).set(org.auth));
    expect((await PurchaseOrder.findOne({ tenantId, _id: po3.id }).lean())).toMatchObject({ status: 'cancelled', creditDays: 60 });
  });

  it('a quote made before the rule becomes an order of 30 days at most, and stays as it was', async () => {
    const asked = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendor.id, askVendor: true, items: [{ productId: cam.id, qty: 3 }] }), 201);
    const q = asked.quote;
    const line = ok(await api.get(`${V}/portal/vendor/quotes/${q.id}`).set(VL.auth)).items[0].id;
    ok(await api.post(`${V}/portal/vendor/quotes/${q.id}/answer`).set(VL.auth).send({ terms: 'credit', creditDays: 30, items: [{ lineId: line, available: 3, unitPrice: 900 }] }));
    await VendorQuote.collection.updateOne({ _id: oid(q.id) }, { $set: { creditDays: 45 } });
    const accepted = ok(await api.post(`${V}/procure/quotes/${q.id}/accept`).set(org.auth).send({}));
    expect((await PurchaseOrder.findOne({ tenantId, _id: accepted.orderId }).lean()).creditDays).toBe(30);
    expect((await VendorQuote.findOne({ tenantId, _id: q.id }).lean()).creditDays).toBe(45);
  });

  it('a link with more than 30 days: the distributor’s sale is due 30 days on; a request not yet brought down is accepted as 30', async () => {
    const dist = await partner(org, 'Old Link Distributor', 'distributor');
    const dealer = await partner(org, 'Old Link Dealer', 'dealer');
    const asked = await partner(org, 'Old Request Dealer', 'dealer');
    const [D, R, R2] = [await tradeLogin(org, dist.id, 'Person at Old Link Distributor'), await tradeLogin(org, dealer.id, 'Person at Old Link Dealer'), await tradeLogin(org, asked.id, 'Person at Old Request Dealer')];
    const link = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 30, creditLimit: 100000 }), 201);
    await TradeLink.collection.updateOne({ _id: oid(link.id) }, { $set: { creditDays: 60 } });
    // Stock to the distributor, then its sale to the dealer.
    const stock = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cam.id, qty: 10 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${stock.id}/dispatch`).set(org.auth).send({ courier: 'Courier', docket: 'D-1' }));
    ok(await api.post(`${V}/portal/trade/transfers/${stock.id}/receive`).set(D.auth).send({}));
    const sale = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, date: DATE, lines: [{ productId: cam.id, qty: 1, rate: 2500 }] }), 201);
    expect(days(sale)).toBe(30);
    const told = await Notification.findOne({ tenantId, userId: R.id, type: 'portal.sale' }).lean();
    expect(told.body).toContain('due 10 Dec 2026');
    expect((await TradeTransfer.findOne({ tenantId, _id: sale.id }).lean()).dueDate.toISOString()).toBe(iso(new Date(DATE).getTime() + 30 * DAY));

    // A request the distributor made with more than 30 days, accepted by the dealer before the start-up clean-up ran.
    const inv = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(D.auth).send({ phone: asked.phone, creditDays: 30 }), 201);
    await DealerInvite.collection.updateOne({ _id: oid(inv.id) }, { $set: { creditDays: 60 } });
    ok(await api.post(`${V}/portal/trade/dealer-invites/${inv.id}/decide`).set(R2.auth).send({ accept: true }));
    expect((await TradeLink.findOne({ tenantId, dealerId: asked.id, active: true }).lean()).creditDays).toBe(30);
  });
});

describe('at start, days stored above 30 are brought down to 30, with a history, an audit row and a word to each dealer', () => {
  let org, tenantId, other, otherTenant, quiet, quietTenant;
  const x = {}; // ids, and what must stay as it was
  const reasons = (t) => CreditChange.find({ tenantId: t, note: REASON }).sort({ createdAt: 1 }).lean();
  const audits = (t) => AuditLog.find({ tenantId: t, action: 'credit.days_limited' }).lean();
  const told = (t) => Notification.find({ tenantId: t, body: NOTICE }).lean();
  const everywhere = (q) => q.setOptions({ crossTenant: true });
  const totals = async () => ({
    changes: await everywhere(CreditChange.countDocuments({})),
    audits: await everywhere(AuditLog.countDocuments({ action: 'credit.days_limited' })),
    notices: await everywhere(Notification.countDocuments({ body: NOTICE })),
  });
  const rawDays = async (Model, filter, opts = {}) => (await Model.findOne(filter).setOptions({ crossTenant: true, ...opts }).lean())?.creditDays;

  beforeAll(async () => {
    // Whatever the tests above left over 30 is brought down first, so the counts below are these companies' own.
    await limitCreditDays();

    org = await newOrg('Clean up');
    await setOrgPlan(org, 'enterprise');
    tenantId = oid(org.user.tenantId);
    other = await newOrg('Clean up other');
    otherTenant = oid(other.user.tenantId);
    quiet = await newOrg('Clean up quiet');
    quietTenant = oid(quiet.user.tenantId);
    const cam = await product(org, { name: 'Clean Camera', sku: 'CLEAN-1', price: 2000 });

    // Vendors: 45 (with a limit), 365, 90 (removed since), and one already fine.
    x.vA = await vendorOf(org, 'Clean Vendor A', { creditDays: 30, creditLimit: 20000 });
    x.vB = await vendorOf(org, 'Clean Vendor B', { creditDays: 30 });
    x.vC = await vendorOf(org, 'Clean Vendor C', { creditDays: 30 });
    x.vFine = await vendorOf(org, 'Clean Vendor Fine', { creditDays: 30 });
    ok(await api.delete(`${V}/billing/vendors/${x.vC.id}`).set(org.auth), 204);
    for (const [v, d] of [[x.vA, 45], [x.vB, 365], [x.vC, 90]]) await Vendor.collection.updateOne({ _id: oid(v.id) }, { $set: { creditDays: d } });

    // The network: an active link, an ended link, a waiting request, a declined request.
    x.dist = await partner(org, 'Clean Distributor', 'distributor');
    x.e1 = await partner(org, 'Clean Active Dealer', 'dealer');
    x.e2 = await partner(org, 'Clean Ended Dealer', 'dealer');
    x.e3 = await partner(org, 'Clean Asked Dealer', 'dealer');
    x.e4 = await partner(org, 'Clean Declined Dealer', 'dealer');
    x.D = await tradeLogin(org, x.dist.id, 'Person at Clean Distributor');
    x.R1 = await tradeLogin(org, x.e1.id, 'Person at Clean Active Dealer');
    x.R2 = await tradeLogin(org, x.e2.id, 'Person at Clean Ended Dealer');
    x.R4 = await tradeLogin(org, x.e4.id, 'Person at Clean Declined Dealer');
    x.l1 = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: x.dist.id, dealerId: x.e1.id, creditDays: 30, creditLimit: 50000 }), 201);
    x.l2 = ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: x.dist.id, dealerId: x.e2.id, creditDays: 30, creditLimit: 0 }), 201);
    ok(await api.patch(`${V}/partners/links/${x.l2.id}`).set(org.auth).send({ active: false }));
    x.i3 = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(x.D.auth).send({ phone: x.e3.phone, creditDays: 30 }), 201);
    x.i4 = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(x.D.auth).send({ phone: x.e4.phone, creditDays: 30 }), 201);
    ok(await api.post(`${V}/portal/trade/dealer-invites/${x.i4.id}/decide`).set(x.R4.auth).send({ accept: false, reason: 'No thanks' }));
    for (const [id, d] of [[x.l1.id, 90], [x.l2.id, 45]]) await TradeLink.collection.updateOne({ _id: oid(id) }, { $set: { creditDays: d } });
    await DealerInvite.collection.updateOne({ _id: oid(x.i3.id) }, { $set: { creditDays: 60 } });
    await DealerInvite.collection.updateOne({ _id: oid(x.i4.id) }, { $set: { creditDays: 45 } });

    // Customers: a partner's own terms (75, ₹10,000), a plain customer (365), and the company's default (90).
    x.plain = await customer(org, 'Clean Plain Customer');
    await rawProfile(tenantId, x.e1.customerId, 75, { creditLimit: 1_000_000 });
    await rawProfile(tenantId, x.plain.id, 365);
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ credit: { defaultDays: 15, graceDays: 7 } }));
    await Setting.collection.updateOne({ tenantId, key: 'billing.settings', userId: null }, { $set: { 'value.credit.defaultDays': 90 } });

    // What was issued: an invoice due in 60 days, an order of 60 days, a bill due in 75, the company's sale to the distributor (due in 60), a quote of 45.
    const inv = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: x.plain.id, items: [item] }), 201);
    await BillingDoc.updateOne({ tenantId, _id: inv.id }, { $set: { dueDate: new Date(Date.now() + 60 * DAY) } });
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: x.vFine.id, terms: 'credit', creditDays: 30, items: [{ name: 'Cable', qty: 1, unitPrice: 100 }] }), 201);
    await PurchaseOrder.collection.updateOne({ _id: oid(po.id) }, { $set: { creditDays: 60 } });
    const bill = done(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: x.vFine.id, items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }], dueDate: iso(Date.now() + 75 * DAY) }));
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: x.dist.id, lines: [{ productId: cam.id, qty: 1 }], dueDate: iso(Date.now() + 20 * DAY) }), 201);
    await TradeTransfer.updateOne({ tenantId, _id: sale.id }, { $set: { dueDate: new Date(Date.now() + 60 * DAY) } });
    const VLA = await vendorLogin(org, x.vFine.id, 'Person at Clean Vendor Fine');
    const asked = ok(await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: x.vFine.id, askVendor: true, items: [{ productId: cam.id, qty: 1 }] }), 201);
    const line = ok(await api.get(`${V}/portal/vendor/quotes/${asked.quote.id}`).set(VLA.auth)).items[0].id;
    ok(await api.post(`${V}/portal/vendor/quotes/${asked.quote.id}/answer`).set(VLA.auth).send({ terms: 'credit', creditDays: 30, items: [{ lineId: line, available: 1, unitPrice: 900 }] }));
    await VendorQuote.collection.updateOne({ _id: oid(asked.quote.id) }, { $set: { creditDays: 45 } });
    x.docs = async () => JSON.stringify([
      await BillingDoc.findOne({ tenantId, _id: inv.id }).lean(), await PurchaseOrder.findOne({ tenantId, _id: po.id }).lean(), await Purchase.findOne({ tenantId, _id: bill.id }).lean(),
      await TradeTransfer.findOne({ tenantId, _id: sale.id }).lean(), await BillingDoc.findOne({ tenantId, _id: sale.invoice.id }).lean(), await VendorQuote.findOne({ tenantId, _id: asked.quote.id }).lean(),
    ]);
    x.docsBefore = await x.docs();

    // Another company with one vendor and one customer over 30, for the company it belongs to and the failure below.
    x.ov = await vendorOf(other, 'Other Vendor', { creditDays: 30 });
    await Vendor.collection.updateOne({ _id: oid(x.ov.id) }, { $set: { creditDays: 50 } });
    x.oc = await customer(other, 'Other Customer');
    await rawProfile(otherTenant, x.oc.id, 70);
  });

  it('every vendor, customer, link, request and default over 30 becomes 30, and what was issued is not touched', async () => {
    const run = await limitCreditDays();
    expect(run).toEqual({ companies: 2, vendors: 4, customers: 3, links: 2, invites: 1, defaults: 1, told: 1 });

    expect(await rawDays(Vendor, { tenantId, _id: x.vA.id })).toBe(30);
    expect(await rawDays(Vendor, { tenantId, _id: x.vB.id })).toBe(30);
    expect(await rawDays(Vendor, { tenantId, _id: x.vC.id }, { withDeleted: true })).toBe(30); // removed ones too
    expect(await rawDays(Vendor, { tenantId, _id: x.vFine.id })).toBe(30);
    expect(await rawDays(BillingProfile, { tenantId, customerId: x.e1.customerId })).toBe(30);
    expect(await rawDays(BillingProfile, { tenantId, customerId: x.plain.id })).toBe(30);
    expect(await rawDays(TradeLink, { tenantId, _id: x.l1.id })).toBe(30);
    expect(await rawDays(TradeLink, { tenantId, _id: x.l2.id })).toBe(30);
    expect(await rawDays(DealerInvite, { tenantId, _id: x.i3.id })).toBe(30);
    expect(await rawDays(DealerInvite, { tenantId, _id: x.i4.id })).toBe(45); // a declined request is history
    const settings = await settingOf(tenantId);
    expect(settings.value.credit).toMatchObject({ defaultDays: 30, graceDays: 7 });
    // The links are as they were but for the days: one active, one ended.
    expect(await TradeLink.findOne({ tenantId, _id: x.l1.id }).lean()).toMatchObject({ active: true, creditLimit: 5000000 });
    expect(await TradeLink.findOne({ tenantId, _id: x.l2.id }).lean()).toMatchObject({ active: false });
    expect((await BillingProfile.findOne({ tenantId, customerId: x.e1.customerId }).lean()).creditLimit).toBe(1_000_000);
    // Nothing issued was rewritten: the invoice, the order, the bill, the sale and its invoice, the quote.
    expect(await x.docs()).toBe(x.docsBefore);
    expect(await Vendor.countDocuments({ tenantId, creditDays: { $gt: 30 } }).setOptions({ withDeleted: true })).toBe(0);
  });

  it('each vendor, customer and link changed has a Credit history entry with the reason and no person', async () => {
    const rows = await reasons(tenantId);
    expect(rows).toHaveLength(7);
    const by = (kind) => rows.filter((r) => r.kind === kind);
    for (const r of rows) {
      expect(r).toMatchObject({ why: 'edit', note: REASON, to: { days: 30 } });
      expect(r.byId ?? null).toBeNull();
      expect(r.byName || '').toBe('');
      expect(r.from.limit).toBe(r.to.limit); // only the days changed
    }
    expect(by('vendor').map((r) => [String(r.vendorId), r.from.days, r.from.limit]).sort()).toEqual([
      [x.vA.id, 45, 2_000_000], [x.vB.id, 365, 0], [x.vC.id, 90, 0],
    ].sort());
    expect(by('company').map((r) => [String(r.customerId), r.partnerId ? String(r.partnerId) : null, r.from.days]).sort()).toEqual([
      [x.e1.customerId, x.e1.id, 75], [x.plain.id, null, 365],
    ].sort());
    expect(by('network').map((r) => [String(r.linkId), String(r.partnerId), String(r.providerId), r.from.days]).sort()).toEqual([
      [x.l1.id, x.e1.id, x.dist.id, 90], [x.l2.id, x.e2.id, x.dist.id, 45],
    ].sort());
    // The page that shows the history says the same, with no name beside it.
    const page = ok(await api.get(`${V}/finance/credit-history`).query({ vendorId: x.vA.id }).set(org.auth)).items;
    expect(page[0]).toMatchObject({ kind: 'vendor', why: 'edit', note: REASON, byName: '', auto: true, from: { days: 45 }, to: { days: 30 } });
    // The other company has its own, and never the first company's.
    expect((await reasons(otherTenant)).map((r) => r.kind).sort()).toEqual(['company', 'vendor']);
    expect(await reasons(quietTenant)).toEqual([]);
  });

  it('one audit row a company, and only for a company that changed', async () => {
    const mine = await audits(tenantId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ userName: 'System' });
    expect(mine[0].summary).toBe('Credit days were limited to 30 days: 3 vendors, 2 customers, 2 dealer links, 1 waiting dealer request, the default credit days');
    expect((await audits(otherTenant)).map((a) => a.summary)).toEqual(['Credit days were limited to 30 days: 1 vendor, 1 customer']);
    expect(await audits(quietTenant)).toEqual([]);
  });

  it('the dealer of an active link is told once, in its portal, and no one else', async () => {
    const rows = await told(tenantId);
    expect(rows).toHaveLength(1);
    expect(String(rows[0].userId)).toBe(x.R1.id);
    expect(rows[0]).toMatchObject({ type: 'portal.credit', body: NOTICE, link: '/portal/credit' });
    expect(JSON.stringify(rows[0])).not.toContain(org.user.name);
    // Not the distributor, not the dealer whose link had ended, not the staff; and not the other company's people.
    for (const id of [x.D.id, x.R2.id, x.R4.id, org.user.id, other.user.id, quiet.user.id]) expect(rows.some((r) => String(r.userId) === String(id))).toBe(false);
    expect(await told(otherTenant)).toEqual([]);
  });

  it('a second start changes and writes nothing', async () => {
    const before = await totals();
    expect(await limitCreditDays()).toEqual({ companies: 0, vendors: 0, customers: 0, links: 0, invites: 0, defaults: 0, told: 0 });
    expect(await totals()).toEqual(before);
    expect(await x.docs()).toBe(x.docsBefore);
  });

  it('a company that fails stops nothing: the others are done, and the next start finishes it', async () => {
    await Vendor.collection.updateOne({ _id: oid(x.vA.id) }, { $set: { creditDays: 55 } });
    await Vendor.collection.updateOne({ _id: oid(x.ov.id) }, { $set: { creditDays: 50 } });
    await BillingProfile.collection.updateOne({ tenantId: otherTenant, customerId: oid(x.oc.id) }, { $set: { creditDays: 70 } });
    const real = TradePartner.find.bind(TradePartner);
    const spy = vi.spyOn(TradePartner, 'find').mockImplementation((filter, ...rest) => {
      if (String(filter?.tenantId) === String(otherTenant)) throw new Error('the partners could not be read');
      return real(filter, ...rest);
    });
    try {
      await expect(limitCreditDays()).resolves.toMatchObject({ vendors: 2 });
    } finally {
      spy.mockRestore();
    }
    expect(await rawDays(Vendor, { tenantId, _id: x.vA.id })).toBe(30); // the first company was done
    expect(await rawDays(Vendor, { tenantId: otherTenant, _id: x.ov.id })).toBe(30); // the failing one got as far as it could
    expect(await rawDays(BillingProfile, { tenantId: otherTenant, customerId: x.oc.id })).toBe(70); // and no further
    expect(await limitCreditDays()).toMatchObject({ companies: 1, vendors: 0, customers: 1 }); // the next start finishes it
    expect(await rawDays(BillingProfile, { tenantId: otherTenant, customerId: x.oc.id })).toBe(30);
    expect(await audits(otherTenant)).toHaveLength(3); // one row for each run that changed something
  });
});

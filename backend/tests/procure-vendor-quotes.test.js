import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification } from '../src/models/index.js';
import { PurchaseOrder, PurchaseRequest, VendorQuote } from '../src/modules/procure/models.js';

useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ymd = (days) => new Date(Date.now() + 5.5 * 36e5 + days * 864e5).toISOString().slice(0, 10);

async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  if (acc.status !== 200) throw new Error(`accept ${acc.status} ${JSON.stringify(acc.body)}`);
  return { id: add.body.data.login.id, auth: bearer(acc.body.data.accessToken) };
}

describe('requests for quotation: the vendor quotes in its portal, the company accepts one', () => {
  let org, tenantId, finance, vendorA, vendorB, cam, nvr, a, b;
  const portal = (who, path) => api.get(`${V}/portal/vendor${path}`).set(who.auth);
  const answer = (who, quoteId, body) => api.post(`${V}/portal/vendor/quotes/${quoteId}/answer`).set(who.auth).send(body);

  beforeAll(async () => {
    org = await newOrg('Vendor quotes');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    finance = await addMember(org, 'finance');
    vendorA = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor A', phone: '9840072001', creditDays: 30 })).body.data;
    vendorB = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor B', phone: '9840072002' })).body.data;
    cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    nvr = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Recorder 8ch', price: 6000, purchasePrice: 4000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    a = await portalLogin(org, vendorA.id, 'Person at Vendor A');
    b = await portalLogin(org, vendorB.id, 'Person at Vendor B');
  });

  it('a request the Super Admin raises with a vendor chosen reaches that vendor at once, and only that vendor', async () => {
    const r = await api.post(`${V}/procure/requests`).set(org.auth).send({ vendorId: vendorA.id, askVendor: true, neededBy: ymd(10), items: [{ productId: cam.id, qty: 10 }] });
    expect(r.status).toBe(201);
    expect(r.body.data.status).toBe('approved');
    const quote = r.body.data.quote;
    expect(quote).toMatchObject({ status: 'sent', vendorName: 'Vendor A', told: 1 });

    // In Vendor A's portal: the lines and the needed-by day, never the company's request or who asked.
    const list = (await portal(a, '/quotes')).body.data;
    expect(list.items.map((q) => q.id)).toContain(quote.id);
    const view = (await portal(a, `/quotes/${quote.id}`)).body.data;
    expect(view).toMatchObject({ number: quote.number, status: 'sent', neededBy: ymd(10), items: [{ name: 'Dome Camera', qty: 10 }] });
    for (const k of ['requestId', 'createdByName', 'vendorId', 'decidedByName']) expect(view).not.toHaveProperty(k);
    expect(JSON.stringify(view)).not.toContain(org.user.name);
    expect((await portal(a, '/summary')).body.data.quotesWaiting).toBe(1);
    expect(await Notification.countDocuments({ tenantId, userId: a.id, type: 'portal.quote' })).toBe(1);

    // Vendor B neither sees nor answers it.
    expect((await portal(b, `/quotes/${quote.id}`)).status).toBe(404);
    expect((await portal(b, '/quotes')).body.data.items.map((q) => q.id)).not.toContain(quote.id);
    expect((await answer(b, quote.id, { terms: 'credit', items: [{ lineId: view.items[0].id, available: 1, unitPrice: 900 }] })).status).toBe(404);
    // Portal logins never reach the staff side.
    expect((await api.get(`${V}/procure/quotes`).set(a.auth)).status).toBe(403);

    // Only the Super Admin sends a request straight to a vendor.
    const fin = await api.post(`${V}/procure/requests`).set(finance.auth).send({ vendorId: vendorA.id, askVendor: true, items: [{ productId: cam.id, qty: 1 }] });
    expect(fin.status).toBe(403);
  });

  it('several vendors quote one request; the vendor revises; accepting one makes the order and closes the rest', async () => {
    const pr = (await api.post(`${V}/procure/requests`).set(finance.auth).send({ items: [{ productId: cam.id, qty: 20 }, { productId: nvr.id, qty: 2 }], neededBy: ymd(14) })).body.data;
    expect((await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendorA.id], requestId: pr.id })).status).toBe(409); // not approved yet
    await api.post(`${V}/procure/requests/${pr.id}/decide`).set(org.auth).send({ approve: true });
    const asked = await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendorA.id, vendorB.id], requestId: pr.id, note: 'Original packing only' });
    expect(asked.status).toBe(201);
    expect(asked.body.data).toHaveLength(2);
    const qa = asked.body.data.find((q) => q.vendorId === vendorA.id);
    const qb = asked.body.data.find((q) => q.vendorId === vendorB.id);
    // The same vendor is not asked twice while its quote is open.
    expect((await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendorA.id], requestId: pr.id })).status).toBe(409);

    const [l1, l2] = (await portal(a, `/quotes/${qa.id}`)).body.data.items;
    // Checked: more than asked, a line left out, a quantity without a price, a past valid-until.
    expect((await answer(a, qa.id, { terms: 'credit', items: [{ lineId: l1.id, available: 25, unitPrice: 950 }, { lineId: l2.id, available: 0 }] })).status).toBe(400);
    expect((await answer(a, qa.id, { terms: 'credit', items: [{ lineId: l1.id, available: 20, unitPrice: 950 }] })).status).toBe(400);
    expect((await answer(a, qa.id, { terms: 'credit', items: [{ lineId: l1.id, available: 20 }, { lineId: l2.id, available: 0 }] })).status).toBe(400);
    expect((await answer(a, qa.id, { terms: 'credit', validUntil: ymd(-1), items: [{ lineId: l1.id, available: 20, unitPrice: 950 }, { lineId: l2.id, available: 0 }] })).status).toBe(400);
    expect((await answer(a, qa.id, { terms: 'credit', items: [{ lineId: l1.id, available: 0 }, { lineId: l2.id, available: 0 }] })).status).toBe(400);

    const first = await answer(a, qa.id, { terms: 'credit', creditDays: 45, validUntil: ymd(7), deliveryDays: 5, note: 'Ex stock', items: [{ lineId: l1.id, available: 20, unitPrice: 950, gstRate: 18, warrantyMonths: 24 }, { lineId: l2.id, available: 0, remark: 'Out of stock' }] });
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ status: 'quoted', revision: 1, terms: 'credit', creditDays: 45, totals: { taxable: 1900000, tax: 342000, grandTotal: 2242000 } });
    // Revised before the company decides: the newer price stands.
    const second = await answer(a, qa.id, { terms: 'advance', creditDays: 45, validUntil: ymd(7), deliveryDays: 3, items: [{ lineId: l1.id, available: 18, unitPrice: 900, gstRate: 18 }, { lineId: l2.id, available: 2, unitPrice: 3800, gstRate: 18 }] });
    expect(second.body.data).toMatchObject({ status: 'quoted', revision: 2, terms: 'advance', creditDays: 0 });
    expect(await Notification.countDocuments({ tenantId, userId: org.user.id, type: 'purchase.quote' })).toBe(2);

    // Vendor B cannot supply: a reason is needed.
    expect((await api.post(`${V}/portal/vendor/quotes/${qb.id}/decline`).set(b.auth).send({ reason: 'no' })).status).toBe(422);
    expect((await api.post(`${V}/portal/vendor/quotes/${qb.id}/decline`).set(b.auth).send({ reason: 'Model discontinued' })).body.data.status).toBe('declined');
    expect((await api.post(`${V}/procure/quotes/${qb.id}/accept`).set(org.auth).send({})).status).toBe(409);

    // A third vendor's quote stays open until another is accepted.
    const vendorC = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor C', phone: '9840072003' })).body.data;
    const qc = (await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendorC.id], requestId: pr.id })).body.data[0];
    expect(qc.told).toBe(0); // no portal login: nobody was told, and the reply says so

    // Two accepts at once: one order.
    const both = await Promise.all([1, 2].map(() => api.post(`${V}/procure/quotes/${qa.id}/accept`).set(org.auth).send({ notes: 'Deliver to the main store' })));
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    const accepted = both.find((x) => x.status === 200).body.data;
    expect(accepted).toMatchObject({ status: 'accepted', decidedByName: org.user.name });
    const po = await PurchaseOrder.findOne({ tenantId, _id: accepted.orderId }).lean();
    expect(po).toMatchObject({ terms: 'advance', creditDays: 0, vendorState: 'sent', expectedAt: ymd(3) });
    expect(String(po.quoteId)).toBe(qa.id);
    expect(po.items.map((i) => [i.name, i.qty, i.unitPrice])).toEqual([['Dome Camera', 18, 90000], ['Recorder 8ch', 2, 380000]]);
    expect(po.notes).toContain(qa.number);
    expect(await PurchaseOrder.countDocuments({ tenantId, quoteId: qa.id })).toBe(1);
    expect((await PurchaseRequest.findOne({ tenantId, _id: pr.id }).lean()).status).toBe('ordered');
    expect((await VendorQuote.findOne({ tenantId, _id: qc.id }).lean()).status).toBe('not_chosen');
    expect((await VendorQuote.findOne({ tenantId, _id: qb.id }).lean()).status).toBe('declined');
    // The vendor sees the order its quote became; it can no longer change the quote.
    expect((await portal(a, `/quotes/${qa.id}`)).body.data).toMatchObject({ status: 'accepted', orderNumber: po.number });
    expect((await answer(a, qa.id, { terms: 'credit', items: [{ lineId: l1.id, available: 1, unitPrice: 1 }, { lineId: l2.id, available: 0 }] })).status).toBe(409);
    expect((await portal(a, `/orders/${po._id}`)).body.data.vendorState).toBe('sent');
  });

  it('a direct request is withdrawn or not accepted; an expired quote cannot be accepted', async () => {
    const [q1, q2] = (await api.post(`${V}/procure/quotes`).set(org.auth).send({ vendorIds: [vendorA.id, vendorB.id], items: [{ name: 'Cable roll 90m', qty: 5 }] })).body.data;
    expect(q1.requestId).toBeNull();
    expect((await api.post(`${V}/procure/quotes/${q1.id}/accept`).set(org.auth).send({})).status).toBe(409); // not quoted yet
    expect((await api.post(`${V}/procure/quotes/${q1.id}/close`).set(org.auth).send({ note: 'x' })).status).toBe(422);
    expect((await api.post(`${V}/procure/quotes/${q1.id}/close`).set(org.auth).send({ note: 'Not needed now' })).body.data.status).toBe('cancelled');
    const line = (await portal(a, `/quotes/${q1.id}`)).body.data.items[0];
    expect((await answer(a, q1.id, { terms: 'credit', items: [{ lineId: line.id, available: 5, unitPrice: 2000 }] })).status).toBe(409);

    const l = (await portal(b, `/quotes/${q2.id}`)).body.data.items[0];
    expect((await answer(b, q2.id, { terms: 'on_delivery', validUntil: ymd(2), items: [{ lineId: l.id, available: 5, unitPrice: 2100 }] })).status).toBe(200);
    await VendorQuote.updateOne({ tenantId, _id: q2.id }, { $set: { validUntil: ymd(-1) } });
    const stale = await api.post(`${V}/procure/quotes/${q2.id}/accept`).set(org.auth).send({});
    expect(stale.status).toBe(409);
    expect(stale.body.error.message).toContain('valid until');
    expect((await api.get(`${V}/procure/quotes/${q2.id}`).set(org.auth)).body.data).toMatchObject({ status: 'quoted', expired: true });
    expect((await api.post(`${V}/procure/quotes/${q2.id}/close`).set(org.auth).send({ note: 'Price too high' })).body.data).toMatchObject({ status: 'rejected', decisionNote: 'Price too high' });
    expect((await portal(b, `/quotes/${q2.id}`)).body.data).toMatchObject({ status: 'rejected', decisionNote: 'Price too high' });
  });
});

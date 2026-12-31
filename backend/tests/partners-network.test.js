import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Notification, Product, AuditLog, BusinessEvent } from '../src/models/index.js';
import { eventsSaved } from '../src/jobs/events.js';
import { TradePartner, TradeTransfer, TradePayment, StockBalance, SerialUnit, SerialEvent, RetailSale, WarrantyClaim, WarrantyPolicy } from '../src/modules/partners/model.js';
import { WarrantyCase } from '../src/modules/serviceops/model.js';
import { activateDue } from '../src/modules/partners/warranty.js';
import { tenantStore } from '../src/utils/tenantContext.js';

useTestApp();

const V = '/api/v1';
const DAY = 864e5;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const ahead = (d) => new Date(Date.now() + d * DAY).toISOString();
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

/** Gives a partner of the network a portal login as the Super Admin and signs it in through the invitation. */
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  const token = new URL(add.devInviteLink).searchParams.get('token');
  const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' }));
  return { id: add.login.id, email, auth: bearer(acc.accessToken) };
}

// ------------------------------------------------------------------------------------------------
// Phase 2: credit terms, payments over several bills
// ------------------------------------------------------------------------------------------------
describe('partner network phase 2: credit terms and payments over several bills', () => {
  let org;
  beforeAll(async () => {
    org = await newOrg('Credit terms');
    await setOrgPlan(org, 'enterprise');
  });

  it('a vendor’s credit days fill the due date of its bills', async () => {
    const termed = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor A', creditDays: 20, creditLimit: 50000 }), 201);
    const plain = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor B' }), 201);
    expect(termed).toMatchObject({ creditDays: 20, creditLimit: 5000000 });
    const date = ago(3);
    const bill = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: termed.id, date, items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
    expect(new Date(bill.dueDate).getTime() - new Date(date).getTime()).toBe(20 * DAY);
    // A due date typed in wins; a vendor without credit days gets none.
    const typed = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: termed.id, dueDate: ahead(5), items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
    expect(typed.dueDate.slice(0, 10)).toBe(ahead(5).slice(0, 10));
    const none = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: plain.id, items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
    expect(none.dueDate || null).toBeNull();
  });

  it('a customer’s own overdue rule overrides the organization’s, and clears back to it', async () => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Overdue Buyer', phone: '9840081001' }), 201);
    ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: c.id, date: ago(30), dueDate: ago(5), items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
    const check = async () => ok(await api.get(`${V}/billing/credit-check?customerId=${c.id}&amount=100`).set(org.auth));
    expect(await check()).toMatchObject({ overdueBlock: false, blocked: false, overdue: { n: 1 } });
    ok(await api.put(`${V}/billing/customers/${c.id}/profile`).set(org.auth).send({ blockOverdue: true }));
    expect(ok(await api.get(`${V}/billing/customers/${c.id}/profile`).set(org.auth))).toMatchObject({ blockOverdue: true });
    expect(await check()).toMatchObject({ overdueBlock: true, blocked: true });
    ok(await api.put(`${V}/billing/customers/${c.id}/profile`).set(org.auth).send({ blockOverdue: null }));
    expect(await check()).toMatchObject({ overdueBlock: false });
  });

  it('one receipt is spread over a customer’s invoices, oldest due first or as chosen, the rest on account', async () => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Spread Buyer', phone: '9840081002' }), 201);
    const inv = async (amount, days) => ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: c.id, date: ago(days + 10), dueDate: ago(days), items: [{ name: 'Item', qty: 1, unitPrice: amount, gstRate: 0 }] }), 201);
    const i1 = await inv(1000, 20);
    const i2 = await inv(2000, 10);
    const i3 = await inv(3000, 1);
    const out = ok(await api.post(`${V}/billing/customers/${c.id}/receive`).set(org.auth).send({ amount: 3500, mode: 'UPI', reference: 'UTR-77' }), 201);
    expect(out).toMatchObject({ amount: 350000, onAccount: 0 });
    expect(out.invoices.map((x) => [x.number, x.paid, x.status])).toEqual([[i1.number, 100000, 'Paid'], [i2.number, 200000, 'Paid'], [i3.number, 50000, 'Partially Paid']]);
    const chosen = ok(await api.post(`${V}/billing/customers/${c.id}/receive`).set(org.auth).send({ amount: 3000, docIds: [i3.id] }), 201);
    expect(chosen).toMatchObject({ onAccount: 50000, invoices: [{ id: i3.id, paid: 250000, balance: 0, status: 'Paid' }] });
    const ledger = ok(await api.get(`${V}/billing/ledger/customer/${c.id}`).set(org.auth));
    expect(ledger.closing).toBe(-50000);
    expect(ledger.rows.filter((r) => r.kind === 'payment')).toHaveLength(5);
    expect((await api.post(`${V}/billing/customers/${c.id}/receive`).set(org.auth).send({ amount: 10, docIds: [i1.id] })).status).toBe(400);
  });

  it('one payment is spread over a vendor’s bills the same way', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor C' }), 201);
    const bill = async (amount, days) => ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: v.id, date: ago(days + 5), dueDate: ago(days), items: [{ name: 'Lot', qty: 1, unitPrice: amount, gstRate: 0 }] }), 201);
    const b1 = await bill(1500, 9);
    const b2 = await bill(1500, 2);
    const out = ok(await api.post(`${V}/billing/vendors/${v.id}/pay`).set(org.auth).send({ amount: 2000, mode: 'Bank transfer' }), 201);
    expect(out.bills.map((x) => [x.id, x.paid, x.status])).toEqual([[b1.id, 150000, 'Paid'], [b2.id, 50000, 'Partially Paid']]);
    expect(ok(await api.get(`${V}/billing/ledger/vendor/${v.id}`).set(org.auth)).closing).toBe(100000);
  });
});

// ------------------------------------------------------------------------------------------------
// Phases 3 to 8: the distributor and dealer network
// ------------------------------------------------------------------------------------------------
describe('partner network phases 3 to 8: distributors and dealers', () => {
  let org, tenantId, finance, support, cam, cable, dvr, dist, d1, d2, D, R1, R2, t1, sale1, t3, claim;
  const camS = ['CAM-0001', 'CAM-0002', 'CAM-0003', 'CAM-0004', 'CAM-0005', 'CAM-0006'];
  const stockOf = async (pid, productId) => (await StockBalance.findOne({ tenantId, partnerId: pid, productId }).lean()) || { onHand: 0, reserved: 0, incoming: 0 };
  const unit = (serial) => SerialUnit.findOne({ tenantId, serial }).lean();

  beforeAll(async () => {
    org = await newOrg('Network');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    finance = await addMember(org, 'finance');
    support = await addMember(org, 'support_executive');
    const product = async (body) => ok(await api.post(`${V}/products`).set(org.auth).send({ gstRate: 18, trackStock: true, ...body }), 201);
    cam = await product({ name: 'Camera', sku: 'CAM', price: 2000, openingStock: 30, brand: 'Brand X', category: 'Cameras' });
    cable = await product({ name: 'Cable roll', sku: 'CBL', price: 300, openingStock: 100, brand: 'Brand Z', category: 'Cables' });
    dvr = await product({ name: 'Recorder', sku: 'DVR', price: 4000, openingStock: 10, brand: 'Brand Y', category: 'Recorders' });
    const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
    const [cd, c1, c2] = [await customer('Distributor A', '9840090001'), await customer('Dealer 1', '9840090002'), await customer('Dealer 2', '9840090003')];

    // Only the Super Admin changes the network.
    expect((await api.post(`${V}/partners/network`).set(finance.auth).send({ customerId: cd.id, kind: 'distributor' })).status).toBe(403);
    dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
    d1 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'dealer' }), 201);
    d2 = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c2.id, kind: 'dealer' }), 201);
    expect((await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c1.id, kind: 'distributor' })).status).toBe(409);
    expect((await api.post(`${V}/partners/links`).set(finance.auth).send({ distributorId: dist.id, dealerId: d1.id })).status).toBe(403);
    expect((await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: d1.id, dealerId: d2.id })).status).toBe(400);
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: d1.id, creditDays: 15, creditLimit: 20000, blockOverdue: true }), 201);
    D = await tradeLogin(org, dist.id, 'Person at Distributor A');
    R1 = await tradeLogin(org, d1.id, 'Person at Dealer 1');
    R2 = await tradeLogin(org, d2.id, 'Person at Dealer 2');
  });

  it('the company invoices stock with serial numbers; the distributor receives it, scanning the serials', async () => {
    const sale = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({
      buyerId: dist.id, dueDate: ahead(2),
      lines: [{ productId: cam.id, qty: 6, serials: camS.map((s) => s.toLowerCase()) }, { productId: cable.id, qty: 20, batch: 'LOT-7' }],
    }), 201);
    t1 = sale;
    expect(sale).toMatchObject({ state: 'packed', seller: { id: null }, buyer: { id: dist.id, kind: 'distributor' }, total: 2124000, items: 26 });
    expect(sale.lines[0].serials).toEqual(camS);
    // The company's own invoice, in the same transaction: its books and its stock.
    const inv = await BillingDoc.findOne({ tenantId, _id: sale.invoice.id }).lean();
    expect(inv).toMatchObject({ type: 'invoice', status: 'Unpaid', totals: { grandTotal: 2124000 } });
    expect(String(inv.customerId)).toBe(String((await TradePartner.findOne({ tenantId, _id: dist.id }).lean()).customerId));
    expect(inv.items[0].description).toContain('Serial no: CAM-0001, CAM-0002');
    expect((await Product.findOne({ tenantId, _id: cam.id }).lean()).stock).toBe(24);
    // The same serial cannot go out twice.
    expect((await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, serials: ['CAM-0003'] }] })).status).toBe(409);

    expect((await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(D.auth).send({})).status).toBe(409);
    const sent = ok(await api.post(`${V}/partners/transfers/${sale.id}/dispatch`).set(org.auth).send({ courier: 'City courier', docket: 'DK-1' }));
    expect(sent).toMatchObject({ state: 'dispatched', shipment: { courier: 'City courier', docket: 'DK-1' } });
    expect(await Notification.exists({ tenantId, userId: D.id, type: 'portal.dispatch' })).toBeTruthy();
    const sum = ok(await api.get(`${V}/portal/trade/summary`).set(D.auth));
    expect(sum).toMatchObject({ kind: 'distributor', incoming: 1, stock: { incoming: 26, onHand: 0 }, company: { owed: 2124000 } });

    const wrong = await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(D.auth).send({ serials: [...camS.slice(0, 5), 'CAM-9999'] });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatchObject({ code: 'SERIAL_MISMATCH', details: { missing: ['CAM-0006'], extra: ['CAM-9999'] } });
    expect(ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(D.auth).send({ serials: camS }))).toMatchObject({ state: 'received' });
    expect(await stockOf(dist.id, cam.id)).toMatchObject({ onHand: 6, incoming: 0 });
    const units = ok(await api.get(`${V}/portal/trade/units`).set(D.auth));
    expect(units.total).toBe(6);
    // A distributor has no grace period: the warranty waits for the dealer.
    expect(units.items[0].warranty.state).toBe('not_started');
    expect(await Notification.exists({ tenantId, userId: org.user.id, type: 'partner.received' })).toBeTruthy();
  });

  it('a distributor sells to its own dealer within its stock and the credit terms it gives', async () => {
    const sell = (body, who = D) => api.post(`${V}/portal/trade/sales`).set(who.auth).send(body);
    sale1 = ok(await sell({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 4, rate: 2500, serials: camS.slice(0, 4) }, { productId: cable.id, qty: 5, rate: 400 }] }), 201);
    expect(sale1).toMatchObject({ state: 'packed', seller: { id: dist.id }, buyer: { id: d1.id }, total: 1416000, number: expect.stringMatching(/^S\/\d{4}-\d{2}\/0001$/) });
    expect(new Date(sale1.dueDate) - new Date(sale1.date)).toBe(15 * DAY);
    expect(await stockOf(dist.id, cam.id)).toMatchObject({ onHand: 6, reserved: 4 });
    expect(await Notification.exists({ tenantId, userId: R1.id, type: 'portal.sale' })).toBeTruthy();

    expect((await sell({ buyerId: d2.id, lines: [{ productId: cable.id, qty: 1, rate: 400 }] })).status).toBe(400); // not its dealer
    expect((await sell({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 3, rate: 2500 }] })).body.error.message).toMatch(/only 2 free/);
    expect((await sell({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['CAM-0099'] }] })).body.error.message).toMatch(/not in your stock/);
    expect((await sell({ buyerId: d1.id, lines: [{ productId: cable.id, qty: 1, rate: 400, serials: ['CAM-0005'] }] })).body.error.message).toMatch(/not a unit of Cable roll/);
    expect((await sell({ buyerId: d1.id, lines: [{ productId: cam.id, qty: 1, rate: 2500, serials: ['CAM-0001'] }] })).status).toBe(409); // on sale1 already
    expect((await sell({ buyerId: d1.id, lines: [{ productId: cable.id, qty: 1, rate: 400 }] }, R1)).status).toBe(403); // a dealer does not sell to dealers

    // Over the limit it sets (₹20,000): refused unless it accepts the risk, which is recorded.
    const big = { buyerId: d1.id, lines: [{ productId: cam.id, qty: 2, rate: 4500, serials: camS.slice(4) }] };
    const blocked = await sell(big);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatchObject({ code: 'CREDIT_LIMIT', details: { credit: { overLimit: true, outstanding: 1416000, creditLimit: 2000000 } } });
    const sale2 = ok(await sell({ ...big, overrideCredit: true, overrideReason: 'Known dealer, cheque on Monday' }), 201);
    expect(sale2.creditOverride).toMatchObject({ reason: 'Known dealer, cheque on Monday' });
    expect(await AuditLog.exists({ tenantId, action: 'partner.credit_override' })).toBeTruthy();
    expect(ok(await api.post(`${V}/portal/trade/sales/${sale2.id}/cancel`).set(D.auth))).toMatchObject({ state: 'cancelled' });
    expect(await stockOf(dist.id, cam.id)).toMatchObject({ onHand: 6, reserved: 4 });

    // The dealer's own view of its terms with the distributor.
    const sup = ok(await api.get(`${V}/portal/trade/suppliers`).set(R1.auth));
    expect(sup.items.map((s) => s.id)).toEqual(['company', dist.id]);
    expect(sup.items[1]).toMatchObject({ owed: 1416000, creditLimit: 2000000, creditDays: 15 });
    // The distributor changes its terms; the dealer cannot.
    const dl = ok(await api.get(`${V}/portal/trade/dealers`).set(D.auth));
    expect(dl.items).toHaveLength(1);
    expect(ok(await api.patch(`${V}/portal/trade/dealers/${dl.items[0].id}`).set(D.auth).send({ creditDays: 15, creditLimit: 25000 }))).toMatchObject({ creditLimit: 2500000 });
    expect((await api.patch(`${V}/portal/trade/dealers/${dl.items[0].id}`).set(R1.auth).send({ creditLimit: 99999 })).status).toBe(403);

    ok(await api.post(`${V}/portal/trade/sales/${sale1.id}/dispatch`).set(D.auth).send({ courier: 'Bike', docket: 'B-77' }));
    expect(await stockOf(dist.id, cam.id)).toMatchObject({ onHand: 2, reserved: 0 });
    expect(await stockOf(d1.id, cam.id)).toMatchObject({ incoming: 4 });
    expect(ok(await api.post(`${V}/portal/trade/transfers/${sale1.id}/receive`).set(R1.auth).send({}))).toMatchObject({ state: 'received' });
    expect(await stockOf(d1.id, cam.id)).toMatchObject({ onHand: 4, incoming: 0 });
    // At the dealer the 4-month grace period runs from today (Option A).
    const u = await unit('CAM-0003');
    expect(String(u.ownerId)).toBe(d1.id);
    expect(u.warranty).toMatchObject({ months: 24, graceMonths: 4, startRule: 'sale_or_grace' });
    const months = (new Date(u.warranty.graceEndsAt) - Date.now()) / (30.4 * DAY);
    expect(months).toBeGreaterThan(3.8);
    expect(months).toBeLessThan(4.2);
    expect(await Notification.exists({ tenantId, userId: D.id, type: 'portal.received' })).toBeTruthy();
  });

  it('the dealer’s retail bill starts the warranty at the sale, or at the end of the grace period if that came first', async () => {
    await SerialUnit.updateOne({ tenantId, serial: 'CAM-0004' }, { $set: { 'warranty.graceEndsAt': new Date(ago(10)) } });
    const sale = ok(await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({
      customer: { name: 'Customer A', phone: '9800000011' }, mode: 'UPI',
      lines: [{ productId: cam.id, qty: 2, rate: 3200, serials: ['CAM-0001', 'cam-0004'] }, { productId: cable.id, qty: 1, rate: 500 }],
    }), 201);
    expect(sale).toMatchObject({ number: expect.stringMatching(/^R\//), total: Math.round((640000 + 50000) * 1.18), items: 3 });
    const w = Object.fromEntries(sale.warranties.map((x) => [x.serial, x]));
    expect(w['CAM-0001']).toMatchObject({ state: 'active', startedBy: 'sale' });
    expect(w['CAM-0004']).toMatchObject({ state: 'active', startedBy: 'grace' });
    const u4 = await unit('CAM-0004');
    expect(new Date(u4.warranty.startedAt).getTime()).toBe(new Date(u4.warranty.graceEndsAt).getTime());
    expect(u4).toMatchObject({ status: 'sold', customer: { name: 'Customer A' } });
    expect(await stockOf(d1.id, cam.id)).toMatchObject({ onHand: 2 });
    const cust = ok(await api.get(`${V}/portal/trade/customers`).set(R1.auth));
    expect(cust.items[0]).toMatchObject({ name: 'Customer A', bills: 1 });
    expect((await api.post(`${V}/portal/trade/retail`).set(D.auth).send({ customer: { name: 'X Y' }, lines: [{ productId: cable.id, qty: 1, rate: 1 }] })).status).toBe(403);
    // A unit cannot be sold twice.
    expect((await api.post(`${V}/portal/trade/retail`).set(R1.auth).send({ customer: { name: 'Customer B' }, lines: [{ productId: cam.id, qty: 1, rate: 3200, serials: ['CAM-0001'] }] })).status).toBe(400);
  });

  it('the 6-hourly job starts the warranty of unsold units whose grace period has ended, once', async () => {
    await SerialUnit.updateOne({ tenantId, serial: 'CAM-0002' }, { $set: { 'warranty.graceEndsAt': new Date(ago(1)) } });
    expect(await activateDue({ tenantId })).toEqual({ started: 1 });
    const u = await unit('CAM-0002');
    expect(u.status).toBe('in_stock');
    expect(u.warranty).toMatchObject({ startedBy: 'grace' });
    expect(new Date(u.warranty.endsAt) - new Date(u.warranty.startedAt)).toBeGreaterThan(720 * DAY);
    expect(await SerialEvent.exists({ tenantId, serial: 'CAM-0002', kind: 'warranty_auto' })).toBeTruthy();
    expect(await Notification.findOne({ tenantId, userId: R1.id, type: 'portal.warranty' }).lean()).toMatchObject({ title: 'Warranty started on 1 unit in your stock' });
    expect(await activateDue({ tenantId })).toEqual({ started: 0 });
    // The history cannot be rewritten.
    await expect(SerialEvent.updateOne({ tenantId, serial: 'CAM-0002' }, { $set: { note: 'x' } })).rejects.toThrow();
  });

  it('the distributor records the dealer’s payments; both see the same statement', async () => {
    const pay = (amount) => api.post(`${V}/portal/trade/payments`).set(D.auth).send({ buyerId: d1.id, amount, mode: 'UPI', reference: `UPI-${amount}` });
    expect(ok(await pay(5000), 201)).toMatchObject({ amount: 500000, unallocated: 0, allocations: [{ transferId: sale1.id, amount: 500000 }] });
    expect(ok(await pay(10000), 201)).toMatchObject({ amount: 1000000, unallocated: 84000, allocations: [{ transferId: sale1.id, amount: 916000 }] });
    expect((await api.post(`${V}/portal/trade/payments`).set(R1.auth).send({ buyerId: d1.id, amount: 1 })).status).toBe(403);
    expect(await Notification.exists({ tenantId, userId: R1.id, type: 'portal.payment' })).toBeTruthy();
    const mine = ok(await api.get(`${V}/portal/trade/statement?with=${dist.id}`).set(R1.auth));
    const theirs = ok(await api.get(`${V}/portal/trade/statement?with=${d1.id}`).set(D.auth));
    expect(mine.closing).toBe(-84000);
    expect(theirs.closing).toBe(-84000);
    expect(mine.rows.map((r) => r.kind)).toEqual(['sale', 'payment', 'payment']);
    expect((await api.get(`${V}/portal/trade/statement?with=${d2.id}`).set(R1.auth)).status).toBe(404);
    // With the company: its invoice to the distributor.
    const co = ok(await api.get(`${V}/portal/trade/statement`).set(D.auth));
    expect(co).toMatchObject({ with: { id: 'company' }, closing: 2124000 });
    expect(co.rows[0]).toMatchObject({ kind: 'invoice', ref: t1.invoice.number, debit: 2124000 });
    expect(ok(await api.get(`${V}/portal/trade/payments`).set(R2.auth)).trade).toEqual([]);
  });

  it('returns: to the distributor (its stock and the dealer’s balance) and to the company (a credit note)', async () => {
    const ret = (body) => api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: sale1.id, reason: 'Damaged boxes', ...body });
    expect((await ret({ lines: [{ productId: cam.id, qty: 1 }] })).status).toBe(400); // serials needed
    expect((await ret({ lines: [{ productId: cam.id, qty: 1, serials: ['CAM-0001'] }] })).body.error.message).toMatch(/not in your stock/); // sold
    expect((await ret({ lines: [{ productId: cable.id, qty: 9 }] })).status).toBe(400); // more than bought
    const r = ok(await ret({ lines: [{ productId: cable.id, qty: 2 }] }), 201);
    expect(r).toMatchObject({ state: 'requested', amount: 94400, seller: { id: dist.id } });
    expect((await api.post(`${V}/portal/trade/returns/${r.id}/decide`).set(R1.auth).send({ accept: true })).status).toBe(403);
    expect(ok(await api.get(`${V}/portal/trade/returns?side=to_me`).set(D.auth)).total).toBe(1);
    expect(ok(await api.post(`${V}/portal/trade/returns/${r.id}/decide`).set(D.auth).send({ accept: true }))).toMatchObject({ state: 'accepted' });
    expect(await stockOf(d1.id, cable.id)).toMatchObject({ onHand: 2 }); // 5 in, 1 sold, 2 back
    expect(await stockOf(dist.id, cable.id)).toMatchObject({ onHand: 17 }); // 20 in, 5 out, 2 back
    expect(ok(await api.get(`${V}/portal/trade/statement?with=${dist.id}`).set(R1.auth)).closing).toBe(-84000 - 94400);

    // The Super Admin's warranty rule for a brand: 12 months, 2 months' grace, a fresh period for a replacement.
    expect((await api.put(`${V}/partners/policies`).set(finance.auth).send({ scope: 'brand', value: 'Brand Y', months: 12, graceMonths: 2, startRule: 'sale_or_grace', replacement: 'fresh' })).status).toBe(403);
    ok(await api.put(`${V}/partners/policies`).set(org.auth).send({ scope: 'brand', value: 'Brand Y', months: 12, graceMonths: 2, startRule: 'sale_or_grace', replacement: 'fresh' }));
    expect(await WarrantyPolicy.countDocuments({ tenantId })).toBe(1);

    // The dealer buys straight from the company: its distributor never sees it.
    t3 = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: d1.id, lines: [{ productId: dvr.id, qty: 1, serials: ['DVR-0001'] }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${t3.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t3.id}/receive`).set(R1.auth).send({ serials: ['DVR-0001'] }));
    expect((await unit('DVR-0001')).warranty).toMatchObject({ months: 12, graceMonths: 2, replacement: 'fresh' });
    expect((await api.get(`${V}/portal/trade/transfers/${t3.id}`).set(D.auth)).status).toBe(404);
    expect(ok(await api.get(`${V}/portal/trade/purchases`).set(D.auth)).items.map((x) => x.id)).toEqual([t1.id]);
    expect((await Product.findOne({ tenantId, _id: dvr.id }).lean()).stock).toBe(9);

    const back = ok(await api.post(`${V}/portal/trade/returns`).set(R1.auth).send({ transferId: t3.id, reason: 'Wrong model', lines: [{ productId: dvr.id, qty: 1, serials: ['DVR-0001'] }] }), 201);
    expect(back.seller.id).toBeNull();
    expect(ok(await api.get(`${V}/partners/returns`).set(finance.auth)).items.map((x) => x.id)).toEqual([back.id]);
    expect(ok(await api.post(`${V}/partners/returns/${back.id}/decide`).set(finance.auth).send({ accept: true }))).toMatchObject({ state: 'accepted', hasCreditNote: true });
    const cn = await BillingDoc.findOne({ tenantId, type: 'credit_note', againstDocId: t3.invoice.id }).lean();
    expect(cn).toMatchObject({ totals: { grandTotal: t3.total } });
    expect((await Product.findOne({ tenantId, _id: dvr.id }).lean()).stock).toBe(10);
    expect(await unit('DVR-0001')).toMatchObject({ ownerId: null, status: 'returned' });
    expect(await stockOf(d1.id, dvr.id)).toMatchObject({ onHand: 0 });
    const bills = ok(await api.get(`${V}/portal/trade/bills`).set(R1.auth));
    expect(bills.items.map((b) => b.type).sort()).toEqual(['credit_note', 'invoice']);
  });

  it('warranty claims: the dealer raises, the distributor passes on, the company’s warranty desk repairs or replaces', async () => {
    claim = ok(await api.post(`${V}/portal/trade/claims`).set(R1.auth).send({ serial: 'cam-0001', problem: 'No picture at night' }), 201);
    expect(claim).toMatchObject({ state: 'raised', serial: 'CAM-0001', raisedBy: { id: d1.id }, supplier: { id: dist.id }, with: { id: dist.id }, customer: { name: 'Customer A' } });
    expect((await api.post(`${V}/portal/trade/claims`).set(R1.auth).send({ serial: 'CAM-0001', problem: 'Again please' })).status).toBe(409);
    expect((await api.post(`${V}/portal/trade/claims`).set(R2.auth).send({ serial: 'CAM-0003', problem: 'Not mine at all' })).status).toBe(400);
    expect(await Notification.exists({ tenantId, userId: D.id, type: 'partner.claim' })).toBeTruthy();
    expect(ok(await api.get(`${V}/portal/trade/claims`).set(R2.auth)).total).toBe(0);
    expect(ok(await api.get(`${V}/portal/trade/claims?side=to_me`).set(D.auth)).total).toBe(1);
    expect((await api.post(`${V}/portal/trade/claims/${claim.id}/forward`).set(R1.auth).send({})).status).toBe(403);
    expect(ok(await api.post(`${V}/portal/trade/claims/${claim.id}/forward`).set(D.auth).send({ note: 'Board fault' }))).toMatchObject({ state: 'forwarded', with: { id: null } });
    // The step is recorded for the listeners and handed to them (a customer's service request follows its claim)
    // although a distributor's portal request caused it.
    await eventsSaved();
    const forwarded = { tenantId, name: 'partner.claim_changed', 'payload.claimId': claim.id, 'payload.state': 'forwarded' };
    expect(await BusinessEvent.exists(forwarded)).toBeTruthy();
    for (let i = 0; i < 80 && !(await BusinessEvent.exists({ ...forwarded, status: 'done' })); i++) await new Promise((r) => setTimeout(r, 50));
    expect(await BusinessEvent.findOne(forwarded).lean()).toMatchObject({ status: 'done', handled: ['mypages:claim'] });

    expect(ok(await api.get(`${V}/partners/claims?side=to_me`).set(support.auth)).items.map((c) => c.id)).toEqual([claim.id]);
    const acc = ok(await api.post(`${V}/partners/claims/${claim.id}/accept`).set(support.auth).send({}));
    expect(acc).toMatchObject({ state: 'accepted', case: { no: expect.any(Number) } });
    const wc = await WarrantyCase.findOne({ tenantId, _id: acc.case.id }).lean();
    expect(wc).toMatchObject({ serial: 'CAM-0001', kind: 'Warranty' });
    expect(String(wc.customerId)).toBe(String((await TradePartner.findOne({ tenantId, _id: d1.id }).lean()).customerId));
    expect((await unit('CAM-0001')).status).toBe('with_service');
    // The dealer sees the case number, not the case.
    const seen = ok(await api.get(`${V}/portal/trade/claims`).set(R1.auth)).items[0];
    expect(seen.case).toEqual({ no: acc.case.no, status: 'Received' });

    const old = await unit('CAM-0001');
    const done = ok(await api.post(`${V}/partners/claims/${claim.id}/resolve`).set(support.auth).send({ outcome: 'replaced', replacementSerial: 'cam-0100' }));
    expect(done).toMatchObject({ state: 'resolved', outcome: 'replaced', replacementSerial: 'CAM-0100' });
    const fresh = await unit('CAM-0100');
    expect(fresh).toMatchObject({ status: 'sold', replaces: 'CAM-0001', customer: { name: 'Customer A' } });
    expect(String(fresh.ownerId)).toBe(d1.id);
    // The default policy gives a replacement the rest of the old warranty.
    expect(new Date(fresh.warranty.endsAt).getTime()).toBe(new Date(old.warranty.endsAt).getTime());
    expect(await unit('CAM-0001')).toMatchObject({ status: 'replaced', replacedBy: 'CAM-0100' });
    expect(ok(await api.get(`${V}/portal/trade/serials/CAM-0100`).set(R1.auth))).toMatchObject({ status: 'sold_by_you', warranty: { state: 'active' } });
  });

  it('a serial number’s history: all of it for the company, each partner only its own part', async () => {
    const all = ok(await api.get(`${V}/partners/serials/cam-0001`).set(support.auth));
    expect(all).toMatchObject({ found: true, unit: { status: 'replaced', replacedBy: 'CAM-0100', customer: { name: 'Customer A' } } });
    expect(all.events.map((e) => e.kind)).toEqual(expect.arrayContaining(['sent', 'received', 'sold', 'warranty_started', 'claim', 'replaced', 'claim_closed']));
    expect(all.transfers.map((t) => t.number)).toEqual([t1.number, sale1.number]);
    expect(all).toHaveProperty('inventory');
    expect((await api.get(`${V}/partners/serials/CAM-0001`).set(R1.auth)).status).toBe(403); // the staff route
    const theirs = ok(await api.get(`${V}/portal/trade/serials/CAM-0001`).set(D.auth));
    expect(theirs).toMatchObject({ status: 'passed_on', customer: null, soldAt: null, canClaim: false });
    expect(theirs.events.map((e) => e.kind)).not.toContain('sold');
    expect((await api.get(`${V}/portal/trade/serials/CAM-0001`).set(R2.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/serials/CAM-0005`).set(R1.auth)).status).toBe(404); // still the distributor's
  });

  it('isolation: each partner reaches its own portal pages and records only', async () => {
    // Pages for the other kind of partner, the staff side and the vendor portal are closed.
    for (const [who, path] of [[D, '/portal/trade/retail'], [D, '/portal/trade/customers'], [R1, '/portal/trade/sales'], [R1, '/portal/trade/dealers'], [R1, '/portal/vendor/summary'], [D, '/partners/network'], [R1, '/billing/docs'], [R1, '/customers'], [D, '/products']]) {
      expect((await api.get(`${V}${path}`).set(who.auth)).status, path).toBe(403);
    }
    expect((await api.get(`${V}/portal/trade/summary`).set(org.auth)).status).toBe(403);
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor Z' }), 201);
    const vadd = ok(await api.post(`${V}/partners/vendor/${vendor.id}/logins`).set(org.auth).send({ name: 'Person at Vendor Z', email: `vz.${Date.now()}@example.com` }), 201);
    const vtok = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(vadd.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken;
    expect((await api.get(`${V}/portal/trade/summary`).set(bearer(vtok))).status).toBe(403);

    // Another dealer sees none of this dealer's trade.
    for (const path of [`/portal/trade/transfers/${sale1.id}`, `/portal/trade/transfers/${t3.id}`]) expect((await api.get(`${V}${path}`).set(R2.auth)).status).toBe(404);
    for (const path of ['/portal/trade/purchases', '/portal/trade/units', '/portal/trade/retail', '/portal/trade/bills']) expect(ok(await api.get(`${V}${path}`).set(R2.auth)).total, path).toBe(0);
    expect(ok(await api.get(`${V}/portal/trade/stock`).set(R2.auth)).items).toEqual([]);
    // The dealer does not see the distributor's purchase from the company, nor its invoice.
    expect((await api.get(`${V}/portal/trade/transfers/${t1.id}`).set(R1.auth)).status).toBe(404);
    expect((await api.get(`${V}/portal/trade/bills/${t1.invoice.id}/pdf`).set(R1.auth)).status).toBe(404);
    const pdf = await api.get(`${V}/portal/trade/bills/${t1.invoice.id}/pdf`).set(D.auth).buffer(true);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    // The database guard holds a request to its records whatever the query asks.
    const tp = await TradePartner.findOne({ tenantId, _id: d1.id }).lean();
    const as = (p, fn) => tenantStore.run({ tenantId, partner: p }, fn);
    const dealer = { id: tp._id, kind: 'dealer', vendorId: null, customerId: tp.customerId, userId: R1.id };
    const distributor = { id: new mongoose.Types.ObjectId(dist.id), kind: 'distributor', vendorId: null, customerId: null, userId: D.id };
    await as(dealer, async () => {
      const rows = await TradeTransfer.find({}).lean();
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((t) => String(t.buyerId) === d1.id || String(t.sellerId) === d1.id)).toBe(true);
      expect(await SerialUnit.find({ ownerId: dist.id }).lean()).toEqual([]);
      expect((await StockBalance.updateOne({ partnerId: dist.id, productId: cam.id }, { $inc: { onHand: 100 } })).matchedCount).toBe(0);
      expect((await BillingDoc.find({}).lean()).every((d) => String(d.customerId) === String(tp.customerId))).toBe(true);
      await expect(TradeTransfer.create({ tenantId, key: 'x', number: 'X', sellerId: tp._id, buyerId: d2.id, lines: [{ productId: cable.id, name: 'Cable roll', qty: 1, rate: 1 }] })).rejects.toMatchObject({ status: 403 });
      await expect(TradePayment.create({ tenantId, sellerId: tp._id, buyerId: d2.id, amount: 1 })).rejects.toMatchObject({ status: 403 });
      await expect(WarrantyPolicy.find({})).rejects.toMatchObject({ status: 403 });
      await expect(SerialUnit.insertMany([{ tenantId, serial: 'FAKE-1' }])).rejects.toMatchObject({ status: 403 });
    });
    await as(distributor, async () => {
      await expect(RetailSale.find({})).rejects.toMatchObject({ status: 403 });
      expect(await WarrantyClaim.find({ partnerId: d2.id }).lean()).toEqual([]);
    });
    expect(await StockBalance.findOne({ tenantId, partnerId: dist.id, productId: cam.id }).lean()).toMatchObject({ onHand: 2 });
  });

  it('rules tell partners’ portal logins in their own words: bills due, low stock, grace ending, a claim waiting', async () => {
    const check = async (key) => {
      ok(await api.put(`${V}/rules/${key}`).set(org.auth).send({ on: true }));
      return ok(await api.post(`${V}/rules/${key}/check`).set(org.auth)).result;
    };
    // A distributor's bill to its dealer, already overdue (dated 20 days back on 15 days' credit).
    ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: d1.id, date: ago(20), lines: [{ productId: cable.id, qty: 1, rate: 400 }] }), 201);
    expect((await check('partner_bill_due')).found).toBe(2); // the company's invoice due in 2 days, and that bill
    expect(await Notification.findOne({ tenantId, userId: D.id, type: 'portal.rule' }).lean()).toMatchObject({ title: 'Bills due: 2 to look at', link: '/portal/money' });
    expect((await Notification.findOne({ tenantId, userId: R1.id, type: 'portal.rule' }).lean()).title).toMatch(/^Overdue to Distributor A: ₹472 on S\//);
    expect(await Notification.exists({ tenantId, userId: R2.id, type: 'portal.rule' })).toBeNull();
    expect(await Notification.exists({ tenantId, userId: { $in: [org.user.id, finance.id] }, type: 'mango.rule' })).toBeNull();
    expect((await check('partner_bill_due')).told || 0).toBe(0); // once a week per bill

    ok(await api.patch(`${V}/portal/trade/stock/${cam.id}`).set(R1.auth).send({ lowAt: 5 }));
    expect((await api.patch(`${V}/portal/trade/stock/${dvr.id}`).set(R2.auth).send({ lowAt: 5 })).status).toBe(404);
    expect((await check('partner_low_stock')).found).toBe(1);
    expect(await Notification.findOne({ tenantId, userId: R1.id, type: 'portal.rule', title: 'Low stock: Camera' }).lean()).toMatchObject({ link: '/portal/stock' });
    expect(await Notification.findOne({ tenantId, userId: org.user.id, type: 'mango.rule' }).lean()).toMatchObject({ title: 'Dealer 1 is low on Camera' });

    await SerialUnit.updateOne({ tenantId, serial: 'CAM-0003' }, { $set: { 'warranty.graceEndsAt': new Date(ahead(10)) } });
    expect((await check('warranty_grace_ending')).found).toBe(1);
    expect((await Notification.findOne({ tenantId, userId: R1.id, type: 'portal.rule', link: '/portal/warranty' }).lean()).title).toMatch(/^Warranty starts on 1 unsold unit from /);

    const c2 = ok(await api.post(`${V}/portal/trade/claims`).set(R1.auth).send({ serial: 'CAM-0002', problem: 'Lens is cracked' }), 201);
    await WarrantyClaim.collection.updateOne({ _id: new mongoose.Types.ObjectId(c2.id) }, { $set: { updatedAt: new Date(ago(8)) } });
    expect((await check('claim_delayed')).found).toBe(1);
    expect((await Notification.findOne({ tenantId, userId: D.id, type: 'portal.rule', link: '/portal/warranty?tab=claims' }).lean()).title).toBe(`Claim ${c2.number} from Dealer 1 is waiting`);
  });

  it('the company sees each partner’s figures, logins and links', async () => {
    const list = ok(await api.get(`${V}/partners/network`).set(finance.auth));
    expect(list.canManage).toBe(false);
    const by = Object.fromEntries(list.items.map((x) => [x.id, x]));
    expect(by[dist.id]).toMatchObject({ kind: 'distributor', logins: 1, activeLogins: 1, links: 1, purchased: 2124000, owes: 2124000, stock: { onHand: expect.any(Number) } });
    expect(by[dist.id].sales.n).toBe(2); // the cancelled sale does not count
    expect(by[d1.id]).toMatchObject({ retail: { n: 1 }, openClaims: 1 });
    const one = ok(await api.get(`${V}/partners/network/${d1.id}`).set(finance.auth));
    expect(one.links[0]).toMatchObject({ partner: { id: dist.id, name: 'Distributor A' }, creditLimit: 2500000, credit: { overdueBlock: true } });
    expect(one.logins.map((l) => l.id)).toEqual([R1.id]);
    // Switching a partner off signs its logins out.
    expect((await api.patch(`${V}/partners/network/${d2.id}`).set(finance.auth).send({ status: 'disabled' })).status).toBe(403);
    ok(await api.patch(`${V}/partners/network/${d2.id}`).set(org.auth).send({ status: 'disabled' }));
    expect((await api.get(`${V}/portal/trade/summary`).set(R2.auth)).status).toBe(401);
  });
});

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Payment, Notification } from '../src/models/index.js';
import { Purchase, VendorPayment } from '../src/modules/billing-plus/model.js';
import { TradeTransfer, TradePayment } from '../src/modules/partners/model.js';
import { PaymentCheck, PaymentReference, PaymentCheckSettings } from '../src/modules/payproof/model.js';
import { readReference } from '../src/modules/payproof/refs.js';
import { parseDate, parseAmount, guessColumns, readXlsx } from '../src/modules/payproof/statement.js';
import { razorpay } from '../src/modules/payproof/razorpay.js';
import { buildXlsx } from '../src/modules/backup/xlsx.js';

/**
 * Proof of payment and transaction checks (docs/CHANNEL_NETWORK_PLAN.md, phase B): a reference fits
 * its mode or is flagged, is used once in the company, proof is attached and never reused unnoticed,
 * Razorpay ids are looked up, partners' reports count only once verified, rejecting reverses the
 * money, and a bank statement is matched line by line.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const fire = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
let seq = 0;
const bytes = (tag = '') => Buffer.from(`proof ${tag} ${Date.now()} ${(seq += 1)} ${Math.random()}`);
const accept = async (devInviteLink) => {
  const token = new URL(devInviteLink).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  return { id: add.login.id, auth: await accept(add.devInviteLink) };
}
const staffProof = async (who, buf = bytes()) => ok(await api.post(`${V}/files`).set(who.auth).field('purpose', 'payment.proof').attach('file', buf, { filename: 'proof.png', contentType: 'image/png' }), 201);
const portalProof = async (who, buf = bytes()) => ok(await api.post(`${V}/portal/trade/files`).set(who.auth).attach('file', buf, { filename: 'upi.jpg', contentType: 'image/jpeg' }), 201);
const checkOf = (tenantId, kind, paymentId) => PaymentCheck.findOne({ tenantId, kind, paymentIds: paymentId }).lean();

describe('transaction references: how they are read', () => {
  it('reads labels and spacing, and says when a reference does not fit its mode', () => {
    expect(readReference('UPI', 'UTR: 4123 5678 9012')).toMatchObject({ key: '412356789012', group: 'bank', ok: true });
    expect(readReference('UPI', 'T2612301234567890')).toMatchObject({ ok: false, group: 'bank' });
    expect(readReference('Bank transfer', 'HDFCR52026123456789')).toMatchObject({ ok: true, group: 'bank' });
    expect(readReference('Bank transfer', 'NEFT-1')).toMatchObject({ ok: false });
    expect(readReference('Cheque', 'Chq no. 004512')).toMatchObject({ key: '004512', group: 'cheque', ok: true });
    expect(readReference('Card', 'AUTH 7781')).toMatchObject({ group: 'card', ok: true });
    expect(readReference('Cash', 'receipt book 12')).toMatchObject({ group: null, ok: true });
    expect(readReference('Other', 'pay_AbCdEfGhIjKlMn')).toMatchObject({ key: 'pay_AbCdEfGhIjKlMn', group: 'razorpay', ok: true });
  });

  it('reads statement dates and amounts the way Indian banks print them', () => {
    const day = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    expect(day(parseDate('05/12/2026'))).toBe('2026-12-05');
    expect(day(parseDate('05-12-26'))).toBe('2026-12-05');
    expect(day(parseDate('5 Dec 2026'))).toBe('2026-12-05');
    expect(day(parseDate('05-Dec-2026 10:22'))).toBe('2026-12-05');
    expect(day(parseDate('2026-12-05'))).toBe('2026-12-05');
    expect(day(parseDate('46361'))).toBe('2026-12-05'); // an Excel date
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseAmount('1,23,456.50')).toBe(12345650);
    expect(parseAmount('₹ 500')).toBe(50000);
    expect(parseAmount('500.00 Cr')).toBe(50000);
    expect(parseAmount('(250.00)')).toBe(-25000);
    expect(parseAmount('')).toBeNull();
  });

  it('finds the header row and the columns, and reads an Excel workbook', () => {
    const rows = [['ICICI Bank'], ['Account 0001'], ['S No.', 'Transaction Date', 'Value Date', 'Cheque Number', 'Transaction Remarks', 'Withdrawal Amount (INR )', 'Deposit Amount (INR )', 'Balance (INR )']];
    expect(guessColumns(rows)).toEqual({ headerRow: 2, columns: { date: 1, narration: 4, reference: 3, debit: 5, credit: 6 } });
    const xlsx = buildXlsx([{ name: 'Statement', columns: ['Date', 'Narration', 'Amount', 'Dr/Cr'], rows: [['05/12/2026', 'UPI/412300009999/ACME', 1500.5, 'CR']] }]);
    const read = readXlsx(Buffer.from(xlsx));
    expect(read[0]).toEqual(['Date', 'Narration', 'Amount', 'Dr/Cr']);
    expect(read[1]).toEqual(['05/12/2026', 'UPI/412300009999/ACME', '1500.5', 'CR']);
  });
});

describe('payment checks: proof, references, Razorpay, reports from partners and bank statements', () => {
  let org, tenantId, finance, branchAdmin, acme, beta, inv;
  const invoice = async (customerId, rupees) => ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId, items: [{ name: 'Camera kit', qty: 1, unitPrice: rupees, gstRate: 0 }] }), 201);
  const pay = (body, who = finance) => api.post(`${V}/payments`).set(who.auth).send(body);

  beforeAll(async () => {
    org = await newOrg('Pay checks');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    finance = await addMember(org, 'finance');
    const branch = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201);
    branchAdmin = await addMember(org, 'branch_admin', { branchId: branch.id });
    acme = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Acme Traders', phone: '9840080001' }), 201);
    beta = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Beta Stores', phone: '9840080002' }), 201);
    inv = await invoice(acme.id, 10000);
  });
  afterEach(() => vi.restoreAllMocks());

  it('every receipt gets a check: a wrong format and missing proof are flagged; proof added later; Finance verifies', async () => {
    const p1 = ok(await pay({ docId: inv.id, amount: 500, mode: 'UPI', reference: 'abc123' }), 201);
    const c1 = await checkOf(tenantId, 'receipt', p1._id || p1.id);
    expect(c1).toMatchObject({ state: 'flagged', applied: true, direction: 'in', partyName: 'Acme Traders', amount: 50000 });
    expect(c1.flags.map((f) => f.code).sort()).toEqual(['bad_format', 'no_proof']);

    const list = ok(await api.get(`${V}/payment-checks?tab=flagged`).set(finance.auth));
    expect(list.data.map((x) => x.id)).toContain(String(c1._id));
    expect(list.meta.counts.flagged.n).toBeGreaterThanOrEqual(1);
    // Admin staff (one branch) do not verify payments by default; nor do sales staff.
    expect((await api.get(`${V}/payment-checks`).set(branchAdmin.auth)).status).toBe(403);

    // Proof added afterwards: "Proof missing" goes; the format flag stays.
    const f = await staffProof(finance);
    const after = ok(await api.post(`${V}/payment-checks/${c1._id}/proof`).set(finance.auth).send({ fileIds: [f.id] }));
    expect(after.flags.map((x) => x.code)).toEqual(['bad_format']);
    expect(after.files[0]).toMatchObject({ id: f.id, url: expect.stringContaining('/files/') });

    // A good reference with proof waits for a person, with nothing against it.
    const p2 = ok(await pay({ docId: inv.id, amount: 100, mode: 'UPI', reference: 'UTR 4123 5678 9012', proofFileIds: [(await staffProof(finance)).id] }), 201);
    const c2 = await checkOf(tenantId, 'receipt', p2._id || p2.id);
    expect(c2).toMatchObject({ state: 'waiting', refKey: '412356789012', refGroup: 'bank', flags: [] });
    const v = ok(await api.post(`${V}/payment-checks/${c2._id}/verify`).set(finance.auth).send({ note: 'Seen in the bank app' }));
    expect(v).toMatchObject({ state: 'verified', decidedHow: 'person', decisionNote: 'Seen in the bank app', decidedBy: { id: finance.id } });
    expect((await api.post(`${V}/payment-checks/${c2._id}/verify`).set(finance.auth).send({})).status).toBe(409);
  });

  it('a bank reference is used once in the company: refused again in any spelling, on a vendor payment, and at the same moment', async () => {
    const again = await pay({ docId: inv.id, amount: 10, mode: 'Bank transfer', reference: '4123-5678-9012' });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'REFERENCE_USED', message: expect.stringMatching(/a receipt from Acme Traders, ₹100/) });
    const vendor = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor Ref' }), 201);
    expect((await api.post(`${V}/billing/vendors/${vendor.id}/pay`).set(finance.auth).send({ amount: 100, mode: 'UPI', reference: '412356789012' })).status).toBe(409);
    // The live check in a payment dialog says the same before saving.
    const live = ok(await api.get(`${V}/payment-checks/reference?mode=UPI&reference=4123%205678%209012`).set(finance.auth));
    expect(live).toMatchObject({ ok: true, key: '412356789012', used: { what: expect.stringMatching(/Acme Traders/) } });

    // Five at once with one new reference: exactly one is saved.
    const inv2 = await invoice(beta.id, 5000);
    const tries = await fire(5, () => pay({ docId: inv2.id, amount: 10, mode: 'UPI', reference: '499900001111' }));
    expect(tries.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    expect(await Payment.countDocuments({ tenantId, docId: inv2.id })).toBe(1);
    expect((await BillingDoc.findOne({ tenantId, _id: inv2.id }).lean()).amountPaid).toBe(1000);

    // A cheque number is per payer: the same number from two customers is fine, twice from one is not.
    ok(await pay({ customerId: acme.id, amount: 50, mode: 'Cheque', reference: '004512' }), 201);
    ok(await pay({ customerId: beta.id, amount: 50, mode: 'Cheque', reference: '004512' }), 201);
    expect((await pay({ customerId: acme.id, amount: 50, mode: 'Cheque', reference: 'CHQ 004512' })).status).toBe(409);

    // A receipt deleted as a mistake frees its reference for the corrected entry.
    const wrong = ok(await pay({ customerId: beta.id, amount: 70, mode: 'UPI', reference: '488800002222' }), 201);
    expect((await api.delete(`${V}/payments/${wrong._id || wrong.id}`).set(org.auth)).status).toBe(204);
    expect((await checkOf(tenantId, 'receipt', wrong._id || wrong.id))).toBeNull();
    expect(await PaymentReference.exists({ tenantId, key: '488800002222' })).toBeNull();
    ok(await pay({ customerId: beta.id, amount: 7, mode: 'UPI', reference: '488800002222' }), 201);
  });

  it('the same proof file on a second payment is flagged with the payment that had it', async () => {
    const buf = bytes('same');
    const a = await staffProof(finance, buf);
    const b = await staffProof(finance, buf);
    ok(await pay({ customerId: acme.id, amount: 20, mode: 'UPI', reference: '477700001111', proofFileIds: [a.id] }), 201);
    const second = ok(await pay({ customerId: beta.id, amount: 20, mode: 'UPI', reference: '477700001112', proofFileIds: [b.id] }), 201);
    const c = await checkOf(tenantId, 'receipt', second._id || second.id);
    expect(c.state).toBe('flagged');
    expect(c.flags).toEqual([expect.objectContaining({ code: 'proof_reused', message: expect.stringMatching(/a receipt from Acme Traders, ₹20/) })]);
  });

  it('the Super Admin can make proof required; nobody else changes the rules', async () => {
    expect((await api.put(`${V}/payment-checks/settings`).set(finance.auth).send({ refuseWithoutProof: true })).status).toBe(403);
    expect(ok(await api.put(`${V}/payment-checks/settings`).set(org.auth).send({ refuseWithoutProof: true }))).toMatchObject({ proofFor: 'non_cash', refuseWithoutProof: true });
    const refused = await pay({ customerId: acme.id, amount: 30, mode: 'UPI', reference: '466600001111' });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('PROOF_REQUIRED');
    ok(await pay({ customerId: acme.id, amount: 30, mode: 'Cash' }), 201);
    ok(await api.put(`${V}/payment-checks/settings`).set(org.auth).send({ refuseWithoutProof: false }));
    ok(await pay({ customerId: acme.id, amount: 30, mode: 'UPI', reference: '466600001111' }), 201);
    // Finance reads the rules (the payment dialogs show them).
    expect(ok(await api.get(`${V}/payment-checks/settings`).set(finance.auth))).toMatchObject({ refuseWithoutProof: false, canEdit: false, razorpay: { secretSet: false } });
  });

  it('a Razorpay payment id is looked up with the company’s own keys: captured for the amount verifies itself', async () => {
    const id = (s) => `pay_${s.padEnd(14, 'X')}`;
    const proof = async () => [(await staffProof(finance)).id];
    // No keys: saved, marked "not looked up".
    const p0 = ok(await pay({ customerId: acme.id, amount: 100, mode: 'Other', reference: id('NOKEYS'), proofFileIds: await proof() }), 201);
    expect((await checkOf(tenantId, 'receipt', p0._id || p0.id))).toMatchObject({ state: 'waiting', flags: [expect.objectContaining({ code: 'razorpay_unchecked' })] });

    const fetch = vi.spyOn(razorpay, 'fetchPayment');
    fetch.mockResolvedValueOnce({ error: 'Razorpay refused the keys: check them in Payment checks › Settings' });
    expect((await api.put(`${V}/payment-checks/settings`).set(org.auth).send({ razorpayKeyId: 'rzp_test_ABCDEF123456', razorpaySecret: 'wrong-secret' })).status).toBe(400);
    fetch.mockResolvedValueOnce({ notFound: true });
    const saved = ok(await api.put(`${V}/payment-checks/settings`).set(org.auth).send({ razorpayKeyId: 'rzp_test_ABCDEF123456', razorpaySecret: 'right-secret' }));
    expect(saved).toMatchObject({ razorpay: { keyId: 'rzp_test_ABCDEF123456', secretSet: true }, razorpayTest: 'ok' });
    expect(JSON.stringify(saved)).not.toContain('right-secret');
    const stored = await PaymentCheckSettings.findOne({ tenantId }).lean();
    expect(stored.razorpaySecretEnc).toBeTruthy();
    expect(stored.razorpaySecretEnc).not.toContain('right-secret');
    // A technician collecting on site reads the proof rule, not the key id; the live reference check (it names the other payment) is for office roles.
    const tech = await addMember(org, 'technician');
    expect(ok(await api.get(`${V}/payment-checks/settings`).set(tech.auth))).toMatchObject({ proofFor: 'non_cash', razorpay: { keyId: '', secretSet: true }, canEdit: false });
    expect((await api.get(`${V}/payment-checks/reference?mode=UPI&reference=412356789012`).set(tech.auth)).status).toBe(403);

    fetch.mockResolvedValueOnce({ payment: { id: id('GOOD'), status: 'captured', amount: 25000, currency: 'INR', method: 'upi' } });
    const good = ok(await pay({ customerId: acme.id, amount: 250, mode: 'UPI', reference: id('GOOD'), proofFileIds: await proof() }), 201);
    expect(fetch).toHaveBeenLastCalledWith('rzp_test_ABCDEF123456', 'right-secret', id('GOOD'));
    expect(await checkOf(tenantId, 'receipt', good._id || good.id)).toMatchObject({ state: 'verified', decidedHow: 'razorpay', razorpay: { status: 'captured', amount: 25000 } });

    fetch.mockResolvedValueOnce({ payment: { id: id('LESS'), status: 'captured', amount: 10000, currency: 'INR', method: 'upi' } });
    const less = ok(await pay({ customerId: acme.id, amount: 250, mode: 'UPI', reference: id('LESS'), proofFileIds: await proof() }), 201);
    expect(await checkOf(tenantId, 'receipt', less._id || less.id)).toMatchObject({ state: 'flagged', flags: [expect.objectContaining({ code: 'razorpay_failed', message: expect.stringMatching(/captured ₹100, not ₹250/) })] });

    fetch.mockResolvedValueOnce({ notFound: true });
    const fake = ok(await pay({ customerId: acme.id, amount: 250, mode: 'UPI', reference: id('FAKE'), proofFileIds: await proof() }), 201);
    expect(await checkOf(tenantId, 'receipt', fake._id || fake.id)).toMatchObject({ state: 'flagged', flags: [expect.objectContaining({ code: 'razorpay_failed' })] });
    // The same Razorpay id twice is refused, as any reference.
    expect((await pay({ customerId: beta.id, amount: 250, mode: 'UPI', reference: id('GOOD') })).status).toBe(409);
  });

  it('rejecting reverses the money in one go: the invoice and the vendor bill owe again; the reference stays used unless released', async () => {
    const i = await invoice(beta.id, 2000);
    const p = ok(await pay({ docId: i.id, amount: 2000, mode: 'UPI', reference: '455500001111', proofFileIds: [(await staffProof(finance)).id] }), 201);
    expect((await BillingDoc.findOne({ tenantId, _id: i.id }).lean()).status).toBe('Paid');
    const c = await checkOf(tenantId, 'receipt', p._id || p.id);
    expect((await api.post(`${V}/payment-checks/${c._id}/reject`).set(finance.auth).send({ reason: '' })).status).toBe(422);
    const r = ok(await api.post(`${V}/payment-checks/${c._id}/reject`).set(finance.auth).send({ reason: 'Not in the bank statement' }));
    expect(r).toMatchObject({ state: 'rejected', decisionNote: 'Not in the bank statement', money: [expect.objectContaining({ deleted: true })] });
    expect(await BillingDoc.findOne({ tenantId, _id: i.id }).lean()).toMatchObject({ status: 'Unpaid', amountPaid: 0 });
    expect(await Payment.countDocuments({ tenantId, docId: i.id })).toBe(0);
    // A fake reference stays refused.
    expect((await pay({ docId: i.id, amount: 1, mode: 'UPI', reference: '455500001111' })).status).toBe(409);
    // A mistyped one is released by the person who rejects it.
    const p2 = ok(await pay({ docId: i.id, amount: 100, mode: 'UPI', reference: '455500002222' }), 201);
    const c2 = await checkOf(tenantId, 'receipt', p2._id || p2.id);
    ok(await api.post(`${V}/payment-checks/${c2._id}/reject`).set(finance.auth).send({ reason: 'Typed the wrong UTR', release: true }));
    ok(await pay({ docId: i.id, amount: 100, mode: 'UPI', reference: '455500002222' }), 201);

    // A vendor payment: the bill owes again.
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor Reject' }), 201);
    const bill = ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId: v.id, items: [{ name: 'Lot', qty: 1, unitPrice: 1000, gstRate: 0 }] }), 201);
    const vp = ok(await api.post(`${V}/billing/purchases/${bill.id}/payments`).set(finance.auth).send({ amount: 1000, mode: 'Bank transfer', reference: 'HDFCR52026999000111' }), 201);
    expect((await Purchase.findOne({ tenantId, _id: bill.id }).lean()).status).toBe('Paid');
    const vc = await checkOf(tenantId, 'vendor', vp._id || vp.id);
    expect(vc).toMatchObject({ direction: 'out', partyName: 'Vendor Reject', flags: [expect.objectContaining({ code: 'no_proof' })] });
    ok(await api.post(`${V}/payment-checks/${vc._id}/reject`).set(finance.auth).send({ reason: 'The transfer bounced' }));
    expect(await Purchase.findOne({ tenantId, _id: bill.id }).lean()).toMatchObject({ status: 'Unpaid', amountPaid: 0 });
    expect(await VendorPayment.countDocuments({ tenantId, purchaseId: bill.id })).toBe(0);
  });

  it('a payment against a purchase order gets one check for its rows, which follows the advance onto the bill', async () => {
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor Order' }), 201);
    const po = ok(await api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId: v.id, terms: 'advance', items: [{ name: 'Switch', qty: 2, unitPrice: 1000, gstRate: 0 }] }), 201);
    ok(await api.post(`${V}/procure/orders/${po.id}/pay`).set(org.auth).send({ amount: 2000, mode: 'UPI', reference: '433300001111' }), 201);
    const rows = await VendorPayment.find({ tenantId, orderId: po.id }).lean();
    expect(rows).toHaveLength(1);
    const c = await checkOf(tenantId, 'vendor', rows[0]._id);
    expect(c).toMatchObject({ amount: 200000, partyName: 'Vendor Order', refKey: '433300001111' });
    expect((await api.post(`${V}/procure/orders/${po.id}/pay`).set(org.auth).send({ amount: 1, mode: 'UPI', reference: '433300001111' })).status).toBe(409);
  });

  describe('partners report payments', () => {
    let dist, dealer, other, D, R, O, pDealerCust, sale;

    beforeAll(async () => {
      const customer = async (name, phone) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name }), 201);
      const cd = await customer('Distributor Pay', '9840081001');
      const cr = await customer('Dealer Pay', '9840081002');
      const co = await customer('Dealer Other', '9840081003');
      pDealerCust = cr;
      dist = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cd.id, kind: 'distributor' }), 201);
      dealer = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: cr.id, kind: 'dealer' }), 201);
      other = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: co.id, kind: 'dealer' }), 201);
      ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.id, dealerId: dealer.id, creditDays: 30 }), 201);
      [D, R, O] = [await tradeLogin(org, dist.id, 'Pay Dist person'), await tradeLogin(org, dealer.id, 'Pay Dealer person'), await tradeLogin(org, other.id, 'Other dealer person')];
      // Stock to the distributor, and one sale of it to the dealer.
      const cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Pay cable', sku: 'PAY-CBL', price: 300, gstRate: 0, trackStock: true, openingStock: 50 }), 201);
      const t = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: dist.id, lines: [{ productId: cable.id, qty: 10 }] }), 201);
      ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({ courier: 'Van' }));
      ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(D.auth).send({}));
      sale = ok(await api.post(`${V}/portal/trade/sales`).set(D.auth).send({ buyerId: dealer.id, lines: [{ productId: cable.id, qty: 5, rate: 400 }] }), 201);
      ok(await api.post(`${V}/portal/trade/sales/${sale.id}/dispatch`).set(D.auth).send({ courier: 'Bike' }));
      ok(await api.post(`${V}/portal/trade/transfers/${sale.id}/receive`).set(R.auth).send({}));
    });

    it('a dealer’s report to the company needs proof and counts only once Finance verifies it; then it pays the invoice it named', async () => {
      const ci = await invoice(pDealerCust.id, 3000);
      const body = { to: 'company', amount: 3000, mode: 'UPI', reference: '422200001111', docIds: [ci.id] };
      const noProof = await api.post(`${V}/portal/trade/payment-reports`).set(R.auth).send(body);
      expect(noProof.status).toBe(400);
      expect(noProof.body.error.code).toBe('PROOF_REQUIRED');
      // A file another login uploaded cannot be attached.
      const notMine = await portalProof(D);
      expect((await api.post(`${V}/portal/trade/payment-reports`).set(R.auth).send({ ...body, proofFileIds: [notMine.id] })).status).toBe(400);

      const proof = await portalProof(R);
      const rep = ok(await api.post(`${V}/portal/trade/payment-reports`).set(R.auth).send({ ...body, proofFileIds: [proof.id] }), 201);
      expect(rep).toMatchObject({ kind: 'receipt', applied: false, state: 'waiting', amount: 300000, to: { id: null }, side: 'mine', files: [expect.objectContaining({ id: proof.id })] });
      expect(rep.flags.map((f) => f.code)).toEqual(['reported']);
      expect(await BillingDoc.findOne({ tenantId, _id: ci.id }).lean()).toMatchObject({ status: 'Unpaid', amountPaid: 0 });
      expect(await Notification.exists({ tenantId, userId: finance.id, type: 'payment.report' })).toBeTruthy();
      // The same reference again is refused, without naming the other payment to a partner.
      const dup = await api.post(`${V}/portal/trade/payment-reports`).set(R.auth).send({ ...body, proofFileIds: [(await portalProof(R)).id] });
      expect(dup.status).toBe(409);
      expect(dup.body.error.details).toBeUndefined();
      expect(dup.body.error.message).not.toMatch(/Dealer Pay|₹/);

      const reports = ok(await api.get(`${V}/payment-checks?tab=reports`).set(finance.auth));
      expect(reports.data.map((x) => x.id)).toContain(rep.id);
      const v = ok(await api.post(`${V}/payment-checks/${rep.id}/verify`).set(finance.auth).send({ note: 'In the bank' }));
      expect(v).toMatchObject({ state: 'verified', applied: true, money: [expect.objectContaining({ amount: 300000, against: ci.number })] });
      expect(await BillingDoc.findOne({ tenantId, _id: ci.id }).lean()).toMatchObject({ status: 'Paid', amountPaid: 300000 });
      const mine = ok(await api.get(`${V}/portal/trade/payment-checks`).set(R.auth));
      expect(mine.data.find((x) => x.id === rep.id)).toMatchObject({ state: 'verified', applied: true });
      expect(mine.data.find((x) => x.id === rep.id).recordedBy).toBeUndefined();
    });

    it('a dealer reports a payment to its distributor; only that distributor decides it, and it then pays the sale', async () => {
      const body = { to: dist.id, amount: 1000, mode: 'Cheque', reference: '771122', transferIds: [sale.id] };
      // Not its distributor; a distributor reports to the company only.
      expect((await api.post(`${V}/portal/trade/payment-reports`).set(O.auth).send({ ...body, proofFileIds: [(await portalProof(O)).id] })).status).toBe(400);
      expect((await api.post(`${V}/portal/trade/payment-reports`).set(D.auth).send({ ...body, to: dealer.id, proofFileIds: [(await portalProof(D)).id] })).status).toBe(403);
      const rep = ok(await api.post(`${V}/portal/trade/payment-reports`).set(R.auth).send({ ...body, proofFileIds: [(await portalProof(R)).id] }), 201);
      expect(rep).toMatchObject({ kind: 'trade', applied: false, to: { id: dist.id, name: 'Distributor Pay' } });
      expect(await Notification.exists({ tenantId, userId: D.id, type: 'portal.payment' })).toBeTruthy();

      // The dealer has no "to me" list; the company sees it but does not decide it; another dealer cannot see it.
      expect((await api.get(`${V}/portal/trade/payment-checks?side=to_me`).set(R.auth)).status).toBe(403);
      expect((await api.post(`${V}/payment-checks/${rep.id}/verify`).set(finance.auth).send({})).status).toBe(403);
      expect((await api.get(`${V}/portal/trade/payment-checks/${rep.id}`).set(O.auth)).status).toBe(404);
      expect((await api.post(`${V}/portal/trade/payment-checks/${rep.id}/verify`).set(R.auth).send({})).status).toBe(403);
      const toMe = ok(await api.get(`${V}/portal/trade/payment-checks?side=to_me`).set(D.auth));
      expect(toMe.data.map((x) => x.id)).toContain(rep.id);
      expect(toMe.meta.open).toBeGreaterThanOrEqual(1);

      const v = ok(await api.post(`${V}/portal/trade/payment-checks/${rep.id}/verify`).set(D.auth).send({}));
      expect(v).toMatchObject({ state: 'verified', applied: true });
      expect((await TradeTransfer.findOne({ tenantId, _id: sale.id }).lean()).paid).toBe(100000);
      const st = ok(await api.get(`${V}/portal/trade/statement?with=${dist.id}`).set(R.auth));
      expect(st.rows.some((x) => x.kind === 'payment' && x.credit === 100000)).toBe(true);
    });

    it('a payment the distributor recorded and then rejected comes off the sale and its statement', async () => {
      const rec = ok(await api.post(`${V}/portal/trade/payments`).set(D.auth).send({ buyerId: dealer.id, amount: 500, mode: 'UPI', reference: '411100005555', transferIds: [sale.id] }), 201);
      expect((await TradeTransfer.findOne({ tenantId, _id: sale.id }).lean()).paid).toBe(150000);
      const c = await checkOf(tenantId, 'trade', rec.id);
      expect(c).toMatchObject({ source: 'portal', sellerId: expect.anything(), state: 'flagged', flags: [expect.objectContaining({ code: 'no_proof' })] });
      // The dealer sees the payment made on its behalf; the reject is the distributor's.
      expect(ok(await api.get(`${V}/portal/trade/payment-checks`).set(R.auth)).data.map((x) => x.id)).toContain(String(c._id));
      ok(await api.post(`${V}/portal/trade/payment-checks/${c._id}/reject`).set(D.auth).send({ reason: 'The UPI did not arrive' }));
      expect((await TradeTransfer.findOne({ tenantId, _id: sale.id }).lean()).paid).toBe(100000);
      expect(await TradePayment.findOne({ tenantId, _id: rec.id }).lean()).toMatchObject({ reverseReason: 'The UPI did not arrive', reversedAt: expect.any(Date) });
      const st = ok(await api.get(`${V}/portal/trade/statement?with=${dist.id}`).set(R.auth));
      expect(st.rows.filter((x) => x.kind === 'payment').map((x) => x.credit)).toEqual([100000]);
      const pays = ok(await api.get(`${V}/portal/trade/payments`).set(R.auth));
      expect(pays.trade.find((x) => x.id === rec.id)).toMatchObject({ reverseReason: 'The UPI did not arrive' });
    });

    it('the partner guard: a portal login never reaches the staff queue, and staff never use the portal routes', async () => {
      expect((await api.get(`${V}/payment-checks`).set(D.auth)).status).toBe(403);
      expect((await api.get(`${V}/payment-checks/settings`).set(R.auth)).status).toBe(403);
      expect((await api.post(`${V}/portal/trade/payment-reports`).set(finance.auth).send({ to: 'company', amount: 1, mode: 'Cash' })).status).toBe(403);
      // As the partner, a query of payment checks is held to its own payments.
      const all = await PaymentCheck.countDocuments({ tenantId });
      const theirs = ok(await api.get(`${V}/portal/trade/payment-checks?limit=100`).set(O.auth));
      expect(all).toBeGreaterThan(0);
      expect(theirs.data).toHaveLength(0);
    });
  });

  it('a bank statement is matched by reference, then by amount and date; matched payments are verified in one go; a missing one is listed', async () => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Statement Co', phone: '9840082001' }), 201);
    const proof = async () => [(await staffProof(finance)).id];
    const a = ok(await pay({ customerId: c.id, amount: 1500, mode: 'UPI', reference: '412300000001', proofFileIds: await proof() }), 201);
    const b = ok(await pay({ customerId: c.id, amount: 2750.25, mode: 'Bank transfer', proofFileIds: await proof() }), 201);
    const m = ok(await pay({ customerId: c.id, amount: 999, mode: 'UPI', reference: '412300000003', proofFileIds: await proof() }), 201);
    const ca = await checkOf(tenantId, 'receipt', a._id || a.id);
    const cb = await checkOf(tenantId, 'receipt', b._id || b.id);
    const cm = await checkOf(tenantId, 'receipt', m._id || m.id);
    const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }); // dd/mm/yyyy
    const csv = [
      'HDFC BANK Ltd.,,,,,,',
      'Statement of account,,,,,,',
      'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
      `${today},UPI-STATEMENT CO-412300000001-PAYMENT,0000412300000001,${today},,"1,500.00","10,000.00"`,
      `${today},NEFT CR-HDFC0001-STATEMENT CO,N9182,${today},,2750.25,12750.25`,
      `${today},ATM WDL,,${today},500.00,,12250.25`,
      'Closing balance,,,,,,12250.25',
    ].join('\n');
    const up = await api.post(`${V}/payment-checks/statements`).set(finance.auth).field('name', 'HDFC December').attach('file', Buffer.from(csv), { filename: 'statement.csv', contentType: 'text/csv' });
    const s = ok(up, 201);
    expect(s).toMatchObject({ name: 'HDFC December', headerRow: 2, columns: { date: 0, narration: 1, reference: 2, debit: 4, credit: 5 }, skipped: 1 });
    expect(s.lines).toHaveLength(3);
    expect(s.lines[0]).toMatchObject({ n: 4, credit: 150000, match: { checkId: String(ca._id), how: 'reference' } });
    expect(s.lines[1]).toMatchObject({ credit: 275025, match: { checkId: String(cb._id), how: 'amount_date' } });
    expect(s.lines[2]).toMatchObject({ debit: 50000, match: null });
    expect(s.missing.map((x) => x.id)).toContain(String(cm._id));

    const done = ok(await api.post(`${V}/payment-checks/statements/${s.id}/verify`).set(finance.auth).send({ lines: [{ n: 4 }, { n: 5 }, { n: 6 }] }));
    expect(done.results).toEqual([{ n: 4, ok: true, checkId: String(ca._id) }, { n: 5, ok: true, checkId: String(cb._id) }, { n: 6, ok: false, error: 'No payment matches this line' }]);
    const va = await PaymentCheck.findOne({ tenantId, _id: ca._id }).lean();
    expect(va).toMatchObject({ state: 'verified', statement: { line: 4 } });
    expect(va.flags.map((f) => f.code)).toContain('in_statement');
    expect(done.statement.lines[0].match.how).toBe('linked');

    // Columns chosen by hand: the lines are read again.
    const remap = ok(await api.put(`${V}/payment-checks/statements/${s.id}/columns`).set(finance.auth).send({ headerRow: 2, columns: { date: 3, narration: 1, reference: null, debit: 4, credit: 5 } }));
    expect(remap.columns).toEqual({ date: 3, narration: 1, debit: 4, credit: 5 });
    expect(remap.lines[0].match.how).toBe('linked');
    expect((await api.get(`${V}/payment-checks/statements`).set(finance.auth)).body.data.data[0]).toMatchObject({ id: s.id, lines: 3, linked: 2 });
    // Old Excel and PDF files are refused with what to do instead.
    const pdf = await api.post(`${V}/payment-checks/statements`).set(finance.auth).attach('file', Buffer.from('%PDF-1.4 statement'), { filename: 'statement.pdf', contentType: 'application/pdf' });
    expect(pdf.status).toBe(400);
    expect(pdf.body.error.message).toMatch(/Excel or CSV/);
  });
});

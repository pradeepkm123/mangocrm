import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { BillingDoc, Payment } from '../src/models/index.js';
import { customerBalances } from '../src/modules/billing-plus/balances.js';
import { ReturnNote, TradeLink, TradePayment, TradeTransfer } from '../src/modules/partners/model.js';
import { signedClosing, signedOpening } from '../src/modules/ledger-sheets/sheet.js';
import { COMPANY, COMPANY_BANK, CUSTOMERS, DEALER, DISTRIBUTOR, LEDGER_EXAMPLES } from './fixtures/supplier-made-up.js';
import { readPdf } from './pdf-read.js';

/**
 * The trade ledger of a distributor's and a dealer's own portal (modules/ledger-sheets/trade.js, trade-routes.js): the tally layout of picture 91,
 * in the books of the seller, for the partner's own account with the company and (`with=<partnerId>`) for a dealer's account with its
 * distributor, with MADE-UP data. Every sentence of design section C, U8b, is a test below.
 */
useTestApp();

const V = '/api/v1';
const E = LEDGER_EXAMPLES;
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const refused = (r, status) => expect(r.status, JSON.stringify(r.body)).toBe(status);
const binary = (req) => req.buffer(true).parse((res, cb) => { const c = []; res.on('data', (x) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
const pdfText = (buf) => readPdf(buf).pages.flatMap((p) => p.texts.map((t) => t.s)).join(' | ');
/** Noon in India on a plain day, and a moment on that day. */
const day = (ymd, time = '12:00:00') => new Date(`${ymd}T${time}+05:30`);
const dayIso = (ymd) => day(ymd).toISOString();
let seqNo = 0;
const uniq = () => { seqNo += 1; return `${Date.now()}${seqNo}`; };
/** The balances reader matches in aggregations, which do not cast strings: ids and the tenant are real ObjectIds here. */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const customerBalance = async (tenantId, id) => (await customerBalances({ tenantId: oid(tenantId) }, [oid(id)])).get(String(id));

const signed = (m, side) => (side === 'Cr' ? -m.paise : m.paise);
/** The invariants of a tally sheet (design B.3) and of a portal sheet: r1... ids and no link. */
function tallyInvariants(s) {
  expect(s).toMatchObject({ version: 1, style: 'tally', books: 'seller', title: 'Ledger Account' });
  let running = signed(s.opening.amount, s.opening.side);
  const open = running;
  let debit = 0;
  let credit = 0;
  for (const e of s.entries) {
    if (e.debit) { running += e.debit.paise; debit += e.debit.paise; }
    if (e.credit) { running -= e.credit.paise; credit += e.credit.paise; }
    expect(signed(e.balance, e.balanceSide), `${e.voucherNo} ${e.kind}`).toBe(running);
  }
  expect(signed(s.closing.amount, s.closing.side)).toBe(running);
  expect(s.totals.debit.paise).toBe(debit);
  expect(s.totals.credit.paise).toBe(credit);
  const t = s.twoSided;
  expect(t.debitTotal.paise).toBe(Math.max(open, 0) + debit);
  expect(t.creditTotal.paise).toBe(Math.max(-open, 0) + credit);
  expect(t.debitTotal.paise - t.creditTotal.paise).toBe(running);
  expect(t.grand.paise).toBe(Math.max(t.debitTotal.paise, t.creditTotal.paise));
  s.entries.forEach((e, i) => { expect(e.id).toBe(`r${i + 1}`); expect(e.link).toBeNull(); });
}

/** Every key anywhere in a JSON value. */
const keysOf = (v, out = new Set()) => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.add(k); keysOf(x, out); }
  return out;
};
const BAD_KEYS = ['accountNo', 'ifsc', 'accountId', 'note', 'notes', 'reason', 'creditOverride', 'costPrice', 'tenantId', 'customerId', 'partnerId', 'sellerId', 'buyerId', 'transferId', 'paymentIds', 'recordedBy', 'createdBy'];

describe('the trade ledger of a distributor and a dealer', () => {
  let org, tenantId, bank, vendorRow;
  let distC, dealer1C, dealer2C, dealer3C, dist2C; // customers
  let dist, dealer1, dealer2, dealer3, dist2; // trade partners
  let D, R1, R2, R3, D2L, VEND, SALESMAN; // logins
  let invA;
  // Asks to keep the connection open: on this Windows machine a big body (a sheet of 5,000 entries is about 2 MB) sent to a client that asks the server to close the connection loses its tail and the connection resets after about 19 s (a plain Node server and client with no app code do the same; seen on the development machine only).
  const G = (path, who, query = {}) => api.get(`${V}${path}`).set(who.auth).set('Connection', 'keep-alive').query(query);
  const sheetAt = (who, query = {}) => G('/portal/trade/ledger/sheet', who, query);
  const sheetOf = async (who, query = {}) => ok(await sheetAt(who, query));
  const FY = { fy: 2026 };

  const customer = async (body) => ok(await api.post(`${V}/customers`).set(org.auth).send(body), 201);
  const partner = async (c, kind) => ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
  const login = async (p, name) => {
    const add = ok(await api.post(`${V}/partners/network/${p.id}/logins`).set(org.auth).send({ name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${uniq()}@example.com` }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    return { id: add.login.id, auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
  };
  const invoice = async (customerId, ymd, price, gstRate = 18) => ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId, date: dayIso(ymd), items: [{ name: 'Dome camera', qty: 1, unitPrice: price, gstRate }] }), 201);
  const receive = async (customerId, ymd, amount, docIds, extra = {}) => ok(await api.post(`${V}/billing/customers/${customerId}/receive`).set(org.auth).send({ amount, mode: 'Bank transfer', date: dayIso(ymd), accountId: bank.id, docIds, ...extra }), 201);
  const advance = (customerId, ymd, paise, extra = {}) => Payment.create({ tenantId, customerId, amount: paise, mode: 'UPI', receivedAt: day(ymd), accountId: null, ...extra });

  // --- the account between a distributor and a dealer (records made straight in the database, as the trade module would write them)
  let n = 0;
  const sale = (sellerId, buyerId, number, ymd, paise, extra = {}) => TradeTransfer.create({
    tenantId, key: `k-${(n += 1)}-${uniq()}`, number, sellerId, buyerId, date: day(ymd), createdAt: day(ymd, '10:00:00'), state: 'received',
    lines: [{ productId: new mongoose.Types.ObjectId(), name: 'Dome camera', qty: 1, rate: paise }], totals: { taxable: paise, tax: 0, grandTotal: paise }, ...extra,
  });
  const pay = (sellerId, buyerId, ymd, amount, extra = {}, time = '10:30:00') => TradePayment.create({
    tenantId, sellerId, buyerId, amount, mode: 'Bank transfer', paidAt: day(ymd, time), createdAt: day(ymd, time), ...extra,
  });
  const returnNote = (sellerId, buyerId, transferId, number, kind, ymd, amount, extra = {}) => ReturnNote.create({
    tenantId, number, kind, transferId, sellerId, buyerId, amount, state: 'accepted', decidedAt: day(ymd), createdAt: day(ymd, '09:00:00'), ...extra,
  });

  beforeAll(async () => {
    org = await newOrg('Trade ledgers');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send(COMPANY));
    // The company's bank account: its number, IFSC and internal name must never reach a partner's ledger.
    bank = ok(await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Secret Person Savings', kind: 'bank', bankName: COMPANY_BANK.bankName, accountNo: COMPANY_BANK.accountNo, ifsc: COMPANY_BANK.ifsc, isDefault: true }), 201);

    distC = await customer(DISTRIBUTOR);
    dealer1C = await customer(DEALER);
    dealer2C = await customer(CUSTOMERS.local);
    dealer3C = await customer(CUSTOMERS.unregistered);
    dist2C = await customer(CUSTOMERS.outstate);
    dist = await partner(distC, 'distributor');
    dealer1 = await partner(dealer1C, 'dealer');
    dealer2 = await partner(dealer2C, 'dealer');
    dealer3 = await partner(dealer3C, 'dealer'); // buys from the company only: no distributor
    dist2 = await partner(dist2C, 'distributor'); // another distributor, with no dealers
    await TradeLink.create({ tenantId, distributorId: dist.id, dealerId: dealer1.id });
    await TradeLink.create({ tenantId, distributorId: dist.id, dealerId: dealer2.id });

    // ---- the distributor's account with the company: example 1 (financial year 2026-27, opening 3,000.00 Dr, closing 9,520.00 Dr)
    ok(await api.put(`${V}/billing/customers/${distC.id}/profile`).set(org.auth).send({ openingBalance: 5000 }));
    const invP1 = await invoice(distC.id, '2026-02-10', 20000, 0);
    await receive(distC.id, '2026-03-05', 17000, [invP1.id]);
    await advance(distC.id, '2026-03-20', 500000, { reference: 'ADV-1', note: 'MARK-PAYMENT-NOTE advance' });
    invA = await invoice(distC.id, '2026-04-12', 10000);
    await receive(distC.id, '2026-04-15', 8000, [invP1.id, invA.id], { reference: 'UTR-APR15', note: 'MARK-RECEIPT-NOTE' });
    const cnA = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'credit_note', customerId: distC.id, againstDocId: invA.id, issue: true, stockMode: 'none', date: dayIso('2026-04-20'), items: [{ name: 'Returned camera', qty: 1, unitPrice: 1000, gstRate: 18 }] }), 201);
    await ReturnNote.create({ tenantId, number: 'RN/2026-27/9001', kind: 'return', transferId: new mongoose.Types.ObjectId(), buyerId: dist.id, creditNoteId: cnA.id, amount: 118000, state: 'accepted', reason: 'MARK-COMPANY-RETURN-REASON' });
    await advance(distC.id, '2026-04-25', E.tally.advance, { reference: '', note: 'MARK-ADVANCE-NOTE' });
    const invB = await invoice(distC.id, '2026-04-28', 5000);
    await BillingDoc.updateOne({ tenantId, _id: invB.id }, { $set: { notes: 'MARK-DOC-NOTE' } });

    // ---- the dealer's account with the company: one invoice of 11,800.00 and a receipt of 3,000.00 into the bank (closing 8,800.00 Dr)
    const dInv = await invoice(dealer1C.id, '2026-04-05', 10000);
    await receive(dealer1C.id, '2026-04-10', 3000, [dInv.id], { reference: 'UTR-DLR-1' });
    // ---- other partners with the company (their rows must never reach anybody else)
    await invoice(dealer2C.id, '2026-05-02', 5000);
    await invoice(dealer3C.id, '2026-05-03', 2000);
    await invoice(dist2C.id, '2026-05-04', 3000);

    // ---- the dealer's account with its distributor (Summit): opening 20,000.00 Dr, closing 23,930.00 Dr
    const old = await sale(dist.id, dealer1.id, 'S/2025-26/0009', '2026-03-10', 5000000);
    await pay(dist.id, dealer1.id, '2026-03-25', 3000000, { reference: 'UTR-OLD' });
    const s1 = await sale(dist.id, dealer1.id, 'S/2026-27/0001', '2026-04-10', 1180000, { note: 'MARK-TRANSFER-NOTE', creditOverride: { reason: 'MARK-OVERRIDE' } });
    await pay(dist.id, dealer1.id, '2026-04-12', 1000000, { mode: 'UPI', reference: 'UTR-D-1', note: 'MARK-TRADE-PAYMENT-NOTE', allocations: [{ transferId: s1._id, number: 'S/2026-27/0001', amount: 1000000 }] }, '10:00:00');
    const s2 = await sale(dist.id, dealer1.id, 'S/2026-27/0002', '2026-04-12', 590000, { createdAt: day('2026-04-12', '11:00:00') });
    expect(s2.number).toBe('S/2026-27/0002');
    await returnNote(dist.id, dealer1.id, s1._id, 'RN/2026-27/0001', 'return', '2026-04-20', 118000, { reason: 'MARK-RETURN-REASON' });
    await returnNote(dist.id, dealer1.id, s1._id, 'SH/2026-27/0001', 'shortage', '2026-04-22', 59000);
    await pay(dist.id, dealer1.id, '2026-04-25', 200000, { mode: 'Cash', unallocated: 200000 });
    // what is NOT in the account: a cancelled sale, a payment that was reversed, a return only asked for and one declined
    await sale(dist.id, dealer1.id, 'S/2026-27/0003', '2026-04-15', 999900, { state: 'cancelled' });
    await pay(dist.id, dealer1.id, '2026-04-16', 777700, { reversedAt: day('2026-04-17'), reverseReason: 'MARK-REVERSED' });
    await returnNote(dist.id, dealer1.id, s1._id, 'RN/2026-27/0002', 'return', '2026-04-18', 111100, { state: 'requested' });
    await returnNote(dist.id, dealer1.id, s1._id, 'RN/2026-27/0003', 'return', '2026-04-19', 222200, { state: 'declined' });
    // the same distributor's account with another dealer, and the company's own sale to the first dealer (neither is in the pair's account)
    await sale(dist.id, dealer2.id, 'S/2026-27/0004', '2026-05-15', 424200);
    await sale(null, dealer1.id, 'INV/2026-27/0777', '2026-05-16', 313100);
    expect(old.number).toBe('S/2025-26/0009');

    D = await login(dist, 'Person at Summit');
    R1 = await login(dealer1, 'Person at Corner');
    R2 = await login(dealer2, 'Person at Anand');
    R3 = await login(dealer3, 'Person at Walkin');
    D2L = await login(dist2, 'Person at Harbour');
    vendorRow = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Acme Parts', phone: '9000000061' }), 201);
    const vAdd = ok(await api.post(`${V}/partners/vendor/${vendorRow.id}/logins`).set(org.auth).send({ name: 'Person at Acme', email: `acme.${uniq()}@example.com` }), 201);
    VEND = { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(vAdd.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken) };
    // a login of the distributor with Sales only: no Money
    const team = ok(await api.get(`${V}/portal/team`).set(D.auth));
    const salesRole = team.roles.find((r) => r.key === 'sales');
    const sAdd = ok(await api.post(`${V}/portal/team`).set(D.auth).send({ name: 'Sales Person', email: `sales.person.${uniq()}@example.com`, roleId: salesRole.id }), 201);
    SALESMAN = { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(sAdd.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken) };
  }, 180000);

  // ------------------------------------------------------------------------------------------------ with the company
  it('a distributor gets its own account with the company in the tally layout: the owner is the company, and it is example 1 to the paisa', async () => {
    const s = await sheetOf(D, FY);
    tallyInvariants(s);
    expect(s).toMatchObject({ style: 'tally', books: 'seller', title: 'Ledger Account', period: { from: '2026-04-01', to: '2027-03-31', label: '1-Apr-26 to 31-Mar-27' } });
    expect(s.owner).toMatchObject({ name: COMPANY.legalName, email: COMPANY.email, addressLines: expect.arrayContaining(['12 Sample Road']) });
    expect(s.party).toMatchObject({ name: DISTRIBUTOR.company, email: DISTRIBUTOR.email });
    expect(s.party.phones).toEqual([DISTRIBUTOR.phone, DISTRIBUTOR.whatsapp]);
    expect(s.party.addressLines).toEqual(expect.arrayContaining(['31 Trade Centre']));
    expect(s.opening).toMatchObject({ side: 'Dr', amount: { paise: E.tally.opening }, dateText: '1-Apr-26' });
    expect(s.entries.map((e) => [e.dateText, e.kind, e.particulars, e.voucherType, e.side])).toEqual([
      ['12-Apr-26', 'sale', 'SALES', 'Sales', 'Dr'],
      ['15-Apr-26', 'receipt', 'MADE UP BANK', 'Receipt', 'Cr'],
      ['20-Apr-26', 'return', 'SALES RETURN', 'Credit Note', 'Cr'],
      ['25-Apr-26', 'receipt', 'UPI', 'Receipt', 'Cr'],
      ['28-Apr-26', 'sale', 'SALES', 'Sales', 'Dr'],
    ]);
    expect(s.entries[0]).toMatchObject({ voucherNo: invA.number, debit: { paise: E.tally.invoiceA }, showDate: true });
    // one receipt of 8,000 over two invoices (two stored rows) is ONE line; it prints the bank's name, the payment reference as its number
    expect(await Payment.countDocuments({ tenantId, customerId: distC.id, receivedAt: day('2026-04-15') })).toBe(2);
    expect(s.entries[1]).toMatchObject({ credit: { paise: E.tally.receipt, text: '8,000.00' }, voucherNo: 'UTR-APR15' });
    expect(s.entries[3]).toMatchObject({ credit: { paise: E.tally.advance }, voucherNo: '' }); // an advance is a receipt row
    expect(s.twoSided).toMatchObject({
      opening: { side: 'Dr', amount: { paise: 300000 } }, debitTotal: { paise: E.tally.debitTotal, text: '20,700.00' }, creditTotal: { paise: E.tally.creditTotal, text: '11,180.00' },
      closingRow: { word: 'By', amount: { paise: E.tally.closing, text: '9,520.00' } }, grand: { paise: E.tally.debitTotal },
    });
    // the closing is the balance of the account (the credit tile, the customer list, the company's own copy)
    expect(signedClosing(s)).toBe((await customerBalance(tenantId, distC.id)).balance);
    const staffCopy = ok(await G(`/billing/ledger/customer/${distC.id}/sheet`, org, FY));
    expect(s.entries.map((e) => [e.dateText, e.kind, e.particulars, e.voucherNo, e.debit, e.credit, e.balance])).toEqual(staffCopy.entries.map((e) => [e.dateText, e.kind, e.particulars, e.voucherNo, e.debit, e.credit, e.balance]));
    expect(s.closing).toEqual(staffCopy.closing);
    // `with=company` says the same as no `with`
    expect(await sheetOf(D, { ...FY, with: 'company' })).toEqual(s);
  });

  it('a dealer gets its own account with the company, and never the distributor\'s rows', async () => {
    const s = await sheetOf(R1, { ...FY, with: 'company' });
    tallyInvariants(s);
    expect(s.owner.name).toBe(COMPANY.legalName);
    expect(s.party).toMatchObject({ name: DEALER.company, email: DEALER.email });
    expect(s.entries.map((e) => [e.dateText, e.kind, e.particulars, e.debit?.paise ?? null, e.credit?.paise ?? null])).toEqual([
      ['5-Apr-26', 'sale', 'SALES', 1180000, null],
      ['10-Apr-26', 'receipt', 'MADE UP BANK', null, 300000],
    ]);
    expect(s.opening.side).toBeNull();
    expect(s.twoSided.opening).toBeNull(); // no opening row when it is nil
    expect(signedClosing(s)).toBe(880000);
    expect(signedClosing(s)).toBe((await customerBalance(tenantId, dealer1C.id)).balance);
    expect(JSON.stringify(s)).not.toContain(DISTRIBUTOR.company);
  });

  it('each partner reads its own account only: another distributor sees its own single bill, a dealer with no distributor an account with the company only', async () => {
    const other = await sheetOf(D2L, FY);
    tallyInvariants(other);
    expect(other.party.name).toBe(CUSTOMERS.outstate.name);
    expect(other.entries).toHaveLength(1);
    expect(signedClosing(other)).toBe(354000);
    const text = JSON.stringify(other);
    for (const name of [DISTRIBUTOR.company, DEALER.company, CUSTOMERS.local.company, 'UTR-APR15', 'UTR-DLR-1']) expect(text, name).not.toContain(name);
    const walkIn = await sheetOf(R3, FY);
    expect(walkIn.party.name).toBe(CUSTOMERS.unregistered.name);
    expect(signedClosing(walkIn)).toBe(236000);
    // a request cannot name somebody else's account by any parameter: an unknown key is not read
    const forged = await sheetOf(D2L, { ...FY, customerId: distC.id, partnerId: dist.id, id: distC.id });
    expect(forged).toEqual(other);
  });

  // ------------------------------------------------------------------------------------------------ with a distributor or a dealer
  it('a dealer\'s account with its distributor: the distributor is the owner, rows are sales, receipts, returns and shortages only', async () => {
    const s = await sheetOf(R1, { ...FY, with: String(dist.id) });
    tallyInvariants(s);
    expect(s.owner).toMatchObject({ name: DISTRIBUTOR.company, email: DISTRIBUTOR.email });
    expect(s.owner.addressLines).toEqual(expect.arrayContaining(['31 Trade Centre']));
    expect(s.party).toMatchObject({ name: DEALER.company, email: DEALER.email });
    expect(s.period).toMatchObject({ from: '2026-04-01', to: '2027-03-31', label: '1-Apr-26 to 31-Mar-27' });
    expect(s.opening).toMatchObject({ side: 'Dr', amount: { paise: 2000000, text: '20,000.00' }, dateText: '1-Apr-26' });
    expect(s.entries.map((e) => [e.dateText, e.showDate, e.kind, e.particulars, e.voucherType, e.voucherNo, e.debit?.paise ?? null, e.credit?.paise ?? null])).toEqual([
      ['10-Apr-26', true, 'sale', 'SALES', 'Sales', 'S/2026-27/0001', 1180000, null],
      ['12-Apr-26', true, 'receipt', 'UPI', 'Receipt', 'UTR-D-1', null, 1000000],
      ['12-Apr-26', false, 'sale', 'SALES', 'Sales', 'S/2026-27/0002', 590000, null], // the date prints once a day
      ['20-Apr-26', true, 'return', 'SALES RETURN', 'Credit Note', 'RN/2026-27/0001', null, 118000],
      ['22-Apr-26', true, 'shortage', 'SHORTAGE', 'Credit Note', 'SH/2026-27/0001', null, 59000],
      ['25-Apr-26', true, 'receipt', 'CASH', 'Receipt', '', null, 200000],
    ]);
    expect(s.twoSided).toMatchObject({
      opening: { side: 'Dr', amount: { paise: 2000000 } }, debitTotal: { paise: 3770000, text: '37,700.00' }, creditTotal: { paise: 1377000, text: '13,770.00' },
      closingRow: { word: 'By', amount: { paise: 2393000, text: '23,930.00' } }, grand: { paise: 3770000 },
    });
    expect(signedClosing(s)).toBe(2393000);
    // the same closing as the statement screen of the same two partners
    const statement = ok(await G('/portal/trade/statement', R1, { with: String(dist.id) }));
    expect(statement.closing).toBe(2393000);
    // the company's own sale to this dealer and the distributor's sale to another dealer are not in it
    const text = JSON.stringify(s);
    for (const bad of ['INV/2026-27/0777', 'S/2026-27/0004', 'S/2026-27/0003', 'RN/2026-27/0002', 'RN/2026-27/0003', 'UTR-OLD']) expect(text, bad).not.toContain(bad);
    expect(text).not.toContain(CUSTOMERS.local.company);
  });

  it('the distributor sees the same account with its dealer (one sheet, two readers)', async () => {
    const fromDealer = await sheetOf(R1, { ...FY, with: String(dist.id) });
    const fromDistributor = await sheetOf(D, { ...FY, with: String(dealer1.id) });
    expect(fromDistributor).toEqual(fromDealer);
    expect(ok(await G('/portal/trade/statement', D, { with: String(dealer1.id) })).closing).toBe(signedClosing(fromDistributor));
    // and the distributor's other dealer has its own, small, account
    const two = await sheetOf(D, { ...FY, with: String(dealer2.id) });
    tallyInvariants(two);
    expect(two.party.name).toBe(CUSTOMERS.local.company);
    expect(two.entries.map((e) => [e.voucherNo, e.debit?.paise])).toEqual([['S/2026-27/0004', 424200]]);
    expect(ok(await G('/portal/trade/statement', R2, { with: String(dist.id) })).closing).toBe(424200);
  });

  it('`with=<partner>` is a real ACTIVE link or a 404: a stranger, a peer, yourself, an unknown id, another distributor\'s dealer, an ended link', async () => {
    const asked = (who, id) => sheetAt(who, { ...FY, with: String(id) });
    // the dealer: its distributor only
    refused(await asked(R1, dist2.id), 404); // a distributor it has no link with
    refused(await asked(R1, dealer2.id), 404); // a peer dealer
    refused(await asked(R1, dealer1.id), 404); // itself
    refused(await asked(R1, new mongoose.Types.ObjectId()), 404); // an id that is nobody
    refused(await asked(R3, dist.id), 404); // a dealer with no distributor at all
    // the distributor: its own dealers only
    refused(await asked(D, dealer3.id), 404); // a dealer of nobody
    refused(await asked(D, dist2.id), 404); // another distributor
    refused(await asked(D, dist.id), 404); // itself
    refused(await asked(D2L, dealer1.id), 404); // a dealer of another distributor
    // the pdf route answers the same
    refused(await G('/portal/trade/ledger/pdf', R1, { ...FY, with: String(dealer2.id) }), 404);
    refused(await G('/portal/trade/ledger/pdf', D2L, { ...FY, with: String(dealer1.id) }), 404);
    // the vendor's partner id is no account with a distributor or a dealer
    const vp = await mongoose.model('TradePartner').findOne({ tenantId, kind: 'vendor' }).lean();
    refused(await asked(D, vp._id), 404);
    // not well formed: the same 422 as every other id
    refused(await sheetAt(D, { ...FY, with: 'not-an-id' }), 422);
    // a link that has ended is no account any more, from either side
    const endedC = await customer({ name: 'Former Dealer', company: 'Former Dealer Co', phone: '9000000071' });
    const ended = await partner(endedC, 'dealer');
    await TradeLink.create({ tenantId, distributorId: dist.id, dealerId: ended.id, active: false, endedAt: new Date(), endReason: 'ended for the test' });
    await sale(dist.id, ended.id, 'S/2026-27/0005', '2026-05-20', 100000);
    const endedLogin = await login(ended, 'Person at Former');
    refused(await asked(endedLogin, dist.id), 404);
    refused(await asked(D, ended.id), 404);
    // while the link is active the same request works
    ok(await asked(R1, dist.id));
    ok(await asked(D, dealer2.id));
  });

  it('periods: a month, a date range with the opening of everything before it, all of time', async () => {
    const withDist = { with: String(dist.id) };
    const apr = await sheetOf(R1, { month: '2026-04', ...withDist });
    tallyInvariants(apr);
    expect(apr.period.label).toBe('1-Apr-26 to 30-Apr-26');
    expect(signedClosing(apr)).toBe(2393000);
    // from the 16th: opening = 20,000 + 11,800 - 10,000 + 5,900 = 27,700.00 Dr, three rows, the same closing
    const late = await sheetOf(R1, { from: '2026-04-16', to: '2026-04-30', ...withDist });
    tallyInvariants(late);
    expect(signedOpening(late)).toBe(2770000);
    expect(late.entries.map((e) => e.voucherNo)).toEqual(['RN/2026-27/0001', 'SH/2026-27/0001', '']);
    expect(signedClosing(late)).toBe(2393000);
    // up to the 12th: 20,000 + 11,800 - 10,000 + 5,900 = 27,700
    const mid = await sheetOf(R1, { from: '2026-04-01', to: '2026-04-12', ...withDist });
    tallyInvariants(mid);
    expect(signedClosing(mid)).toBe(2770000);
    expect(mid.entries).toHaveLength(3);
    // all of time: no opening (this account has none of its own), an "Up to" label, no date on the opening row
    const all = await sheetOf(R1, { all: 1, to: '2026-04-30', ...withDist });
    tallyInvariants(all);
    expect(all.opening).toMatchObject({ side: null, dateText: '' });
    expect(all.period).toMatchObject({ from: null, label: 'Up to 30-Apr-26' });
    expect(all.entries).toHaveLength(8); // the two before the year and the six of April
    expect(signedClosing(all)).toBe(2393000);
    // a month with nothing: one line "No entries", the opening carried
    const quiet = await sheetOf(R1, { month: '2026-08', ...withDist });
    tallyInvariants(quiet);
    expect(quiet.entries).toEqual([]);
    expect(quiet.empty).toBe(false); // there is an opening balance
    expect(signedOpening(quiet)).toBe(2393000);
    // the company account takes the same periods; two ways at once are refused in plain words
    expect(signedClosing(await sheetOf(D, { month: '2026-04' }))).toBe(E.tally.closing);
    const mixed = await sheetAt(D, { month: '2026-04', fy: 2026 });
    refused(mixed, 422);
    expect(JSON.stringify(mixed.body)).toContain('Choose one way');
  });

  // ------------------------------------------------------------------------------------------------ the PDF
  it('the PDF is the same sheet: the letterhead of the owner, the account holder, the words of every row, and safe headers', async () => {
    for (const [who, query, owner, party, words] of [
      [D, { ...FY }, COMPANY.legalName, DISTRIBUTOR.company, ['SALES', 'MADE UP BANK', 'SALES RETURN', 'UTR-APR15', 'Closing Balance', '9,520.00', '20,700.00']],
      [R1, { ...FY, with: String(dist.id) }, DISTRIBUTOR.company, DEALER.company, ['SALES', 'UPI', 'CASH', 'SHORTAGE', 'S/2026-27/0001', 'UTR-D-1', 'Closing Balance', '23,930.00', '37,700.00']],
    ]) {
      const res = await binary(G('/portal/trade/ledger/pdf', who, query));
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/);
      expect(res.headers['cache-control']).toBe('private, no-store');
      const text = pdfText(res.body);
      for (const w of [owner, party, ...words]) expect(text, w).toContain(w);
      expect(text).toContain('MOB :');
    }
    const down = await binary(G('/portal/trade/ledger/pdf', D, { ...FY, download: 1 }));
    expect(down.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.pdf"$/);
    // the distributor's PDF of its dealer is the dealer's PDF (same text)
    const a = pdfText((await binary(G('/portal/trade/ledger/pdf', D, { ...FY, with: String(dealer1.id) }))).body);
    const b = pdfText((await binary(G('/portal/trade/ledger/pdf', R1, { ...FY, with: String(dist.id) }))).body);
    expect(a).toBe(b);
    refused(await G('/portal/trade/ledger/pdf', D, { month: '2026-04', fy: 2026 }), 422);
  });

  // ------------------------------------------------------------------------------------------------ nothing secret
  it('no account number, IFSC, internal account name, note, reason, id or other partner anywhere in a sheet or a PDF', async () => {
    const variants = [
      ['distributor with the company', D, FY], ['distributor with its dealer', D, { ...FY, with: String(dealer1.id) }],
      ['dealer with the company', R1, FY], ['dealer with its distributor', R1, { ...FY, with: String(dist.id) }],
      ['another dealer with its distributor', R2, { ...FY, with: String(dist.id) }],
    ];
    const secrets = [
      COMPANY_BANK.accountNo, COMPANY_BANK.ifsc, 'Secret Person', 'MARK-', 'MARK-OVERRIDE', 'ended for the test', 'Former Dealer',
      CUSTOMERS.unregistered.name, CUSTOMERS.outstate.company || CUSTOMERS.outstate.name, CUSTOMERS.outstate.gstin, CUSTOMERS.outstate.phone, CUSTOMERS.outstate.email,
    ];
    for (const [name, who, query] of variants) {
      const s = await sheetOf(who, query);
      const text = JSON.stringify(s);
      for (const bad of secrets) expect(text, `${name}: ${bad}`).not.toContain(bad);
      expect(text, `${name}: a record id`).not.toMatch(/\b[0-9a-f]{24}\b/);
      for (const key of BAD_KEYS) expect(keysOf(s).has(key), `${name}: key ${key}`).toBe(false);
      const pdf = pdfText((await binary(G('/portal/trade/ledger/pdf', who, query))).body);
      for (const bad of secrets) expect(pdf, `${name} pdf: ${bad}`).not.toContain(bad);
    }
    // the second dealer's view holds nothing of the first (its name, gstin, phone, e-mail, or its rows)
    const second = JSON.stringify(await sheetOf(R2, { ...FY, with: String(dist.id) }));
    for (const bad of [DEALER.company, DEALER.gstin, DEALER.phone, DEALER.email, 'S/2026-27/0001', 'UTR-D-1']) expect(second, bad).not.toContain(bad);
    // and the distributor's account with the company holds nothing of its dealers
    const mine = JSON.stringify(await sheetOf(D, FY));
    for (const bad of [DEALER.company, DEALER.gstin, CUSTOMERS.local.company, CUSTOMERS.local.gstin, 'UTR-DLR-1']) expect(mine, bad).not.toContain(bad);
  });

  // ------------------------------------------------------------------------------------------------ who may ask
  it('the staff, a vendor, no login and a login without Money are all refused', async () => {
    for (const path of ['/portal/trade/ledger/sheet', '/portal/trade/ledger/pdf']) {
      refused(await G(path, org, FY), 403); // the company's own staff
      refused(await G(path, VEND, FY), 403); // a vendor's login
      refused(await G(path, SALESMAN, FY), 403); // a distributor's own Sales login: no Money
      refused(await api.get(`${V}${path}`).query(FY), 401);
    }
    // the older pages keep their own guards
    refused(await G('/portal/vendor/statement/sheet', D, FY), 403);
    refused(await G('/portal/vendor/statement/sheet', R1, FY), 403);
    refused(await G('/portal/trade/ledger/months', VEND, {}), 403);
  });

  it('another company\'s partner logins and the staff routes do not see these accounts', async () => {
    const other = await newOrg('Another company');
    await setOrgPlan(other, 'enterprise');
    const oc = ok(await api.post(`${V}/customers`).set(other.auth).send({ name: 'Foreign Distributor', phone: '9000000081' }), 201);
    const op = ok(await api.post(`${V}/partners/network`).set(other.auth).send({ customerId: oc.id, kind: 'distributor' }), 201);
    const add = ok(await api.post(`${V}/partners/network/${op.id}/logins`).set(other.auth).send({ name: 'Person at Foreign', email: `foreign.${uniq()}@example.com` }), 201);
    const F = { auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' })).accessToken) };
    const own = await sheetOf(F, FY);
    expect(own.party.name).toBe('Foreign Distributor');
    expect(own.entries).toEqual([]);
    refused(await sheetAt(F, { ...FY, with: String(dealer1.id) }), 404); // a partner of another company
    refused(await sheetAt(D, { ...FY, with: String(op.id) }), 404);
  });

  // ------------------------------------------------------------------------------------------------ size
  it('a period of more than 5,000 entries is refused, and a shorter one of the same account is fine', async () => {
    const bigC = await customer({ name: 'Bulk Dealer', company: 'Bulk Dealer Co', phone: '9000000091' });
    const big = await partner(bigC, 'dealer');
    await TradeLink.create({ tenantId, distributorId: dist.id, dealerId: big.id });
    const bigLogin = await login(big, 'Person at Bulk');
    const rows = (count, ymd) => Array.from({ length: count }, (_, i) => ({
      tenantId, key: `bulk-${ymd}-${i}-${uniq()}`, number: `S/BULK/${ymd}/${i}`, sellerId: dist.id, buyerId: big.id, date: day(ymd), state: 'received',
      lines: [{ productId: new mongoose.Types.ObjectId(), name: 'Dome camera', qty: 1, rate: 100 }], totals: { taxable: 100, tax: 0, grandTotal: 100 },
    }));
    await TradeTransfer.insertMany([...rows(5000, '2026-06-01'), ...rows(1, '2026-07-01')]);
    const all = await sheetAt(bigLogin, { ...FY, with: String(dist.id) });
    refused(all, 422);
    expect(JSON.stringify(all.body)).toContain('Choose a shorter period');
    refused(await G('/portal/trade/ledger/pdf', bigLogin, { ...FY, with: String(dist.id) }), 422);
    const june = await sheetOf(bigLogin, { month: '2026-06', with: String(dist.id) });
    expect(june.entries).toHaveLength(5000);
    expect(signedClosing(june)).toBe(500000);
    const july = await sheetOf(bigLogin, { month: '2026-07', with: String(dist.id) });
    expect(july.entries).toHaveLength(1);
    expect(signedOpening(july)).toBe(500000);
  }, 120000);
});

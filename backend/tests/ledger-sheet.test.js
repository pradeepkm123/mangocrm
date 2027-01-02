import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, Payment } from '../src/models/index.js';
import { Purchase, VendorPayment } from '../src/modules/billing-plus/model.js';
import { VendorNote } from '../src/modules/procure/models.js';
import { ReturnNote } from '../src/modules/partners/model.js';
import { customerBalances, vendorBalances } from '../src/modules/billing-plus/balances.js';
import { ruleFor } from '../src/modules/partners/staff.js';
import { MAX_ENTRIES, PARTICULARS_MAX, accountColumns, buildLedgerSheet, signedClosing, signedOpening } from '../src/modules/ledger-sheets/sheet.js';
import { groupPayments, receiptLabel, vendorBankLabel } from '../src/modules/ledger-sheets/receipts.js';
import { periodOf } from '../src/modules/ledger-sheets/service.js';
import { COMPANY, COMPANY_BANK, CUSTOMERS, DISTRIBUTOR, LEDGER_EXAMPLES, VENDOR, VENDOR_SAME_STATE } from './fixtures/supplier-made-up.js';

import { readPdf } from './pdf-read.js';

/**
 * The ledger sheets of the supplier-format work (modules/ledger-sheets): the builder, the receipts, and the staff and vendor routes, all
 * with MADE-UP data. The three worked examples of design B.11.4 are fixtures here with their stated numbers.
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
/** Noon in India on a plain day. */
const day = (ymd) => new Date(`${ymd}T12:00:00+05:30`);
const dayIso = (ymd) => day(ymd).toISOString();
let seqNo = 0;
const uniq = () => { seqNo += 1; return `${Date.now()}${seqNo}`; };
/** What must never be printed on any ledger: the company's account number and IFSC, its internal account name, both vendors' account numbers and IFSCs, every free-text note (marked MARK-). */
const SECRETS = [COMPANY_BANK.accountNo, COMPANY_BANK.ifsc, 'Secret Person', 'MARK-', VENDOR.bank.accountNo, VENDOR.bank.ifsc, VENDOR_SAME_STATE.bank.accountNo, VENDOR_SAME_STATE.bank.ifsc];
/** The balances reader matches in aggregations, which do not cast strings: ids and the tenant are real ObjectIds here. */
const oid = (id) => new mongoose.Types.ObjectId(String(id));
const customerBalance = async (tenantId, id) => (await customerBalances({ tenantId: oid(tenantId) }, [oid(id)])).get(String(id));
const vendorBalance = async (tenantId, id) => (await vendorBalances({ tenantId: oid(tenantId) }, [oid(id)])).get(String(id));

// ----------------------------------------------------------------------------------------------------------------------------------
// what every sheet must satisfy (design B.3, "Invariants")
// ----------------------------------------------------------------------------------------------------------------------------------

const signed = (m, side) => (side === 'Cr' ? -m.paise : m.paise);

/** Asserts the invariants of B.3 for both styles; returns nothing. */
function invariants(sheet) {
  const open = signedOpening(sheet);
  let bal = open;
  let debit = 0;
  let credit = 0;
  let last = '';
  for (const e of sheet.entries) {
    expect(e.date >= last, `dates in order: ${last} then ${e.date}`).toBe(true);
    last = e.date;
    expect(Boolean(e.debit) !== Boolean(e.credit), 'each row has exactly one side').toBe(true);
    expect(e.side === 'Dr' ? Boolean(e.debit) : Boolean(e.credit)).toBe(true);
    const d = e.debit?.paise || 0;
    const c = e.credit?.paise || 0;
    bal += d - c;
    debit += d;
    credit += c;
    expect(signed(e.balance, e.balanceSide), `running balance of ${e.voucherNo || e.particulars}`).toBe(bal);
    expect(e.balance.paise).toBeGreaterThanOrEqual(0);
    expect(e.balanceSide).toBe(bal > 0 ? 'Dr' : bal < 0 ? 'Cr' : null);
  }
  const close = signedClosing(sheet);
  expect(close, 'the last row is the closing balance').toBe(bal);
  expect(sheet.totals.debit.paise).toBe(debit);
  expect(sheet.totals.credit.paise).toBe(credit);
  if (sheet.style === 'account') {
    expect(open + sheet.totals.debit.paise - sheet.totals.credit.paise).toBe(close);
    expect(sheet.twoSided).toBeNull();
    expect(sheet.columns.mm.reduce((a, b) => a + b, 0)).toBeCloseTo(188, 6);
    expect(sheet.columns.mm[3]).toBeGreaterThanOrEqual(40);
    for (const e of sheet.entries) {
      expect(e.showDate).toBe(true);
      expect(e.balanceText).toBe(`${(e.balance.paise / 100).toFixed(2)}${e.balanceSide ? ` ${e.balanceSide}` : ''}`);
    }
  } else {
    const t = sheet.twoSided;
    expect(sheet.columns).toBeUndefined();
    expect(t.debitTotal.paise).toBe(Math.max(open, 0) + debit);
    expect(t.creditTotal.paise).toBe(Math.max(-open, 0) + credit);
    expect(t.debitTotal.paise - t.creditTotal.paise).toBe(close);
    expect(t.grand.paise).toBe(Math.max(t.debitTotal.paise, t.creditTotal.paise));
    expect(t.opening === null).toBe(open === 0);
    if (t.opening) expect(signed(t.opening.amount, t.opening.side)).toBe(open);
    if (close === 0) expect(t.closingRow).toBeNull();
    else {
      expect(t.closingRow.word).toBe(close > 0 ? 'By' : 'To');
      expect(t.closingRow.amount.paise).toBe(Math.abs(close));
      // after the closing row both columns total the same
      const [dr, cr] = close > 0 ? [t.debitTotal.paise, t.creditTotal.paise + t.closingRow.amount.paise] : [t.debitTotal.paise + t.closingRow.amount.paise, t.creditTotal.paise];
      expect(dr).toBe(t.grand.paise);
      expect(cr).toBe(t.grand.paise);
    }
    let prev = null;
    for (const e of sheet.entries) { expect(e.showDate).toBe(e.date !== prev); prev = e.date; }
  }
  expect(sheet.empty).toBe(open === 0 && sheet.entries.length === 0);
  expect(sheet.version).toBe(1);
}

// ----------------------------------------------------------------------------------------------------------------------------------
// the builder on its own (no database)
// ----------------------------------------------------------------------------------------------------------------------------------

const OWNER = { name: 'Made Up Industries Pvt Ltd', addressLines: ['12 Sample Road', 'Sample City - 600099'], email: 'accounts@madeup-industries.example', phones: ['9000000001'], gstin: '' };
const PARTY = { name: 'Summit Distributors Pvt Ltd', addressLines: ['31 Trade Centre'], email: '', phones: ['9000000041', '9000000042'], gstin: '' };
const PERIOD = { from: '2026-04-01', to: '2027-03-31' };

describe('the builder, tally style: example 1 (a distributor’s account)', () => {
  const entries = [
    { id: 'a', at: day('2026-04-12'), kind: 'sale', amount: E.tally.invoiceA, number: 'INV/A' },
    { id: 'r', at: day('2026-04-15'), kind: 'receipt', amount: E.tally.receipt, number: 'UTR-8000', label: 'MADE UP BANK' },
    { id: 'c', at: day('2026-04-20'), kind: 'return', amount: E.tally.creditNote, number: 'CN/1' },
    { id: 'u', at: day('2026-04-25'), kind: 'receipt', amount: E.tally.advance, number: '', label: 'UPI' },
    { id: 'b', at: day('2026-04-28'), kind: 'sale', amount: E.tally.invoiceB, number: 'INV/B' },
  ];
  const sheet = buildLedgerSheet({ style: 'tally', books: 'seller', owner: OWNER, party: PARTY, period: PERIOD, opening: E.tally.opening, entries });

  it('opens at 3,000.00 Dr, debits 20,700.00, credits 11,180.00 and closes at 9,520.00 Dr as "By Closing Balance"', () => {
    invariants(sheet);
    expect(sheet).toMatchObject({ style: 'tally', books: 'seller', title: 'Ledger Account', owner: OWNER, party: PARTY, period: { from: '2026-04-01', to: '2027-03-31', label: '1-Apr-26 to 31-Mar-27' } });
    expect(sheet.opening).toMatchObject({ side: 'Dr', amount: { paise: 300000, text: '3,000.00' }, dateText: '1-Apr-26', text: '' });
    expect(sheet.twoSided).toEqual({
      opening: { side: 'Dr', amount: { paise: 300000, text: '3,000.00' } },
      debitTotal: { paise: E.tally.debitTotal, text: '20,700.00' },
      creditTotal: { paise: E.tally.creditTotal, text: '11,180.00' },
      closingRow: { word: 'By', amount: { paise: E.tally.closing, text: '9,520.00' } },
      grand: { paise: E.tally.debitTotal, text: '20,700.00' },
    });
    expect(sheet.totals.debit.text).toBe('17,700.00'); // entries only: the opening is not in it
    expect(sheet.totals.credit.text).toBe('11,180.00');
    expect(signedClosing(sheet)).toBe(E.tally.closing);
  });

  it('names every row the tally way: SALES, the bank or mode, SALES RETURN; dates as 12-Apr-26', () => {
    expect(sheet.entries.map((e) => [e.dateText, e.side, e.kind, e.particulars, e.voucherType, e.voucherNo])).toEqual([
      ['12-Apr-26', 'Dr', 'sale', 'SALES', 'Sales', 'INV/A'],
      ['15-Apr-26', 'Cr', 'receipt', 'MADE UP BANK', 'Receipt', 'UTR-8000'],
      ['20-Apr-26', 'Cr', 'return', 'SALES RETURN', 'Credit Note', 'CN/1'],
      ['25-Apr-26', 'Cr', 'receipt', 'UPI', 'Receipt', ''],
      ['28-Apr-26', 'Dr', 'sale', 'SALES', 'Sales', 'INV/B'],
    ]);
    expect(sheet.entries[1]).toMatchObject({ debit: null, credit: { paise: 800000, text: '8,000.00' }, balanceText: '', id: 'r', link: null });
    expect(sheet.entries.map((e) => e.balance.text)).toEqual(['14,800.00', '6,800.00', '5,620.00', '3,620.00', '9,520.00']);
  });

  it('the same account in the account style reads 1160-style plain amounts with Dr and Cr', () => {
    const s = buildLedgerSheet({ style: 'account', books: 'seller', owner: OWNER, party: PARTY, period: PERIOD, opening: E.tally.opening, entries });
    invariants(s);
    expect(s).toMatchObject({ title: 'Account Ledger', period: { label: 'From  01-04-2026 To 31-03-2027' }, opening: { text: 'Opening Balance : 3000.00 Dr', dateText: '01-04-2026' }, closing: { text: 'Closing Balance : 9520.00 Dr' } });
    expect(s.entries.map((e) => [e.dateText, e.voucherType, e.voucherNo, e.particulars, e.debit?.text ?? '', e.credit?.text ?? '', e.balanceText])).toEqual([
      ['12-04-2026', 'Sale', 'INV/A', 'Sales', '11800.00', '', '14800.00 Dr'],
      ['15-04-2026', 'Rcpt', 'UTR-8000', 'MADE UP BANK', '', '8000.00', '6800.00 Dr'],
      ['20-04-2026', 'CrNt', 'CN/1', 'Sales Return', '', '1180.00', '5620.00 Dr'],
      ['25-04-2026', 'Rcpt', '', 'UPI', '', '2000.00', '3620.00 Dr'],
      ['28-04-2026', 'Sale', 'INV/B', 'Sales', '5900.00', '', '9520.00 Dr'],
    ]);
  });
});

describe('the builder, account style: example 3 (a vendor’s account)', () => {
  const entries = [
    { id: 'b1', at: day('2026-05-05'), kind: 'purchase', amount: E.account.bill1, number: '1033/2026-27' },
    { id: 'p1', at: day('2026-05-12'), kind: 'payment', amount: E.account.payment, number: '936', label: 'MADE UP BANK 4444' },
    { id: 'n1', at: day('2026-05-20'), kind: 'debit_note', amount: E.account.note, number: 'DN/2026-27/0001' },
    { id: 'p2', at: day('2026-05-28'), kind: 'payment', amount: E.account.advance, number: '', label: 'UPI' },
    { id: 'b2', at: day('2026-05-30'), kind: 'purchase', amount: E.account.bill2, number: '1040/2026-27' },
  ];
  const vendorBooks = buildLedgerSheet({ style: 'account', books: 'vendor', owner: OWNER, party: PARTY, period: PERIOD, opening: E.account.opening, entries });

  it('the vendor’s copy: balances 14300.00 Dr, 4300.00 Dr, 3800.00 Dr, 1200.00 Cr, 1160.00 Dr; totals 14,160.00 and 15,500.00', () => {
    invariants(vendorBooks);
    expect(vendorBooks.opening.text).toBe('Opening Balance : 2500.00 Dr');
    expect(vendorBooks.entries.map((e) => e.balanceText)).toEqual(['14300.00 Dr', '4300.00 Dr', '3800.00 Dr', '1200.00 Cr', '1160.00 Dr']);
    expect(vendorBooks.entries.map((e) => [e.voucherType, e.voucherNo, e.particulars, e.side])).toEqual([
      ['Sale', '1033/2026-27', 'Sales', 'Dr'], ['Rcpt', '936', 'MADE UP BANK 4444', 'Cr'], ['Dr Nt', 'DN/2026-27/0001', 'Debit Note', 'Cr'], ['Rcpt', '', 'UPI', 'Cr'], ['Sale', '1040/2026-27', 'Sales', 'Dr'],
    ]);
    expect(vendorBooks.totals.debit).toEqual({ paise: E.account.debitTotal, text: '14160.00' });
    expect(vendorBooks.totals.credit).toEqual({ paise: E.account.creditTotal, text: '15500.00' });
    expect(vendorBooks.closing).toMatchObject({ side: 'Dr', text: 'Closing Balance : 1160.00 Dr', amount: { paise: E.account.closing } });
  });

  it('the company’s copy shows the same rows on the opposite sides and closes at 1160.00 Cr', () => {
    const company = buildLedgerSheet({ style: 'account', books: 'company', owner: PARTY, party: OWNER, period: PERIOD, opening: -E.account.opening, entries });
    invariants(company);
    expect(company.opening.text).toBe('Opening Balance : 2500.00 Cr');
    expect(company.entries.map((e) => e.side)).toEqual(['Cr', 'Dr', 'Dr', 'Dr', 'Cr']);
    expect(company.entries.map((e) => [e.voucherType, e.particulars])).toEqual([['Purchase', 'Purchases'], ['Payment', 'MADE UP BANK 4444'], ['Dr Nt', 'Debit Note'], ['Payment', 'UPI'], ['Purchase', 'Purchases']]);
    expect(company.closing.text).toBe('Closing Balance : 1160.00 Cr');
    expect(company.totals.debit.paise).toBe(E.account.creditTotal);
    expect(company.totals.credit.paise).toBe(E.account.debitTotal);
    expect(company.entries.map((e) => e.balanceSide)).toEqual(vendorBooks.entries.map((e) => (e.balanceSide === 'Dr' ? 'Cr' : 'Dr')));
  });

  it('the tally style of a vendor too (staff may choose it): PURCHASES on the company’s books, SALES on the vendor’s', () => {
    const t = buildLedgerSheet({ style: 'tally', books: 'company', owner: OWNER, party: PARTY, period: PERIOD, opening: -E.account.opening, entries });
    invariants(t);
    expect(t.entries.map((e) => [e.particulars, e.voucherType])).toEqual([['PURCHASES', 'Purchase'], ['MADE UP BANK 4444', 'Payment'], ['DEBIT NOTE', 'Debit Note'], ['UPI', 'Payment'], ['PURCHASES', 'Purchase']]);
    expect(t.twoSided.opening).toMatchObject({ side: 'Cr' });
    expect(t.twoSided.closingRow).toMatchObject({ word: 'To' }); // credits exceed debits on the company's books: "To Closing Balance" in Debit
    const v = buildLedgerSheet({ style: 'tally', books: 'vendor', owner: PARTY, party: OWNER, period: PERIOD, opening: E.account.opening, entries });
    invariants(v);
    expect(v.entries[0]).toMatchObject({ particulars: 'SALES', voucherType: 'Sales', side: 'Dr' });
  });
});

describe('the builder: openings, zeros, order and widths', () => {
  const base = { owner: OWNER, party: PARTY, period: PERIOD };

  it('an opening balance of either sign, or none, in both styles', () => {
    for (const style of ['tally', 'account']) {
      const entries = [{ id: '1', at: day('2026-06-01'), kind: 'sale', amount: 100000, number: 'S1' }];
      const dr = buildLedgerSheet({ ...base, style, books: 'seller', opening: 50000, entries });
      const cr = buildLedgerSheet({ ...base, style, books: 'seller', opening: -50000, entries });
      const zero = buildLedgerSheet({ ...base, style, books: 'seller', opening: 0, entries });
      for (const s of [dr, cr, zero]) invariants(s);
      expect([dr.opening.side, cr.opening.side, zero.opening.side]).toEqual(['Dr', 'Cr', null]);
      expect([signedClosing(dr), signedClosing(cr), signedClosing(zero)]).toEqual([150000, 50000, 100000]);
      if (style === 'account') expect([dr.opening.text, cr.opening.text, zero.opening.text]).toEqual(['Opening Balance : 500.00 Dr', 'Opening Balance : 500.00 Cr', 'Opening Balance : 0.00']);
      else expect([dr.twoSided.opening.side, cr.twoSided.opening.side, zero.twoSided.opening]).toEqual(['Dr', 'Cr', null]);
    }
  });

  it('a credit opening that the debits overtake, and credits over debits ("To Closing Balance"), and a zero closing', () => {
    const credits = buildLedgerSheet({ ...base, style: 'tally', books: 'seller', opening: 0, entries: [{ id: '1', at: day('2026-06-01'), kind: 'receipt', amount: 70000, label: 'CASH' }, { id: '2', at: day('2026-06-02'), kind: 'sale', amount: 20000, number: 'S2' }] });
    invariants(credits);
    expect(credits.twoSided.closingRow).toEqual({ word: 'To', amount: { paise: 50000, text: '500.00' } });
    expect(credits.closing).toMatchObject({ side: 'Cr', amount: { paise: 50000 } });
    const even = buildLedgerSheet({ ...base, style: 'tally', books: 'seller', opening: 0, entries: [{ id: '1', at: day('2026-06-01'), kind: 'sale', amount: 70000, number: 'S3' }, { id: '2', at: day('2026-06-02'), kind: 'receipt', amount: 70000, label: 'CASH' }] });
    invariants(even);
    expect(even.twoSided.closingRow).toBeNull();
    expect(even.closing).toMatchObject({ side: null });
    expect(buildLedgerSheet({ ...base, style: 'account', books: 'seller', opening: 0, entries: even.entries.length ? [{ id: '1', at: day('2026-06-01'), kind: 'sale', amount: 1, number: 'x' }, { id: '2', at: day('2026-06-02'), kind: 'receipt', amount: 1, label: 'CASH' }] : [] }).closing.text).toBe('Closing Balance : 0.00');
  });

  it('an empty period says so (no opening, no entry); an opening alone is a sheet with a closing', () => {
    const empty = buildLedgerSheet({ ...base, style: 'tally', books: 'seller', opening: 0, entries: [] });
    invariants(empty);
    expect(empty.empty).toBe(true);
    const only = buildLedgerSheet({ ...base, style: 'account', books: 'seller', opening: 12345, entries: [] });
    invariants(only);
    expect(only.empty).toBe(false);
    expect(only.closing.text).toBe('Closing Balance : 123.45 Dr');
  });

  it('the all-time period says "Up to"; the date of an entry is its India day, ties keep the order they were saved in', () => {
    const s = buildLedgerSheet({ ...base, period: { from: null, to: '2027-01-02' }, style: 'tally', books: 'seller', opening: 0, entries: [
      { id: 'late', at: day('2026-07-01'), createdAt: new Date('2026-07-01T10:00:00Z'), kind: 'sale', amount: 100, number: 'L' },
      { id: 'early', at: new Date('2026-07-01T03:00:00+05:30'), createdAt: new Date('2026-07-01T05:00:00Z'), kind: 'receipt', amount: 50, label: 'CASH' },
      { id: 'night', at: new Date('2026-06-30T23:30:00Z'), createdAt: new Date('2026-06-30T23:30:00Z'), kind: 'sale', amount: 10, number: 'N' }, // 05:00 on 1 July in India
    ] });
    invariants(s);
    expect(s.period.label).toBe('Up to 2-Jan-27');
    expect(s.opening.dateText).toBe('');
    expect(s.entries.map((e) => e.id)).toEqual(['night', 'early', 'late']); // one India day (1 July); the order they were saved in
    expect(s.entries.map((e) => e.showDate)).toEqual([true, false, false]); // tally: the date prints once
    expect(s.entries.every((e) => e.date === '2026-07-01')).toBe(true);
  });

  it('amounts of ten lakh and more widen the three amount columns and narrow the Account column (never below 40 mm)', () => {
    expect(accountColumns([{ s: '1160.00 Dr' }])).toEqual([20, 17, 29, 59, 21, 21, 21]);
    const wide = accountColumns([{ s: '1000000.00 Dr' }]);
    expect(wide.slice(0, 3)).toEqual([20, 17, 29]);
    expect(wide[4]).toBeGreaterThan(21);
    expect(wide[4]).toBeLessThanOrEqual(27);
    expect(wide[4] * 2).toBe(Math.round(wide[4] * 2)); // half millimetres
    expect([wide[5], wide[6]]).toEqual([wide[4], wide[4]]);
    expect(wide[3]).toBe(188 - 66 - 3 * wide[4]); // the Account column gives up what the amounts take
    expect(wide.reduce((a, b) => a + b, 0)).toBe(188);
    const huge = accountColumns([{ s: '99999999999.00 Dr', bold: true }]);
    expect(huge.reduce((a, b) => a + b, 0)).toBe(188);
    expect(huge.slice(4)).toEqual([27, 27, 27]); // capped
    expect(huge[3]).toBeGreaterThanOrEqual(40);
    const s = buildLedgerSheet({ ...base, style: 'account', books: 'seller', opening: 0, entries: [{ id: '1', at: day('2026-06-01'), kind: 'sale', amount: 100000000, number: 'BIG' }] });
    expect(s.columns.mm).toEqual(wide);
    invariants(s);
  });

  it('a portal sheet has ids r1, r2… and no link; a staff sheet keeps the record’s id and link', () => {
    const entries = [{ id: '507f1f77bcf86cd799439011', at: day('2026-06-01'), kind: 'sale', amount: 100, number: 'S', link: { kind: 'invoice', id: '507f1f77bcf86cd799439011' } }, { id: '507f1f77bcf86cd799439012', at: day('2026-06-02'), kind: 'sale', amount: 100, number: 'S2', link: { kind: 'invoice', id: '507f1f77bcf86cd799439012' } }];
    const staff = buildLedgerSheet({ ...base, style: 'account', books: 'seller', opening: 0, entries });
    const portal = buildLedgerSheet({ ...base, style: 'account', books: 'seller', opening: 0, entries, portal: true });
    expect(staff.entries.map((e) => e.id)).toEqual(['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439012']);
    expect(staff.entries[0].link).toEqual({ kind: 'invoice', id: '507f1f77bcf86cd799439011' });
    expect(portal.entries.map((e) => e.id)).toEqual(['r1', 'r2']);
    expect(portal.entries.every((e) => e.link === null)).toBe(true);
    expect(JSON.stringify(portal)).not.toContain('507f1f77bcf86cd79943901');
  });

  it('names a credit note, a return and a shortage apart, in both styles', () => {
    const entries = ['credit_note', 'return', 'shortage'].map((kind, i) => ({ id: String(i), at: day(`2026-06-0${i + 1}`), kind, amount: 100, number: `CN${i}` }));
    const t = buildLedgerSheet({ ...base, style: 'tally', books: 'seller', opening: 1000, entries });
    const a = buildLedgerSheet({ ...base, style: 'account', books: 'seller', opening: 1000, entries });
    expect(t.entries.map((e) => [e.particulars, e.voucherType])).toEqual([['CREDIT NOTE', 'Credit Note'], ['SALES RETURN', 'Credit Note'], ['SHORTAGE', 'Credit Note']]);
    expect(a.entries.map((e) => [e.particulars, e.voucherType])).toEqual([['Credit Note', 'CrNt'], ['Sales Return', 'CrNt'], ['Shortage', 'CrNt']]);
    expect(t.entries.every((e) => e.side === 'Cr')).toBe(true);
  });

  it('the invariants hold on 120 made-up sheets of every style and book, with openings of both signs', () => {
    let state = 20270102;
    const rnd = (n) => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state % n; };
    const kinds = { seller: ['sale', 'receipt', 'credit_note', 'return', 'shortage'], vendor: ['purchase', 'payment', 'debit_note', 'credit_note'], company: ['purchase', 'payment', 'debit_note', 'credit_note'] };
    for (let i = 0; i < 120; i += 1) {
      const books = ['seller', 'vendor', 'company'][i % 3];
      const style = i % 2 ? 'tally' : 'account';
      const entries = Array.from({ length: rnd(14) }, (_, n) => ({
        id: `e${n}`, at: day(`2026-${String(4 + rnd(8)).padStart(2, '0')}-${String(1 + rnd(28)).padStart(2, '0')}`), createdAt: new Date(1.7e12 + rnd(1e6)),
        kind: kinds[books][rnd(kinds[books].length)], amount: 1 + rnd(3_000_000), number: `N${n}`, label: 'BANK',
      }));
      invariants(buildLedgerSheet({ ...base, style, books, opening: rnd(1_000_000) - 500_000, entries }));
    }
  });
});

// ----------------------------------------------------------------------------------------------------------------------------------
// receipts and labels
// ----------------------------------------------------------------------------------------------------------------------------------

describe('receipts: one line for one receipt, and the words on it', () => {
  it('a bank account is its bank NAME in capitals, cash is CASH, no account is the mode; never a number, an IFSC or the internal name', () => {
    const account = { kind: 'bank', bankName: COMPANY_BANK.bankName, name: 'Secret Person Savings', accountNo: COMPANY_BANK.accountNo, ifsc: COMPANY_BANK.ifsc };
    expect(receiptLabel({ account, mode: 'UPI' })).toBe('MADE UP BANK');
    expect(receiptLabel({ account: { kind: 'cash', bankName: '' }, mode: 'Cash' })).toBe('CASH');
    expect(receiptLabel({ account: null, mode: 'UPI' })).toBe('UPI');
    expect(receiptLabel({ account: undefined, mode: 'Cheque' })).toBe('CHEQUE');
    expect(receiptLabel({ account: { kind: 'bank' }, mode: 'Bank transfer' })).toBe('BANK TRANSFER'); // a bank with no bank name
    expect(receiptLabel({})).toBe('RECEIPT');
    for (const [k, v] of Object.entries(account)) if (k !== 'kind' && k !== 'bankName') expect(receiptLabel({ account, mode: 'UPI' })).not.toContain(v);
  });

  it('the vendor’s own bank: its bank name and the last four digits, else the mode; cash never shows a bank', () => {
    expect(vendorBankLabel({ bankName: 'Made Up Bank', last4: '4444' }, 'Bank transfer')).toBe('MADE UP BANK 4444');
    expect(vendorBankLabel({ bankName: 'Made Up Bank' }, 'UPI')).toBe('MADE UP BANK');
    expect(vendorBankLabel({ last4: '4444' }, 'Cheque')).toBe('CHEQUE');
    expect(vendorBankLabel(undefined, 'UPI')).toBe('UPI');
    expect(vendorBankLabel({ bankName: 'Made Up Bank', last4: '4444' }, 'Cash')).toBe('CASH');
  });

  it('a long bank name is cut to 40 characters (the last four digits of the vendor\u2019s own bank are kept), and the builder cuts any particulars the same way', () => {
    const long = 'The Extraordinarily Long Cooperative Bank Of Made Up Town Limited';
    expect(receiptLabel({ account: { kind: 'bank', bankName: long }, mode: 'UPI' }).length).toBeLessThanOrEqual(PARTICULARS_MAX);
    expect(receiptLabel({ account: { kind: 'bank', bankName: long }, mode: 'UPI' })).toMatch(/\.\.\.$/);
    const mine = vendorBankLabel({ bankName: long, last4: '4444' }, 'UPI');
    expect(mine.length).toBeLessThanOrEqual(PARTICULARS_MAX);
    expect(mine).toMatch(/\.\.\. 4444$/);
    const s = buildLedgerSheet({ style: 'account', books: 'seller', owner: OWNER, party: PARTY, period: PERIOD, opening: 0, entries: [{ id: '1', at: day('2026-06-01'), kind: 'receipt', amount: 100, label: 'X'.repeat(90) }] });
    expect(s.entries[0].particulars).toHaveLength(PARTICULARS_MAX);
  });

  it('rows a PaymentCheck lists are one receipt; so are rows with the same moment, mode, reference and account; an advance joins them', () => {
    const at = day('2026-04-15');
    const row = (id, amount, over = {}) => ({ id, at, createdAt: new Date(Number(id.slice(-1)) * 1000 + 1.7e12), amount, mode: 'UPI', reference: 'UTR-1', accountId: 'acc1', ...over });
    const grouped = groupPayments([row('p1', 500000), row('p2', 300000), row('p3', 200000, { reference: 'OTHER' })], [{ _id: 'chk1', paymentIds: ['p1', 'p2'] }]);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toMatchObject({ id: 'p1', ids: ['p1', 'p2'], checkId: 'chk1', amount: 800000, reference: 'UTR-1', mode: 'UPI', accountId: 'acc1' });
    expect(grouped[1]).toMatchObject({ id: 'p3', amount: 200000 });
    // No check at all (an older row): the same moment, mode, reference and account group; a different moment does not.
    const old = groupPayments([row('p1', 500000), row('p2', 300000), row('p3', 100, { at: day('2026-04-16') }), row('p4', 100, { mode: 'Cash' }), row('p5', 100, { accountId: null })]);
    expect(old.map((g) => g.amount)).toEqual([800000, 100, 100, 100]);
    // Two checks are two receipts even when the rows look alike.
    expect(groupPayments([row('p1', 100), row('p2', 100)], [{ _id: 'c1', paymentIds: ['p1'] }, { _id: 'c2', paymentIds: ['p2'] }])).toHaveLength(2);
    // An approved note (one row on its bill, one on account) is one line.
    const note = groupPayments([row('n1', 30000, { mode: 'Debit note', reference: 'DN/1', noteId: 'note1', kind: 'note' }), row('n2', 20000, { mode: 'Debit note', reference: 'DN/1', noteId: 'note1', kind: 'note', at: day('2026-04-16') })]);
    expect(note).toEqual([expect.objectContaining({ amount: 50000, kind: 'note', reference: 'DN/1' })]);
  });
});

describe('the period a query asks for', () => {
  it('a month, a financial year, two days, everything, or the current financial year by default', () => {
    expect(periodOf({ month: '2026-02' })).toMatchObject({ fromYmd: '2026-02-01', toYmd: '2026-02-28' });
    expect(periodOf({ month: '2028-02' })).toMatchObject({ fromYmd: '2028-02-01', toYmd: '2028-02-29' });
    expect(periodOf({ fy: 2026 })).toMatchObject({ fromYmd: '2026-04-01', toYmd: '2027-03-31' });
    expect(periodOf({ from: '2026-05-10', to: '2026-05-20' })).toMatchObject({ fromYmd: '2026-05-10', toYmd: '2026-05-20' });
    expect(periodOf({ to: '2026-05-20' })).toMatchObject({ fromYmd: '2026-04-01', toYmd: '2026-05-20' }); // `to` alone: from the start of that financial year
    expect(periodOf({ to: '2026-03-31' })).toMatchObject({ fromYmd: '2025-04-01', toYmd: '2026-03-31' });
    expect(periodOf({ all: true, to: '2026-05-20' })).toMatchObject({ fromYmd: null, from: null, toYmd: '2026-05-20' });
    const now = periodOf({});
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const [y, m] = today.split('-').map(Number);
    expect(now).toMatchObject({ fromYmd: `${m >= 4 ? y : y - 1}-04-01`, toYmd: today });
    expect(periodOf({ all: true }).from).toBeNull();
    // `to` is the first instant after the last day
    expect(periodOf({ from: '2026-05-10', to: '2026-05-20' }).to.toISOString()).toBe('2026-05-20T18:30:00.000Z');
  });
});

// ----------------------------------------------------------------------------------------------------------------------------------
// the books, through the routes
// ----------------------------------------------------------------------------------------------------------------------------------

describe('ledger sheets of the company’s books', () => {
  let org, tenantId, other, north, east, branchAdmin, sales, plain;
  let bank, distPartner, distLogin, distCustomer, dealerPartner, dealerCustomer, acme, bright, otherVendor, acmeLogin, brightLogin;
  let invA, invB, invP1, cnA;
  // Asks to keep the connection open: on this Windows machine a big body (a sheet of 5,000 entries is about 2 MB) sent to a client that asks the server to close the connection loses its tail and the connection resets after about 19 s (a plain Node server and client with no app code do the same; seen on the development machine only).
  const G = (path, who = org, query = {}) => api.get(`${V}${path}`).set(who.auth).set('Connection', 'keep-alive').query(query);
  const sheet = async (path, who = org, query = {}) => ok(await G(path, who, query));
  const phone = (() => { let n = 9100000000; return () => String((n += 1)); })();

  const customer = async (body) => ok(await api.post(`${V}/customers`).set(org.auth).send({ ...body, phone: phone(), ...(body.whatsapp ? { whatsapp: phone() } : {}) }), 201);
  const invoice = async (customerId, ymd, price, gstRate = 18) => ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId, date: dayIso(ymd), items: [{ name: 'Dome camera', qty: 1, unitPrice: price, gstRate }] }), 201);
  const receive = async (customerId, ymd, amount, docIds, extra = {}) => ok(await api.post(`${V}/billing/customers/${customerId}/receive`).set(org.auth).send({ amount, mode: 'Bank transfer', date: dayIso(ymd), accountId: bank.id, docIds, ...extra }), 201);
  const advance = (customerId, ymd, paise, extra = {}) => Payment.create({ tenantId, customerId, amount: paise, mode: 'UPI', receivedAt: day(ymd), accountId: null, ...extra });
  const login = async (path, name) => {
    const add = ok(await api.post(`${V}${path}`).set(org.auth).send({ name, email: `${name.toLowerCase().replace(/\W+/g, '.')}.${uniq()}@example.com` }), 201);
    const token = new URL(add.devInviteLink).searchParams.get('token');
    return { id: add.login.id, auth: bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken) };
  };
  const vendor = async (body) => ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ phone: phone(), ...body }), 201);
  const bill = async (vendorId, ymd, price, billNo, gstRate = 18) => ok(await api.post(`${V}/billing/purchases`).set(org.auth).send({ vendorId, billNo, date: dayIso(ymd), items: [{ name: 'Stock lot', qty: 1, unitPrice: price, gstRate }] }), 201);

  beforeAll(async () => {
    org = await newOrg('Ledger sheets');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    other = await newOrg('Another company');
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send(COMPANY));
    north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201);
    east = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' }), 201);
    branchAdmin = await addMember(org, 'branch_admin', { branchId: north.id });
    sales = await addMember(org, 'sales_executive');
    plain = await addMember(org, 'staff');
    // The company's bank account: its number, IFSC and internal name must never reach a ledger.
    bank = ok(await api.post(`${V}/billing/accounts`).set(org.auth).send({ name: 'Secret Person Savings', kind: 'bank', bankName: COMPANY_BANK.bankName, accountNo: COMPANY_BANK.accountNo, ifsc: COMPANY_BANK.ifsc, isDefault: true }), 201);

    // ---- Example 1: a distributor's account (tally), financial year 2026-27
    distCustomer = await customer({ ...DISTRIBUTOR });
    distPartner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: distCustomer.id, kind: 'distributor' }), 201);
    ok(await api.put(`${V}/billing/customers/${distCustomer.id}/profile`).set(org.auth).send({ openingBalance: 5000 }));
    invP1 = await invoice(distCustomer.id, '2026-02-10', 20000, 0);
    await receive(distCustomer.id, '2026-03-05', 17000, [invP1.id]);
    await advance(distCustomer.id, '2026-03-20', 500000, { reference: 'ADV-1', note: 'MARK-PAYMENT-NOTE advance' });
    invA = await invoice(distCustomer.id, '2026-04-12', 10000);
    await receive(distCustomer.id, '2026-04-15', 8000, [invP1.id, invA.id], { reference: 'UTR-APR15', note: 'MARK-RECEIPT-NOTE' });
    cnA = ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'credit_note', customerId: distCustomer.id, againstDocId: invA.id, issue: true, stockMode: 'none', date: dayIso('2026-04-20'), items: [{ name: 'Returned camera', qty: 1, unitPrice: 1000, gstRate: 18 }] }), 201);
    await ReturnNote.create({ tenantId, number: 'RN/2026-27/0001', kind: 'return', transferId: new mongoose.Types.ObjectId(), buyerId: new mongoose.Types.ObjectId(), creditNoteId: cnA.id, amount: 118000, state: 'accepted', reason: 'MARK-RETURN-REASON' });
    await advance(distCustomer.id, '2026-04-25', E.tally.advance, { reference: '', note: 'MARK-ADVANCE-NOTE' });
    invB = await invoice(distCustomer.id, '2026-04-28', 5000);
    await BillingDoc.updateOne({ tenantId, _id: invB.id }, { $set: { notes: 'MARK-DOC-NOTE' } });

    // ---- Example 2: how the closing relates to the credit tile and to aging (all time), a dealer
    dealerCustomer = await customer({ ...CUSTOMERS.local });
    dealerPartner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: dealerCustomer.id, kind: 'dealer' }), 201);
    ok(await api.put(`${V}/billing/customers/${dealerCustomer.id}/profile`).set(org.auth).send({ openingBalance: 5000 }));
    const x = await invoice(dealerCustomer.id, '2026-05-02', 10000);
    await invoice(dealerCustomer.id, '2026-05-03', 5000);
    await receive(dealerCustomer.id, '2026-05-10', 8000, [x.id], { mode: 'UPI', reference: 'UTR-X' });
    await advance(dealerCustomer.id, '2026-05-12', E.all.advance, { reference: 'ADV-2' });
    ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'credit_note', customerId: dealerCustomer.id, issue: true, stockMode: 'none', date: dayIso('2026-05-15'), items: [{ name: 'Price correction', qty: 1, unitPrice: 1000, gstRate: 18 }] }), 201);

    // ---- Example 3: a vendor's account (account style), financial year 2026-27
    acme = await vendor({ ...VENDOR, openingBalance: 1000 });
    const acme0 = await bill(acme.id, '2026-02-10', 4000, 'OLD-1', 0);
    ok(await api.post(`${V}/billing/purchases/${acme0.id}/payments`).set(org.auth).send({ amount: 2500, mode: 'Bank transfer', reference: 'UTR-OLD', paidAt: dayIso('2026-03-10') }), 201);
    const acme1 = await bill(acme.id, '2026-05-05', 10000, '1033/2026-27');
    ok(await api.post(`${V}/billing/purchases/${acme1.id}/payments`).set(org.auth).send({ amount: 10000, mode: 'Bank transfer', reference: 'UTR-ACME-1', paidAt: dayIso('2026-05-12'), note: 'MARK-VENDOR-PAYMENT-NOTE' }), 201);
    const dn = await VendorNote.create({ tenantId, number: 'DN/2026-27/0001', seq: 1, kind: 'debit_note', vendorId: acme.id, date: day('2026-05-20'), reason: 'MARK-NOTE-REASON damaged goods', taxable: 50000, gstRate: 0, amount: E.account.note, status: 'approved' });
    await VendorPayment.create({ tenantId, vendorId: acme.id, amount: E.account.note, mode: 'Debit note', reference: 'DN/2026-27/0001', paidAt: day('2026-05-20'), kind: 'note', noteId: dn._id, note: 'MARK-NOTE-REASON damaged goods' });
    ok(await api.post(`${V}/billing/vendor-payments`).set(org.auth).send({ vendorId: acme.id, amount: 5000, mode: 'UPI', reference: 'UTR-ADV', paidAt: dayIso('2026-05-28') }), 201);
    const acme2 = await bill(acme.id, '2026-05-30', 2000, '1040/2026-27');
    await Purchase.updateOne({ tenantId, _id: acme2.id }, { $set: { notes: 'MARK-PURCHASE-NOTES' } });

    // ---- a second vendor, one payment over two bills (one line), and a third that is somebody else's
    bright = await vendor({ ...VENDOR_SAME_STATE });
    const b1 = await bill(bright.id, '2026-06-01', 1000, 'B-1', 0);
    const b2 = await bill(bright.id, '2026-06-02', 2000, 'B-2', 0);
    ok(await api.post(`${V}/billing/vendors/${bright.id}/pay`).set(org.auth).send({ amount: 3000, mode: 'UPI', reference: 'UTR-B1', date: dayIso('2026-06-10'), docIds: [b1.id, b2.id] }), 201);
    otherVendor = ok(await api.post(`${V}/billing/vendors`).set(other.auth).send({ name: 'Foreign Vendor', phone: '9100009999' }), 201);

    distLogin = await login(`/partners/network/${distPartner.id}/logins`, 'Person at Summit');
    acmeLogin = await login(`/partners/vendor/${acme.id}/logins`, 'Person at Acme');
    brightLogin = await login(`/partners/vendor/${bright.id}/logins`, 'Person at Bright');
  }, 120000);

  // ------------------------------------------------------------------------------------------------ example 1
  it('example 1: a distributor’s tally account for the financial year, with the numbers of the design', async () => {
    const s = await sheet(`/billing/ledger/customer/${distCustomer.id}/sheet`, org, { fy: 2026 });
    invariants(s);
    expect(s).toMatchObject({ style: 'tally', books: 'seller', title: 'Ledger Account', period: { from: '2026-04-01', to: '2027-03-31', label: '1-Apr-26 to 31-Mar-27' } });
    expect(s.owner).toMatchObject({ name: COMPANY.legalName, addressLines: expect.arrayContaining(['12 Sample Road']) });
    expect(s.party).toMatchObject({ name: DISTRIBUTOR.company, phones: [DISTRIBUTOR.phone].length ? expect.any(Array) : [] });
    expect(s.opening).toMatchObject({ side: 'Dr', amount: { paise: E.tally.opening } });
    expect(s.entries.map((e) => [e.dateText, e.kind, e.particulars, e.voucherType])).toEqual([
      ['12-Apr-26', 'sale', 'SALES', 'Sales'],
      ['15-Apr-26', 'receipt', 'MADE UP BANK', 'Receipt'],
      ['20-Apr-26', 'return', 'SALES RETURN', 'Credit Note'],
      ['25-Apr-26', 'receipt', 'UPI', 'Receipt'],
      ['28-Apr-26', 'sale', 'SALES', 'Sales'],
    ]);
    expect(s.entries[0]).toMatchObject({ voucherNo: invA.number, debit: { paise: E.tally.invoiceA }, link: { kind: 'invoice', id: invA.id } });
    // one receipt of 8,000 over two invoices (two stored rows of 3,000 and 5,000) is ONE line
    expect(await Payment.countDocuments({ tenantId, customerId: distCustomer.id, receivedAt: day('2026-04-15') })).toBe(2);
    expect(s.entries[1]).toMatchObject({ credit: { paise: E.tally.receipt, text: '8,000.00' }, voucherNo: 'UTR-APR15' });
    expect(s.entries[2]).toMatchObject({ voucherNo: cnA.number, credit: { paise: E.tally.creditNote } });
    expect(s.entries[3]).toMatchObject({ credit: { paise: E.tally.advance }, voucherNo: '' }); // an advance is a receipt row
    expect(s.twoSided).toMatchObject({
      opening: { side: 'Dr', amount: { paise: 300000 } }, debitTotal: { paise: E.tally.debitTotal, text: '20,700.00' }, creditTotal: { paise: E.tally.creditTotal, text: '11,180.00' },
      closingRow: { word: 'By', amount: { paise: E.tally.closing, text: '9,520.00' } }, grand: { paise: E.tally.debitTotal },
    });
    // the closing is the balance the customer list and the credit tile show
    const bal = await customerBalance(tenantId, distCustomer.id);
    expect(bal.balance).toBe(E.tally.closing);
    expect(signedClosing(s)).toBe(bal.balance);
    expect(ok(await G('/billing/customers', org, { q: 'Summit' })).find((c) => c.id === distCustomer.id).balance).toBe(E.tally.closing);
  });

  it('the same account in the account style ends on the same closing, and a period ending earlier ends on that day’s balance', async () => {
    const a = await sheet(`/billing/ledger/customer/${distCustomer.id}/sheet`, org, { fy: 2026, style: 'account' });
    invariants(a);
    expect(a).toMatchObject({ style: 'account', title: 'Account Ledger', closing: { text: 'Closing Balance : 9520.00 Dr' }, opening: { text: 'Opening Balance : 3000.00 Dr' } });
    expect(a.entries.map((e) => [e.voucherType, e.particulars])).toEqual([['Sale', 'Sales'], ['Rcpt', 'MADE UP BANK'], ['CrNt', 'Sales Return'], ['Rcpt', 'UPI'], ['Sale', 'Sales']]);
    // up to the 20th of April: 3,000 + 11,800 − 8,000 − 1,180 = 5,620.00 Dr
    const mid = await sheet(`/billing/ledger/customer/${distCustomer.id}/sheet`, org, { from: '2026-04-01', to: '2026-04-20' });
    invariants(mid);
    expect(signedClosing(mid)).toBe(562000);
    expect(mid.entries).toHaveLength(3);
    // and from the 16th: the opening is everything before it
    const late = await sheet(`/billing/ledger/customer/${distCustomer.id}/sheet`, org, { from: '2026-04-16', to: '2026-04-30' });
    invariants(late);
    expect(signedOpening(late)).toBe(3000_00 + 11800_00 - 8000_00);
    expect(signedClosing(late)).toBe(E.tally.closing);
    const old = ok(await G(`/billing/ledger/customer/${distCustomer.id}`, org, { from: '2026-04-16', to: '2026-04-30' }));
    expect(old.closing).toBe(signedClosing(late));
    expect(old.opening).toBe(signedOpening(late));
  });

  // ------------------------------------------------------------------------------------------------ example 2
  it('example 2: the all-time closing is the customer’s balance, the credit tile and the customer list; and aging + opening − advance − unlinked credit note', async () => {
    const s = await sheet(`/billing/ledger/customer/${dealerCustomer.id}/sheet`, org, { all: 1 });
    invariants(s);
    expect(s.period).toMatchObject({ from: null, label: expect.stringMatching(/^Up to /) });
    expect(s.opening).toMatchObject({ side: 'Dr', amount: { paise: E.all.profileOpening }, dateText: '' });
    expect(signedClosing(s)).toBe(E.all.closing); // 11,520.00 Dr
    expect(s.entries.find((e) => e.kind === 'credit_note')).toMatchObject({ particulars: 'CREDIT NOTE', voucherType: 'Credit Note', side: 'Cr' }); // not linked to a return or a shortage note
    const bal = (await customerBalance(tenantId, dealerCustomer.id)).balance;
    expect(bal).toBe(E.all.closing);
    const tile = ok(await G('/finance/credit-accounts', org, { kind: 'company', limit: 100 })).items.find((r) => r.key === `company:${dealerPartner.id}`);
    expect(tile.outstanding).toBe(signedClosing(s));
    expect(ok(await G('/billing/customers', org, { q: 'Anand' })).find((c) => c.id === dealerCustomer.id).balance).toBe(signedClosing(s));
    const aging = ok(await G('/finance/aging', org, { side: 'receivable', limit: 100 })).items.find((r) => r.customerId === String(dealerCustomer.id));
    expect(aging.total).toBe(E.all.aging); // open invoices only: 3,800 + 5,900
    expect(aging.balance).toBe(signedClosing(s));
    // closing = aging total + profile opening − money on account − credit notes not linked to an invoice (never "closing = aging")
    expect(signedClosing(s)).toBe(aging.total + E.all.profileOpening - E.all.advance - E.all.creditNote);
    expect(signedClosing(s)).not.toBe(aging.total);
  });

  it('a credit note linked to a shortage note is labelled Shortage, one linked to a return note Return, in both styles', async () => {
    const c = await customer({ name: 'Short Buyer', company: 'Short Buyer Co' });
    await invoice(c.id, '2026-09-01', 10000, 0);
    const credit = async (ymd, price) => ok(await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'credit_note', customerId: c.id, issue: true, stockMode: 'none', date: dayIso(ymd), items: [{ name: 'Adjustment', qty: 1, unitPrice: price, gstRate: 0 }] }), 201);
    const short = await credit('2026-09-02', 100);
    const back = await credit('2026-09-03', 200);
    const plainNote = await credit('2026-09-04', 300);
    const note = (kind, n, creditNoteId, amount) => ReturnNote.create({ tenantId, number: `RN/2026-27/${n}`, kind, transferId: new mongoose.Types.ObjectId(), buyerId: new mongoose.Types.ObjectId(), creditNoteId, amount, state: 'accepted', reason: 'MARK-NOTE-REASON' });
    await note('shortage', '0101', short.id, 10000);
    await note('return', '0102', back.id, 20000);
    const t = await sheet(`/billing/ledger/customer/${c.id}/sheet`, org, { fy: 2026 });
    invariants(t);
    expect(t.entries.map((e) => [e.voucherNo, e.kind, e.particulars])).toEqual([[expect.any(String), 'sale', 'SALES'], [short.number, 'shortage', 'SHORTAGE'], [back.number, 'return', 'SALES RETURN'], [plainNote.number, 'credit_note', 'CREDIT NOTE']]);
    const a = await sheet(`/billing/ledger/customer/${c.id}/sheet`, org, { fy: 2026, style: 'account' });
    expect(a.entries.map((e) => e.particulars)).toEqual(['Sales', 'Shortage', 'Sales Return', 'Credit Note']);
    expect(signedClosing(t)).toBe(1000000 - 10000 - 20000 - 30000);
    expect(signedClosing(t)).toBe((await customerBalance(tenantId, c.id)).balance);
  });

  // ------------------------------------------------------------------------------------------------ example 3
  it('example 3: a vendor’s account, the company’s copy and the vendor’s copy', async () => {
    const theirs = await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { fy: 2026, books: 'vendor' });
    invariants(theirs);
    expect(theirs).toMatchObject({ style: 'account', books: 'vendor', title: 'Account Ledger', period: { label: 'From  01-04-2026 To 31-03-2027' }, opening: { text: 'Opening Balance : 2500.00 Dr' }, closing: { text: 'Closing Balance : 1160.00 Dr' } });
    expect(theirs.owner.name).toBe(VENDOR.company);
    expect(theirs.party.name).toBe(COMPANY.legalName);
    expect(theirs.entries.map((e) => [e.dateText, e.voucherType, e.voucherNo, e.particulars, e.debit?.text ?? '', e.credit?.text ?? '', e.balanceText])).toEqual([
      ['05-05-2026', 'Sale', '1033/2026-27', 'Sales', '11800.00', '', '14300.00 Dr'],
      ['12-05-2026', 'Rcpt', 'UTR-ACME-1', 'MADE UP BANK 4444', '', '10000.00', '4300.00 Dr'],
      ['20-05-2026', 'Dr Nt', 'DN/2026-27/0001', 'Debit Note', '', '500.00', '3800.00 Dr'],
      ['28-05-2026', 'Rcpt', 'UTR-ADV', 'MADE UP BANK 4444', '', '5000.00', '1200.00 Cr'],
      ['30-05-2026', 'Sale', '1040/2026-27', 'Sales', '2360.00', '', '1160.00 Dr'],
    ]);
    expect(theirs.totals).toEqual({ debit: { paise: E.account.debitTotal, text: '14160.00' }, credit: { paise: E.account.creditTotal, text: '15500.00' } });
    const bal = await vendorBalance(tenantId, acme.id);
    expect(bal.balance).toBe(E.account.closing);
    expect(signedClosing(theirs)).toBe(bal.balance);
    expect(ok(await G(`/billing/vendors/${acme.id}`)).balance ?? bal.balance).toBe(bal.balance);

    // the company's own copy: the opposite sides, its own voucher numbers, the paying account's bank NAME
    const ours = await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { fy: 2026 });
    invariants(ours);
    expect(ours).toMatchObject({ books: 'company', style: 'account', closing: { text: 'Closing Balance : 1160.00 Cr' }, opening: { text: 'Opening Balance : 2500.00 Cr' } });
    expect(ours.owner.name).toBe(COMPANY.legalName);
    expect(ours.party.name).toBe(VENDOR.company);
    expect(ours.entries.map((e) => [e.side, e.voucherType, e.particulars])).toEqual([['Cr', 'Purchase', 'Purchases'], ['Dr', 'Payment', 'MADE UP BANK'], ['Dr', 'Dr Nt', 'Debit Note'], ['Dr', 'Payment', 'MADE UP BANK'], ['Cr', 'Purchase', 'Purchases']]);
    expect(ours.entries[0].voucherNo).toMatch(/ \/ 1033\/2026-27$/); // the company's number, then the vendor's bill number
    expect(signedClosing(ours)).toBe(-E.account.closing);
    expect(ours.entries.map((e) => e.balance.paise)).toEqual(theirs.entries.map((e) => e.balance.paise));
    // the tally style is there for a vendor too when staff choose it
    const tally = await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { fy: 2026, style: 'tally' });
    invariants(tally);
    expect(tally.entries[0]).toMatchObject({ particulars: 'PURCHASES', voucherType: 'Purchase' });
  });

  it('one payment over two bills is one line, in both copies', async () => {
    const theirs = await sheet(`/billing/ledger/vendor/${bright.id}/sheet`, org, { fy: 2026, books: 'vendor' });
    invariants(theirs);
    expect(await VendorPayment.countDocuments({ tenantId, vendorId: bright.id })).toBe(2);
    expect(theirs.entries.map((e) => [e.voucherType, e.voucherNo, e.credit?.text ?? '', e.debit?.text ?? ''])).toEqual([['Sale', 'B-1', '', '1000.00'], ['Sale', 'B-2', '', '2000.00'], ['Rcpt', 'UTR-B1', '3000.00', '']]);
    expect(theirs.entries[2].particulars).toBe('MADE UP BANK 6666');
    expect(signedClosing(theirs)).toBe(0);
    const ours = await sheet(`/billing/ledger/vendor/${bright.id}/sheet`, org, { fy: 2026 });
    invariants(ours);
    expect(ours.entries).toHaveLength(3);
    expect(ours.closing).toMatchObject({ side: null, text: 'Closing Balance : 0.00' });
  });

  it('periods: a month, all time, the default, and only one way to pick at a time', async () => {
    const june = await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { month: '2026-06', books: 'vendor' });
    invariants(june);
    expect(june.entries).toEqual([]);
    expect(june.empty).toBe(false);
    expect(june.opening.text).toBe('Opening Balance : 1160.00 Dr');
    expect(june.closing.text).toBe('Closing Balance : 1160.00 Dr');
    const all = await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { all: 1, books: 'vendor' });
    invariants(all);
    expect(all.opening.text).toBe('Opening Balance : 1000.00 Dr'); // the vendor's opening balance from its profile
    expect(all.entries.map((e) => e.voucherNo)).toEqual(['OLD-1', 'UTR-OLD', '1033/2026-27', 'UTR-ACME-1', 'DN/2026-27/0001', 'UTR-ADV', '1040/2026-27']);
    expect(signedClosing(all)).toBe(E.account.closing);
    const def = await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { books: 'vendor' });
    invariants(def);
    expect(def.period.from).toMatch(/-04-01$/);
    expect(def.period.to).toBe(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
    for (const query of [{ month: '2026-06', fy: 2026 }, { month: '2026-06', from: '2026-06-01' }, { fy: 2026, to: '2026-09-30' }, { all: 1, from: '2026-06-01' }, { all: 1, fy: 2026 }, { month: '2026-06', to: '2026-06-20' }]) {
      const r = await G(`/billing/ledger/vendor/${acme.id}/sheet`, org, query);
      refused(r, 422);
      expect(JSON.stringify(r.body)).toMatch(/Choose one way to pick the period/);
    }
    refused(await G(`/billing/ledger/vendor/${acme.id}/sheet`, org, { from: '2026-02-30' }), 422);
    refused(await G(`/billing/ledger/vendor/${acme.id}/sheet`, org, { month: '2026-13' }), 422);
    refused(await G(`/billing/ledger/vendor/${acme.id}/sheet`, org, { from: '2026-06-10', to: '2026-06-01' }), 400);
    refused(await G(`/billing/ledger/vendor/${acme.id}/sheet`, org, { style: 'grid' }), 422);
    refused(await G(`/billing/ledger/customer/${distCustomer.id}/sheet`, org, { fy: 1999 }), 422);
  });

  it('deleted payments and cancelled bills are not in the ledger, and the closing still equals the balance', async () => {
    const c = await customer({ name: 'Tiny Buyer', company: 'Tiny Buyer Co' });
    const inv = await invoice(c.id, '2026-07-01', 1000, 0);
    const kept = await advance(c.id, '2026-07-02', 10000);
    const gone = await advance(c.id, '2026-07-03', 40000, { docId: inv.id });
    const before = await sheet(`/billing/ledger/customer/${c.id}/sheet`, org, { fy: 2026 });
    expect(before.entries.map((e) => e.kind)).toEqual(['sale', 'receipt', 'receipt']);
    expect(signedClosing(before)).toBe(100000 - 10000 - 40000);
    await Payment.updateOne({ tenantId, _id: gone._id }, { $set: { deletedAt: new Date() } });
    const after = await sheet(`/billing/ledger/customer/${c.id}/sheet`, org, { fy: 2026 });
    invariants(after);
    expect(after.entries.map((e) => e.kind)).toEqual(['sale', 'receipt']);
    expect(signedClosing(after)).toBe(100000 - 10000);
    expect(signedClosing(after)).toBe((await customerBalance(tenantId, c.id)).balance);
    expect(kept.amount).toBe(10000);
    // a service-ticket payment with no invoice is not part of the billing ledger (customerBalances leaves it out too)
    await Payment.create({ tenantId, customerId: c.id, amount: 5000, mode: 'Cash', serviceId: new mongoose.Types.ObjectId(), receivedAt: day('2026-07-05') });
    const svc = await sheet(`/billing/ledger/customer/${c.id}/sheet`, org, { fy: 2026 });
    expect(svc.entries).toHaveLength(2);
    expect(signedClosing(svc)).toBe(100000 - 10000);
    // a cancelled purchase is left out of a vendor's account
    const v = await vendor({ name: 'Cancel Vendor' });
    const p1 = await bill(v.id, '2026-07-01', 1000, 'C-1', 0);
    const p2 = await bill(v.id, '2026-07-02', 2000, 'C-2', 0);
    ok(await api.post(`${V}/billing/purchases/${p2.id}/cancel`).set(org.auth));
    const vs = await sheet(`/billing/ledger/vendor/${v.id}/sheet`, org, { fy: 2026 });
    invariants(vs);
    expect(vs.entries.map((e) => e.voucherNo)).toEqual([expect.stringContaining(p1.number)]);
    expect(signedClosing(vs)).toBe(-(await vendorBalance(tenantId, v.id)).balance);
  });

  // ------------------------------------------------------------------------------------------------ branches
  it('a branch-held user, and the Super Admin viewing a branch, get the same closing as everybody (the whole account)', async () => {
    const want = E.tally.closing;
    // the bills of the account are filed under the East branch, the customer under none
    await BillingDoc.updateMany({ tenantId, customerId: distCustomer.id }, { $set: { branchId: east.id } });
    await Purchase.updateMany({ tenantId, vendorId: acme.id }, { $set: { branchId: east.id } });
    await VendorPayment.updateMany({ tenantId, vendorId: acme.id }, { $set: { branchId: east.id } });
    const path = `/billing/ledger/customer/${distCustomer.id}/sheet`;
    const whole = await sheet(path, org, { fy: 2026 });
    const asNorth = ok(await G(path, branchAdmin, { fy: 2026 }));
    const viewEast = ok(await api.get(`${V}${path}`).set(org.auth).set('X-Branch', east.id).query({ fy: 2026 }));
    const viewNorth = ok(await api.get(`${V}${path}`).set(org.auth).set('X-Branch', north.id).query({ fy: 2026 }));
    for (const s of [whole, asNorth, viewEast, viewNorth]) {
      invariants(s);
      expect(signedClosing(s)).toBe(want);
      expect(s.entries).toHaveLength(5);
      expect(s.opening.amount.paise).toBe(E.tally.opening);
    }
    expect(asNorth).toEqual(whole);
    // a vendor's account the same way
    const vpath = `/billing/ledger/vendor/${acme.id}/sheet`;
    const vWhole = await sheet(vpath, org, { fy: 2026, books: 'vendor' });
    const vNorth = ok(await G(vpath, branchAdmin, { fy: 2026, books: 'vendor' }));
    const vEast = ok(await api.get(`${V}${vpath}`).set(org.auth).set('X-Branch', north.id).query({ fy: 2026, books: 'vendor' }));
    for (const s of [vWhole, vNorth, vEast]) {
      invariants(s);
      expect(signedClosing(s)).toBe(E.account.closing);
      expect(s.entries).toHaveLength(5);
    }
    expect(vNorth).toEqual(vWhole);
  });

  // ------------------------------------------------------------------------------------------------ what never appears
  it('no account number, IFSC, internal account name or note text is anywhere in a sheet; the bank name is', async () => {
    const BAD = [...SECRETS, 'accountEnc'];
    const sheets = [
      await sheet(`/billing/ledger/customer/${distCustomer.id}/sheet`, org, { fy: 2026 }),
      await sheet(`/billing/ledger/customer/${distCustomer.id}/sheet`, org, { all: 1, style: 'account' }),
      await sheet(`/billing/ledger/customer/${dealerCustomer.id}/sheet`, org, { all: 1 }),
      await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { all: 1 }),
      await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { all: 1, books: 'vendor', style: 'tally' }),
      await sheet('/portal/vendor/statement/sheet', acmeLogin, { all: 1 }),
    ];
    for (const s of sheets) {
      const json = JSON.stringify(s);
      for (const bad of BAD) expect(json, bad).not.toContain(bad);
    }
    expect(JSON.stringify(sheets[0])).toContain('MADE UP BANK');
    expect(JSON.stringify(sheets[3])).toContain('MADE UP BANK');
    // the vendor's own copy shows the vendor's own bank name and the last four digits only
    expect(JSON.stringify(sheets[5])).toContain('MADE UP BANK 4444');
  });

  // ------------------------------------------------------------------------------------------------ permissions and other people
  it('who may ask: billing.view for a customer, vendors.view for a vendor, nobody without a login or outside the company', async () => {
    const c = `/billing/ledger/customer/${distCustomer.id}/sheet`;
    const v = `/billing/ledger/vendor/${acme.id}/sheet`;
    refused(await api.get(`${V}${c}`), 401);
    refused(await api.get(`${V}${v}`), 401);
    expect(ok(await G(c, sales, { fy: 2026 })).entries).toHaveLength(5); // billing.view
    refused(await G(v, sales), 403); // no vendors.view
    expect(ok(await G(v, branchAdmin, { fy: 2026 })).books).toBe('company'); // vendors.view
    refused(await G(c, plain), 403);
    refused(await G(v, plain), 403);
    // another company's records are not there
    refused(await G(`/billing/ledger/vendor/${otherVendor.id}/sheet`, org), 404);
    refused(await G(`/billing/ledger/customer/${new mongoose.Types.ObjectId()}/sheet`, org), 404);
    refused(await G(`/billing/ledger/customer/not-an-id/sheet`, org), 422);
    refused(await G(`/billing/ledger/customer/${distCustomer.id}/sheet`, other), 404);
    // partner logins are not staff
    refused(await G(c, distLogin), 403);
    refused(await G(v, acmeLogin), 403);
  });

  it('the portal rules cover the vendor’s two routes', () => {
    for (const end of ['sheet', 'pdf']) expect(ruleFor('GET', `/portal/vendor/statement/${end}`)?.need).toEqual(['money.view']);
  });

  it('a vendor sees its own account only, in its own books and the account layout, whatever it asks for', async () => {
    const mine = await sheet('/portal/vendor/statement/sheet', acmeLogin, { fy: 2026 });
    invariants(mine);
    expect(mine).toMatchObject({ style: 'account', books: 'vendor', closing: { text: 'Closing Balance : 1160.00 Dr' }, opening: { text: 'Opening Balance : 2500.00 Dr' } });
    expect(mine.owner.name).toBe(VENDOR.company);
    expect(mine.party.name).toBe(COMPANY.legalName);
    expect(mine.entries.map((e) => e.id)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
    expect(mine.entries.every((e) => e.link === null)).toBe(true);
    expect(JSON.stringify(mine)).not.toContain(String(acme.id));
    const staff = await sheet(`/billing/ledger/vendor/${acme.id}/sheet`, org, { fy: 2026, books: 'vendor' });
    const strip = (s) => ({ ...s, entries: s.entries.map((e) => { const rest = { ...e }; delete rest.id; delete rest.link; return rest; }) });
    expect(strip(mine)).toEqual(strip(staff));
    // nothing in the query turns it into the company's copy, the tally style, or another vendor's account
    const forged = await sheet('/portal/vendor/statement/sheet', acmeLogin, { fy: 2026, books: 'company', style: 'tally' });
    expect(forged).toEqual(mine);
    refused(await G('/portal/vendor/statement/sheet', acmeLogin, { fy: 2026, vendorId: String(bright.id) }), 404);
    refused(await G('/portal/vendor/statement/sheet', acmeLogin, { fy: 2026, id: String(otherVendor.id) }), 404);
    expect(ok(await G('/portal/vendor/statement/sheet', acmeLogin, { fy: 2026, vendorId: String(acme.id) })).closing.text).toBe(mine.closing.text);
    // the other vendor has a different account; the grouped payment is one line
    const theirs = await sheet('/portal/vendor/statement/sheet', brightLogin, { fy: 2026 });
    invariants(theirs);
    expect(theirs.owner.name).toBe(VENDOR_SAME_STATE.company);
    expect(theirs.entries).toHaveLength(3);
    expect(JSON.stringify(theirs)).not.toContain('Acme');
    // a distributor has no vendor ledger, and a vendor no staff route
    refused(await G('/portal/vendor/statement/sheet', distLogin), 403);
    refused(await G('/portal/vendor/statement/sheet', org), 403);
    refused(await G('/portal/vendor/statement/sheet', acmeLogin, { month: '2026-06', fy: 2026 }), 422);
  });

  // ------------------------------------------------------------------------------------------------ the PDFs
  it('the PDF routes draw the same sheet: headers, file name, the bank name and never a number or a note', async () => {
    const res = await binary(G(`/billing/ledger/customer/${distCustomer.id}/pdf`, org, { fy: 2026 }));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/application\/pdf/);
    expect(res.headers['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const text = pdfText(res.body);
    expect(text).toContain('Ledger Account');
    expect(text).toContain(COMPANY.legalName);
    expect(text).toContain(DISTRIBUTOR.company);
    expect(text).toMatch(/MOB : \d+/); // the party's phone, as the tally prints it
    expect(text).toContain('MADE UP BANK');
    expect(text).toContain('9,520.00');
    for (const bad of SECRETS) expect(text, bad).not.toContain(bad);
    const dl = await binary(G(`/billing/ledger/customer/${distCustomer.id}/pdf`, org, { fy: 2026, download: 1, style: 'account' }));
    expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect(pdfText(dl.body)).toContain('Closing Balance : 9520.00 Dr');

    const vendorPdf = await binary(G(`/billing/ledger/vendor/${acme.id}/pdf`, org, { fy: 2026 }));
    expect(vendorPdf.status).toBe(200);
    expect(pdfText(vendorPdf.body)).toContain('1160.00 Cr');

    const mine = await binary(G('/portal/vendor/statement/pdf', acmeLogin, { fy: 2026 }));
    expect(mine.status).toBe(200);
    expect(mine.headers['content-disposition']).toMatch(/^inline; filename="[A-Za-z0-9_-]+\.pdf"$/);
    expect(mine.headers['cache-control']).toBe('private, no-store');
    const theirs = pdfText(mine.body);
    expect(theirs).toContain('Closing Balance : 1160.00 Dr');
    expect(theirs).toContain('MADE UP BANK 4444');
    for (const bad of SECRETS) expect(theirs, bad).not.toContain(bad);
    // the same guards as the sheet routes
    refused(await G(`/billing/ledger/vendor/${acme.id}/pdf`, sales), 403);
    refused(await G('/portal/vendor/statement/pdf', distLogin), 403);
    refused(await G('/portal/vendor/statement/pdf', acmeLogin, { vendorId: String(bright.id) }), 404);
    refused(await G(`/billing/ledger/customer/${distCustomer.id}/pdf`, org, { fy: 2026, month: '2026-05' }), 422);
  });

  // ------------------------------------------------------------------------------------------------ the size limit
  it('a sheet of 5,000 entries is built; one of 5,001 is refused with "Choose a shorter period"', async () => {
    const many = async (name, n) => {
      const c = await customer({ name, company: name });
      await BillingDoc.insertMany(Array.from({ length: n }, (_, i) => ({
        tenantId, type: 'invoice', number: `${name.slice(0, 3)}/${String(i + 1).padStart(5, '0')}`, seq: i + 1, customerId: c.id, customerSnapshot: { name },
        items: [{ name: 'Camera', qty: 1, unitPrice: 100 }], totals: { grandTotal: 100 }, status: 'Unpaid', date: new Date(day('2026-08-10').getTime() + Math.floor(i / 100) * 86400000 + (i % 100) * 1000),
      })));
      return c;
    };
    expect(MAX_ENTRIES).toBe(5000);
    const fits = await many('Fits Exactly', MAX_ENTRIES);
    const s = await sheet(`/billing/ledger/customer/${fits.id}/sheet`, org, { fy: 2026 });
    expect(s.entries).toHaveLength(MAX_ENTRIES);
    expect(signedClosing(s)).toBe(MAX_ENTRIES * 100);
    expect(s.entries[4999].balance.paise).toBe(500000);
    const over = await many('Over By One', MAX_ENTRIES + 1);
    const r = await G(`/billing/ledger/customer/${over.id}/sheet`, org, { fy: 2026 });
    refused(r, 422);
    expect(r.body.error.message).toMatch(/Choose a shorter period/);
    refused(await G(`/billing/ledger/customer/${over.id}/pdf`, org, { fy: 2026 }), 422);
    // a shorter period of the same account is fine
    const part = await sheet(`/billing/ledger/customer/${over.id}/sheet`, org, { from: '2026-08-10', to: '2026-08-10' });
    expect(part.entries.length).toBeGreaterThan(0);
    expect(part.entries.length).toBeLessThanOrEqual(MAX_ENTRIES);
  }, 120000);
});

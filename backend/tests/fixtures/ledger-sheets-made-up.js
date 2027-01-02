import { inr, plain, tallyDate, dmy } from '../../src/modules/billing-plus/pdf-kit.js';
import { GSTIN } from './supplier-made-up.js';

/**
 * MADE-UP LedgerSheets (design B.3) for the tests of the ledger PDFs (ledger-layout) and, later, of the screens: a tiny test-only builder
 * that does the arithmetic the real builder (ledger-sheets/sheet.js) does, so a renderer can be tried on any size and shape of sheet
 * without a database. Nothing here is real: no name, number, address, phone or bank belongs to any company or person.
 *
 *   makeSheet({ style, books, entries, opening, ... }) -> LedgerSheet
 *     entries: [{ date: 'yyyy-mm-dd', kind, amount (paise), label?, voucherNo? }] in date order
 *       kind: 'sale' | 'receipt' | 'credit_note' | 'return' | 'shortage' | 'debit_note' | 'purchase' | 'payment'
 *     opening: the balance before the period in paise, + = Dr (the books' owner is owed), - = Cr
 *   manyEntries(n) -> n made-up entries (a sale and a receipt on alternate rows, two to a day)
 */

export const OWNER = { name: 'Made Up Traders Private Limited', addressLines: ['12 Sample Street,', 'Model Nagar Third Main Road', 'Testville - 600001'], email: 'accounts@madeup.example', phones: ['9000000011'], gstin: GSTIN.company };
export const PARTY = { name: 'Acme Distributors', addressLines: ['Plot 7 , Sample Industrial Estate,', 'Testpur Town, Sample District,', 'Exampleland- 560001'], email: '', phones: ['9000000001', '9000000002'], gstin: '' };

// Dr (the books' owner is owed) or Cr, by books and kind: the table of B.11.3
const DR_KINDS = {
  seller: ['sale'],
  vendor: ['purchase', 'sale'],
  company: ['payment', 'debit_note', 'credit_note'],
};
export const sideOf = (books, kind) => (DR_KINDS[books].includes(kind) ? 'Dr' : 'Cr');

const LABELS = {
  tally: {
    sale: ['SALES', 'Sales'], purchase: ['PURCHASE', 'Purchase'], receipt: ['MADE UP BANK', 'Receipt'], payment: ['MADE UP BANK', 'Payment'],
    credit_note: ['CREDIT NOTE', 'Credit Note'], return: ['SALES RETURN', 'Credit Note'], shortage: ['SHORTAGE', 'Credit Note'], debit_note: ['DEBIT NOTE', 'Debit Note'],
  },
  account: {
    sale: ['Sales', 'Sale'], purchase: ['Purchase', 'Purch'], receipt: ['MADE UP BANK 7301', 'Rcpt'], payment: ['MADE UP BANK 7301', 'Rcpt'],
    credit_note: ['Credit Note', 'CrNt'], return: ['Sales Return', 'CrNt'], shortage: ['Shortage', 'CrNt'], debit_note: ['Debit Note', 'DrNt'],
  },
};

const mm = (s) => Math.ceil((String(s).length * 4.45 + 6.8) / (72 / 25.4) * 2) / 2; // a made-up width rule: about 4.45 pt a character at 8 pt bold

/** The widening of B.3.3: the three amount columns grow to the widest amount + 2.4 mm (at most 30 mm), the Account column gives the room (at least 40 mm). */
function accountColumns(texts) {
  const need = Math.max(0, ...texts.map(mm));
  const amount = need > 21 ? Math.min(30, need) : 21;
  const account = Math.max(40, 59 - 3 * (amount - 21));
  const rest = 188 - 20 - 17 - 29 - 3 * amount;
  return [20, 17, 29, rest > account ? rest : account, amount, amount, amount];
}

export function makeSheet({ style = 'tally', books = 'seller', entries = [], opening = 0, from = '2026-04-01', to = '2027-03-31', owner = OWNER, party = PARTY } = {}) {
  const tally = style === 'tally';
  const text = tally ? inr : plain;
  const money = (p) => ({ paise: p, text: text(p) });
  const signed = (side, p) => (side === 'Dr' ? p : -p);
  let run = opening;
  let prevDay = null;
  let debit = 0;
  let credit = 0;
  const out = entries.map((e, i) => {
    const side = e.side || sideOf(books, e.kind);
    // the vendor's own copy calls the company's purchase bill its "Sale" (B.11.3)
    const [particulars, voucherType] = style === 'account' && books === 'vendor' && e.kind === 'purchase' ? ['Sales', 'Sale'] : LABELS[style][e.kind];
    run += signed(side, e.amount);
    if (side === 'Dr') debit += e.amount; else credit += e.amount;
    const abs = Math.abs(run);
    const balanceSide = run === 0 ? null : run > 0 ? 'Dr' : 'Cr';
    const row = {
      id: `r${i + 1}`,
      date: e.date,
      dateText: tally ? tallyDate(e.date) : dmy(e.date),
      showDate: tally ? e.date !== prevDay : true,
      side,
      kind: e.kind,
      particulars: e.label ?? particulars,
      voucherType: e.type ?? voucherType,
      voucherNo: e.voucherNo ?? (e.kind === 'receipt' || e.kind === 'payment' ? String(100 + i) : `INV-${1000 + i}/26-27`),
      debit: side === 'Dr' ? money(e.amount) : null,
      credit: side === 'Cr' ? money(e.amount) : null,
      balance: money(abs),
      balanceSide,
      balanceText: tally ? '' : `${plain(abs)}${balanceSide ? ` ${balanceSide}` : ''}`,
      link: null,
    };
    prevDay = e.date;
    return row;
  });
  const closingPaise = run;
  const closingAbs = Math.abs(closingPaise);
  const closingSide = closingPaise === 0 ? null : closingPaise > 0 ? 'Dr' : 'Cr';
  const openAbs = Math.abs(opening);
  const openSide = opening === 0 ? null : opening > 0 ? 'Dr' : 'Cr';
  const empty = !opening && !out.length;
  const sheet = {
    version: 1,
    style,
    books,
    title: tally ? 'Ledger Account' : 'Account Ledger',
    owner,
    party,
    period: { from, to, label: tally ? `${tallyDate(from)} to ${tallyDate(to)}` : `From  ${dmy(from)} To ${dmy(to)}` },
    opening: {
      amount: money(openAbs),
      side: openSide,
      dateText: tally ? tallyDate(from) : dmy(from),
      text: tally ? '' : `Opening Balance : ${plain(openAbs)}${openSide ? ` ${openSide}` : ''}`,
    },
    entries: out,
    totals: { debit: money(debit), credit: money(credit) },
    closing: { amount: money(closingAbs), side: closingSide, text: `Closing Balance : ${plain(closingAbs)}${closingSide ? ` ${closingSide}` : ''}` },
    twoSided: null,
    empty,
  };
  if (!tally) {
    sheet.columns = { mm: accountColumns([...out.flatMap((r) => [r.debit?.text, r.credit?.text, r.balanceText]), sheet.totals.debit.text, sheet.totals.credit.text].filter(Boolean)) };
  } else {
    const debitTotal = Math.max(opening, 0) + debit;
    const creditTotal = Math.max(-opening, 0) + credit;
    sheet.twoSided = {
      opening: opening === 0 ? null : { side: openSide, amount: money(openAbs) },
      debitTotal: money(debitTotal),
      creditTotal: money(creditTotal),
      closingRow: debitTotal === creditTotal ? null : { word: debitTotal > creditTotal ? 'By' : 'To', amount: money(Math.abs(debitTotal - creditTotal)) },
      grand: money(Math.max(debitTotal, creditTotal)),
    };
  }
  return sheet;
}

/** `n` made-up entries of a distributor's account in date order: a sale, then a receipt, two to a day, amounts between 1,000.00 and 10,000.00. */
export function manyEntries(n, { start = Date.UTC(2026, 3, 1), books = 'seller' } = {}) {
  const sale = books === 'company' ? 'purchase' : books === 'vendor' ? 'purchase' : 'sale';
  const pay = books === 'seller' ? 'receipt' : 'payment';
  return Array.from({ length: n }, (_, i) => ({
    date: new Date(start + Math.floor(i / 2) * 86400000).toISOString().slice(0, 10),
    kind: i % 2 === 0 ? sale : pay,
    amount: 100000 + ((i * 7919) % 900000),
  }));
}

/** The worked example 1 of design B.11.4 (made-up numbers): a distributor's account in tally style, opening 3,000.00 Dr, debits over credits. */
export function example1() {
  return makeSheet({
    style: 'tally',
    books: 'seller',
    opening: 300000,
    entries: [
      { date: '2026-04-12', kind: 'sale', amount: 1180000, voucherNo: 'INV-1001/26-27' },
      { date: '2026-04-15', kind: 'receipt', amount: 800000, voucherNo: '5001' },
      { date: '2026-04-20', kind: 'return', amount: 118000, voucherNo: 'CN-21/26-27' },
      { date: '2026-04-25', kind: 'receipt', amount: 200000, label: 'UPI', voucherNo: '' },
      { date: '2026-04-28', kind: 'sale', amount: 590000, voucherNo: 'INV-1002/26-27' },
    ],
  });
}

/** The worked example 3 of B.11.4: a vendor's account in account style, opening 2,500.00 Dr, the vendor's copy. */
export function example3(books = 'vendor') {
  return makeSheet({
    style: 'account',
    books,
    opening: 250000,
    entries: [
      { date: '2026-05-05', kind: 'purchase', amount: 1180000, voucherNo: '2041/2026-27' },
      { date: '2026-05-12', kind: 'payment', amount: 1000000, voucherNo: '812' },
      { date: '2026-05-20', kind: 'debit_note', amount: 50000, voucherNo: 'DN-7' },
      { date: '2026-05-28', kind: 'payment', amount: 500000, voucherNo: '' },
      { date: '2026-05-30', kind: 'purchase', amount: 236000, voucherNo: '2077/2026-27' },
    ],
    from: '2026-04-01',
    to: '2027-03-31',
  });
}

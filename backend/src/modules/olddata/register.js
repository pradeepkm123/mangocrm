import crypto from 'node:crypto';
import { csvKey } from '../../services/helpers.js';
import { LIMITS } from './catalog.js';
import { parseMoney, parseDate } from './parse.js';

/**
 * Reading a sheet into rows of the register of old records (invoices, payment receipts, ledger lines). Pure: it looks at the cells
 * and says, row by row, what would be stored or why not. Nothing is guessed: a date or an amount that could mean two things is a row
 * error (parse.js), and nothing is stored until the person commits.
 */

/** Usual names of each column (matched with case, spaces and punctuation ignored, like the billing import); the person can re-match any. */
const PARTY = ['party', 'partyname', 'customer', 'customername', 'client', 'clientname', 'name', 'billto', 'buyer', 'vendor', 'vendorname', 'supplier', 'account', 'accountname', 'ledger', 'ledgername', 'receivedfrom', 'paidby'];
const ALIASES = {
  invoice: {
    date: ['date', 'invoicedate', 'billdate', 'dated', 'docdate'],
    number: ['number', 'invoiceno', 'invoicenumber', 'billno', 'billnumber', 'invno', 'invoice', 'no'],
    partyName: PARTY,
    description: ['description', 'details', 'narration', 'particulars', 'remarks', 'item', 'items'],
    amount: ['amount', 'total', 'invoiceamount', 'billamount', 'grandtotal', 'value', 'netamount', 'invoicevalue'],
    status: ['status', 'paymentstatus'],
  },
  receipt: {
    date: ['date', 'receiptdate', 'paymentdate', 'paiddate', 'dated', 'receiveddate'],
    number: ['number', 'receiptno', 'receiptnumber', 'voucherno', 'reference', 'referenceno', 'refno', 'chequeno', 'utr', 'transactionid', 'no'],
    partyName: PARTY,
    description: ['description', 'details', 'narration', 'mode', 'paymentmode', 'remarks', 'particulars'],
    amount: ['amount', 'received', 'amountreceived', 'paid', 'amountpaid', 'value', 'total'],
    status: ['status'],
  },
  ledger: {
    date: ['date', 'txndate', 'transactiondate', 'voucherdate', 'valuedate'],
    number: ['number', 'voucherno', 'vchno', 'vouchernumber', 'reference', 'referenceno', 'refno', 'chequeno', 'no'],
    partyName: PARTY,
    description: ['description', 'narration', 'particulars', 'details', 'remarks'],
    debit: ['debit', 'dr', 'debitamount', 'withdrawal', 'withdrawals', 'paymentsout'],
    credit: ['credit', 'cr', 'creditamount', 'deposit', 'deposits', 'receipts'],
    status: ['status'],
  },
};

export const LABELS = {
  date: 'Date', number: 'Number or reference', partyName: 'Party', description: 'Description', amount: 'Amount', debit: 'Debit', credit: 'Credit', status: 'Status',
};
/** Fields a row cannot do without (a ledger line needs a debit or a credit: checked on the row). */
const REQUIRED = { invoice: ['date', 'amount'], receipt: ['date', 'amount'], ledger: ['date'] };
export const MATCHED_BY = 'kind, date, number, party and amount (and the description, for a line with no number)';

export const fieldList = (kind) => Object.keys(ALIASES[kind]).map((key) => ({ key, label: LABELS[key], required: REQUIRED[kind].includes(key) }));

/** The headings of the sheet as the matching sees them: { key, label, index } with repeats left out. */
export function headerList(headers) {
  const labels = headers.map((h) => String(h ?? '').trim());
  const out = [];
  labels.forEach((label, index) => {
    const key = csvKey(label);
    if (key && !out.some((h) => h.key === key)) out.push({ key, label, index });
  });
  return out;
}

/** Field → the heading it is read from: the one the person picked (`mapping`: '' = none), else the first usual name the sheet has. */
export function matchColumns(kind, list, mapping = {}) {
  const have = new Set(list.map((h) => h.key));
  const used = {};
  for (const [field, names] of Object.entries(ALIASES[kind])) {
    if (Object.hasOwn(mapping, field)) {
      const k = csvKey(mapping[field] || '');
      used[field] = k && have.has(k) ? k : null;
    } else used[field] = names.find((n) => have.has(n)) ?? null;
  }
  return used;
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
/**
 * Same kind, date, number, party and amount: the same old record. A line with no number (a bank statement, a cash book) has nothing
 * else to tell it from another of the same day and amount, so what it says (the description) is part of its identity: two payments
 * of the same amount on one day are two records, not a repeat. A line with a number is identified as before.
 */
export function dedupeKey(r) {
  const money = r.kind === 'ledger' ? `${r.debit ?? ''}:${r.credit ?? ''}` : String(r.amount ?? '');
  const parts = [r.kind, r.date, norm(r.number), norm(r.partyName), money];
  if (!norm(r.number)) parts.push(norm(r.description));
  return crypto.createHash('sha256').update(parts.join('|')).digest('hex');
}

const clip = (v, max) => (v.length > max ? v.slice(0, max) : v);

/**
 * Every row of the sheet, read: { row (the sheet's own number), data (what the cells said, by field), errors, notes, record, key }.
 * `record` (and `key`) only when the row is good. `body`: the rows after the headings, `rowNumbers` theirs.
 */
export function planRegister(kind, { headers, body, rowNumbers }, { mapping, negatives = false, date1904 = false, now = new Date() } = {}) {
  const list = headerList(headers);
  const used = matchColumns(kind, list, mapping);
  const at = (field) => list.find((h) => h.key === used[field])?.index;
  const rows = body.map((cells, i) => {
    const cell = (field) => {
      const idx = at(field);
      return idx === undefined ? '' : String(cells[idx] ?? '').trim();
    };
    const data = {};
    for (const field of Object.keys(used)) if (used[field] && cell(field) !== '') data[field] = clip(cell(field), 200);
    const errors = [];
    const notes = [];
    const rec = { kind };
    const d = parseDate(cell('date'), { date1904, now });
    if (!d.ok) errors.push(`${LABELS.date}: ${d.error}`);
    else if (!d.date) errors.push(`${LABELS.date}: This row has no date`);
    else rec.date = d.date;

    const money = (field, { allowNegative }) => {
      const r = parseMoney(cell(field), { allowNegative });
      if (!r.ok) { errors.push(`${LABELS[field]}: ${r.error}`); return undefined; }
      return r.paise;
    };
    if (kind === 'ledger') {
      rec.debit = money('debit', { allowNegative: negatives });
      rec.credit = money('credit', { allowNegative: negatives });
      if (rec.debit === null && rec.credit === null && !errors.some((e) => /^(Debit|Credit):/.test(e))) errors.push(`${LABELS.debit} or ${LABELS.credit}: This row has neither`);
    } else {
      rec.amount = money('amount', { allowNegative: false });
      if (rec.amount === null) errors.push(`${LABELS.amount}: This row has no amount`);
    }
    for (const [field, max] of [['number', LIMITS.reference], ['partyName', LIMITS.partyName], ['description', 300], ['status', 40]]) {
      const v = cell(field);
      if (field === 'number' && v.length > max) errors.push(`${LABELS.number}: More than ${max} characters`);
      else {
        if (v.length > max) notes.push(`${LABELS[field]} was cut to ${max} characters`);
        rec[field] = clip(v, max);
      }
    }
    if (!rec.number && !rec.partyName && !rec.description) errors.push('Write at least a number, a party or a description on each row');
    if (errors.length) return { row: rowNumbers[i], data, errors, notes, record: null, key: null };
    // Fields a row does not have are left out (an invoice has no debit).
    for (const f of ['amount', 'debit', 'credit']) if (rec[f] === undefined || rec[f] === null) delete rec[f];
    return { row: rowNumbers[i], data, errors, notes, record: rec, key: dedupeKey({ ...rec, debit: rec.debit ?? null, credit: rec.credit ?? null }) };
  });
  return { list, used, rows };
}

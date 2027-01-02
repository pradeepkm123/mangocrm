import { BillingDoc, Customer, Payment } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { asCompany } from '../../utils/tenantContext.js';
import { findParty, findScoped } from '../../services/helpers.js';
import { customerBalances, LEDGER_PAYMENT, vendorBalances } from '../billing-plus/balances.js';
import { customerIdentity, tenantIdentity, vendorIdentity } from '../billing-plus/identity.js';
import { Purchase, Vendor, VendorPayment } from '../billing-plus/model.js';
import { ledgerFileName, ledgerPdf } from '../billing-plus/pdf-ledger.js';
import { ymdBounds } from '../billing-plus/util.js';
import { me } from '../partners/common.js';
import { ReturnNote } from '../partners/model.js';
import { accountsFor, checksFor, groupPayments, receiptLabel, vendorBankLabel } from './receipts.js';
import { buildLedgerSheet, MAX_ENTRIES, signedClosing } from './sheet.js';

/**
 * The ledger sheets (design B.3, B.11): the reader of the books. It does NOT build on customerLedger / vendorLedger: their rows carry no
 * payment id, account or bill number, and for a branch-held user they narrow the documents by branch but not the payments, so a branch view
 * would not add up. Every record is read again here, each `allBranches`, with the same filters as customerBalances / vendorBalances
 * (billing-plus/balances.js), so the sheet always ends on the true balance of the account.
 *
 * What is NEVER read: Payment.note, BillingDoc.notes, VendorPayment.note, VendorNote.reason, Purchase.notes, BillingAccount.accountNo / ifsc /
 * name (only `kind` and `bankName` of an account), the vendor's encrypted account (only its bank name and last four digits).
 */

const ALL_BRANCHES = { allBranches: true };
/** Payment rows one period may hold before the sheet is refused (a receipt over many invoices is several rows, grouped into one entry). */
const PAY_ROWS_MAX = 20000;

const tooLong = () => new ApiError(422, 'VALIDATION_ERROR', `Choose a shorter period: this ledger has more than ${MAX_ENTRIES.toLocaleString('en-IN')} entries in the period you chose.`);

const lastDayOf = (ym) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
};
/** 1 April of the financial year that day falls in. */
const fyStartOf = (ymd) => {
  const [y, m] = ymd.split('-').map(Number);
  return `${m >= 4 ? y : y - 1}-04-01`;
};

/**
 * The period a query asks for (already checked by validators.js: one way only), as `{ from, to, fromYmd, toYmd }`: `from` the first
 * instant (null = from the beginning), `to` the first instant AFTER the last day (`[from, to)`), the two days as plain 'YYYY-MM-DD'.
 * Default: the current financial year up to today.
 */
export function periodOf(q = {}) {
  let { from, to } = q;
  if (q.month) { from = `${q.month}-01`; to = lastDayOf(q.month); }
  else if (q.fy != null) { from = `${q.fy}-04-01`; to = `${q.fy + 1}-03-31`; }
  // `to` alone: from the start of the financial year that day is in.
  else if (to && !from && !q.all) from = fyStartOf(to);
  return ymdBounds({ from, to }, { defaultFrom: q.all ? null : 'fy' });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the customer's account (books 'seller')
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The entries of one customer's account in the period and the balance it starts from, read as the company's books of it:
 * invoices and bills of supply (a sale), credit notes (a return or a shortage when a ReturnNote points to it), and receipts (one entry
 * for one receipt, whatever number of invoices it paid, an advance included). The caller has proved the customer is its own.
 * @param {object} ctx
 * @param {{ _id: any }} customer
 * @param {{ from: Date|null, to: Date }} range `[from, to)`
 * @returns {Promise<{ entries: import('./sheet.js').RawEntry[], opening: number }>} opening positive = the customer owes
 */
export async function loadCustomerAccount(ctx, customer, { from, to }) {
  const t = { tenantId: ctx.tenantId, customerId: customer._id };
  const dr = { ...(from ? { $gte: from } : {}), $lt: to };
  const [docs, pays, before] = await Promise.all([
    BillingDoc.find({ ...t, type: { $in: ['invoice', 'credit_note'] }, status: { $nin: ['Cancelled', 'Draft'] }, date: dr })
      .select('type number date createdAt totals.grandTotal').sort({ date: 1, createdAt: 1 }).limit(MAX_ENTRIES + 1).setOptions(ALL_BRANCHES).lean(),
    Payment.find({ ...t, ...LEDGER_PAYMENT, receivedAt: dr })
      .select('amount mode reference receivedAt createdAt accountId').sort({ receivedAt: 1, createdAt: 1 }).limit(PAY_ROWS_MAX + 1).lean(),
    customerBalances(ctx, [customer._id], from ? { before: from } : {}),
  ]);
  if (docs.length > MAX_ENTRIES || pays.length > PAY_ROWS_MAX) throw tooLong();
  const credits = docs.filter((d) => d.type === 'credit_note').map((d) => d._id);
  const [notes, checks] = await Promise.all([
    credits.length ? ReturnNote.find({ tenantId: ctx.tenantId, creditNoteId: { $in: credits } }).select('creditNoteId kind').lean() : [],
    checksFor(ctx.tenantId, 'receipt', pays.map((p) => p._id)),
  ]);
  const returned = new Map(notes.map((n) => [String(n.creditNoteId), n.kind]));
  const receipts = groupPayments(pays.map((p) => ({ id: String(p._id), at: p.receivedAt, createdAt: p.createdAt, amount: p.amount, mode: p.mode, reference: p.reference, accountId: p.accountId, kind: 'payment' })), checks);
  if (docs.length + receipts.length > MAX_ENTRIES) throw tooLong();
  const accounts = await accountsFor(ctx.tenantId, receipts.map((g) => g.accountId));

  const entries = [
    ...docs.map((d) => {
      const kind = d.type === 'invoice' ? 'sale' : returned.get(String(d._id)) === 'shortage' ? 'shortage' : returned.get(String(d._id)) === 'return' ? 'return' : 'credit_note';
      return { id: String(d._id), at: d.date, createdAt: d.createdAt, kind, amount: d.totals?.grandTotal || 0, number: d.number, link: { kind: 'invoice', id: String(d._id) } };
    }),
    ...receipts.map((g) => ({
      id: g.id, at: g.at, createdAt: g.createdAt, kind: 'receipt', amount: g.amount, number: g.reference,
      label: receiptLabel({ account: accounts.get(g.accountId), mode: g.mode }), link: { kind: 'payment', id: g.id },
    })),
  ];
  const row = before.get(String(customer._id));
  return { entries, opening: from ? row?.balance ?? 0 : row?.opening ?? 0 };
}

/** What the account really owes at the end of the period (the balance helper the credit tile and the customer list use), positive = the customer owes. */
const customerBalanceAt = async (ctx, customer, to) => (await customerBalances(ctx, [customer._id], { before: to })).get(String(customer._id))?.balance ?? 0;

// ---------------------------------------------------------------------------------------------------------------------------------
// the vendor's account (books 'vendor' and 'company')
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The entries of one vendor's account in the period and the balance it starts from, in one of the two books:
 * 'vendor' (the vendor's own: its sale to the company is Dr) or 'company' (the company's: a purchase is Cr). Purchase bills, payments
 * (one entry for one payment, whatever number of bills it paid, an advance included) and approved debit and credit notes.
 * `opening` is signed in the book's direction (positive = Dr). The caller has proved the vendor is its own.
 * @param {object} ctx
 * @param {{ _id: any, bank?: { bankName?: string, last4?: string } }} vendor
 * @param {{ from: Date|null, to: Date }} range `[from, to)`
 * @param {{ books: 'vendor'|'company', portal?: boolean }} opts `portal`: a vendor's own request (the payment checks are read as the company: only ids of its own payments go in)
 */
export async function loadVendorAccount(ctx, vendor, { from, to }, { books, portal = false }) {
  const t = { tenantId: ctx.tenantId, vendorId: vendor._id };
  const dr = { ...(from ? { $gte: from } : {}), $lt: to };
  const [bills, pays, before] = await Promise.all([
    Purchase.find({ ...t, status: { $ne: 'Cancelled' }, date: dr }).select('number billNo date createdAt totals.grandTotal').sort({ date: 1, createdAt: 1 }).limit(MAX_ENTRIES + 1).setOptions(ALL_BRANCHES).lean(),
    VendorPayment.find({ ...t, paidAt: dr }).select('amount mode reference paidAt createdAt accountId kind noteId').sort({ paidAt: 1, createdAt: 1 }).limit(PAY_ROWS_MAX + 1).setOptions(ALL_BRANCHES).lean(),
    vendorBalances(ctx, [vendor._id], from ? { before: from } : {}),
  ]);
  if (bills.length > MAX_ENTRIES || pays.length > PAY_ROWS_MAX) throw tooLong();
  const ids = pays.filter((p) => p.kind !== 'note').map((p) => p._id);
  const checks = portal ? await asCompany(() => checksFor(ctx.tenantId, 'vendor', ids)) : await checksFor(ctx.tenantId, 'vendor', ids);
  const groups = groupPayments(pays.map((p) => ({ id: String(p._id), at: p.paidAt, createdAt: p.createdAt, amount: p.amount, mode: p.mode, reference: p.reference, accountId: p.accountId, noteId: p.noteId, kind: p.kind === 'note' ? 'note' : 'payment' })), checks);
  if (bills.length + groups.length > MAX_ENTRIES) throw tooLong();
  // The company's own copy names the account it paid from; the vendor's copy names the vendor's own bank (never a company account).
  const accounts = books === 'company' ? await accountsFor(ctx.tenantId, groups.map((g) => g.accountId)) : new Map();

  const entries = [
    ...bills.map((b) => ({
      id: String(b._id), at: b.date, createdAt: b.createdAt, kind: 'purchase', amount: b.totals?.grandTotal || 0,
      // The vendor prints its own invoice number; the company's copy prints its own voucher number, then the vendor's bill number when it differs.
      number: books === 'vendor' ? b.billNo || b.number : b.billNo && b.billNo !== b.number ? `${b.number} / ${b.billNo}` : b.number,
      link: { kind: 'purchase', id: String(b._id) },
    })),
    ...groups.map((g) => {
      if (g.kind === 'note') return { id: g.id, at: g.at, createdAt: g.createdAt, kind: /^debit/i.test(g.mode) ? 'debit_note' : 'credit_note', amount: g.amount, number: g.reference, link: { kind: 'payment', id: g.id } };
      return {
        id: g.id, at: g.at, createdAt: g.createdAt, kind: 'payment', amount: g.amount, number: g.reference, link: { kind: 'payment', id: g.id },
        label: books === 'vendor' ? vendorBankLabel(vendor.bank, g.mode) : receiptLabel({ account: accounts.get(g.accountId), mode: g.mode }),
      };
    }),
  ];
  const row = before.get(String(vendor._id));
  const balance = from ? row?.balance ?? 0 : row?.opening ?? 0; // positive = the company owes the vendor
  return { entries, opening: books === 'company' ? -balance : balance };
}

/** What the company really owes the vendor at the end of the period, in the book's direction (positive = Dr). */
async function vendorBalanceAt(ctx, vendor, to, books) {
  const balance = (await vendorBalances(ctx, [vendor._id], { before: to })).get(String(vendor._id))?.balance ?? 0;
  return books === 'company' ? -balance : balance;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the checked sheet
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * Builds the sheet and proves it ends on the true balance of the account (B.11.5): the closing must equal what the balance helper says at
 * the end of the period. Should a payment land between the reads it is built once more; a sheet that still does not add up is never sent.
 * @param {() => Promise<object>} make reads the records and returns the sheet
 * @param {() => Promise<number>} expected the true balance at the end of the period, in the sheet's direction
 */
export async function checkedSheet(make, expected, context = {}) {
  let sheet;
  let want;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    sheet = await make();
    want = await expected();
    if (signedClosing(sheet) === want) return sheet;
  }
  logger.error({ ...context, closing: signedClosing(sheet), expected: want }, 'ledger sheet: the closing does not match the account balance');
  throw new ApiError(500, 'LEDGER_MISMATCH', 'This ledger could not be laid out because its closing balance does not match the account balance, so nothing was printed. Please try again, and tell support if it keeps happening.');
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the three sheets
// ---------------------------------------------------------------------------------------------------------------------------------

/** A customer's (a distributor's or dealer's) account with the company, for the company's staff: tally by default. */
export async function customerSheet(ctx, customerId, q = {}) {
  const customer = await findParty(Customer, ctx, customerId);
  const range = periodOf(q);
  const [owner, party] = [(await tenantIdentity(ctx)).ledger, customerIdentity(customer).ledger];
  return checkedSheet(async () => {
    const { entries, opening } = await loadCustomerAccount(ctx, customer, range);
    return buildLedgerSheet({ style: q.style || 'tally', books: 'seller', owner, party, period: { from: range.fromYmd, to: range.toYmd }, opening, entries });
  }, () => customerBalanceAt(ctx, customer, range.to), { customerId: String(customer._id) });
}

/** A vendor's account, for the company's staff: the account style, in the company's books unless `books=vendor` asks for the vendor's copy. */
export async function vendorSheet(ctx, vendorId, q = {}) {
  const vendor = await findParty(Vendor, ctx, vendorId);
  const range = periodOf(q);
  const books = q.books === 'vendor' ? 'vendor' : 'company';
  const company = (await tenantIdentity(ctx)).ledger;
  const theirs = vendorIdentity(vendor).ledger;
  return checkedSheet(async () => {
    const { entries, opening } = await loadVendorAccount(ctx, vendor, range, { books });
    return buildLedgerSheet({
      style: q.style || 'account', books, owner: books === 'vendor' ? theirs : company, party: books === 'vendor' ? company : theirs,
      period: { from: range.fromYmd, to: range.toYmd }, opening, entries,
    });
  }, () => vendorBalanceAt(ctx, vendor, range.to, books), { vendorId: String(vendor._id), books });
}

/**
 * A vendor's own ledger in its portal: the account style in the VENDOR's books, whatever the query says. The vendor is the one the login
 * belongs to (never taken from the request); the ids of the entries are 'r1', 'r2'... and no entry carries a link.
 */
export async function vendorPortalSheet(ctx, q = {}) {
  const p = me(ctx, 'vendor');
  const vendor = await findScoped(Vendor, ctx, String(p.vendorId));
  const range = periodOf(q);
  const company = (await tenantIdentity(ctx)).ledger;
  const theirs = vendorIdentity(vendor).ledger;
  return checkedSheet(async () => {
    const { entries, opening } = await loadVendorAccount(ctx, vendor, range, { books: 'vendor', portal: true });
    return buildLedgerSheet({ style: 'account', books: 'vendor', owner: theirs, party: company, period: { from: range.fromYmd, to: range.toYmd }, opening, entries, portal: true });
  }, () => vendorBalanceAt(ctx, vendor, range.to, 'vendor'), { vendorId: String(vendor._id), books: 'vendor' });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the same sheets as a PDF (billing-plus/pdf-ledger.js draws exactly what the sheet says and adds nothing up)
// ---------------------------------------------------------------------------------------------------------------------------------

/** A sheet as a PDF: { buffer, name } (the name is letters, digits, "_" and "-" only; routes hand both to utils/pdf-reply.js sendPdf). */
export async function pdfOf(sheet) {
  return { buffer: await ledgerPdf(sheet), name: ledgerFileName(sheet) };
}
export const customerPdf = async (ctx, customerId, q = {}) => pdfOf(await customerSheet(ctx, customerId, q));
export const vendorPdf = async (ctx, vendorId, q = {}) => pdfOf(await vendorSheet(ctx, vendorId, q));
export const vendorPortalPdf = async (ctx, q = {}) => pdfOf(await vendorPortalSheet(ctx, q));

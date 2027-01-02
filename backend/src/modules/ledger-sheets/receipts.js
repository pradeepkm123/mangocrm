import { BillingAccount } from '../billing-plus/model.js';
import { PaymentCheck } from '../payproof/model.js';
import { clipText } from './sheet.js';

/**
 * Receipts and payments in a ledger: one line for one receipt, and the words on it (design B.11.1 and B.11.2).
 *
 * The CRM stores one `Payment` row PER INVOICE that a receipt paid (billing-plus/spread.js: identical mode, reference, date and
 * account, plus one more row for the part left on account), and the same for a payment to a vendor (`VendorPayment`). The rows
 * that belong together are listed in one `PaymentCheck.paymentIds` (kind 'receipt' for a customer, 'vendor' for a vendor), so a
 * ledger groups by that check first. A row no check lists (an older row, or one a script made) is grouped by
 * (exact moment, mode, reference, account); an approved debit or credit note (`VendorPayment` kind 'note', one row on its bill and
 * one on account) by the note it belongs to.
 */

const text = (v) => (v == null ? '' : String(v).trim());

/**
 * The words that stand for the account the money went into, on every copy of a ledger (company staff, distributor, dealer):
 *  - a bank account with a bank name: the bank NAME in capitals;
 *  - a cash account: `CASH`;
 *  - no account (a payment between partners, an older row) or a bank account with no bank name: the payment mode in capitals
 *    (`UPI`, `CHEQUE`, `BANK TRANSFER`).
 * It NEVER returns an account number, an IFSC, the account's own internal `name` (it can carry a person's name) or a note: the
 * function is only given `kind` and `bankName`, and nothing else of the account is ever read for a ledger.
 * @param {{ account?: { kind?: string, bankName?: string } | null, mode?: string }} args
 */
export function receiptLabel({ account, mode } = {}) {
  const bank = text(account?.bankName);
  if (account?.kind === 'bank' && bank) return clipText(bank.toUpperCase());
  if (account?.kind === 'cash') return 'CASH';
  return clipText(text(mode).toUpperCase() || 'RECEIPT');
}

/**
 * What the vendor's own copy of its ledger shows as the account a payment went into: the vendor's own bank name and the last four
 * digits of its account when they are saved (`Vendor.bank.bankName`, `.last4`), else the payment mode. Cash never shows a bank.
 * @param {{ bankName?: string, last4?: string } | null | undefined} bank
 * @param {string} mode
 */
export function vendorBankLabel(bank, mode) {
  const m = text(mode);
  if (m.toLowerCase() === 'cash') return 'CASH';
  const name = text(bank?.bankName).toUpperCase();
  if (name) {
    const last4 = text(bank?.last4);
    // a long bank name is cut, never the last four digits
    return [last4 ? clipText(name, 40 - last4.length - 1) : clipText(name), last4].filter(Boolean).join(' ');
  }
  return clipText(m.toUpperCase() || 'PAYMENT');
}

/** Rows ordered by the moment, then by when they were saved, then by id (the first of a group is the earliest). */
const byTime = (a, b) => (+new Date(a.at) - +new Date(b.at)) || (+new Date(a.createdAt || 0) - +new Date(b.createdAt || 0)) || String(a.id).localeCompare(String(b.id));

/**
 * Groups payment rows into receipts (or payments, or notes).
 * @param {Array<{ id: string, at: Date, createdAt?: Date, amount: number, mode?: string, reference?: string, accountId?: any, noteId?: any, kind?: string }>} rows
 *   one per stored row, `id` the row's own id as text
 * @param {Array<{ _id: any, paymentIds?: any[] }>} checks the PaymentChecks that list any of these rows
 * @returns {Array<{ id: string, ids: string[], checkId: string | null, at: Date, createdAt: Date | undefined, amount: number, mode: string, reference: string, accountId: string | null, kind: string }>}
 *   one per receipt, in the order of its first row; `id` is the first row's id, `amount` the sum
 */
export function groupPayments(rows, checks = []) {
  const checkOf = new Map();
  for (const c of checks) for (const pid of c.paymentIds || []) if (!checkOf.has(String(pid))) checkOf.set(String(pid), String(c._id));
  const groups = new Map();
  for (const r of [...rows].sort(byTime)) {
    const check = checkOf.get(String(r.id)) || null;
    const key = check ? `check:${check}`
      : r.noteId ? `note:${r.noteId}`
        : `row:${+new Date(r.at)}|${text(r.mode)}|${text(r.reference).toUpperCase()}|${r.accountId || ''}`;
    let g = groups.get(key);
    if (!g) {
      g = { id: String(r.id), ids: [], checkId: check, at: r.at, createdAt: r.createdAt, amount: 0, mode: text(r.mode), reference: text(r.reference), accountId: r.accountId ? String(r.accountId) : null, kind: r.kind || 'payment' };
      groups.set(key, g);
    }
    g.ids.push(String(r.id));
    g.amount += r.amount || 0;
  }
  return [...groups.values()];
}

/** The PaymentChecks that list any of these payment rows (ids only: a check holds flags and proofs that a ledger never reads). */
export async function checksFor(tenantId, kind, ids) {
  if (!ids.length) return [];
  return PaymentCheck.find({ tenantId, kind, paymentIds: { $in: ids } }).select('paymentIds').lean();
}

/** `{ kind, bankName }` of each account by id, closed accounts too. Nothing else of an account is read: never its number, IFSC or name. */
export async function accountsFor(tenantId, ids) {
  const list = [...new Set(ids.filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const rows = await BillingAccount.find({ tenantId, _id: { $in: list } }).setOptions({ withDeleted: true }).select('kind bankName').lean();
  return new Map(rows.map((a) => [String(a._id), { kind: a.kind, bankName: a.bankName }]));
}

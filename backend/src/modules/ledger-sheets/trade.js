import { Customer } from '../../models/index.js';
import { assertId } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { asCompany } from '../../utils/tenantContext.js';
import { customerBalances } from '../billing-plus/balances.js';
import { customerIdentity, tenantIdentity } from '../billing-plus/identity.js';
import { me, partnerBrief } from '../partners/common.js';
import { ReturnNote, TradeLink, TradePayment, TradeTransfer } from '../partners/model.js';
import { tradeStatement } from '../partners/trade.js';
import { receiptLabel } from './receipts.js';
import { checkedSheet, loadCustomerAccount, pdfOf, periodOf } from './service.js';
import { buildLedgerSheet, MAX_ENTRIES } from './sheet.js';

/**
 * The ledger of a distributor's or a dealer's own account, in its portal (design A.3, A.4, B.3, B.8, B.11): the tally layout of picture 91,
 * always in the books of the SELLER (a sale is Dr, a receipt and a credit is Cr), read for the partner the login belongs to and nobody else.
 *
 *   with=company (the default)   the partner's account with the company: what the company's staff see as the customer's ledger
 *                                (the company's letterhead on top, the partner's name under it)
 *   with=<partnerId>             a dealer's account with its distributor, or a distributor's account with one of its dealers: the
 *                                distributor is the seller (its letterhead on top), the dealer the account holder. Only for a real
 *                                ACTIVE trade link between the two; any other partner, a link that ended, or an id that is no partner is 404.
 *
 * The partner's own ids come from its login (`me(ctx, ...)`), never from the request; the other side is proved by the link before any
 * record of it is read. Company-level records (the customer account, the company's bank names, the identities) are read as the company
 * only AFTER that proof, for that one account. A portal sheet carries no record id ('r1', 'r2'...) and no link, and never a note, an
 * account number, an IFSC or anything of a third partner: the reader below selects only the fields a ledger prints.
 */

/** The only fields of a Customer a ledger header reads (never notes, tags, credit terms, owner, custom fields). */
const IDENTITY_FIELDS = 'name company email phone whatsapp gstin address city state pincode';

const noAccount = () => ApiError.notFound('No account with this partner');
const tooLong = () => new ApiError(422, 'VALIDATION_ERROR', `Choose a shorter period: this ledger has more than ${MAX_ENTRIES.toLocaleString('en-IN')} entries in the period you chose.`);

/** The printed identity of a trade partner: its customer record's identity fields, or just its name when it has no customer record. */
async function partnerIdentity(ctx, partnerId) {
  const tp = await partnerBrief(ctx.tenantId, partnerId);
  if (!tp) throw noAccount();
  const customer = tp.customerId
    ? await asCompany(() => Customer.findOne({ tenantId: ctx.tenantId, _id: tp.customerId }).select(IDENTITY_FIELDS).setOptions({ allBranches: true }).lean())
    : null;
  return customer ? customerIdentity(customer).ledger : { name: tp.name, addressLines: [], email: '', phones: [], gstin: '' };
}

/** The customer record's identity (the partner's own, or the one of the company's customer behind it). */
async function customerLedgerIdentity(ctx, customerId) {
  const customer = await asCompany(() => Customer.findOne({ tenantId: ctx.tenantId, _id: customerId }).select(IDENTITY_FIELDS).setOptions({ allBranches: true }).lean());
  if (!customer) throw ApiError.notFound('No account with the company');
  return customerIdentity(customer).ledger;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the account with the company
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The partner's own account with the company: the company's books of the partner's customer record. It is the same sheet the company's staff get
 * for that customer (tally), with ids and links taken out.
 */
export async function companySheet(ctx, q = {}) {
  const p = me(ctx, 'distributor', 'dealer');
  if (!p.customerId) throw ApiError.notFound('No account with the company');
  const customerId = assertId(String(p.customerId));
  const range = periodOf(q);
  const [owner, party] = await Promise.all([tenantIdentity(ctx).then((i) => i.ledger), customerLedgerIdentity(ctx, customerId)]);
  return asCompany(() => checkedSheet(
    async () => {
      const { entries, opening } = await loadCustomerAccount(ctx, { _id: customerId }, range);
      return buildLedgerSheet({ style: 'tally', books: 'seller', owner, party, period: { from: range.fromYmd, to: range.toYmd }, opening, entries, portal: true });
    },
    async () => (await customerBalances(ctx, [customerId], { before: range.to })).get(String(customerId))?.balance ?? 0,
    { partnerId: String(p.id), customerId: String(customerId), with: 'company' },
  ));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// the account between a distributor and one of its dealers
// ---------------------------------------------------------------------------------------------------------------------------------

/**
 * The two sides of the account asked for, after the link is proved: `{ sellerId, buyerId }` (the distributor sells to the dealer).
 * The link must exist between the caller and the other partner and be active; the caller's own kind decides who is who.
 */
async function sidesOf(ctx, p, withId) {
  const other = assertId(String(withId));
  const [distributorId, dealerId] = p.kind === 'dealer' ? [other, p.id] : [p.id, other];
  const link = await TradeLink.findOne({ tenantId: ctx.tenantId, distributorId, dealerId, active: true }).select('_id').lean();
  if (!link) throw noAccount();
  return { sellerId: distributorId, buyerId: dealerId, other };
}

/**
 * Every line of the account between a seller partner and a buyer partner, in the seller's books, and the balance it starts from:
 * sales (a sale that is not cancelled, a packed one included), payments (one record is one receipt, an advance included; a reversed one
 * is not there), and accepted returns and credited shortages. The same rows and filters as `tradeStatement` (partners/trade.js), which the
 * closing is checked against. The opening is everything dated before `from` (this account has no opening balance of its own).
 * Only `number`, `date`, `amount`, `mode` and `reference` are read: never a note, a reason, a credit override or a line.
 */
async function loadTradeAccount(ctx, sellerId, buyerId, { from, to }) {
  const t = { tenantId: ctx.tenantId, sellerId, buyerId };
  const [sales, pays, rets] = await Promise.all([
    TradeTransfer.find({ ...t, state: { $ne: 'cancelled' } }).select('number date createdAt totals.grandTotal').lean(),
    TradePayment.find({ ...t, reversedAt: null }).select('amount mode reference paidAt createdAt').lean(),
    ReturnNote.find({ ...t, state: 'accepted' }).select('number kind amount decidedAt createdAt updatedAt').lean(),
  ]);
  const rows = [
    ...sales.map((s) => ({ at: s.date, createdAt: s.createdAt, kind: 'sale', amount: s.totals?.grandTotal || 0, number: s.number })),
    ...pays.map((x) => ({
      at: x.paidAt, createdAt: x.createdAt, kind: 'receipt', amount: x.amount || 0, number: x.reference || '',
      // a payment between partners has no bank account: its words are the payment mode (UPI, CASH, BANK TRANSFER...)
      label: receiptLabel({ account: null, mode: x.mode }),
    })),
    ...rets.map((r) => ({ at: r.decidedAt || r.updatedAt || r.createdAt, createdAt: r.createdAt, kind: r.kind === 'shortage' ? 'shortage' : 'return', amount: r.amount || 0, number: r.number })),
  ];
  let opening = 0;
  const entries = [];
  for (const r of rows) {
    const at = new Date(r.at);
    if (from && at < from) opening += r.kind === 'sale' ? r.amount : -r.amount;
    else if (at < to) entries.push(r);
  }
  if (entries.length > MAX_ENTRIES) throw tooLong();
  return { entries, opening };
}

/** A dealer's account with its distributor, or a distributor's account with one of its dealers: the distributor is the seller. */
export async function partnerSheet(ctx, p, withId, q = {}) {
  const { sellerId, buyerId, other } = await sidesOf(ctx, p, withId);
  const range = periodOf(q);
  const [owner, party] = await Promise.all([partnerIdentity(ctx, sellerId), partnerIdentity(ctx, buyerId)]);
  return checkedSheet(
    async () => {
      const { entries, opening } = await loadTradeAccount(ctx, sellerId, buyerId, range);
      return buildLedgerSheet({ style: 'tally', books: 'seller', owner, party, period: { from: range.fromYmd, to: range.toYmd }, opening, entries, portal: true });
    },
    // what the statement of the same two partners says at the end of the period (the older code path the partner's statement screen uses)
    async () => (await tradeStatement(ctx, sellerId, buyerId, { to: range.toYmd })).closing,
    { partnerId: String(p.id), with: String(other) },
  );
}

// ---------------------------------------------------------------------------------------------------------------------------------
// what the routes call
// ---------------------------------------------------------------------------------------------------------------------------------

/** The ledger sheet of the caller's own account: `q.with` is 'company' (or absent) or the id of one linked partner. */
export async function tradeSheet(ctx, q = {}) {
  const p = me(ctx, 'distributor', 'dealer');
  if (!q.with || q.with === 'company') return companySheet(ctx, q);
  return partnerSheet(ctx, p, q.with, q);
}

/** The same sheet as a PDF: { buffer, name }. */
export async function tradePdf(ctx, q = {}) {
  return pdfOf(await tradeSheet(ctx, q));
}

import { Payment } from '../../models/index.js';
import { CreditApproval, VendorPayment } from '../billing-plus/model.js';
import { branchCustomerIds, customerBalances, vendorBalances, LEDGER_PAYMENT } from '../billing-plus/balances.js';
import { ymdBounds } from '../billing-plus/util.js';
import { VendorNote } from '../procure/models.js';
import { PaymentCheck, BankStatement } from '../payproof/model.js';
import { can } from '../../middleware/auth.js';
import { paymentBranchFilter } from '../../services/helpers.js';
import { asCompany } from '../../utils/tenantContext.js';
import { PartnerCreditRequest } from './model.js';
import { companyAccounts, networkAccounts, vendorAccounts } from './credit.js';
import { agingRows, totalsOf, BUCKETS } from './aging.js';

/**
 * The finance dashboard (docs/CHANNEL_NETWORK_PLAN.md G2; the brief's 10.1): what is owed to the
 * company and what it owes, overdue on both sides, money collected and paid in the period, advances
 * held either way, credit used of the limits given and taken, settlements waiting, the bank
 * statement last matched, and the network's own receivables shown apart. Every figure is worked out
 * from the books when asked; a block the person may not see is left out (null). Money is paise.
 */

const sumOf = (rows) => ({ amount: rows[0]?.amount || 0, n: rows[0]?.n || 0 });
const group = { $group: { _id: null, amount: { $sum: '$amount' }, n: { $sum: 1 } } };

/** Credit used of the accounts with a limit (accounts with none have nothing to use up). */
function utilisation(rows) {
  const limited = rows.filter((r) => r.limit > 0);
  const limit = limited.reduce((a, r) => a + r.limit, 0);
  const used = limited.reduce((a, r) => a + r.used, 0);
  return {
    accounts: rows.length, limited: limited.length, limit, used, pct: limit ? Math.round((used / limit) * 100) : null,
    over: limited.filter((r) => r.over).length, near: limited.filter((r) => r.near).length, noLimit: rows.length - limited.length,
  };
}

/** The last bank statement uploaded: how much of it is matched, and receipts in its dates not found in it. */
async function bankStatus(ctx) {
  const s = await asCompany(() => BankStatement.findOne({ tenantId: ctx.tenantId }).select('-rows').sort({ createdAt: -1 }).lean());
  if (!s) return { statement: null };
  const lines = s.lines || [];
  const credits = lines.filter((l) => (l.credit || 0) > 0);
  const open = credits.filter((l) => !l.checkId);
  const missing = s.from && s.to
    ? sumOf(await PaymentCheck.aggregate([
      { $match: { tenantId: ctx.tenantId, direction: 'in', mode: { $ne: 'Cash' }, state: { $ne: 'rejected' }, paidAt: { $gte: s.from, $lte: s.to }, 'statement.statementId': null } },
      group,
    ]))
    : { amount: 0, n: 0 };
  return {
    statement: {
      id: String(s._id), name: s.name || '', uploadedAt: s.createdAt, from: s.from || null, to: s.to || null,
      lines: lines.length, linked: lines.filter((l) => l.checkId).length,
      credits: credits.length, unmatchedCredits: { n: open.length, amount: open.reduce((a, l) => a + (l.credit || 0), 0) },
    },
    // Receipts by bank, UPI, card or cheque in the statement's dates that no line of it was matched to.
    notInStatement: { n: missing.n, amount: missing.amount },
  };
}

export async function financeDashboard(ctx, q = {}) {
  const { from, to, fromYmd, toYmd } = ymdBounds(q);
  const see = { purchases: can(ctx, 'purchases.view'), vendors: can(ctx, 'vendors.view'), verify: can(ctx, 'payments.verify') };
  const t = { tenantId: ctx.tenantId, deletedAt: null };
  const [pf, branchCustomers] = await Promise.all([paymentBranchFilter(ctx), branchCustomerIds(ctx)]);
  const [custBal, vendBal, recv, pay, net, collected, paid, company, vendors, network, checks, notes, approvals, requests, networkRequests, bank] = await Promise.all([
    customerBalances(ctx, branchCustomers),
    see.purchases ? vendorBalances(ctx) : null,
    agingRows(ctx, 'receivable'),
    see.purchases ? agingRows(ctx, 'payable') : null,
    agingRows(ctx, 'network'),
    Payment.aggregate([{ $match: { ...t, ...pf, ...LEDGER_PAYMENT, receivedAt: { $gte: from, $lt: to } } }, group]),
    see.purchases ? VendorPayment.aggregate([{ $match: { ...t, kind: { $ne: 'note' }, paidAt: { $gte: from, $lt: to } } }, group]) : null,
    companyAccounts(ctx),
    see.vendors ? vendorAccounts(ctx) : null,
    networkAccounts(ctx),
    see.verify ? PaymentCheck.aggregate([{ $match: { tenantId: ctx.tenantId, kind: { $in: ['receipt', 'vendor'] }, state: { $in: ['waiting', 'flagged'] }, removedAt: null } }, group]) : null,
    see.purchases ? VendorNote.aggregate([{ $match: { tenantId: ctx.tenantId, status: 'pending' } }, group]) : null,
    CreditApproval.countDocuments({ tenantId: ctx.tenantId, status: 'pending' }),
    PartnerCreditRequest.countDocuments({ tenantId: ctx.tenantId, state: 'pending', providerId: null }),
    PartnerCreditRequest.countDocuments({ tenantId: ctx.tenantId, state: 'pending', providerId: { $ne: null } }),
    see.verify ? bankStatus(ctx) : null,
  ]);
  const owed = (m) => [...m.values()].reduce((a, r) => a + Math.max(0, r.balance), 0);
  const ahead = (m) => [...m.values()].reduce((a, r) => a + Math.max(0, -r.balance), 0);
  const ageOf = (rows) => {
    const x = totalsOf(rows);
    return { total: x.total, overdue: x.overdue, bills: x.bills, parties: x.parties, overdueParties: x.overdueParties, buckets: BUCKETS.map((b) => ({ ...b, amount: x.buckets[b.key] })) };
  };
  return {
    period: { from: fromYmd, to: toYmd },
    receivable: { owed: owed(custBal), aging: ageOf(recv) },
    payable: vendBal ? { owed: owed(vendBal), aging: ageOf(pay) } : null,
    collected: sumOf(collected),
    paid: paid ? sumOf(paid) : null,
    advances: { fromCustomers: ahead(custBal), toVendors: vendBal ? ahead(vendBal) : null },
    credit: { given: utilisation(company), taken: vendors ? utilisation(vendors) : null, network: utilisation(network) },
    pending: {
      paymentChecks: checks ? sumOf(checks) : null,
      vendorNotes: notes ? sumOf(notes) : null,
      creditApprovals: approvals,
      creditRequests: requests,
      networkRequests,
    },
    bank,
    // A distributor's sales to its dealers: theirs to collect, shown apart from the company's.
    network: { owed: network.reduce((a, r) => a + Math.max(0, r.outstanding), 0), aging: ageOf(net), accounts: network.length },
  };
}

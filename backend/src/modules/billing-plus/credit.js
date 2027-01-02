import { Customer } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { clampCreditDays } from '../../utils/creditDays.js';
import { assertId, can } from '../../middleware/auth.js';
import { localDate, resolveRange } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify, notifyPerm } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { CreditApproval } from './model.js';
import { customerBalance, overdueInvoices, overdueByCustomer } from './balances.js';
import { getBillingSettings } from './settings.js';
import { creditBought, onCredit } from './monthly-credit.js';
import { isDealerCustomer } from '../partners/credit-gate.js';

const due = (d) => Math.max(0, (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0));

/**
 * Credit position of a customer for a proposed invoice amount (paise). `proposed` ({ date, dueDate }) is the invoice's own dates:
 * a monthly limit (creditPeriod 'monthly') counts only what is bought on credit, so it needs the due date; without it the invoice
 * is taken as bought on credit.
 */
export async function creditCheck(ctx, customerId, amount = 0, settings, proposed) {
  const s = settings || await getBillingSettings(ctx);
  const cid = assertId(String(customerId));
  const customer = await Customer.findOne({ tenantId: ctx.tenantId, _id: cid }).select('name');
  if (!customer) throw ApiError.notFound('Customer not found');
  const bal = await customerBalance(ctx, cid);
  // What is overdue is every overdue invoice of the customer, whichever branch wrote it and however many there are (the count and the money
  // are the company's, as on Credit accounts and the partner lists); the bills named below are the ones this reader may open (the oldest 5).
  const graceDays = s.credit.graceDays || 0;
  const [overdue, lateAll] = await Promise.all([
    overdueInvoices(ctx, cid, { graceDays }),
    overdueByCustomer(ctx, [cid], new Date(Date.now() - graceDays * 864e5)),
  ]);
  const late = lateAll.get(String(cid)) || { n: 0, amount: 0 };
  const limit = bal.creditLimit || 0;
  // A total limit is the most owed at once; a monthly one, the most bought on credit in the invoice's month (monthly-credit.js).
  const monthly = bal.creditPeriod === 'monthly';
  let month = null;
  if (monthly) {
    const bought = await creditBought(ctx, cid, proposed?.date);
    month = { month: bought.month, used: bought.used, limit, available: limit > 0 ? limit - bought.used : null, onCredit: proposed ? onCredit(proposed.date, proposed.dueDate) : true };
  }
  const overLimit = s.credit.enforceLimit !== false && limit > 0 && (monthly ? month.onCredit && month.used + amount > limit : bal.balance + amount > limit);
  // A dealer of the network buys on credit only once credit is approved for it (a limit is set): until then only a payment in full goes
  // through (partners/credit-gate.js). An invoice is bought on credit when it falls due after the day it is dated.
  const noCredit = !limit && (proposed ? onCredit(proposed.date, proposed.dueDate) : true) && await isDealerCustomer(ctx.tenantId, cid);
  // The customer's own rule when set (Billing → customer → credit terms), else the organization's.
  const overdueBlock = (bal.blockOverdue ?? !!s.credit.blockOverdue) && late.n > 0;
  const [pending, approved] = await Promise.all([
    CreditApproval.findOne({ tenantId: ctx.tenantId, customerId: cid, status: 'pending' }).sort({ createdAt: -1 }),
    CreditApproval.findOne({ tenantId: ctx.tenantId, customerId: cid, status: 'approved', expiresAt: { $gt: new Date() } }).sort({ decidedAt: -1 }),
  ]);
  return {
    customerId: String(cid), customerName: customer.name,
    outstanding: bal.balance, creditLimit: limit, period: monthly ? 'monthly' : 'total', monthly: month, creditDays: clampCreditDays(bal.creditDays || s.credit.defaultDays || 0), amount,
    available: monthly ? month.available : limit > 0 ? limit - bal.balance : null,
    overdue: { n: late.n, amount: late.amount, bills: overdue.slice(0, 5).map((d) => ({ id: String(d._id), number: d.number, dueDate: d.dueDate, balance: due(d) })) },
    overLimit, overdueBlock, noCredit, blocked: overLimit || overdueBlock || noCredit,
    pending: pending ? { id: String(pending._id), requestedByName: pending.requestedByName, createdAt: pending.createdAt } : null,
    approved: approved ? { id: String(approved._id), decidedByName: approved.decidedByName, expiresAt: approved.expiresAt } : null,
  };
}

/**
 * Credit days for a customer (its own, else the organization default): at most 30. A value stored above 30 before the limit
 * (an old row, a restored backup) is cut here, so no due date is ever worked out from more.
 */
export async function creditDaysFor(ctx, customerId, settings) {
  const bal = await customerBalance(ctx, customerId);
  return clampCreditDays(bal.creditDays || settings?.credit?.defaultDays || 0);
}

/**
 * Called before an invoice is created through the API. Returns null when within limits, the
 * approval to consume when one exists, or throws 409 CREDIT_LIMIT. Approvers pass (audited).
 */
export async function enforceCredit(ctx, { customerId, amount, settings, date, dueDate }) {
  const c = await creditCheck(ctx, customerId, amount, settings, { date, dueDate });
  if (!c.blocked) return null;
  if (can(ctx, 'billing.approve')) {
    await audit(ctx, 'billing.credit_override', { entity: 'Customer', entityId: assertId(c.customerId), summary: `Invoiced ${c.customerName} beyond credit control (approver)` });
    return null;
  }
  if (c.approved) return CreditApproval.findOne({ tenantId: ctx.tenantId, _id: assertId(c.approved.id) });
  const inr = (x) => `₹${(x / 100).toLocaleString('en-IN')}`;
  const why = c.noCredit
    ? `${c.customerName} has no approved credit yet: it pays the full amount`
    : c.overLimit
    ? c.period === 'monthly'
      ? `This invoice takes ${c.customerName} over the monthly credit limit (bought on credit this month ${inr(c.monthly.used)}, limit ${inr(c.creditLimit)} a month)`
      : `This invoice takes ${c.customerName} over the credit limit (outstanding ${inr(c.outstanding)}, limit ${inr(c.creditLimit)})`
    : `${c.customerName} has ${c.overdue.n} overdue invoice${c.overdue.n === 1 ? '' : 's'}`;
  throw new ApiError(409, 'CREDIT_LIMIT', `${why}. Ask an approver to allow it.`, { credit: c });
}

export async function markApprovalUsed(approval, doc, session) {
  if (!approval) return;
  approval.status = 'used';
  approval.docId = doc._id;
  await approval.save({ session });
}

export async function requestApproval(ctx, { customerId, amount = 0, note }) {
  const c = await creditCheck(ctx, customerId, amount);
  if (!c.blocked) return { notNeeded: true, credit: c };
  if (c.pending) return { already: true, credit: c };
  const customer = await Customer.findOne({ tenantId: ctx.tenantId, _id: assertId(c.customerId) }).select('branchId').lean();
  const a = await CreditApproval.create({
    tenantId: ctx.tenantId, branchId: customer?.branchId || null, customerId: assertId(c.customerId), customerName: c.customerName, amount, outstanding: c.outstanding,
    creditLimit: c.creditLimit, overdue: c.overdue.amount, note, requestedBy: ctx.userId, requestedByName: ctx.userName,
  });
  // Told: whoever may approve credit now (billing.approve), in the customer's branch or organization-wide, never the person asking.
  // The permission and the branch are checked again as each notice is sent (services/notification-guard.js); a notice never fails the request.
  try {
    await notifyPerm(ctx, 'billing.approve', {
      type: 'billing.credit_request', title: `Credit approval needed: ${c.customerName}`,
      body: `${ctx.userName} wants to invoice ₹${(amount / 100).toLocaleString('en-IN')} (outstanding ₹${(c.outstanding / 100).toLocaleString('en-IN')})${note ? ` — ${note}` : ''}`,
      link: '/billing?tab=invoice&approvals=1',
    }, { exclude: [ctx.userId], branchId: a.branchId, limit: 0 });
  } catch { /* the request stands without it */ }
  await audit(ctx, 'billing.credit_request', { entity: 'CreditApproval', entityId: a._id, summary: `Asked to invoice ${c.customerName} beyond credit control` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return { approval: a, credit: c };
}

export async function listApprovals(ctx, { status } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (status) f.status = status;
  if (!can(ctx, 'billing.approve')) f.requestedBy = ctx.userId; // requesters see their own
  return CreditApproval.find(f).sort({ createdAt: -1 }).limit(100);
}

export async function decideApproval(ctx, id, { approve, note }) {
  const a = await CreditApproval.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!a) throw ApiError.notFound('Request not found');
  if (a.status !== 'pending') throw ApiError.conflict(`This request is already ${a.status}`);
  a.status = approve ? 'approved' : 'rejected';
  a.decidedBy = ctx.userId; a.decidedByName = ctx.userName; a.decidedAt = new Date(); a.decideNote = note;
  if (approve) a.expiresAt = resolveRange({ range: 'today' }).to; // valid until midnight IST
  await a.save();
  // The person who asked hears the answer (an approver who decides their own request needs no notice of it).
  if (String(a.requestedBy) !== String(ctx.userId)) {
    await notify(ctx.tenantId, a.requestedBy, {
      type: 'billing.credit_decision', title: `Credit request ${approve ? 'approved' : 'rejected'}: ${a.customerName}`,
      body: approve ? `You can create the invoice today (${localDate()}).` : note || 'The request was rejected.', link: '/billing?tab=invoice',
    });
  }
  await audit(ctx, approve ? 'billing.credit_approve' : 'billing.credit_reject', { entity: 'CreditApproval', entityId: a._id, summary: `${approve ? 'Approved' : 'Rejected'} credit for ${a.customerName}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'billing' });
  return a;
}

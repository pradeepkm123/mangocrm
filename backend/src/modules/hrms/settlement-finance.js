import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { hasFeature } from '../../middleware/auth.js';
import { User, AuditLog } from '../../models/index.js';
import { createExpense, getCategories, setCategories } from '../billing-plus/expenses.js';
import { Expense } from '../billing-plus/model.js';
import { Settlement } from './settlement-models.js';
import { FINANCE_CATEGORY, FINANCE_CLAIM_MS, PAY_MODES } from './settlement-catalog.js';
import { findSettlement, transition, refreshHr, auditFirst } from './settlement-common.js';
import { present } from './settlement.js';

/**
 * Finance (docs/HRMS_PLAN.md H5): recording the payment adds ONE expense entry (category "Employee settlement", the net, the payment
 * reference, the day paid), and only when the company uses billing AND the net is an amount paid to the employee. A negative or nil
 * net is money the company does not pay: nothing is recorded and the reply says so plainly (any recovery is arranged outside
 * MangoFlo). The entry is made AT MOST ONCE per settlement: it is claimed with one atomic update before it is made, so two requests
 * (a double click, a retry) never make two; a claim older than FINANCE_CLAIM_MS (a request that died) is taken over, after a look for
 * an entry that was already made. Finance users will see this expense in their own list: it carries the settlement number, the payee
 * name and the net, nothing else. A failure never undoes the payment (it is recorded): the state says "failed" and the entry is retried.
 */

const RETRYABLE = ['pending', 'failed', 'billing_off'];
const expenseMode = (key) => PAY_MODES.find((m) => m.key === key)?.expense || 'Other';
const describe = (s) => `Full and final settlement ${s.settlementNo}`;
const reread = (ctx, s) => Settlement.findOne({ tenantId: ctx.tenantId, _id: s._id });
/** A change of the finance state that only applies while the entry is not made (a settlement that is posted stays posted); when it did not apply, the settlement as it stands. */
const setFinance = async (ctx, s, fields) => (await Settlement.findOneAndUpdate(
  { tenantId: ctx.tenantId, _id: s._id, 'payment.financeState': { $in: RETRYABLE } },
  { $set: Object.fromEntries(Object.entries(fields).map(([k, v]) => [`payment.${k}`, v])) },
  { returnDocument: 'after' },
)) || (await reread(ctx, s)) || s;

/**
 * Makes the expense entry of a paid settlement (or records why there is none). Idempotent: a second call finds it posted.
 * Returns the settlement as it stands.
 */
export async function postFinance(ctx, s) {
  const pay = s.payment;
  if (!pay) throw ApiError.conflict('Nothing was paid yet, so there is nothing to record in Finance.');
  if (pay.financeState === 'posted') return s;
  if (!(pay.netPaise > 0)) return setFinance(ctx, s, { financeState: 'not_needed', financeReason: 'the net is not an amount paid to the employee' });
  if (!hasFeature(ctx, 'billing')) return setFinance(ctx, s, { financeState: 'billing_off', financeReason: 'the plan does not include billing' });

  // Claim: only one request at a time may make the entry.
  const stale = new Date(Date.now() - FINANCE_CLAIM_MS);
  const claimed = await Settlement.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: s._id, 'payment.financeState': { $in: RETRYABLE }, $or: [{ 'payment.financeClaimedAt': null }, { 'payment.financeClaimedAt': { $lt: stale } }] },
    { $set: { 'payment.financeState': 'pending', 'payment.financeClaimedAt': new Date() } },
    { returnDocument: 'after' },
  );
  if (!claimed) return (await reread(ctx, s)) || s; // done, or being done, by another request

  try {
    // A request that died after making the entry but before saying so: take that entry instead of making a second one.
    // Only an entry with THIS payment's amount and reference is adopted: the words of the entry are not a secret, the reference of the payment is.
    const earlier = await Expense.findOne({ tenantId: ctx.tenantId, category: FINANCE_CATEGORY, description: describe(s), amount: pay.netPaise, reference: pay.reference }).select('_id').lean();
    let expenseId = earlier?._id;
    if (!expenseId) {
      const categories = await getCategories(ctx);
      if (!categories.includes(FINANCE_CATEGORY)) await setCategories(ctx, { categories: [...categories, FINANCE_CATEGORY] });
      const payee = (await User.findOne({ tenantId: ctx.tenantId, _id: s.userId }).select('name').setOptions({ withDeleted: true }).lean())?.name || 'Employee';
      const e = await createExpense(ctx, {
        date: new Date(`${pay.date}T00:00:00+05:30`), category: FINANCE_CATEGORY, payee: payee.slice(0, 140), description: describe(s), amount: pay.netPaise,
        mode: expenseMode(pay.mode), reference: pay.reference,
      });
      expenseId = e._id;
      // Billing writes its own audit row and names the amount in it. The audit log and the dashboard's recent activity are read by people who
      // are neither HR nor Finance, so the row keeps the fact and leaves the figure out (the entry itself, with its amount, is in Finance's list).
      await AuditLog.updateOne({ tenantId: ctx.tenantId, entity: 'Expense', entityId: e._id, action: 'expense.create' }, { $set: { summary: `Recorded ${FINANCE_CATEGORY} expense` } })
        .catch((err) => logger.warn({ err }, 'settlement: the audit row of the expense entry was not redacted'));
    }
    const done = await setFinance(ctx, s, { financeState: 'posted', financeExpenseId: expenseId, financeClaimedAt: null, financeReason: null });
    return done;
  } catch (err) {
    logger.error({ err, settlement: s.settlementNo }, 'settlement: the expense entry could not be made');
    const failed = await setFinance(ctx, s, { financeState: 'failed', financeClaimedAt: null, financeReason: 'the expense entry could not be made' });
    return failed;
  }
}

/** The retry button: after a failure, or when billing was switched on after the payment. The reply says what happened. */
export async function retryFinance(ctx, id) {
  const s = await findSettlement(ctx, id);
  if (!['paid', 'released'].includes(s.status)) throw ApiError.conflict('The payment is not recorded yet, so there is nothing to record in Finance.');
  // A step that changes nothing still gives the whole record back: the look is written first (no entry, no answer), as for a plain read.
  const look = () => auditFirst(ctx, 'hrms.settlement.view', { entityId: s._id, summary: `Opened settlement ${s.settlementNo} (${s.caseNo})` });
  if (s.payment?.financeState === 'posted') { await look(); return present(ctx, s); } // already done: the same answer again
  const before = s.payment?.financeState;
  const after = await postFinance(ctx, s);
  if (after.payment?.financeState !== before) {
    await transition(ctx, after, { expect: { status: after.status }, set: {}, type: 'finance', summary: `Finance: ${after.payment.financeState.replace(/_/g, ' ')}` });
  } else await look();
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, (await Settlement.findOne({ tenantId: ctx.tenantId, _id: s._id })) || after);
}

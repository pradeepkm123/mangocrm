import { BillingDoc, User } from '../../models/index.js';
import { contextForUser } from '../../middleware/auth.js';
import { once } from '../../jobs/lease.js';
import { DEFAULT_FIRST, dueLead, dueStage, dueWhen, remindBefore } from '../../utils/dueReminders.js';
import { levelFor, mangoSettings } from '../assist/mango.js';
import { ruleByKey } from '../rules/catalog.js';
import { WorkflowRule } from '../rules/models.js';
import { TradePartner, TradeTransfer } from './model.js';
import { tellPartner, rs, dayIst } from './notices.js';

/**
 * Payment due (brief 19.1, to the responsible buyer), always on: a bill still unpaid is brought to its buyer's portal logins 7, 3 and 1
 * day(s) before its due date, on the due date, and then once a week while it stays unpaid (utils/dueReminders.js: calendar days in India
 * time, each step once per bill and due date). The company's invoices to a distributor or dealer, and a distributor's bills to its
 * dealers. In-app notices (and the web push that goes with them) only: no mail, SMS or WhatsApp. A bill with nothing left to pay (paid,
 * fully credited, cancelled) is never reminded. When the Super Admin has switched on the "Partner bill due" rule (its first reminder,
 * both sides told), the rule does this instead, so no one is told twice.
 *
 * A step is claimed with once() (jobs/lease.js), which keeps a claim 120 days: far longer than the 7 step (4 days), the 3 step (2 days)
 * or a week, so the same reminder is never sent again.
 */

/**
 * Whether the rule "Partner bill due" is really doing the reminding: switched on AND able to run. The three checks are those of
 * rules/engine.js runRule: Mango not paused, its finance agent above level 0, and the person who switched the rule on still allowed
 * to use it. A rule that is on but cannot run tells nobody, so while it cannot, this job reminds: a paused Mango, an agent set to 0 or
 * an owner who lost the right to see billing must never leave the partners without their reminders.
 */
async function ruleReminds(tenantId) {
  const wf = await WorkflowRule.findOne({ tenantId, key: 'partner_bill_due', on: true }).select('ownerId').lean();
  if (!wf) return false;
  const rule = ruleByKey('partner_bill_due');
  if (levelFor(await mangoSettings({ tenantId }), { agent: rule.agent }) < 1) return false;
  try {
    const owner = wf.ownerId ? await User.findOne({ tenantId, _id: wf.ownerId }) : null;
    return Boolean(owner) && Boolean(rule.need(await contextForUser(owner)));
  } catch {
    return false; // an owner who can no longer sign in
  }
}

export async function remindDues({ tenantId, now = new Date() }) {
  if (await ruleReminds(tenantId)) return { told: 0, rule: true };
  const partners = await TradePartner.find({ tenantId, status: 'active', kind: { $in: ['distributor', 'dealer'] } }).select('name kind customerId').lean();
  if (!partners.length) return { told: 0 };
  const byId = new Map(partners.map((p) => [String(p._id), p]));
  const byCustomer = new Map(partners.filter((p) => p.customerId).map((p) => [String(p.customerId), p]));
  const until = remindBefore(now, DEFAULT_FIRST); // due on or before the day the first step is reached, or already past
  // The latest due date first (the 500-row limit): a long list of very old overdue bills must not push the ones about to fall due out.
  const [invoices, sales] = await Promise.all([
    byCustomer.size
      ? BillingDoc.find({ tenantId, type: 'invoice', customerId: { $in: [...byCustomer.keys()] }, status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $ne: null, $lt: until } })
        .sort({ dueDate: -1 }).limit(500).select('number dueDate customerId totals.grandTotal amountPaid amountCredited').lean()
      : [],
    TradeTransfer.find({ tenantId, sellerId: { $ne: null }, state: { $ne: 'cancelled' }, dueDate: { $ne: null, $lt: until } })
      .sort({ dueDate: -1 }).limit(500).select('number dueDate sellerId buyerId totals paid credited').lean(),
  ]);
  let told = 0;
  /** One reminder for the step the bill is in (the claim is per bill, step and due date: the next step is a new one). */
  const tell = async (id, buyer, ds, notice) => {
    if (!(await once(`due:${tenantId}:${id}:${ds.key}`))) return;
    told += await tellPartner(tenantId, { _id: buyer._id }, { type: 'portal.payment_due', link: '/portal/money', ...notice });
  };
  /** "Please pay it on or before that day." belongs to a bill still to fall due; an overdue one says only that it was due. */
  const sentence = (from, ds, due) => `Your bill ${from} ${dueWhen(ds, dayIst(due))}.${ds.stage === 'overdue' ? '' : ' Please pay it on or before that day.'}`;
  for (const d of invoices) {
    const balance = (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0);
    const p = byCustomer.get(String(d.customerId));
    const ds = dueStage(d.dueDate, now, DEFAULT_FIRST);
    if (balance <= 0 || !p || !ds) continue;
    await tell(d._id, p, ds, { title: `${dueLead(ds.stage)}: ${rs(balance)} on ${d.number}`, body: sentence(`${d.number} from the company`, ds, d.dueDate) });
  }
  for (const t of sales) {
    const balance = (t.totals?.grandTotal || 0) - (t.paid || 0) - (t.credited || 0);
    const seller = byId.get(String(t.sellerId));
    const buyer = byId.get(String(t.buyerId));
    const ds = dueStage(t.dueDate, now, DEFAULT_FIRST);
    if (balance <= 0 || !seller || !buyer || !ds) continue;
    await tell(t._id, buyer, ds, { title: `${dueLead(ds.stage)} to ${seller.name}: ${rs(balance)} on ${t.number}`, body: sentence(`${t.number} from ${seller.name}`, ds, t.dueDate) });
  }
  return { told };
}

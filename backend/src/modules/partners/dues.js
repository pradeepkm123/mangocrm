import { BillingDoc } from '../../models/index.js';
import { once } from '../../jobs/lease.js';
import { WorkflowRule } from '../rules/models.js';
import { isoWeek } from '../rules/catalog.js';
import { TradePartner, TradeTransfer } from './model.js';
import { tellPartner, rs } from './notices.js';
import { DAY } from './common.js';

/**
 * Payment due (brief 19.1, to the responsible buyer), always on: a bill still unpaid that falls due
 * within 3 days, or is past its due date, is brought to its buyer's portal logins once a week per
 * bill. The company's invoices to a distributor or dealer, and a distributor's bills to its dealers.
 * When the Super Admin has switched on the "Partner bill due" rule (its days, both sides told), the
 * rule does this instead, so no one is told twice.
 */
export const DUE_SOON_DAYS = 3;

const shortDate = (d) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
function when(due, now) {
  const n = Math.floor(Math.abs(now - due) / DAY);
  return due < now ? `was due on ${shortDate(due)}${n ? `, ${days(n)} ago` : ''}` : `falls due ${n ? `in ${days(n)}` : 'today'} (${shortDate(due)})`;
}

export async function remindDues({ tenantId, now = new Date() }) {
  if (await WorkflowRule.exists({ tenantId, key: 'partner_bill_due', on: true })) return { told: 0, rule: true };
  const partners = await TradePartner.find({ tenantId, status: 'active', kind: { $in: ['distributor', 'dealer'] } }).select('name kind customerId').lean();
  if (!partners.length) return { told: 0 };
  const byId = new Map(partners.map((p) => [String(p._id), p]));
  const byCustomer = new Map(partners.filter((p) => p.customerId).map((p) => [String(p.customerId), p]));
  const until = new Date(+now + DUE_SOON_DAYS * DAY);
  const week = isoWeek(now);
  const [invoices, sales] = await Promise.all([
    byCustomer.size
      ? BillingDoc.find({ tenantId, type: 'invoice', customerId: { $in: [...byCustomer.keys()] }, status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $ne: null, $lte: until } })
        .sort({ dueDate: 1 }).limit(500).select('number dueDate customerId totals.grandTotal amountPaid amountCredited').lean()
      : [],
    TradeTransfer.find({ tenantId, sellerId: { $ne: null }, state: { $ne: 'cancelled' }, dueDate: { $ne: null, $lte: until } })
      .sort({ dueDate: 1 }).limit(500).select('number dueDate sellerId buyerId totals paid credited').lean(),
  ]);
  let told = 0;
  const tell = async (key, buyer, notice) => {
    if (!(await once(`due:${tenantId}:${key}:${week}`))) return;
    told += await tellPartner(tenantId, { _id: buyer._id }, { type: 'portal.payment_due', link: '/portal/money', ...notice });
  };
  for (const d of invoices) {
    const balance = (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0);
    const p = byCustomer.get(String(d.customerId));
    if (balance <= 0 || !p) continue;
    await tell(d._id, p, { title: `${d.dueDate < now ? 'Overdue' : 'Due soon'}: ${rs(balance)} on ${d.number}`, body: `Your bill ${d.number} from the company ${when(d.dueDate, now)}.` });
  }
  for (const t of sales) {
    const balance = (t.totals?.grandTotal || 0) - (t.paid || 0) - (t.credited || 0);
    const seller = byId.get(String(t.sellerId));
    const buyer = byId.get(String(t.buyerId));
    if (balance <= 0 || !seller || !buyer) continue;
    await tell(t._id, buyer, { title: `${t.dueDate < now ? 'Overdue' : 'Due soon'} to ${seller.name}: ${rs(balance)} on ${t.number}`, body: `Your bill ${t.number} from ${seller.name} ${when(t.dueDate, now)}.` });
  }
  return { told };
}

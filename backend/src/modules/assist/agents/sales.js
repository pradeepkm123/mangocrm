import { z } from 'zod';
import { BillingDoc, Payment } from '../../../models/index.js';
import { can, hasFeature } from '../../../middleware/auth.js';
import { branchMatch } from '../../../models/plugins.js';
import { resolveRange, paymentBranchFilter } from '../../../services/helpers.js';
import { t, inr, change, addDays } from './common.js';

/** Invoices billed (not drafts or cancelled) between two dates, as on the dashboard. */
export async function billed(ctx, from, to) {
  const [r] = await BillingDoc.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: from, $lt: to } } },
    { $group: { _id: null, value: { $sum: '$totals.grandTotal' }, n: { $sum: 1 } } },
  ]);
  return { value: r?.value || 0, n: r?.n || 0 };
}

async function collected(ctx, pf, from, to) {
  const [r] = await Payment.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, ...pf, receivedAt: { $gte: from, $lt: to } } },
    { $group: { _id: null, value: { $sum: '$amount' }, n: { $sum: 1 } } },
  ]);
  return { value: r?.value || 0, n: r?.n || 0 };
}

/**
 * This month so far, the same days of last month, and all of last month (India time). "Same days":
 * 1–23 Dec against 1–23 Nov, so a month half gone is not compared with a whole month.
 */
export function monthWindows() {
  const { today, fromYmd } = resolveRange({ range: 'month' });
  const lastStart = addDays(fromYmd, -1).slice(0, 8) + '01';
  const lastEnd = addDays(fromYmd, -1);
  const day = Number(today.slice(8, 10));
  const sameEnd = [addDays(lastStart, day - 1), lastEnd].sort()[0];
  return {
    today,
    now: resolveRange({ range: 'custom', from: fromYmd, to: today }),
    same: resolveRange({ range: 'custom', from: lastStart, to: sameEnd }),
    last: resolveRange({ range: 'custom', from: lastStart, to: lastEnd }),
  };
}

const monthName = (ymd) => new Date(`${ymd}T00:00:00+05:30`).toLocaleDateString('en-IN', { month: 'long', timeZone: 'Asia/Kolkata' });

/** Sales agent: this month's sales against last month's. */
export const compareSales = {
  id: 'sales.compare',
  agent: 'sales',
  level: 1,
  allowed: (ctx) => can(ctx, 'billing.view') && hasFeature(ctx, 'billing'),
  args: z.object({}).strict(),
  async run(ctx, _args, lang) {
    const w = monthWindows();
    const pf = await paymentBranchFilter(ctx);
    const [now, same, last, inNow, inSame] = await Promise.all([
      billed(ctx, w.now.from, w.now.to),
      billed(ctx, w.same.from, w.same.to),
      billed(ctx, w.last.from, w.last.to),
      collected(ctx, pf, w.now.from, w.now.to),
      collected(ctx, pf, w.same.from, w.same.to),
    ]);
    const pct = change(now.value, same.value);
    const cpct = change(inNow.value, inSame.value);
    const thisMonth = monthName(w.now.fromYmd);
    const lastMonth = monthName(w.last.fromYmd);
    const days = `1–${Number(w.today.slice(8, 10))}`;
    const trend = (p) => (p == null ? 'nothing to compare with' : p === 0 ? 'the same as' : p > 0 ? `${p}% more than` : `${-p}% less than`);
    return {
      title: `Sales: ${thisMonth} against ${lastMonth}`,
      say: t(lang, {
        en: () => `So far this month you have billed ${inr(now.value)} in ${now.n} invoices, ${pct == null ? 'with nothing billed in the same days last month' : `${trend(pct)} the same days last month (${inr(same.value)})`}. ${lastMonth} in all: ${inr(last.value)}.`,
        ta: () => `இந்த மாதம் இதுவரை ${now.n} இன்வாய்ஸ்களில் ${inr(now.value)} பில் செய்துள்ளீர்கள். கடந்த மாதம் இதே நாட்களில் ${inr(same.value)}${pct == null ? '' : pct >= 0 ? `, ${pct}% அதிகம்` : `, ${-pct}% குறைவு`}. ${lastMonth} முழுவதும் ${inr(last.value)}.`,
        hi: () => `इस महीने अब तक ${now.n} इनवॉइस में ${inr(now.value)} का बिल बना है। पिछले महीने इन्हीं दिनों में ${inr(same.value)} था${pct == null ? '' : pct >= 0 ? `, यानी ${pct}% ज़्यादा` : `, यानी ${-pct}% कम`}। पूरे ${lastMonth} में ${inr(last.value)}।`,
      }),
      stats: [
        { label: `Billed ${thisMonth} ${days}`, value: inr(now.value), note: `${now.n} invoices` },
        { label: `Billed ${lastMonth} ${days}`, value: inr(same.value), note: `${same.n} invoices` },
        { label: 'Change', value: pct == null ? '—' : `${pct > 0 ? '+' : ''}${pct}%`, tone: pct == null ? undefined : pct >= 0 ? 'ok' : 'bad' },
        { label: `${lastMonth} in all`, value: inr(last.value), note: `${last.n} invoices` },
        { label: `Collected ${thisMonth} ${days}`, value: inr(inNow.value), note: `${inNow.n} payments` },
        { label: 'Collection change', value: cpct == null ? '—' : `${cpct > 0 ? '+' : ''}${cpct}%`, tone: cpct == null ? undefined : cpct >= 0 ? 'ok' : 'bad' },
      ],
      more: { label: 'Open Billing', to: '/billing?tab=invoice' },
    };
  },
};

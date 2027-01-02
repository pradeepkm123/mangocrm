import { z } from 'zod';
import { BillingDoc, Lead, Task, Service } from '../../../models/index.js';
import { OPEN_LEAD_STAGES, OPEN_SERVICE_STATUSES } from '../../../config/permissions.js';
import { can, hasFeature, scopeFilter } from '../../../middleware/auth.js';
import { branchMatch } from '../../../models/plugins.js';
import { localDate } from '../../../services/helpers.js';
import { openableIds } from '../../../services/openable.js';
import { branchTaskFilter } from '../../../services/task.service.js';
import { SCOPE as SERVICE_SCOPE } from '../../../services/service.service.js';
import { billed, monthWindows, compareSales } from './sales.js';
import { outstanding } from './finance.js';
import { absentToday } from './hr.js';
import { pendingLeads } from './crm.js';
import { outOfStock } from './inventory.js';
import { t, inr, plural, change, names } from './common.js';

const PAYABLE = ['Unpaid', 'Partially Paid'];
const balance = { $subtract: ['$totals.grandTotal', { $add: [{ $ifNull: ['$amountPaid', 0] }, { $ifNull: ['$amountCredited', 0] }] }] };
const seesBilling = (ctx) => can(ctx, 'billing.view') && hasFeature(ctx, 'billing');
const DAY = 864e5;

/**
 * What needs attention, each worked out from the company's own records and only where the person
 * may see them: stock that has run out or is low, payments likely to come late (due within a week
 * from customers who are already overdue), sales below the same days of last month and customers
 * billed last month but not yet this month, follow-ups and to-dos past their date, and service
 * tickets open for over a week. Nothing is guessed: each line counts records.
 */
export async function insights(ctx) {
  const out = [];
  const today = localDate();
  const now = new Date();
  const jobs = [];

  if (outOfStock.allowed(ctx)) {
    jobs.push(outOfStock.run(ctx, {}, 'en').then((r) => {
      const [o, l] = [Number(r.stats[0].value), Number(r.stats[1].value)];
      if (o || l) out.push({ key: 'stock', title: 'Stock shortages', sub: [o ? `${o} out of stock` : null, l ? `${l} running low` : null].filter(Boolean).join(', '), n: o + l, tone: o ? 'bad' : 'warn', to: r.more?.to, say: `${o ? `${plural(o, 'product is', 'products are')} out of stock` : ''}${o && l ? ' and ' : ''}${l ? `${plural(l, 'product is', 'products are')} running low` : ''}.` });
    }).catch(() => {}));
  }

  if (seesBilling(ctx)) {
    jobs.push((async () => {
      const week = new Date(now.getTime() + 7 * DAY);
      const rows = await BillingDoc.aggregate([
        { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), type: 'invoice', status: { $in: PAYABLE }, dueDate: { $type: 'date', $lt: week } } },
        { $project: { customerId: 1, name: '$customerSnapshot.name', due: balance, late: { $lt: ['$dueDate', now] } } },
        { $match: { due: { $gt: 0 } } },
        { $group: { _id: '$customerId', name: { $first: '$name' }, late: { $sum: { $cond: ['$late', '$due', 0] } }, soon: { $sum: { $cond: ['$late', 0, '$due'] } } } },
      ]);
      const overdue = rows.filter((r) => r.late > 0);
      const atRisk = overdue.filter((r) => r.soon > 0);
      if (overdue.length) {
        const amount = overdue.reduce((a, r) => a + r.late, 0);
        out.push({ key: 'overdue', title: 'Overdue payments', sub: `${inr(amount)} from ${plural(overdue.length, 'customer')}`, n: overdue.length, tone: 'bad', to: '/billing?tab=invoice&overdue=true', say: `${inr(amount)} is overdue from ${plural(overdue.length, 'customer')}.` });
      }
      if (atRisk.length) {
        const amount = atRisk.reduce((a, r) => a + r.soon, 0);
        out.push({ key: 'late', title: 'Payments likely to be late', sub: `${inr(amount)} due this week from ${names(atRisk.map((r) => r.name || 'a customer'), 3)}, who already owe overdue money`, n: atRisk.length, tone: 'warn', to: '/billing?tab=invoice', say: `${inr(amount)} falls due this week from ${plural(atRisk.length, 'customer')} who are already late, so it may come late too.` });
      }
    })());
    jobs.push((async () => {
      const w = monthWindows();
      const [nowB, sameB] = await Promise.all([billed(ctx, w.now.from, w.now.to), billed(ctx, w.same.from, w.same.to)]);
      const pct = change(nowB.value, sameB.value);
      if (pct != null && pct <= -10) out.push({ key: 'sales', title: 'Sales are down', sub: `${inr(nowB.value)} this month against ${inr(sameB.value)} in the same days last month (${pct}%)`, n: 1, tone: 'bad', to: '/billing?tab=invoice', say: `Sales are ${-pct}% below the same days last month.` });
      // Customers billed last month and not yet this month (the biggest first).
      const by = (from, to) => BillingDoc.aggregate([
        { $match: { tenantId: ctx.tenantId, deletedAt: null, ...branchMatch(), type: 'invoice', status: { $nin: ['Cancelled', 'Draft'] }, date: { $gte: from, $lt: to } } },
        { $group: { _id: '$customerId', name: { $first: '$customerSnapshot.name' }, value: { $sum: '$totals.grandTotal' } } },
      ]);
      const [last, mine] = await Promise.all([by(w.last.from, w.last.to), by(w.now.from, w.now.to)]);
      const seen = new Set(mine.map((r) => String(r._id)));
      const quiet = last.filter((r) => r._id && !seen.has(String(r._id))).sort((a, b) => b.value - a.value);
      if (quiet.length && Number(w.today.slice(8, 10)) >= 7) {
        out.push({ key: 'quiet', title: 'Customers not billed this month', sub: `${names(quiet.map((r) => r.name || 'a customer'), 3)} bought last month (${inr(quiet.reduce((a, r) => a + r.value, 0))})`, n: quiet.length, tone: 'warn', to: quiet.length === 1 && (await openableIds(ctx, 'customer', [quiet[0]._id])).size ? `/customers/${quiet[0]._id}` : '/customers', say: `${plural(quiet.length, 'customer')} who bought last month ${quiet.length === 1 ? 'has' : 'have'} not been billed yet this month.` });
      }
    })());
  }

  if (can(ctx, 'leads.view') && hasFeature(ctx, 'leads')) {
    jobs.push(Lead.countDocuments({ tenantId: ctx.tenantId, ...scopeFilter(ctx, ['assigneeId', 'ownerId']), ...branchMatch(), stage: { $in: OPEN_LEAD_STAGES }, followUp: { $lt: today } }).then((n) => {
      if (n) out.push({ key: 'followups', title: 'Follow-ups overdue', sub: `${plural(n, 'lead')} past the follow-up date`, n, tone: 'bad', to: '/leads?due=overdue', say: `${plural(n, 'lead follow-up is', 'lead follow-ups are')} overdue.` });
    }));
  }

  if (can(ctx, 'tasks.view')) {
    jobs.push((async () => {
      const match = { tenantId: ctx.tenantId, deletedAt: null, ...scopeFilter(ctx, ['assigneeId', 'createdBy']), done: false, date: { $lt: today } };
      const ofBranch = await branchTaskFilter(ctx, match);
      const n = await Task.countDocuments(ofBranch.$or ? { ...match, $and: [ofBranch] } : match);
      if (n) out.push({ key: 'tasks', title: 'To-dos overdue', sub: `${plural(n, 'to-do')} past the due date`, n, tone: 'warn', to: '/todo', say: `${plural(n, 'to-do is', 'to-dos are')} past the due date.` });
    })());
  }

  if (can(ctx, 'services.view') && hasFeature(ctx, 'service')) {
    jobs.push(Service.countDocuments({ tenantId: ctx.tenantId, ...scopeFilter(ctx, SERVICE_SCOPE), ...branchMatch(), status: { $in: OPEN_SERVICE_STATUSES }, createdAt: { $lt: new Date(now.getTime() - 7 * DAY) } }).then((n) => {
      if (n) out.push({ key: 'tickets', title: 'Old open tickets', sub: `${plural(n, 'ticket')} open for over a week`, n, tone: 'warn', to: '/services', say: `${plural(n, 'service ticket has', 'service tickets have')} been open for over a week.` });
    }));
  }

  await Promise.all(jobs);
  const order = ['stock', 'overdue', 'late', 'sales', 'quiet', 'followups', 'tasks', 'tickets'];
  return out.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

const seesAnything = (ctx) => [compareSales, outstanding, absentToday, pendingLeads, outOfStock].some((s) => s.allowed(ctx)) || can(ctx, 'tasks.view') || can(ctx, 'services.view');

/** Executive agent: what needs attention now (predictive warnings). */
export const attention = {
  id: 'exec.insights',
  agent: 'exec',
  level: 1,
  allowed: seesAnything,
  args: z.object({}).strict(),
  async run(ctx, _args, lang) {
    const list = await insights(ctx);
    if (!list.length) return { title: 'What needs attention', empty: true, say: t(lang, { en: () => 'Nothing needs your attention right now.', ta: () => 'இப்போது கவனிக்க வேண்டியது எதுவும் இல்லை.', hi: () => 'अभी किसी चीज़ पर ध्यान देने की ज़रूरत नहीं है।' }) };
    return {
      title: 'What needs attention',
      say: t(lang, {
        en: () => `${plural(list.length, 'thing needs', 'things need')} attention. ${list.map((i) => i.say).join(' ')}`,
        ta: () => `${list.length} விஷயங்களைக் கவனிக்க வேண்டும்: ${list.map((i) => i.title).join(', ')}.`,
        hi: () => `${list.length} चीज़ों पर ध्यान देना है: ${list.map((i) => i.title).join(', ')}।`,
      }),
      rows: list.map((i) => ({ title: i.title, sub: i.sub, tone: i.tone, to: i.to })),
    };
  },
};

/**
 * "Give me today's complete business summary" / the morning briefing: sales, money to come in,
 * attendance, enquiries and stock (each only when the person may see it), then what needs
 * attention. A part that fails (say, the inventory software is not connected) is left out.
 */
export async function summary(ctx, lang = 'en') {
  // Each part: its row title, the skill, and the one figure the summary shows from it (short label).
  const parts = [
    ['Sales', compareSales, 'Sales this month', (r) => r.stats?.[0]],
    ['Outstanding', outstanding, 'Outstanding', (r) => r.stats?.find((x) => x.label === 'Outstanding')],
    ['Attendance', absentToday, 'Absent today', (r) => r.stats?.find((x) => x.label === 'Absent')],
    ['Enquiries', pendingLeads, 'Pending enquiries', (r) => r.stats?.find((x) => x.label === 'Pending')],
  ].filter(([, s]) => s.allowed(ctx)); // stock comes with what needs attention
  const answers = await Promise.all(parts.map(([label, s, figure, pick]) => s.run(ctx, {}, lang).then((r) => ({ label, r, figure, stat: pick(r) }), () => null)));
  const list = await insights(ctx);
  const got = answers.filter(Boolean);
  const first = (s) => String(s).split(/(?<=[.।])\s/)[0];
  return {
    title: `Business summary, ${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}`,
    say: [
      t(lang, { en: () => `Here is your business today.`, ta: () => 'இன்றைய வணிகச் சுருக்கம்.', hi: () => 'आज का कारोबार।' }),
      ...got.map(({ r }) => first(r.say)),
      list.length ? t(lang, { en: () => `Also, ${plural(list.length, 'thing needs', 'things need')} attention: ${list.map((i) => i.title.toLowerCase()).join(', ')}.`, ta: () => `மேலும் ${list.length} விஷயங்களைக் கவனிக்க வேண்டும்.`, hi: () => `साथ ही ${list.length} चीज़ों पर ध्यान देना है।` }) : '',
    ].filter(Boolean).join(' '),
    stats: got.filter((g) => g.stat).map(({ figure, stat }) => ({ label: figure, value: stat.value, note: stat.note, tone: stat.tone })),
    rows: [
      ...got.map(({ label, r }) => ({ title: label, sub: first(r.say), to: r.more?.to })),
      ...list.map((i) => ({ title: i.title, sub: i.sub, tone: i.tone, to: i.to })),
    ],
  };
}

export const briefing = {
  id: 'exec.summary',
  agent: 'exec',
  level: 1,
  allowed: seesAnything,
  args: z.object({}).strict(),
  run: (ctx, _args, lang) => summary(ctx, lang),
};

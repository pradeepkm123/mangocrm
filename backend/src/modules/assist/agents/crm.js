import { z } from 'zod';
import { Lead } from '../../../models/index.js';
import { OPEN_LEAD_STAGES } from '../../../config/permissions.js';
import { can, hasFeature, scopeFilter } from '../../../middleware/auth.js';
import { branchMatch } from '../../../models/plugins.js';
import { localDate } from '../../../services/helpers.js';
import { t, plural, shortDate } from './common.js';

/** CRM agent: enquiries (leads), in the person's own lead scope, like the Leads page. */
export const pendingLeads = {
  id: 'leads.pending',
  agent: 'crm',
  level: 1,
  allowed: (ctx) => can(ctx, 'leads.view') && hasFeature(ctx, 'leads'),
  args: z.object({}).strict(),
  async run(ctx, _args, lang) {
    const today = localDate();
    const m = { tenantId: ctx.tenantId, deletedAt: null, ...scopeFilter(ctx, ['assigneeId', 'ownerId']), ...branchMatch(), stage: { $in: OPEN_LEAD_STAGES } };
    const [rows, byStage, overdue, dueToday] = await Promise.all([
      Lead.find(m).sort({ createdAt: -1 }).limit(8).select('leadNo firstName lastName company stage followUp priority interest').lean(),
      Lead.aggregate([{ $match: m }, { $group: { _id: '$stage', n: { $sum: 1 } } }]),
      Lead.countDocuments({ ...m, followUp: { $lt: today } }),
      Lead.countDocuments({ ...m, followUp: today }),
    ]);
    const total = byStage.reduce((a, s) => a + s.n, 0);
    const n = (stage) => byStage.find((s) => s._id === stage)?.n || 0;
    if (!total) {
      return { title: 'Pending enquiries', empty: true, say: t(lang, { en: () => 'You have no pending enquiries.', ta: () => 'நிலுவையில் உள்ள விசாரணைகள் எதுவும் இல்லை.', hi: () => 'कोई पूछताछ बाकी नहीं है।' }), more: { label: 'Open Leads', to: '/leads' } };
    }
    return {
      title: 'Pending enquiries',
      say: t(lang, {
        en: () => `You have ${plural(total, 'pending enquiry', 'pending enquiries')}.${overdue ? ` ${plural(overdue, 'follow-up is', 'follow-ups are')} overdue.` : ''}${dueToday ? ` ${dueToday} due today.` : ''}`,
        ta: () => `${total} விசாரணைகள் நிலுவையில் உள்ளன.${overdue ? ` ${overdue} பின்தொடர்தல்கள் தாமதமாகியுள்ளன.` : ''}${dueToday ? ` இன்று ${dueToday}.` : ''}`,
        hi: () => `${total} पूछताछ बाकी हैं।${overdue ? ` ${overdue} फ़ॉलो-अप में देर हो चुकी है।` : ''}${dueToday ? ` आज ${dueToday} फ़ॉलो-अप हैं।` : ''}`,
      }),
      stats: [
        { label: 'Pending', value: String(total) },
        { label: 'Follow-ups overdue', value: String(overdue), tone: overdue ? 'bad' : undefined },
        { label: 'Due today', value: String(dueToday), tone: dueToday ? 'warn' : undefined },
        ...OPEN_LEAD_STAGES.filter((s) => n(s)).map((s) => ({ label: s, value: String(n(s)) })),
      ],
      rows: rows.map((l) => ({
        title: `#${l.leadNo} ${[l.firstName, l.lastName].filter(Boolean).join(' ')}`,
        sub: [l.stage, l.company, l.interest, l.followUp ? `follow up ${shortDate(l.followUp)}` : null].filter(Boolean).join(' · '),
        right: l.priority || undefined,
        tone: l.followUp && l.followUp < today ? 'bad' : undefined,
        to: `/leads/${l._id}`,
      })),
      more: { label: total > rows.length ? `All ${total} in Leads` : 'Open Leads', to: '/leads' },
    };
  },
};

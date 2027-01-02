import { z } from 'zod';
import { Service } from '../../../models/index.js';
import { can, hasFeature, scopeFilter } from '../../../middleware/auth.js';
import { ApiError } from '../../../utils/errors.js';
import { findScoped } from '../../../services/helpers.js';
import { openableIds } from '../../../services/openable.js';
import { SCOPE, technicians, assign } from '../../../services/service.service.js';
import { board } from '../../hr/attendance.service.js';
import { seesTeamAttendance } from './hr.js';
import { t, plural } from './common.js';

const PRESENT = { in: 'In today', late: 'In today (late)', notIn: 'Not in yet', leave: 'On leave', absent: 'Absent', off: 'Off today' };

/** The ticket asked about: its id (the ticket page open now) or its number ("ticket 123"). */
async function ticketOf(ctx, ref) {
  const s = /^[a-f0-9]{24}$/i.test(ref)
    ? await findScoped(Service, ctx, ref, SCOPE)
    : await Service.findOne({ tenantId: ctx.tenantId, ticketNo: Number(String(ref).replace(/\D/g, '')), ...scopeFilter(ctx, SCOPE) });
  if (!s) throw ApiError.notFound('That ticket was not found');
  await s.populate([{ path: 'customerId', select: 'name' }, { path: 'technicianId', select: 'name' }]);
  return s;
}

/**
 * Technicians who could take it: in today first (when the person sees the team's attendance), then
 * the fewest open jobs. Without attendance, by open jobs only.
 */
async function candidates(ctx) {
  const techs = await technicians(ctx);
  if (!seesTeamAttendance(ctx)) return techs.map((x) => ({ ...x, presence: null }));
  const b = await board(ctx, {});
  const group = new Map(b.people.map((p) => [p.user.id, p.group]));
  const rank = (g) => (g === 'in' || g === 'late' ? 0 : g === 'notIn' ? 1 : g == null ? 2 : 3);
  return techs
    .map((x) => ({ ...x, presence: group.get(x.id) ?? null }))
    .sort((a, b2) => rank(a.presence) - rank(b2.presence) || a.openJobs - b2.openJobs);
}

const available = (c) => c.presence == null || ['in', 'late', 'notIn'].includes(c.presence);

/** Service agent: give a ticket (an installation or service job) to an available technician (level 3). */
export const assignTicket = {
  id: 'service.assign',
  agent: 'service',
  level: 3,
  allowed: (ctx) => can(ctx, 'services.assign') && hasFeature(ctx, 'service'),
  args: z.object({ service: z.string().trim().min(1).max(40), technicianId: z.string().regex(/^[a-f0-9]{24}$/i).optional() }).strict(),
  async propose(ctx, a, lang) {
    const s = await ticketOf(ctx, a.service);
    if (['Resolved', 'Cancelled'].includes(s.status)) {
      return { title: `Ticket #${s.ticketNo}`, empty: true, say: t(lang, { en: () => `Ticket ${s.ticketNo} is ${s.status.toLowerCase()}, so it can't be assigned.`, ta: () => `டிக்கெட் ${s.ticketNo} மூடப்பட்டுள்ளது.`, hi: () => `टिकट ${s.ticketNo} बंद है।` }) };
    }
    const list = await candidates(ctx);
    const other = (c) => c.id !== String(s.technicianId?._id || '');
    // Someone in (or not in yet) first; when nobody is (say, in the evening), the one with the fewest
    // open jobs who is not on leave, said plainly. Either way nothing changes until yes.
    const pick = a.technicianId ? list.find((c) => c.id === a.technicianId) : list.find((c) => available(c) && other(c)) || list.find((c) => c.presence !== 'leave' && other(c));
    if (!pick) {
      const none = !list.some(other);
      return {
        title: `Ticket #${s.ticketNo}`,
        empty: true,
        say: t(lang, {
          en: () => (none ? 'There is no other technician in your team to take it.' : 'No technician can take it: they are all on leave today.'),
          ta: () => (none ? 'இதை எடுக்க உங்கள் குழுவில் வேறு டெக்னீஷியன் இல்லை.' : 'எல்லா டெக்னீஷியன்களும் இன்று விடுப்பில் உள்ளனர்.'),
          hi: () => (none ? 'इसे लेने के लिए आपकी टीम में कोई और टेक्नीशियन नहीं है।' : 'सभी टेक्नीशियन आज छुट्टी पर हैं।'),
        }),
      };
    }
    const what = `${s.kind === 'Job' ? 'job' : 'ticket'} #${s.ticketNo}${s.issueType ? ` (${s.issueType})` : ''} for ${s.customerId?.name || 'the customer'}`;
    const presence = (c) => (c.presence ? PRESENT[c.presence] : null);
    return {
      title: `Assign #${s.ticketNo}`,
      say: t(lang, {
        en: () => (available(pick) || a.technicianId
          ? `Assign ${what} to ${pick.name}${presence(pick) ? `, ${presence(pick).toLowerCase()}` : ''} with ${plural(pick.openJobs, 'open job')}?`
          : `No technician is in now. Assign ${what} to ${pick.name} (${presence(pick).toLowerCase()}, ${plural(pick.openJobs, 'open job')}) anyway?`) + (s.technicianId ? ` It is with ${s.technicianId.name} now.` : ''),
        ta: () => `டிக்கெட் ${s.ticketNo}-ஐ ${pick.name}-க்கு ஒதுக்கவா? அவரிடம் ${pick.openJobs} திறந்த வேலைகள் உள்ளன.`,
        hi: () => `टिकट ${s.ticketNo} ${pick.name} को दूँ? उनके पास ${pick.openJobs} खुले काम हैं।`,
      }),
      stats: [
        { label: 'Ticket', value: `#${s.ticketNo}`, note: s.issueType || s.kind },
        { label: 'Customer', value: s.customerId?.name || '—' },
        { label: 'Technician', value: pick.name, note: [presence(pick), plural(pick.openJobs, 'open job')].filter(Boolean).join(' · ') },
        ...(s.technicianId ? [{ label: 'Now with', value: s.technicianId.name }] : []),
      ],
      // Someone else instead: each is the same question with that technician.
      choices: list.filter((c) => c.id !== pick.id).slice(0, 4).map((c) => ({ label: c.name, sub: [presence(c), plural(c.openJobs, 'open job')].filter(Boolean).join(' · '), args: { service: String(s._id), technicianId: c.id } })),
      proposal: { action: 'Assign', needs: 'confirm', args: { service: String(s._id), technicianId: pick.id } },
    };
  },
  async act(ctx, a, lang) {
    if (!a.technicianId) throw ApiError.badRequest('Pick the technician first');
    const s = await ticketOf(ctx, a.service);
    const out = await assign(ctx, s._id, { technicianId: a.technicianId, helperId: s.helperId || undefined });
    const name = out.technicianId?.name || 'the technician';
    return {
      title: `#${s.ticketNo} assigned`,
      done: true,
      say: t(lang, { en: () => `Done. Ticket ${s.ticketNo} is assigned to ${name}, and they have been told.`, ta: () => `முடிந்தது. டிக்கெட் ${s.ticketNo} ${name}-க்கு ஒதுக்கப்பட்டது.`, hi: () => `हो गया। टिकट ${s.ticketNo} ${name} को दे दिया गया है।` }),
      more: (await openableIds(ctx, 'service', [s._id])).size ? { label: `Open ticket #${s.ticketNo}`, to: `/services/${s._id}` } : undefined,
      audit: { entity: 'Service', entityId: s._id, summary: `Mango assigned #${s.ticketNo} to ${name}` },
    };
  },
};

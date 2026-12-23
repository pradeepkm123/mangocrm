import { z } from 'zod';
import { can, hasFeature } from '../../../middleware/auth.js';
import { board } from '../../hr/attendance.service.js';
import { t, names } from './common.js';

export const seesTeamAttendance = (ctx) => (can(ctx, 'attendance.view_team') || can(ctx, 'attendance.manage')) && hasFeature(ctx, 'attendance');

/** HR agent: who is absent, on leave or not in yet today (the people the Attendance board shows them). */
export const absentToday = {
  id: 'hr.absent',
  agent: 'hr',
  level: 1,
  allowed: seesTeamAttendance,
  args: z.object({}).strict(),
  async run(ctx, _args, lang) {
    const b = await board(ctx, {});
    const of = (g) => b.people.filter((p) => p.group === g);
    const absent = of('absent'), leave = of('leave'), notIn = of('notIn'), late = of('late');
    const nm = (list) => list.map((p) => p.user.name);
    const row = (p, label, tone) => ({ title: p.user.name, sub: [p.user.role, p.day.leaveType].filter(Boolean).join(' · ') || undefined, right: label, tone, to: '/attendance' });
    return {
      title: 'Attendance today',
      empty: !absent.length && !leave.length && !notIn.length,
      say: t(lang, {
        en: () => [
          absent.length ? `${absent.length === 1 ? '1 person is' : `${absent.length} people are`} absent today: ${names(nm(absent))}.` : 'Nobody is absent today.',
          leave.length ? `${names(nm(leave))} ${leave.length === 1 ? 'is' : 'are'} on leave.` : '',
          notIn.length ? `${notIn.length} ${notIn.length === 1 ? 'has' : 'have'} not checked in yet.` : '',
        ].filter(Boolean).join(' '),
        ta: () => [
          absent.length ? `இன்று ${absent.length} பேர் வரவில்லை: ${names(nm(absent))}.` : 'இன்று யாரும் வராமல் இல்லை.',
          leave.length ? `${leave.length} பேர் விடுப்பில் உள்ளனர்.` : '',
          notIn.length ? `${notIn.length} பேர் இன்னும் வருகை பதிவு செய்யவில்லை.` : '',
        ].filter(Boolean).join(' '),
        hi: () => [
          absent.length ? `आज ${absent.length} लोग अनुपस्थित हैं: ${names(nm(absent))}।` : 'आज कोई अनुपस्थित नहीं है।',
          leave.length ? `${leave.length} लोग छुट्टी पर हैं।` : '',
          notIn.length ? `${notIn.length} लोगों ने अभी तक चेक-इन नहीं किया है।` : '',
        ].filter(Boolean).join(' '),
      }),
      stats: [
        { label: 'People', value: String(b.counts.total) },
        { label: 'In', value: String(b.counts.in + b.counts.late), note: late.length ? `${late.length} late` : undefined, tone: 'ok' },
        { label: 'Absent', value: String(b.counts.absent), tone: b.counts.absent ? 'bad' : undefined },
        { label: 'On leave', value: String(b.counts.leave), tone: b.counts.leave ? 'warn' : undefined },
        { label: 'Not in yet', value: String(b.counts.notIn) },
      ],
      rows: [...absent.map((p) => row(p, 'Absent', 'bad')), ...leave.map((p) => row(p, 'Leave', 'warn')), ...notIn.map((p) => row(p, 'Not in yet'))].slice(0, 12),
      more: { label: 'Open Attendance', to: '/attendance' },
    };
  },
};

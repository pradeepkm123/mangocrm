import { Task, BillingDoc, Lead } from '../../models/index.js';
import { OPEN_LEAD_STAGES } from '../../config/permissions.js';
import { can, hasFeature, scopeFilter } from '../../middleware/auth.js';
import { branchMatch } from '../../models/plugins.js';
import { resolveRange, peopleInView } from '../../services/helpers.js';
import { branchTaskFilter } from '../../services/task.service.js';
import { overview } from '../../services/dashboard.service.js';
import { report as callReport } from '../calls/service.js';
import { FieldVisit } from '../field/model.js';
import { teamScope as fieldScope } from '../field/service.js';
import * as attendance from '../hr/attendance.service.js';

/**
 * "Today summary" / "This month summary" for the Help assistant.
 *
 * Every part is computed only when the caller could open the matching page: the same permission,
 * the same plan feature and the same record scope (own / team / all) as that page's list. A part
 * the caller may not see is left out of the response entirely (not sent as zero), so the client
 * cannot show it by mistake. Nothing is hard-coded; the numbers come from the same queries as the
 * dashboard, the call report, the field dashboard and the attendance screens.
 *
 *   leads       leads.view + leads          → leads added, won, follow-ups (lead scope)
 *   calls       calls.view + leads          → own calls, or the team's with calls.view_team
 *   tasks       tasks.view                  → the caller's own to-dos
 *   services    services.view + service     → jobs opened / completed / still open (job scope)
 *   field       field.use|view_team + field → visits (own, or the team's with field.view_team)
 *   billing     billing.view + billing      → quotations, invoices, money collected, still due
 *   attendance  attendance.mark + attendance → own day (today) or own month;
 *               attendance.view_team|manage → team counts; leave.approve → requests waiting
 */
export async function summary(ctx, { period = 'today' }) {
  const month = period === 'month';
  const r = resolveRange({ range: month ? 'month' : 'today' });
  const t = ctx.tenantId;
  const out = { period, from: r.fromYmd, to: r.toYmd, today: r.today, scope: ctx.scope };

  const see = {
    leads: can(ctx, 'leads.view') && hasFeature(ctx, 'leads'),
    calls: can(ctx, 'calls.view') && hasFeature(ctx, 'leads'),
    tasks: can(ctx, 'tasks.view'),
    services: can(ctx, 'services.view') && hasFeature(ctx, 'service'),
    field: (can(ctx, 'field.use') || can(ctx, 'field.view_team')) && hasFeature(ctx, 'field'),
    billing: can(ctx, 'billing.view') && hasFeature(ctx, 'billing'),
    myAttendance: can(ctx, 'attendance.mark') && hasFeature(ctx, 'attendance'),
    teamAttendance: (can(ctx, 'attendance.view_team') || can(ctx, 'attendance.manage')) && hasFeature(ctx, 'attendance'),
  };

  const jobs = [];
  const sections = [see.leads && 'leads', see.services && 'services', see.billing && 'revenue'].filter(Boolean);
  if (sections.length) {
    jobs.push(overview(ctx, { range: month ? 'month' : 'today' }, { sections }).then((d) => {
      if (d.leads) {
        out.leads = { added: d.leads.created, won: d.leads.won, followUps: { today: d.leads.followUpsToday, overdue: d.leads.followUpsOverdue } };
      }
      if (d.services) {
        const s = d.services;
        out.services = { opened: s.created, completed: s.resolved, open: s.new + s.assigned + s.inProgress + s.pending + s.awaiting, unassigned: s.unassigned };
      }
      if (d.revenue) {
        out.billing = {
          ...out.billing,
          invoices: { count: d.revenue.invoices, value: d.revenue.billed },
          collected: { count: d.revenue.payments, amount: d.revenue.collected },
          outstanding: { count: d.revenue.unpaidInvoices, amount: d.revenue.outstanding },
        };
      }
    }));
  }

  // Follow-ups still to come this month (tomorrow to month end), in the same lead scope.
  if (see.leads && month) {
    const m = { tenantId: t, deletedAt: null, ...scopeFilter(ctx, ['assigneeId', 'ownerId']), ...branchMatch(), stage: { $in: OPEN_LEAD_STAGES } };
    jobs.push(Lead.countDocuments({ ...m, followUp: { $gt: r.today, $lte: r.toYmd } }).then((n) => { out.leadsUpcoming = n; }));
  }

  if (see.billing) {
    jobs.push(BillingDoc.aggregate([
      { $match: { tenantId: t, deletedAt: null, ...branchMatch(), type: 'quotation', status: { $ne: 'Cancelled' }, date: { $gte: r.from, $lt: r.to } } },
      { $group: { _id: null, n: { $sum: 1 }, value: { $sum: '$totals.grandTotal' } } },
    ]).then(([q]) => { out.billing = { ...out.billing, quotations: { count: q?.n || 0, value: q?.value || 0 } }; }));
  }

  if (see.calls) {
    jobs.push(callReport(ctx, { from: r.fromYmd, to: r.toYmd }).then(({ totals }) => {
      out.calls = { team: can(ctx, 'calls.view_team'), total: totals.calls, incoming: totals.incoming, outgoing: totals.outgoing, missed: totals.missed, addedToLeads: totals.accepted };
    }));
  }

  if (see.tasks) {
    const own = { tenantId: t, deletedAt: null, assigneeId: ctx.userId };
    // The caller's to-dos, kept to the branch picked in the topbar switcher like the To-do page.
    jobs.push(branchTaskFilter(ctx, own).then((ofBranch) => {
      const mine = { ...own, ...ofBranch };
      return Promise.all([
        Task.countDocuments({ ...mine, done: true, doneAt: { $gte: r.from, $lt: r.to } }),
        Task.countDocuments({ ...mine, done: false, date: { $lte: r.toYmd } }),
        Task.countDocuments({ ...mine, done: false, date: { $lt: r.today } }),
      ]);
    }).then(([done, open, overdue]) => { out.tasks = { done, open, overdue }; }));
  }

  if (see.field) {
    jobs.push(peopleInView(ctx, fieldScope(ctx)).then((ids) => FieldVisit.aggregate([
      { $match: { tenantId: t, deletedAt: null, date: { $gte: r.fromYmd, $lte: r.toYmd }, ...(ids ? { userId: { $in: ids } } : {}) } },
      { $group: { _id: null, visits: { $sum: 1 }, completed: { $sum: { $cond: [{ $ifNull: ['$checkOut.at', false] }, 1, 0] } }, people: { $addToSet: '$userId' } } },
    ])).then(([v]) => {
      out.field = { team: can(ctx, 'field.view_team'), visits: v?.visits || 0, completed: v?.completed || 0, people: v?.people.length || 0 };
    }));
  }

  if (see.myAttendance || see.teamAttendance) {
    jobs.push(attendanceSummary(ctx, see, r, month).then((a) => { out.attendance = a; }));
  }

  await Promise.all(jobs);
  if (out.leads && month) out.leads.followUps.laterThisMonth = out.leadsUpcoming || 0;
  delete out.leadsUpcoming;
  return out;
}

async function attendanceSummary(ctx, see, r, month) {
  const a = {};
  const parts = [];
  if (see.myAttendance) {
    if (month) {
      parts.push(attendance.register(ctx, { month: r.today.slice(0, 7) }).then(({ summary: s }) => {
        a.me = { present: s.present, absent: s.absent, leave: s.leave, lateDays: s.late, workingDays: s.elapsedWorking, hours: s.hours };
      }));
    } else {
      parts.push(attendance.today(ctx).then((d) => {
        a.me = {
          status: d.day.code, in: d.day.in, out: d.day.out, late: d.day.late, lateMinutes: d.day.lateMinutes,
          leaveType: d.day.leaveType, holiday: d.day.holiday, pendingRequests: d.pendingRequests,
        };
      }));
    }
  }
  if (see.teamAttendance) {
    parts.push(attendance.board(ctx, {}).then(({ counts: c }) => {
      a.team = { ...a.team, today: { people: c.total, in: c.in, late: c.late, notIn: c.notIn, leave: c.leave, absent: c.absent, off: c.off } };
      // Requests waiting are only counted for people who can decide them (Attendance → Requests).
      if (can(ctx, 'leave.approve')) a.team.waiting = c.waiting;
    }));
    if (month) {
      parts.push(attendance.team(ctx, { month: r.today.slice(0, 7) }).then(({ rows }) => {
        const sum = (k) => Math.round(rows.reduce((x, row) => x + (row.summary[k] || 0), 0) * 10) / 10;
        a.team = { ...a.team, month: { people: rows.length, presentDays: sum('present'), absentDays: sum('absent'), leaveDays: sum('leave'), lateArrivals: sum('late') } };
      }));
    }
  }
  await Promise.all(parts);
  return a;
}

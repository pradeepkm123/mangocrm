import { Task, Lead, BillingDoc, Service, User } from '../../models/index.js';
import { OPEN_LEAD_STAGES, LEAD_STAGES } from '../../config/permissions.js';
import { can, hasFeature, scopeFilter } from '../../middleware/auth.js';
import { SCOPE as SERVICE_SCOPE } from '../../services/service.service.js';
import { branchTaskFilter } from '../../services/task.service.js';
import { openableIds } from '../../services/openable.js';
import * as attendance from '../hr/attendance.service.js';
import * as leave from '../hr/leave.service.js';
import { PayrollRun } from '../hr/models.js';
import { counts as callCounts } from '../calls/service.js';
import { myJobs, pendingDiscounts } from '../serviceops/jobs.service.js';
import { pendingRequests, listIssues } from '../serviceops/materials.service.js';
import * as warranty from '../serviceops/warranty.service.js';
import { FieldPlan } from '../field/model.js';
import { ProjectTask } from '../projects/model.js';
import { UPCOMING_DAYS, addDays, dateClass, daysBetween, score, toMin } from './rules.js';

/**
 * Where pending work comes from. Each source runs only when the person could open the page the
 * work lives on (the same permission and plan feature as that page's API route), and reads through
 * the same record scope (own / team / branch / all) — mostly by calling that page's own service.
 * So a recommendation can never show a record the person may not open.
 *
 * Every item: { key, kind, priority, title, reason, params, due, time, overdueDays, record, module,
 * action: { label, to }, guide, score, count? }. Titles and reasons are plain English built from the
 * record; `kind` + `params` let the app say the same thing in Tamil or Hindi.
 */

const IST = 'Asia/Kolkata';
export function clock(now = new Date()) {
  const ymd = now.toLocaleDateString('en-CA', { timeZone: IST });
  const hm = now.toLocaleTimeString('en-GB', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: false });
  return { now, ymd, hm, min: toMin(hm) };
}
const ymdOf = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: IST }) : null);
const hmOf = (d) => (d ? new Date(d).toLocaleTimeString('en-GB', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: false }) : null);
const sid = (v) => String(v?._id || v || '');
const same = (a, b) => sid(a) === sid(b);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const rupees = (paise) => `₹${Math.round((paise || 0) / 100).toLocaleString('en-IN')}`;
const fmtDate = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const lateText = (days) => (days === 1 ? '1 day late' : `${days} days late`);
/** A status as a key part ("Back from partner" → back_from_partner). */
export const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
const leadName = (l) => [l.firstName, l.lastName].filter(Boolean).join(' ') + (l.company ? ` (${l.company})` : '');

function item(o) {
  return {
    params: {}, due: null, time: null, overdueDays: 0, record: null, guide: null, score: 0, value: 0, ...o,
  };
}

// ---------------------------------------------------------------------------------------------
// Attendance: check in (and check out after the shift)

async function attendanceItems(ctx, c) {
  const t = await attendance.today(ctx);
  const d = t.day || {};
  if (d.off || ['leave', 'na'].includes(d.code)) return [];
  const { shiftStart, shiftEnd } = t.rules || {};
  if (!t.checkIn) {
    const started = shiftStart && c.min >= toMin(shiftStart);
    return [item({
      key: `checkin:${c.ymd}`, kind: 'checkin', priority: started ? 'critical' : 'high',
      title: 'Check in for today',
      reason: started ? `Your shift started at ${shiftStart} and you are not checked in yet.` : `Your shift starts at ${shiftStart}.`,
      params: { shiftStart, started: Boolean(started) }, due: c.ymd, time: shiftStart || null,
      module: 'attendance', action: { label: 'Check in', to: '/attendance' }, guide: 'attendance-checkin',
      score: score({ weight: 50, minutesAway: shiftStart ? toMin(shiftStart) - c.min : null }),
    })];
  }
  if (!t.checkOut && shiftEnd && c.min > toMin(shiftEnd)) {
    return [item({
      key: `checkout:${c.ymd}`, kind: 'checkout', priority: 'normal', title: 'Check out for the day',
      reason: `Your shift ended at ${shiftEnd}.`, params: { shiftEnd }, due: c.ymd, time: shiftEnd,
      module: 'attendance', action: { label: 'Check out', to: '/attendance' },
    })];
  }
  return [];
}

// ---------------------------------------------------------------------------------------------
// To-dos and meetings (the person's own list; work assigned by someone else ranks higher)

async function taskItems(ctx, c) {
  const mine = { tenantId: ctx.tenantId, deletedAt: null, assigneeId: ctx.userId, done: false, date: { $lte: addDays(c.ymd, UPCOMING_DAYS) } };
  // Under a branch picked in the switcher: only the to-dos the To-do page shows for that branch.
  const ofBranch = await branchTaskFilter(ctx, mine);
  const rows = await Task.find({ ...mine, ...ofBranch })
    .sort({ date: 1, time: 1 }).limit(80).select('title date time priority type createdBy related');
  const others = [...new Set(rows.filter((t) => t.createdBy && !same(t.createdBy, ctx.userId)).map((t) => sid(t.createdBy)))];
  const names = new Map((await User.find({ tenantId: ctx.tenantId, _id: { $in: others } }).select('name').setOptions({ withDeleted: true })).map((u) => [sid(u), u.name]));
  // A to-do can be linked to a record its owner cannot open; such a row leads to the to-do list instead.
  const linkedTo = (kind) => rows.filter((t) => t.related?.kind === kind && t.related.id).map((t) => t.related.id);
  const opens = new Set((await Promise.all(['lead', 'service', 'customer'].map(async (k) => [...(await openableIds(ctx, k, linkedTo(k)))].map((id) => `${k}:${id}`)))).flat());
  const out = [];
  for (const t of rows) {
    let priority = dateClass({ due: t.date, today: c.ymd, important: t.priority === 'High' });
    if (!priority) continue;
    const meeting = t.type === 'Meeting';
    const minutesAway = t.date === c.ymd && t.time ? toMin(t.time) - c.min : null;
    if (meeting && minutesAway != null && minutesAway <= 30 && minutesAway >= -60) priority = 'critical';
    const overdueDays = Math.max(0, daysBetween(t.date, c.ymd));
    const by = names.get(sid(t.createdBy)) || null;
    const when = overdueDays ? `Was due ${fmtDate(t.date)}, ${lateText(overdueDays)}` : t.date === c.ymd ? (t.time ? `Today at ${t.time}` : 'Due today') : `Due ${fmtDate(t.date)}${t.time ? ` at ${t.time}` : ''}`;
    const rel = t.related?.kind && t.related?.id ? t.related : null;
    const link = rel && opens.has(`${rel.kind}:${sid(rel.id)}`) ? rel : null;
    const to = link ? `/${link.kind}s/${link.id}` : '/todo';
    out.push(item({
      key: `task:${sid(t._id)}:${t.date}`, kind: meeting ? 'meeting' : 'task', priority,
      title: t.title, reason: `${when}${by ? ` · assigned by ${by}` : ''}${t.priority === 'High' ? ' · High priority' : ''}.`,
      params: { title: t.title, type: t.type, date: t.date, time: t.time || null, by, high: t.priority === 'High' },
      due: t.date, time: t.time || null, overdueDays,
      record: { type: 'task', id: sid(t._id), label: t.title, related: rel ? { kind: rel.kind, id: sid(rel.id), label: rel.label || null } : null },
      module: 'tasks', action: { label: meeting ? 'Open meeting' : link ? 'Open' : 'Open to-do list', to },
      score: score({ overdueDays, assignedByOther: Boolean(by), minutesAway, weight: t.priority === 'High' ? 4 : 0 }),
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Leads: follow-ups (customer commitments), new enquiries, and for managers the team's backlog

async function followupItems(ctx, c) {
  const t = ctx.tenantId;
  const mine = { $or: [{ assigneeId: ctx.userId }, { assigneeId: null, ownerId: ctx.userId }] };
  const open = { tenantId: t, deletedAt: null, stage: { $in: OPEN_LEAD_STAGES } };
  const [due, fresh] = await Promise.all([
    Lead.find({ ...open, ...mine, followUp: { $lte: addDays(c.ymd, UPCOMING_DAYS) } }).sort({ followUp: 1 }).limit(60)
      .select('leadNo firstName lastName company phone stage followUp value priority'),
    Lead.find({ ...open, ...mine, stage: LEAD_STAGES[0], $and: [{ $or: [{ followUp: null }, { followUp: { $exists: false } }, { followUp: '' }] }], createdAt: { $gte: new Date(Date.now() - 30 * 864e5) } })
      .sort({ createdAt: 1 }).limit(20).select('leadNo firstName lastName company phone stage createdAt value'),
  ]);
  const out = [];
  for (const l of due) {
    const priority = dateClass({ due: l.followUp, today: c.ymd, strict: true });
    if (!priority) continue;
    const overdueDays = Math.max(0, daysBetween(l.followUp, c.ymd));
    const name = leadName(l);
    out.push(item({
      key: `followup:${sid(l._id)}:${l.followUp}`, kind: 'followup', priority,
      title: `Follow up with ${name}`,
      reason: overdueDays ? `You promised a follow-up on ${fmtDate(l.followUp)}; it is ${lateText(overdueDays)}.` : l.followUp === c.ymd ? 'Follow-up due today.' : `Follow-up due ${fmtDate(l.followUp)}.`,
      params: { name, stage: l.stage, followUp: l.followUp, value: l.value || 0, phone: l.phone || null },
      due: l.followUp, overdueDays, value: l.value || 0,
      record: { type: 'lead', id: sid(l._id), label: name },
      module: 'leads', action: { label: 'Open lead', to: `/leads/${sid(l._id)}` }, guide: 'log-followup',
      score: score({ overdueDays, weight: l.priority === 'Hot' ? 4 : 0, value: l.value }),
    }));
  }
  for (const l of fresh) {
    const name = leadName(l);
    out.push(item({
      key: `lead-new:${sid(l._id)}`, kind: 'lead-new', priority: 'normal',
      title: `Make first contact with ${name}`,
      reason: `New enquiry from ${fmtDate(ymdOf(l.createdAt))} with no follow-up date yet.`,
      params: { name, since: ymdOf(l.createdAt), phone: l.phone || null },
      record: { type: 'lead', id: sid(l._id), label: name },
      module: 'leads', action: { label: 'Open lead', to: `/leads/${sid(l._id)}` }, guide: 'log-followup',
      score: score({ overdueDays: Math.max(0, daysBetween(ymdOf(l.createdAt), c.ymd)) }),
    }));
  }

  // Managers: the team's overdue follow-ups (others' leads in scope), and new leads nobody owns yet.
  if (ctx.scope !== 'own') {
    // Others' leads only (teamIds never includes the person); unassigned leads are counted below.
    const team = { ...open, assigneeId: ctx.scope === 'all' ? { $nin: [ctx.userId, null] } : { $in: ctx.teamIds || [] } };
    const n = await Lead.countDocuments({ ...team, followUp: { $lt: c.ymd } });
    if (n) {
      out.push(item({
        key: `team-followups:${c.ymd}`, kind: 'team-followups', priority: 'normal', count: n,
        title: `${plural(n, 'follow-up')} overdue in your team`,
        reason: 'Leads of your team whose promised follow-up date has passed.',
        params: { n }, module: 'leads', action: { label: 'See them', to: '/leads?due=overdue' }, score: score({ weight: Math.min(n, 20) }),
      }));
    }
  }
  if (can(ctx, 'leads.assign')) {
    const n = await Lead.countDocuments({ ...open, assigneeId: null, ...(ctx.scope === 'all' ? {} : scopeFilter(ctx, ['ownerId'])) });
    if (n) {
      out.push(item({
        key: `leads-unassigned:${c.ymd}`, kind: 'leads-unassigned', priority: 'high', count: n,
        title: `Give ${plural(n, 'new lead')} to a salesperson`,
        reason: 'Open leads with nobody assigned; nobody is following them up.',
        params: { n }, module: 'leads', action: { label: 'Assign leads', to: '/leads' }, score: score({ weight: Math.min(n, 20) }),
      }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Call leads: own calls waiting for a decision or a call back; ignore requests for managers

async function callItems(ctx, c) {
  const out = [];
  const mine = await callCounts(ctx, { userId: String(ctx.userId) });
  if (mine.pending) {
    out.push(item({
      key: `calls-waiting:${c.ymd}`, kind: 'calls-waiting', priority: 'high', count: mine.pending,
      title: `Decide ${plural(mine.pending, 'waiting call')}`, reason: 'Add each new caller to leads, or ignore the call with a reason.',
      params: { n: mine.pending }, module: 'calls', action: { label: 'Open Call leads', to: '/calls?status=pending' }, guide: 'decide-call', score: score({ weight: Math.min(mine.pending, 20) }),
    }));
  }
  if (mine.missed) {
    out.push(item({
      key: `calls-missed:${c.ymd}`, kind: 'calls-missed', priority: 'high', count: mine.missed,
      title: `Call back ${plural(mine.missed, 'missed call')}`, reason: 'Missed calls stay here until someone calls the number back.',
      params: { n: mine.missed }, module: 'calls', action: { label: 'See missed calls', to: '/calls?status=missed' }, score: score({ weight: Math.min(mine.missed, 20) }),
    }));
  }
  if (can(ctx, 'calls.manage')) {
    const team = await callCounts(ctx, {});
    if (team.ignore_requested) {
      out.push(item({
        key: `calls-ignore:${c.ymd}`, kind: 'calls-ignore', priority: 'high', count: team.ignore_requested,
        title: `Approve or send back ${plural(team.ignore_requested, 'ignore request')}`, reason: 'Your team asked to ignore these calls; they wait for your decision.',
        params: { n: team.ignore_requested }, module: 'calls', action: { label: 'Decide', to: '/calls?status=ignore_requested' }, score: score({ weight: Math.min(team.ignore_requested, 20) }),
      }));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Quotations and invoices (own documents for own-scope roles; the branch's for the office)

async function billingItems(ctx, c) {
  const own = ctx.scope === 'own' ? { createdBy: ctx.userId } : {};
  const t = ctx.tenantId;
  const [quotes, invoices] = await Promise.all([
    BillingDoc.find({ tenantId: t, deletedAt: null, type: 'quotation', status: { $in: ['Approved', 'Draft', 'Sent'] }, ...own }).sort({ date: -1 }).limit(80)
      .select('number status date customerSnapshot totals createdBy'),
    BillingDoc.find({ tenantId: t, deletedAt: null, type: 'invoice', status: { $in: ['Unpaid', 'Partially Paid'] }, dueDate: { $lt: new Date(`${c.ymd}T00:00:00+05:30`) }, ...own })
      .sort({ dueDate: 1 }).limit(40).select('number status dueDate customerSnapshot totals amountPaid amountCredited'),
  ]);
  const out = [];
  for (const q of quotes) {
    const who = q.customerSnapshot?.company || q.customerSnapshot?.name || 'the customer';
    const total = rupees(q.totals?.grandTotal);
    const value = q.totals?.grandTotal || 0;
    const base = { record: { type: 'billing', id: sid(q._id), label: q.number }, module: 'billing', params: { number: q.number, customer: who, total }, value };
    if (q.status === 'Approved' && can(ctx, 'billing.create')) {
      out.push(item({
        ...base, key: `quote-convert:${sid(q._id)}`, kind: 'quote-convert', priority: 'high',
        title: `Make the invoice for quotation ${q.number}`, reason: `${who} approved this quotation (${total}). The next step is the invoice.`,
        action: { label: 'Open quotation', to: `/billing/${sid(q._id)}` }, guide: 'convert-quotation', score: score({ weight: 6, value }),
      }));
    } else if (q.status === 'Draft' && same(q.createdBy, ctx.userId)) {
      out.push(item({
        ...base, key: `quote-draft:${sid(q._id)}`, kind: 'quote-draft', priority: 'normal',
        title: `Finish and send quotation ${q.number}`, reason: `Saved as a draft for ${who}; the customer has not seen it yet.`,
        action: { label: 'Open draft', to: `/billing/${sid(q._id)}` }, score: score({ overdueDays: Math.max(0, daysBetween(ymdOf(q.date), c.ymd)), value }),
      }));
    } else if (q.status === 'Sent' && same(q.createdBy, ctx.userId)) {
      const age = daysBetween(ymdOf(q.date), c.ymd);
      if (age >= 3) {
        out.push(item({
          ...base, key: `quote-followup:${sid(q._id)}`, kind: 'quote-followup', priority: 'normal',
          title: `Ask ${who} about quotation ${q.number}`, reason: `Sent ${plural(age, 'day')} ago (${total}) and no answer is recorded yet.`,
          params: { ...base.params, age }, action: { label: 'Open quotation', to: `/billing/${sid(q._id)}` }, score: score({ overdueDays: age - 3, value }),
        }));
      }
    }
  }
  for (const d of invoices) {
    const who = d.customerSnapshot?.company || d.customerSnapshot?.name || 'the customer';
    const balance = Math.max(0, (d.totals?.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0));
    if (!balance) continue;
    const overdueDays = Math.max(1, daysBetween(ymdOf(d.dueDate), c.ymd));
    out.push(item({
      key: `invoice-overdue:${sid(d._id)}`, kind: 'invoice-overdue', priority: overdueDays >= 30 ? 'critical' : 'high',
      title: `Collect ${rupees(balance)} from ${who}`, reason: `Invoice ${d.number} was due ${fmtDate(ymdOf(d.dueDate))}; it is ${lateText(overdueDays)}.`,
      params: { number: d.number, customer: who, balance: rupees(balance), overdueDays }, due: ymdOf(d.dueDate), overdueDays, value: balance,
      record: { type: 'billing', id: sid(d._id), label: d.number }, module: 'billing',
      action: { label: can(ctx, 'payments.create') ? 'Record payment' : 'Open invoice', to: `/billing/${sid(d._id)}` }, guide: can(ctx, 'payments.create') ? 'record-payment' : null,
      score: score({ overdueDays, value: balance }),
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Service: tickets to assign or bill (office), the person's own jobs (crew), discount decisions

async function serviceItems(ctx, c) {
  const out = [];
  const t = ctx.tenantId;
  const scoped = { tenantId: t, deletedAt: null, ...scopeFilter(ctx, SERVICE_SCOPE) };
  const jobs = [];
  if (can(ctx, 'services.assign')) {
    jobs.push(Service.find({ ...scoped, status: 'New', technicianId: null }).sort({ createdAt: 1 }).limit(30)
      .populate({ path: 'customerId', select: 'name' }).select('ticketNo issueType customerId createdAt kind').then((rows) => {
        for (const s of rows) {
          const hours = Math.floor((c.now - s.createdAt) / 36e5);
          const who = s.customerId?.name || 'a customer';
          out.push(item({
            key: `ticket-assign:${sid(s._id)}`, kind: 'ticket-assign', priority: hours >= 24 ? 'critical' : 'high',
            title: `Pick a technician for ticket #${s.ticketNo}`, reason: `${s.issueType || s.kind} for ${who}, waiting ${hours >= 24 ? plural(Math.floor(hours / 24), 'day') : plural(Math.max(hours, 0), 'hour')} with nobody assigned.`,
            params: { ticketNo: s.ticketNo, customer: who, issue: s.issueType || s.kind, hours },
            record: { type: 'service', id: sid(s._id), label: `#${s.ticketNo}` }, module: 'services',
            action: { label: 'Assign technician', to: `/services/${sid(s._id)}` }, guide: 'assign-technician',
            score: score({ overdueDays: Math.floor(hours / 24), weight: 3 }),
          }));
        }
      }));
    jobs.push(pendingDiscounts(ctx).then((rows) => {
      for (const r of rows) {
        if (r.open === false) continue; // not this person's to decide: its ticket does not open for them
        out.push(item({
          key: `discount-decide:${r.serviceId}:${r.request?.requestedAt ? new Date(r.request.requestedAt).getTime() : 0}`, kind: 'discount-decide', priority: 'high',
          title: `Decide the discount asked on ticket #${r.ticketNo}`, reason: `${r.request?.requestedByName || 'The technician'} asked for ${rupees(r.request?.amount)} off for ${r.customer || 'the customer'}.`,
          params: { ticketNo: r.ticketNo, customer: r.customer || null, amount: rupees(r.request?.amount), by: r.request?.requestedByName || null },
          record: { type: 'service', id: r.serviceId, label: `#${r.ticketNo}` }, module: 'services',
          action: { label: 'Decide', to: `/services/${r.serviceId}` }, score: score({ weight: 4 }),
        }));
      }
    }));
  }
  if (can(ctx, 'billing.create') && hasFeature(ctx, 'billing')) {
    jobs.push(Service.find({ ...scoped, status: 'Awaiting Payment', billing: 'office', 'bill.no': null }).sort({ doneAt: 1 }).limit(30)
      .populate({ path: 'customerId', select: 'name' }).select('ticketNo customerId doneAt').then((rows) => {
        for (const s of rows) {
          out.push(item({
            key: `ticket-bill:${sid(s._id)}`, kind: 'ticket-bill', priority: 'high',
            title: `Make the bill for ticket #${s.ticketNo}`, reason: `The work for ${s.customerId?.name || 'the customer'} is done and waits for the office bill.`,
            params: { ticketNo: s.ticketNo, customer: s.customerId?.name || null },
            record: { type: 'service', id: sid(s._id), label: `#${s.ticketNo}` }, module: 'services',
            action: { label: 'Open ticket', to: `/services/${sid(s._id)}` }, score: score({ overdueDays: Math.max(0, daysBetween(ymdOf(s.doneAt) || c.ymd, c.ymd)), weight: 2 }),
          }));
        }
      }));
  }
  jobs.push(myJobs(ctx, { tab: 'open' }).then(({ data }) => {
    const endOfToday = new Date(`${addDays(c.ymd, 1)}T00:00:00+05:30`);
    for (const j of data) {
      const who = j.customer?.name || 'the customer';
      const base = { record: { type: 'service', id: j.id, label: `#${j.ticketNo}` }, module: 'jobs', params: { ticketNo: j.ticketNo, customer: who, issue: j.issueType || j.kind } };
      const visit = j.scheduledAt ? new Date(j.scheduledAt) : null;
      if (j.status === 'Assigned') {
        if (visit && visit >= endOfToday) {
          const days = daysBetween(c.ymd, ymdOf(visit));
          if (days > UPCOMING_DAYS) continue;
          out.push(item({ ...base, key: `job-start:${j.id}`, kind: 'job-start', priority: 'upcoming', title: `Visit ${who} for ticket #${j.ticketNo}`, reason: `Visit set for ${fmtDate(ymdOf(visit))} at ${hmOf(visit)}.`, due: ymdOf(visit), time: hmOf(visit), action: { label: 'Open job', to: `/services/${j.id}` } }));
          continue;
        }
        const late = visit && visit < c.now;
        out.push(item({
          ...base, key: `job-start:${j.id}`, kind: 'job-start', priority: late ? 'critical' : 'high',
          title: `Start work on ticket #${j.ticketNo}`, reason: visit ? `${j.issueType || 'Job'} for ${who}; visit ${late ? 'was' : 'is'} at ${hmOf(visit)}${ymdOf(visit) !== c.ymd ? ` on ${fmtDate(ymdOf(visit))}` : ''}.` : `${j.issueType || 'Job'} for ${who} is assigned to you.`,
          due: visit ? ymdOf(visit) : null, time: visit ? hmOf(visit) : null, overdueDays: visit ? Math.max(0, daysBetween(ymdOf(visit), c.ymd)) : 0,
          action: { label: 'Open job', to: `/services/${j.id}` }, guide: 'start-job',
          score: score({ overdueDays: visit ? Math.max(0, daysBetween(ymdOf(visit), c.ymd)) : 0, minutesAway: visit && ymdOf(visit) === c.ymd ? toMin(hmOf(visit)) - c.min : null, weight: 3 }),
        }));
      } else if (j.status === 'In Progress') {
        out.push(item({ ...base, key: `job-finish:${j.id}`, kind: 'job-finish', priority: 'high', title: `Finish ticket #${j.ticketNo}`, reason: `Work started for ${who}; mark it done (or pending with a reason) when you finish.`, action: { label: 'Open job', to: `/services/${j.id}` }, score: score({ weight: 5 }) }));
      } else if (j.status === 'Work Pending') {
        out.push(item({ ...base, key: `job-pending:${j.id}`, kind: 'job-pending', priority: 'normal', title: `Resume ticket #${j.ticketNo}`, reason: `On hold${j.pendingReason ? `: ${j.pendingReason}` : ''}.`, params: { ...base.params, reason: j.pendingReason || null }, action: { label: 'Open job', to: `/services/${j.id}` } }));
      } else if (j.status === 'Awaiting Payment' && j.due > 0) {
        out.push(item({ ...base, key: `job-collect:${j.id}`, kind: 'job-collect', priority: 'high', title: `Collect ${rupees(j.due)} for ticket #${j.ticketNo}`, reason: `The work for ${who} is done; the payment is still to be collected.`, params: { ...base.params, amount: rupees(j.due) }, value: j.due, action: { label: 'Open job', to: `/services/${j.id}` }, score: score({ weight: 4, value: j.due }) }));
      }
    }
  }));
  await Promise.all(jobs);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Job materials: parts to issue (approvers), missing parts to explain (crew) or decide (approvers)

async function materialItems(ctx) {
  const out = [];
  const jobs = [];
  if (can(ctx, 'materials.approve')) {
    jobs.push(pendingRequests(ctx).then((rows) => {
      for (const r of rows) {
        if (r.open === false) continue; // not this person's to issue: its ticket does not open for them
        out.push(item({
          key: `parts-issue:${r.serviceId}:${sid(r.line?.id || r.line?._id)}`, kind: 'parts-issue', priority: 'high',
          title: `Issue ${r.line?.qty || ''} ${r.line?.name || 'parts'} for ticket #${r.ticketNo}`.replace(/\s+/g, ' '),
          reason: `${r.technician || 'The technician'} asked for this part for ${r.customer || 'the customer'}'s job.`,
          params: { ticketNo: r.ticketNo, name: r.line?.name || null, qty: r.line?.qty || null, technician: r.technician || null },
          record: { type: 'service', id: r.serviceId, label: `#${r.ticketNo}` }, module: 'services',
          action: { label: 'Open ticket', to: `/services/${r.serviceId}` }, score: score({ weight: 4 }),
        }));
      }
    }));
  }
  jobs.push(listIssues(ctx, { status: 'open' }).then(({ data }) => {
    for (const i of data) {
      const crew = same(i.technicianId, ctx.userId) || same(i.helperId, ctx.userId);
      const base = { record: { type: 'issue', id: sid(i._id), label: `${i.name} · #${i.ticketNo}` }, module: 'issues', params: { name: i.name, ticketNo: i.ticketNo, qty: i.qty } };
      if (crew && ['open', 'with_technician'].includes(i.status) && !i.reason?.at) {
        out.push(item({ ...base, key: `issue-explain:${sid(i._id)}`, kind: 'issue-explain', priority: 'high', title: `Explain the missing ${i.name} (ticket #${i.ticketNo})`, reason: 'A part given for this job was neither used nor returned. Say what happened to it.', action: { label: 'Explain', to: '/issues' }, score: score({ weight: 2 }) }));
      } else if (can(ctx, 'materials.approve') && i.status === 'awaiting_decision') {
        out.push(item({ ...base, key: `issue-decide:${sid(i._id)}`, kind: 'issue-decide', priority: 'normal', title: `Settle the missing ${i.name} (ticket #${i.ticketNo})`, reason: `${i.reason?.byName || 'The technician'} explained it; take it back, write it off or cut it from salary.`, action: { label: 'Decide', to: '/issues' } }));
      }
    }
  }));
  await Promise.all(jobs);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Warranty & service cases: overdue ones, and ones ready to hand back

async function warrantyItems(ctx) {
  const [overdue, ready] = await Promise.all([warranty.list(ctx, { tab: 'overdue', limit: 30 }), can(ctx, 'warranty.edit') ? warranty.list(ctx, { tab: 'ready', limit: 30 }) : { data: [] }]);
  const out = [];
  const seen = new Set();
  for (const w of overdue.data) {
    seen.add(w.id);
    out.push(item({
      key: `warranty-overdue:${w.id}:${w.expectedBackOn || ''}`, kind: 'warranty-overdue', priority: 'high',
      title: `Chase case #${w.caseNo}: ${w.item}`, reason: w.expectedBackOn ? `Expected back on ${fmtDate(w.expectedBackOn)}; it is ${w.status.toLowerCase()}.` : `The case is past its expected date (${w.status}).`,
      params: { caseNo: w.caseNo, item: w.item, status: w.status, expectedBackOn: w.expectedBackOn || null }, due: w.expectedBackOn || null,
      record: { type: 'warranty', id: w.id, label: `#${w.caseNo}` }, module: 'warranty', action: { label: 'Open case', to: `/warranty/${w.id}` }, score: score({ weight: 2 }),
    }));
  }
  for (const w of ready.data) {
    if (seen.has(w.id)) continue;
    out.push(item({
      key: `warranty-ready:${w.id}:${slug(w.status)}`, kind: 'warranty-ready', priority: 'normal',
      title: `Hand back case #${w.caseNo}: ${w.item}`, reason: `${w.status}: tell ${w.customerId?.name || 'the customer'} and close the case when it is delivered.`,
      params: { caseNo: w.caseNo, item: w.item, status: w.status, customer: w.customerId?.name || null },
      record: { type: 'warranty', id: w.id, label: `#${w.caseNo}` }, module: 'warranty', action: { label: 'Open case', to: `/warranty/${w.id}` },
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Leave, permission and attendance requests this person may decide

async function leaveItems(ctx, c) {
  const rows = await leave.list(ctx, { scope: 'team', status: 'waiting' });
  const out = [];
  for (const r of rows) {
    if (!r.canDecide || r.mine) continue;
    const name = r.userId?.name || 'Someone';
    const cancel = r.status === 'approved';
    const kindText = { leave: 'leave', permission: 'permission', weekoff: 'week-off change', attendance: 'attendance' }[r.kind] || r.kind;
    const startsIn = daysBetween(c.ymd, r.from);
    out.push(item({
      key: `leave-decide:${r.id}:${cancel ? 'cancel' : 'new'}`, kind: cancel ? 'leave-cancel' : 'leave-decide', priority: startsIn <= 1 ? 'critical' : 'high',
      title: cancel ? `${name} wants to cancel approved ${kindText}` : `Decide ${name}'s ${kindText} request`,
      reason: `${r.from === r.to ? fmtDate(r.from) : `${fmtDate(r.from)} – ${fmtDate(r.to)}`}${r.reason ? ` · “${String(r.reason).slice(0, 80)}”` : ''}${startsIn <= 1 ? ' · starts very soon' : ''}.`,
      params: { name, kind: r.kind, from: r.from, to: r.to },
      due: r.from, record: { type: 'leave', id: r.id, label: name }, module: 'attendance',
      action: { label: 'Decide', to: '/attendance?tab=requests' }, guide: 'approve-leave', score: score({ weight: Math.max(0, 5 - startsIn) }),
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Field visits planned for today

async function fieldItems(ctx, c) {
  const rows = await FieldPlan.find({ tenantId: ctx.tenantId, deletedAt: null, userId: ctx.userId, date: c.ymd, status: 'planned' }).sort({ createdAt: 1 }).limit(30);
  return rows.map((p) => {
    const who = p.target?.label || p.target?.name || p.target?.company || 'a customer';
    return item({
      key: `field-visit:${sid(p._id)}`, kind: 'field-visit', priority: 'high', title: `Visit ${who}`,
      reason: `Planned for today${p.note ? `: ${p.note}` : ''}. Check in when you reach.`, params: { name: who, note: p.note || null },
      due: c.ymd, record: { type: 'plan', id: sid(p._id), label: who }, module: 'field', action: { label: 'Open Field Visits', to: '/field-visits' }, guide: 'field-checkin', score: score({ weight: 2 }),
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Project tasks given to this person

async function projectItems(ctx, c) {
  const rows = await ProjectTask.find({ tenantId: ctx.tenantId, deletedAt: null, assigneeId: ctx.userId, status: { $ne: 'done' }, dueDate: { $lte: addDays(c.ymd, UPCOMING_DAYS) } })
    .sort({ dueDate: 1 }).limit(40).populate({ path: 'projectId', select: 'name status deletedAt' });
  const out = [];
  for (const t of rows) {
    const p = t.projectId;
    if (!p || p.deletedAt || ['Completed', 'Cancelled'].includes(p.status)) continue;
    const priority = dateClass({ due: t.dueDate, today: c.ymd });
    if (!priority) continue;
    const overdueDays = Math.max(0, daysBetween(t.dueDate, c.ymd));
    out.push(item({
      key: `project-task:${sid(t._id)}:${t.dueDate}`, kind: 'project-task', priority,
      title: `${t.title} (${p.name})`, reason: overdueDays ? `Was due ${fmtDate(t.dueDate)}, ${lateText(overdueDays)}.` : t.dueDate === c.ymd ? 'Due today.' : `Due ${fmtDate(t.dueDate)}.`,
      params: { title: t.title, project: p.name, due: t.dueDate }, due: t.dueDate, overdueDays,
      record: { type: 'project', id: sid(p._id), label: p.name }, module: 'projects', action: { label: 'Open project', to: `/projects/${sid(p._id)}` },
      score: score({ overdueDays }),
    }));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Payroll: finalise the month (only for organisations that run payroll in MangoFlo)

async function payrollItems(ctx, c) {
  const day = Number(c.ymd.slice(8, 10));
  if (day < 25 && day > 7) return [];
  if (!(await PayrollRun.exists({ tenantId: ctx.tenantId }))) return [];
  const month = day >= 25 ? c.ymd.slice(0, 7) : addDays(`${c.ymd.slice(0, 7)}-01`, -1).slice(0, 7);
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month }).select('status');
  if (run?.status === 'finalised') return [];
  const label = new Date(`${month}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return [item({
    key: `payroll:${month}`, kind: 'payroll', priority: day <= 7 ? 'high' : 'normal',
    title: `Finalise payroll for ${label}`, reason: day <= 7 ? 'The month has ended and its salary is not finalised yet.' : 'The month ends soon: check attendance, then finalise and send the slips.',
    params: { month, label }, module: 'payroll', action: { label: 'Open Payroll', to: `/payroll?month=${month}` },
  })];
}

/** All sources with the permission and plan feature each needs (the same as its page). */
export const SOURCES = [
  { key: 'attendance', when: (x) => can(x, 'attendance.mark') && hasFeature(x, 'attendance'), run: attendanceItems },
  { key: 'tasks', when: (x) => can(x, 'tasks.view'), run: taskItems },
  { key: 'leads', when: (x) => can(x, 'leads.view') && hasFeature(x, 'leads'), run: followupItems },
  { key: 'calls', when: (x) => can(x, 'calls.view') && hasFeature(x, 'leads'), run: callItems },
  { key: 'billing', when: (x) => can(x, 'billing.view') && hasFeature(x, 'billing'), run: billingItems },
  { key: 'services', when: (x) => can(x, 'services.view') && hasFeature(x, 'service'), run: serviceItems },
  { key: 'materials', when: (x) => (can(x, 'materials.use') || can(x, 'materials.approve')) && hasFeature(x, 'service'), run: materialItems },
  { key: 'warranty', when: (x) => can(x, 'warranty.view') && hasFeature(x, 'service'), run: warrantyItems },
  { key: 'leave', when: (x) => can(x, 'leave.approve') && hasFeature(x, 'attendance'), run: leaveItems },
  { key: 'field', when: (x) => can(x, 'field.use') && hasFeature(x, 'field'), run: fieldItems },
  { key: 'projects', when: (x) => can(x, 'projects.view') && hasFeature(x, 'leads'), run: projectItems },
  { key: 'payroll', when: (x) => can(x, 'payroll.manage') && hasFeature(x, 'attendance'), run: payrollItems },
];

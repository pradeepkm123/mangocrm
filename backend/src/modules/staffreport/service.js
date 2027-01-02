import { User, Role, Lead, Service, Payment, BillingDoc, AuditLog } from '../../models/index.js';
import { branchMatch, branchValue } from '../../models/plugins.js';
import { can, hasFeature, assertId, scopeIds } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { localDate } from '../../services/helpers.js';
import { openableIds } from '../../services/openable.js';
import { CallLog } from '../calls/model.js';
import { FieldDay, FieldVisit } from '../field/model.js';
import { WarrantyCase } from '../serviceops/model.js';
import { WaMessage, WaNumber, WaThread } from '../whatsapp/model.js';
import { attSettings, loadPeriod, buildDays, summarise } from '../hr/calendar.js';
import { Attendance } from '../hr/models.js';
import { TALLY, ANSWERED } from '../champions/service.js';
import { hrPrivateAuditHidden, ownExitAuditHidden, mergeHidden } from '../hrms/audit-scope.js';
import { oldDataAuditHidden } from '../olddata/audit-scope.js';
import { purchasingAuditHidden } from '../procure/audit-scope.js';

/**
 * Staff report: how much each person did between two days (India time, both inclusive) — leads,
 * quotations, invoices, calls, tickets, services, warranty cases, money collected, field visits,
 * travel and attendance — read from the records themselves, never stored totals.
 *
 *   leads        Leads the person added (Lead.ownerId, createdAt).
 *   converted    Leads moved to Closed Won in the period, for their assignee (else the person who added them).
 *   followups    As Champions counts them: notes on existing leads, calls with a lead's number, follow-up dates moved.
 *   quotations / invoices   Documents the person made (BillingDoc.createdBy, createdAt), cancelled ones left out; value = grand total.
 *   calls        Answered calls on the person's phone (incoming + outgoing) and their minutes.
 *   ticketsMade  Service tickets / jobs the person created.
 *   servicesDone Jobs finished in the period (work done, or resolved without the job flow), technician and helper each once;
 *                `billed` = their charges less discount. `servicesOpen` = open jobs on the person now.
 *   warranty     Warranty / repair cases the person logged.
 *   collected    Payments the person received (Payment.receivedBy, receivedAt): cash and other modes.
 *   visits       Field visits checked out on a day in the period; km and the travel claim (allowance + petrol) from their field days.
 *   attendance   The attendance register: present days, late days, leave and absent (half days count half).
 *
 * People: active members the viewer's role scope covers (all / team / own) in the branch picked in the switcher.
 * Columns: each figure needs the plan feature and the permission of the screen it comes from, so the
 * report shows nobody anything their role could not open elsewhere.
 */

const TZ = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60_000;
const istMidnight = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - IST_OFFSET_MS);
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const OPEN = ['Assigned', 'In Progress', 'Work Pending'];
const MAX_DAYS = 366;

/** Which figures the viewer may see. */
export function columnsFor(ctx) {
  const f = (x) => hasFeature(ctx, x);
  return {
    leads: f('leads') && can(ctx, 'leads.view'),
    billing: f('billing') && can(ctx, 'billing.view'),
    calls: f('leads') && (can(ctx, 'calls.view_team') || can(ctx, 'calls.manage')),
    services: f('service') && can(ctx, 'services.view'),
    warranty: f('service') && can(ctx, 'warranty.view'),
    money: can(ctx, 'payments.view'),
    field: f('field') && (can(ctx, 'field.view_team') || can(ctx, 'field.manage')),
    attendance: f('attendance') && (can(ctx, 'attendance.view_team') || can(ctx, 'attendance.manage')),
    whatsapp: f('whatsapp') && can(ctx, 'whatsapp.view'),
  };
}

/** [from, to) instants of two inclusive India-time days; this month so far by default. */
export function rangeOf({ from, to } = {}, now = new Date()) {
  const today = localDate(TZ, now);
  const a = from || `${today.slice(0, 7)}-01`;
  const b = to || today;
  if (a > b) throw ApiError.badRequest('The start date is after the end date');
  const days = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5) + 1;
  if (days > MAX_DAYS) throw ApiError.badRequest(`Pick at most ${MAX_DAYS} days`);
  return { fromYmd: a, toYmd: b, from: istMidnight(a), to: istMidnight(addDays(b, 1)), today, days };
}

/** Active people the viewer's scope covers, in the branch being viewed, with their role names. */
async function visiblePeople(ctx) {
  const ids = scopeIds(ctx);
  const b = branchValue();
  const users = await User.find({
    tenantId: ctx.tenantId, status: 'active',
    ...(ids ? { _id: { $in: ids } } : {}),
    ...(b ? { branchId: b } : {}),
  }).sort({ name: 1 }).select('name title roleId branchId');
  const roles = await Role.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(users.map((u) => String(u.roleId)).filter(Boolean))] } }).select('name');
  const roleName = new Map(roles.map((r) => [String(r._id), r.name]));
  return users.map((u) => ({ id: String(u._id), _id: u._id, name: u.name, role: u.title || roleName.get(String(u.roleId)) || '', branchId: u.branchId ? String(u.branchId) : null }));
}

const byId = (rows, pick = (r) => r) => new Map(rows.filter((r) => r._id).map((r) => [String(r._id), pick(r)]));

/** Every figure for a set of people in a range, as maps keyed by user id. */
async function tallies(ctx, people, r, cols) {
  const t = ctx.tenantId;
  const ids = people.map((p) => p._id);
  const live = { tenantId: t, deletedAt: null };
  const none = async () => new Map();
  const [leads, converted, followups, docs, calls, made, done, open, warranty, money, visits, field] = await Promise.all([
    cols.leads ? Lead.aggregate([{ $match: { ...live, ...branchMatch(), ownerId: { $in: ids }, createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: '$ownerId', v: { $sum: 1 } } }]).then((x) => byId(x, (y) => y.v)) : none(),
    cols.leads ? Lead.aggregate([
      { $match: { ...live, ...branchMatch(), stage: 'Closed Won', stageChangedAt: { $gte: r.from, $lt: r.to } } },
      { $group: { _id: { $ifNull: ['$assigneeId', '$ownerId'] }, v: { $sum: 1 }, value: { $sum: '$value' } } },
    ]).then((x) => byId(x)) : none(),
    cols.leads ? TALLY.followups(t, r) : none(),
    cols.billing ? BillingDoc.aggregate([
      { $match: { ...live, ...branchMatch(), createdBy: { $in: ids }, type: { $in: ['quotation', 'invoice'] }, status: { $ne: 'Cancelled' }, createdAt: { $gte: r.from, $lt: r.to } } },
      { $group: { _id: { u: '$createdBy', type: '$type' }, n: { $sum: 1 }, value: { $sum: '$totals.grandTotal' } } },
    ]) : [],
    cols.calls ? CallLog.aggregate([
      { $match: { ...live, userId: { $in: ids }, direction: { $in: ANSWERED }, startedAt: { $gte: r.from, $lt: r.to } } },
      { $group: { _id: '$userId', n: { $sum: 1 }, sec: { $sum: '$durationSec' } } },
    ]).then((x) => byId(x)) : none(),
    cols.services ? Service.aggregate([{ $match: { ...live, ...branchMatch(), createdBy: { $in: ids }, createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: '$createdBy', v: { $sum: 1 } } }]).then((x) => byId(x, (y) => y.v)) : none(),
    cols.services ? Service.aggregate([
      { $match: { ...live, ...branchMatch(), status: { $ne: 'Cancelled' }, $or: [{ doneAt: { $gte: r.from, $lt: r.to } }, { doneAt: null, status: 'Resolved', completedAt: { $gte: r.from, $lt: r.to } }] } },
      { $project: { net: { $subtract: ['$charges', '$discount'] }, crew: { $setUnion: [[{ $ifNull: ['$technicianId', null] }, { $ifNull: ['$helperId', null] }]] } } },
      { $unwind: '$crew' },
      { $match: { crew: { $in: ids } } },
      { $group: { _id: '$crew', n: { $sum: 1 }, billed: { $sum: '$net' } } },
    ]).then((x) => byId(x)) : none(),
    cols.services ? Service.aggregate([
      { $match: { ...live, ...branchMatch(), status: { $in: OPEN } } },
      { $project: { crew: { $setUnion: [[{ $ifNull: ['$technicianId', null] }, { $ifNull: ['$helperId', null] }]] } } },
      { $unwind: '$crew' },
      { $match: { crew: { $in: ids } } },
      { $group: { _id: '$crew', v: { $sum: 1 } } },
    ]).then((x) => byId(x, (y) => y.v)) : none(),
    cols.warranty ? WarrantyCase.aggregate([{ $match: { ...live, createdBy: { $in: ids }, createdAt: { $gte: r.from, $lt: r.to } } }, { $group: { _id: '$createdBy', v: { $sum: 1 } } }]).then((x) => byId(x, (y) => y.v)) : none(),
    cols.money ? Payment.aggregate([
      { $match: { ...live, receivedBy: { $in: ids }, receivedAt: { $gte: r.from, $lt: r.to } } },
      { $group: { _id: '$receivedBy', n: { $sum: 1 }, total: { $sum: '$amount' }, cash: { $sum: { $cond: [{ $eq: ['$mode', 'Cash'] }, '$amount', 0] } } } },
    ]).then((x) => byId(x)) : none(),
    cols.field ? TALLY.visits(t, r) : none(),
    cols.field ? FieldDay.aggregate([
      { $match: { ...live, userId: { $in: ids }, date: { $gte: r.fromYmd, $lte: r.toYmd } } },
      { $group: { _id: '$userId', days: { $sum: 1 }, km: { $sum: '$km' }, allowance: { $sum: '$allowance' }, petrol: { $sum: '$petrol' } } },
    ]).then((x) => byId(x)) : none(),
  ]);
  const docMap = new Map();
  for (const d of docs) {
    const k = String(d._id.u);
    const cur = docMap.get(k) || { quotation: { n: 0, value: 0 }, invoice: { n: 0, value: 0 } };
    cur[d._id.type] = { n: d.n, value: d.value };
    docMap.set(k, cur);
  }
  let att = new Map();
  if (cols.attendance && people.length) {
    const settings = await attSettings(ctx);
    const period = await loadPeriod(ctx, ids, r.fromYmd, r.toYmd);
    att = new Map(people.map((p) => {
      const days = buildDays(period, settings, p._id, r.fromYmd, r.toYmd, r.today);
      return [p.id, { s: summarise(days, r.today), days }];
    }));
  }
  return { leads, converted, followups, docMap, calls, made, done, open, warranty, money, visits, field, att };
}

const round1 = (n) => Math.round(n * 10) / 10;

/** One person's row from the tallies; figures the viewer may not see are left out. */
function rowOf(p, T, cols) {
  const k = p.id;
  const row = { id: k, name: p.name, role: p.role, branchId: p.branchId };
  if (cols.leads) {
    row.leads = T.leads.get(k) || 0;
    row.converted = T.converted.get(k)?.v || 0;
    row.followups = T.followups.get(k) || 0;
  }
  if (cols.billing) {
    const d = T.docMap.get(k);
    row.quotations = d?.quotation || { n: 0, value: 0 };
    row.invoices = d?.invoice || { n: 0, value: 0 };
  }
  if (cols.calls) {
    const c = T.calls.get(k);
    row.calls = { n: c?.n || 0, minutes: Math.round((c?.sec || 0) / 60) };
  }
  if (cols.services) {
    const d = T.done.get(k);
    row.ticketsMade = T.made.get(k) || 0;
    row.servicesDone = d?.n || 0;
    row.servicesOpen = T.open.get(k) || 0;
    if (cols.money) row.servicesBilled = d?.billed || 0;
  }
  if (cols.warranty) row.warranty = T.warranty.get(k) || 0;
  if (cols.money) {
    const m = T.money.get(k);
    row.collected = { n: m?.n || 0, total: m?.total || 0, cash: m?.cash || 0, other: (m?.total || 0) - (m?.cash || 0) };
  }
  if (cols.field) {
    const f = T.field.get(k);
    row.visits = T.visits.get(k) || 0;
    row.fieldDays = f?.days || 0;
    row.km = round1(f?.km || 0);
    row.travel = { allowance: f?.allowance || 0, petrol: f?.petrol || 0, total: (f?.allowance || 0) + (f?.petrol || 0) };
  }
  if (cols.attendance) {
    const s = T.att.get(k)?.s;
    row.attendance = s
      ? { present: s.present, late: s.late, leave: s.leave, absent: s.absent, halfDays: s.halfDays, workingDays: s.elapsedWorking, weekOffs: s.weekOffs, holidays: s.holidays }
      : null;
  }
  return row;
}

/** How busy a row is, to list the most active people first. */
const activity = (x) =>
  (x.leads || 0) + (x.followups || 0) + (x.quotations?.n || 0) + (x.invoices?.n || 0) + (x.calls?.n || 0) + (x.ticketsMade || 0) +
  (x.servicesDone || 0) + (x.warranty || 0) + (x.collected?.n || 0) + (x.visits || 0);

function sumRows(rows, cols) {
  const s = (f) => rows.reduce((a, x) => a + (f(x) || 0), 0);
  const tot = {};
  if (cols.leads) Object.assign(tot, { leads: s((x) => x.leads), converted: s((x) => x.converted), followups: s((x) => x.followups) });
  if (cols.billing) Object.assign(tot, { quotations: { n: s((x) => x.quotations.n), value: s((x) => x.quotations.value) }, invoices: { n: s((x) => x.invoices.n), value: s((x) => x.invoices.value) } });
  if (cols.calls) tot.calls = { n: s((x) => x.calls.n), minutes: s((x) => x.calls.minutes) };
  if (cols.services) Object.assign(tot, { ticketsMade: s((x) => x.ticketsMade), servicesDone: s((x) => x.servicesDone), servicesOpen: s((x) => x.servicesOpen), ...(cols.money ? { servicesBilled: s((x) => x.servicesBilled) } : {}) });
  if (cols.warranty) tot.warranty = s((x) => x.warranty);
  if (cols.money) tot.collected = { n: s((x) => x.collected.n), total: s((x) => x.collected.total), cash: s((x) => x.collected.cash), other: s((x) => x.collected.other) };
  if (cols.field) Object.assign(tot, { visits: s((x) => x.visits), fieldDays: s((x) => x.fieldDays), km: round1(s((x) => x.km)), travel: { allowance: s((x) => x.travel.allowance), petrol: s((x) => x.travel.petrol), total: s((x) => x.travel.total) } });
  if (cols.attendance) {
    const a = (f) => round1(rows.reduce((acc, x) => acc + (x.attendance ? f(x.attendance) : 0), 0));
    tot.attendance = { present: a((x) => x.present), late: a((x) => x.late), leave: a((x) => x.leave), absent: a((x) => x.absent), halfDays: a((x) => x.halfDays) };
  }
  return tot;
}

/** The person ahead on one figure (nobody when everyone has zero). */
function leader(rows, value, sub) {
  const top = rows.filter((x) => value(x) > 0).sort((a, b) => value(b) - value(a) || a.name.localeCompare(b.name))[0];
  return top ? { id: top.id, name: top.name, role: top.role, value: value(top), sub: sub(top) } : null;
}

/** GET /staff-report — every visible person's figures, totals and who is ahead. */
export async function report(ctx, query) {
  const r = rangeOf(query);
  const cols = columnsFor(ctx);
  const people = await visiblePeople(ctx);
  const T = await tallies(ctx, people, r, cols);
  const rows = people.map((p) => rowOf(p, T, cols)).sort((a, b) => activity(b) - activity(a) || a.name.localeCompare(b.name));
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const highlights = {
    ...(cols.leads ? { converted: leader(rows, (x) => x.converted, (x) => `${plural(x.converted, 'lead')} won of ${plural(x.leads, 'new lead')}`) } : {}),
    ...(cols.calls ? { calls: leader(rows, (x) => x.calls.n, (x) => `${plural(x.calls.n, 'call')} · ${x.calls.minutes} min`) } : {}),
    ...(cols.money ? { collected: leader(rows, (x) => x.collected.total, (x) => plural(x.collected.n, 'payment')) } : {}),
    ...(cols.services ? { services: leader(rows, (x) => x.servicesDone, (x) => `${x.servicesDone} done${x.servicesOpen ? ` · ${x.servicesOpen} open` : ''}`) } : {}),
  };
  return { range: { from: r.fromYmd, to: r.toYmd, today: r.today, days: r.days }, columns: cols, rows, totals: sumRows(rows, cols), highlights };
}

/** A visible person, or 404 (also for people outside the viewer's scope or branch). */
async function personFor(ctx, userId) {
  const id = String(assertId(userId));
  const p = (await visiblePeople(ctx)).find((x) => x.id === id);
  if (!p) throw ApiError.notFound('Person not found');
  return p;
}

const fmtMin = (sec) => (sec >= 60 ? `${Math.floor(sec / 60)} min${sec % 60 ? ` ${sec % 60} s` : ''}` : `${sec} s`);
const ATT_LABEL = {
  present: 'Present', half: 'Half day', absent: 'Absent', leave: 'Leave', leave_half: 'Half-day leave', holiday: 'Holiday', weekoff: 'Week off',
  company_leave: 'Company leave', today: 'Today (not in yet)',
};

/** "Present", "Late", "Sick Leave (first half)", "Week off", "Holiday · Pongal"… for one register day. */
export function attendanceLabel(d) {
  if (d.override) return `${ATT_LABEL[d.override.status] || d.override.status} (marked by ${d.override.byName || 'admin'})`;
  if (d.code === 'present') {
    if (d.extra) return `Worked on a ${d.off === 'weekoff' ? 'week off' : d.off === 'holiday' ? 'holiday' : 'company leave day'}`;
    return d.late ? `Late${d.lateMinutes ? ` (${d.lateMinutes} min)` : ''}` : 'Present';
  }
  if (d.code === 'leave' || d.code === 'leave_half') return d.leaveType || ATT_LABEL[d.code];
  if (d.code === 'holiday') return d.holiday ? `Holiday · ${d.holiday}` : 'Holiday';
  return ATT_LABEL[d.code] || d.code;
}

/** GET /staff-report/people/:userId — one person's figures and the records behind them. */
export async function person(ctx, userId, query) {
  const r = rangeOf(query);
  const cols = columnsFor(ctx);
  const p = await personFor(ctx, userId);
  const T = await tallies(ctx, [p], r, cols);
  const row = rowOf(p, T, cols);
  const live = { tenantId: ctx.tenantId, deletedAt: null };
  const inRange = { $gte: r.from, $lt: r.to };
  const [services, money, docs, fieldDays, leads] = await Promise.all([
    cols.services
      ? Service.find({
        ...live, $and: [{ $or: [{ technicianId: p._id }, { helperId: p._id }] }, { $or: [{ createdAt: inRange }, { doneAt: inRange }, { completedAt: inRange }, { closedAt: inRange }] }],
      }).sort({ createdAt: -1 }).limit(200).populate({ path: 'customerId', select: 'name company' }).select('ticketNo kind issueType status charges discount createdAt doneAt completedAt technicianId helperId customerId')
      : [],
    cols.money
      ? Payment.find({ ...live, receivedBy: p._id, receivedAt: inRange }).sort({ receivedAt: -1 }).limit(200)
        .populate([{ path: 'customerId', select: 'name' }, { path: 'docId', select: 'number type' }, { path: 'serviceId', select: 'ticketNo' }])
      : [],
    cols.billing
      ? BillingDoc.find({ ...live, createdBy: p._id, type: { $in: ['quotation', 'invoice'] }, createdAt: inRange }).sort({ createdAt: -1 }).limit(200).populate({ path: 'customerId', select: 'name' }).select('type number date status totals.grandTotal customerId createdAt')
      : [],
    cols.field ? FieldDay.find({ ...live, userId: p._id, date: { $gte: r.fromYmd, $lte: r.toYmd } }).sort({ date: -1 }).select('date km allowance petrol startedAt endedAt') : [],
    cols.leads
      ? Lead.find({ ...live, ownerId: p._id, createdAt: inRange }).sort({ createdAt: -1 }).limit(200).select('leadNo title firstName lastName company phone stage value createdAt')
      : [],
  ]);
  const visitsPerDay = cols.field && fieldDays.length
    ? byId(await FieldVisit.aggregate([{ $match: { ...live, dayId: { $in: fieldDays.map((d) => d._id) } } }, { $group: { _id: '$dayId', v: { $sum: 1 } } }]), (x) => x.v)
    : new Map();
  const me = String(p._id);
  const days = T.att.get(p.id)?.days || [];
  // A report can be read by someone who cannot open what it lists: those lines carry no link.
  const [openService, openDoc, openLead] = await Promise.all([
    openableIds(ctx, 'service', [...services.map((s) => s._id), ...money.map((x) => x.serviceId?._id)]),
    openableIds(ctx, 'doc', [...docs.map((d) => d._id), ...money.map((x) => x.docId?._id)]),
    openableIds(ctx, 'lead', leads.map((l) => l._id)),
  ]);
  const shut = (set, id) => (id && !set.has(String(id)) ? { open: false } : {});
  return {
    range: { from: r.fromYmd, to: r.toYmd, today: r.today, days: r.days },
    columns: cols,
    person: { id: p.id, name: p.name, role: p.role, branchId: p.branchId },
    row,
    ...(cols.services ? {
      services: services.map((s) => ({
        id: String(s._id), ticketNo: s.ticketNo, kind: s.kind, issueType: s.issueType || '', status: s.status,
        date: s.doneAt || s.completedAt || s.createdAt, customer: s.customerId?.name || '', company: s.customerId?.company || '',
        role: String(s.technicianId) === me ? 'Technician' : 'Helper', ...shut(openService, s._id),
        ...(cols.money ? { amount: Math.max(0, (s.charges || 0) - (s.discount || 0)) } : {}),
      })),
    } : {}),
    ...(cols.money ? {
      money: money.map((x) => ({
        id: String(x._id), date: x.receivedAt, mode: x.mode, amount: x.amount, reference: x.reference || '',
        customer: x.customerId?.name || '', ticketNo: x.serviceId?.ticketNo ?? null, serviceId: x.serviceId ? String(x.serviceId._id) : null,
        doc: x.docId ? { id: String(x.docId._id), number: x.docId.number, type: x.docId.type } : null,
        ...shut(x.serviceId ? openService : openDoc, x.serviceId?._id || x.docId?._id),
      })),
    } : {}),
    ...(cols.billing ? {
      docs: docs.map((d) => ({ id: String(d._id), type: d.type, number: d.number, date: d.date, status: d.status, total: d.totals?.grandTotal || 0, customer: d.customerId?.name || '', ...shut(openDoc, d._id) })),
    } : {}),
    ...(cols.attendance ? {
      attendance: days.filter((d) => d.code !== 'future' && d.code !== 'na').reverse()
        .map((d) => ({ date: d.date, code: d.code, label: attendanceLabel(d), in: d.in, out: d.out, late: d.late, minutes: d.minutes, missingOut: d.missingOut })),
    } : {}),
    ...(cols.field ? {
      fieldDays: fieldDays.map((d) => ({ id: String(d._id), date: d.date, km: round1(d.km || 0), allowance: d.allowance || 0, petrol: d.petrol || 0, visits: visitsPerDay.get(String(d._id)) || 0, startedAt: d.startedAt, endedAt: d.endedAt || null })),
    } : {}),
    ...(cols.leads ? {
      leads: leads.map((l) => ({ id: String(l._id), leadNo: l.leadNo, name: [l.title, l.firstName, l.lastName].filter(Boolean).join(' '), company: l.company || '', phone: l.phone || '', stage: l.stage, value: l.value || 0, createdAt: l.createdAt, ...shut(openLead, l._id) })),
    } : {}),
  };
}

/** Which audit entries a viewer may read in someone's history: by the screen they come from. */
const AUDIT_NEEDS = [
  [/^lead[._]/, 'leads'], [/^(service|material)\./, 'services'], [/^warranty\./, 'warranty'], [/^(payment|payments)\./, 'money'],
  [/^(billing|doc|purchase|vendor|expense)\./, 'billing'], [/^attendance\./, 'attendance'], [/^(leave)\./, 'attendance'],
  [/^field\./, 'field'], [/^calls?\./, 'calls'], [/^whatsapp\./, 'whatsapp'],
];
const MAX_EVENTS = 400;
// Entries the history already lists from the record itself (a logged call is in the calls).
const AUDIT_SKIP = new Set(['calls.log']);

/**
 * GET /staff-report/people/:userId/history — what the person did, newest first: their activity log
 * entries, calls, attendance punches, notes on leads, field visits and WhatsApp messages they sent,
 * each only when the viewer may see that kind of record. At most 400 entries.
 */
export async function history(ctx, userId, query) {
  const r = rangeOf(query);
  const cols = columnsFor(ctx);
  const p = await personFor(ctx, userId);
  const live = { tenantId: ctx.tenantId, deletedAt: null };
  const inRange = { $gte: r.from, $lt: r.to };
  const fullAudit = can(ctx, 'audit.view');
  const customers = can(ctx, 'customers.view');
  const cap = MAX_EVENTS + 1;
  const [audits, calls, punches, notes, visits, wa] = await Promise.all([
    AuditLog.find({ tenantId: ctx.tenantId, userId: p._id, createdAt: inRange, action: { $not: /^auth\./ }, entity: { $ne: 'Grievance' }, ...mergeHidden(hrPrivateAuditHidden(ctx), await ownExitAuditHidden(ctx), oldDataAuditHidden(ctx, { everyone: true }), purchasingAuditHidden(ctx)) }).sort({ createdAt: -1 }).limit(cap).select('action entity summary createdAt'),
    cols.calls ? CallLog.find({ ...live, userId: p._id, startedAt: inRange }).sort({ startedAt: -1 }).limit(cap).select('direction phone contactName match durationSec startedAt') : [],
    cols.attendance
      ? Attendance.find({ tenantId: ctx.tenantId, userId: p._id, date: { $gte: r.fromYmd, $lte: r.toYmd }, 'checkIn.at': { $ne: null } }).sort({ date: -1 }).select('date checkIn checkOut late lateMinutes')
      : [],
    cols.leads
      ? Lead.aggregate([
        { $match: { ...live, ...branchMatch(), 'notes.by': p._id, 'notes.at': inRange } },
        { $project: { leadNo: 1, firstName: 1, lastName: 1, notes: { $filter: { input: '$notes', as: 'n', cond: { $and: [{ $eq: ['$$n.by', p._id] }, { $gte: ['$$n.at', r.from] }, { $lt: ['$$n.at', r.to] }] } } } } },
        { $unwind: '$notes' },
        { $sort: { 'notes.at': -1 } },
        { $limit: cap },
      ])
      : [],
    cols.field ? FieldVisit.find({ ...live, userId: p._id, 'checkIn.at': inRange }).sort({ 'checkIn.at': -1 }).limit(cap).select('target purpose outcome checkIn checkOut minutes') : [],
    cols.whatsapp ? WaMessage.find({ ...live, sentBy: p._id, direction: 'out', at: inRange }).sort({ at: -1 }).limit(cap).select('threadId numberId type body template status at') : [],
  ]);
  const ev = [];
  for (const a of audits) {
    if (AUDIT_SKIP.has(a.action)) continue;
    const need = AUDIT_NEEDS.find(([rx]) => rx.test(a.action))?.[1];
    if (need ? !cols[need] : a.action.startsWith('customer.') ? !customers : !fullAudit) continue;
    ev.push({ at: a.createdAt, kind: a.entity?.toLowerCase() || a.action.split('.')[0], text: a.summary || a.action });
  }
  const DIR = { incoming: 'Incoming call', outgoing: 'Outgoing call', missed: 'Missed call', rejected: 'Rejected call' };
  for (const c of calls) {
    const who = c.contactName || c.match?.label || c.phone;
    ev.push({ at: c.startedAt, kind: 'call', text: [DIR[c.direction] || 'Call', who, c.durationSec ? fmtMin(c.durationSec) : ''].filter(Boolean).join(' · ') });
  }
  const hm = (d) => new Date(d).toLocaleTimeString('en-IN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: true });
  for (const a of punches) {
    const parts = [a.late ? `Late${a.lateMinutes ? ` (${a.lateMinutes} min)` : ''}` : 'Present', `in ${hm(a.checkIn.at)}`];
    if (a.checkOut?.at) parts.push(`out ${hm(a.checkOut.at)}`);
    ev.push({ at: a.checkIn.at, kind: 'attendance', text: parts.join(' · ') });
  }
  for (const n of notes) {
    const name = [n.firstName, n.lastName].filter(Boolean).join(' ');
    ev.push({ at: n.notes.at, kind: 'note', text: `Note on lead #${n.leadNo} ${name}: ${String(n.notes.text).slice(0, 160)}` });
  }
  for (const v of visits) {
    ev.push({ at: v.checkIn.at, kind: 'visit', text: ['Visit', v.target?.label || v.target?.name, v.purpose, v.outcome || (v.checkOut?.at ? '' : 'still checked in')].filter(Boolean).join(' · ') });
  }
  if (wa.length) {
    const [numbers, threads] = await Promise.all([
      WaNumber.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(wa.map((m) => String(m.numberId)))] } }).select('sample'),
      WaThread.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(wa.map((m) => String(m.threadId)))] } }).select('name phone'),
    ]);
    const sample = new Set(numbers.filter((n) => n.sample).map((n) => String(n._id)));
    const thread = new Map(threads.map((t) => [String(t._id), t.name || `+${t.phone}`]));
    for (const m of wa) {
      const what = m.type === 'template' ? `template ${m.template?.name || ''}`.trim() : m.type === 'text' ? `“${String(m.body || '').slice(0, 80)}”` : m.type;
      // A sample number never sends: its messages are demo data, and say so.
      const state = sample.has(String(m.numberId)) ? 'sample chat, not sent' : m.status === 'failed' ? 'failed' : '';
      ev.push({ at: m.at, kind: 'whatsapp', text: `WhatsApp to ${thread.get(String(m.threadId)) || 'a customer'}: ${what}${state ? ` (${state})` : ''}` });
    }
  }
  ev.sort((a, b) => new Date(b.at) - new Date(a.at));
  const more = ev.length > MAX_EVENTS;
  const events = ev.slice(0, MAX_EVENTS).map((e) => ({ ...e, day: localDate(TZ, new Date(e.at)) }));
  return { range: { from: r.fromYmd, to: r.toYmd, today: r.today, days: r.days }, columns: cols, person: { id: p.id, name: p.name, role: p.role }, events, more };
}

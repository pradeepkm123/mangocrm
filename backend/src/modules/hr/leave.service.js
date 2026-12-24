import { User, Role, Customer } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId } from '../../middleware/auth.js';
import { assertTenantUser, peopleInView } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { emitEvent } from '../../jobs/events.js';
import { effectivePermissions, OVERRIDE_FIELDS, permissionFilter } from '../../services/access.service.js';
import { Attendance, LeaveRequest, CompanyLeave } from './models.js';
import {
  attSettings, daysBetween, monthsBetween, monthBounds, monthOf, assertOpen, visibleIds, inScope, toMin, todayYmd, istHM,
  rulesFor, workingDaysFor, usualOffsInWeek, weekStart, addDays, permissionSlot, nearestOffice, isOutside, fmtDistance, atIST,
} from './calendar.js';
import { applySitePunch, removeSitePunch } from './attendance.service.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'attendance' });
const same = (a, b) => String(a) === String(b);
const fmt = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtDay = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
/** "14:05" → "2:05 pm". */
const ampm = (hm) => { const [h, m] = hm.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`; };
const PUNCHES = { in: 'check-in', out: 'check-out', both: 'check-in & check-out' };
const siteTimes = (s) => (s?.type === 'both' ? `in ${istHM(s.at)}, out ${istHM(s.outAt)}` : `${s?.type === 'out' ? 'out' : 'in'} ${istHM(s.at)}`);
const when = (l) => {
  if (l.kind === 'permission') return `${fmt(l.from)} ${l.fromTime}–${l.toTime}`;
  if (l.kind === 'weekoff') return `off ${fmtDay(l.from)}, work ${fmtDay(l.workDate)}`;
  if (l.kind === 'attendance') return `${fmt(l.from)} ${siteTimes(l.site)} at ${l.site.place}`;
  return l.from === l.to ? `${fmt(l.from)}${l.half ? ` (${l.half} half)` : ''}` : `${fmt(l.from)} – ${fmt(l.to)}`;
};
const what = (l) => ({
  permission: `${l.slot === 'morning' ? 'Morning' : l.slot === 'evening' ? 'Evening' : ''} permission`.trim().replace(/^p/, 'P'),
  weekoff: 'Week-off change',
  attendance: `Attendance request (${PUNCHES[l.site?.type] || 'check-in'})`,
}[l.kind] || l.leaveType || 'Leave');

/**
 * Who may decide a request: leave.approve (HR and the Super Admin only, see ROLE_ONLY in
 * config/permissions.js) plus visibility of the applicant. Branch admins and Sales admins see their
 * branch's requests but do not decide them. Only the Super Admin decides their own request: HR's own
 * leave goes to the Super Admin (or another HR person).
 */
export function canDecide(ctx, req) {
  if (!can(ctx, 'leave.approve')) return false;
  if (same(req.userId?._id || req.userId, ctx.userId)) return ctx.roleKey === 'tenant_admin';
  return can(ctx, 'attendance.manage') || inScope(ctx, req.userId?._id || req.userId);
}

/** Active people who should hear about a new request: the applicant's manager and organization-wide approvers. */
async function approversFor(ctx, applicantId) {
  // Everyone who can approve leave (role or personal grant, minus personal removals); of them, the
  // applicant's manager plus people who approve organization-wide (scope "all" or attendance.manage).
  const applicant = await User.findOne({ tenantId: ctx.tenantId, _id: applicantId }).select('managerId');
  const candidates = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $nin: [applicantId, ctx.userId] }, ...(await permissionFilter(ctx.tenantId, 'leave.approve')) })
    .select(OVERRIDE_FIELDS).limit(200);
  const roles = new Map((await Role.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(candidates.map((u) => String(u.roleId)))] } }).select('key worksLike scope permissions')).map((r) => [String(r._id), r]));
  const manager = applicant?.managerId ? String(applicant.managerId) : null;
  return candidates.filter((u) => {
    const role = roles.get(String(u.roleId));
    return String(u._id) === manager || role?.scope === 'all' || effectivePermissions(role, u).has('attendance.manage');
  }).slice(0, 25).map((u) => u._id);
}

/** "leave.request" is only ever a request someone has to decide: the app pops it up for them. */
async function tellApprovers(ctx, req, title, applicantName = ctx.userName) {
  // An attendance request from outside the office says how far away the place is.
  const far = req.kind === 'attendance' && req.site?.distanceM != null ? ` (${fmtDistance(req.site.distanceM)} from ${req.site.officeName || 'the office'})` : '';
  for (const uid of await approversFor(ctx, req.userId)) {
    await notify(ctx.tenantId, uid, { type: 'leave.request', title, body: `${applicantName} · ${what(req)} · ${when(req)}${far}${req.reason ? ` — ${req.reason}` : ''}`, link: '/attendance?tab=requests' });
  }
}

function dto(ctx, l) {
  const o = l.toJSON();
  o.canDecide = (l.status === 'pending' || (l.status === 'approved' && !!l.cancelRequest?.at)) && canDecide(ctx, l);
  o.mine = same(l.userId?._id || l.userId, ctx.userId);
  o.canDelete = can(ctx, 'attendance.manage');
  if (l.site?.at) o.site = { ...o.site, time: istHM(l.site.at), outTime: l.site.outAt ? istHM(l.site.outAt) : null };
  return o;
}

/** Whose request: the caller, or (attendance.manage) someone in the organization. */
async function applicant(ctx, userId) {
  if (!userId || same(userId, ctx.userId)) {
    if (!can(ctx, 'leave.apply')) throw ApiError.forbidden('Missing permission: leave.apply');
    return { _id: ctx.userId, name: ctx.userName, self: true };
  }
  if (!can(ctx, 'attendance.manage')) throw ApiError.forbidden('Only attendance managers can apply on someone else’s behalf');
  if (!inScope(ctx, userId)) throw ApiError.notFound('Person not found');
  const u = await assertTenantUser(ctx, userId, 'Person');
  return { _id: u._id, name: u.name, self: false };
}

/** Working days a leave would take for the person: their week-offs, holidays and company leave are skipped. */
export async function workingDaysPreview(ctx, { from, to, userId }) {
  const who = await applicant(ctx, userId);
  const end = to && to >= from ? to : from;
  if (daysBetween(from, end).length > 62) throw ApiError.badRequest('Pick at most two months');
  const w = await workingDaysFor(ctx, who._id, from, end);
  return { from, to: end, days: w.days, weekOffs: w.weekOffs, holidays: w.holidays, companyLeave: w.companyLeave, weeklyOff: w.rules.weeklyOff };
}

/** Leave days of one type in a calendar year: approved (taken) and pending. */
async function usedDays(ctx, userId, leaveType, year) {
  const rows = await LeaveRequest.aggregate([
    { $match: { tenantId: ctx.tenantId, userId: assertId(String(userId)), kind: 'leave', leaveType, status: { $in: ['approved', 'pending'] }, from: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } } },
    { $group: { _id: '$status', days: { $sum: '$days' } } },
  ]);
  const of = (s) => rows.find((r) => r._id === s)?.days || 0;
  return { taken: of('approved'), pending: of('pending') };
}

/**
 * Leave balances for a year: each leave type with days per year, what is taken (approved) and
 * waiting for approval, and what is left. The person's own, or someone in the viewer's team.
 */
export async function balances(ctx, { userId, year }) {
  const self = !userId || same(userId, ctx.userId);
  if (!self && !((can(ctx, 'leave.approve') || can(ctx, 'attendance.view_team') || can(ctx, 'attendance.manage')) && inScope(ctx, userId))) throw ApiError.notFound('Person not found');
  const who = self ? ctx.userId : (await assertTenantUser(ctx, userId, 'Person'))._id;
  const y = /^\d{4}$/.test(String(year || '')) ? String(year) : todayYmd().slice(0, 4);
  const settings = await attSettings(ctx);
  const out = [];
  for (const t of settings.leaveTypes || []) {
    const used = await usedDays(ctx, who, t.name, y);
    const limit = t.perYear > 0 ? t.perYear : null;
    out.push({ type: t.name, paid: t.paid !== false, perYear: limit, taken: used.taken, pending: used.pending, left: limit == null ? null : Math.max(0, limit - used.taken - used.pending) });
  }
  return { year: y, userId: String(who), types: out };
}

export async function apply(ctx, { userId, ...input }) {
  const who = await applicant(ctx, userId);
  const settings = await attSettings(ctx);
  const rules = await rulesFor(ctx, who._id, settings);
  const yours = who.self ? 'You' : who.name;
  let data;
  if (input.kind === 'leave') {
    const type = (settings.leaveTypes || []).find((t) => t.name === input.leaveType);
    if (!type) throw ApiError.badRequest('Choose one of the leave types set up by your organization');
    const from = input.from;
    const to = input.half ? from : input.to || from;
    if (to < from) throw ApiError.badRequest('The end date is before the start date');
    if (daysBetween(from, to).length > 62) throw ApiError.badRequest('Apply for at most two months at a time');
    const { days: working } = await workingDaysFor(ctx, who._id, from, to);
    if (!working) throw ApiError.badRequest('These dates are week-offs or holidays — no leave is needed');
    const clash = await LeaveRequest.findOne({ tenantId: ctx.tenantId, userId: who._id, kind: 'leave', status: { $in: ['pending', 'approved'] }, from: { $lte: to }, to: { $gte: from } });
    if (clash && !(input.half && clash.half && clash.from === from && clash.half !== input.half)) {
      throw ApiError.conflict(`${yours} already ${who.self ? 'have' : 'has'} ${clash.status === 'pending' ? 'a pending' : 'an approved'} ${what(clash).toLowerCase()} for ${when(clash)}`, { clash: { id: String(clash._id), status: clash.status, from: clash.from, to: clash.to } });
    }
    const days = input.half ? 0.5 : working;
    // A yearly allowance: someone applying for themselves cannot go past it; HR recording leave on
    // someone's behalf can (they see the balance on the form).
    if (type.perYear > 0 && who.self) {
      const year = from.slice(0, 4);
      const used = await usedDays(ctx, who._id, type.name, year);
      const left = Math.max(0, type.perYear - used.taken - used.pending);
      if (days > left) throw ApiError.conflict(`Only ${left} day${left === 1 ? '' : 's'} of ${type.name} left in ${year} (${type.perYear} a year; ${used.taken} taken${used.pending ? `, ${used.pending} waiting for approval` : ''})`);
    }
    data = { kind: 'leave', leaveType: type.name, paid: type.paid !== false, from, to, half: input.half, days, reason: input.reason };
  } else if (input.kind === 'permission') {
    if (toMin(input.toTime) <= toMin(input.fromTime)) throw ApiError.badRequest('The end time must be after the start time');
    if (toMin(input.toTime) - toMin(input.fromTime) > 240) throw ApiError.badRequest('A permission can be at most 4 hours. Apply for a half-day leave instead.');
    const sameDay = await LeaveRequest.find({ tenantId: ctx.tenantId, userId: who._id, kind: { $in: ['leave', 'permission'] }, status: { $in: ['pending', 'approved'] }, from: { $lte: input.date }, to: { $gte: input.date } });
    const clash = sameDay.find((l) => (l.kind === 'leave' && !l.half) || (l.kind === 'permission' && toMin(l.fromTime) < toMin(input.toTime) && toMin(input.fromTime) < toMin(l.toTime)));
    if (clash) throw ApiError.conflict(`This overlaps ${who.self ? 'your' : `${who.name}'s`} ${clash.status} ${what(clash).toLowerCase()} for ${when(clash)}`, { clash: { id: String(clash._id), status: clash.status, from: clash.from, to: clash.to } });
    data = { kind: 'permission', slot: input.slot || permissionSlot(rules, input.fromTime), from: input.date, to: input.date, fromTime: input.fromTime, toTime: input.toTime, days: 0, reason: input.reason };
  } else {
    // Week-off change: take `date` off and work the usual week-off of the same Monday–Sunday week.
    const date = input.date;
    const offs = usualOffsInWeek(rules, date);
    if (!(rules.weeklyOff || []).length || !offs.length) throw ApiError.badRequest(`${yours} ${who.self ? 'have' : 'has'} no weekly off to move`);
    if (offs.includes(date)) throw ApiError.badRequest(`${fmtDay(date)} is already a week-off`);
    const workDate = input.workDate || offs[0];
    if (!offs.includes(workDate)) throw ApiError.badRequest(`Pick a usual week-off of the same week (${offs.map(fmtDay).join(' or ')})`);
    const { days: working, holidays, companyLeave } = await workingDaysFor(ctx, who._id, date, date);
    if (!working) throw ApiError.badRequest(holidays.length ? `${fmtDay(date)} is already a holiday (${holidays[0].name})` : companyLeave ? `${fmtDay(date)} is already company leave` : `${fmtDay(date)} is not a working day`);
    const mon = weekStart(date), sun = addDays(mon, 6);
    const clash = await LeaveRequest.findOne({
      tenantId: ctx.tenantId, userId: who._id, status: { $in: ['pending', 'approved'] },
      $or: [{ kind: 'weekoff', from: { $gte: mon, $lte: sun } }, { kind: 'weekoff', workDate }, { kind: 'leave', half: null, from: { $lte: date }, to: { $gte: date } }],
    });
    if (clash) throw ApiError.conflict(clash.kind === 'weekoff' ? `${yours} already ${who.self ? 'have' : 'has'} a ${clash.status} week-off change for that week` : `${yours} already ${who.self ? 'have' : 'has'} ${clash.status} leave on ${fmtDay(date)}`, { clash: { id: String(clash._id), status: clash.status, from: clash.from, to: clash.to } });
    data = { kind: 'weekoff', from: date, to: date, workDate, days: 0, reason: input.reason };
  }
  await assertOpen(ctx, [...monthsBetween(data.from, data.to), ...(data.workDate ? [monthOf(data.workDate)] : [])]);
  const req = await LeaveRequest.create({ ...data, tenantId: ctx.tenantId, userId: who._id, ...(who.self ? {} : { appliedBy: ctx.userId, appliedByName: ctx.userName }) });
  await audit(ctx, 'leave.apply', { entity: 'LeaveRequest', entityId: req._id, summary: `${what(req)} requested for ${when(req)}${who.self ? '' : ` on behalf of ${who.name}`}` });
  await tellApprovers(ctx, req, `${what(req)} request from ${who.name}`, who.name);
  if (!who.self) await notify(ctx.tenantId, who._id, { type: 'leave.applied_for_you', title: `${ctx.userName} applied ${what(req).toLowerCase()} for you`, body: `${when(req)} — ${req.reason}`, link: '/attendance' });
  changed(ctx);
  return dto(ctx, req);
}

/** How many days back an attendance request may go (older days: the admin corrects them). */
export const REQUEST_DAYS_BACK = 30;

/** The customer picked for an attendance request: needs customers.view, like the CRM's own picker. */
async function siteCustomer(ctx, id) {
  if (!can(ctx, 'customers.view')) throw ApiError.forbidden('You cannot see customers. Type the place instead.');
  const c = await Customer.findOne({ tenantId: ctx.tenantId, _id: assertId(id) }).select('name city phone');
  if (!c) throw ApiError.badRequest('Customer not found in your organization');
  return c;
}

/**
 * Attendance request. It becomes the punch once an approver accepts it (see applySitePunch); until
 * then the day shows as waiting for approval.
 * - `type`: a punch now from outside the office radius (the check-in button offers it).
 * - `date` + `checkIn` / `checkOut`: from the request form — at a customer site, or forgot to check
 *   in or out (today or the last 30 days). Both times make one request for the whole day.
 * The location pin is kept with the distance from the nearest office. Where they worked (`where`):
 * at an office (which one, else the nearest), from home, at a customer site (from the CRM,
 * `customerId`, or typed, `place`) or another place (typed).
 */
export const WORK_FROM_HOME = 'Home (work from home)';
export async function requestSite(ctx, input) {
  const settings = await attSettings(ctx);
  const offices = settings.offices || [];
  const near = offices.length ? nearestOffice(offices, input) : null;
  const customer = input.customerId ? await siteCustomer(ctx, input.customerId) : null;
  const where = input.where || (customer ? 'customer' : undefined);
  const office = () => offices.find((o) => o.name === input.place?.trim())?.name || near?.office.name || 'Office';
  const place = where === 'home' ? WORK_FROM_HOME
    : where === 'office' ? office()
      : input.place || [customer?.name, customer?.city].filter(Boolean).join(', ');
  const phone = input.phone || customer?.phone || undefined;
  const today = todayYmd();
  let date, type, at, outAt;
  if (input.type) {
    if (!near) throw ApiError.badRequest('Your organization has not set an office location. Check in normally.');
    const verb = input.type === 'in' ? 'check in' : 'check out';
    if (!isOutside(near, input.accuracy)) throw ApiError.badRequest(`You are within ${near.office.radius} m of ${near.office.name}. ${verb[0].toUpperCase()}${verb.slice(1)} normally.`);
    date = today; type = input.type; at = new Date();
  } else {
    date = input.date || today;
    if (date > today) throw ApiError.badRequest('Pick today or an earlier day');
    if (date < addDays(today, -REQUEST_DAYS_BACK)) throw ApiError.badRequest(`Send attendance requests for the last ${REQUEST_DAYS_BACK} days only. Ask your admin to correct older days.`);
    if (input.checkIn && input.checkOut && toMin(input.checkOut) <= toMin(input.checkIn)) throw ApiError.badRequest('The check-out time must be after the check-in time');
    const nowMin = toMin(istHM(new Date()));
    if (date === today && [input.checkIn, input.checkOut].some((t) => t && toMin(t) > nowMin + 5)) throw ApiError.badRequest('That time has not come yet. Fill a time up to now.');
    type = input.checkIn && input.checkOut ? 'both' : input.checkIn ? 'in' : 'out';
    at = atIST(date, input.checkIn || input.checkOut);
    if (type === 'both') outAt = atIST(date, input.checkOut);
  }
  const day = date === today ? 'today' : 'that day';
  const [rec, sameDay] = await Promise.all([
    Attendance.findOne({ tenantId: ctx.tenantId, userId: ctx.userId, date }),
    LeaveRequest.find({ tenantId: ctx.tenantId, userId: ctx.userId, kind: 'attendance', from: date, status: { $in: ['pending', 'approved'] } }),
  ]);
  const has = (t) => sameDay.some((r) => r.site?.type === t || r.site?.type === 'both');
  const wantsIn = type !== 'out', wantsOut = type !== 'in';
  if (wantsIn) {
    if (rec?.checkIn?.at) throw ApiError.conflict(`You have already checked in ${day}${input.type ? '' : ` at ${ampm(istHM(rec.checkIn.at))}. Fill only the check-out time.`}`);
    if (has('in')) throw ApiError.conflict(`Your check-in request for ${day} is already sent`);
  }
  if (wantsOut) {
    if (rec?.checkOut?.at) throw ApiError.conflict(`You have already checked out ${day}${input.type ? '' : ` at ${ampm(istHM(rec.checkOut.at))}`}`);
    if (has('out')) throw ApiError.conflict(`Your check-out request for ${day} is already sent`);
    if (!wantsIn && !rec?.checkIn?.at && !has('in')) throw ApiError.badRequest(input.type ? 'Check in first' : `There is no check-in ${day}. Fill the check-in time too.`);
    if (!wantsIn && rec?.checkIn?.at && at <= rec.checkIn.at) throw ApiError.badRequest(`The check-out must be after your check-in at ${ampm(istHM(rec.checkIn.at))}`);
  }
  await assertOpen(ctx, [monthOf(date)]);
  const req = await LeaveRequest.create({
    tenantId: ctx.tenantId, userId: ctx.userId, kind: 'attendance', from: date, to: date, days: 0, reason: input.reason || undefined,
    site: {
      type, at, outAt, where, customerId: customer?._id, place, phone, lat: input.lat, lng: input.lng, accuracy: input.accuracy,
      ...(near ? { distanceM: near.distanceM, officeName: near.office.name, outside: isOutside(near, input.accuracy) } : { outside: false }),
    },
  });
  const far = near ? `, ${fmtDistance(near.distanceM)} from ${near.office.name}` : '';
  await audit(ctx, 'attendance.request', { entity: 'LeaveRequest', entityId: req._id, summary: `Asked for a ${PUNCHES[type]} on ${fmt(date)} (${siteTimes(req.site)}) at ${place}${far}` });
  await tellApprovers(ctx, req, `Attendance request from ${ctx.userName}`);
  changed(ctx);
  return dto(ctx, req);
}

/** The caller's requests, or (scope=team) the requests of people they can see. */
export async function list(ctx, { scope = 'mine', status, month, userId } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (scope === 'team') {
    if (!can(ctx, 'leave.approve') && !can(ctx, 'attendance.view_team') && !can(ctx, 'attendance.manage')) throw ApiError.forbidden('You can only see your own requests');
    // The people they can see, kept to the branch picked in the topbar switcher.
    const ids = await peopleInView(ctx, visibleIds(ctx));
    if (userId) {
      if (!inScope(ctx, userId)) throw ApiError.notFound('Person not found');
      f.userId = assertId(userId);
    } else if (ids) f.userId = { $in: ids };
  } else f.userId = ctx.userId;
  if (status === 'waiting') f.$or = [{ status: 'pending' }, { status: 'approved', 'cancelRequest.at': { $exists: true } }];
  else if (status) f.status = status;
  if (month) {
    const { from, to } = monthBounds(month);
    f.from = { $lte: to }; f.to = { $gte: from };
  }
  const items = await LeaveRequest.find(f).sort({ from: -1, createdAt: -1 }).limit(300).populate({ path: 'userId', select: 'name title photoFileId branchId' });
  return items.map((l) => dto(ctx, l));
}

async function loadVisible(ctx, id) {
  const req = await LeaveRequest.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!req) throw ApiError.notFound('Request not found');
  const own = same(req.userId, ctx.userId);
  const seesTeam = can(ctx, 'leave.approve') || can(ctx, 'attendance.view_team') || can(ctx, 'attendance.manage');
  if (!own && !(seesTeam && inScope(ctx, req.userId))) throw ApiError.notFound('Request not found');
  return req;
}

const monthsOf = (req) => [...monthsBetween(req.from, req.to), ...(req.workDate ? [monthOf(req.workDate)] : [])];

export async function decide(ctx, id, { status, note }) {
  const req = await loadVisible(ctx, id);
  if (!canDecide(ctx, req)) throw ApiError.forbidden(same(req.userId, ctx.userId) ? 'Someone else must approve your own request' : 'You cannot decide this request');
  if (req.status !== 'pending') throw ApiError.conflict(`This request is already ${req.status}`);
  if (status === 'approved') {
    await assertOpen(ctx, monthsOf(req));
    if (req.kind === 'attendance') await applySitePunch(ctx, req);
  }
  Object.assign(req, { status, decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date(), decisionNote: note });
  await req.save();
  await audit(ctx, status === 'approved' ? 'leave.approve' : 'leave.reject', { entity: 'LeaveRequest', entityId: req._id, summary: `${status === 'approved' ? 'Approved' : 'Rejected'} ${what(req).toLowerCase()} for ${when(req)}` });
  await notify(ctx.tenantId, req.userId, {
    type: `leave.${status}`, title: `${what(req)} ${status === 'approved' ? 'approved' : 'rejected'}`,
    body: `${when(req)} · by ${ctx.userName}${note ? ` — ${note}` : ''}`, link: '/attendance',
  });
  // Mango's leave rule hands the person's to-dos from others back while they are away (rules module).
  if (status === 'approved' && req.kind === 'leave') emitEvent('leave.approved', ctx, { leaveId: String(req._id), personId: String(req.userId), key: `leave.approved:${req._id}` });
  changed(ctx);
  return dto(ctx, req);
}

/** Applicant cancels: pending → cancelled at once; approved → a cancellation request that needs approval. */
export async function cancel(ctx, id, { reason } = {}) {
  const req = await loadVisible(ctx, id);
  if (!same(req.userId, ctx.userId)) throw ApiError.forbidden('Only the applicant can cancel a request');
  if (req.status === 'pending') {
    req.status = 'cancelled';
    req.cancelNote = 'Cancelled by the applicant';
    await req.save();
    await audit(ctx, 'leave.cancel', { entity: 'LeaveRequest', entityId: req._id, summary: `Cancelled ${what(req).toLowerCase()} request for ${when(req)}` });
  } else if (req.status === 'approved') {
    if (req.kind === 'attendance') throw ApiError.conflict('An approved attendance request is already a punch. Ask your admin to correct the day.');
    if (req.cancelRequest?.at) throw ApiError.conflict('A cancellation is already waiting for approval');
    if (!reason) throw ApiError.badRequest('Write why you want to cancel this approved request');
    req.cancelRequest = { reason, at: new Date() };
    await req.save();
    await audit(ctx, 'leave.cancel_request', { entity: 'LeaveRequest', entityId: req._id, summary: `Asked to cancel approved ${what(req).toLowerCase()} for ${when(req)}` });
    await tellApprovers(ctx, req, `${ctx.userName} wants to cancel an approved ${what(req).toLowerCase()}`);
  } else throw ApiError.conflict(`This request is already ${req.status}`);
  changed(ctx);
  return dto(ctx, req);
}

export async function cancelDecide(ctx, id, { approve, note }) {
  const req = await loadVisible(ctx, id);
  if (!canDecide(ctx, req)) throw ApiError.forbidden('You cannot decide this request');
  if (req.status !== 'approved' || !req.cancelRequest?.at) throw ApiError.conflict('There is no cancellation waiting for this request');
  if (approve) {
    await assertOpen(ctx, monthsOf(req));
    req.status = 'cancelled';
    req.cancelNote = `Cancellation approved by ${ctx.userName}${note ? ` — ${note}` : ''}`;
  } else {
    req.cancelNote = `Cancellation declined by ${ctx.userName}${note ? ` — ${note}` : ''}`;
  }
  req.cancelRequest = undefined;
  await req.save();
  await audit(ctx, approve ? 'leave.cancel_approve' : 'leave.cancel_reject', { entity: 'LeaveRequest', entityId: req._id, summary: `${approve ? 'Approved' : 'Declined'} cancellation of ${what(req).toLowerCase()} for ${when(req)}` });
  await notify(ctx.tenantId, req.userId, { type: 'leave.cancel_decided', title: approve ? `${what(req)} cancelled` : `${what(req)} stays approved`, body: `${when(req)} · ${req.cancelNote}`, link: '/attendance' });
  changed(ctx);
  return dto(ctx, req);
}

/**
 * Attendance managers delete a request (entered by mistake). Approved leave stops counting;
 * an approved attendance request takes its punch away. The person is told.
 */
export async function remove(ctx, id) {
  const req = await loadVisible(ctx, id);
  if (req.status === 'approved') {
    await assertOpen(ctx, monthsOf(req));
    if (req.kind === 'attendance') await removeSitePunch(ctx, req);
  }
  req.deletedAt = new Date();
  req.deletedBy = ctx.userId;
  await req.save();
  await audit(ctx, 'leave.delete', { entity: 'LeaveRequest', entityId: req._id, summary: `Deleted ${req.status} ${what(req).toLowerCase()} for ${when(req)}` });
  if (!same(req.userId, ctx.userId)) {
    await notify(ctx.tenantId, req.userId, { type: 'leave.deleted', title: `${what(req)} removed`, body: `${when(req)} · by ${ctx.userName}`, link: '/attendance' });
  }
  changed(ctx);
}

// ---------- Company leave (festivals, special days) ----------
const grantDto = (g, people) => ({
  id: String(g._id), kind: g.kind, from: g.from, to: g.to, fromTime: g.fromTime, toTime: g.toTime, reason: g.reason, everyone: g.everyone, status: g.status,
  createdByName: g.createdByName, createdAt: g.createdAt,
  people: g.userIds.map((u) => people.get(String(u)) || { id: String(u), name: 'Former member', photoUrl: null }),
  cancelled: g.cancelledUserIds.length,
});

export async function grantCompanyLeave(ctx, { kind, from, to, fromTime, toTime, reason, everyone, userIds = [] }) {
  const end = to && to >= from ? to : from;
  if (to && to < from) throw ApiError.badRequest('The end date is before the start date');
  if (daysBetween(from, end).length > 31) throw ApiError.badRequest('Give at most 31 days at a time');
  if (kind === 'permission') {
    if (!fromTime || !toTime) throw ApiError.badRequest('Set the permission start and end time');
    if (toMin(toTime) <= toMin(fromTime)) throw ApiError.badRequest('The end time must be after the start time');
  }
  await assertOpen(ctx, monthsBetween(from, end));
  let ids;
  if (everyone) ids = (await User.find({ tenantId: ctx.tenantId, status: 'active' }).select('_id')).map((u) => u._id);
  else {
    ids = [];
    for (const u of [...new Set(userIds.map(String))]) ids.push((await assertTenantUser(ctx, u, 'Person'))._id);
  }
  if (!ids.length) throw ApiError.badRequest('Choose at least one person');
  const g = await CompanyLeave.create({
    tenantId: ctx.tenantId, kind, from, to: end, reason, everyone: Boolean(everyone), userIds: ids,
    ...(kind === 'permission' ? { fromTime, toTime } : {}), createdBy: ctx.userId, createdByName: ctx.userName,
  });
  const range = from === end ? fmt(from) : `${fmt(from)} – ${fmt(end)}`;
  const label = kind === 'leave' ? range : `${range} ${fromTime}–${toTime}`;
  for (const uid of ids) {
    await notify(ctx.tenantId, uid, { type: 'leave.company', title: `${kind === 'leave' ? 'Special leave' : 'Special permission'}: ${reason}`, body: `${label} · not counted in your leave or permissions`, link: '/attendance' });
  }
  await audit(ctx, 'leave.company_grant', { entity: 'CompanyLeave', entityId: g._id, summary: `Gave ${kind} "${reason}" (${label}) to ${everyone ? 'everyone' : `${ids.length} people`}` });
  changed(ctx);
  return { grant: grantDto(g, new Map()), count: ids.length };
}

export async function listCompanyLeave(ctx, { year } = {}) {
  const y = year || Number(todayYmd().slice(0, 4));
  const f = { tenantId: ctx.tenantId, from: { $lte: `${y}-12-31` }, to: { $gte: `${y}-01-01` } };
  // People who only see their own attendance see only grants that include them.
  const ids = visibleIds(ctx);
  if (ids && !can(ctx, 'attendance.manage')) f.userIds = { $in: ids };
  const grants = await CompanyLeave.find(f).sort({ from: -1 }).limit(200);
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: grants.flatMap((g) => g.userIds) } }).select('name photoFileId').setOptions({ withDeleted: true });
  const people = new Map(users.map((u) => [String(u._id), { id: String(u._id), name: u.name, photoUrl: u.photoUrl || null }]));
  return { year: y, items: grants.map((g) => grantDto(g, people)) };
}

/** Cancel a grant for everyone (no userIds) or for chosen people. */
export async function cancelCompanyLeave(ctx, id, { userIds } = {}) {
  const g = await CompanyLeave.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!g) throw ApiError.notFound('Company leave not found');
  if (g.status === 'cancelled') throw ApiError.conflict('Already cancelled');
  await assertOpen(ctx, monthsBetween(g.from, g.to));
  const target = userIds?.length ? g.userIds.filter((u) => userIds.some((x) => same(x, u))) : [...g.userIds];
  if (!target.length) throw ApiError.badRequest('None of these people have this leave');
  g.userIds = g.userIds.filter((u) => !target.some((t) => same(t, u)));
  g.cancelledUserIds.push(...target);
  if (!g.userIds.length) g.status = 'cancelled';
  await g.save();
  for (const uid of target) {
    await notify(ctx.tenantId, uid, { type: 'leave.company_cancelled', title: `Special ${g.kind} cancelled: ${g.reason}`, body: `${fmt(g.from)}${g.to !== g.from ? ` – ${fmt(g.to)}` : ''} is a normal working day again`, link: '/attendance' });
  }
  await audit(ctx, 'leave.company_cancel', { entity: 'CompanyLeave', entityId: g._id, summary: `Cancelled "${g.reason}" for ${g.status === 'cancelled' && !userIds?.length ? 'everyone' : `${target.length} people`}` });
  changed(ctx);
  return { cancelled: target.length, status: g.status };
}


import { User, Role } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId } from '../../middleware/auth.js';
import { assertTenantUser } from '../../services/helpers.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { LeaveRequest, CompanyLeave } from './models.js';
import { attSettings, daysBetween, monthsBetween, monthBounds, assertOpen, visibleIds, inScope, toMin, workingDaysIn, todayYmd } from './calendar.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'attendance' });
const same = (a, b) => String(a) === String(b);
const fmt = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const when = (l) => (l.kind === 'permission' ? `${fmt(l.from)} ${l.fromTime}–${l.toTime}` : l.from === l.to ? `${fmt(l.from)}${l.half ? ` (${l.half} half)` : ''}` : `${fmt(l.from)} – ${fmt(l.to)}`);
const what = (l) => (l.kind === 'permission' ? 'Permission' : l.leaveType || 'Leave');

/**
 * Who may decide a request: leave.approve plus visibility of the applicant (scope 'all', or the
 * applicant reports to them). Approving your own request needs attendance.manage.
 */
export function canDecide(ctx, req) {
  if (!can(ctx, 'leave.approve')) return false;
  if (same(req.userId?._id || req.userId, ctx.userId)) return can(ctx, 'attendance.manage');
  return can(ctx, 'attendance.manage') || ctx.scope === 'all' || (ctx.scope === 'team' && ctx.teamIds.some((id) => same(id, req.userId?._id || req.userId)));
}

/** Active people who should hear about a new request: the applicant's manager and organization-wide approvers. */
async function approversFor(ctx, applicantId) {
  const applicant = await User.findOne({ tenantId: ctx.tenantId, _id: applicantId }).select('managerId');
  const roles = await Role.find({ tenantId: ctx.tenantId, permissions: 'leave.approve' }).select('_id scope permissions');
  const wide = roles.filter((r) => r.scope === 'all' || r.permissions.includes('attendance.manage')).map((r) => r._id);
  const or = [{ roleId: { $in: wide } }];
  if (applicant?.managerId) or.push({ _id: applicant.managerId, roleId: { $in: roles.map((r) => r._id) } });
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $ne: applicantId }, $or: or }).limit(25).select('_id');
  return users.map((u) => u._id);
}

async function tellApprovers(ctx, req, title) {
  for (const uid of await approversFor(ctx, req.userId)) {
    await notify(ctx.tenantId, uid, { type: 'leave.request', title, body: `${ctx.userName} · ${what(req)} · ${when(req)} — ${req.reason}`, link: '/attendance?tab=requests' });
  }
}

function dto(ctx, l) {
  const o = l.toJSON();
  o.canDecide = (l.status === 'pending' || (l.status === 'approved' && !!l.cancelRequest?.at)) && canDecide(ctx, l);
  o.mine = same(l.userId?._id || l.userId, ctx.userId);
  return o;
}

export async function apply(ctx, input) {
  const settings = await attSettings(ctx);
  let data;
  if (input.kind === 'leave') {
    const type = (settings.leaveTypes || []).find((t) => t.name === input.leaveType);
    if (!type) throw ApiError.badRequest('Choose one of the leave types set up by your organization');
    const from = input.from;
    const to = input.half ? from : input.to || from;
    if (to < from) throw ApiError.badRequest('The end date is before the start date');
    if (daysBetween(from, to).length > 62) throw ApiError.badRequest('Apply for at most two months at a time');
    const working = await workingDaysIn(ctx, settings, from, to);
    if (!working) throw ApiError.badRequest('These dates are week-offs or holidays — no leave is needed');
    const clash = await LeaveRequest.findOne({ tenantId: ctx.tenantId, userId: ctx.userId, kind: 'leave', status: { $in: ['pending', 'approved'] }, from: { $lte: to }, to: { $gte: from } });
    if (clash && !(input.half && clash.half && clash.from === from && clash.half !== input.half)) {
      throw ApiError.conflict(`You already have ${clash.status === 'pending' ? 'a pending' : 'an approved'} ${what(clash).toLowerCase()} for ${when(clash)}`, { clash: { id: String(clash._id), status: clash.status, from: clash.from, to: clash.to } });
    }
    data = { kind: 'leave', leaveType: type.name, paid: type.paid !== false, from, to, half: input.half, days: input.half ? 0.5 : working, reason: input.reason };
  } else {
    if (toMin(input.toTime) <= toMin(input.fromTime)) throw ApiError.badRequest('The end time must be after the start time');
    if (toMin(input.toTime) - toMin(input.fromTime) > 240) throw ApiError.badRequest('A permission can be at most 4 hours. Apply for a half-day leave instead.');
    const sameDay = await LeaveRequest.find({ tenantId: ctx.tenantId, userId: ctx.userId, status: { $in: ['pending', 'approved'] }, from: { $lte: input.date }, to: { $gte: input.date } });
    const clash = sameDay.find((l) => (l.kind === 'leave' && !l.half) || (l.kind === 'permission' && toMin(l.fromTime) < toMin(input.toTime) && toMin(input.fromTime) < toMin(l.toTime)));
    if (clash) throw ApiError.conflict(`This overlaps your ${clash.status} ${what(clash).toLowerCase()} for ${when(clash)}`, { clash: { id: String(clash._id), status: clash.status, from: clash.from, to: clash.to } });
    data = { kind: 'permission', from: input.date, to: input.date, fromTime: input.fromTime, toTime: input.toTime, days: 0, reason: input.reason };
  }
  await assertOpen(ctx, monthsBetween(data.from, data.to));
  const req = await LeaveRequest.create({ ...data, tenantId: ctx.tenantId, userId: ctx.userId });
  await audit(ctx, 'leave.apply', { entity: 'LeaveRequest', entityId: req._id, summary: `${what(req)} requested for ${when(req)}` });
  await tellApprovers(ctx, req, `${what(req)} request from ${ctx.userName}`);
  changed(ctx);
  return dto(ctx, req);
}

/** The caller's requests, or (scope=team) the requests of people they can see. */
export async function list(ctx, { scope = 'mine', status, month, userId } = {}) {
  const f = { tenantId: ctx.tenantId };
  if (scope === 'team') {
    if (!can(ctx, 'leave.approve') && !can(ctx, 'attendance.view_team') && !can(ctx, 'attendance.manage')) throw ApiError.forbidden('You can only see your own requests');
    const ids = visibleIds(ctx);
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
  const items = await LeaveRequest.find(f).sort({ createdAt: -1 }).limit(300).populate({ path: 'userId', select: 'name title' });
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

export async function decide(ctx, id, { status, note }) {
  const req = await loadVisible(ctx, id);
  if (!canDecide(ctx, req)) throw ApiError.forbidden(same(req.userId, ctx.userId) ? 'Someone else must approve your own request' : 'You cannot decide this request');
  if (req.status !== 'pending') throw ApiError.conflict(`This request is already ${req.status}`);
  if (status === 'approved') await assertOpen(ctx, monthsBetween(req.from, req.to));
  Object.assign(req, { status, decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: new Date(), decisionNote: note });
  await req.save();
  await audit(ctx, status === 'approved' ? 'leave.approve' : 'leave.reject', { entity: 'LeaveRequest', entityId: req._id, summary: `${status === 'approved' ? 'Approved' : 'Rejected'} ${what(req).toLowerCase()} for ${when(req)}` });
  await notify(ctx.tenantId, req.userId, {
    type: `leave.${status}`, title: `${what(req)} ${status === 'approved' ? 'approved' : 'rejected'}`,
    body: `${when(req)} · by ${ctx.userName}${note ? ` — ${note}` : ''}`, link: '/attendance',
  });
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
    await assertOpen(ctx, monthsBetween(req.from, req.to));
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

// ---------- Company leave (festivals, special days) ----------
const grantDto = (g, names) => ({
  id: String(g._id), kind: g.kind, from: g.from, to: g.to, fromTime: g.fromTime, toTime: g.toTime, reason: g.reason, everyone: g.everyone, status: g.status,
  createdByName: g.createdByName, createdAt: g.createdAt,
  people: g.userIds.map((u) => ({ id: String(u), name: names.get(String(u)) || 'Former member' })),
  cancelled: g.cancelledUserIds.length,
});

export async function grantCompanyLeave(ctx, { kind, from, to, fromTime, toTime, reason, everyone, userIds = [] }) {
  const end = kind === 'permission' ? from : to || from;
  if (end < from) throw ApiError.badRequest('The end date is before the start date');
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
  const label = kind === 'leave' ? (from === end ? fmt(from) : `${fmt(from)} – ${fmt(end)}`) : `${fmt(from)} ${fromTime}–${toTime}`;
  for (const uid of ids) {
    await notify(ctx.tenantId, uid, { type: 'leave.company', title: `${kind === 'leave' ? 'Company leave' : 'Company permission'}: ${reason}`, body: `${label} · not counted in your leave`, link: '/attendance' });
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
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: grants.flatMap((g) => g.userIds) } }).select('name').setOptions({ withDeleted: true });
  const names = new Map(users.map((u) => [String(u._id), u.name]));
  return { year: y, items: grants.map((g) => grantDto(g, names)) };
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
    await notify(ctx.tenantId, uid, { type: 'leave.company_cancelled', title: `Company ${g.kind} cancelled: ${g.reason}`, body: `${fmt(g.from)}${g.to !== g.from ? ` – ${fmt(g.to)}` : ''} is a normal working day again`, link: '/attendance' });
  }
  await audit(ctx, 'leave.company_cancel', { entity: 'CompanyLeave', entityId: g._id, summary: `Cancelled "${g.reason}" for ${g.status === 'cancelled' && !userIds?.length ? 'everyone' : `${target.length} people`}` });
  changed(ctx);
  return { cancelled: target.length, status: g.status };
}

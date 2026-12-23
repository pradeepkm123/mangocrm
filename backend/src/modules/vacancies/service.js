import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { localDate } from '../../services/helpers.js';
import { currentBranchId } from '../../utils/tenantContext.js';
import { Branch } from '../branches/index.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { Vacancy } from './model.js';

export const STATES = ['open', 'on_hold', 'closed'];
const today = () => localDate('Asia/Kolkata');
const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'vacancies' });
const manages = (ctx) => ctx.permissions.has('vacancies.manage');

/** What people see: open (and not past its closing date), on hold, or closed. */
export const stateOf = (v, t = today()) => (v.status === 'open' && v.closesOn && v.closesOn < t ? 'closed' : v.status);

/** The filter for one state (see stateOf). */
const stateFilter = (state, t) => {
  if (state === 'open') return { status: 'open', $or: [{ closesOn: null }, { closesOn: { $gte: t } }] };
  if (state === 'on_hold') return { status: 'on_hold' };
  return { $or: [{ status: 'closed' }, { status: 'open', closesOn: { $ne: null, $lt: t } }] };
};

async function shape(ctx, list) {
  const t = today();
  const branchIds = [...new Set(list.map((v) => String(v.branchId || '')).filter(Boolean))];
  const userIds = [...new Set(list.flatMap((v) => [v.createdBy, v.updatedBy]).filter(Boolean).map(String))];
  const [branches, users] = await Promise.all([
    branchIds.length ? Branch.find({ tenantId: ctx.tenantId, _id: { $in: branchIds } }).select('name code').setOptions({ withDeleted: true }).lean() : [],
    userIds.length ? User.find({ tenantId: ctx.tenantId, _id: { $in: userIds } }).select('name').setOptions({ withDeleted: true }).lean() : [],
  ]);
  const branch = new Map(branches.map((b) => [String(b._id), { id: String(b._id), name: b.name, code: b.code }]));
  const person = new Map(users.map((u) => [String(u._id), { id: String(u._id), name: u.name }]));
  return list.map((v) => {
    const o = v.toJSON();
    const state = stateOf(v, t);
    const daysLeft = state === 'open' && v.closesOn ? Math.round((Date.parse(`${v.closesOn}T00:00:00Z`) - Date.parse(`${t}T00:00:00Z`)) / 864e5) : null;
    return {
      ...o,
      state, daysLeft,
      branch: v.branchId ? branch.get(String(v.branchId)) || null : null,
      // Who posted and last changed it: shown to HR and the Super Admin only.
      ...(manages(ctx) ? { postedBy: person.get(String(v.createdBy)) || null, updatedByUser: person.get(String(v.updatedBy)) || null } : { createdBy: undefined, updatedBy: undefined }),
    };
  });
}

/**
 * The company's vacancies, newest first. Everyone sees the open ones; HR and the Super Admin
 * (vacancies.manage) also see those on hold and closed, pick one state with `state`, and get the
 * count of each. While a branch is picked in the topbar switcher only that branch's jobs and the
 * any-branch jobs are listed.
 */
export async function list(ctx, { state } = {}) {
  const t = today();
  const picked = currentBranchId();
  const base = { tenantId: ctx.tenantId, ...(picked ? { branchId: { $in: [picked, null] } } : {}) };
  const manager = manages(ctx);
  const show = manager ? state : 'open';
  const items = await Vacancy.find({ ...base, ...(show ? stateFilter(show, t) : {}) }).sort({ createdAt: -1 }).limit(500);
  const out = { today: t, manage: manager, items: await shape(ctx, items) };
  if (manager) {
    const counts = await Promise.all(STATES.map((s) => Vacancy.countDocuments({ ...base, ...stateFilter(s, t) })));
    out.counts = Object.fromEntries(STATES.map((s, i) => [s, counts[i]]));
  }
  return out;
}

async function find(ctx, id) {
  const v = await Vacancy.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!v) throw ApiError.notFound('Vacancy not found');
  return v;
}

/** One vacancy. People who do not manage vacancies only find the open ones. */
export async function get(ctx, id) {
  const v = await find(ctx, id);
  if (!manages(ctx) && stateOf(v) !== 'open') throw ApiError.notFound('This vacancy is no longer open');
  return (await shape(ctx, [v]))[0];
}

async function checkBranch(ctx, branchId) {
  if (!branchId) return null;
  const b = await Branch.findOne({ tenantId: ctx.tenantId, _id: assertId(branchId) }).select('_id name');
  if (!b) throw ApiError.badRequest('Choose one of your branches');
  return b;
}

/** Cleans the skills list (no blanks, no repeats) and checks the closing date of an open job. */
function tidy(input) {
  const seen = new Set();
  const skills = (input.skills || []).map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
  const status = input.status || 'open';
  const closesOn = input.closesOn || null;
  if (status === 'open' && closesOn && closesOn < today()) {
    throw ApiError.badRequest('The last day to apply has passed: choose today or a later day, clear it, or close the vacancy');
  }
  return { ...input, skills, status, closesOn };
}

const summaryOf = (v, branch) => `${v.title}${v.openings > 1 ? ` (${v.openings} openings)` : ''}${branch ? ` at ${branch.name}` : ''}`;

export async function create(ctx, input) {
  const branch = await checkBranch(ctx, input.branchId);
  const data = tidy({ ...input, branchId: branch?._id || null });
  const v = await Vacancy.create({ ...data, tenantId: ctx.tenantId, createdBy: ctx.userId, updatedBy: ctx.userId });
  await audit(ctx, 'vacancies.create', { entity: 'Vacancy', entityId: v._id, summary: `Posted the vacancy ${summaryOf(v, branch)}` });
  changed(ctx);
  return (await shape(ctx, [v]))[0];
}

const TRACKED = ['title', 'department', 'branchId', 'type', 'openings', 'experience', 'salary', 'closesOn', 'status'];
const pickTracked = (v) => Object.fromEntries(TRACKED.map((k) => [k, v[k] == null ? null : String(v[k])]));

/** Saves the whole vacancy: optional fields left out are cleared. */
export async function update(ctx, id, input) {
  const v = await find(ctx, id);
  const branch = await checkBranch(ctx, input.branchId);
  const data = tidy({ ...input, branchId: branch?._id || null });
  const before = pickTracked(v);
  Object.assign(v, { department: undefined, experience: undefined, salary: undefined, howToApply: undefined }, data, { updatedBy: ctx.userId });
  await v.save();
  const after = pickTracked(v);
  const diff = TRACKED.filter((k) => before[k] !== after[k]);
  await audit(ctx, 'vacancies.update', {
    entity: 'Vacancy', entityId: v._id,
    summary: `Updated the vacancy ${v.title}${before.status !== after.status ? ` (now ${after.status.replace('_', ' ')})` : ''}`,
    changes: { before: Object.fromEntries(diff.map((k) => [k, before[k]])), after: Object.fromEntries(diff.map((k) => [k, after[k]])) },
  });
  changed(ctx);
  return (await shape(ctx, [v]))[0];
}

export async function remove(ctx, id) {
  const v = await find(ctx, id);
  v.deletedAt = new Date(); v.deletedBy = ctx.userId;
  await v.save();
  await audit(ctx, 'vacancies.delete', { entity: 'Vacancy', entityId: v._id, summary: `Deleted the vacancy ${v.title}` });
  changed(ctx);
}

import { z } from 'zod';
import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { fields } from '../../validators/index.js';
import { permissionFilter } from '../../services/access.service.js';
import { notifyMany } from '../../services/notification.service.js';
import { Branch } from '../branches/index.js';
import { AUDIENCE_MODES, LIMITS } from './catalog.js';

/**
 * Who a post or an event is for (models.js audienceShape): every employee, the staff of chosen branches,
 * or chosen people. "Employee" is a person of the company (never a partner login) who is active and holds
 * hrms.self, so someone disabled, or who had hrms.self taken away in Roles & features, is neither told nor
 * counted. Worked out from the data each time it is needed.
 */

export const audienceInput = z.object({
  mode: z.enum(AUDIENCE_MODES, { message: 'Choose who this is for' }),
  branchIds: z.array(fields.id).max(LIMITS.branches, `Up to ${LIMITS.branches} branches`).optional(),
  userIds: z.array(fields.id).max(LIMITS.people, `Up to ${LIMITS.people} people`).optional(),
}).superRefine((a, c) => {
  if (a.mode === 'branches' && !a.branchIds?.length) c.addIssue({ code: 'custom', path: ['branchIds'], message: 'Choose at least one branch' });
  if (a.mode === 'people' && !a.userIds?.length) c.addIssue({ code: 'custom', path: ['userIds'], message: 'Choose at least one person' });
});

const unique = (list) => [...new Set((list || []).map(String))];

/** The audience as it is saved: only what its mode uses, every id checked to be this company's own. */
export async function normaliseAudience(ctx, input) {
  const mode = input?.mode || 'all';
  if (mode === 'branches') {
    const ids = unique(input.branchIds);
    const found = await Branch.countDocuments({ tenantId: ctx.tenantId, _id: { $in: ids.map(assertId) } });
    if (found !== ids.length) throw ApiError.badRequest('Choose one of your own branches');
    return { mode, branchIds: ids, userIds: [] };
  }
  if (mode === 'people') {
    const ids = unique(input.userIds);
    const found = await User.countDocuments({ tenantId: ctx.tenantId, tradePartnerId: null, status: { $ne: 'disabled' }, _id: { $in: ids.map(assertId) } });
    if (found !== ids.length) throw ApiError.badRequest('Choose people who work in your company');
    return { mode, branchIds: [], userIds: ids };
  }
  return { mode: 'all', branchIds: [], userIds: [] };
}

/** A key that is the same for the same audience, so one look-up serves every post that shares it. */
export const audienceKey = (a) => `${a?.mode || 'all'}:${unique(a?.branchIds).sort().join(',')}:${unique(a?.userIds).sort().join(',')}`;

/** The filter for the people an audience is: active staff holding hrms.self, within the audience's branches or people. */
export async function recipientsFilter(tenantId, audience) {
  const and = [await permissionFilter(tenantId, 'hrms.self')];
  if (audience?.mode === 'branches') and.push({ branchId: { $in: audience.branchIds } });
  if (audience?.mode === 'people') and.push({ _id: { $in: audience.userIds } });
  return { tenantId, status: 'active', $and: and };
}

/** Ids (as text) of the people an audience is. */
export async function recipientIds(tenantId, audience) {
  // Everyone the audience is, with no cap: the counts on the pages (`audience`, viewed, acknowledged, awaiting answers) and the people told are
  // this list, so a cut at some number would make them wrong without a word. Ids only. (Telling them goes 25 at a time: see tellMany.)
  const rows = await User.find(await recipientsFilter(tenantId, audience)).select('_id').lean();
  return rows.map((u) => String(u._id));
}

/** The condition on a post or an event that says it is addressed to the person making the request. */
export const addressedTo = (ctx) => ({
  $or: [
    { 'audience.mode': 'all' },
    { 'audience.mode': 'people', 'audience.userIds': ctx.userId },
    ...(ctx.homeBranchId ? [{ 'audience.mode': 'branches', 'audience.branchIds': ctx.homeBranchId }] : []),
  ],
});

/** The audience with its branches and people named, for HR's screens. */
export async function describeAudience(tenantId, audiences) {
  const branchIds = unique(audiences.flatMap((a) => a?.branchIds || []));
  const userIds = unique(audiences.flatMap((a) => a?.userIds || []));
  const [branches, people] = await Promise.all([
    branchIds.length ? Branch.find({ tenantId, _id: { $in: branchIds } }).select('name').setOptions({ withDeleted: true }).lean() : [],
    userIds.length ? User.find({ tenantId, _id: { $in: userIds } }).select('name').setOptions({ withDeleted: true }).lean() : [],
  ]);
  const b = new Map(branches.map((x) => [String(x._id), { id: String(x._id), name: x.name }]));
  const p = new Map(people.map((x) => [String(x._id), { id: String(x._id), name: x.name }]));
  return (a) => ({
    mode: a?.mode || 'all',
    branches: unique(a?.branchIds).map((id) => b.get(id)).filter(Boolean),
    people: unique(a?.userIds).map((id) => p.get(id)).filter(Boolean),
  });
}

/** One notification to each person the guard lets it reach. Returns how many were stored. */
export async function tellMany(tenantId, userIds, notice) {
  const ids = unique(userIds);
  let told = 0;
  // The guard (services/notification-guard.js) checks each person once for the whole batch: the HR rule (HR and the Super Admin get
  // the administrative notices, an employee only news, invitations and their own tickets) is in services/notification-rules.js.
  for (let i = 0; i < ids.length; i += 200) told += (await notifyMany(tenantId, ids.slice(i, i + 200), notice)).length;
  return told;
}

/** A line of the text for a notification: its first `max` characters, cut at a word. */
export function snippet(text, max = 140) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), Math.floor(max / 2)))}…`;
}

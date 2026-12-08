import { z } from 'zod';
import { Tenant } from '../../models/index.js';
import { validate } from '../../middleware/common.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { ApiError, ok } from '../../utils/errors.js';
import { getSettings as getCallSettings, updateSettings as updateCallSettings } from '../calls/service.js';
import { seedLists } from './seed.js';
import { tidy } from './util.js';

/**
 * Settings lists: the choices staff pick from, kept by the organization.
 *   leadSources  → tenant.settings.leadSources ("Source" on leads)
 *   interests    → tenant.settings.interests ("Interested in" on leads)
 *   callReasons  → call-lead settings `reasons` (why an unknown caller was ignored; see modules/calls)
 * Anyone signed in reads them (they fill the pickers). Changing them needs `settings.lists` or
 * `settings.manage`.
 */
export const EDIT_PERMS = ['settings.lists', 'settings.manage'];
const canEdit = (ctx) => EDIT_PERMS.some((p) => ctx.permissions.has(p));

/** Any one of the permissions grants access (requirePerm needs all of them). */
function anyPerm(...perms) {
  const mw = (req, _res, next) => {
    if (!req.ctx) return next(ApiError.unauthorized());
    return perms.some((p) => req.ctx.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${perms.join(' or ')}`));
  };
  mw.permissions = perms; // read by the OpenAPI generator
  return mw;
}

const choices = (len, max, min, what) => z.array(z.string().trim().min(1).max(len, `Keep each ${what} under ${len} characters`)).max(max, `Up to ${max} ${what}s`).min(min, `Keep at least one ${what}`);
const body = z.object({
  leadSources: choices(60, 50, 1, 'lead source').optional(),
  interests: choices(140, 50, 0, 'interest').optional(),
  callReasons: choices(120, 30, 1, 'reason').optional(),
}).refine((v) => Object.values(v).some(Boolean), 'Nothing to save');

export async function getLists(ctx) {
  const [t, calls] = await Promise.all([Tenant.findById(ctx.tenantId).select('settings.leadSources settings.interests'), getCallSettings(ctx)]);
  return {
    leadSources: t?.settings?.leadSources || [],
    interests: t?.settings?.interests || [],
    callReasons: calls.reasons || [],
    canEdit: canEdit(ctx),
  };
}

export async function saveLists(ctx, input) {
  const set = {};
  if (input.leadSources) set['settings.leadSources'] = tidy(input.leadSources);
  if (input.interests) set['settings.interests'] = tidy(input.interests);
  if (Object.keys(set).length) await Tenant.updateOne({ _id: ctx.tenantId }, { $set: set });
  if (input.callReasons) await updateCallSettings(ctx, { reasons: tidy(input.callReasons) });
  const changed = [input.leadSources && 'lead sources', input.interests && 'interests', input.callReasons && 'call reasons'].filter(Boolean);
  await audit(ctx, 'settings.lists', { entity: 'Tenant', entityId: ctx.tenantId, summary: `Updated the settings lists: ${changed.join(', ')}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'org' });
  return getLists(ctx);
}

export default {
  key: 'org-lists',
  routes(r) {
    r.get('/settings/lists', async (req, res) => ok(res, await getLists(req.ctx)));
    r.put('/settings/lists', anyPerm(...EDIT_PERMS), validate({ body }), async (req, res) => ok(res, await saveLists(req.ctx, req.body)));
  },
  seed: seedLists,
};

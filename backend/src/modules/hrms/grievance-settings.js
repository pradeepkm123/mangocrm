import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { setSetting } from '../../services/settings.service.js';
import { peopleNamed } from './common.js';
import { SETTINGS_KEY } from './grievance-catalog.js';
import { escalationUserId, officerViewers, viewerById } from './grievance-access.js';

/**
 * The escalation contact (company setting `hrms.grievance`): the person who reads a complaint about HR or about
 * the Super Admin together with whom it is meant for. Only the Super Admin names them. They must be able to open
 * the grievance inbox, so they are an HR officer or a Super Admin (people who hold hrms.manage).
 * Until one is named, an "about HR" complaint is read by the Super Admin alone and an "about the Super Admin"
 * complaint by HR.
 */

export async function getSettings(ctx) {
  const id = await escalationUserId(ctx);
  const isAdmin = ctx.roleKey === 'tenant_admin';
  const [names, viewer, officers] = await Promise.all([
    peopleNamed(ctx.tenantId, [id]),
    id ? viewerById(ctx.tenantId, id) : null,
    isAdmin ? officerViewers(ctx.tenantId) : [],
  ]);
  const candidates = isAdmin ? [...(await peopleNamed(ctx.tenantId, officers.map((o) => o.userId))).values()].sort((a, b) => a.name.localeCompare(b.name)) : undefined;
  return {
    escalationUserId: id,
    escalationUser: id ? names.get(id) || null : null,
    // The named person is no longer an active HR officer or Super Admin: nobody can use the setting until it is changed.
    needsAttention: Boolean(id) && !viewer?.manage,
    canEdit: isAdmin,
    ...(candidates ? { candidates } : {}),
    note: 'A complaint about HR is read by the Super Admin and this person, and not by HR. A complaint about the Super Admin is read by HR and this person, and not by the Super Admin. Until a person is named, the first is read by the Super Admin alone and the second by HR.',
  };
}

export async function putSettings(ctx, { escalationUserId: userId }) {
  if (ctx.roleKey !== 'tenant_admin') throw ApiError.forbidden('Only the Super Admin names the escalation contact');
  if (userId) {
    const viewer = await viewerById(ctx.tenantId, userId);
    if (!viewer?.manage) throw ApiError.badRequest('Choose an active HR officer or Super Admin: only they can open the grievance inbox');
  }
  const before = await escalationUserId(ctx);
  await setSetting(ctx, SETTINGS_KEY, { escalationUserId: userId || null });
  const names = await peopleNamed(ctx.tenantId, [before, userId]);
  const label = (x) => (x ? names.get(String(x))?.name || 'Former employee' : 'nobody');
  await audit(ctx, 'hrms.grievance.settings', {
    entity: 'Setting', summary: userId ? `${label(userId)} was named as the escalation contact for complaints` : 'The escalation contact for complaints was cleared',
    changes: { escalationUserId: { from: label(before), to: label(userId) } },
  });
  return getSettings(ctx);
}

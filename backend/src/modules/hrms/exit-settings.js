import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit } from '../../services/audit.service.js';
import { peopleNamed } from './common.js';
import { SETTINGS_KEY, DEFAULT_SETTINGS, CLEARANCE_ITEMS, ITEM_KEYS, LIMITS } from './exit-catalog.js';
import { refreshHr } from './exit-common.js';

/**
 * The company's choices for exits (settings key `hrms.exit`): the default notice period in days and the default
 * responsible approver of each clearance item. Until the company sets them, `DEFAULT_SETTINGS.noticeDays`
 * (30, documented in exit-catalog.js and shown on the settings page as the default) applies and no item has an
 * approver. HR and the Super Admin set them (hrms.manage); each change is audited.
 */

/** The effective settings: what the company set, else the default. `own` says which values the company set itself. */
export async function getExitSettings(ctx) {
  const s = await getSetting(ctx, SETTINGS_KEY, {});
  const days = Number.isInteger(s.noticeDays) && s.noticeDays >= 0 && s.noticeDays <= LIMITS.maxNoticeDays ? s.noticeDays : null;
  const approvers = {};
  for (const k of ITEM_KEYS) if (s.approvers?.[k]) approvers[k] = String(s.approvers[k]);
  return { noticeDays: days ?? DEFAULT_SETTINGS.noticeDays, approvers, own: { noticeDays: days !== null } };
}

/** An approver must be an active employee of the company (never a partner login, never another company's person). */
export async function assertApprover(ctx, userId) {
  const u = await User.findOne({ tenantId: ctx.tenantId, _id: userId, tradePartnerId: null, status: 'active' }).select('_id name').lean();
  if (!u) throw ApiError.badRequest('Choose an active employee of your company as the responsible approver');
  return u;
}

export async function exitSettingsView(ctx) {
  const s = await getExitSettings(ctx);
  const names = await peopleNamed(ctx.tenantId, Object.values(s.approvers));
  return {
    noticeDays: s.noticeDays,
    own: s.own,
    defaults: { ...DEFAULT_SETTINGS },
    items: CLEARANCE_ITEMS.map((i) => ({
      key: i.key, label: i.label, group: i.group, how: i.how,
      approver: s.approvers[i.key] ? names.get(s.approvers[i.key]) || { id: s.approvers[i.key], name: 'Former employee', title: null } : null,
    })),
    note: 'The notice period of a new resignation starts from this number. HR may change it for one case, with a reason. The approver of an item is who is responsible for it: HR or the Super Admin marks the item cleared on their word.',
  };
}

export async function saveExitSettings(ctx, input) {
  const before = await getExitSettings(ctx);
  const next = { noticeDays: before.own.noticeDays ? before.noticeDays : undefined, approvers: { ...before.approvers } };
  if (input.noticeDays !== undefined) next.noticeDays = input.noticeDays === null ? undefined : input.noticeDays; // null puts the default back
  for (const [key, userId] of Object.entries(input.approvers || {})) {
    if (userId === null) { delete next.approvers[key]; continue; }
    await assertApprover(ctx, userId);
    next.approvers[key] = userId;
  }
  const stored = { ...(next.noticeDays !== undefined ? { noticeDays: next.noticeDays } : {}), approvers: next.approvers };
  const same = JSON.stringify(stored) === JSON.stringify({ ...(before.own.noticeDays ? { noticeDays: before.noticeDays } : {}), approvers: before.approvers });
  if (!same) {
    await setSetting(ctx, SETTINGS_KEY, { noticeDays: stored.noticeDays ?? null, approvers: stored.approvers }, { merge: false });
    const after = await getExitSettings(ctx);
    const approverChanges = Object.fromEntries(ITEM_KEYS.filter((k) => (before.approvers[k] || null) !== (after.approvers[k] || null)).map((k) => [k, { from: before.approvers[k] || null, to: after.approvers[k] || null }]));
    await audit(ctx, 'hrms.exit.settings', {
      entity: 'Setting', summary: 'Changed the exit settings (notice period, responsible approvers)',
      changes: { ...(before.noticeDays !== after.noticeDays ? { noticeDays: { from: before.noticeDays, to: after.noticeDays } } : {}), ...(Object.keys(approverChanges).length ? { approvers: approverChanges } : {}) },
    });
    await refreshHr(ctx);
  }
  return exitSettingsView(ctx);
}

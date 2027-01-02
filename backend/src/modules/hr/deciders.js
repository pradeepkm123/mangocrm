import { notifyMany, recipientsWithPerm } from '../../services/notification.service.js';

/**
 * Who is told that a person's leave, permission, week-off change or attendance needs a decision (or was flagged): the people who
 * may DECIDE it. Worked out the way a request decides it (leave.js canDecide): a login that holds leave.approve, is active, is not the
 * person themselves and not the person who did it, and either manages attendance for everyone (attendance.manage) or has the person
 * inside the records its role covers (scope own / team / branch / all).
 *
 *   - Those who hold attendance.manage see everyone's attendance, so nothing narrows them.
 *   - The others are told with `ownerId` = the person, and the guard (services/notification-guard.js) checks the scope at the moment of
 *     delivery: a reporting manager whose role does not cover the person (another branch), or a role held to its own branch, is not told
 *     about a record it cannot open.
 *
 * The permission is read again by the guard when each notice is sent, so a role changed a minute ago counts. Returns how many were told.
 */
export async function tellDeciders(ctx, personId, notice, { limit = 50 } = {}) {
  const exclude = [personId, ctx.userId];
  const [can, manage] = await Promise.all([
    recipientsWithPerm(ctx, 'leave.approve', { exclude, limit: 0 }),
    recipientsWithPerm(ctx, 'attendance.manage', { exclude, limit: 0 }),
  ]);
  const everyone = new Set(manage.map((u) => String(u._id)));
  const wide = can.filter((u) => everyone.has(String(u._id))).map((u) => u._id);
  const scoped = can.filter((u) => !everyone.has(String(u._id))).map((u) => u._id);
  const base = { ...notice, needs: 'leave.approve' };
  let told = 0;
  if (wide.length) told += (await notifyMany(ctx.tenantId, wide.slice(0, limit), base)).length;
  if (scoped.length && told < limit) told += (await notifyMany(ctx.tenantId, scoped.slice(0, limit - told), { ...base, ownerId: personId })).length;
  return told;
}

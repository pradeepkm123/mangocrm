import { emitToTenant, emitToUser } from '../../realtime/socket.js';

/**
 * The live-refresh event of a payroll or advances change (`changed { entity: 'payroll' }`). It makes an open page load its pay lists
 * again, and it also tells anyone who hears it WHEN pay changed, so it goes to two kinds of people only, never to the company:
 *   - the people who run pay: a gated entity (realtime/entities.js), heard only by a login holding payroll.manage or advances.manage;
 *   - the employees the change is about (`userIds`: whose advance was given, whose slip was finalised or reopened), on their own
 *     room, so their My salary page follows. Nobody else learns that anything happened.
 */
export function payrollChanged(ctx, userIds = []) {
  emitToTenant(ctx.tenantId, 'changed', { entity: 'payroll' });
  for (const id of new Set(userIds.filter(Boolean).map(String))) emitToUser(id, 'changed', { entity: 'payroll' });
}

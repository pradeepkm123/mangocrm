import { AuditLog } from '../models/index.js';
import { logger } from '../utils/logger.js';

/** Write an audit entry. Never throws: auditing must not break the business operation. */
export async function audit(ctx, action, { entity, entityId, summary, changes } = {}) {
  try {
    await AuditLog.create({
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      userName: ctx.userName,
      action, entity, entityId, summary, changes,
      ip: ctx.ip,
    });
  } catch (err) {
    logger.error({ err, action }, 'audit write failed');
  }
}

/** Shallow diff of whitelisted fields for audit trails. */
export function diff(before, after, fields) {
  const out = {};
  for (const f of fields) {
    const a = before?.[f], b = after?.[f];
    if (String(a ?? '') !== String(b ?? '')) out[f] = { from: a ?? null, to: b ?? null };
  }
  return Object.keys(out).length ? out : undefined;
}

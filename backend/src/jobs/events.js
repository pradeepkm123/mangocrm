import { EventEmitter } from 'node:events';
import { logger } from '../utils/logger.js';

/**
 * Domain event bus. Business services publish events (lead.created, lead.stage_changed,
 * service.status_changed, …). Subscribers (reminders today, the automation engine later)
 * run asynchronously so they never block or fail the originating request.
 *
 * Events carry only tenantId + ids; subscribers must re-load data with a tenant filter.
 */
const bus = new EventEmitter();
bus.setMaxListeners(50);

export function emitEvent(name, ctx, payload = {}) {
  const evt = { name, tenantId: String(ctx.tenantId), userId: String(ctx.userId), at: new Date().toISOString(), ...payload };
  setImmediate(() => {
    try { bus.emit(name, evt); bus.emit('*', evt); }
    catch (err) { logger.error({ err, name }, 'event handler failed'); }
  });
}

export const onEvent = (name, handler) => bus.on(name, (evt) => Promise.resolve(handler(evt)).catch((err) => logger.error({ err, name }, 'event handler failed')));

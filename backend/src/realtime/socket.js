import { Server } from 'socket.io';
import env from '../config/env.js';
import { buildContext } from '../middleware/auth.js';
import { logger } from '../utils/logger.js';

let io = null;

/**
 * Rooms: `t:<tenantId>` for tenant-wide events, `u:<userId>` for personal events, `a:<tenantId>` for
 * the people who manage the company's settings (Mango's activity and approvals).
 */
export function initSocket(httpServer) {
  io = new Server(httpServer, { cors: { origin: env.corsOrigins, credentials: true }, path: '/socket.io' });
  io.use(async (socket, next) => {
    try {
      const ctx = await buildContext(socket.handshake.auth?.token);
      // Required to set up two-factor sign-in first: nothing to hear until it is on.
      if (ctx.twoFactorSetup) return next(new Error('two_factor_setup'));
      socket.data.ctx = ctx;
      next();
    } catch {
      next(new Error('unauthorized'));
    }
  });
  io.on('connection', (socket) => {
    const { tenantId, userId } = socket.data.ctx;
    socket.join(`u:${userId}`);
    // A vendor's or dealer's portal login hears only what is sent to them, never the company's own events.
    if (socket.data.ctx.tradePartnerId) return;
    socket.join(`t:${tenantId}`);
    if (socket.data.ctx.permissions?.has('settings.manage')) socket.join(`a:${tenantId}`);
    logger.debug({ userId: String(userId) }, 'socket connected');
  });
  return io;
}

export function emitToUser(userId, event, payload) {
  io?.to(`u:${userId}`).emit(event, payload);
}

/** Tenant-wide change event (clients refetch the affected lists). Payload must not include other tenants' data. */
export function emitToTenant(tenantId, event, payload) {
  io?.to(`t:${tenantId}`).emit(event, payload);
}

/** To the people who manage this company's settings only. */
export function emitToAdmins(tenantId, event, payload) {
  io?.to(`a:${tenantId}`).emit(event, payload);
}

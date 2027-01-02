import { Server } from 'socket.io';
import env from '../config/env.js';
import { buildContext, contextForUser } from '../middleware/auth.js';
import { User } from '../models/index.js';
import { asCompany } from '../utils/tenantContext.js';
import { logger } from '../utils/logger.js';
import { GATED_PERMISSIONS, gateOf, isClassified } from './entities.js';

let io = null;

/**
 * Rooms: `u:<userId>` for personal events (a notification, a personal refresh); `t:<tenantId>` for what every staff login of the
 * company hears (plain lists: realtime/entities.js); `a:<tenantId>` for the people who manage the company's settings (Mango's
 * activity and approvals); `p:<tenantId>:<permission>` for each gated permission a login holds, which is how a login hears the
 * changes of a module it may read and no other. A partner's portal login joins `u:` only.
 *
 * A socket's rooms are those of the login's role when it connected. When that role, the login's own features, its branch or its
 * account change, refreshUserSockets / refreshTenantSockets move the open sockets to the rooms the login now has (or close them
 * when it may no longer connect), so a change takes effect without waiting for the person to sign in again.
 */
export const roomsFor = (ctx) => {
  if (ctx.tradePartnerId) return [];
  const rooms = [`t:${ctx.tenantId}`];
  if (ctx.permissions?.has('settings.manage')) rooms.push(`a:${ctx.tenantId}`);
  for (const perm of GATED_PERMISSIONS) if (ctx.permissions?.has(perm)) rooms.push(`p:${ctx.tenantId}:${perm}`);
  return rooms;
};
const isManaged = (room) => /^[tap]:/.test(room);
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
    const { userId } = socket.data.ctx;
    socket.join(`u:${userId}`);
    // A vendor's or dealer's portal login hears only what is sent to them, never the company's own events.
    socket.join(roomsFor(socket.data.ctx));
    logger.debug({ userId: String(userId) }, 'socket connected');
  });
  return io;
}

export function emitToUser(userId, event, payload) {
  io?.to(`u:${userId}`).emit(event, payload);
}

const unclassified = new Set();

/**
 * Tenant-wide change event (clients refetch the affected lists). Payload must not include other tenants' data. A `changed` event of
 * a module that needs a permission to read (realtime/entities.js) goes only to the logins that hold one of its permissions.
 */
export function emitToTenant(tenantId, event, payload) {
  if (event === 'changed' && payload?.entity) {
    const gate = gateOf(payload.entity);
    if (gate) return emitToPerm(tenantId, gate, event, payload);
    if (!isClassified(payload.entity) && !unclassified.has(payload.entity)) {
      unclassified.add(payload.entity);
      logger.warn({ entity: payload.entity }, 'realtime entity is not classified in realtime/entities.js: sent to the whole company');
    }
  }
  io?.to(`t:${tenantId}`).emit(event, payload);
}

/** To the logins of the company that hold any one of `perms` (a permission key or a list) right now: a module's own people. */
export function emitToPerm(tenantId, perms, event, payload) {
  const rooms = [].concat(perms).map((p) => `p:${tenantId}:${p}`);
  if (rooms.length) io?.to(rooms).emit(event, payload);
}

/** To the people who manage this company's settings only. */
export function emitToAdmins(tenantId, event, payload) {
  io?.to(`a:${tenantId}`).emit(event, payload);
}

// ---------------------------------------------------------------- open sockets follow the login's access

/** Puts one open socket in the rooms its login has now, or closes it when the login may no longer connect. */
async function follow(socket) {
  const { tenantId, userId } = socket.data?.ctx || {};
  if (!tenantId || !userId) { socket.disconnect(true); return; }
  try {
    const user = await asCompany(() => User.findOne({ tenantId, _id: userId }).setOptions({ withPartners: true }));
    const ctx = await contextForUser(user);
    if (ctx.twoFactorSetup) throw new Error('two_factor_setup');
    const want = new Set(roomsFor(ctx));
    for (const room of socket.rooms) if (isManaged(room) && !want.has(room)) socket.leave(room);
    for (const room of want) if (!socket.rooms.has(room)) socket.join(room);
  } catch {
    // Switched off, removed, its partner or company suspended: nothing more is sent to it.
    socket.disconnect(true);
  }
}

/** A login's role, features, branch or account changed: its open sockets take the rooms it now has. */
export async function refreshUserSockets(userId) {
  if (!io || !userId) return;
  for (const socket of await io.in(`u:${userId}`).fetchSockets()) await follow(socket);
}

/** A role changed: every open socket of the company takes the rooms its login now has. */
export async function refreshTenantSockets(tenantId) {
  if (!io || !tenantId) return;
  for (const socket of await io.in(`t:${tenantId}`).fetchSockets()) await follow(socket);
}

/** Closes every open socket of a login (its sessions were all ended); the person's devices reconnect only by signing in again. */
export async function disconnectUserSockets(userId) {
  if (!io || !userId) return;
  io.in(`u:${userId}`).disconnectSockets(true);
}

/** Closes every open socket of a company, its partners' portal logins too (it was suspended or deleted). */
export async function disconnectTenantSockets(tenantId) {
  if (!io || !tenantId) return;
  for (const socket of await io.fetchSockets()) if (String(socket.data?.ctx?.tenantId) === String(tenantId)) socket.disconnect(true);
}

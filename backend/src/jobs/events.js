import crypto from 'node:crypto';
import { BusinessEvent } from '../models/index.js';
import { logger } from '../utils/logger.js';
import { asCompany, runWithTenant } from '../utils/tenantContext.js';

/**
 * Business events, kept in MongoDB until every listener has handled them (an outbox).
 *
 * Services publish events (lead.created, invoice.issued, stock.low, …) with `emitEvent`; it never
 * blocks or fails the request. The event is saved, then handed to its listeners at once; whatever a
 * listener could not do (an error, or the server stopping) is tried again by the dispatch job, with a
 * longer wait each time, up to 6 tries. A listener that already succeeded is not run again, and each
 * listener must still be safe to run twice (it re-loads the records, with a tenant filter).
 *
 * Events carry the tenant, the person and record ids only; `key` (optional) makes the same happening
 * recorded twice one event.
 */
const handlers = new Map(); // event name (or '*') → Map(listener id → fn)
const pending = new Set();
const MAX_TRIES = 6;
const LOCK_MS = 60_000;

/** Listens to `name` ('*' for every event). `id` names the listener for its record of what it handled. */
export function onEvent(name, handler, id = `${name}:${handler.name || 'listener'}`) {
  if (!handlers.has(name)) handlers.set(name, new Map());
  handlers.get(name).set(id, handler);
  return () => handlers.get(name)?.delete(id);
}

const listenersFor = (name) => [...(handlers.get(name) || []), ...(handlers.get('*') || [])];

export function emitEvent(name, ctx, payload = {}) {
  const { key, ...data } = payload;
  if (!ctx?.tenantId) return;
  const listened = listenersFor(name).length > 0;
  const now = new Date();
  // The outbox is the company's: an event a trade partner's portal request causes (a distributor passing a claim
  // on) is saved as the company, else the partner guard refuses it and the listeners never hear of it.
  const p = asCompany(() => BusinessEvent.create({
    tenantId: ctx.tenantId,
    name,
    userId: ctx.userId || null,
    payload: data,
    key: key || undefined,
    // With nobody listening the event is history only.
    ...(listened ? {} : { status: 'done', doneAt: now }),
  }))
    .then((e) => { if (listened) setImmediate(() => dispatchOne(e._id).catch((err) => logger.error({ err, name }, 'event dispatch failed'))); })
    .catch((err) => { if (err?.code !== 11000) logger.error({ err, name }, 'event not recorded'); });
  pending.add(p);
  p.finally(() => pending.delete(p));
}

/** Waits until the events emitted so far are saved (tests, and a clean shutdown). */
export const eventsSaved = () => Promise.all([...pending]);

const asEvent = (e) => ({ ...(e.payload || {}), name: e.name, tenantId: String(e.tenantId), userId: e.userId ? String(e.userId) : null, at: e.createdAt.toISOString(), eventId: String(e._id) });
const backoff = (tries) => Math.min(30 * 60_000, 15_000 * 2 ** (tries - 1));

/**
 * Hands one saved event to its listeners, if no one else is doing so. True when it ran. Always as the company: the
 * dispatch is started by the request that caused the event, which may be a trade partner's (the partner guard
 * refuses the outbox to a portal request).
 */
export const dispatchOne = (id) => asCompany(() => dispatchAsCompany(id));

async function dispatchAsCompany(id) {
  const now = new Date();
  const lockId = crypto.randomBytes(8).toString('hex');
  const e = await BusinessEvent.findOneAndUpdate(
    { _id: id, status: 'pending', nextAt: { $lte: now }, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS), lockId }, $inc: { attempts: 1 } },
    { returnDocument: 'after' },
  ).setOptions({ crossTenant: true });
  if (!e) return false;
  const mine = { _id: e._id, lockId };
  const errors = [];
  for (const [hid, fn] of listenersFor(e.name)) {
    if (e.handled.includes(hid)) continue;
    // Holds the lock a minute more for each listener. Lost (a slow listener let it expire and another
    // server took the event): that server goes on from here, so this run stops without finishing.
    const held = await BusinessEvent.updateOne(mine, { $set: { lockedUntil: new Date(Date.now() + LOCK_MS) } }).setOptions({ crossTenant: true });
    if (!held.matchedCount) return false;
    try {
      await runWithTenant(e.tenantId, () => fn(asEvent(e)));
      await BusinessEvent.updateOne({ _id: e._id }, { $addToSet: { handled: hid } }).setOptions({ crossTenant: true });
    } catch (err) {
      errors.push(`${hid}: ${String(err?.message || err).slice(0, 200)}`);
      logger.error({ err, name: e.name, listener: hid }, 'event listener failed');
    }
  }
  const lastError = errors.join('; ').slice(0, 500);
  const update = !errors.length
    ? { $set: { status: 'done', doneAt: new Date(), lockedUntil: null, lockId: null }, $unset: { lastError: 1 } }
    : e.attempts >= MAX_TRIES
      // Given up: kept 60 days like the rest, with what went wrong.
      ? { $set: { status: 'failed', doneAt: new Date(), lockedUntil: null, lockId: null, lastError } }
      : { $set: { nextAt: new Date(Date.now() + backoff(e.attempts)), lockedUntil: null, lockId: null, lastError } };
  const fin = await BusinessEvent.updateOne(mine, update).setOptions({ crossTenant: true });
  return fin.matchedCount > 0;
}

/** Every event that is due (new, or waiting to be tried again), for all companies. */
export async function dispatchDue(limit = 200) {
  const due = await BusinessEvent.find({ status: 'pending', nextAt: { $lte: new Date() } }).sort({ nextAt: 1 }).limit(limit).select('_id').lean().setOptions({ crossTenant: true });
  let n = 0;
  for (const { _id } of due) if (await dispatchOne(_id)) n++;
  return n;
}

/** The dispatch job: picks up events a listener has not handled yet (once for all companies). */
export const dispatchJob = { name: 'events.dispatch', everyMs: 15_000, global: true, run: () => dispatchDue() };

import crypto from 'node:crypto';
import { JobLease, JobOnce } from '../models/index.js';

/** This server process, for the lease records (several servers may share the database). */
export const OWNER = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;

/**
 * Runs `fn` only if this server can take the lease `key` (no other run holds it, or its lease has
 * expired). Returns `{ ran: false }` when someone else holds it. The lease is released when `fn`
 * ends, and expires by itself after `ttlMs` if the server stops in the middle.
 */
export async function withLease(key, ttlMs, fn) {
  const now = new Date();
  // This run's own mark: a slower earlier run on this server whose lease expired cannot release it.
  const owner = `${OWNER}:${crypto.randomBytes(6).toString('hex')}`;
  let lease;
  try {
    lease = await JobLease.findOneAndUpdate(
      { key, until: { $lte: now } },
      { $set: { owner, until: new Date(now.getTime() + ttlMs), startedAt: now } },
      { upsert: true, returnDocument: 'after' },
    );
  } catch (err) {
    // The lease exists and is still held: the upsert's insert hits the unique key.
    if (err?.code === 11000) return { ran: false };
    throw err;
  }
  if (!lease || lease.owner !== owner) return { ran: false };
  try {
    return { ran: true, result: await fn() };
  } finally {
    await JobLease.updateOne({ key, owner }, { $set: { until: new Date() } }).catch(() => {});
  }
}

/** True the first time `key` is claimed, false every time after (kept 120 days). */
export async function once(key) {
  try {
    await JobOnce.create({ key });
    return true;
  } catch (err) {
    if (err?.code === 11000) return false;
    throw err;
  }
}

/** Whether `key` was claimed already (by once), without claiming it. */
export async function onceClaimed(key) {
  return Boolean(await JobOnce.exists({ key }));
}

/** How long a job's lease lasts: at least 2 minutes, at most 30, else its own interval. */
export const leaseFor = (everyMs) => Math.min(Math.max(everyMs || 60_000, 120_000), 30 * 60_000);

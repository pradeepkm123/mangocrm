import { FileObject } from '../models/index.js';
import env from '../config/env.js';
import { logger } from '../utils/logger.js';
import { audit } from './audit.service.js';
import { bucket } from './files.service.js';
import { heldFileIds } from './file-refs.js';

/**
 * The clean-up of stored bytes nobody will ever ask for again (a periodic job: modules/filecleanup, through the same scheduler as
 * every other job). Two kinds of file, both only after FILE_CLEANUP_DAYS (7) days:
 *   1. UNCLAIMED: uploaded, and never put on a record (no `ref`), for example a form that was abandoned, or a picture that was replaced
 *      before it was sent. Nothing deletes these otherwise, and the per-person quotas only stop counting them after the same 7 days.
 *   2. DROPPED: a file that was taken off (its record, its uploader or an administrator removed it: `deletedAt` is set) but whose bytes
 *      were kept because it had been on a record. It is not readable any more (every route hides a removed file), so only storage is left.
 * A file is removed only when NO record still lists it (services/file-refs.js: every schema path declared as a reference to FileObject,
 * plus what modules register): a file a record holds is never removed, whatever its age, and the count of those kept is logged. If the
 * check itself fails, nothing is removed. The bytes go; the file's own row stays, marked `purgedAt` (and `deletedAt` for an unclaimed
 * one), so what happened is on record, the same file is never looked at twice, and a payment proof's hash still shows it was used.
 *
 * Safe to run again and from two servers at once: a file is claimed with one atomic update that names what it must still be
 * (unattached and not removed yet) before its bytes are touched, and given back if the bytes could not be deleted.
 * One company per run, at most FILE_CLEANUP_BATCH files of each kind; the rest wait for the next run.
 * `dryRun`: counts and reports what would go and changes nothing.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const sid = (v) => String(v);

/** Deletes the bytes. A file that is not there any more is as good as deleted; any other failure is thrown. */
async function dropBytes(gridId) {
  try {
    await bucket().delete(gridId);
  } catch (err) {
    if (!/FileNotFound|File not found/i.test(`${err?.name || ''} ${err?.code || ''} ${err?.message || ''}`)) throw err;
  }
}

export async function cleanFiles({ tenantId, now = new Date(), dryRun = false, days = env.FILE_CLEANUP_DAYS, batch = env.FILE_CLEANUP_BATCH }) {
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const [unclaimed, dropped] = await Promise.all([
    FileObject.find({ tenantId, deletedAt: null, purgedAt: null, 'ref.id': null, createdAt: { $lt: cutoff } }).sort({ createdAt: 1, _id: 1 }).limit(batch).select('gridId size').lean(),
    FileObject.find({ tenantId, purgedAt: null, deletedAt: { $lt: cutoff } }).sort({ deletedAt: 1, _id: 1 }).limit(batch).select('gridId size').lean(),
  ]);
  const result = { dryRun, looked: unclaimed.length + dropped.length, unclaimed: 0, dropped: 0, bytes: 0, keptHeld: 0, failed: 0 };
  if (!result.looked) return result;

  // What a record still lists stays. If this cannot be answered nothing is removed (the error goes to the scheduler's log).
  const held = await heldFileIds(tenantId, [...unclaimed, ...dropped].map((f) => f._id));

  const remove = async (f, kind) => {
    if (held.has(sid(f._id))) {
      result.keptHeld += 1;
      return;
    }
    if (dryRun) {
      result[kind] += 1;
      result.bytes += f.size || 0;
      return;
    }
    // Claim it: still unattached (or still removed) and not yet cleaned, as one step, so a file attached a moment ago or cleaned by another server is left alone.
    const claim = kind === 'unclaimed'
      ? { filter: { deletedAt: null, purgedAt: null, 'ref.id': null }, set: { deletedAt: now, purgedAt: now } }
      : { filter: { deletedAt: { $ne: null }, purgedAt: null }, set: { purgedAt: now } };
    const taken = await FileObject.findOneAndUpdate({ tenantId, _id: f._id, ...claim.filter }, { $set: claim.set }, { returnDocument: 'before' }).setOptions({ withDeleted: true });
    if (!taken) return;
    try {
      // A record may have started to list it between the look above and the claim: look once more, and give it back if so.
      if ((await heldFileIds(tenantId, [f._id])).has(sid(f._id))) throw Object.assign(new Error('held'), { held: true });
      await dropBytes(f.gridId);
      result[kind] += 1;
      result.bytes += f.size || 0;
    } catch (err) {
      await FileObject.updateOne({ tenantId, _id: f._id }, { $set: { deletedAt: taken.deletedAt || null, purgedAt: null } }).setOptions({ withDeleted: true });
      if (err.held) {
        result.keptHeld += 1;
        return;
      }
      result.failed += 1;
      logger.error({ err, fileId: sid(f._id) }, 'file clean-up: the bytes of a file could not be deleted');
    }
  };

  for (const f of unclaimed) await remove(f, 'unclaimed');
  for (const f of dropped) await remove(f, 'dropped');

  logger.info({ tenantId: sid(tenantId), ...result }, dryRun ? 'file clean-up (dry run): nothing changed' : 'file clean-up');
  if (!dryRun && (result.unclaimed || result.dropped)) {
    const size = result.bytes >= 1024 * 1024 ? `${Math.round((result.bytes / (1024 * 1024)) * 10) / 10} MB` : `${Math.max(1, Math.round(result.bytes / 1024))} KB`;
    await audit({ tenantId, userName: 'System' }, 'files.cleanup', {
      summary: `Removed ${result.unclaimed} unused upload${result.unclaimed === 1 ? '' : 's'} and ${result.dropped} removed file${result.dropped === 1 ? '' : 's'} (${size} freed)${result.keptHeld ? `; ${result.keptHeld} kept because a record still lists them` : ''}`,
    });
  }
  return result;
}

/** The job the module registers: every six hours for each company; a run with nothing to do costs two small queries. */
export const fileCleanupJob = {
  name: 'files.cleanup',
  everyMs: 6 * 60 * 60 * 1000,
  run: async ({ tenantId, now }) => (env.fileCleanupEnabled ? cleanFiles({ tenantId, now }) : { disabled: true }),
};

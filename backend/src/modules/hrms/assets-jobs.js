import { logger } from '../../utils/logger.js';
import { addDays } from '../hr/calendar.js';
import { ymdIST, sid } from './common.js';
import { tellMany } from './audience.js';
import { Asset } from './assets-models.js';
import { getAssetSettings } from './assets-settings.js';
import { warrantyOf } from './assets-calc.js';
import { niceDay } from './assets-catalog.js';
import { managerIds, displayName } from './assets-common.js';

/**
 * Warranty alerts (docs/HRMS_PLAN.md H6, brief 8.7). For each company, HR (everyone who holds hrms.manage) gets ONE
 * in-app notification per asset per alert window (the windows are the company's setting, 60, 30 and 7 days until it
 * changes them): "the warranty of AST-LAP-001 ends in 24 days".
 *
 * Safe to run as often as the scheduler likes and from two servers at once: before telling anyone, the window is
 * CLAIMED on the asset with one atomic update (`warrantyNotified`), so a window is told once. A changed warranty date
 * starts the windows over (the edit clears the claim), a window already told is never told again, and a tighter
 * window (7 days after 30) is a new notice. The employee holding the asset is never told: they have no asset page.
 * Nothing is sent by email or text; only the in-app notification exists, and the reply says so.
 */

const BATCH = 2000;

export async function runWarrantyAlerts({ tenantId, now = new Date() }) {
  const ctx = { tenantId };
  const t = ymdIST(now);
  const settings = await getAssetSettings(ctx);
  const windows = [...settings.warrantyAlertDays].sort((a, b) => a - b);
  const widest = windows[windows.length - 1];
  const due = await Asset.find({ tenantId, status: { $ne: 'retired' }, warrantyExpiry: { $gte: t, $lte: addDays(t, widest) } })
    .select('assetTag category name brand model warrantyExpiry').limit(BATCH).lean();
  if (!due.length) return { assets: 0, notified: 0 };
  const managers = await managerIds(tenantId);
  if (!managers.length) return { assets: due.length, notified: 0, note: 'Nobody holds hrms.manage, so there is nobody to tell' };

  let notified = 0;
  for (const a of due) {
    const w = warrantyOf(a.warrantyExpiry, t, windows);
    if (!w.window) continue;
    const prev = await Asset.findOneAndUpdate(
      {
        tenantId, _id: a._id, status: { $ne: 'retired' }, warrantyExpiry: a.warrantyExpiry,
        $or: [{ 'warrantyNotified.expiry': { $ne: a.warrantyExpiry } }, { 'warrantyNotified.window': null }, { 'warrantyNotified.window': { $gt: w.window } }],
      },
      { $set: { warrantyNotified: { window: w.window, expiry: a.warrantyExpiry, at: now } } },
      { returnDocument: 'before' },
    );
    if (!prev) continue; // already told for this window (or the asset changed meanwhile)
    const told = await tellMany(tenantId, managers, {
      type: 'hrms.asset.warranty',
      title: `Warranty ending: ${a.assetTag}`,
      body: `${displayName(a)}: the warranty ends on ${niceDay(a.warrantyExpiry)}, in ${w.daysLeft} day${w.daysLeft === 1 ? '' : 's'}`,
      link: `/hrms/assets?asset=${sid(a)}`,
      priority: w.window === windows[0] ? 'important' : undefined,
    });
    if (!told) { // nobody could be told: put the claim back so the next run tries again
      await Asset.updateOne({ tenantId, _id: a._id }, { $set: { warrantyNotified: { window: prev.warrantyNotified?.window ?? null, expiry: prev.warrantyNotified?.expiry ?? null, at: prev.warrantyNotified?.at ?? null } } });
      logger.warn({ asset: a.assetTag }, 'warranty notice reached nobody');
      continue;
    }
    notified += 1;
  }
  return { assets: due.length, notified };
}

/** The job the module registers: hourly, and idempotent (a window is claimed before it is told), so the time of day does not matter. */
export const assetJobs = [{ name: 'hrms.assets', everyMs: 3_600_000, run: runWarrantyAlerts }];

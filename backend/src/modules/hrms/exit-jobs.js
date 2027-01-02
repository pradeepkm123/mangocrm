import { logger } from '../../utils/logger.js';
import { peopleNamed, ymdIST } from './common.js';
import { tellMany } from './audience.js';
import { managerIds } from './assets-common.js';
import { Resignation } from './exit-models.js';
import { recordEvent, sid } from './exit-common.js';

/**
 * Notice tracking alerts (docs/HRMS_PLAN.md H4, brief 5.3). For each company, HR (everyone who holds hrms.manage,
 * except the person who is leaving) gets ONE in-app notification per case per state change:
 *  - "the last working day is today";
 *  - "the last working day has passed and the exit is not closed".
 * The employee whose exit it is, their manager and everyone else are told nothing. Nothing is sent by email or
 * text: only the in-app notification exists.
 *
 * Safe to run as often as the scheduler likes and from two servers at once: before telling anyone, the state is
 * CLAIMED on the case with one atomic update that names the last working day it was told for (`alerts.today`,
 * `alerts.overdue`). A case whose last day moves (a waiver) is told again for the new day. If nobody could be told,
 * the claim is put back so the next run tries again. A case that fails does not stop the others.
 */

const BATCH = 500;

/** One state of one case: claim it, tell HR once, write the history. Returns 1 when HR was told, else 0. */
async function alertOne(tenantId, c, { field, title, body, now }) {
  const prev = await Resignation.findOneAndUpdate(
    { tenantId, _id: c._id, open: true, lastDay: c.lastDay, [`alerts.${field}`]: { $ne: c.lastDay } },
    { $set: { [`alerts.${field}`]: c.lastDay } },
    { returnDocument: 'before' },
  );
  if (!prev) return 0; // told already for this last day (or the case changed meanwhile)
  const managers = (await managerIds(tenantId)).filter((id) => id !== String(c.userId));
  const name = (await peopleNamed(tenantId, [c.userId])).get(String(c.userId))?.name || 'An employee';
  const told = managers.length
    ? await tellMany(tenantId, managers, { type: 'hrms.exit.reminder', title, body: `${c.caseNo}: ${name}${body ? `, ${body}` : ''}`, link: `/hrms/exits?exit=${sid(c)}`, priority: field === 'overdue' ? 'important' : undefined })
    : 0;
  if (!told) {
    await Resignation.updateOne({ tenantId, _id: c._id, [`alerts.${field}`]: c.lastDay }, { $set: { [`alerts.${field}`]: prev.alerts?.[field] ?? null } });
    logger.warn({ caseNo: c.caseNo, field }, 'exit reminder reached nobody');
    return 0;
  }
  await recordEvent({ tenantId, userName: 'System' }, c, 'reminded', {
    summary: field === 'today' ? 'HR was reminded: the last working day is today' : 'HR was reminded: the last working day has passed and the exit is not closed',
    details: { state: field, lastDay: c.lastDay }, at: now,
  });
  return 1;
}

export async function runExitAlerts({ tenantId, now = new Date() }) {
  const t = ymdIST(now);
  const open = { tenantId, open: true };
  const [dueToday, overdue] = await Promise.all([
    Resignation.find({ ...open, lastDay: t, 'alerts.today': { $ne: t } }).select('caseNo userId lastDay sample').limit(BATCH).lean(),
    Resignation.find({ ...open, lastDay: { $lt: t } }).select('caseNo userId lastDay alerts sample').limit(BATCH).lean(),
  ]);
  let notified = 0;
  let failed = 0;
  const run = async (c, spec) => {
    try {
      notified += await alertOne(tenantId, c, { ...spec, now });
    } catch (err) {
      failed += 1;
      logger.error({ err, caseNo: c.caseNo, field: spec.field }, 'exit reminder failed');
    }
  };
  for (const c of dueToday) await run(c, { field: 'today', title: 'Last working day is today', body: '' });
  for (const c of overdue) {
    if (c.alerts?.overdue === c.lastDay) continue; // told for this day already
    await run(c, { field: 'overdue', title: 'Last working day has passed', body: `the last working day was ${c.lastDay} and the exit is not closed` });
  }
  return { today: dueToday.length, overdue: overdue.length, notified, failed };
}

/** The job the module registers: hourly, and idempotent (a state is claimed before it is told), so the time of day does not matter. */
export const exitJobs = [{ name: 'hrms.exit', everyMs: 3_600_000, run: runExitAlerts }];

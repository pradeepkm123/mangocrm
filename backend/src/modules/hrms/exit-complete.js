import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { updateUser } from '../../services/team.service.js';
import { Resignation } from './exit-models.js';
import { OPEN_STATUSES, statusLabel } from './exit-catalog.js';
import { findCase, recordEvent, tellHr, refreshHr, superAdminIds, isSuperAdmin, sid, today } from './exit-common.js';
import { clearanceOfCase } from './exit-clearance.js';
import { readSettlement } from './exit-registry.js';
import { lettersOf } from './exit-tracker.js';
import { peopleNamed } from './common.js';

/**
 * Closing an exit (docs/HRMS_PLAN.md H4, brief 6.4): the last step. It needs an approved resignation whose last
 * working day has come, a complete clearance, both letters released and (when a settlement provider is registered)
 * the settlement paid. Only the Super Admin may close a case before all of that is so, with a reason written down
 * (recorded as forced, with what was gone past). The sign-in is closed through the SAME path as the Team page
 * (updateUser with status disabled): every session is revoked and nothing is deleted, so the person's records, their
 * history and their letters stay. The step is safe to repeat and to race:
 *  - a claim (`closing.claimedAt`, taken over after two minutes) lets one request close a case;
 *  - the case is marked completed by an update that names the claim, so nothing else can slip in between;
 *  - a second call is a 409, and an account that is already closed is not closed again.
 */

const CLAIM_MS = 120_000;

/** What stands between the case and its closing: { key, label }, empty when nothing does. */
export async function completionBlockers(ctx, r, { clearance, settlement, letters } = {}) {
  const missing = [];
  const t = today();
  if (r.lastDay > t) missing.push({ key: 'last_day', label: `The last working day (${r.lastDay}) has not come yet` });
  const c = clearance || await clearanceOfCase(ctx, r, { sync: true });
  for (const item of c.items.filter((i) => i.status === 'pending')) missing.push({ key: item.key, label: `Clearance: ${item.label}` });
  const l = letters || await lettersOf(ctx, r);
  if (!l.released) missing.push({ key: 'letters', label: 'The relieving letter and the experience certificate are not both released' });
  const s = settlement || await readSettlement(ctx, r);
  if (s.registered && !s.paid) missing.push({ key: 'settlement', label: `Full and final settlement: ${s.label}` });
  return missing;
}

export async function complete(ctx, id, { force = false, forceReason } = {}) {
  const r = await findCase(ctx, id);
  if (force && !isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin can close a resignation before everything is done.');
  if (r.status === 'completed') throw ApiError.conflict('This resignation has been completed already.');
  if (r.status !== 'approved') {
    throw ApiError.conflict(OPEN_STATUSES.includes(r.status)
      ? 'The Super Admin must approve the resignation before it can be completed.'
      : `This resignation is ${statusLabel(r.status).toLowerCase()}: it cannot be completed.`);
  }
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: r.userId }).select('status roleId').lean();
  if (!user) throw ApiError.notFound('Employee not found');
  if (String(r.userId) === String(ctx.userId)) throw ApiError.badRequest('You cannot close your own account. Ask another Super Admin.');
  if (user.status === 'active') {
    const admins = await superAdminIds(ctx.tenantId);
    if (admins.includes(String(r.userId)) && admins.length <= 1) throw ApiError.badRequest('The organization needs at least one active Super Admin, so this account cannot be closed.');
  }

  const missing = await completionBlockers(ctx, r);
  const forced = force === true && missing.length > 0;
  if (missing.length && !forced) {
    throw new ApiError(409, 'EXIT_NOT_READY', `This exit cannot be completed yet: ${missing.map((m) => m.label).join('; ')}.`, { missing });
  }
  if (forced && (forceReason || '').trim().length < 5) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Say in writing why this is closed before everything is done', { formErrors: [], fieldErrors: { forceReason: ['Say in writing why this is closed before everything is done'] } });
  }

  // One request closes a case: the claim names the time it was taken, and the last step names the claim.
  const claimedAt = new Date();
  const claimed = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, status: 'approved', open: true, $or: [{ 'closing.claimedAt': null }, { 'closing.claimedAt': { $lt: new Date(claimedAt.getTime() - CLAIM_MS) } }] },
    { $set: { 'closing.claimedAt': claimedAt, 'closing.claimedBy': ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw ApiError.conflict('This resignation is being completed by someone else, or was completed a moment ago.');
  const release = () => Resignation.updateOne({ tenantId: ctx.tenantId, _id: r._id, 'closing.claimedAt': claimedAt }, { $set: { 'closing.claimedAt': null, 'closing.claimedBy': null } }).catch(() => {});

  try {
    // The same path as the Team page: sessions are revoked, the account is kept. Already closed is not closed again.
    if (user.status !== 'disabled') await updateUser(ctx, String(r.userId), { status: 'disabled' });
  } catch (err) {
    await release();
    throw err;
  }

  const set = { status: 'completed', open: false, 'closing.completedBy': ctx.userId, 'closing.completedAt': new Date() };
  if (forced) Object.assign(set, { 'closing.forcedBy': ctx.userId, 'closing.forcedReason': forceReason.trim(), 'closing.bypassed': missing.map((m) => m.key) });
  const done = await Resignation.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, status: 'approved', 'closing.claimedAt': claimedAt },
    { $set: set },
    { returnDocument: 'after' },
  );
  if (!done) {
    await release();
    throw ApiError.conflict('This resignation changed while it was being completed. Open it again: the account is closed already, so completing it again finishes it.');
  }

  const bypassed = forced ? missing.map((m) => m.key) : undefined;
  await recordEvent(ctx, done, forced ? 'forced' : 'completed', {
    summary: forced ? `The exit was closed before everything was done (${missing.length} thing${missing.length === 1 ? '' : 's'} gone past) and the account was closed` : 'The exit was completed and the account was closed',
    details: { bypassed }, changes: { status: { from: 'approved', to: 'completed' }, accountClosed: true, ...(forced ? { forced: true, bypassed } : {}) },
  });
  const name = (await peopleNamed(ctx.tenantId, [done.userId])).get(String(done.userId))?.name || 'An employee';
  await tellHr(ctx, done, { type: 'hrms.exit.completed', title: forced ? 'An exit was closed early' : 'An exit was completed', body: `${done.caseNo}: ${name}`, link: `/hrms/exits?exit=${sid(done)}` }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: done.userId });
  return { case: { id: sid(done), caseNo: done.caseNo, status: done.status }, forced, bypassed: bypassed || [], accountClosed: true, completedAt: done.closing.completedAt };
}

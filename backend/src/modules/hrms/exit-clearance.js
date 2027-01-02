import mongoose from 'mongoose';
import { Lead, Customer, Task, User } from '../../models/index.js';
import { OPEN_LEAD_STAGES } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { HrProfile } from '../hr/models.js';
import { peopleNamed } from './common.js';
import { Asset, AssetAssignment } from './assets-models.js';
import { outstandingForUser, lostForUser, unreturnedOrDamagedForUser, CLEARANCE_GROUPS, RECOVERY_NOTICE } from './assets-api.js';
import { categoryLabel } from './assets-catalog.js';
import { Resignation, ExitClearanceItem, ExitInterview } from './exit-models.js';
import {
  CLEARANCE_ITEMS, ITEM_KEYS, RESOLVED, CLEARANCE_GROUP_LABELS, OPEN_STATUSES, LIMITS, EXIT_KIND, itemOf,
} from './exit-catalog.js';
import { findCase, selfFilter, recordEvent, auditFirst, claimFiles, releaseFiles, fileMeta, sid, refreshHr } from './exit-common.js';
import { assertApprover, getExitSettings } from './exit-settings.js';
import { progressOf } from './exit-calc.js';

/**
 * The exit clearance (docs/HRMS_PLAN.md H4, brief 6.1): ten items per case, each with a responsible approver, a
 * completion date, notes and evidence. HR and the Super Admin mark them, on the word of the approver (employees
 * have no exit page). What an item IS now is COMPUTED when it is read:
 *  - the handover items from what the person still holds in the CRM and the to-do list;
 *  - the four asset items from the asset register (it clears itself when nothing of that group is outstanding or LOST; while
 *    something is outstanding, it cannot be cleared by hand; something lost keeps it pending until HR waives it with a reason,
 *    or the asset is found);
 *  - the exit interview item from the interview.
 * The progress is COUNTED ("3 of 10 completed, 30%"), never typed.
 */

const KIND = EXIT_KIND;
const staleItem = () => ApiError.conflict('Someone changed this item; read it again.');

// =====================================================================================================
// What the person still holds
// =====================================================================================================

/** The open leads, the customers and the open to-dos each person holds: whole company, whatever branch anyone is viewing (a clearance must not depend on who looks). */
export async function holdings(ctx, userIds) {
  const ids = [...new Set(userIds.map(String))].map((i) => new mongoose.Types.ObjectId(i));
  const out = new Map(ids.map((i) => [String(i), { leads: 0, customers: 0, tasks: 0 }]));
  if (!ids.length) return out;
  const t = ctx.tenantId;
  const [leads, customers, tasks] = await Promise.all([
    Lead.aggregate([{ $match: { tenantId: t, assigneeId: { $in: ids }, stage: { $in: OPEN_LEAD_STAGES }, deletedAt: null } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
    Customer.aggregate([{ $match: { tenantId: t, ownerId: { $in: ids }, deletedAt: null } }, { $group: { _id: '$ownerId', n: { $sum: 1 } } }]),
    Task.aggregate([{ $match: { tenantId: t, assigneeId: { $in: ids }, done: false, deletedAt: null } }, { $group: { _id: '$assigneeId', n: { $sum: 1 } } }]),
  ]);
  for (const r of leads) out.get(String(r._id)).leads = r.n;
  for (const r of customers) out.get(String(r._id)).customers = r.n;
  for (const r of tasks) out.get(String(r._id)).tasks = r.n;
  return out;
}

/** The asset categories a person has ever held (now or before, or lost). Read from the register: this is what "never held one" is checked against. */
export async function categoriesEverHeld(ctx, userId) {
  const assignments = await AssetAssignment.find({ tenantId: ctx.tenantId, userId }).select('assetId').lean();
  const [held, lost] = await Promise.all([
    assignments.length ? Asset.find({ tenantId: ctx.tenantId, _id: { $in: assignments.map((a) => a.assetId) } }).select('category').lean() : [],
    Asset.find({ tenantId: ctx.tenantId, lastAssignedTo: userId }).select('category').lean(),
  ]);
  return new Set([...held, ...lost].map((a) => a.category));
}

// =====================================================================================================
// Working out the items
// =====================================================================================================

const blocking = (def, h) => def.counts.reduce((n, k) => n + (h?.[k] || 0), 0);

/**
 * What one item IS now. `stored` is the item's row (or undefined), `facts` what the person holds:
 * { holdings, outstanding, lost, interview }. Returns { status, stale? }.
 */
export function evaluate(def, stored, facts) {
  const was = stored?.status || 'pending';
  if (def.how === 'manual') return { status: was };
  if (def.how === 'handover') {
    if (was === 'waived') return { status: 'waived' };
    return { status: blocking(def, facts.holdings) === 0 ? 'cleared' : 'pending' };
  }
  if (def.how === 'interview') {
    if (was === 'waived') return { status: 'waived' };
    return { status: facts.interview?.status === 'completed' ? 'cleared' : 'pending' };
  }
  // assets: while anything of the group is outstanding it is pending, whatever was marked before.
  const cats = CLEARANCE_GROUPS[def.assetGroup];
  const out = (facts.outstanding || []).filter((a) => cats.includes(a.category));
  if (out.length) return { status: 'pending', stale: was === 'not_applicable' || was === 'waived' };
  // A LOST asset (a loan closed as lost, the asset still missing or retired) is not outstanding, but it was not returned either: the register shows nothing
  // with the person only because it is gone. The item stays pending until HR waives it with a reason (for the assets lost when it was waived: a loss
  // after that is not covered), or the asset is found (then the loan is no longer its last one and the item clears itself).
  const lost = (facts.lost || []).filter((a) => cats.includes(a.category));
  if (lost.length) {
    const covered = new Set((stored?.waivedAssets || []).map(String));
    const waived = was === 'waived' && lost.every((a) => covered.has(a.id));
    return { status: waived ? 'waived' : 'pending', stale: was === 'not_applicable' || (was === 'waived' && !waived) };
  }
  return { status: was === 'not_applicable' ? 'not_applicable' : 'cleared' };
}

/** Everything `evaluate` reads, for several cases at once (a list reads a page of them). */
async function factsFor(ctx, cases) {
  const userIds = [...new Set(cases.map((c) => String(c.userId)))];
  const [held, interviews, outs, losses] = await Promise.all([
    holdings(ctx, userIds),
    ExitInterview.find({ tenantId: ctx.tenantId, resignationId: { $in: cases.map((c) => c._id) } }).select('resignationId status').lean(),
    Promise.all(userIds.map(async (u) => [u, await outstandingForUser(ctx, u)])),
    Promise.all(userIds.map(async (u) => [u, await lostForUser(ctx, u)])),
  ]);
  const iv = new Map(interviews.map((i) => [String(i.resignationId), i]));
  const out = new Map(outs);
  const lost = new Map(losses);
  return (c) => ({ holdings: held.get(String(c.userId)), outstanding: out.get(String(c.userId)) || [], lost: lost.get(String(c.userId)) || [], interview: iv.get(String(c._id)) || null });
}

/** The company's default approver of an item, except when that is the person who is leaving (nobody answers for their own clearance). */
const defaultApprover = (settings, key, r) => (settings.approvers[key] && settings.approvers[key] !== String(r.userId) ? settings.approvers[key] : null);

/** The ten rows of a case as stored; a missing row is made (a case always has all ten, whatever happened when it was made). */
export async function ensureItems(ctx, r, found) {
  const have = new Set(found.map((i) => i.key));
  if (ITEM_KEYS.every((k) => have.has(k))) return found;
  const settings = await getExitSettings(ctx);
  const made = [];
  for (const key of ITEM_KEYS.filter((k) => !have.has(k))) {
    await ExitClearanceItem.updateOne(
      { tenantId: ctx.tenantId, resignationId: r._id, key },
      { $setOnInsert: { approverUserId: defaultApprover(settings, key, r), status: 'pending', sample: Boolean(r.sample) } },
      { upsert: true },
    ).catch((err) => { if (err?.code !== 11000) throw err; }); // two reads at once: the other made it
  }
  made.push(...await ExitClearanceItem.find({ tenantId: ctx.tenantId, resignationId: r._id }).lean());
  return made;
}

/** Makes the ten items of a new case, with the company's default approvers. */
export async function createItems(ctx, r) {
  const settings = await getExitSettings(ctx);
  await ExitClearanceItem.insertMany(CLEARANCE_ITEMS.map((i) => ({
    tenantId: ctx.tenantId, resignationId: r._id, key: i.key, approverUserId: defaultApprover(settings, i.key, r), status: 'pending', sample: Boolean(r.sample),
  })));
}

/**
 * The clearance of each case: the ten rows and the counted progress. `detail` adds what a case page needs (the
 * assets held, what was not returned, the evidence files); `sync` writes down the day the system first saw a
 * computed item clear (or takes that day back when it is pending again).
 * @returns {Promise<Map<string, {items: object[], progress: object}>>} by case id
 */
export async function clearanceFor(ctx, cases, { detail = false, sync = false } = {}) {
  const result = new Map();
  if (!cases.length) return result;
  const [allItems, facts] = await Promise.all([
    ExitClearanceItem.find({ tenantId: ctx.tenantId, resignationId: { $in: cases.map((c) => c._id) } }).lean(),
    factsFor(ctx, cases),
  ]);
  const byCase = new Map(cases.map((c) => [String(c._id), []]));
  for (const i of allItems) byCase.get(String(i.resignationId))?.push(i);
  const people = await peopleNamed(ctx.tenantId, allItems.flatMap((i) => [i.approverUserId, i.completedBy]));
  for (const c of cases) {
    let stored = byCase.get(String(c._id));
    if (detail && stored.length < ITEM_KEYS.length) stored = await ensureItems(ctx, c, stored);
    const f = facts(c);
    const extra = detail ? await detailFacts(ctx, c) : null;
    const rows = [];
    for (const def of CLEARANCE_ITEMS) {
      const s = stored.find((i) => i.key === def.key);
      const e = evaluate(def, s, f);
      const row = {
        key: def.key, label: def.label, group: def.group, groupLabel: CLEARANCE_GROUP_LABELS[def.group], how: def.how, rule: def.rule,
        status: e.status, storedStatus: s?.status || 'pending', auto: Boolean(s?.auto) && e.status === 'cleared',
        approver: s?.approverUserId ? people.get(String(s.approverUserId)) || { id: String(s.approverUserId), name: 'Former employee', title: null } : null,
        reason: s?.status === 'waived' || s?.status === 'not_applicable' ? s.reason || null : null,
        notes: s?.notes || null,
        completedAt: e.status === 'pending' ? null : s?.completedAt || null,
        completedBy: s?.completedBy && !s.auto ? people.get(String(s.completedBy)) || null : null,
        evidenceCount: s?.evidenceFileIds?.length || 0,
        version: s?.rev || 0, // sent back with a save: a save over someone else's newer change is refused (setItem)
        allowed: def.allowed,
      };
      if (e.stale) row.stale = true;
      if (def.how === 'handover') row.counts = Object.fromEntries(def.counts.map((k) => [k, f.holdings?.[k] || 0]));
      if (def.how === 'assets') {
        const cats = CLEARANCE_GROUPS[def.assetGroup];
        row.outstanding = (f.outstanding || []).filter((a) => cats.includes(a.category));
        // What was LOST of this group (information: never a recovery amount). While it is listed and the item is pending, HR waives the item with a reason or the asset is found.
        row.lost = (f.lost || []).filter((a) => cats.includes(a.category)).map((a) => ({ id: a.id, assignmentId: a.assignmentId, tag: a.tag, name: a.name, categoryLabel: a.categoryLabel, note: a.note }));
        row.waivable = row.lost.length > 0 && row.outstanding.length === 0;
        if (detail) {
          row.concerns = extra.concerns.filter((a) => cats.includes(a.category));
          row.neverHeld = !cats.some((k) => extra.everHeld.has(k));
        }
      }
      if (def.how === 'interview') row.interview = f.interview ? { status: f.interview.status } : null;
      if (detail) row.evidence = await fileMeta(ctx, s?.evidenceFileIds);
      rows.push(row);
      if (sync && s) await syncOne(ctx, s, e, row);
    }
    const done = rows.filter((x) => RESOLVED.includes(x.status)).length;
    result.set(String(c._id), {
      items: rows,
      progress: { ...progressOf(done, rows.length), cleared: rows.filter((x) => x.status === 'cleared').length, waived: rows.filter((x) => x.status === 'waived').length, notApplicable: rows.filter((x) => x.status === 'not_applicable').length, pending: rows.filter((x) => x.status === 'pending').length },
    });
  }
  return result;
}

/** What only the case page reads: what the person did not return (information, never a recovery) and what categories they ever held. */
async function detailFacts(ctx, c) {
  const [concerns, everHeld] = await Promise.all([unreturnedOrDamagedForUser(ctx, c.userId), categoriesEverHeld(ctx, c.userId)]);
  return { concerns, everHeld };
}

/** A computed item that clears gets the day it was first seen clear; one that is pending again loses it. Best effort: the answer is worked out from the data either way. */
async function syncOne(ctx, s, e, row) {
  try {
    if (e.status === 'cleared' && s.status === 'pending' && !s.auto) {
      const now = new Date();
      const res = await ExitClearanceItem.updateOne({ tenantId: ctx.tenantId, _id: s._id, status: 'pending', auto: { $ne: true } }, { $set: { auto: true, completedAt: now, completedBy: null } });
      if (res.modifiedCount) { row.completedAt = now; row.auto = true; }
    } else if (e.status === 'pending' && s.status === 'pending' && s.auto) {
      await ExitClearanceItem.updateOne({ tenantId: ctx.tenantId, _id: s._id, status: 'pending', auto: true }, { $set: { auto: false, completedAt: null } });
    }
  } catch { /* the next read tries again */ }
}

/** The clearance of one case (the case page, the letters and the completion read it). */
export async function clearanceOfCase(ctx, r, opts = {}) {
  return (await clearanceFor(ctx, [r], opts)).get(String(r._id));
}

// =====================================================================================================
// Marking an item
// =====================================================================================================

/**
 * HR (or the Super Admin) marks one item, on the word of its responsible approver. The rules:
 *  - a computed item cannot be "cleared" by hand: it clears itself when its data says so (409);
 *  - an asset item cannot be changed to "not applicable" unless the register shows the person never held an asset
 *    of the group (409 naming what they held), and while anything is outstanding it stays pending;
 *  - an asset item can be WAIVED (with a reason) only for something LOST: nothing outstanding, and at least one asset of the
 *    group lost (409 otherwise). The waiver covers the assets lost at that moment, not one lost later;
 *  - waived and not applicable need a reason (validated in the request shape);
 *  - the change is one atomic update on the status that was read, so two people marking at once do not both win.
 */
export async function setItem(ctx, id, key, input) {
  const r = await findCase(ctx, id);
  const def = itemOf(key);
  if (!def) throw ApiError.notFound('Clearance item not found');
  if (!OPEN_STATUSES.includes(r.status)) throw ApiError.conflict(`This resignation is ${r.status}: its clearance can no longer be changed.`);
  const items = await ensureItems(ctx, r, await ExitClearanceItem.find({ tenantId: ctx.tenantId, resignationId: r._id }).lean());
  const item = items.find((i) => i.key === key);
  const facts = (await factsFor(ctx, [r]))(r);
  const now = evaluate(def, item, facts);

  const want = input.status;
  if (want !== undefined && want !== item.status) {
    if (!def.allowed.includes(want)) {
      if (want === 'cleared') throw ApiError.conflict(`"${def.label}" clears itself: ${def.rule}`);
      throw ApiError.conflict(`"${def.label}" cannot be set to ${want.replace('_', ' ')}. ${def.rule}`);
    }
    if (def.how === 'assets' && want === 'not_applicable') {
      const cats = CLEARANCE_GROUPS[def.assetGroup];
      const everHeld = await categoriesEverHeld(ctx, r.userId);
      const held = cats.filter((k) => everHeld.has(k));
      if (held.length) throw ApiError.conflict(`The asset register shows this person held these: ${held.map((k) => categoryLabel(k).toLowerCase()).join(', ')}. So this item is not "not applicable": it clears itself once the asset is back.`);
    }
  }
  // Waiving an asset item is for something LOST only (again when a second loss came after the first waiver: the waiver covers what was lost when it was made).
  const lostNow = def.how === 'assets' ? facts.lost.filter((a) => CLEARANCE_GROUPS[def.assetGroup].includes(a.category)) : [];
  if (def.how === 'assets' && want === 'waived') {
    const holding = facts.outstanding.filter((a) => CLEARANCE_GROUPS[def.assetGroup].includes(a.category));
    if (holding.length) throw ApiError.conflict(`The person still holds ${holding.map((a) => a.tag).join(', ')}: this item clears itself once it is back. A waiver is only for something that was lost.`);
    if (!lostNow.length) throw ApiError.conflict(`Nothing of this kind was lost, so there is nothing to waive: this item clears itself when the register shows nothing with the person (or mark it not applicable if they never held one).`);
  }
  if (input.approverUserId) {
    if (String(input.approverUserId) === String(r.userId)) throw ApiError.badRequest('The person who is leaving cannot be the responsible approver of their own clearance');
    await assertApprover(ctx, input.approverUserId);
  }

  const set = {};
  const unset = {};
  const changes = {};
  if (want !== undefined && want !== item.status) {
    set.status = want;
    changes.status = { from: item.status, to: want };
    if (want === 'pending') { set.completedAt = null; set.completedBy = null; set.auto = false; set.waivedAssets = []; unset.reason = 1; } else {
      set.completedAt = new Date(); set.completedBy = ctx.userId; set.auto = false;
      if (want === 'waived' || want === 'not_applicable') set.reason = input.reason; else unset.reason = 1;
    }
  } else if (want !== undefined && ['waived', 'not_applicable'].includes(want) && input.reason && input.reason !== item.reason) {
    set.reason = input.reason; // the reason of a waiver can be corrected
    changes.reason = 'changed';
  }
  if (def.how === 'assets' && want === 'waived') {
    const covered = new Set((item.waivedAssets || []).map(String));
    if (item.status !== 'waived' || lostNow.some((a) => !covered.has(a.id))) {
      set.waivedAssets = lostNow.map((a) => a.id); // the waiver covers what was lost now
      changes.lost = { covered: lostNow.length };
    }
  }
  if (input.notes !== undefined && (input.notes || '') !== (item.notes || '')) { if (input.notes) set.notes = input.notes; else unset.notes = 1; changes.notes = 'changed'; }
  if (input.approverUserId !== undefined && String(input.approverUserId || '') !== String(item.approverUserId || '')) {
    if (input.approverUserId) set.approverUserId = input.approverUserId; else unset.approverUserId = 1;
    changes.approver = { from: item.approverUserId ? String(item.approverUserId) : null, to: input.approverUserId || null };
  }
  const evidence = input.evidenceFileIds || [];
  if (!Object.keys(set).length && !Object.keys(unset).length && !evidence.length) {
    // Nothing changes, so nothing is written; but the row is given back, which is a look like any other.
    await auditFirst(ctx, 'hrms.exit.view', { entityId: r._id, summary: `Clearance of ${r.caseNo} was opened` });
    return itemResult(ctx, r, key);
  }
  // A page that sends the version it read is refused when someone else has changed the item since: its notes, reason or status are older than theirs. (A caller that
  // sends none is not held back, and neither is a save that changes nothing, which was answered above.)
  if (input.version !== undefined && input.version !== (item.rev || 0)) throw staleItem();
  const ref = { kind: KIND, id: r._id };
  let claimed = [];
  if (evidence.length) {
    if ((item.evidenceFileIds?.length || 0) + new Set(evidence.map(String)).size > LIMITS.evidenceFiles) throw ApiError.badRequest(`Up to ${LIMITS.evidenceFiles} files of evidence for one item`);
    claimed = await claimFiles(ctx, evidence, ref, { max: LIMITS.evidenceFiles });
  }
  const filter = {
    tenantId: ctx.tenantId, _id: item._id, status: item.status,
    // Nobody changed it between the read above and this write (a row made before the version existed has none: that is 0).
    ...(input.version !== undefined ? { rev: input.version === 0 ? { $in: [0, null] } : input.version } : {}),
    // The case is still open, and there is room for the evidence (index n exists only when the list is longer than n).
    ...(claimed.length ? { [`evidenceFileIds.${LIMITS.evidenceFiles - claimed.length}`]: { $exists: false } } : {}),
  };
  const update = { ...(Object.keys(set).length || claimed.length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}), ...(claimed.length ? { $push: { evidenceFileIds: { $each: claimed } } } : {}), $inc: { rev: 1 } };
  const res = await ExitClearanceItem.findOneAndUpdate(filter, update, { returnDocument: 'after' });
  const stillOpen = res ? await Resignation.exists({ tenantId: ctx.tenantId, _id: r._id, open: true }) : null;
  if (!res || !stillOpen) {
    await releaseFiles(ctx, claimed, ref);
    if (res && !stillOpen) await ExitClearanceItem.updateOne({ tenantId: ctx.tenantId, _id: item._id }, { $pull: { evidenceFileIds: { $in: claimed } } }).catch(() => {});
    throw !res && input.version !== undefined ? staleItem() : ApiError.conflict('This item was changed by someone else a moment ago (or the resignation was closed). Open it again and retry.');
  }
  if (claimed.length) changes.evidence = { added: claimed.length };
  await recordEvent(ctx, r, 'clearance_updated', {
    summary: `Clearance "${def.label}": ${changes.status ? `${changes.status.from} to ${changes.status.to}` : 'details changed'}`,
    details: { key, ...changes }, changes: { key, ...changes },
  });
  await refreshHr(ctx, { leaver: r.userId });
  return { ...(await itemResult(ctx, r, key)), changed: true, evaluatedBefore: now.status };
}

/** One row of the case's clearance, as the page shows it, with the counted progress. */
async function itemResult(ctx, r, key) {
  const c = await clearanceOfCase(ctx, r, { detail: true, sync: true });
  return { case: { id: sid(r), caseNo: r.caseNo }, item: c.items.find((i) => i.key === key), progress: c.progress, recoveryNotice: RECOVERY_NOTICE };
}

// =====================================================================================================
// The clearance list across cases (the H7 report reads it)
// =====================================================================================================

/**
 * Pending clearance across the open cases, one row per case and item that is still pending. Filters: the item,
 * the responsible approver, a search word (name, case number, employee code), a branch. Counts per item come with
 * it. The cases the caller is the subject of are not in it.
 */
export async function pendingList(ctx, { key, approverId, q, branchId, page, limit }) {
  const caseFilter = { tenantId: ctx.tenantId, open: true, ...selfFilter(ctx) };
  const narrowed = await narrowByPerson(ctx, { q, branchId });
  if (narrowed) caseFilter.$and = [narrowed];
  const cases = await Resignation.find(caseFilter).sort({ lastDay: 1, _id: 1 }).limit(LIMITS.clearanceCases).lean();
  const clearance = await clearanceFor(ctx, cases, { detail: false });
  const people = await peopleNamed(ctx.tenantId, cases.map((c) => c.userId));
  const profiles = await HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: cases.map((c) => c.userId) } }).select('userId employeeCode').lean();
  const codes = new Map(profiles.map((p) => [String(p.userId), p.employeeCode || null]));
  const rows = [];
  const perItem = Object.fromEntries(ITEM_KEYS.map((k) => [k, 0]));
  for (const c of cases) {
    for (const item of clearance.get(String(c._id)).items) {
      if (item.status !== 'pending') continue;
      perItem[item.key] += 1;
      if (key && item.key !== key) continue;
      if (approverId && String(item.approver?.id || '') !== approverId) continue;
      const p = people.get(String(c.userId));
      rows.push({
        caseId: sid(c), caseNo: c.caseNo, status: c.status, lastWorkingDay: c.lastDay,
        employee: p ? { id: p.id, name: p.name, title: p.title, employeeCode: codes.get(p.id) || null } : null,
        key: item.key, label: item.label, group: item.group, how: item.how, approver: item.approver,
        ...(item.counts ? { counts: item.counts } : {}), ...(item.outstanding ? { outstanding: item.outstanding.length } : {}),
      });
    }
  }
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  return {
    data: {
      items: rows.slice(paging.skip, paging.skip + paging.limit),
      counts: { cases: cases.length, pending: Object.values(perItem).reduce((a, b) => a + b, 0), byItem: perItem },
      keys: CLEARANCE_ITEMS.map((i) => ({ key: i.key, label: i.label, group: i.group })),
      capped: cases.length >= LIMITS.clearanceCases,
    },
    meta: pageMeta(rows.length, paging),
  };
}

/** A filter on the cases for a search word (name, case number, employee code) and a branch: `{ userId: { $in } }` or `$or`, or null when nothing narrows. */
export async function narrowByPerson(ctx, { q, branchId } = {}) {
  const and = [];
  if (branchId) {
    const ids = await User.distinct('_id', { tenantId: ctx.tenantId, tradePartnerId: null, branchId });
    and.push({ userId: { $in: ids } });
  }
  if (q) {
    const rx = { $regex: escapeRegex(q.trim()), $options: 'i' };
    const byName = await User.distinct('_id', { tenantId: ctx.tenantId, tradePartnerId: null, name: rx });
    const byCode = await HrProfile.distinct('userId', { tenantId: ctx.tenantId, employeeCode: rx });
    and.push({ $or: [{ caseNo: rx }, { userId: { $in: [...byName, ...byCode] } }] });
  }
  return and.length ? (and.length === 1 ? and[0] : { $and: and }) : null;
}


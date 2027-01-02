import crypto from 'node:crypto';
import { User } from '../../models/index.js';
import { contextForUser } from '../../middleware/auth.js';
import { notify } from '../../services/notification.service.js';
import { judge } from '../../services/notification-guard.js';
import { partnerPageNeeds } from '../../services/notification-rules.js';
import { audit } from '../../services/audit.service.js';
import { localDate } from '../../services/helpers.js';
import { tenantStore } from '../../utils/tenantContext.js';
import { logger } from '../../utils/logger.js';
import { levelFor, mangoSettings } from '../assist/mango.js';
import { logAction } from '../assist/governance.js';
import { fileRequest } from '../assist/approvals.js';
import { skillById } from '../assist/skills.js';
import { settingsOf } from './catalog.js';
import { WorkflowRun } from './models.js';

/**
 * Runs one rule for one company: finds what it is about, then for each finding (once, by its key)
 * tells the people concerned and, for a rule that acts, does its action through a Mango skill.
 *
 *  - Nothing runs while Mango is paused, or while the rule's agent is at level 0.
 *  - The rule reads and acts as the person who switched it on (their permissions and branch), never
 *    more. If they can no longer do so, the rule stops and says why (Mango → Rules).
 *  - The action is done on its own only when the company allows level 5 for it (Settings → Mango
 *    AI); otherwise all of the run's items wait as one proposal in the approval queue.
 *  - A failed finding is tried again (the event's retry, or the next check), up to 3 times; the
 *    people already told are not told again.
 */

const MAX_FINDINGS = 25;
const TRIES = 3;
const STALE_MS = 10 * 60_000;

/** Runs `fn` as that person would see it: their branch when they are held to one, else all branches. */
export const asPerson = (ctx, fn) => tenantStore.run({
  tenantId: ctx.tenantId,
  branchId: ctx.branchLocked ? ctx.homeBranchId : null,
  createBranchId: ctx.homeBranchId,
  branchLocked: Boolean(ctx.branchLocked),
}, fn);

/** People of the company who pass `test` (their own permissions), worked out once per run. */
function peopleOf(tenantId) {
  let all;
  const load = async () => {
    if (!all) {
      const users = await User.find({ tenantId, status: 'active' }).limit(500);
      all = [];
      for (const u of users) {
        try {
          all.push(await contextForUser(u));
        } catch {
          // an account that cannot sign in is not told
        }
      }
    }
    return all;
  };
  const people = async (test) => (await load()).filter((c) => test(c)).map((c) => String(c.userId));
  // Someone held to one branch hears only about records of that branch (or of no branch).
  people.mayHear = async (userId, branchId) => {
    const c = (await load()).find((x) => String(x.userId) === String(userId));
    if (!c) return false;
    return !branchId || !c.branchLocked || !c.homeBranchId || String(c.homeBranchId) === String(branchId);
  };
  return people;
}

/** The person who switched the rule on, as a context; null when they can no longer use it. */
async function ownerOf(tenantId, wf) {
  if (!wf.ownerId) return null;
  const u = await User.findOne({ tenantId, _id: wf.ownerId });
  try {
    return u ? await contextForUser(u) : null;
  } catch {
    return null;
  }
}

/** The finding's run, claimed for this pass; null when it was handled already (or is being handled). */
async function claim(tenantId, rule, f, eventId) {
  const base = { title: String(f.title).slice(0, 200), reason: f.reason ? String(f.reason).slice(0, 600) : undefined, records: (f.records || []).slice(0, 20) };
  try {
    return await WorkflowRun.create({ tenantId, rule: rule.key, key: f.key, status: 'running', attempts: 1, eventId, ...base });
  } catch (err) {
    if (err?.code !== 11000) throw err;
  }
  return WorkflowRun.findOneAndUpdate(
    { tenantId, key: f.key, attempts: { $lt: TRIES }, $or: [{ status: 'failed' }, { status: 'running', updatedAt: { $lte: new Date(Date.now() - STALE_MS) } }] },
    { $set: { status: 'running', ...base }, $inc: { attempts: 1 }, $unset: { error: 1 } },
    { returnDocument: 'after' },
  );
}

const short = (s, n) => String(s || '').slice(0, n);

/**
 * Of these people, the ones who may read what a finding is about, right now (services/notification-guard.js): active, holding the
 * permission its subject needs (`reads` of the finding, else of the rule: `need` is what the person who switched the rule on
 * must see, not what a reader must), and covering whose record it is (`ownerId`). The title and reason name the record, so a
 * person who could not open it is not told them.
 */
async function whoMayRead(tenantId, rule, f, ids) {
  if (!ids.length) return new Set();
  const decided = await judge(tenantId, ids, { type: 'mango.rule', link: f.link || rule.link, needs: f.reads ?? rule.reads, ownerId: f.ownerId });
  return new Set([...decided].filter(([, d]) => d.ok).map(([u]) => u));
}

const reasonOf = (rule, list) => `Rule “${rule.label}”: ${list.map((f) => f.title).slice(0, 3).join('; ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;

/** Does the rule's action for the claimed findings: on its own at level 5, else one proposal. */
async function act(rule, wf, st, owner, claimed) {
  const skill = rule.acts && wf.act !== false ? skillById(rule.acts) : null;
  const withAct = claimed.filter((c) => c.f.act);
  if (!skill || !withAct.length) return { mode: null };
  if (!skill.allowed(owner)) return { mode: null, error: `${owner.userName} may not do this action (${skill.id}); the people concerned were told instead.` };
  const args = skill.args.parse(rule.argsFor ? rule.argsFor(withAct.map((c) => c.f.act)) : { items: withAct.map((c) => c.f.act) });
  const reason = reasonOf(rule, withAct.map((c) => c.f));
  const records = withAct.flatMap((c) => c.f.records || []).slice(0, 20);
  const started = Date.now();
  if (levelFor(st, skill) >= 5) {
    const out = await asPerson(owner, () => skill.act(owner, args, 'en'));
    if (out.audit) await audit(owner, `mango.${skill.id}`, { ...out.audit, summary: `${out.audit.summary} (rule “${rule.label}”)` });
    await logAction(owner, { actor: 'rule', agent: skill.agent, skill: skill.id, level: skill.level, kind: 'action', title: out.title, reason, records, ms: Date.now() - started });
    return { mode: 'done', taskIds: out.taskIds || [], items: withAct };
  }
  const p = await asPerson(owner, () => skill.propose(owner, args, 'en'));
  if (!p.proposal) return { mode: null, error: short(p.say || 'Nothing left to do', 300) };
  const key = `rule:${rule.key}:${crypto.createHash('sha256').update(withAct.map((c) => c.f.key).sort().join('\n')).digest('hex').slice(0, 32)}`;
  const { request } = await fileRequest(owner, { skill, args: skill.args.parse(p.proposal.args), proposal: { ...p, records }, reason, source: 'rule', key, ruleId: wf._id });
  return { mode: 'proposed', approvalId: request?._id || null, items: withAct };
}

/**
 * Runs `rule` for the company. `event`: the event that set it off (else the regular check).
 * Returns what happened: { found, done, proposed, told, failed, skipped? }.
 */
export async function runRule(rule, wf, { tenantId, event = null, now = new Date() }) {
  const result = { found: 0, done: 0, proposed: 0, told: 0, failed: 0 };
  const st = await mangoSettings({ tenantId });
  if (st.paused) return { ...result, skipped: 'paused' };
  if (levelFor(st, { agent: rule.agent }) < 1) return { ...result, skipped: 'level' };
  const owner = await ownerOf(tenantId, wf);
  const today = localDate('Asia/Kolkata', now);
  if (!owner || !rule.need(owner)) {
    // Recorded once a day, so Mango → Rules shows why the rule does nothing.
    try {
      await WorkflowRun.create({ tenantId, rule: rule.key, key: `owner:${rule.key}:${today}`, status: 'failed', attempts: TRIES, title: `${rule.label}: stopped`, error: 'The person who switched this rule on can no longer use it. Switch it off and on again.' });
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
    return { ...result, skipped: 'owner' };
  }
  const people = peopleOf(tenantId);
  const s = settingsOf(rule, wf.settings);
  const findings = (await asPerson(owner, () => rule.find(owner, s, { event, now, today, people }))).slice(0, MAX_FINDINGS);
  result.found = findings.length;
  const claimed = [];
  for (const f of findings) {
    const run = await claim(tenantId, rule, f, event?.eventId);
    if (run) claimed.push({ f, run });
  }
  if (!claimed.length) return result;

  let a;
  try {
    a = await act(rule, wf, st, owner, claimed);
  } catch (err) {
    a = { mode: 'failed', error: short(err?.message || 'failed', 300) };
    logger.error({ err, rule: rule.key, tenantId: String(tenantId) }, 'rule action failed');
    await logAction(owner, { actor: 'rule', agent: rule.agent, skill: rule.acts, kind: 'failed', title: `${rule.label}: could not act`, reason: reasonOf(rule, claimed.map((c) => c.f)), error: a.error });
  }
  const acted = new Set((a.items || []).map((c) => c.f.key));

  // Tell people: one notification per person for this run.
  const byUser = new Map();
  for (const { f, run } of claimed) {
    let to = [...new Set((f.tell || []).filter(Boolean).map(String))];
    if (a.mode === 'done' && acted.has(f.key)) to = f.quietIfDone ? [] : to.filter((u) => u !== String(f.act?.userId));
    const already = new Set((run.notified || []).map(String));
    const fresh = to.filter((u) => !already.has(u));
    const readers = await whoMayRead(tenantId, rule, f, fresh);
    for (const u of fresh) {
      if (!readers.has(u) || !(await people.mayHear(u, f.branchId))) continue;
      if (!byUser.has(u)) byUser.set(u, []);
      byUser.get(u).push(f);
    }
  }
  const toldBy = new Map(); // finding key → people told
  const toldStaff = new Set(); // the people who really got a notice (a refused or unsaved one tells nobody, and is not recorded as told)
  for (const [u, list] of byUser) {
    try {
      const sent = await notify(tenantId, u, list.length === 1
        ? { type: 'mango.rule', title: short(list[0].title, 200), body: short(list[0].reason, 600), link: list[0].link || rule.link }
        : { type: 'mango.rule', title: `${rule.label}: ${list.length} to look at`, body: short(list.map((f) => f.title).slice(0, 4).join(' · ') + (list.length > 4 ? ` · and ${list.length - 4} more` : ''), 600), link: rule.link });
      if (!sent) continue;
      toldStaff.add(u);
      for (const f of list) toldBy.set(f.key, [...(toldBy.get(f.key) || []), u]);
    } catch (err) {
      logger.error({ err, rule: rule.key }, 'rule notification failed');
    }
  }
  // Partners' portal logins (distributors and dealers): their own wording and portal link, never the
  // staff text, and only the logins the rule named for that finding. One notice per login per run.
  const byLogin = new Map();
  for (const { f, run } of claimed) {
    const already = new Set((run.notified || []).map(String));
    for (const m of [].concat(f.portal || [])) {
      for (const u of new Set((m.tell || []).filter(Boolean).map(String))) {
        if (already.has(u) || byUser.has(u)) continue;
        if (!byLogin.has(u)) byLogin.set(u, []);
        byLogin.get(u).push({ f, m });
      }
    }
  }
  const toldLogins = new Set();
  for (const [u, list] of byLogin) {
    try {
      const one = list.length === 1;
      const link = (one && list[0].m.link) || rule.portalLink || '/portal';
      // The text (amounts, stock, claims) is only for a login whose role in its partner may open the page the link names.
      const sent = await notify(tenantId, u, one
        ? { type: 'portal.rule', title: short(list[0].m.title, 200), body: short(list[0].m.body, 600), link, partnerNeeds: partnerPageNeeds(link) || undefined }
        : { type: 'portal.rule', title: `${rule.portalLabel || rule.label}: ${list.length} to look at`, body: short(list.map((x) => x.m.title).slice(0, 4).join(' · ') + (list.length > 4 ? ` · and ${list.length - 4} more` : ''), 600), link, partnerNeeds: partnerPageNeeds(link) || undefined });
      if (!sent) continue;
      toldLogins.add(u);
      for (const { f } of list) toldBy.set(f.key, [...(toldBy.get(f.key) || []), u]);
    } catch (err) {
      logger.error({ err, rule: rule.key }, 'rule portal notification failed');
    }
  }
  const toldCount = toldStaff.size + toldLogins.size;
  if (toldBy.size) {
    await logAction(owner, { actor: 'rule', agent: rule.agent, skill: `rule.${rule.key}`, kind: 'told', title: `${rule.label}: told ${toldCount === 1 ? '1 person' : `${toldCount} people`}${toldLogins.size ? ` (${toldLogins.size} at partners)` : ''}`, reason: reasonOf(rule, claimed.map((c) => c.f).filter((f) => toldBy.has(f.key))), records: claimed.flatMap((c) => c.f.records || []).slice(0, 20) });
  }

  for (const { f, run } of claimed) {
    const mine = acted.has(f.key);
    const told = toldBy.get(f.key) || [];
    let status = 'skipped';
    let error = null;
    if (mine && a.mode === 'done') status = 'done';
    else if (mine && a.mode === 'proposed') status = 'proposed';
    else if (f.act && a.mode === 'failed') { status = 'failed'; error = a.error; }
    else if (told.length || (run.notified || []).length) status = 'told';
    if (!mine && f.act && a.error && status !== 'failed') error = a.error;
    if (status !== 'skipped') result[status]++;
    // The skill's ids are in the order of its items (one item per finding, or all for a rule that sends one).
    const at = (a.items || []).findIndex((c) => c.f.key === f.key);
    const taskIds = mine && a.mode === 'done' ? (rule.argsFor ? a.taskIds || [] : [a.taskIds?.[at]]).filter(Boolean) : [];
    await WorkflowRun.updateOne({ tenantId, _id: run._id }, {
      $set: { status, ...(error ? { error: short(error, 300) } : {}), ...(mine && a.approvalId ? { approvalId: a.approvalId } : {}), ...(taskIds.length ? { taskIds } : {}) },
      ...(told.length ? { $addToSet: { notified: { $each: told } } } : {}),
    });
  }
  return result;
}

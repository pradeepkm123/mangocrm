import crypto from 'node:crypto';
import { z } from 'zod';
import { User } from '../../models/index.js';
import { can, contextForUser } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { notify, notifyMany, recipientsWithPerm } from '../../services/notification.service.js';
import { emitToAdmins } from '../../realtime/socket.js';
import { ApprovalRequest } from './models.js';
import { levelFor, mangoSettings, stepUpValid } from './mango.js';
import { logAction, markRecords, recordsOf } from './governance.js';
import { skillById } from './skills.js';

/**
 * Mango's approval queue. An action waits here when Mango may not do it by itself:
 *
 *  - a person asks for an action their company has set Mango below (Settings → Mango AI), which they
 *    may still do on its page: "Ask for approval";
 *  - an agent or a rule proposes an action on its own (`source` agent or rule).
 *
 * Who approves: people who manage settings and may do that action themselves, never the person who
 * asked. Money and credit (level 4) also need the approver's password again. Approving runs exactly
 * the stored arguments, once, as the approver (their permissions and record scope), through the same
 * skill and service as in chat. Requests expire after 3 days. Paused, nothing is approved.
 */

const DAYS = 3;
const ID = /^[a-f0-9]{24}$/i;
const hashOf = (skill, args) => crypto.createHash('sha256').update(`${skill}\n${JSON.stringify(sortKeys(args))}`).digest('hex');
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

/**
 * People who could approve `skill` (settings managers who may do it themselves), but not `except`. Every such person, however many
 * people the company has: the holders of settings.manage are found first (services/notification-guard.js), then each one's own
 * permissions for the action are read.
 */
export async function approversFor(tenantId, skill, except) {
  const managers = await recipientsWithPerm(tenantId, 'settings.manage', { exclude: except ? [except] : [], limit: 0 });
  if (!managers.length) return [];
  const users = await User.find({ tenantId, status: 'active', _id: { $in: managers.map((m) => m._id) } });
  const out = [];
  for (const u of users) {
    try {
      const c = await contextForUser(u);
      if (can(c, 'settings.manage') && skill.allowed(c)) out.push(u);
    } catch {
      // an account that cannot sign in cannot approve
    }
  }
  return out;
}

/**
 * The answer to the person who asked, only while they may still do this action themselves: their role can change between asking and
 * the decision, and the answer names the action and what came of it.
 */
async function tellRequester(ctx, r, skill, notice) {
  if (!r.requestedBy) return;
  const person = await User.findOne({ tenantId: ctx.tenantId, _id: r.requestedBy, status: 'active' });
  if (!person) return;
  let theirs;
  try { theirs = await contextForUser(person); } catch { return; }
  if (!skill.allowed(theirs)) return;
  await notify(ctx.tenantId, r.requestedBy, { type: 'mango.approval', link: '/mango?tab=approvals', ...notice });
}

const view = (r, ctx) => {
  const skill = skillById(r.skill);
  const mine = r.requestedBy && String(r.requestedBy) === String(ctx.userId);
  const approver = Boolean(skill && can(ctx, 'settings.manage') && skill.allowed(ctx));
  return {
    id: String(r._id), skill: r.skill, agent: r.agent, level: r.level, title: r.title, say: r.say || null, stats: r.stats || [],
    action: r.action || null, reason: r.reason || null, records: r.records || [], source: r.source,
    requestedBy: r.requestedBy ? String(r.requestedBy) : null, requestedByName: r.requestedByName || null,
    status: r.status, decidedByName: r.decidedByName || null, decidedAt: r.decidedAt || null, note: r.note || null,
    result: r.result || null, error: r.error || null, expiresAt: r.expiresAt, createdAt: r.createdAt,
    needsPassword: r.level >= 4,
    canDecide: r.status === 'pending' && approver && !mine,
    canWithdraw: r.status === 'pending' && Boolean(mine),
    mine: Boolean(mine),
  };
};

/**
 * Files a request. `ctx`: who asks (a person, or the agent's owner for an agent or rule). `key`: one
 * request per happening (a rule tried again files nothing new). Returns the request and whether it is new.
 */
export async function fileRequest(ctx, { skill, args, proposal, reason, source = 'person', key, ruleId, days = DAYS }) {
  const argsHash = hashOf(skill.id, args);
  const person = source === 'person';
  if (person) {
    const same = await ApprovalRequest.findOne({ tenantId: ctx.tenantId, requestedBy: ctx.userId, skill: skill.id, argsHash, status: 'pending' });
    if (same) return { request: same, created: false };
  }
  let r;
  try {
    r = await ApprovalRequest.create({
      tenantId: ctx.tenantId, skill: skill.id, agent: skill.agent, level: skill.level, args, argsHash,
      title: String(proposal.title || skill.id).slice(0, 200), say: proposal.say ? String(proposal.say).slice(0, 1000) : undefined,
      stats: (proposal.stats || []).slice(0, 8).map((s) => ({ label: String(s.label ?? ''), value: String(s.value ?? ''), note: s.note ? String(s.note) : undefined, tone: s.tone })),
      action: proposal.proposal?.action, reason: reason ? String(reason).slice(0, 600) : undefined, records: proposal.records || [],
      source, ruleId: ruleId || null,
      requestedBy: person ? ctx.userId : null, requestedByName: person ? ctx.userName : undefined,
      expiresAt: new Date(Date.now() + days * 864e5), key: key || undefined,
    });
  } catch (err) {
    if (err?.code === 11000 && key) {
      const same = await ApprovalRequest.findOne({ tenantId: ctx.tenantId, key });
      if (same) return { request: same, created: false };
    }
    if (err?.code === 11000 && person) {
      const same = await ApprovalRequest.findOne({ tenantId: ctx.tenantId, requestedBy: ctx.userId, skill: skill.id, argsHash, status: 'pending' });
      if (same) return { request: same, created: false };
    }
    throw err;
  }
  await logAction(ctx, {
    actor: person ? 'person' : source, agent: skill.agent, skill: skill.id, level: skill.level, kind: 'request',
    title: r.title, reason: r.reason, approvalId: r._id, records: r.records,
  });
  const approvers = await approversFor(ctx.tenantId, skill, person ? ctx.userId : null);
  const who = person ? ctx.userName : 'Mango';
  await notifyMany(ctx.tenantId, approvers.map((u) => u._id), { type: 'mango.approval_request', title: `Approval needed: ${r.title}`, body: `${who} asks: ${r.say || r.title}`.slice(0, 600), link: `/mango?tab=approvals&id=${r._id}`, needs: 'settings.manage' });
  emitToAdmins(ctx.tenantId, 'mango.approvals', { id: String(r._id), status: r.status });
  return { request: r, created: true };
}

export const askBody = z.object({
  skill: z.string().trim().min(1).max(40),
  args: z.record(z.string(), z.unknown()).default({}),
  lang: z.enum(['en', 'ta', 'hi']).default('en'),
  said: z.string().max(600).optional(),
}).strict();

/**
 * "Ask for approval" from Mango's chat: the action is worked out first, exactly as in chat (which
 * customer, which invoice), and filed with those arguments. When Mango still needs an answer
 * (which one?) that answer comes back instead and nothing is filed.
 */
export async function askApproval(ctx, { skill: id, args, lang, said }) {
  const skill = skillById(id);
  if (!skill || skill.internal) throw ApiError.notFound('Mango cannot do that');
  if (!skill.act) throw ApiError.badRequest('This needs no approval.');
  if (!skill.allowed(ctx)) throw ApiError.forbidden('You do not have access to this');
  const st = await mangoSettings(ctx);
  if (st.paused) throw new ApiError(403, 'MANGO_PAUSED', 'Mango is paused for this company (Settings → Mango AI).');
  if (skill.level <= levelFor(st, skill)) throw ApiError.badRequest('Mango can do this for you: ask it, then say yes.');
  const out = await skill.propose(ctx, skill.args.parse(args), lang);
  if (!out.proposal) {
    const { audit: _a, ...answer } = out;
    return { filed: false, answer: { skill: skill.id, agent: skill.agent, level: skill.level, ...answer } };
  }
  const stored = skill.args.parse(out.proposal.args);
  const { request, created } = await fileRequest(ctx, { skill, args: stored, proposal: out, reason: said, source: 'person' });
  return { filed: true, created, request: (await markRecords(ctx, [view(request, ctx)]))[0] };
}

export const approvalsQuery = z.object({
  status: z.enum(['pending', 'done', 'rejected', 'expired', 'failed', 'all']).default('pending'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** Approvers see the company's requests; everyone else the ones they asked for. */
export async function listApprovals(ctx, q) {
  await ApprovalRequest.updateMany({ tenantId: ctx.tenantId, status: 'pending', expiresAt: { $lte: new Date() } }, { $set: { status: 'expired' } });
  const all = can(ctx, 'settings.manage');
  const f = { tenantId: ctx.tenantId };
  if (!all) f.requestedBy = ctx.userId;
  if (q.status !== 'all') f.status = q.status;
  const [rows, pending] = await Promise.all([
    ApprovalRequest.find(f).sort({ createdAt: -1 }).limit(q.limit).lean(),
    ApprovalRequest.countDocuments({ tenantId: ctx.tenantId, status: 'pending', ...(all ? {} : { requestedBy: ctx.userId }) }),
  ]);
  const items = await markRecords(ctx, rows.map((r) => view(r, ctx)));
  return { items, pending, waitingForMe: items.filter((i) => i.canDecide).length, all };
}

export const decideBody = z.object({
  note: z.string().trim().max(300).optional(),
  stepUp: z.string().max(2000).optional(),
  lang: z.enum(['en', 'ta', 'hi']).default('en'),
}).strict();
export const idParam = z.object({ id: z.string().regex(ID) });

async function loadFor(ctx, id) {
  const r = await ApprovalRequest.findOne({ tenantId: ctx.tenantId, _id: id });
  if (!r) throw ApiError.notFound('Approval request not found');
  const skill = skillById(r.skill);
  if (!skill) throw ApiError.badRequest('Mango can no longer do this action.');
  return { r, skill };
}

/** Claims a waiting request for this decision, once; a second click or a second approver gets 409. */
async function claim(ctx, r, status, note) {
  const now = new Date();
  const got = await ApprovalRequest.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: r._id, status: 'pending', expiresAt: { $gt: now } },
    { $set: { status, decidedBy: ctx.userId, decidedByName: ctx.userName, decidedAt: now, ...(note ? { note } : {}) } },
    { returnDocument: 'after' },
  );
  if (got) return got;
  const fresh = await ApprovalRequest.findOne({ tenantId: ctx.tenantId, _id: r._id }).lean();
  if (fresh?.status === 'pending') {
    await ApprovalRequest.updateOne({ tenantId: ctx.tenantId, _id: r._id, status: 'pending' }, { $set: { status: 'expired' } });
    throw ApiError.conflict('This request has expired. Ask Mango again.');
  }
  throw ApiError.conflict(`This request was already ${fresh?.status === 'running' ? 'approved and is running' : fresh?.status || 'decided'}.`);
}

export async function approve(ctx, id, { note, stepUp, lang }) {
  const { r, skill } = await loadFor(ctx, id);
  const st = await mangoSettings(ctx);
  if (st.paused) throw new ApiError(403, 'MANGO_PAUSED', 'Mango is paused for this company (Settings → Mango AI). Resume it to approve.');
  if (!can(ctx, 'settings.manage') || !skill.allowed(ctx)) throw ApiError.forbidden('You cannot approve this action.');
  if (r.requestedBy && String(r.requestedBy) === String(ctx.userId)) {
    throw new ApiError(403, 'SELF_APPROVAL', 'Someone else must approve a request you asked for.');
  }
  if (r.level >= 4 && !stepUpValid(ctx, stepUp)) throw new ApiError(403, 'STEP_UP_REQUIRED', 'Type your password to approve this.');
  const claimed = await claim(ctx, r, 'running', note);
  const started = Date.now();
  let out;
  try {
    out = await skill.act(ctx, skill.args.parse(claimed.args || {}), lang);
  } catch (err) {
    const msg = String(err?.message || 'failed').slice(0, 300);
    await ApprovalRequest.updateOne({ _id: r._id, tenantId: ctx.tenantId }, { $set: { status: 'failed', error: msg } });
    await logAction(ctx, { agent: skill.agent, skill: skill.id, level: skill.level, kind: 'failed', title: r.title, reason: `Approved request: ${r.reason || r.title}`, approvalId: r._id, onBehalfOf: r.requestedBy, error: msg, ms: Date.now() - started });
    await tellRequester(ctx, r, skill, { title: `Could not be done: ${r.title}`, body: msg });
    emitToAdmins(ctx.tenantId, 'mango.approvals', { id: String(r._id), status: 'failed' });
    throw err instanceof ApiError ? err : new ApiError(422, 'ACTION_FAILED', msg);
  }
  const result = out.say ? String(out.say).slice(0, 600) : out.title;
  await ApprovalRequest.updateOne({ _id: r._id, tenantId: ctx.tenantId }, { $set: { status: 'done', result } });
  if (out.audit) await audit(ctx, `mango.${skill.id}`, { ...out.audit, summary: `${out.audit.summary} (approved request${r.requestedByName ? ` from ${r.requestedByName}` : ''})` });
  await logAction(ctx, {
    agent: skill.agent, skill: skill.id, level: skill.level, kind: 'action', title: out.title || r.title,
    reason: `Approved ${r.requestedByName ? `${r.requestedByName}’s request` : 'Mango’s proposal'}: ${r.reason || r.title}`,
    approvalId: r._id, onBehalfOf: r.requestedBy, records: recordsOf(out), ms: Date.now() - started,
  });
  await tellRequester(ctx, r, skill, { title: `Approved: ${r.title}`, body: `${ctx.userName} approved it. ${result}`.slice(0, 600) });
  emitToAdmins(ctx.tenantId, 'mango.approvals', { id: String(r._id), status: 'done' });
  const { audit: _a, ...answer } = out;
  return { request: (await markRecords(ctx, [view({ ...claimed.toObject(), status: 'done', result }, ctx)]))[0], answer: { skill: skill.id, agent: skill.agent, level: skill.level, ...answer } };
}

/** An approver says no, or the person who asked takes it back. */
export async function reject(ctx, id, { note }) {
  const { r, skill } = await loadFor(ctx, id);
  const mine = r.requestedBy && String(r.requestedBy) === String(ctx.userId);
  const approver = can(ctx, 'settings.manage') && skill.allowed(ctx);
  if (!mine && !approver) throw ApiError.forbidden('You cannot decide this request.');
  const done = await claim(ctx, r, 'rejected', note || (mine ? 'Withdrawn' : undefined));
  await logAction(ctx, { agent: skill.agent, skill: skill.id, level: skill.level, kind: 'rejected', title: r.title, reason: done.note || (mine ? 'Withdrawn' : 'Not approved'), approvalId: r._id, onBehalfOf: mine ? null : r.requestedBy });
  if (!mine) await tellRequester(ctx, r, skill, { title: `Not approved: ${r.title}`, body: `${ctx.userName} did not approve it.${done.note ? ` “${done.note}”` : ''}` });
  emitToAdmins(ctx.tenantId, 'mango.approvals', { id: String(r._id), status: 'rejected' });
  return { request: (await markRecords(ctx, [view(done.toObject(), ctx)]))[0] };
}

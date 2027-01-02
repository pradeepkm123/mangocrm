import { z } from 'zod';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { withLease, leaseFor } from '../../jobs/lease.js';
import { skillById } from '../assist/skills.js';
import { levelFor, mangoSettings } from '../assist/mango.js';
import { RULES, ruleByKey, settingsOf } from './catalog.js';
import { runRule } from './engine.js';
import { WorkflowRule, WorkflowRun } from './models.js';
import { ApprovalRequest } from '../assist/models.js';

/**
 * Mango → Rules (people who manage settings): every built-in rule, whether it is on, what it may do at
 * the company's levels, its numbers, and what it did lately. Switching a rule on makes the person who
 * did so its owner: the rule reads and acts with their permissions.
 */

/** The decision on each run's proposal (waiting, done, rejected, expired, failed), by approval id. */
export async function approvalStates(ctx, runs) {
  const ids = runs.map((r) => r.approvalId).filter(Boolean);
  if (!ids.length) return new Map();
  const now = new Date();
  const list = await ApprovalRequest.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('status expiresAt').lean();
  return new Map(list.map((a) => [String(a._id), a.status === 'pending' && a.expiresAt <= now ? 'expired' : a.status]));
}

export const runView = (r, states = new Map()) => ({
  id: String(r._id), rule: r.rule, status: r.status, approval: r.approvalId ? states.get(String(r.approvalId)) || null : null, title: r.title || null, reason: r.reason || null, records: r.records || [],
  approvalId: r.approvalId ? String(r.approvalId) : null, tasks: (r.taskIds || []).length, told: (r.notified || []).length,
  error: r.error || null, at: r.updatedAt || r.createdAt,
});

/** What the rule may do now, at the company's levels: off, tell only, propose, or act on its own. */
function mayDo(rule, wf, st) {
  if (st.paused) return 'paused';
  if (levelFor(st, { agent: rule.agent }) < 1) return 'blocked';
  const skill = rule.acts && wf?.act !== false ? skillById(rule.acts) : null;
  if (!skill) return 'tell';
  return levelFor(st, skill) >= 5 ? 'act' : 'propose';
}

export async function listRules(ctx) {
  const [saved, st, recent, counts] = await Promise.all([
    WorkflowRule.find({ tenantId: ctx.tenantId }).lean(),
    mangoSettings(ctx),
    WorkflowRun.find({ tenantId: ctx.tenantId }).sort({ updatedAt: -1 }).limit(200).lean(),
    WorkflowRun.aggregate([
      { $match: { tenantId: ctx.tenantId, createdAt: { $gte: new Date(Date.now() - 7 * 864e5) } } },
      { $group: { _id: { rule: '$rule', status: '$status' }, n: { $sum: 1 } } },
    ]),
  ]);
  const byKey = new Map(saved.map((w) => [w.key, w]));
  const states = await approvalStates(ctx, recent);
  return {
    paused: st.paused,
    rules: RULES.map((rule) => {
      const wf = byKey.get(rule.key);
      const week = Object.fromEntries(counts.filter((c) => c._id.rule === rule.key).map((c) => [c._id.status, c.n]));
      return {
        key: rule.key, label: rule.label, about: rule.about, agent: rule.agent,
        trigger: rule.on && rule.scan ? 'both' : rule.on ? 'event' : 'check',
        acts: rule.acts || null,
        on: Boolean(wf?.on), act: wf?.act !== false,
        mayDo: mayDo(rule, wf, st),
        settings: Object.entries(rule.settings).map(([k, d]) => ({ key: k, label: d.label, min: d.min, max: d.max, def: d.def, value: settingsOf(rule, wf?.settings)[k] })),
        owner: wf?.on && wf.ownerName ? wf.ownerName : null,
        lastScanAt: wf?.lastScanAt || null,
        week,
        recent: recent.filter((r) => r.rule === rule.key).slice(0, 5).map((r) => runView(r, states)),
      };
    }),
  };
}

export const ruleParam = z.object({ key: z.string().regex(/^[a-z_]{2,40}$/) });
export const ruleBody = z.object({
  on: z.boolean().optional(),
  act: z.boolean().optional(),
  // A number out of the range of its rule (saveRule below) is refused in that rule's own words ("First reminder (days before the due date): 0 to 30"), -1 too.
  settings: z.record(z.string().regex(/^[a-z]{2,20}$/), z.number().int().min(-1000).max(1000)).optional(),
}).strict();

export async function saveRule(ctx, key, body) {
  const rule = ruleByKey(key);
  if (!rule) throw ApiError.notFound('No such rule');
  if (body.on && !rule.need(ctx)) throw ApiError.forbidden('You cannot see what this rule watches, so you cannot switch it on.');
  for (const [k, v] of Object.entries(body.settings || {})) {
    const d = rule.settings[k];
    if (!d) throw new ApiError(422, 'INVALID_INPUT', `Unknown setting ${k}`);
    if (v < d.min || v > d.max) throw new ApiError(422, 'INVALID_INPUT', `${d.label}: ${d.min} to ${d.max}`);
  }
  const before = await WorkflowRule.findOne({ tenantId: ctx.tenantId, key }).lean();
  const set = {};
  if (body.on !== undefined) set.on = body.on;
  if (body.act !== undefined) set.act = body.act;
  if (body.settings) set.settings = { ...(before?.settings || {}), ...body.settings };
  // Whoever switches it on (or changes it while on) becomes its owner: it acts with their permissions.
  if (body.on || (before?.on && body.on !== false)) Object.assign(set, { ownerId: ctx.userId, ownerName: ctx.userName });
  await WorkflowRule.updateOne({ tenantId: ctx.tenantId, key }, { $set: set }, { upsert: true });
  await audit(ctx, 'mango.rule', { entity: 'WorkflowRule', entityId: before?._id, summary: `${rule.label} rule: ${body.on === true ? 'switched on' : body.on === false ? 'switched off' : 'changed'}`, changes: body });
  return listRules(ctx);
}

/** "Check now": the rule's regular check, at once, for this company (one at a time). */
export async function checkNow(ctx, key) {
  const rule = ruleByKey(key);
  if (!rule) throw ApiError.notFound('No such rule');
  if (!rule.scan) throw ApiError.badRequest('This rule runs when its event happens, not on a check.');
  const wf = await WorkflowRule.findOne({ tenantId: ctx.tenantId, key, on: true });
  if (!wf) throw ApiError.badRequest('Switch the rule on first.');
  const r = await withLease(`rules.scan:${ctx.tenantId}:${key}`, leaseFor(5 * 60_000), () => runRule(rule, wf, { tenantId: ctx.tenantId }));
  if (!r.ran) throw ApiError.conflict('This rule is being checked right now. Try again in a minute.');
  await WorkflowRule.updateOne({ tenantId: ctx.tenantId, _id: wf._id }, { $set: { lastScanAt: new Date() } });
  return { result: r.result, ...(await listRules(ctx)) };
}

export const runsQuery = z.object({
  rule: z.string().regex(/^[a-z_]{2,40}$/).optional(),
  status: z.enum(['done', 'proposed', 'told', 'skipped', 'failed']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export async function listRuns(ctx, q) {
  const f = { tenantId: ctx.tenantId };
  if (q.rule) f.rule = q.rule;
  if (q.status) f.status = q.status;
  const rows = await WorkflowRun.find(f).sort({ updatedAt: -1 }).limit(q.limit).lean();
  const states = await approvalStates(ctx, rows);
  return { items: rows.map((r) => runView(r, states)) };
}

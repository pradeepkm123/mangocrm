import { z } from 'zod';
import { can } from '../../middleware/auth.js';
import { openableIds } from '../../services/openable.js';
import { emitToAdmins, emitToUser } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';
import { AiAction } from './models.js';

/**
 * Mango's action log: every read, page opened, proposal, action, refusal, decline and failure, by a
 * person through Mango or by an agent or rule on its own, with the reason and the records concerned.
 * It never stops the work it records (a failed write is logged and skipped). The business change
 * itself stays in the audit log too.
 *
 * Who sees it: people who manage settings see the whole company's; everyone else their own.
 */

const ID = /^[a-f0-9]{24}$/i;
const short = (s, n) => (s == null ? undefined : String(s).replace(/\s+/g, ' ').trim().slice(0, n) || undefined);

/** One `records` entry from a skill's audit note ({ entity, entityId, summary }) or a record list. */
export function recordsOf(out) {
  const list = [];
  const a = out?.audit;
  if (a?.entity && a.entityId) list.push({ entity: short(a.entity, 40), id: String(a.entityId), label: short(a.summary, 160) });
  return list;
}

/** Record names that have a page of their own, as openableIds calls them. */
const PAGE_OF = { Lead: 'lead', Customer: 'customer', Service: 'service', BillingDoc: 'doc' };

/** Marks `open: false` the records of these entries that this login cannot open (deleted since, or out of its reach). */
export async function markRecords(ctx, entries) {
  const all = entries.flatMap((e) => e.records || []);
  const open = new Map(await Promise.all(Object.entries(PAGE_OF).map(async ([entity, kind]) => [entity, await openableIds(ctx, kind, all.filter((x) => x.entity === entity && ID.test(x.id)).map((x) => x.id))])));
  for (const e of entries) e.records = (e.records || []).map((x) => (!open.has(x.entity) || open.get(x.entity).has(x.id) ? x : { entity: x.entity, id: x.id, label: x.label, open: false }));
  return entries;
}

/** Writes one entry. `ctx` is the person's (or the agent owner's) context. */
export async function logAction(ctx, f) {
  try {
    const actor = f.actor || 'person';
    const a = await AiAction.create({
      tenantId: ctx.tenantId,
      actor,
      userId: actor === 'person' ? ctx.userId || null : null,
      userName: actor === 'person' ? short(ctx.userName, 120) : undefined,
      onBehalfOf: f.onBehalfOf || (actor === 'person' ? null : ctx.userId || null),
      agent: short(f.agent, 40),
      skill: short(f.skill, 60),
      level: Number.isInteger(f.level) ? f.level : undefined,
      kind: f.kind,
      title: short(f.title, 200),
      reason: short(f.reason, 600),
      records: (f.records || []).slice(0, 20),
      approvalId: f.approvalId || null,
      error: short(f.error, 300),
      ms: f.ms,
      provider: f.provider, model: short(f.model, 80), tokensIn: f.tokensIn, tokensOut: f.tokensOut, costCents: f.costCents,
    });
    const live = { id: String(a._id), kind: a.kind, agent: a.agent, skill: a.skill, title: a.title, at: a.createdAt };
    emitToAdmins(ctx.tenantId, 'ai.activity', live);
    if (a.userId) emitToUser(a.userId, 'ai.activity', live);
    return a;
  } catch (err) {
    logger.error({ err, kind: f.kind, skill: f.skill }, 'mango action not logged');
    return null;
  }
}

export const actionsQuery = z.object({
  kind: z.enum(['read', 'open', 'proposal', 'action', 'refused', 'declined', 'failed', 'ask', 'request', 'approved', 'rejected', 'told']).optional(),
  agent: z.string().regex(/^[a-z]{2,20}$/).optional(),
  userId: z.string().regex(ID).optional(),
  actor: z.enum(['person', 'agent', 'rule']).optional(),
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/** The log, newest first, 50 at a time (`before`: the oldest `createdAt` already shown). */
export async function listActions(ctx, q) {
  const all = can(ctx, 'settings.manage');
  const f = { tenantId: ctx.tenantId };
  if (!all) f.$or = [{ userId: ctx.userId }, { onBehalfOf: ctx.userId }];
  else if (q.userId) f.$or = [{ userId: q.userId }, { onBehalfOf: q.userId }];
  if (q.kind) f.kind = q.kind;
  if (q.agent) f.agent = q.agent;
  if (q.actor) f.actor = q.actor;
  if (q.before) f.createdAt = { $lt: new Date(q.before) };
  const rows = await AiAction.find(f).sort({ createdAt: -1 }).limit(q.limit + 1).lean();
  const items = rows.slice(0, q.limit).map((a) => ({
    id: String(a._id), at: a.createdAt, actor: a.actor, userName: a.userName || null, agent: a.agent || null, skill: a.skill || null,
    level: a.level ?? null, kind: a.kind, title: a.title || null, reason: a.reason || null, records: a.records || [],
    approvalId: a.approvalId ? String(a.approvalId) : null, error: a.error || null,
    ...(a.model ? { provider: a.provider, model: a.model, tokensIn: a.tokensIn ?? null, tokensOut: a.tokensOut ?? null, costCents: a.costCents ?? null } : {}),
  }));
  return { items: await markRecords(ctx, items), more: rows.length > q.limit, all };
}

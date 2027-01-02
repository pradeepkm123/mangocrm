import { randomBytes } from 'node:crypto';
import { ApiError } from '../../utils/errors.js';
import { TOPICS, MANUAL_TOPICS, LIMITS, topicLabel } from './settlement-catalog.js';

/**
 * The lines of a settlement, as pure functions (nothing here reads the database): the totals, the order, what recalculating
 * keeps, what an edit may do, which lines are unexplained, and how a stored calculation differs from a fresh one.
 * Money is integer paise. A system line's `amountPaise` is what counts (its computed figure, or HR's override of it);
 * `systemPaise` is always what the calculation said.
 */

const sideRank = { earning: 0, deduction: 1 };
const topicRank = (l) => Math.max(0, TOPICS[l.side].findIndex((t) => t.key === l.topic));

/** The totals, ALWAYS worked out from the lines. The net is negative when the employee owes the company. */
export function totalsOf(lines) {
  let earningsPaise = 0;
  let deductionsPaise = 0;
  for (const l of lines) {
    if (l.side === 'earning') earningsPaise += l.amountPaise;
    else deductionsPaise += l.amountPaise;
  }
  return { earningsPaise, deductionsPaise, netPaise: earningsPaise - deductionsPaise };
}

/** Earnings first, then deductions; each in the order of the brief's components; the computed lines before the manual ones of a topic. */
export function orderLines(lines) {
  const sorted = [...lines].sort((a, b) => (sideRank[a.side] - sideRank[b.side]) || (topicRank(a) - topicRank(b)) || ((a.kind === 'system' ? 0 : 1) - (b.kind === 'system' ? 0 : 1)) || ((a.order ?? 0) - (b.order ?? 0)));
  return sorted.map((l, i) => ({ ...l, order: i }));
}

/** The figures of a line kept in the history (never in the audit log). */
export const brief = (l) => ({
  amountPaise: l.amountPaise, ...(l.kind === 'system' ? { systemPaise: l.systemPaise } : {}), kind: l.kind, ...(l.override ? { overridden: true } : {}),
});

/** Changes between two lists of lines, for the history: added, changed or removed lines with their figures before and after. */
export function lineChanges(before, after) {
  const was = new Map(before.map((l) => [l.key, l]));
  const now = new Map(after.map((l) => [l.key, l]));
  const out = [];
  for (const l of after) {
    const b = was.get(l.key);
    if (!b) out.push({ key: l.key, label: l.label, change: 'added', after: brief(l) });
    else if (b.amountPaise !== l.amountPaise || (b.systemPaise ?? null) !== (l.systemPaise ?? null) || b.label !== l.label || Boolean(b.override) !== Boolean(l.override) || (b.reason || '') !== (l.reason || '')) {
      out.push({ key: l.key, label: l.label, change: 'changed', before: brief(b), after: brief(l) });
    }
  }
  for (const b of before) if (!now.has(b.key)) out.push({ key: b.key, label: b.label, change: 'removed', before: brief(b) });
  return out;
}

/**
 * Recalculating a DRAFT: the system lines are refreshed from `fresh`; every manual line stays; HR's override of a system
 * line stays (its `originalPaise` becomes the new computed figure, and a capped line is never kept above it); a system line
 * whose source is gone (an advance repaid, an asset returned, a month payroll has since paid) is dropped, with its figures
 * in the history.
 */
export function mergeRecalc(existing, fresh) {
  const old = new Map(existing.filter((l) => l.kind === 'system').map((l) => [l.key, l]));
  const out = [];
  for (const f of fresh) {
    const e = old.get(f.key);
    old.delete(f.key);
    let line = { ...f };
    if (e?.override && !f.info) {
      const keep = f.capped ? Math.min(e.amountPaise, f.systemPaise) : e.amountPaise;
      line = { ...f, amountPaise: keep, override: { ...e.override, originalPaise: f.systemPaise } };
    }
    out.push(line);
  }
  for (const l of existing) if (l.kind === 'manual') out.push(l);
  const lines = orderLines(out);
  return { lines, changes: lineChanges(existing, lines) };
}

/** Lines that still need a person before approval: a manual line with no reason, an override with none, a month payroll has not paid that nobody confirmed. */
export function unexplained(lines) {
  const out = [];
  for (const l of lines) {
    if (l.kind === 'manual' && (l.reason || '').trim().length < LIMITS.minReason) out.push({ key: l.key, label: l.label, why: 'A line typed by hand needs a reason' });
    else if (l.kind === 'system' && l.override && (l.override.reason || '').trim().length < LIMITS.minReason) out.push({ key: l.key, label: l.label, why: 'A changed figure needs a reason' });
    else if (l.kind === 'system' && l.needsConfirmation && !l.override) out.push({ key: l.key, label: l.label, why: 'Confirm this line: enter the amount owed (0 if nothing is) with the reason' });
  }
  return out;
}

/**
 * How a stored calculation differs from a fresh one: the system lines whose computed figure changed, that are new, or whose
 * source has gone. Compared on `systemPaise` (what the calculation said), never on what HR chose, so an override does not hide a change.
 */
export function staleness(stored, fresh) {
  const was = new Map(stored.filter((l) => l.kind === 'system').map((l) => [l.key, l]));
  const now = new Map(fresh.map((l) => [l.key, l]));
  const out = [];
  for (const f of fresh) {
    const b = was.get(f.key);
    if (!b) out.push({ key: f.key, label: f.label, change: 'new', nowPaise: f.systemPaise });
    else if (b.systemPaise !== f.systemPaise) out.push({ key: f.key, label: f.label, change: 'changed', storedPaise: b.systemPaise, nowPaise: f.systemPaise });
  }
  for (const b of was.values()) if (!now.has(b.key)) out.push({ key: b.key, label: b.label, change: 'gone', storedPaise: b.systemPaise });
  return out;
}

const fail = (message) => ApiError.badRequest(message);
const reasonOf = (v, what) => {
  const r = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (r.length < LIMITS.minReason) throw fail(`Say ${what} (at least ${LIMITS.minReason} letters)`);
  return r;
};
const nameOf = (v) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!t) throw fail('Give the line a name');
  return t;
};

/**
 * Applies HR's edits to the lines, in order. Operations:
 *   add      { side, topic, label, amountPaise, reason, note? }   a manual line (topic from MANUAL_TOPICS; an asset recovery must name an asset tag)
 *   change   { key, label?, amountPaise?, reason?, note? }        a manual line
 *   remove   { key }                                              a manual line
 *   override { key, amountPaise, reason }                         a system line: the amount is HR's, the line stays 'system' and keeps the figure it replaced; a capped line (an advance, a notice recovery) is never raised above what was computed
 *   restore  { key }                                              takes an override off
 * `assetTags` are the tags of the assets the person did not return, damaged or lost. Returns the new lines (ordered) and the changes.
 */
export function applyOps(lines, ops, { userId, at = new Date(), assetTags = [] } = {}) {
  let next = lines.map((l) => ({ ...l }));
  const find = (key) => {
    const i = next.findIndex((l) => l.key === key);
    if (i < 0) throw ApiError.notFound(`There is no line "${key}"`);
    return i;
  };
  for (const op of ops) {
    if (op.op === 'add') {
      if (next.length >= LIMITS.lines) throw fail(`A settlement holds up to ${LIMITS.lines} lines`);
      if (!MANUAL_TOPICS[op.side]?.includes(op.topic)) throw fail(`A ${op.side} line typed by hand is one of: ${MANUAL_TOPICS[op.side].map((t) => topicLabel(op.side, t)).join(', ')}`);
      if (!(op.amountPaise > 0)) throw fail('Enter an amount above zero');
      const reason = reasonOf(op.reason, 'why this line is there');
      if (op.side === 'deduction' && op.topic === 'asset') {
        if (!assetTags.length) throw fail('This employee has no unreturned, damaged or missing asset on record, so there is no asset recovery to enter. Any other deduction goes under "Other permitted deductions", with the reason.');
        if (!assetTags.some((tag) => reason.toLowerCase().includes(String(tag).toLowerCase()))) throw fail(`Name the asset tag in the reason (${assetTags.join(', ')}): an asset recovery is an approved figure for one asset, never its purchase value.`);
      }
      next.push({
        key: `manual-${randomBytes(4).toString('hex')}`, side: op.side, topic: op.topic, label: nameOf(op.label), kind: 'manual', source: 'Entered by HR',
        amountPaise: op.amountPaise, systemPaise: null, reason, ...(op.note ? { note: String(op.note).trim() } : {}), order: 1_000 + next.length, info: false, capped: false, needsConfirmation: false,
      });
    } else if (op.op === 'change') {
      const i = find(op.key);
      const l = next[i];
      if (l.kind !== 'manual') throw fail(`${l.label} is computed. Override its amount with a reason, or restore it.`);
      if (op.label !== undefined) l.label = nameOf(op.label);
      if (op.amountPaise !== undefined) {
        if (!(op.amountPaise > 0)) throw fail('Enter an amount above zero');
        l.amountPaise = op.amountPaise;
      }
      if (op.reason !== undefined) l.reason = reasonOf(op.reason, 'why this line is there');
      if (op.note !== undefined) { if (op.note) l.note = String(op.note).trim(); else delete l.note; }
      if (l.side === 'deduction' && l.topic === 'asset' && (op.reason !== undefined || op.amountPaise !== undefined)) {
        if (!assetTags.some((tag) => (l.reason || '').toLowerCase().includes(String(tag).toLowerCase()))) throw fail(`Name the asset tag in the reason (${assetTags.join(', ') || 'none on record'})`);
      }
    } else if (op.op === 'remove') {
      const i = find(op.key);
      if (next[i].kind !== 'manual') throw fail(`${next[i].label} is computed and can not be removed. Override its amount with a reason (0 is an amount).`);
      next.splice(i, 1);
    } else if (op.op === 'override') {
      const i = find(op.key);
      const l = next[i];
      if (l.kind !== 'system') throw fail(`${l.label} was typed by hand: change it instead.`);
      if (l.info) throw fail(`${l.label} is shown for information and carries no amount. Enter an approved recovery as a line of its own, with the asset tag in the reason.`);
      if (op.amountPaise < 0) throw fail('The amount can not be negative');
      if (l.capped && op.amountPaise > l.systemPaise) throw fail(`${l.label} can be lowered but never raised above what is owed (the calculation says it is owed in full).`);
      const reason = reasonOf(op.reason, 'why the figure is changed');
      l.override = { reason, originalPaise: l.systemPaise, by: userId, at };
      l.amountPaise = op.amountPaise;
    } else if (op.op === 'restore') {
      const i = find(op.key);
      const l = next[i];
      if (l.kind !== 'system' || !l.override) throw ApiError.conflict(`${l.label} has no changed figure to take back.`);
      delete l.override;
      l.amountPaise = l.systemPaise;
    }
  }
  next = orderLines(next);
  return { lines: next, changes: lineChanges(lines, next) };
}

/** A line as clients see it. */
export const shapeLine = (l) => ({
  key: l.key, side: l.side, topic: l.topic, topicLabel: topicLabel(l.side, l.topic), label: l.label, kind: l.kind, source: l.source || null, basis: l.basis || null,
  amountPaise: l.amountPaise, systemPaise: l.kind === 'system' ? l.systemPaise : null, reason: l.reason || null, note: l.note || null, order: l.order,
  info: Boolean(l.info), capped: Boolean(l.capped), needsConfirmation: Boolean(l.needsConfirmation),
  confirmed: l.needsConfirmation ? Boolean(l.override) : null,
  override: l.override ? { reason: l.override.reason, originalPaise: l.override.originalPaise, by: l.override.by ? String(l.override.by) : null, at: l.override.at || null } : null,
});

import { nextSeq } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { audit } from '../../services/audit.service.js';
import { peopleNamed } from './common.js';
import { EmployeeDocument } from './documents-models.js';
import { revoke as revokeDocument } from './documents.js';
import { Resignation } from './exit-models.js';
import { employeesOf } from './exit.js';
import { narrowByPerson } from './exit-clearance.js';
import { unreturnedOrDamagedForUser } from './assets-api.js';
import { Settlement } from './settlement-models.js';
import {
  STATUSES, OPEN_STATUSES, VERIFY_STEPS, VERIFY_KEYS, TOPICS, MANUAL_TOPICS, MANUAL_COMPONENTS, PAY_MODES, LEGAL_BANNER, NEGATIVE_NOTICE, ASSET_NOTICE,
  statusLabel, modeLabel, topicLabel,
} from './settlement-catalog.js';
import { getSettlementSettings } from './settlement-settings.js';
import { calculate } from './settlement-calc.js';
import {
  totalsOf, mergeRecalc, unexplained, staleness, applyOps, shapeLine,
} from './settlement-lines.js';
import {
  KIND, link, findSettlement, auditFirst, transition, assertOpen, CLEAR_APPROVALS, CLEAR_APPROVAL_SET, refuse,
  isSuperAdmin, selfFilter, tellHr, holders, superAdminIds, refreshHr, today, sid, mayRecordPayment,
} from './settlement-common.js';
import { findCase } from './exit-common.js';

/**
 * The full and final settlement (docs/HRMS_PLAN.md H5, brief 7): start it from an approved resignation, work on its lines,
 * confirm it in three separate steps, approve it (HR, then the Super Admin) and cancel it. Payment and the statement are in
 * settlement-pay.js and settlement-statement.js. HR and the Super Admin only (hrms.manage): the employee has no page and is told
 * nothing. Every change is ONE atomic update that names the status and the lines version it was read in, so two people
 * acting at once do not both win; the totals are always worked out here from the lines.
 */

const unprocessable = (field, message) => new ApiError(422, 'VALIDATION_ERROR', message, { formErrors: [], fieldErrors: { [field]: [message] } });
const sameOrder = (s) => ({ status: s.status, version: s.version });
const person = (people, id) => (id ? people.get(String(id)) || { id: String(id), name: 'Former employee', title: null } : null);
const directionOf = (net) => (net > 0 ? 'to_employee' : net < 0 ? 'from_employee' : 'nil');

// =====================================================================================================
// What stands in the way of an approval
// =====================================================================================================

/** What is missing before anyone may approve: confirmations, unexplained lines, a last working day that has not come. No database reads. */
export function readiness(s, t) {
  const out = [];
  const missing = VERIFY_STEPS.filter((st) => !s.verification?.[st.key]?.at);
  if (missing.length) out.push({ code: 'verification', text: `Still to confirm: ${missing.map((m) => m.label).join(', ')}`, keys: missing.map((m) => m.key) });
  const lines = (s.lines || []).map((l) => (l.toObject ? l.toObject() : l));
  for (const u of unexplained(lines)) out.push({ code: 'unexplained', text: `${u.label}: ${u.why}`, key: u.key });
  if (s.lastDay > t) out.push({ code: 'last_day', text: `The last working day (${s.lastDay}) has not come yet: the figures are an estimate until it has` });
  return out;
}

/** A fresh calculation against the stored lines: what changed in the sources since. */
export async function freshnessOf(ctx, s, r) {
  const res = r || await Resignation.findOne({ tenantId: ctx.tenantId, _id: s.resignationId }).lean();
  if (!res) throw ApiError.notFound('The resignation of this settlement was not found');
  const settings = await getSettlementSettings(ctx);
  const calc = await calculate(ctx, res, settings, { today: today() });
  const stored = (s.lines || []).map((l) => (l.toObject ? l.toObject() : l));
  const differences = staleness(stored, calc.lines);
  if (res.lastDay !== s.lastDay) differences.unshift({ key: 'last_day', label: 'Last working day', change: 'changed', was: s.lastDay, now: res.lastDay });
  return { calc, resignation: res, differences, stale: differences.length > 0, checkedAt: new Date() };
}

/**
 * The checks every approval and the payment run: the resignation is still approved, every confirmation is in, no line is unexplained,
 * the last working day has come, and the lines still agree with their sources (else 409 with the differences).
 */
export async function gate(ctx, s) {
  const r = await Resignation.findOne({ tenantId: ctx.tenantId, _id: s.resignationId }).lean();
  if (!r || r.status !== 'approved') throw ApiError.conflict('The resignation of this settlement is not approved any more (it was withdrawn or closed), so the settlement can not go on.');
  const blockers = readiness(s, today());
  if (blockers.length) throw new ApiError(409, 'SETTLEMENT_NOT_READY', `This settlement is not ready: ${blockers.map((b) => b.text).join('; ')}`, { blockers });
  const f = await freshnessOf(ctx, s, r);
  if (f.stale) throw new ApiError(409, 'SETTLEMENT_STALE', 'The figures no longer agree with their sources. Recalculate, review the changes and confirm again.', { differences: f.differences });
  return f;
}

// =====================================================================================================
// Shaping
// =====================================================================================================

/** The documents a statement points at, by settlement id. */
async function statementDocs(ctx, rows) {
  const ids = rows.map((s) => s.statement?.documentId).filter(Boolean);
  if (!ids.length) return new Map();
  const docs = await EmployeeDocument.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('status referenceNo currentVersion releasedAt').lean();
  return new Map(docs.map((d) => [String(d._id), d]));
}

/**
 * A statement released through the documents area (H3) makes the settlement "released". Nothing in the documents area knows about
 * settlements, so it is noticed here, when a settlement is read: each one is moved once, by one update that expects it still paid.
 */
export async function syncReleased(ctx, scope = {}) {
  try {
    let n = 0;
    const paid = await Settlement.find({ ...scope, tenantId: ctx.tenantId, status: 'paid', 'statement.final': true, 'statement.documentId': { $type: 'objectId' } }).select('statement').lean();
    if (paid.length) {
      const docs = await EmployeeDocument.find({ tenantId: ctx.tenantId, _id: { $in: paid.map((p) => p.statement.documentId) }, status: 'released' }).select('releasedBy releasedAt').lean();
      const by = new Map(docs.map((d) => [String(d._id), d]));
      for (const p of paid) {
        const d = by.get(String(p.statement.documentId));
        if (!d) continue;
        const res = await Settlement.updateOne(
          { tenantId: ctx.tenantId, _id: p._id, status: 'paid' },
          { $set: { status: 'released' }, $push: { history: { at: d.releasedAt || new Date(), by: d.releasedBy || null, type: 'statement', summary: 'The statement was released to the employee' } } },
        );
        n += res.modifiedCount;
      }
    }
    // The other way: a released statement that HR then revoked in the documents area is not released any more. The settlement is paid again, so
    // that a new statement can be made (a "released" settlement takes none, and its only way out would be closed).
    const released = await Settlement.find({ ...scope, tenantId: ctx.tenantId, status: 'released', 'statement.documentId': { $type: 'objectId' } }).select('statement').lean();
    if (released.length) {
      const revoked = await EmployeeDocument.find({ tenantId: ctx.tenantId, _id: { $in: released.map((p) => p.statement.documentId) }, status: 'revoked' }).select('revokedBy revokedAt').lean();
      const by = new Map(revoked.map((d) => [String(d._id), d]));
      for (const p of released) {
        const d = by.get(String(p.statement.documentId));
        if (!d) continue;
        const res = await Settlement.updateOne(
          { tenantId: ctx.tenantId, _id: p._id, status: 'released' },
          { $set: { status: 'paid' }, $push: { history: { at: d.revokedAt || new Date(), by: d.revokedBy || null, type: 'statement', summary: 'The released statement was revoked: a new statement can be made' } } },
        );
        n += res.modifiedCount;
      }
    }
    return n;
  } catch (err) {
    logger.warn({ err }, 'settlement: released statements were not synced');
    return 0;
  }
}

/** A row of the list: who, where it stands, how far the confirmations are. NO amounts and no text anyone typed. */
export function listItem(s, emp, who) {
  const done = VERIFY_KEYS.filter((k) => s.verification?.[k]?.at).length;
  return {
    id: sid(s), settlementNo: s.settlementNo, caseNo: s.caseNo, resignationId: String(s.resignationId), status: s.status, statusLabel: statusLabel(s.status), sample: Boolean(s.sample),
    employee: emp || null, lastDay: s.lastDay, confirmations: { done, of: VERIFY_KEYS.length },
    preparedBy: who(s.preparedBy), preparedAt: s.preparedAt, hrApprovedAt: s.hrApprovedAt || null, saApprovedAt: s.saApprovedAt || null,
    // Which way the recorded payment went (`to_employee`, `from_employee` or `nil`; null until one is recorded): a settlement closed with nothing paid is not "Paid". Not an amount.
    paidOn: s.payment?.date || null, direction: s.payment?.direction || null, hasStatement: Boolean(s.statement?.documentId), createdAt: s.createdAt, updatedAt: s.updatedAt,
  };
}

/** The settlement as the settlement page shows it (HR and the Super Admin only; the caller has recorded the look first). */
export async function present(ctx, s, { freshness } = {}) {
  const t = today();
  const ids = [s.preparedBy, s.hrApprovedBy, s.saApprovedBy, s.payment?.recordedBy, s.cancelled?.by, s.statement?.generatedBy,
    ...VERIFY_KEYS.map((k) => s.verification?.[k]?.by), ...(s.history || []).map((h) => h.by)];
  const [people, emps, docs, r] = await Promise.all([
    peopleNamed(ctx.tenantId, ids), employeesOf(ctx, [s]), statementDocs(ctx, [s]),
    Resignation.findOne({ tenantId: ctx.tenantId, _id: s.resignationId }).select('caseNo status lastDay noticePeriodDays resignationDate').lean(),
  ]);
  const lines = (s.lines || []).map((l) => shapeLine(l.toObject ? l.toObject() : l));
  const totals = totalsOf(s.lines || []); // always worked out from the lines, whatever was stored
  const net = totals.netPaise;
  const doc = s.statement?.documentId ? docs.get(String(s.statement.documentId)) : null;
  const open = OPEN_STATUSES.includes(s.status);
  const mine = String(s.preparedBy) === String(ctx.userId);
  const statement = s.statement?.documentId ? {
    documentId: String(s.statement.documentId), referenceNo: s.statement.referenceNo || doc?.referenceNo || null, version: s.statement.version, final: Boolean(s.statement.final),
    generatedAt: s.statement.generatedAt, generatedBy: person(people, s.statement.generatedBy),
    documentStatus: doc?.status || 'missing',
    // Made from older lines, or a draft made before the payment: HR makes it again.
    outdated: s.statement.basedOnVersion !== s.version || (['paid', 'released'].includes(s.status) && !s.statement.final),
    printsNetPaise: s.statement.netPaise,
  } : null;
  return {
    id: sid(s), settlementNo: s.settlementNo, caseNo: s.caseNo, resignationId: String(s.resignationId), status: s.status, statusLabel: statusLabel(s.status),
    version: s.version, sample: Boolean(s.sample), lastDay: s.lastDay, calcAt: s.calcAt, calcBy: person(people, s.calcBy),
    employee: emps.get(String(s.userId)) || null,
    resignation: r ? { id: String(s.resignationId), caseNo: r.caseNo, status: r.status, lastDay: r.lastDay, noticeDays: r.noticePeriodDays, resignationDate: r.resignationDate } : null,
    lines,
    totals: { earningsPaise: totals.earningsPaise, deductionsPaise: totals.deductionsPaise, netPaise: net, direction: directionOf(net) },
    verification: VERIFY_STEPS.map((st) => {
      const v = s.verification?.[st.key];
      return { key: st.key, label: st.label, covers: st.covers, done: Boolean(v?.at), by: person(people, v?.by), at: v?.at || null, note: v?.note || null };
    }),
    approvals: {
      preparedBy: person(people, s.preparedBy), preparedAt: s.preparedAt,
      hr: s.hrApprovedAt ? { by: person(people, s.hrApprovedBy), at: s.hrApprovedAt } : null,
      superAdmin: s.saApprovedAt ? { by: person(people, s.saApprovedBy), at: s.saApprovedAt } : null,
    },
    payment: s.payment ? {
      reference: s.payment.reference, date: s.payment.date, mode: s.payment.mode, modeLabel: modeLabel(s.payment.mode), note: s.payment.note || null, netPaise: s.payment.netPaise,
      direction: s.payment.direction, recordedBy: person(people, s.payment.recordedBy), recordedAt: s.payment.recordedAt, finance: financeView(s),
    } : null,
    statement,
    cancelled: s.cancelled?.at ? { by: person(people, s.cancelled.by), at: s.cancelled.at, reason: s.cancelled.reason, from: s.cancelled.from } : null,
    readiness: open ? readiness(s, t) : [],
    freshness: freshness ? { checkedAt: freshness.checkedAt, stale: Boolean(freshness.stale), differences: freshness.differences || [] } : null,
    warnings: freshness?.calc?.warnings || [], notes: freshness?.calc?.notes || [],
    can: {
      edit: open, verify: s.status === 'draft', hrApprove: s.status === 'verified' && (!mine || isSuperAdmin(ctx)), superAdminApprove: s.status === 'hr_approved' && isSuperAdmin(ctx),
      pay: s.status === 'approved' && mayRecordPayment(ctx, s), cancel: open, statement: ['approved', 'paid'].includes(s.status),
    },
    history: (s.history || []).map((h) => ({ at: h.at, by: person(people, h.by), type: h.type, summary: h.summary, lines: h.lines || null })),
    catalog: {
      statuses: STATUSES, topics: TOPICS, manualTopics: MANUAL_TOPICS.earning.map((k) => ({ side: 'earning', key: k, label: topicLabel('earning', k) })).concat(MANUAL_TOPICS.deduction.map((k) => ({ side: 'deduction', key: k, label: topicLabel('deduction', k) }))),
      manualComponents: MANUAL_COMPONENTS, payModes: PAY_MODES, assetNotice: ASSET_NOTICE,
    },
    banner: LEGAL_BANNER, negativeNotice: net < 0 ? NEGATIVE_NOTICE : null,
    createdAt: s.createdAt, updatedAt: s.updatedAt,
  };
}

/** What Finance says about this payment, in words. */
export function financeView(s) {
  const p = s.payment;
  if (!p) return null;
  const states = {
    pending: 'Not recorded in Finance yet.',
    posted: 'Recorded in Finance as one expense entry.',
    not_needed: 'Nothing was recorded in Finance: the net is not an amount paid to the employee. Any recovery of an amount the employee owes is arranged outside MangoFlo.',
    billing_off: 'Your plan does not include billing, so no expense entry was made. Record the payment in your own books.',
    failed: 'The expense entry could not be made. Try again.',
  };
  return { state: p.financeState || 'pending', label: states[p.financeState || 'pending'], expenseId: p.financeExpenseId ? String(p.financeExpenseId) : null, reason: p.financeReason || null };
}

// =====================================================================================================
// Reading
// =====================================================================================================

/** The chips of the list: a count per status (counts only, never amounts). */
async function counts(ctx, scope) {
  const rows = await Settlement.aggregate([{ $match: scope }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const by = Object.fromEntries(STATUSES.map((st) => [st.key, rows.find((x) => x._id === st.key)?.n || 0]));
  return { ...by, all: Object.values(by).reduce((a, b) => a + b, 0) };
}

export async function list(ctx, { status, q, page, limit }) {
  const base = { tenantId: ctx.tenantId, ...selfFilter(ctx) };
  // A search word matches the person (name, employee code), the case number or the settlement number.
  const narrowed = q?.trim() ? await narrowByPerson(ctx, { q }) : null;
  const scoped = q?.trim() ? { ...base, $or: [{ settlementNo: { $regex: escapeRegex(q.trim()), $options: 'i' } }, ...(narrowed?.$or || [])] } : base;
  await syncReleased(ctx, scoped);
  const filter = { ...scoped, ...(status ? { status } : {}) };
  const paging = parsePaging({ page, limit });
  const [rows, total, chips] = await Promise.all([
    Settlement.find(filter).select('-lines -history').sort({ createdAt: -1, _id: -1 }).skip(paging.skip).limit(paging.limit).lean(),
    Settlement.countDocuments(filter),
    counts(ctx, scoped),
  ]);
  const [emps, people] = await Promise.all([employeesOf(ctx, rows), peopleNamed(ctx.tenantId, rows.map((s) => s.preparedBy))]);
  return {
    data: {
      items: rows.map((s) => listItem(s, emps.get(String(s.userId)), (id) => person(people, id))),
      counts: chips, statuses: STATUSES.map((st) => ({ key: st.key, label: st.label })), today: today(),
    },
    meta: pageMeta(total, paging),
  };
}

/** One settlement with everything (lines, figures, history). The look is recorded FIRST: no entry, no answer (503). */
export async function get(ctx, id) {
  const found = await findSettlement(ctx, id);
  await auditFirst(ctx, 'hrms.settlement.view', { entityId: found._id, summary: `Opened settlement ${found.settlementNo} (${found.caseNo})` });
  await syncReleased(ctx, { _id: found._id });
  const s = (await Settlement.findOne({ tenantId: ctx.tenantId, _id: found._id })) || found;
  let freshness = null;
  if (OPEN_STATUSES.includes(s.status)) {
    try { freshness = await freshnessOf(ctx, s); } catch (err) { logger.warn({ err }, 'settlement: freshness could not be worked out'); }
  }
  return present(ctx, s, { freshness });
}

/** The settlement of a resignation (or null): the exit area reads it through the provider (settlement-index.js). */
export const ofResignation = (ctx, resignationId) => Settlement.findOne({ tenantId: ctx.tenantId, resignationId }).select('status').lean();

// =====================================================================================================
// Starting
// =====================================================================================================

/**
 * Starts the settlement of an APPROVED resignation (404 for one's own, 409 for one that is not approved or that has a settlement
 * already). The lines come from the calculation. A cancelled settlement is started again on the same record (its history kept).
 */
export async function create(ctx, resignationId) {
  const r = await findCase(ctx, resignationId);
  if (r.status !== 'approved') throw ApiError.conflict(`A settlement is made for an approved resignation. This one is ${r.status.replace(/_/g, ' ')}.`);
  const existing = await Settlement.findOne({ tenantId: ctx.tenantId, resignationId: r._id });
  if (existing && existing.status !== 'cancelled') throw ApiError.conflict(`This case already has a settlement (${existing.settlementNo}).`, { settlementId: sid(existing) });
  const settings = await getSettlementSettings(ctx);
  const calc = await calculate(ctx, r.toObject(), settings, { today: today() });
  const totals = totalsOf(calc.lines);
  const now = new Date();
  let saved;
  if (existing) {
    saved = await transition(ctx, existing, {
      expect: { status: 'cancelled' },
      set: {
        status: 'draft', lastDay: r.lastDay, calcAt: now, calcBy: ctx.userId, lines: calc.lines, totals, preparedBy: ctx.userId, preparedAt: now, ...CLEAR_APPROVAL_SET,
      },
      unset: { ...CLEAR_APPROVALS, payment: 1, statement: 1, cancelled: 1 },
      inc: { version: 1 },
      type: 'restarted', summary: `Started the settlement again: ${calc.lines.length} lines calculated`,
      conflict: 'This settlement was started again by someone else a moment ago. Open it.',
    });
  } else {
    const year = Number(today().slice(0, 4));
    const seq = await nextSeq(ctx.tenantId, `settlement:${year}`);
    const settlementNo = `SET-${year}-${String(seq).padStart(4, '0')}`;
    try {
      saved = await Settlement.create({
        tenantId: ctx.tenantId, settlementNo, year, seq, resignationId: r._id, caseNo: r.caseNo, userId: r.userId, status: 'draft', version: 1, lastDay: r.lastDay, calcAt: now, calcBy: ctx.userId,
        lines: calc.lines, totals, preparedBy: ctx.userId, preparedAt: now, sample: Boolean(r.sample),
        history: [{ at: now, by: ctx.userId, type: 'created', summary: `Started the settlement: ${calc.lines.length} lines calculated` }],
      });
    } catch (err) {
      if (err?.code === 11000) throw ApiError.conflict('This case already has a settlement. Open it.');
      throw err;
    }
    await audit(ctx, 'hrms.settlement.create', { entity: KIND, entityId: saved._id, summary: `Started settlement ${saved.settlementNo} for case ${saved.caseNo}` });
  }
  await refreshHr(ctx, { leaver: saved.userId });
  return present(ctx, saved, { freshness: { calc, differences: [], stale: false, checkedAt: now } });
}

// =====================================================================================================
// Changing the lines
// =====================================================================================================

const mapOps = (ops) => ops.map((o) => {
  const { amount, ...rest } = o;
  return amount === undefined ? rest : { ...rest, amountPaise: amount };
});

/** Any change to the figures voids what was confirmed and approved: back to a draft, by the person who changed them. */
const voiding = (ctx, now) => ({
  set: { status: 'draft', preparedBy: ctx.userId, preparedAt: now, ...CLEAR_APPROVAL_SET },
  unset: CLEAR_APPROVALS,
  inc: { version: 1 },
});

/** Add, change or remove manual lines, override or restore system lines. The client names the version it looked at. */
export async function editLines(ctx, id, { version, ops }) {
  const s = await findSettlement(ctx, id);
  assertOpen(s, 'changing the lines');
  if (s.version !== version) throw ApiError.conflict('The lines were changed by someone else. Open the settlement again and redo your change.', { version: s.version });
  const tags = (await unreturnedOrDamagedForUser(ctx, s.userId)).map((a) => a.tag);
  const current = s.lines.map((l) => l.toObject());
  const { lines, changes } = applyOps(current, mapOps(ops), { userId: ctx.userId, at: new Date(), assetTags: tags });
  if (!changes.length) throw ApiError.badRequest('Nothing changed: those figures are what the lines already say.');
  const now = new Date();
  const v = voiding(ctx, now);
  const had = s.status !== 'draft' || VERIFY_KEYS.some((k) => s.verification?.[k]?.at);
  const saved = await transition(ctx, s, {
    expect: { status: { $in: OPEN_STATUSES }, version: s.version },
    set: { ...v.set, lines, totals: totalsOf(lines) }, unset: v.unset, inc: v.inc,
    type: 'lines_changed', summary: `Changed ${changes.length} line${changes.length === 1 ? '' : 's'}${had ? '; the confirmations and approvals were cleared' : ''}`, lines: changes,
  });
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, saved);
}

/**
 * Takes the computed lines again from their sources. HR's manual lines and overrides stay. If any figure changed, the
 * confirmations and approvals are cleared (the numbers are not the ones people confirmed).
 */
export async function recalculate(ctx, id, { version } = {}) {
  const s = await findSettlement(ctx, id);
  assertOpen(s, 'recalculating');
  if (version !== undefined && s.version !== version) throw ApiError.conflict('The lines were changed by someone else. Open the settlement again.', { version: s.version });
  const r = await Resignation.findOne({ tenantId: ctx.tenantId, _id: s.resignationId }).lean();
  if (!r) throw ApiError.notFound('The resignation of this settlement was not found');
  if (r.status !== 'approved') throw ApiError.conflict('The resignation of this settlement is not approved any more, so it can not be recalculated.');
  const settings = await getSettlementSettings(ctx);
  const calc = await calculate(ctx, r, settings, { today: today() });
  const current = s.lines.map((l) => l.toObject());
  const { lines, changes } = mergeRecalc(current, calc.lines);
  const changed = changes.length > 0 || r.lastDay !== s.lastDay;
  const now = new Date();
  const v = changed ? voiding(ctx, now) : { set: {}, unset: undefined, inc: undefined };
  const saved = await transition(ctx, s, {
    expect: sameOrder(s),
    set: { ...v.set, lines, totals: totalsOf(lines), lastDay: r.lastDay, calcAt: now, calcBy: ctx.userId }, unset: v.unset, inc: v.inc,
    type: 'recalculated', summary: changed ? `Recalculated: ${changes.length} line${changes.length === 1 ? '' : 's'} changed${s.status !== 'draft' ? '; the approvals were cleared' : ''}` : 'Recalculated: no figure changed',
    lines: changes,
  });
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, saved, { freshness: { calc, differences: [], stale: false, checkedAt: now } });
}

// =====================================================================================================
// Confirming and approving
// =====================================================================================================

const stateError = (s, what) => ApiError.conflict(
  s.status === 'cancelled' ? 'This settlement was cancelled.' : `${what} (this settlement is: ${statusLabel(s.status).toLowerCase()}).`,
);
const staleVersion = (s) => ApiError.conflict('The lines were changed by someone else. Open the settlement again and check the figures before you go on.', { version: s.version });

const notice = (s, title) => ({ type: 'hrms.settlement.approval', title, body: `${s.settlementNo} (${s.caseNo})`, link: link(s) });

/** One of the three separate confirmations. The third one moves the settlement to "verified" and tells the other HR people. */
export async function verify(ctx, id, { step, note, version }) {
  const s = await findSettlement(ctx, id);
  if (s.status !== 'draft') throw stateError(s, 'Confirmations are made while the settlement is a draft');
  if (s.version !== version) throw staleVersion(s);
  if (s.verification?.[step]?.at) throw ApiError.conflict('This confirmation is already made.');
  const label = VERIFY_STEPS.find((x) => x.key === step).label;
  let saved = await transition(ctx, s, {
    expect: { status: 'draft', version, [`verification.${step}.at`]: { $exists: false } },
    set: { [`verification.${step}`]: { by: ctx.userId, at: new Date(), ...(note ? { note } : {}) } },
    type: 'verified', summary: `Confirmed: ${label}`,
    conflict: 'This confirmation was made by someone else a moment ago, or the lines were changed. Open the settlement again.',
  });
  if (VERIFY_KEYS.every((k) => saved.verification?.[k]?.at)) {
    try {
      const all = Object.fromEntries(VERIFY_KEYS.map((k) => [`verification.${k}.at`, { $exists: true }]));
      saved = await transition(ctx, saved, {
        expect: { status: 'draft', version, ...all }, set: { status: 'verified' }, type: 'verified', summary: 'All three confirmations are in: waiting for HR approval',
      });
      // HR's approval comes first: the other HR people are asked (the Super Admin is asked at the next step, unless there is nobody else).
      const sas = new Set(await superAdminIds(ctx.tenantId));
      const others = await holders(ctx, saved, { except: saved.preparedBy });
      const askedNow = others.filter((id) => !sas.has(id));
      await tellHr(ctx, saved, notice(saved, 'A settlement needs your approval'), { to: askedNow.length ? askedNow : others });
    } catch (err) {
      if (err.status !== 409) throw err;
      saved = (await Settlement.findOne({ tenantId: ctx.tenantId, _id: s._id })) || saved; // another confirmation finished it first
    }
  }
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, saved);
}

/** HR approves (a person other than the one who prepared the figures; the Super Admin may). */
export async function hrApprove(ctx, id, { version }) {
  const s = await findSettlement(ctx, id);
  if (s.status !== 'verified') throw stateError(s, 'HR approval comes after all three confirmations');
  if (s.version !== version) throw staleVersion(s);
  if (String(s.preparedBy) === String(ctx.userId) && !isSuperAdmin(ctx)) {
    throw refuse('The person who prepared the figures cannot approve them. Ask another HR person or the Super Admin.');
  }
  await gate(ctx, s);
  const saved = await transition(ctx, s, {
    expect: { status: 'verified', version }, set: { status: 'hr_approved', hrApprovedBy: ctx.userId, hrApprovedAt: new Date() }, type: 'hr_approved', summary: 'HR approved: waiting for the Super Admin',
  });
  await tellHr(ctx, saved, notice(saved, 'A settlement needs your approval'), { to: (await superAdminIds(ctx.tenantId)).filter((i) => i !== String(ctx.userId)) });
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, saved);
}

/** The Super Admin's approval (and only theirs). */
export async function saApprove(ctx, id, { version }) {
  const s = await findSettlement(ctx, id);
  if (!isSuperAdmin(ctx)) throw refuse('Only the Super Admin gives this approval.');
  if (s.status !== 'hr_approved') throw stateError(s, 'The Super Admin approves after HR has');
  if (s.version !== version) throw staleVersion(s);
  await gate(ctx, s);
  const saved = await transition(ctx, s, {
    expect: { status: 'hr_approved', version }, set: { status: 'approved', saApprovedBy: ctx.userId, saApprovedAt: new Date() }, type: 'sa_approved', summary: 'The Super Admin approved: waiting for the payment',
  });
  await tellHr(ctx, saved, { type: 'hrms.settlement.approved', title: 'A settlement is approved: record the payment', body: `${saved.settlementNo} (${saved.caseNo})`, link: link(saved) }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, saved);
}

// =====================================================================================================
// Cancelling
// =====================================================================================================

/** Cancels a settlement that is not paid yet, with a reason. The statement in the vault (if one was made) is revoked. */
export async function cancel(ctx, id, { reason, version }) {
  const s = await findSettlement(ctx, id);
  assertOpen(s, 'cancelling');
  if (version !== undefined && s.version !== version) throw staleVersion(s);
  const saved = await transition(ctx, s, {
    expect: sameOrder(s), set: { status: 'cancelled', cancelled: { by: ctx.userId, at: new Date(), reason, from: s.status } },
    type: 'cancelled', summary: `Cancelled the settlement (it was: ${statusLabel(s.status).toLowerCase()})`,
  });
  if (saved.statement?.documentId) {
    try { await revokeDocument(ctx, String(saved.statement.documentId), { reason: 'The settlement was cancelled' }); } catch (err) {
      if (err.status !== 409 && err.status !== 404) logger.warn({ err }, 'settlement: the statement of a cancelled settlement was not revoked');
    }
  }
  await tellHr(ctx, saved, { type: 'hrms.settlement.cancelled', title: 'A settlement was cancelled', body: `${saved.settlementNo} (${saved.caseNo})`, link: link(saved) }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, saved);
}

export { unprocessable, directionOf };

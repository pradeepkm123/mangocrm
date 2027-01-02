import { Resignation } from './exit-models.js';
import { STATUSES as EXIT_STATUSES, REASONS, CLEARANCE_ITEMS, LIMITS as EXIT_LIMITS, statusLabel as exitStatusLabel, reasonLabel } from './exit-catalog.js';
import { selfFilter, today } from './exit-common.js';
import { noticeOf } from './exit-calc.js';
import { clearanceFor } from './exit-clearance.js';
import { Settlement } from './settlement-models.js';
import { STATUSES as SETTLEMENT_STATUSES, OPEN_STATUSES as SETTLEMENT_OPEN, PAID_STATUSES, NEGATIVE_NOTICE, statusLabel as settlementStatusLabel, modeLabel } from './settlement-catalog.js';
import { totalsOf } from './settlement-lines.js';
import { syncReleased } from './settlement.js';
import {
  effectiveBranch, dayRange, countBy, average, readCapped, limited, peopleRows, personCells, slicePage, branchUserIds, rupees,
} from './reports-common.js';
import { REPORT_LIMITS } from './reports-catalog.js';

/**
 * The exit-side reports (docs/HRMS_PLAN.md H7): resignations, the exit clearance and the full and final settlement.
 * Every one is built from the phase's own filter, so the leaver rule holds: an HR person who is leaving never finds
 * their own case, clearance or settlement here, in a count, a total or a CSV (`selfFilter`: the Super Admin alone has no
 * one above them and may read their own).
 */

const F = {
  from: { key: 'from', type: 'date', label: 'From' },
  to: { key: 'to', type: 'date', label: 'To' },
  branch: { key: 'branchId', type: 'id', label: 'Branch' },
};
const labelled = (counts, list, label) => list.map((k) => ({ key: k, label: label(k), count: counts[k] || 0 }));

/** The scope of the cases the caller may see: the company, not their own, and the branch they are held to or chose. */
async function caseScope(ctx, f, extra = {}) {
  const conds = [{ ...selfFilter(ctx) }];
  const branchId = effectiveBranch(ctx, f);
  if (branchId) conds.push({ userId: { $in: await branchUserIds(ctx, branchId) } });
  return { tenantId: ctx.tenantId, $and: conds, ...extra };
}

// =====================================================================================================
// Resignations
// =====================================================================================================

export const resignations = {
  key: 'resignations',
  // An entry of another person's export must not carry a count: the leaver's own case is in it and not in theirs (selfFilter), so the difference would tell an HR person who is leaving that their own exit exists (the rule of the ticket reports).
  noRowCountInAudit: true,
  title: 'Resignations',
  counts: 'Each resignation: its state, the dates, the notice days and whether the last working day has passed while the case is still open. Never a case of your own.',
  filters: [
    F.from, F.to, F.branch,
    { key: 'status', type: 'enum', label: 'Status', options: EXIT_STATUSES.map((s) => ({ key: s.key, label: s.label })) },
    { key: 'overdue', type: 'bool', label: 'Only overdue (last day passed, case open)' },
  ],
  columns: () => [
    { key: 'caseNo', label: 'Case' }, { key: 'employee', label: 'Employee' }, { key: 'employeeCode', label: 'Employee code' }, { key: 'department', label: 'Department' }, { key: 'branch', label: 'Branch' },
    { key: 'status', label: 'Status' }, { key: 'resignationDate', label: 'Resignation date' }, { key: 'lastWorkingDay', label: 'Last working day' }, { key: 'lastDayKind', label: 'Last day is' },
    { key: 'noticeDays', label: 'Notice days', type: 'number' }, { key: 'daysLeft', label: 'Days left', type: 'number' }, { key: 'noticeState', label: 'Notice' },
    { key: 'overdue', label: 'Overdue', type: 'bool' }, { key: 'noticeWaived', label: 'Notice waived', type: 'bool' }, { key: 'reason', label: 'Reason' }, { key: 'sample', label: 'Sample row', type: 'bool' },
  ],
  async run(ctx, f, paging) {
    const t = today();
    const filter = await caseScope(ctx, f, { ...(f.status ? { status: f.status } : {}) });
    const range = dayRange(f);
    if (range) filter.resignationDate = range;
    if (f.overdue === true) Object.assign(filter, { open: true, lastDay: { $lt: t } });
    const { rows: cases, truncated } = await readCapped(Resignation.find(filter)
      .select('caseNo userId status open resignationDate proposedLastDay confirmedLastDay lastDay noticeWaiver.newLastDay noticePeriodDays reasonCategory sample')
      .sort({ resignationDate: -1, _id: -1 }));
    const view = cases.map((c) => ({ c, n: noticeOf(c, t), overdue: c.open && c.lastDay < t }));
    const totals = {
      cases: view.length, open: view.filter((v) => v.c.open).length, overdue: view.filter((v) => v.overdue).length,
      averageNoticeDays: average(view.map((v) => v.c.noticePeriodDays)), waivedNotice: view.filter((v) => v.n.waived).length,
      byStatus: labelled(countBy(view, (v) => v.c.status), EXIT_STATUSES.map((s) => s.key), exitStatusLabel),
      byReason: labelled(countBy(view, (v) => v.c.reasonCategory), REASONS.map((r) => r.key), reasonLabel),
      sample: view.filter((v) => v.c.sample).length,
    };
    const slice = slicePage(view, paging);
    const names = await peopleRows(ctx, slice.map((v) => v.c.userId));
    const rows = slice.map(({ c, n, overdue }) => ({
      caseId: String(c._id), userId: String(c.userId), caseNo: c.caseNo, ...personCells(names, c.userId), status: exitStatusLabel(c.status), resignationDate: c.resignationDate,
      lastWorkingDay: n.lastDay, lastDayKind: n.kind, noticeDays: c.noticePeriodDays, daysLeft: n.daysLeft, noticeState: n.state, overdue, noticeWaived: n.waived,
      reason: reasonLabel(c.reasonCategory), sample: Boolean(c.sample),
    }));
    return { rows, total: view.length, totals, notes: truncated ? [`Only the first ${REPORT_LIMITS.readRows} cases were read. Narrow the report with a date range.`] : [], truncated };
  },
};

// =====================================================================================================
// Exit clearance
// =====================================================================================================

export const exitClearance = {
  key: 'exit_clearance',
  // An entry of another person's export must not carry a count: the leaver's own case is in it and not in theirs (selfFilter), so the difference would tell an HR person who is leaving that their own exit exists (the rule of the ticket reports).
  noRowCountInAudit: true,
  title: 'Exit clearance',
  counts: 'The clearance items still pending on open resignations, counted per case or per responsible approver. What an item is now is worked out when the report runs (the asset register, the open work, the interview). Never a case of your own.',
  filters: [
    F.branch,
    { key: 'by', type: 'enum', label: 'Count per', options: [{ key: 'case', label: 'Case' }, { key: 'approver', label: 'Responsible approver' }] },
    { key: 'item', type: 'enum', label: 'Only this item', options: CLEARANCE_ITEMS.map((i) => ({ key: i.key, label: i.label })) },
    { key: 'approverId', type: 'id', label: 'Only this approver' },
  ],
  columns: (f) => (f.by === 'approver'
    ? [
      { key: 'approver', label: 'Responsible approver' }, { key: 'pendingItems', label: 'Pending items', type: 'number' }, { key: 'cases', label: 'Cases', type: 'number' },
      { key: 'earliestLastDay', label: 'Earliest last working day' }, { key: 'items', label: 'Items' },
    ]
    : [
      { key: 'caseNo', label: 'Case' }, { key: 'employee', label: 'Employee' }, { key: 'employeeCode', label: 'Employee code' }, { key: 'branch', label: 'Branch' }, { key: 'status', label: 'Status' },
      { key: 'lastWorkingDay', label: 'Last working day' }, { key: 'pending', label: 'Pending', type: 'number' }, { key: 'done', label: 'Done', type: 'number' }, { key: 'of', label: 'Items', type: 'number' },
      { key: 'pendingItems', label: 'Pending items' }, { key: 'approvers', label: 'Responsible approvers' },
    ]),
  async run(ctx, f, paging) {
    const filter = await caseScope(ctx, f, { open: true });
    const cases = await readCappedCases(Resignation.find(filter).select('caseNo userId status lastDay').sort({ lastDay: 1, _id: 1 }));
    const clearance = await clearanceFor(ctx, cases, { detail: false });
    const names = await peopleRows(ctx, cases.map((c) => c.userId));
    const NONE = { id: null, name: 'No approver set' };
    const perCase = [];
    const perApprover = new Map();
    const perItem = Object.fromEntries(CLEARANCE_ITEMS.map((i) => [i.key, 0]));
    for (const c of cases) {
      const cl = clearance.get(String(c._id));
      const pending = cl.items.filter((i) => i.status === 'pending' && (!f.item || i.key === f.item) && (!f.approverId || String(i.approver?.id || '') === f.approverId));
      for (const i of pending) {
        perItem[i.key] += 1;
        const who = i.approver || NONE;
        const key = who.id || 'none';
        const slot = perApprover.get(key) || { id: who.id, name: who.name, pending: 0, cases: new Set(), earliest: c.lastDay, items: new Set() };
        slot.pending += 1; slot.cases.add(String(c._id)); slot.items.add(i.label);
        if (c.lastDay < slot.earliest) slot.earliest = c.lastDay;
        perApprover.set(key, slot);
      }
      if (!pending.length) continue;
      perCase.push({ c, cl, pending });
    }
    const approvers = [...perApprover.values()].sort((a, b) => b.pending - a.pending || a.name.localeCompare(b.name));
    const totals = {
      openCases: cases.length, casesWithPending: perCase.length, pendingItems: perCase.reduce((n, r) => n + r.pending.length, 0),
      byItem: CLEARANCE_ITEMS.map((i) => ({ key: i.key, label: i.label, pending: perItem[i.key] })),
      byApprover: approvers.map((a) => ({ id: a.id, name: a.name, pendingItems: a.pending, cases: a.cases.size })),
    };
    const truncated = cases.length >= EXIT_LIMITS.clearanceCases;
    const notes = truncated ? [`Only the ${EXIT_LIMITS.clearanceCases} open cases with the nearest last working day were read.`] : [];
    if (f.by === 'approver') {
      const rows = slicePage(approvers, paging).map((a) => ({ approverId: a.id, approver: a.name, pendingItems: a.pending, cases: a.cases.size, earliestLastDay: a.earliest, items: [...a.items].join('; ') }));
      return { rows, total: approvers.length, totals, notes, truncated };
    }
    const slice = slicePage(perCase, paging);
    const rows = slice.map(({ c, cl, pending }) => ({
      caseId: String(c._id), userId: String(c.userId), caseNo: c.caseNo, ...personCells(names, c.userId), status: exitStatusLabel(c.status), lastWorkingDay: c.lastDay,
      pending: pending.length, done: cl.progress.completed, of: cl.progress.total, pendingItems: pending.map((i) => i.label).join('; '),
      approvers: [...new Set(pending.map((i) => i.approver?.name || NONE.name))].join('; '),
    }));
    return { rows, total: perCase.length, totals, notes, truncated };
  },
};

/** The open cases of a clearance report: at most as many as the clearance list reads. */
function readCappedCases(query) {
  return limited(query.limit(EXIT_LIMITS.clearanceCases)).lean();
}

// =====================================================================================================
// Settlement
// =====================================================================================================

const FINANCE_STATES = ['pending', 'posted', 'not_needed', 'billing_off', 'failed'];
const paidOf = (s) => PAID_STATUSES.includes(s.status);

export const settlements = {
  key: 'settlements',
  // An entry of another person's export must not carry a count: the leaver's own case is in it and not in theirs (selfFilter), so the difference would tell an HR person who is leaving that their own exit exists (the rule of the ticket reports).
  noRowCountInAudit: true,
  title: 'Full and final settlements',
  counts: 'Each settlement: the final salary, the earnings, the deductions and the net (always added up from its lines), where it stands, whether it is paid, and what Finance recorded. Never a settlement of your own. It shows amounts, so every look at it is recorded.',
  filters: [
    F.from, F.to, F.branch,
    { key: 'status', type: 'enum', label: 'Status', options: SETTLEMENT_STATUSES.map((s) => ({ key: s.key, label: s.label })) },
    { key: 'paid', type: 'enum', label: 'Payment', options: [{ key: 'paid', label: 'Paid' }, { key: 'unpaid', label: 'Not paid yet (open settlements)' }] },
    { key: 'finance', type: 'enum', label: 'Finance', options: FINANCE_STATES.map((k) => ({ key: k, label: k.replace(/_/g, ' ') })) },
  ],
  audited: true,
  columns: () => [
    { key: 'settlementNo', label: 'Settlement' }, { key: 'caseNo', label: 'Case' }, { key: 'employee', label: 'Employee' }, { key: 'employeeCode', label: 'Employee code' }, { key: 'branch', label: 'Branch' },
    { key: 'status', label: 'Status' }, { key: 'lastDay', label: 'Last working day' }, { key: 'finalSalary', label: 'Final salary (Rs)', type: 'number' }, { key: 'earnings', label: 'Earnings (Rs)', type: 'number' },
    { key: 'deductions', label: 'Deductions (Rs)', type: 'number' }, { key: 'net', label: 'Net (Rs)', type: 'number' }, { key: 'direction', label: 'Direction' },
    { key: 'paid', label: 'Paid', type: 'bool' }, { key: 'paymentDate', label: 'Payment date' }, { key: 'paymentMode', label: 'Payment mode' }, { key: 'finance', label: 'Finance' },
    { key: 'hrApproved', label: 'HR approved', type: 'bool' }, { key: 'superAdminApproved', label: 'Super Admin approved', type: 'bool' }, { key: 'sample', label: 'Sample row', type: 'bool' },
  ],
  async run(ctx, f, paging) {
    const base = await caseScope(ctx, f);
    await syncReleased(ctx, { ...selfFilter(ctx) }); // a statement released in the documents area moves its settlement on, as the settlement list does
    const filter = { ...base };
    const allowed = f.paid === 'paid' ? PAID_STATUSES : f.paid === 'unpaid' ? SETTLEMENT_OPEN : null;
    if (f.status) filter.status = allowed && !allowed.includes(f.status) ? { $in: [] } : f.status;
    else if (allowed) filter.status = { $in: allowed };
    if (f.finance) filter['payment.financeState'] = f.finance;
    const range = dayRange(f);
    if (range) filter.lastDay = range;
    const { rows: found, truncated } = await readCapped(Settlement.find(filter)
      .select('settlementNo caseNo userId status lastDay lines.side lines.topic lines.amountPaise payment.date payment.mode payment.financeState payment.direction hrApprovedAt saApprovedAt sample')
      .sort({ createdAt: -1, _id: -1 }));
    const view = found.map((s) => {
      const t = totalsOf(s.lines || []);
      const finalSalaryPaise = (s.lines || []).filter((l) => l.side === 'earning' && l.topic === 'salary').reduce((n, l) => n + l.amountPaise, 0);
      return { s, t, finalSalaryPaise };
    });
    const live = view.filter((v) => v.s.status !== 'cancelled');
    const sum = (list, k) => list.reduce((n, v) => n + v.t[k], 0);
    const paid = live.filter((v) => paidOf(v.s));
    const unpaid = live.filter((v) => !paidOf(v.s));
    const withPayment = view.filter((v) => v.s.payment?.date);
    const totals = {
      settlements: view.length, paid: paid.length, unpaid: unpaid.length, cancelled: view.length - live.length,
      byStatus: labelled(countBy(view, (v) => v.s.status), SETTLEMENT_STATUSES.map((s) => s.key), settlementStatusLabel),
      earningsPaise: sum(live, 'earningsPaise'), deductionsPaise: sum(live, 'deductionsPaise'), netPaise: sum(live, 'netPaise'),
      finalSalaryPaise: live.reduce((n, v) => n + v.finalSalaryPaise, 0),
      paidNetPaise: sum(paid, 'netPaise'), unpaidNetPaise: sum(unpaid, 'netPaise'),
      finance: FINANCE_STATES.map((k) => ({ key: k, count: withPayment.filter((v) => (v.s.payment.financeState || 'pending') === k).length })),
      sample: view.filter((v) => v.s.sample).length,
      note: 'Totals leave out cancelled settlements. A negative net is an amount the employee owes: MangoFlo does not collect it.',
    };
    const notes = [];
    if (view.some((v) => v.t.netPaise < 0)) notes.push(NEGATIVE_NOTICE);
    if (truncated) notes.push(`Only the first ${REPORT_LIMITS.readRows} settlements were read. Narrow the report with a date range.`);
    const slice = slicePage(view, paging);
    const names = await peopleRows(ctx, slice.map((v) => v.s.userId));
    const rows = slice.map(({ s, t, finalSalaryPaise }) => ({
      settlementId: String(s._id), userId: String(s.userId), settlementNo: s.settlementNo, caseNo: s.caseNo, ...personCells(names, s.userId), status: settlementStatusLabel(s.status), lastDay: s.lastDay,
      finalSalary: rupees(finalSalaryPaise), earnings: rupees(t.earningsPaise), deductions: rupees(t.deductionsPaise), net: rupees(t.netPaise),
      direction: t.netPaise > 0 ? 'to employee' : t.netPaise < 0 ? 'from employee' : 'nil', paid: paidOf(s), paymentDate: s.payment?.date || '',
      paymentMode: s.payment?.mode ? modeLabel(s.payment.mode) : '', finance: s.payment?.date ? (s.payment.financeState || 'pending').replace(/_/g, ' ') : '',
      hrApproved: Boolean(s.hrApprovedAt), superAdminApproved: Boolean(s.saApprovedAt), sample: Boolean(s.sample),
    }));
    return { rows, total: view.length, totals, notes, truncated };
  },
};

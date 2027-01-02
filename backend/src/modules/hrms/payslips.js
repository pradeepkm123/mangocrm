import mongoose from 'mongoose';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { saveFile } from '../../services/files.service.js';
import { sha256Buffer } from '../../utils/crypto.js';
import { escapeRegex, parsePaging, pageMeta } from '../../utils/query.js';
import { PayrollRun, Payslip } from '../hr/models.js';
import { monthLabel, currentMonth } from '../hr/calendar.js';
import { refreshHr, sid } from './common.js';
import { DOC_PURPOSE } from './documents-catalog.js';
import { EmployeeDocument } from './documents-models.js';
import { pushVersion, dropFile, versionOf, logAccess } from './documents.js';
import { loadLetterhead } from './documents-pdf.js';
import { renderPayslipPdf } from './payslips-pdf.js';

/**
 * Payslip files (docs/HRMS_PLAN.md H3). From a FINALISED payroll month HR makes one PDF per employee into the
 * vault. The figures come only from the stored payslip snapshot (earnings, deductions, adjustments, earned,
 * additions, totalDeductions, net, attendance, employee, the masked bank): nothing is recalculated, a figure the
 * snapshot does not carry is left out, and payroll itself is never touched. Making them again adds a version
 * only when the snapshot has changed (a hash of what is printed decides). Finance's payroll.manage does not give
 * access to these files; only hrms.manage does.
 */

const KIND = 'EmployeeDocument';
const STATUTORY = ['pf', 'esi', 'pt', 'tds'];
const INCENTIVES = ['bonus', 'reimbursement'];
const LABEL = { basic: 'Basic salary', hra: 'House rent allowance (HRA)', allowances: 'Other allowances' };
const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
const sum = (lines) => lines.reduce((t, l) => t + l.amount, 0);
const plain = (s) => (typeof s?.toObject === 'function' ? s.toObject() : s);

/** The payment date of a run, when payroll recorded one (a YYYY-MM-DD `paidOn`). The run records none today, so the line is left out. */
export function paymentDateOf(run) {
  const v = typeof run?.get === 'function' ? run.get('paidOn') : run?.paidOn;
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

/**
 * What a payslip prints, mapped from the stored snapshot to the brief's lines (4.4):
 *  - earnings: basic salary, house rent allowance, other allowances (structured pay) or the salary of the month
 *    (monthly pay), overtime, and incentives (bonuses and reimbursements), each as the snapshot has it; then
 *    gross earnings (earned + additions, only when the lines add up to it);
 *  - statutory deductions: provident fund, ESI, professional tax, tax (TDS);
 *  - approved additional deductions: leave and permission cuts, advances, petrol advances, advance recoveries
 *    and the approved deductions of the month;
 *  - total deductions, net salary and the payment date (when payroll recorded one).
 */
export function payslipModel(slip, run) {
  const s = plain(slip);
  const lines = (list) => (list || []).filter((l) => num(l.amount) !== null).map((l) => ({ key: l.key, label: String(l.label || l.key), amount: l.amount }));
  const earnings = lines(s.earnings).map((l) => ({ ...l, label: LABEL[l.key] || l.label, incentive: INCENTIVES.includes(l.key) }));
  const deductions = lines(s.deductions);
  const statutory = deductions.filter((l) => STATUTORY.includes(l.key));
  const additional = deductions.filter((l) => !STATUTORY.includes(l.key));
  const earned = num(s.earned);
  const additions = num(s.additions);
  const totalDeductions = num(s.totalDeductions);
  const gross = earned !== null && additions !== null && sum(earnings) === earned + additions ? earned + additions : null;
  // A subtotal is printed only when the lines add up to the stored total; otherwise the lines stand alone.
  const reconciles = totalDeductions !== null && sum(deductions) === totalDeductions;
  const b = s.bank || {};
  return {
    employee: { name: s.employee?.name || '', code: s.employee?.employeeCode || '', title: s.employee?.title || '', branch: s.employee?.branchName || '', joinDate: s.employee?.joinDate || '' },
    attendance: { daysInMonth: num(s.attendance?.daysInMonth), paidDays: num(s.attendance?.paidDays), lopDays: num(s.attendance?.lopDays) },
    earnings, grossEarnings: gross,
    statutory: { lines: statutory, total: reconciles ? sum(statutory) : null },
    additional: { lines: additional, total: reconciles ? sum(additional) : null },
    totalDeductions, net: num(s.net),
    bank: b.bankName || b.last4 ? { bankName: b.bankName || '', masked: b.last4 ? `XXXX${b.last4}` : '' } : null,
    paymentDate: paymentDateOf(run),
  };
}

/** A hash of everything a payslip prints and of the adjustments behind it: the same snapshot gives the same hash. */
export function snapshotHash(slip, run) {
  const s = plain(slip);
  const keep = {
    month: s.month, userId: String(s.userId), employee: s.employee && { name: s.employee.name, title: s.employee.title, employeeCode: s.employee.employeeCode, joinDate: s.employee.joinDate, branchName: s.employee.branchName },
    attendance: s.attendance, earnings: s.earnings, deductions: s.deductions, adjustments: (s.adjustments || []).map((a) => ({ kind: a.kind, amount: a.amount, reason: a.reason })),
    earned: s.earned, additions: s.additions, totalDeductions: s.totalDeductions, net: s.net, bank: s.bank && { bankName: s.bank.bankName, last4: s.bank.last4 }, paymentDate: paymentDateOf(run),
  };
  return sha256Buffer(Buffer.from(JSON.stringify(keep)));
}

async function finalisedMonth(ctx, month) {
  if (month > currentMonth()) throw ApiError.badRequest('That month has not started yet');
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (!run || run.status !== 'finalised') throw ApiError.conflict(`Payroll for ${monthLabel(month)} is not finalised. Payslip files are made only from a finalised month.`);
  const slips = (await Payslip.find({ tenantId: ctx.tenantId, month, status: 'finalised' }).sort({ 'employee.name': 1 })).map(plain);
  if (!slips.length) throw ApiError.conflict(`There are no payslips in ${monthLabel(month)}.`);
  return { run, slips };
}

const titleOf = (month) => `Payslip - ${monthLabel(month)}`;

/** Makes (or makes again) one employee's payslip file. Returns what happened. */
async function makeOne(ctx, { slip, run, existing, month, letterhead }) {
  const hash = snapshotHash(slip, run);
  if (existing && existing.payslipHash === hash && existing.status !== 'revoked') return { status: 'unchanged', doc: existing };
  const { buffer, lossy } = await renderPayslipPdf(ctx, { model: payslipModel(slip, run), monthLabel: monthLabel(month), letterhead });
  const n = (existing?.currentVersion || 0) + 1;
  const name = `payslip-${month}-${(slip.employee?.employeeCode || String(slip.userId)).replace(/[^A-Za-z0-9_-]/g, '')}-v${n}.pdf`;
  if (existing) {
    const file = await saveFile(ctx, { buffer, name, mime: 'application/pdf', purpose: DOC_PURPOSE, ref: { kind: KIND, id: existing._id } });
    const saved = await pushVersion(ctx, existing, { file, version: versionOf(file, buffer, { final: true, note: `Payroll snapshot changed${lossy ? ` (${lossy} letters shown as ?)` : ''}` }), status: 'approved', set: { payslipHash: hash } });
    return { status: 'new_version', doc: saved, lossy };
  }
  const docId = new mongoose.Types.ObjectId();
  const file = await saveFile(ctx, { buffer, name, mime: 'application/pdf', purpose: DOC_PURPOSE, ref: { kind: KIND, id: docId } });
  try {
    const doc = await EmployeeDocument.create({
      _id: docId, tenantId: ctx.tenantId, userId: slip.userId, type: 'payslip', title: titleOf(month), period: month, status: 'approved', source: 'payslip', payslipHash: hash,
      versions: [{ ...versionOf(file, buffer, { final: true, note: lossy ? `${lossy} letters shown as ?` : undefined }), n: 1, createdAt: new Date(), createdBy: ctx.userId }], currentVersion: 1, createdBy: ctx.userId, updatedBy: ctx.userId,
    });
    return { status: 'created', doc, lossy };
  } catch (err) {
    await dropFile(file);
    // Two people pressed the button together: the other one made the file; this one has nothing to add.
    if (err?.code === 11000) return { status: 'unchanged', doc: await EmployeeDocument.findOne({ tenantId: ctx.tenantId, userId: slip.userId, type: 'payslip', period: month }) };
    throw err;
  }
}

/**
 * Makes the payslip files of a finalised payroll month: one per employee, idempotent per (employee, month). A
 * second press adds a version only for the payslips whose snapshot changed (a reopened and finalised month).
 */
export async function generate(ctx, { month }) {
  const { run, slips } = await finalisedMonth(ctx, month);
  const letterhead = await loadLetterhead(ctx);
  const existing = new Map((await EmployeeDocument.find({ tenantId: ctx.tenantId, type: 'payslip', period: month })).map((d) => [String(d.userId), d]));
  const result = { month, label: monthLabel(month), created: 0, newVersions: 0, unchanged: 0, failed: [], items: [] };
  for (const slip of slips) {
    try {
      const r = await makeOne(ctx, { slip, run, existing: existing.get(String(slip.userId)), month, letterhead });
      if (r.status === 'created') result.created += 1;
      else if (r.status === 'new_version') result.newVersions += 1;
      else result.unchanged += 1;
      if (r.status !== 'unchanged') await logAccess(ctx, r.doc, 'generate', { versionN: r.doc.currentVersion, note: `payslip ${month}` });
      result.items.push({ userId: sid(slip.userId), name: slip.employee?.name || null, status: r.status, documentId: sid(r.doc), version: r.doc.currentVersion, ...(r.lossy ? { lossyLetters: r.lossy } : {}) });
    } catch (err) {
      result.failed.push({ userId: sid(slip.userId), name: slip.employee?.name || null, reason: err?.message || 'could not be made' });
    }
  }
  await audit(ctx, 'hrms.payslip.generate', {
    entity: 'PayrollRun', entityId: run._id,
    summary: `Made payslip files for ${monthLabel(month)}: ${result.created} new, ${result.newVersions} new versions, ${result.unchanged} unchanged${result.failed.length ? `, ${result.failed.length} failed` : ''}`,
  });
  await refreshHr(ctx);
  return result;
}

/** Each employee of a month with the state of their payslip file: none, current, outdated (the snapshot changed since) or revoked. No amounts. */
export async function list(ctx, { month, q, status, page, limit }) {
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  const finalised = run?.status === 'finalised';
  const base = { month, label: monthLabel(month), finalised, canGenerate: finalised };
  if (!finalised) return { data: { ...base, summary: { employees: 0, none: 0, current: 0, outdated: 0, revoked: 0 }, items: [] }, meta: pageMeta(0, parsePaging({ page, limit })) };
  const slips = (await Payslip.find({ tenantId: ctx.tenantId, month, status: 'finalised' }).sort({ 'employee.name': 1 })).map(plain);
  const docs = new Map((await EmployeeDocument.find({ tenantId: ctx.tenantId, type: 'payslip', period: month })).map((d) => [String(d.userId), d]));
  const rx = q ? new RegExp(escapeRegex(q), 'i') : null;
  const rows = slips.map((s) => {
    const d = docs.get(String(s.userId));
    let state = 'none';
    if (d) state = d.status === 'revoked' ? 'revoked' : d.payslipHash === snapshotHash(s, run) ? 'current' : 'outdated';
    const cur = d?.versions.find((v) => v.n === d.currentVersion);
    return {
      userId: sid(s.userId), name: s.employee?.name || '', employeeCode: s.employee?.employeeCode || null, title: s.employee?.title || null, branch: s.employee?.branchName || null,
      state, documentId: d ? sid(d) : null, documentStatus: d?.status || null, version: d?.currentVersion || null, generatedAt: cur?.createdAt || null, releasedAt: d?.releasedAt || null,
    };
  });
  const summary = { employees: rows.length, none: 0, current: 0, outdated: 0, revoked: 0 };
  for (const r of rows) summary[r.state] += 1;
  const shown = rows.filter((r) => (!status || r.state === status) && (!rx || rx.test(r.name) || rx.test(r.employeeCode || '')));
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  return { data: { ...base, summary, items: shown.slice(paging.skip, paging.skip + paging.limit) }, meta: pageMeta(shown.length, paging) };
}


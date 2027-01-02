import mongoose from 'mongoose';
import { User, Role, Tenant, PayAdjustment } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId } from '../../middleware/auth.js';
import { assertTenantUser, toCsv, branchPeopleIds } from '../../services/helpers.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { addPayAdjustment } from '../../services/stock.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { encrypt, decrypt } from '../../utils/crypto.js';
import { sendMail, mailConfigured } from '../../utils/mailer.js';
import { pushConfigured } from '../push/index.js';
import { writeWithFreeCode } from '../hrms/employee-code.js';
import { HrProfile, PayrollRun, Payslip, Advance } from './models.js';
import { payrollChanged } from './live.js';
import { attSettings, currentMonth, monthBounds, monthLabel, loadPeriod, buildDays, summarise, todayYmd, assertOpen, toMin } from './calendar.js';
import { PAY_DEFAULTS, RULE_DEFAULTS, computeSlip, computeMonthly, overtimeFromDays, tdsModeOf } from './pay-calc.js';

export { PAY_DEFAULTS, RULE_DEFAULTS, computeSlip, computeMonthly, ptFor } from './pay-calc.js';

// Live refresh: the people who run pay, and the employees a change is about (hr/live.js); never the whole company.
const changed = (ctx, people) => payrollChanged(ctx, people);
const slipOwners = async (ctx, month) => Payslip.distinct('userId', { tenantId: ctx.tenantId, month });
const rs = (paise) => `₹${(Math.round(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const r1 = (n) => Math.round(n * 10) / 10;
const dayLabel = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const STAT_KEYS = ['pf', 'esi', 'pt', 'tds'];
const sumBy = (lines, keys) => (lines || []).filter((d) => keys.includes(d.key)).reduce((t, d) => t + d.amount, 0);

// ---------- Deduction rates ----------
export const PAY_KEY = 'payroll.rules';

/**
 * The organization's deduction rates over the defaults. Slabs saved before PT slabs became
 * half-yearly were "monthly gross → monthly PT"; scaling both columns by 6 keeps their result.
 */
export async function paySettings(ctx) {
  const saved = await getSetting(ctx, PAY_KEY, {});
  const out = { ...PAY_DEFAULTS, ...saved };
  if (saved.ptSlabs && saved.ptVersion !== 2) {
    out.ptSlabs = saved.ptSlabs.map((s) => ({ upTo: s.upTo == null ? null : s.upTo * 6, amount: s.amount * 6 }));
    out.ptMode = 'monthly';
  }
  delete out.ptVersion;
  return out;
}

export async function updatePaySettings(ctx, input) {
  const next = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  if (next.ptSlabs) {
    const open = next.ptSlabs.filter((s) => s.upTo === null);
    if (open.length > 1) throw ApiError.badRequest('Only the last slab can have no upper limit');
    next.ptSlabs = [...next.ptSlabs].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
    next.ptVersion = 2;
  }
  await setSetting(ctx, PAY_KEY, next);
  await audit(ctx, 'payroll.settings', { entity: 'Setting', summary: 'Updated payroll deduction rates', changes: Object.keys(next).filter((k) => k !== 'ptVersion') });
  changed(ctx);
  return paySettings(ctx);
}

// ---------- Employee profiles (salary, rules, bank, dates) ----------
/** Older profiles have no mode: those with a basic are structured, the rest monthly. */
export const salaryMode = (s = {}) => s.mode || (s.basic > 0 ? 'structured' : 'monthly');

/** The person's pay rules with defaults for anything not saved. */
export function rulesOf(p) {
  const r = p?.payRules || {};
  return {
    freeLeaveDays: r.freeLeaveDays ?? RULE_DEFAULTS.freeLeaveDays,
    freePermissions: r.freePermissions ?? RULE_DEFAULTS.freePermissions,
    overtimePerHour: r.overtimePerHour ?? RULE_DEFAULTS.overtimePerHour,
  };
}

/** Per-person shift and week-off rules, when the attendance module stores them on the profile. */
function attendanceRulesOf(p) {
  const raw = typeof p?.get === 'function' ? p.get('attendanceRules') : p?.attendanceRules;
  if (!raw) return {};
  return typeof raw.toObject === 'function' ? raw.toObject() : raw;
}

export function profilePublic(p) {
  if (!p) return null;
  const s = p.salary || {};
  const b = p.bank || {};
  return {
    employeeCode: p.employeeCode || null, dob: p.dob || null, joinDate: p.joinDate || null,
    salary: {
      mode: salaryMode(s), monthly: s.monthly || 0,
      basic: s.basic || 0, hra: s.hra || 0, allowances: s.allowances || 0, gross: s.gross || 0,
      pfEnabled: !!s.pfEnabled, pfCapped: s.pfCapped !== false, esiEnabled: !!s.esiEnabled, ptEnabled: !!s.ptEnabled,
      tds: s.tds || 0, tdsMode: tdsModeOf(s),
    },
    rules: rulesOf(p),
    bank: { accountName: b.accountName || null, bankName: b.bankName || null, accountMasked: b.last4 ? `XXXX${b.last4}` : null, ifsc: b.ifsc || null, branch: b.branch || null, upi: b.upi || null },
    updatedAt: p.updatedAt,
  };
}

export async function employees(ctx) {
  // The topbar branch switcher narrows the list to that branch's people.
  const people = await branchPeopleIds(ctx);
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', ...(people ? { _id: { $in: people } } : {}) }).sort({ name: 1 }).select('name title email photoFileId');
  const profiles = await HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) } });
  const by = new Map(profiles.map((p) => [String(p.userId), p]));
  return users.map((u) => ({ user: { id: String(u._id), name: u.name, title: u.title, email: u.email, photoUrl: u.photoUrl }, profile: profilePublic(by.get(String(u._id))) }));
}

/** One member's pay profile (Team → Edit member). */
export async function employee(ctx, userId) {
  const user = await User.findOne({ tenantId: ctx.tenantId, _id: assertId(userId) }).select('name title email');
  if (!user) throw ApiError.notFound('Member not found');
  const p = await HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id });
  return { user: { id: String(user._id), name: user.name, title: user.title, email: user.email }, profile: profilePublic(p), defaults: RULE_DEFAULTS };
}

const defined = (o = {}) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export async function upsertEmployee(ctx, userId, input) {
  const user = await assertTenantUser(ctx, userId, 'Employee');
  const p = (await HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id }).select('+bank.accountEnc')) || new HrProfile({ tenantId: ctx.tenantId, userId: user._id });
  const before = { gross: p.salary?.gross || 0, mode: salaryMode(p.salary || {}), account: p.bank?.last4 || null, code: p.employeeCode || null };
  if (input.employeeCode !== undefined) p.employeeCode = input.employeeCode;
  if (input.dob !== undefined) {
    if (input.dob && input.dob > todayYmd()) throw ApiError.badRequest('Date of birth cannot be in the future');
    p.dob = input.dob || undefined;
  }
  if (input.joinDate !== undefined) p.joinDate = input.joinDate || undefined;
  if (input.salary) {
    const s = input.salary;
    const prev = p.salary || {};
    const next = {
      mode: prev.mode, monthly: prev.monthly || 0, basic: prev.basic || 0, hra: prev.hra || 0, allowances: prev.allowances || 0,
      pfEnabled: !!prev.pfEnabled, pfCapped: prev.pfCapped !== false, esiEnabled: !!prev.esiEnabled, ptEnabled: !!prev.ptEnabled,
      tds: prev.tds || 0, tdsMode: prev.tdsMode,
      ...defined(s),
    };
    const structuredSent = s.basic !== undefined || s.hra !== undefined || s.allowances !== undefined;
    next.mode = s.mode || (s.monthly !== undefined ? 'monthly' : structuredSent ? 'structured' : salaryMode(prev));
    if (s.tdsMode === undefined && s.tds !== undefined) next.tdsMode = s.tds > 0 ? 'fixed' : 'none';
    next.tdsMode = tdsModeOf(next);
    if (next.tdsMode !== 'fixed') next.tds = 0;
    next.gross = next.mode === 'monthly' ? next.monthly : next.basic + next.hra + next.allowances;
    p.salary = next;
  }
  if (input.rules) {
    const prev = p.payRules || {};
    p.payRules = { freeLeaveDays: prev.freeLeaveDays, freePermissions: prev.freePermissions, overtimePerHour: prev.overtimePerHour, ...defined(input.rules) };
  }
  if (input.bank) {
    // Non-secret fields are replaced as sent; the account number is write-only (omit = keep, '' = remove).
    const { accountNumber, accountName, bankName, ifsc, branch, upi } = input.bank;
    const prev = p.toObject().bank || {};
    const bank = { accountName, bankName, ifsc, branch, upi, accountEnc: prev.accountEnc, last4: prev.last4 };
    if (accountNumber === '') { bank.accountEnc = undefined; bank.last4 = undefined; }
    else if (accountNumber) { bank.accountEnc = encrypt(accountNumber); bank.last4 = accountNumber.slice(-4); }
    p.bank = bank;
  }
  p.updatedBy = ctx.userId;
  // A code is one person's (hrms/employee-code.js, the same rule and lock as the HR directory): a code someone else has is a 409, and the check and the save are one step.
  if (p.employeeCode && p.employeeCode !== before.code) await writeWithFreeCode(ctx, user._id, p.employeeCode, () => p.save()); else await p.save();
  const after = { gross: p.salary?.gross || 0, mode: salaryMode(p.salary || {}), account: p.bank?.last4 || null, code: p.employeeCode || null };
  await audit(ctx, 'payroll.employee_update', {
    entity: 'HrProfile', entityId: p._id, summary: `Updated HR profile of ${user.name}`,
    changes: {
      ...(before.gross !== after.gross ? { gross: { from: before.gross, to: after.gross } } : {}),
      ...(before.mode !== after.mode ? { salaryMode: { from: before.mode, to: after.mode } } : {}),
      ...(before.account !== after.account ? { bankAccount: { from: before.account ? `XXXX${before.account}` : null, to: after.account ? `XXXX${after.account}` : null } } : {}),
      ...(before.code !== after.code ? { employeeCode: { from: before.code, to: after.code } } : {}),
      ...(input.rules ? { rules: rulesOf(p) } : {}),
    },
  });
  changed(ctx);
  return { user: { id: String(user._id), name: user.name }, profile: profilePublic(p) };
}

// ---------- Advances in a month ----------
/** What one advance takes from `month`'s salary, given its recoveries in other months. */
function dueIn(a, month, recs) {
  const rows = recs.filter((r) => String(r.ref.id) === String(a._id));
  const current = rows.find((r) => r.month === month) || null;
  const elsewhere = rows.filter((r) => r.month !== month).reduce((s, r) => s + r.amount, 0);
  const due = a.status === 'active' && month >= a.startMonth ? Math.min(a.perMonth, Math.max(0, a.amount - elsewhere)) : 0;
  return { advance: a, due, current, rows };
}

async function recoveriesOf(ctx, advances) {
  if (!advances.length) return [];
  return PayAdjustment.find({ tenantId: ctx.tenantId, kind: 'advance_recovery', 'ref.kind': 'Advance', 'ref.id': { $in: advances.map((a) => a._id) } });
}

/** Each advance of these people with the amount it takes from `month` (same rule as the recovery ledger). */
export async function advanceDues(ctx, month, userIds) {
  const advances = await Advance.find({ tenantId: ctx.tenantId, userId: { $in: userIds } }).sort({ givenOn: 1, createdAt: 1 });
  const recs = await recoveriesOf(ctx, advances);
  return advances.map((a) => dueIn(a, month, recs));
}

export const advanceTitle = (a) => (a.kind === 'petrol' ? 'Petrol advance' : 'Advance');
function advanceLabel(a, due) {
  const part = due < a.amount ? ` (${rs(due)} of ${rs(a.amount)})` : '';
  return `${advanceTitle(a)} · ${dayLabel(a.givenOn)}${part}${a.ref?.label ? ` · ${a.ref.label}` : ''}`;
}

/** Make the month's advance_recovery PayAdjustments match each advance's plan (drafts only). */
export async function syncAdvanceRecoveries(ctx, month, userIds) {
  for (const { advance: a, due, current } of await advanceDues(ctx, month, userIds)) {
    if (due > 0 && !current) {
      await addPayAdjustment(ctx, { userId: a.userId, month, kind: 'advance_recovery', amount: due, reason: `${advanceTitle(a)} of ${rs(a.amount)} given ${a.givenOn}`, ref: { kind: 'Advance', id: a._id, label: `${advanceTitle(a)} ${a.givenOn}` } });
    } else if (due > 0 && current.amount !== due) {
      current.amount = due;
      await current.save();
    } else if (!due && current) {
      current.deletedAt = new Date(); current.deletedBy = ctx.userId;
      await current.save();
    }
  }
}

// ---------- The month's slips ----------
async function branchNames(ctx, ids) {
  const Branch = mongoose.models.Branch;
  const unique = [...new Set(ids.filter(Boolean).map(String))];
  if (!Branch || !unique.length) return new Map();
  const rows = await Branch.find({ tenantId: ctx.tenantId, _id: { $in: unique } }).select('name').lean();
  return new Map(rows.map((b) => [String(b._id), b.name]));
}

const byBranchThenName = (a, b) => {
  const ba = a.employee?.branchName || '￿';
  const bb = b.employee?.branchName || '￿';
  return ba.localeCompare(bb, 'en', { sensitivity: 'base' }) || String(a.employee?.name).localeCompare(String(b.employee?.name), 'en', { sensitivity: 'base' });
};

/**
 * Every salaried person's slip for a month, computed from the attendance register, approved leave
 * and permissions, advances and adjustments, without saving anything. The live "so far" view shows
 * these and runPayroll stores exactly these, so both always agree.
 */
export async function buildMonth(ctx, month, { userIds, today = todayYmd() } = {}) {
  const { from, to, days } = monthBounds(month);
  const [rates, settings] = await Promise.all([paySettings(ctx), attSettings(ctx)]);
  const filter = { tenantId: ctx.tenantId, 'salary.gross': { $gt: 0 } };
  if (userIds) filter.userId = { $in: userIds.map((x) => assertId(String(x))) };
  const profiles = await HrProfile.find(filter);
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $in: profiles.map((p) => p.userId) } }).select('name title email roleId branchId photoFileId');
  const userBy = new Map(users.map((u) => [String(u._id), u]));
  const eligible = profiles.filter((p) => userBy.has(String(p.userId)) && (!p.joinDate || p.joinDate <= to));
  const ids = eligible.map((p) => p.userId);
  if (!ids.length) return { slips: [], ids, users: userBy };

  const [period, adjustments, dues, roles, branches] = await Promise.all([
    loadPeriod(ctx, ids, from, to),
    PayAdjustment.find({ tenantId: ctx.tenantId, month, userId: { $in: ids }, kind: { $ne: 'advance_recovery' } }).sort({ createdAt: 1 }),
    advanceDues(ctx, month, ids),
    Role.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(users.map((u) => String(u.roleId)))] } }).select('name'),
    branchNames(ctx, users.map((u) => u.branchId)),
  ]);
  const roleBy = new Map(roles.map((r) => [String(r._id), r.name]));

  const slips = eligible.map((p) => {
    const uid = String(p.userId);
    const u = userBy.get(uid);
    // "So far": only days up to today count (leave approved for later this month is not cut yet);
    // pro-rating still uses every day of the month before the joining date.
    const all = buildDays(period, settings, p.userId, from, to, today);
    const list = all.filter((d) => d.date <= today);
    const s = { ...summarise(list, today), notJoined: all.filter((d) => d.code === 'na').length };
    const ar = attendanceRulesOf(p);
    const adj = adjustments.filter((a) => String(a.userId) === uid);
    const adv = dues.filter((d) => d.due > 0 && String(d.advance.userId) === uid)
      .map(({ advance: a, due }) => ({ id: a._id, kind: a.kind || 'advance', amount: due, label: advanceLabel(a, due) }));
    const mode = salaryMode(p.salary);
    const absent = Math.max(0, r1(s.absent - 0.5 * s.halfDays)); // short-hour half days are charged as half days
    let c;
    if (mode === 'monthly') {
      const rules = rulesOf(p);
      const shift = toMin(ar.shiftEnd || settings.shiftEnd) - toMin(ar.shiftStart || settings.shiftStart);
      c = computeMonthly({
        salary: p.salary.monthly || p.salary.gross, daysInMonth: days,
        counts: { leave: s.leave, absent, halfDays: s.halfDays, permissions: s.permissions, notJoined: s.notJoined },
        rules, flags: p.salary, rates, month,
        overtimeMinutes: rules.overtimePerHour > 0 ? overtimeFromDays(list, shift) : 0,
        advances: adv, adjustments: adj,
      });
    } else {
      const unpaidDays = s.absent + s.unpaidLeave + s.notJoined;
      c = computeSlip({ structure: p.salary, daysInMonth: days, unpaidDays, notJoined: s.notJoined, adjustments: adj, advances: adv, rules: rates, month });
      c.lopDays = r1(unpaidDays);
      Object.assign(c.calc, { leave: s.leave, absent, halfDays: s.halfDays, permissions: s.permissions });
    }
    return {
      tenantId: ctx.tenantId, month, userId: p.userId, mode,
      employee: {
        name: u.name, title: u.title, email: u.email, employeeCode: p.employeeCode, joinDate: p.joinDate,
        roleName: roleBy.get(String(u.roleId)), branchId: u.branchId || null, branchName: branches.get(String(u.branchId)) || undefined,
      },
      structure: mode === 'monthly' ? { basic: 0, hra: 0, allowances: 0, gross: p.salary.gross } : { basic: p.salary.basic, hra: p.salary.hra, allowances: p.salary.allowances, gross: p.salary.gross },
      attendance: {
        daysInMonth: days, notJoined: s.notJoined, present: s.present, halfDays: s.halfDays, absent: s.absent, paidLeave: s.paidLeave, unpaidLeave: s.unpaidLeave,
        holidays: s.holidays + s.companyLeave, weekOffs: s.weekOffs, late: s.late, lopDays: c.lopDays, paidDays: c.paidDays,
      },
      earnings: c.earnings, deductions: c.deductions,
      adjustments: [
        ...adj.map((a) => ({ id: a._id, kind: a.kind, amount: a.amount, reason: a.reason })),
        ...adv.map((a) => ({ id: a.id, kind: 'advance_recovery', amount: a.amount, reason: a.label })),
      ],
      earned: c.earned, additions: c.additions, totalDeductions: c.totalDeductions, net: c.net,
      calc: { ...c.calc, present: s.present, workingDays: s.workingDays, elapsedWorking: s.elapsedWorking, weeklyOff: ar.weeklyOff ?? settings.weeklyOff ?? [] },
      bank: { accountName: p.bank?.accountName, bankName: p.bank?.bankName, last4: p.bank?.last4, ifsc: p.bank?.ifsc, branch: p.bank?.branch, upi: p.bank?.upi },
    };
  });
  slips.sort(byBranchThenName);
  return { slips, ids, users: userBy };
}

// ---------- Payroll runs ----------
const slipSummary = (s) => ({
  id: String(s._id), userId: String(s.userId), month: s.month, status: s.status, employee: s.employee,
  attendance: s.attendance, earned: s.earned, additions: s.additions, totalDeductions: s.totalDeductions, net: s.net,
  statutory: sumBy(s.deductions, STAT_KEYS),
  structureGross: s.structure?.gross || 0,
});

export async function listRuns(ctx) {
  const runs = await PayrollRun.find({ tenantId: ctx.tenantId }).sort({ month: -1 }).limit(36);
  return runs;
}

async function missingPeople(ctx) {
  const withSalary = await HrProfile.find({ tenantId: ctx.tenantId, 'salary.gross': { $gt: 0 } }).select('userId');
  const salaried = new Set(withSalary.map((p) => String(p.userId)));
  const missing = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $nin: [...salaried] } }).sort({ name: 1 }).select('name title branchId');
  return missing.filter((u) => inViewedBranch(ctx, u.branchId)).map((u) => ({ id: String(u._id), name: u.name, title: u.title }));
}

export async function getRun(ctx, month) {
  monthBounds(month);
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  const slips = run ? await Payslip.find({ tenantId: ctx.tenantId, month }).sort({ 'employee.name': 1 }) : [];
  return {
    month, label: monthLabel(month), inProgress: month === currentMonth(), run,
    slips: slips.map(slipSummary),
    missing: await missingPeople(ctx),
  };
}

/** Compute (or recompute) the month's draft slips from attendance, leave, advances and adjustments. */
export async function runPayroll(ctx, { month }) {
  monthBounds(month);
  if (month > currentMonth()) throw ApiError.badRequest('You cannot run payroll for a future month');
  let run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (run?.status === 'finalised') throw ApiError.conflict('Payroll for this month is finalised. Reopen it to recompute.');
  const { slips, ids } = await buildMonth(ctx, month);
  await syncAdvanceRecoveries(ctx, month, ids);
  if (!run) {
    try { run = await PayrollRun.create({ tenantId: ctx.tenantId, month }); }
    catch (e) { if (e?.code === 11000) run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month }); else throw e; }
  }
  // Upsert per person so slip ids stay stable across recomputes; drop drafts of people no longer paid.
  await Payslip.deleteMany({ tenantId: ctx.tenantId, month, status: 'draft', userId: { $nin: ids } });
  if (slips.length) {
    await Payslip.bulkWrite(slips.map((s) => ({
      updateOne: { filter: { tenantId: ctx.tenantId, month, userId: s.userId }, update: { $set: { ...s, runId: run._id, status: 'draft' } }, upsert: true },
    })));
  }
  const sum = (fn) => slips.reduce((t, s) => t + fn(s), 0);
  run.totals = {
    employees: slips.length,
    gross: sum((s) => s.structure.gross),
    earned: sum((s) => s.earned),
    statutory: sum((s) => sumBy(s.deductions, STAT_KEYS)),
    adjustmentsPlus: sum((s) => s.additions),
    adjustmentsMinus: sum((s) => sumBy(s.deductions, ['deduction', 'advance_recovery', 'advance', 'petrol'])),
    cuts: sum((s) => s.calc.cuts || 0),
    advances: sum((s) => s.calc.advance || 0),
    petrol: sum((s) => s.calc.petrol || 0),
    net: sum((s) => s.net),
  };
  run.computedAt = new Date();
  run.computedBy = ctx.userId;
  await run.save();
  await audit(ctx, 'payroll.run', { entity: 'PayrollRun', entityId: run._id, summary: `Computed payroll for ${monthLabel(month)} (${slips.length} employees, net ${rs(run.totals.net)})` });
  changed(ctx);
  return getRun(ctx, month);
}

async function findRun(ctx, month) {
  monthBounds(month);
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (!run) throw ApiError.notFound('Run payroll for this month first');
  return run;
}

/** Recompute with the latest data, then lock the month. Works without an earlier draft run. */
export async function finalise(ctx, month) {
  const existing = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (existing?.status === 'finalised') throw ApiError.conflict('This month is already finalised');
  await runPayroll(ctx, { month });
  const fresh = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (!fresh.totals.employees) throw ApiError.badRequest('There are no salary slips to finalise. Set salaries first (Team → Edit member).');
  Object.assign(fresh, { status: 'finalised', finalisedAt: new Date(), finalisedBy: ctx.userId, finalisedByName: ctx.userName });
  await fresh.save();
  await Payslip.updateMany({ tenantId: ctx.tenantId, month }, { $set: { status: 'finalised' } });
  await audit(ctx, 'payroll.finalise', { entity: 'PayrollRun', entityId: fresh._id, summary: `Finalised payroll for ${monthLabel(month)} (net ${rs(fresh.totals.net)})` });
  changed(ctx, await slipOwners(ctx, month));
  return getRun(ctx, month);
}

export async function reopen(ctx, month) {
  const run = await findRun(ctx, month);
  if (run.status !== 'finalised') throw ApiError.conflict('This month is not finalised');
  run.status = 'draft';
  await run.save();
  await Payslip.updateMany({ tenantId: ctx.tenantId, month }, { $set: { status: 'draft' } });
  await audit(ctx, 'payroll.reopen', { entity: 'PayrollRun', entityId: run._id, summary: `Reopened payroll for ${monthLabel(month)}` });
  changed(ctx, await slipOwners(ctx, month));
  return getRun(ctx, month);
}

/**
 * In-app notification to everyone with a slip; email too when SMTP is configured. A slip is told to its own login alone: a login that
 * may not be told (switched off since the month was run, or no longer allowed to read salary) gets no notification and no email
 * either, and the email goes to the address the login has now, not the one the slip was made with.
 */
export async function notifySlips(ctx, month) {
  const run = await findRun(ctx, month);
  if (run.status !== 'finalised') throw ApiError.conflict('Finalise the month before sending salary slips');
  const slips = await Payslip.find({ tenantId: ctx.tenantId, month });
  const label = monthLabel(month);
  const told = [];
  for (const s of slips) {
    if (await notify(ctx.tenantId, s.userId, { type: 'payroll.slip', title: `Your salary slip for ${label} is ready`, body: `Salary to pay ${rs(s.net)}`, link: `/payroll?slip=${s._id}` })) told.push(s);
  }
  const notified = told.length;
  let email;
  if (!mailConfigured()) email = { delivered: false, reason: 'SMTP_NOT_CONFIGURED', sent: 0, failed: 0 };
  else {
    const logins = new Map((await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $in: told.map((s) => s.userId) } }).select('name email')).map((u) => [String(u._id), u]));
    let sent = 0, failed = 0;
    for (const s of told) {
      const login = logins.get(String(s.userId));
      if (!login?.email) { failed++; continue; }
      try {
        const r = await sendMail({
          to: login.email,
          subject: `Salary slip for ${label}`,
          text: `Hello ${login.name},\n\nYour salary slip for ${label} is ready in the CRM (Payroll → My salary).\nEarned: ${rs(s.earned + s.additions)}\nDeductions: ${rs(s.totalDeductions)}\nNet pay: ${rs(s.net)}\n\nThis is an automated message.`,
        });
        if (r.delivered) sent++; else failed++;
      } catch { failed++; }
    }
    email = { delivered: sent > 0, sent, failed, skipped: slips.length - notified };
  }
  run.notifiedAt = new Date();
  await run.save();
  await audit(ctx, 'payroll.notify', { entity: 'PayrollRun', entityId: run._id, summary: `Sent ${label} salary slip notifications to ${notified} people (email ${email.delivered ? `sent ${email.sent}` : 'not sent'})` });
  return { notified, email };
}

/** Bank transfer sheet for a finalised month (decrypts account numbers; audited). */
export async function bankCsv(ctx, month) {
  const run = await findRun(ctx, month);
  if (run.status !== 'finalised') throw ApiError.conflict('Finalise the month before downloading the bank sheet');
  const slips = await Payslip.find({ tenantId: ctx.tenantId, month }).sort({ 'employee.name': 1 });
  const profiles = await HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: slips.map((s) => s.userId) } }).select('+bank.accountEnc');
  const acc = new Map(profiles.map((p) => [String(p.userId), p.bank?.accountEnc ? decrypt(p.bank.accountEnc) : '']));
  await audit(ctx, 'payroll.export', { entity: 'PayrollRun', entityId: run._id, summary: `Downloaded the bank transfer sheet for ${monthLabel(month)}` });
  return toCsv(slips.filter((s) => s.net > 0), [
    { label: 'Employee', get: (s) => s.employee.name },
    { label: 'Employee code', get: (s) => s.employee.employeeCode },
    { label: 'Account holder', get: (s) => s.bank?.accountName || s.employee.name },
    { label: 'Account number', get: (s) => acc.get(String(s.userId)) || '' },
    { label: 'IFSC', get: (s) => s.bank?.ifsc },
    { label: 'Bank', get: (s) => s.bank?.bankName },
    { label: 'Branch', get: (s) => s.bank?.branch },
    { label: 'UPI ID', get: (s) => s.bank?.upi },
    { label: 'Net pay (Rs)', get: (s) => (s.net / 100).toFixed(2) },
  ]);
}

// ---------- Slip views (live month, finalised month, print, CSV) ----------
/**
 * The topbar branch switcher narrows payroll lists to that branch's people. Someone held to their
 * branch also sees the people without one.
 */
function inViewedBranch(ctx, branchId) {
  if (!ctx.branchId) return true;
  return branchId ? String(branchId) === String(ctx.branchId) : Boolean(ctx.branchLocked);
}

/** Figures for a slip saved before `calc` existed (structured slips). */
function legacyCalc(s) {
  const gross = s.structure?.gross || 0;
  const a = s.attendance || {};
  return {
    salary: gross, monthSalary: gross, cuts: Math.max(0, gross - (s.earned || 0)), overtime: 0, overtimeMinutes: 0,
    advance: sumBy(s.deductions, ['advance_recovery', 'advance']), petrol: sumBy(s.deductions, ['petrol']),
    pf: sumBy(s.deductions, ['pf']), esi: sumBy(s.deductions, ['esi']), pt: sumBy(s.deductions, ['pt']), tds: sumBy(s.deductions, ['tds']),
    statutory: sumBy(s.deductions, STAT_KEYS), employerPf: 0, employerEsi: 0,
    otherPlus: s.additions || 0, otherMinus: sumBy(s.deductions, ['deduction']),
    leave: (a.paidLeave || 0) + (a.unpaidLeave || 0), absent: a.absent || 0, halfDays: a.halfDays || 0, permissions: 0,
    present: a.present || 0, workingDays: 0, elapsedWorking: 0, weeklyOff: [],
  };
}

const plain = (s) => (typeof s?.toObject === 'function' ? s.toObject() : s);
const idOf = (v) => (v ? String(v) : null);

/** API shape of one slip (stored or live). The bank account is masked. */
export function slipView(doc, { live = false, photoUrl = null, company } = {}) {
  const s = plain(doc);
  const b = s.bank || {};
  const calc = s.calc && s.calc.salary !== undefined ? s.calc : legacyCalc(s);
  return {
    id: live ? null : idOf(s._id),
    userId: String(s.userId), month: s.month, label: monthLabel(s.month),
    status: live ? 'live' : s.status,
    inProgress: s.month === currentMonth(),
    mode: s.mode || 'structured',
    employee: { ...s.employee, branchId: idOf(s.employee?.branchId), photoUrl },
    structure: s.structure, attendance: s.attendance, calc,
    earnings: s.earnings || [], deductions: s.deductions || [],
    earned: s.earned, additions: s.additions, totalDeductions: s.totalDeductions, net: s.net,
    bank: { accountName: b.accountName || null, bankName: b.bankName || null, accountMasked: b.last4 ? `XXXX${b.last4}` : null, ifsc: b.ifsc || null, branch: b.branch || null, upi: b.upi || null },
    ...(company ? { company } : {}),
  };
}

async function companyOf(ctx) {
  const t = await Tenant.findById(ctx.tenantId).select('name settings.legalName settings.address');
  return { name: t?.settings?.legalName || t?.name, address: t?.settings?.address };
}

async function photosOf(ctx, ids) {
  if (!ids.length) return new Map();
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('photoFileId');
  return new Map(users.map((u) => [String(u._id), u.photoUrl || null]));
}

/** The month's slips: stored when the month is finalised, otherwise computed now. Branch-narrowed. */
async function monthSlips(ctx, month) {
  monthBounds(month);
  if (month > currentMonth()) throw ApiError.badRequest('That month has not started yet');
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  const final = run?.status === 'finalised';
  const slips = final ? (await Payslip.find({ tenantId: ctx.tenantId, month })).map(plain).sort(byBranchThenName) : (await buildMonth(ctx, month)).slips;
  return { run, final, slips: slips.filter((s) => inViewedBranch(ctx, s.employee?.branchId)) };
}

/** This month's advances: what each takes from the month (the saved ledger once finalised). */
async function monthAdvances(ctx, month, final) {
  const { from, to } = monthBounds(month);
  const advances = await Advance.find({ tenantId: ctx.tenantId, givenOn: { $lte: to }, startMonth: { $lte: month } }).sort({ givenOn: -1, createdAt: -1 });
  const recs = await recoveriesOf(ctx, advances);
  const finals = new Set((await PayrollRun.find({ tenantId: ctx.tenantId, status: 'finalised' }).select('month')).map((r) => r.month));
  const items = advances.map((a) => {
    const d = dueIn(a, month, recs);
    const thisMonth = final ? d.current?.amount || 0 : d.due;
    const locked = d.rows.some((r) => finals.has(r.month));
    return { a, thisMonth, locked };
  }).filter((x) => x.thisMonth > 0 || (x.a.givenOn >= from && x.a.givenOn <= to));
  const users = await User.find({ tenantId: ctx.tenantId, _id: { $in: items.map((x) => x.a.userId) } }).select('name title branchId photoFileId');
  const userBy = new Map(users.map((u) => [String(u._id), u]));
  return items
    .filter((x) => inViewedBranch(ctx, userBy.get(String(x.a.userId))?.branchId))
    .map(({ a, thisMonth, locked }) => {
      const u = userBy.get(String(a.userId));
      return {
        id: String(a._id), user: { id: String(a.userId), name: u?.name || 'Former member', title: u?.title, photoUrl: u?.photoUrl || null },
        kind: a.kind || 'advance', amount: a.amount, thisMonth, perMonth: a.perMonth, startMonth: a.startMonth, givenOn: a.givenOn,
        status: a.status, note: a.note || null, ref: a.ref?.label ? { kind: a.ref.kind, id: idOf(a.ref.id), label: a.ref.label } : null,
        createdByName: a.createdByName || null, locked,
      };
    });
}

const rowOf = (v) => {
  const c = v.calc;
  return {
    userId: v.userId, slipId: v.id, mode: v.mode, status: v.status,
    name: v.employee.name, title: v.employee.title || null, roleName: v.employee.roleName || null, branchId: v.employee.branchId, branchName: v.employee.branchName || null,
    photoUrl: v.employee.photoUrl, joinDate: v.employee.joinDate || null,
    salary: c.salary, monthSalary: c.monthSalary, leave: c.leave || 0, permissions: c.permissions || 0, absent: c.absent || 0, halfDays: c.halfDays || 0,
    cuts: c.cuts || 0, advance: c.advance || 0, petrol: c.petrol || 0, statutory: c.statutory || 0,
    plus: (c.overtime || 0) + (c.otherPlus || 0), minus: c.otherMinus || 0, net: v.net,
  };
};

/** Payroll page: every person's salary for the month so far (or as finalised), totals and advances. */
export async function monthView(ctx, month) {
  const { run, final, slips } = await monthSlips(ctx, month);
  const photos = await photosOf(ctx, slips.map((s) => s.userId));
  const rows = slips.map((s) => rowOf(slipView(s, { live: !final, photoUrl: photos.get(String(s.userId)) })));
  const sum = (k) => rows.reduce((t, r) => t + (r[k] || 0), 0);
  const [advances, missing] = await Promise.all([monthAdvances(ctx, month, final), missingPeople(ctx)]);
  return {
    month, label: monthLabel(month), inProgress: month === currentMonth(), today: todayYmd(), final,
    run: run ? { id: String(run._id), status: run.status, computedAt: run.computedAt, finalisedAt: run.finalisedAt, finalisedByName: run.finalisedByName, notifiedAt: run.notifiedAt } : null,
    rows,
    totals: { people: rows.length, salary: sum('salary'), cuts: sum('cuts'), advance: sum('advance'), petrol: sum('petrol'), statutory: sum('statutory'), plus: sum('plus'), minus: sum('minus'), net: sum('net') },
    advances,
    missing,
  };
}

/**
 * One person's slip for a month. Payroll managers see anyone; with payroll.self a person sees their
 * own: the current month so far, or a finalised month. Anything else is "not found".
 */
export async function personSlip(ctx, month, userId) {
  monthBounds(month);
  const id = assertId(String(userId));
  const manage = can(ctx, 'payroll.manage');
  const own = String(id) === String(ctx.userId);
  if (!manage && !(own && can(ctx, 'payroll.self'))) throw ApiError.notFound('Salary slip not found');
  if (month > currentMonth()) throw ApiError.badRequest('That month has not started yet');
  const [run, company, photos] = await Promise.all([PayrollRun.findOne({ tenantId: ctx.tenantId, month }), companyOf(ctx), photosOf(ctx, [id])]);
  const photoUrl = photos.get(String(id)) || null;
  if (run?.status === 'finalised') {
    const s = await Payslip.findOne({ tenantId: ctx.tenantId, month, userId: id });
    if (!s) throw ApiError.notFound(`No salary slip for ${monthLabel(month)}`);
    return slipView(s, { photoUrl, company });
  }
  if (!manage && month !== currentMonth()) throw ApiError.notFound(`Your salary slip for ${monthLabel(month)} is not ready yet`);
  const { slips } = await buildMonth(ctx, month, { userIds: [id] });
  if (!slips.length) throw ApiError.notFound(own ? 'Your salary has not been set up yet. Ask HR or your admin.' : 'No salary is set for this person');
  return slipView(slips[0], { live: true, photoUrl, company });
}

/** Every slip of the month for the print page. */
export async function printSlips(ctx, month) {
  const { final, slips } = await monthSlips(ctx, month);
  const [company, photos] = await Promise.all([companyOf(ctx), photosOf(ctx, slips.map((s) => s.userId))]);
  return { month, label: monthLabel(month), inProgress: month === currentMonth(), final, company, slips: slips.map((s) => slipView(s, { live: !final, photoUrl: photos.get(String(s.userId)) })) };
}

/** The month as a spreadsheet (no account numbers: those are only in the audited bank sheet). */
export async function monthCsv(ctx, month) {
  const { final, slips } = await monthSlips(ctx, month);
  const views = slips.map((s) => slipView(s, { live: !final }));
  const money = (p) => ((p || 0) / 100).toFixed(2);
  await audit(ctx, 'payroll.export_month', { entity: 'PayrollRun', summary: `Downloaded the salary sheet for ${monthLabel(month)}${final ? '' : ' (so far)'}` });
  return toCsv(views, [
    { label: 'Name', get: (v) => v.employee.name },
    { label: 'Employee code', get: (v) => v.employee.employeeCode },
    { label: 'Role', get: (v) => v.employee.title || v.employee.roleName },
    { label: 'Branch', get: (v) => v.employee.branchName },
    { label: 'Joined', get: (v) => v.employee.joinDate },
    { label: 'Monthly salary (Rs)', get: (v) => money(v.calc.salary) },
    { label: 'Salary for the month (Rs)', get: (v) => money(v.calc.monthSalary) },
    { label: 'Leave days', get: (v) => v.calc.leave },
    { label: 'Absent days', get: (v) => v.calc.absent },
    { label: 'Half days', get: (v) => v.calc.halfDays },
    { label: 'Permissions', get: (v) => v.calc.permissions },
    { label: 'Leave / permission cuts (Rs)', get: (v) => money(v.calc.cuts) },
    { label: 'Overtime (Rs)', get: (v) => money(v.calc.overtime) },
    { label: 'Bonus & reimbursements (Rs)', get: (v) => money(v.calc.otherPlus) },
    { label: 'Advance (Rs)', get: (v) => money(v.calc.advance) },
    { label: 'Petrol advance (Rs)', get: (v) => money(v.calc.petrol) },
    { label: 'PF (Rs)', get: (v) => money(v.calc.pf) },
    { label: 'ESI (Rs)', get: (v) => money(v.calc.esi) },
    { label: 'Professional tax (Rs)', get: (v) => money(v.calc.pt) },
    { label: 'TDS (Rs)', get: (v) => money(v.calc.tds) },
    { label: 'Other deductions (Rs)', get: (v) => money(v.calc.otherMinus) },
    { label: 'Salary to pay (Rs)', get: (v) => money(v.net) },
    { label: 'Company PF (Rs)', get: (v) => money(v.calc.employerPf) },
    { label: 'Company ESI (Rs)', get: (v) => money(v.calc.employerEsi) },
    { label: 'Status', get: (v) => (v.status === 'live' ? 'So far' : v.status) },
  ]);
}

/**
 * "Send slips to everyone": an in-app notification (and web push where it is set up) to each person
 * with a link to their slip. A finalised month also emails slips when SMTP is configured. A past month
 * that is not finalised cannot be sent: its slips are hidden from staff until it is.
 */
export async function sendSlips(ctx, month) {
  monthBounds(month);
  const push = { configured: pushConfigured() };
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (run?.status === 'finalised') return { ...(await notifySlips(ctx, month)), final: true, push };
  if (month !== currentMonth()) throw ApiError.conflict(`Finalise ${monthLabel(month)} before sending its salary slips`);
  const { slips } = await monthSlips(ctx, month);
  const label = monthLabel(month);
  let notified = 0;
  for (const s of slips) {
    const taken = (s.calc.cuts || 0) + (s.calc.advance || 0) + (s.calc.petrol || 0);
    const n = await notify(ctx.tenantId, s.userId, {
      type: 'payroll.slip', title: `Your salary so far for ${label}`,
      body: `Salary to pay so far: ${rs(s.net)}${taken ? ` (after ${rs(taken)} in leave cuts and advances)` : ''}`,
      link: `/payroll?tab=mine&month=${month}`,
    });
    if (n) notified++;
  }
  await audit(ctx, 'payroll.notify', { entity: 'PayrollRun', summary: `Sent ${label} salary so far to ${notified} people` });
  return { notified, final: false, push, email: null };
}

/** One stored slip: the employee sees their own finalised slips; payroll managers see any. Others get 404. */
export async function getSlip(ctx, id) {
  const s = await Payslip.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  const own = s && String(s.userId) === String(ctx.userId);
  if (!s || (!can(ctx, 'payroll.manage') && !(own && s.status === 'finalised' && can(ctx, 'payroll.self')))) throw ApiError.notFound('Salary slip not found');
  const [company, photos] = await Promise.all([companyOf(ctx), photosOf(ctx, [s.userId])]);
  return slipView(s, { company, photoUrl: photos.get(String(s.userId)) || null });
}

/** The caller's finalised slips and current salary (masked bank). */
export async function mySalary(ctx) {
  const [slips, profile] = await Promise.all([
    Payslip.find({ tenantId: ctx.tenantId, userId: ctx.userId, status: 'finalised' }).sort({ month: -1 }).limit(36),
    HrProfile.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }),
  ]);
  return { slips: slips.map((s) => ({ ...slipSummary(s), label: monthLabel(s.month) })), profile: profilePublic(profile), currentMonth: currentMonth() };
}

// ---------- One-off adjustments ----------
export async function listAdjustments(ctx, { month = currentMonth() } = {}) {
  monthBounds(month);
  return PayAdjustment.find({ tenantId: ctx.tenantId, month }).sort({ createdAt: -1 }).populate({ path: 'userId', select: 'name' });
}

export async function createAdjustment(ctx, { userId, month, kind, amount, reason }) {
  const user = await assertTenantUser(ctx, userId, 'Employee');
  await assertOpen(ctx, [month]);
  const a = await addPayAdjustment(ctx, { userId: user._id, month, kind, amount, reason, ref: { kind: 'Manual', label: 'Added in Payroll' } });
  await audit(ctx, 'payroll.adjustment', { entity: 'PayAdjustment', entityId: a._id, summary: `${kind} of ${rs(amount)} for ${user.name} in ${monthLabel(month)}: ${reason}` });
  changed(ctx);
  return a;
}

export async function removeAdjustment(ctx, id) {
  const a = await PayAdjustment.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!a) throw ApiError.notFound('Adjustment not found');
  if (a.kind === 'advance_recovery') throw ApiError.badRequest('Advance recoveries follow the advance plan. Pause or change the advance instead.');
  await assertOpen(ctx, [a.month]);
  a.deletedAt = new Date(); a.deletedBy = ctx.userId;
  await a.save();
  await audit(ctx, 'payroll.adjustment_delete', { entity: 'PayAdjustment', entityId: a._id, summary: `Removed ${a.kind} of ${rs(a.amount)} (${a.month}): ${a.reason}` });
  changed(ctx);
}

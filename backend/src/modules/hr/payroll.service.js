import { User, Tenant, PayAdjustment } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { can, assertId } from '../../middleware/auth.js';
import { assertTenantUser, toCsv } from '../../services/helpers.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { addPayAdjustment } from '../../services/stock.service.js';
import { audit } from '../../services/audit.service.js';
import { notify } from '../../services/notification.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { encrypt, decrypt } from '../../utils/crypto.js';
import { sendMail, mailConfigured } from '../../utils/mailer.js';
import { HrProfile, PayrollRun, Payslip, Advance } from './models.js';
import { attSettings, currentMonth, monthBounds, monthLabel, loadPeriod, buildDays, summarise, todayYmd, assertOpen } from './calendar.js';

const changed = (ctx) => emitToTenant(ctx.tenantId, 'changed', { entity: 'payroll' });
const rs = (paise) => `₹${(Math.round(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// ---------- Statutory settings ----------
export const PAY_KEY = 'payroll.rules';
/** Defaults follow the central PF / ESI rules; professional tax slabs vary by state and must be set by the organization. */
export const PAY_DEFAULTS = {
  pfRate: 12, // % of basic (employee share)
  pfWageCap: 1500000, // paise: PF wage ceiling ₹15,000 when the employee's PF is capped
  esiRate: 0.75, // % of gross (employee share)
  esiLimit: 2100000, // paise: ESI applies when the monthly gross is at most ₹21,000
  ptSlabs: [{ upTo: 2499900, amount: 0 }, { upTo: null, amount: 20000 }], // monthly gross ≤ upTo → PT amount (paise)
};
export const paySettings = (ctx) => getSetting(ctx, PAY_KEY, PAY_DEFAULTS);

export async function updatePaySettings(ctx, input) {
  const next = { ...input };
  if (next.ptSlabs) {
    const open = next.ptSlabs.filter((s) => s.upTo === null);
    if (open.length > 1) throw ApiError.badRequest('Only the last slab can have no upper limit');
    next.ptSlabs = [...next.ptSlabs].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  }
  await setSetting(ctx, PAY_KEY, next);
  await audit(ctx, 'payroll.settings', { entity: 'Setting', summary: 'Updated payroll deduction rates', changes: Object.keys(next) });
  changed(ctx);
  return paySettings(ctx);
}

const roundRupee = (p) => Math.round(p / 100) * 100;
const ceilRupee = (p) => Math.ceil(p / 100) * 100;
export function ptFor(amount, slabs = []) {
  const sorted = [...slabs].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  return (sorted.find((s) => s.upTo === null || amount <= s.upTo) || { amount: 0 }).amount;
}

/**
 * Pure slip calculation (all amounts integer paise).
 * - Earned components = structure × paid days ÷ days in month (loss of pay for absent days,
 *   unpaid leave and days before joining).
 * - PF = pfRate% of earned basic, capped at the PF wage ceiling when `pfCapped`.
 * - ESI = esiRate% of earned gross, only when the monthly gross is within the ESI limit (rounded up).
 * - Professional tax by monthly slab on earned gross; TDS is a fixed monthly amount.
 * - Adjustments: bonus / reimbursement add; deduction / advance_recovery subtract.
 */
export function computeSlip({ structure, daysInMonth, unpaidDays = 0, adjustments = [], rules = PAY_DEFAULTS }) {
  const paidDays = Math.max(0, Math.round((daysInMonth - unpaidDays) * 10) / 10);
  const f = daysInMonth ? paidDays / daysInMonth : 0;
  const basic = Math.round((structure.basic || 0) * f);
  const hra = Math.round((structure.hra || 0) * f);
  const allowances = Math.round((structure.allowances || 0) * f);
  const earned = basic + hra + allowances;
  const earnings = [
    { key: 'basic', label: 'Basic', amount: basic },
    { key: 'hra', label: 'House rent allowance', amount: hra },
    { key: 'allowances', label: 'Other allowances', amount: allowances },
  ];
  const deductions = [];
  if (structure.pfEnabled) {
    const wage = structure.pfCapped ? Math.min(basic, rules.pfWageCap) : basic;
    const pf = roundRupee((wage * rules.pfRate) / 100);
    if (pf) deductions.push({ key: 'pf', label: `Provident fund (${rules.pfRate}% of basic${structure.pfCapped && basic > rules.pfWageCap ? `, capped at ${rs(rules.pfWageCap)}` : ''})`, amount: pf });
  }
  if (structure.esiEnabled && (structure.gross || 0) <= rules.esiLimit) {
    const esi = ceilRupee((earned * rules.esiRate) / 100);
    if (esi) deductions.push({ key: 'esi', label: `ESI (${rules.esiRate}% of gross)`, amount: esi });
  }
  if (structure.ptEnabled) {
    const pt = ptFor(earned, rules.ptSlabs);
    if (pt) deductions.push({ key: 'pt', label: 'Professional tax', amount: pt });
  }
  if (structure.tds && earned > 0) deductions.push({ key: 'tds', label: 'Income tax (TDS)', amount: structure.tds });
  let additions = 0;
  for (const a of adjustments) {
    if (a.kind === 'bonus' || a.kind === 'reimbursement') {
      additions += a.amount;
      earnings.push({ key: a.kind, label: `${a.kind === 'bonus' ? 'Bonus' : 'Reimbursement'}: ${a.reason}`, amount: a.amount });
    } else {
      deductions.push({ key: a.kind, label: `${a.kind === 'advance_recovery' ? 'Advance recovery' : 'Deduction'}: ${a.reason}`, amount: a.amount });
    }
  }
  const totalDeductions = deductions.reduce((s, d) => s + d.amount, 0);
  return { paidDays, earned, additions, earnings, deductions, totalDeductions, net: earned + additions - totalDeductions };
}

// ---------- Employee profiles (salary structure, bank, dates) ----------
export function profilePublic(p) {
  if (!p) return null;
  const s = p.salary || {};
  const b = p.bank || {};
  return {
    employeeCode: p.employeeCode || null, dob: p.dob || null, joinDate: p.joinDate || null,
    salary: { basic: s.basic || 0, hra: s.hra || 0, allowances: s.allowances || 0, gross: s.gross || 0, pfEnabled: !!s.pfEnabled, pfCapped: s.pfCapped !== false, esiEnabled: !!s.esiEnabled, ptEnabled: !!s.ptEnabled, tds: s.tds || 0 },
    bank: { accountName: b.accountName || null, bankName: b.bankName || null, accountMasked: b.last4 ? `XXXX${b.last4}` : null, ifsc: b.ifsc || null, branch: b.branch || null, upi: b.upi || null },
    updatedAt: p.updatedAt,
  };
}

export async function employees(ctx) {
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active' }).sort({ name: 1 }).select('name title email');
  const profiles = await HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: users.map((u) => u._id) } });
  const by = new Map(profiles.map((p) => [String(p.userId), p]));
  return users.map((u) => ({ user: { id: String(u._id), name: u.name, title: u.title, email: u.email }, profile: profilePublic(by.get(String(u._id))) }));
}

export async function upsertEmployee(ctx, userId, input) {
  const user = await assertTenantUser(ctx, userId, 'Employee');
  const p = (await HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id }).select('+bank.accountEnc')) || new HrProfile({ tenantId: ctx.tenantId, userId: user._id });
  const before = { gross: p.salary?.gross || 0, account: p.bank?.last4 || null };
  if (input.employeeCode !== undefined) p.employeeCode = input.employeeCode;
  if (input.dob !== undefined) {
    if (input.dob && input.dob > todayYmd()) throw ApiError.badRequest('Date of birth cannot be in the future');
    p.dob = input.dob || undefined;
  }
  if (input.joinDate !== undefined) p.joinDate = input.joinDate || undefined;
  if (input.salary) {
    const s = input.salary;
    p.salary = { ...s, gross: s.basic + s.hra + s.allowances };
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
  await p.save();
  const after = { gross: p.salary?.gross || 0, account: p.bank?.last4 || null };
  await audit(ctx, 'payroll.employee_update', {
    entity: 'HrProfile', entityId: p._id, summary: `Updated HR profile of ${user.name}`,
    changes: {
      ...(before.gross !== after.gross ? { gross: { from: before.gross, to: after.gross } } : {}),
      ...(before.account !== after.account ? { bankAccount: { from: before.account ? `XXXX${before.account}` : null, to: after.account ? `XXXX${after.account}` : null } } : {}),
    },
  });
  changed(ctx);
  return { user: { id: String(user._id), name: user.name }, profile: profilePublic(p) };
}

// ---------- Advances recovery sync ----------
/** Make the month's advance_recovery PayAdjustments match each advance's plan (drafts only). */
export async function syncAdvanceRecoveries(ctx, month, userIds) {
  const advances = await Advance.find({ tenantId: ctx.tenantId, userId: { $in: userIds } });
  if (!advances.length) return;
  const recs = await PayAdjustment.find({ tenantId: ctx.tenantId, kind: 'advance_recovery', 'ref.kind': 'Advance', 'ref.id': { $in: advances.map((a) => a._id) } });
  for (const a of advances) {
    const rows = recs.filter((r) => String(r.ref.id) === String(a._id));
    const current = rows.find((r) => r.month === month);
    const elsewhere = rows.filter((r) => r.month !== month).reduce((s, r) => s + r.amount, 0);
    const due = a.status === 'active' && month >= a.startMonth ? Math.min(a.perMonth, Math.max(0, a.amount - elsewhere)) : 0;
    if (due > 0 && !current) {
      await addPayAdjustment(ctx, { userId: a.userId, month, kind: 'advance_recovery', amount: due, reason: `Advance of ${rs(a.amount)} given ${a.givenOn}`, ref: { kind: 'Advance', id: a._id, label: `Advance ${a.givenOn}` } });
    } else if (due > 0 && current.amount !== due) {
      current.amount = due;
      await current.save();
    } else if (!due && current) {
      current.deletedAt = new Date(); current.deletedBy = ctx.userId;
      await current.save();
    }
  }
}

// ---------- Payroll runs ----------
const slipSummary = (s) => ({
  id: String(s._id), userId: String(s.userId), month: s.month, status: s.status, employee: s.employee,
  attendance: s.attendance, earned: s.earned, additions: s.additions, totalDeductions: s.totalDeductions, net: s.net,
  statutory: (s.deductions || []).filter((d) => ['pf', 'esi', 'pt', 'tds'].includes(d.key)).reduce((t, d) => t + d.amount, 0),
  structureGross: s.structure?.gross || 0,
});

export async function listRuns(ctx) {
  const runs = await PayrollRun.find({ tenantId: ctx.tenantId }).sort({ month: -1 }).limit(36);
  return runs;
}

export async function getRun(ctx, month) {
  monthBounds(month);
  const run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  const slips = run ? await Payslip.find({ tenantId: ctx.tenantId, month }).sort({ 'employee.name': 1 }) : [];
  const withSalary = await HrProfile.find({ tenantId: ctx.tenantId, 'salary.gross': { $gt: 0 } }).select('userId');
  const salaried = new Set(withSalary.map((p) => String(p.userId)));
  const missing = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $nin: [...salaried] } }).sort({ name: 1 }).select('name title');
  return {
    month, label: monthLabel(month), inProgress: month === currentMonth(), run,
    slips: slips.map(slipSummary),
    missing: missing.map((u) => ({ id: String(u._id), name: u.name, title: u.title })),
  };
}

/** Compute (or recompute) the month's draft slips from attendance, leave and pay adjustments. */
export async function runPayroll(ctx, { month }) {
  const { from, to, days } = monthBounds(month);
  if (month > currentMonth()) throw ApiError.badRequest('You cannot run payroll for a future month');
  let run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (run?.status === 'finalised') throw ApiError.conflict('Payroll for this month is finalised. Reopen it to recompute.');
  const [rules, settings] = await Promise.all([paySettings(ctx), attSettings(ctx)]);
  const profiles = await HrProfile.find({ tenantId: ctx.tenantId, 'salary.gross': { $gt: 0 } }).select('+bank.accountEnc');
  const users = await User.find({ tenantId: ctx.tenantId, status: 'active', _id: { $in: profiles.map((p) => p.userId) } }).select('name title email');
  const userBy = new Map(users.map((u) => [String(u._id), u]));
  const eligible = profiles.filter((p) => userBy.has(String(p.userId)) && (!p.joinDate || p.joinDate <= to));
  const ids = eligible.map((p) => p.userId);

  await syncAdvanceRecoveries(ctx, month, ids);
  const today = todayYmd();
  const [period, adjustments] = await Promise.all([
    ids.length ? loadPeriod(ctx, ids, from, to) : null,
    PayAdjustment.find({ tenantId: ctx.tenantId, month, userId: { $in: ids } }).sort({ createdAt: 1 }),
  ]);
  if (!run) {
    try { run = await PayrollRun.create({ tenantId: ctx.tenantId, month }); }
    catch (e) { if (e?.code === 11000) run = await PayrollRun.findOne({ tenantId: ctx.tenantId, month }); else throw e; }
  }
  const slips = eligible.map((p) => {
    const u = userBy.get(String(p.userId));
    const s = summarise(buildDays(period, settings, p.userId, from, to, today), today);
    const adj = adjustments.filter((a) => String(a.userId) === String(p.userId));
    const unpaidDays = s.absent + s.unpaidLeave + s.notJoined;
    const c = computeSlip({ structure: p.salary, daysInMonth: days, unpaidDays, adjustments: adj, rules });
    return {
      tenantId: ctx.tenantId, runId: run._id, month, status: 'draft', userId: p.userId,
      employee: { name: u.name, title: u.title, email: u.email, employeeCode: p.employeeCode, joinDate: p.joinDate },
      structure: { basic: p.salary.basic, hra: p.salary.hra, allowances: p.salary.allowances, gross: p.salary.gross },
      attendance: {
        daysInMonth: days, notJoined: s.notJoined, present: s.present, halfDays: s.halfDays, absent: s.absent, paidLeave: s.paidLeave, unpaidLeave: s.unpaidLeave,
        holidays: s.holidays + s.companyLeave, weekOffs: s.weekOffs, late: s.late, lopDays: Math.round(unpaidDays * 10) / 10, paidDays: c.paidDays,
      },
      earnings: c.earnings, deductions: c.deductions,
      adjustments: adj.map((a) => ({ id: a._id, kind: a.kind, amount: a.amount, reason: a.reason })),
      earned: c.earned, additions: c.additions, totalDeductions: c.totalDeductions, net: c.net,
      bank: { accountName: p.bank?.accountName, bankName: p.bank?.bankName, last4: p.bank?.last4, ifsc: p.bank?.ifsc, branch: p.bank?.branch, upi: p.bank?.upi },
    };
  });
  // Upsert per person so slip ids stay stable across recomputes; drop drafts of people no longer paid.
  await Payslip.deleteMany({ tenantId: ctx.tenantId, month, status: 'draft', userId: { $nin: ids } });
  if (slips.length) {
    await Payslip.bulkWrite(slips.map((s) => ({
      updateOne: { filter: { tenantId: ctx.tenantId, month, userId: s.userId }, update: { $set: s }, upsert: true },
    })));
  }
  const sum = (fn) => slips.reduce((t, s) => t + fn(s), 0);
  run.totals = {
    employees: slips.length,
    gross: sum((s) => s.structure.gross),
    earned: sum((s) => s.earned),
    statutory: sum((s) => s.deductions.filter((d) => ['pf', 'esi', 'pt', 'tds'].includes(d.key)).reduce((t, d) => t + d.amount, 0)),
    adjustmentsPlus: sum((s) => s.additions),
    adjustmentsMinus: sum((s) => s.deductions.filter((d) => ['deduction', 'advance_recovery'].includes(d.key)).reduce((t, d) => t + d.amount, 0)),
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

/** Recompute with the latest data, then lock the month. */
export async function finalise(ctx, month) {
  const run = await findRun(ctx, month);
  if (run.status === 'finalised') throw ApiError.conflict('This month is already finalised');
  await runPayroll(ctx, { month });
  const fresh = await PayrollRun.findOne({ tenantId: ctx.tenantId, month });
  if (!fresh.totals.employees) throw ApiError.badRequest('There are no salary slips to finalise. Set salary structures first.');
  Object.assign(fresh, { status: 'finalised', finalisedAt: new Date(), finalisedBy: ctx.userId, finalisedByName: ctx.userName });
  await fresh.save();
  await Payslip.updateMany({ tenantId: ctx.tenantId, month }, { $set: { status: 'finalised' } });
  await audit(ctx, 'payroll.finalise', { entity: 'PayrollRun', entityId: fresh._id, summary: `Finalised payroll for ${monthLabel(month)} (net ${rs(fresh.totals.net)})` });
  changed(ctx);
  return getRun(ctx, month);
}

export async function reopen(ctx, month) {
  const run = await findRun(ctx, month);
  if (run.status !== 'finalised') throw ApiError.conflict('This month is not finalised');
  run.status = 'draft';
  await run.save();
  await Payslip.updateMany({ tenantId: ctx.tenantId, month }, { $set: { status: 'draft' } });
  await audit(ctx, 'payroll.reopen', { entity: 'PayrollRun', entityId: run._id, summary: `Reopened payroll for ${monthLabel(month)}` });
  changed(ctx);
  return getRun(ctx, month);
}

/** In-app notification to everyone with a slip; email too when SMTP is configured. */
export async function notifySlips(ctx, month) {
  const run = await findRun(ctx, month);
  if (run.status !== 'finalised') throw ApiError.conflict('Finalise the month before sending salary slips');
  const slips = await Payslip.find({ tenantId: ctx.tenantId, month });
  const label = monthLabel(month);
  for (const s of slips) {
    await notify(ctx.tenantId, s.userId, { type: 'payroll.slip', title: `Your salary slip for ${label} is ready`, body: `Net pay ${rs(s.net)}`, link: `/payroll?slip=${s._id}` });
  }
  let email;
  if (!mailConfigured()) email = { delivered: false, reason: 'SMTP_NOT_CONFIGURED', sent: 0, failed: 0 };
  else {
    let sent = 0, failed = 0;
    for (const s of slips) {
      if (!s.employee?.email) { failed++; continue; }
      try {
        const r = await sendMail({
          to: s.employee.email,
          subject: `Salary slip for ${label}`,
          text: `Hello ${s.employee.name},\n\nYour salary slip for ${label} is ready in the CRM (Payroll → My salary).\nEarned: ${rs(s.earned + s.additions)}\nDeductions: ${rs(s.totalDeductions)}\nNet pay: ${rs(s.net)}\n\nThis is an automated message.`,
        });
        if (r.delivered) sent++; else failed++;
      } catch { failed++; }
    }
    email = { delivered: sent > 0, sent, failed };
  }
  run.notifiedAt = new Date();
  await run.save();
  await audit(ctx, 'payroll.notify', { entity: 'PayrollRun', entityId: run._id, summary: `Sent ${label} salary slip notifications to ${slips.length} people (email ${email.delivered ? `sent ${email.sent}` : 'not sent'})` });
  return { notified: slips.length, email };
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

/** One slip: the employee sees their own finalised slips; payroll managers see any. Others get 404. */
export async function getSlip(ctx, id) {
  const s = await Payslip.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  const own = s && String(s.userId) === String(ctx.userId);
  if (!s || (!can(ctx, 'payroll.manage') && !(own && s.status === 'finalised' && can(ctx, 'payroll.self')))) throw ApiError.notFound('Salary slip not found');
  const t = await Tenant.findById(ctx.tenantId).select('name settings.legalName settings.address settings.gstin');
  const o = s.toJSON();
  o.bank = { ...o.bank, accountMasked: o.bank?.last4 ? `XXXX${o.bank.last4}` : null };
  delete o.bank.last4;
  o.label = monthLabel(s.month);
  o.company = { name: t?.settings?.legalName || t?.name, address: t?.settings?.address };
  return o;
}

/** The caller's finalised slips and current structure (masked bank). */
export async function mySalary(ctx) {
  const [slips, profile] = await Promise.all([
    Payslip.find({ tenantId: ctx.tenantId, userId: ctx.userId, status: 'finalised' }).sort({ month: -1 }).limit(36),
    HrProfile.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }),
  ]);
  return { slips: slips.map((s) => ({ ...slipSummary(s), label: monthLabel(s.month) })), profile: profilePublic(profile) };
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

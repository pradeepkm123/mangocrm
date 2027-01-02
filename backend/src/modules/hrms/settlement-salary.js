import { HrProfile, PayrollRun, Payslip } from '../hr/models.js';
import {
  attSettings, monthBounds, loadPeriod, buildDays, summarise, toMin, todayYmd,
} from '../hr/calendar.js';
import { computeMonthly, computeSlip, overtimeFromDays } from '../hr/pay-calc.js';
import { paySettings, rulesOf, salaryMode } from '../hr/payroll.service.js';
import { LIMITS } from './settlement-catalog.js';

/**
 * The salary of the LAST PART-MONTH of a leaver, and the earlier months payroll has not paid (docs/HRMS_PLAN.md H5).
 *
 * WHY THIS FILE EXISTS. `buildMonth` (hr/payroll.service.js) computes a whole month for a person and can not be told to stop
 * at a day: its only date option is `today` ("so far" cuts), and it pays every day of the month. The settlement has to pay up
 * to the confirmed last working day. So this is the smallest helper that can: it does NOT copy the maths. The arithmetic is
 * `computeMonthly` / `computeSlip` / `overtimeFromDays` of pay-calc.js, the days are `loadPeriod` / `buildDays` / `summarise`
 * of calendar.js, the rates are `paySettings`, the person's rules are `rulesOf` / `salaryMode`: exactly what `buildMonth` calls.
 * The only thing added is the cut: the days after the last working day are counted like the days before joining (`notJoined`),
 * which is how the payroll calculation already prorates a part-month for a new joiner. The glue (about fifteen lines, marked
 * below) mirrors `buildMonth`'s; a test proves that a "part-month" that ends on the last day of the month gives exactly the
 * payroll result, for a monthly and for a structured salary, so the two can not drift apart without a red test.
 *
 * Side effects: none. Nothing is saved, no advance recovery is synced, no adjustment is read (bonuses, reimbursements and
 * deductions are their own lines of the settlement, and advances are computed from the advance data).
 */

const r1 = (n) => Math.round(n * 10) / 10;
export const STAT_KEYS = ['pf', 'esi', 'pt', 'tds'];

/** Per-person shift rules, when the profile stores them (as payroll.service.js reads them; it does not export the reader). */
function attendanceRulesOf(p) {
  const raw = typeof p?.get === 'function' ? p.get('attendanceRules') : p?.attendanceRules;
  if (!raw) return {};
  return typeof raw.toObject === 'function' ? raw.toObject() : raw;
}

/**
 * Pure: the pay of one person for the days of `month` up to and including `lastDay`.
 *   profile   the HrProfile (salary, payRules, attendanceRules)
 *   all       the person's days of the WHOLE month (calendar.buildDays)
 *   rates     paySettings(ctx)          settings  attSettings(ctx)
 * `today` cuts what is known (days after today have no attendance yet), exactly as in payroll's "so far" view.
 */
export function partMonth({ profile, all, lastDay, today, settings, rates, month, daysInMonth }) {
  // --- the glue, as buildMonth has it, with the cut added ---
  const counted = all.filter((d) => d.date <= lastDay);
  const list = counted.filter((d) => d.date <= today);
  const notEmployed = all.filter((d) => d.code === 'na' || d.date > lastDay).length; // before joining, or after the last working day
  const s = { ...summarise(list, today), notJoined: notEmployed };
  const ar = attendanceRulesOf(profile);
  const mode = salaryMode(profile.salary);
  const absent = Math.max(0, r1(s.absent - 0.5 * s.halfDays)); // short-hour half days are charged as half days
  let c;
  if (mode === 'monthly') {
    const rules = rulesOf(profile);
    const shift = toMin(ar.shiftEnd || settings.shiftEnd) - toMin(ar.shiftStart || settings.shiftStart);
    c = computeMonthly({
      salary: profile.salary.monthly || profile.salary.gross, daysInMonth,
      counts: { leave: s.leave, absent, halfDays: s.halfDays, permissions: s.permissions, notJoined: s.notJoined },
      rules, flags: profile.salary, rates, month,
      overtimeMinutes: rules.overtimePerHour > 0 ? overtimeFromDays(list, shift) : 0,
      advances: [], adjustments: [],
    });
  } else {
    const unpaidDays = s.absent + s.unpaidLeave + s.notJoined;
    c = computeSlip({ structure: profile.salary, daysInMonth, unpaidDays, notJoined: s.notJoined, adjustments: [], advances: [], rules: rates, month });
    c.lopDays = r1(unpaidDays);
    Object.assign(c.calc, { leave: s.leave, absent, halfDays: s.halfDays, permissions: s.permissions });
  }
  // --- end of the glue ---
  const monthly = mode === 'monthly';
  return {
    mode, month, lastDay, daysInMonth, notEmployed, daysPaidFor: daysInMonth - notEmployed,
    paidDays: c.paidDays, lopDays: c.lopDays,
    // What the person earned of the part-month: the month's salary (prorated for the days not employed) less the cuts for leave and
    // permissions (monthly salary), or the prorated structure (structured salary, whose loss of pay is already inside `earned`).
    salaryPaise: monthly ? c.calc.monthSalary - c.calc.cuts : c.earned,
    monthSalaryPaise: monthly ? c.calc.monthSalary : c.earned,
    cutsPaise: monthly ? c.calc.cuts : 0,
    overtimePaise: c.calc.overtime || 0, overtimeMinutes: c.calc.overtimeMinutes || 0, overtimeRatePaise: c.calc.overtimeRate || 0,
    statutory: Object.fromEntries(STAT_KEYS.map((k) => [k, c.calc[k] || 0])),
    statutoryLines: c.deductions.filter((d) => STAT_KEYS.includes(d.key)).map((d) => ({ key: d.key, label: d.label, amount: d.amount })),
    counts: { present: s.present, leave: s.leave, absent, halfDays: s.halfDays, permissions: s.permissions, paidLeave: s.paidLeave, unpaidLeave: s.unpaidLeave, freeLeaveDays: c.calc.freeLeaveDays ?? null, freePermissions: c.calc.freePermissions ?? null },
    grossPaise: profile.salary.gross || 0,
    calc: c.calc,
  };
}

/**
 * The part-month of one person, read from the data: `{ available: false, reason }` when no salary is set for them, else what
 * `partMonth` says. `today` is a day, for tests and for a calculation made on a given day.
 */
export async function partMonthSlip(ctx, userId, lastDay, { today = todayYmd() } = {}) {
  const month = lastDay.slice(0, 7);
  const { from, to, days } = monthBounds(month);
  const profile = await HrProfile.findOne({ tenantId: ctx.tenantId, userId });
  if (!profile || !(profile.salary?.gross > 0)) return { available: false, reason: 'No salary is set for this person, so the final salary is not computed.', month };
  const [rates, settings] = await Promise.all([paySettings(ctx), attSettings(ctx)]);
  const period = await loadPeriod(ctx, [userId], from, to);
  const all = buildDays(period, settings, userId, from, to, today);
  return { available: true, ...partMonth({ profile, all, lastDay, today, settings, rates, month, daysInMonth: days }) };
}

const monthAfter = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 1)).toISOString().slice(0, 7); };
const monthBefore = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 2, 1)).toISOString().slice(0, 7); };
export const lastDayOfMonth = (m) => monthBounds(m).to;

/**
 * The months BEFORE the last month that payroll has not paid this person: a month with no FINALISED payslip of theirs, counted from
 * the later of their joining month and the first month the company finalised payroll (before that, payroll was not in use, so
 * nothing is "missing"). Each comes with what the payroll run of that month looks like. Read-only.
 */
export async function unpaidMonths(ctx, userId, { joinDate, lastDay }) {
  const lastMonth = lastDay.slice(0, 7);
  const firstRun = await PayrollRun.findOne({ tenantId: ctx.tenantId, status: 'finalised' }).sort({ month: 1 }).select('month').lean();
  if (!firstRun) return { payrollInUse: false, months: [], cut: false };
  const startMonth = joinDate && joinDate.slice(0, 7) > firstRun.month ? joinDate.slice(0, 7) : firstRun.month;
  const all = [];
  for (let m = startMonth; m < lastMonth; m = monthAfter(m)) all.push(m);
  if (!all.length) return { payrollInUse: true, months: [], cut: false };
  const [slips, runs] = await Promise.all([
    Payslip.find({ tenantId: ctx.tenantId, userId, month: { $in: all }, status: 'finalised' }).select('month').lean(),
    PayrollRun.find({ tenantId: ctx.tenantId, month: { $in: all } }).select('month status').lean(),
  ]);
  const paid = new Set(slips.map((s) => s.month));
  const run = new Map(runs.map((r) => [r.month, r.status]));
  const missing = all.filter((m) => !paid.has(m));
  const cut = missing.length > LIMITS.unpaidMonths;
  const months = missing.slice(-LIMITS.unpaidMonths).map((m) => ({ month: m, payrollRun: run.get(m) === 'finalised' ? 'finalised_without_slip' : run.get(m) === 'draft' ? 'draft' : 'none' }));
  return { payrollInUse: true, months, cut };
}

export { monthBefore, monthAfter };

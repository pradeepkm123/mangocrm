/**
 * Pure payroll arithmetic. Every amount is integer paise and nothing here touches the database,
 * so the live "so far" month view and a finalised payroll run always produce the same numbers.
 *
 * Two salary models:
 * - `monthly` (default): one monthly salary. Leave or absence beyond the person's free days costs
 *   salary ÷ 30 a day; a permission beyond the free ones, or a half day, costs salary ÷ 60.
 * - `structured`: basic + HRA + allowances, prorated by paid days (loss of pay), as before.
 * PF / ESI / professional tax / TDS apply to both when switched on for the person.
 */

export const roundRupee = (p) => Math.round(p / 100) * 100;
export const ceilRupee = (p) => Math.ceil(p / 100) * 100;
const r1 = (n) => Math.round(n * 10) / 10;
const rs = (paise) => `₹${(Math.round(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** Per-person rules used when a profile has none saved. */
export const RULE_DEFAULTS = { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 };

/**
 * Organization deduction rates (Payroll → Deduction rates). The defaults follow the central PF and
 * ESI rules and the Tamil Nadu professional tax slabs; organizations should confirm them with their
 * accountant. PT slabs are half-year income → tax for the half year.
 */
export const PAY_DEFAULTS = {
  pfRate: 12, // employee %, of the PF wage
  pfCompanyRate: 12, // company %, of the PF wage (shown on the slip, not deducted)
  pfBasicPct: 50, // monthly model: PF wage (basic) = this % of the month's salary
  pfWageCap: 1500000, // PF wage limit ₹15,000 for people on capped PF
  esiRate: 0.75, // employee %, of the month's salary
  esiCompanyRate: 3.25, // company %
  esiLimit: 2100000, // ESI applies only when the monthly salary is at most ₹21,000
  ptState: 'Tamil Nadu',
  ptMode: 'monthly', // 'monthly' = half-year tax ÷ 6 every month · 'halfyear' = full tax in September and March
  ptSlabs: [
    { upTo: 2100000, amount: 0 },
    { upTo: 3000000, amount: 18000 },
    { upTo: 4500000, amount: 42500 },
    { upTo: 6000000, amount: 93000 },
    { upTo: 7500000, amount: 102500 },
    { upTo: null, amount: 125000 },
  ],
};

/** Slab lookup: the first slab whose upper limit covers the amount (`upTo: null` = no limit). */
export function ptFor(amount, slabs = []) {
  const sorted = [...slabs].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
  return (sorted.find((s) => s.upTo === null || amount <= s.upTo) || { amount: 0 }).amount;
}

/** Professional tax for one month on the month's earned salary (half-year income ≈ 6 × that). */
export function ptMonth(earned, rates = PAY_DEFAULTS, month = '') {
  const halfYearTax = ptFor(earned * 6, rates.ptSlabs);
  if (rates.ptMode === 'halfyear') return ['09', '03'].includes(String(month).slice(5, 7)) ? halfYearTax : 0;
  return roundRupee(halfYearTax / 6);
}

// ---------- Income tax estimate (TDS) ----------
/** FY 2025-26 slabs in rupees: [upper limit, %]. */
const REGIMES = {
  new: { standard: 75000, rebateUpTo: 1200000, slabs: [[400000, 0], [800000, 5], [1200000, 10], [1600000, 15], [2000000, 20], [2400000, 25], [Infinity, 30]] },
  old: { standard: 50000, rebateUpTo: 500000, slabs: [[250000, 0], [500000, 5], [1000000, 20], [Infinity, 30]] },
};

/** Yearly income tax in rupees on a yearly salary in rupees (standard deduction, 87A rebate, 4% cess). */
export function annualTax(annual, regime = 'new') {
  const R = REGIMES[regime] || REGIMES.new;
  const taxable = Math.max(0, annual - R.standard);
  let tax = 0;
  let prev = 0;
  for (const [upTo, pct] of R.slabs) {
    if (taxable > prev) tax += ((Math.min(taxable, upTo) - prev) * pct) / 100;
    prev = upTo;
  }
  if (taxable <= R.rebateUpTo) tax = 0;
  else if (regime === 'new') tax = Math.min(tax, taxable - R.rebateUpTo); // marginal relief just above the rebate limit
  return Math.round(tax * 1.04);
}

/** Monthly TDS: none, an estimate from 12 × the monthly salary, or a fixed amount. */
export function tdsMonth(monthlySalary, mode, fixed = 0) {
  if (mode === 'fixed') return fixed || 0;
  if (mode === 'new' || mode === 'old') return roundRupee((annualTax((monthlySalary * 12) / 100, mode) * 100) / 12);
  return 0;
}
export const tdsModeOf = (s = {}) => s.tdsMode || (s.tds > 0 ? 'fixed' : 'none');

/**
 * PF, ESI, PT and TDS for one month.
 * - PF on the PF wage (basic, capped at the wage limit when the person's PF is capped), rounded.
 * - ESI on the month's earned salary while the monthly salary is within the ESI limit, rounded up.
 * - PT by half-year slab; TDS by the person's TDS choice.
 */
export function statutory({ basic, earned, gross, flags = {}, rates = PAY_DEFAULTS, month = '' }) {
  const out = { pf: 0, esi: 0, pt: 0, tds: 0, employerPf: 0, employerEsi: 0, lines: [] };
  if (flags.pfEnabled) {
    const capped = flags.pfCapped !== false;
    const wage = capped ? Math.min(basic, rates.pfWageCap) : basic;
    out.pf = roundRupee((wage * rates.pfRate) / 100);
    out.employerPf = roundRupee((wage * (rates.pfCompanyRate ?? rates.pfRate)) / 100);
    if (out.pf) out.lines.push({ key: 'pf', label: `Provident fund (${rates.pfRate}% of basic${capped && basic > rates.pfWageCap ? `, capped at ${rs(rates.pfWageCap)}` : ''})`, amount: out.pf });
  }
  if (flags.esiEnabled && (gross || 0) <= rates.esiLimit) {
    out.esi = ceilRupee((earned * rates.esiRate) / 100);
    out.employerEsi = ceilRupee((earned * (rates.esiCompanyRate ?? 0)) / 100);
    if (out.esi) out.lines.push({ key: 'esi', label: `ESI (${rates.esiRate}% of salary)`, amount: out.esi });
  }
  if (flags.ptEnabled) {
    out.pt = ptMonth(earned, rates, month);
    if (out.pt) out.lines.push({ key: 'pt', label: 'Professional tax', amount: out.pt });
  }
  const mode = tdsModeOf(flags);
  if (earned > 0 && mode !== 'none') {
    out.tds = tdsMonth(gross, mode, flags.tds);
    if (out.tds) out.lines.push({ key: 'tds', label: mode === 'fixed' ? 'Income tax (TDS)' : `Income tax (TDS, ${mode} regime estimate)`, amount: out.tds });
  }
  return out;
}

/** Advance lines (`advances` = [{ kind: 'advance' | 'petrol', amount, label }]) and one-off adjustments. */
function extras(advances = [], adjustments = []) {
  const earnings = [];
  const deductions = [];
  let plus = 0;
  let minus = 0;
  let advance = 0;
  let petrol = 0;
  for (const a of advances) {
    if (!(a.amount > 0)) continue;
    if (a.kind === 'petrol') petrol += a.amount;
    else advance += a.amount;
    deductions.push({ key: a.kind === 'petrol' ? 'petrol' : 'advance', label: a.label || (a.kind === 'petrol' ? 'Petrol advance' : 'Advance'), amount: a.amount });
  }
  for (const a of adjustments) {
    if (a.kind === 'bonus' || a.kind === 'reimbursement') {
      plus += a.amount;
      earnings.push({ key: a.kind, label: `${a.kind === 'bonus' ? 'Bonus' : 'Reimbursement'}: ${a.reason}`, amount: a.amount });
    } else if (a.kind === 'advance_recovery') {
      advance += a.amount;
      deductions.push({ key: a.kind, label: `Advance recovery: ${a.reason}`, amount: a.amount });
    } else {
      minus += a.amount;
      deductions.push({ key: a.kind, label: `Deduction: ${a.reason}`, amount: a.amount });
    }
  }
  return { earnings, deductions, plus, minus, advance, petrol };
}

/**
 * Structured salary slip (basic / HRA / allowances).
 * - Earned components = structure × paid days ÷ days in month (loss of pay for absent days, unpaid
 *   leave and days before joining).
 * - Statutory deductions as in statutory(); adjustments add (bonus, reimbursement) or subtract.
 */
export function computeSlip({ structure, daysInMonth, unpaidDays = 0, notJoined = 0, adjustments = [], advances = [], rules = PAY_DEFAULTS, month = '' }) {
  const paidDays = Math.max(0, Math.round((daysInMonth - unpaidDays) * 10) / 10);
  const f = daysInMonth ? paidDays / daysInMonth : 0;
  const basic = Math.round((structure.basic || 0) * f);
  const hra = Math.round((structure.hra || 0) * f);
  const allowances = Math.round((structure.allowances || 0) * f);
  const earned = basic + hra + allowances;
  const gross = structure.gross || 0;
  const earnings = [
    { key: 'basic', label: 'Basic', amount: basic },
    { key: 'hra', label: 'House rent allowance', amount: hra },
    { key: 'allowances', label: 'Other allowances', amount: allowances },
  ];
  const st = statutory({ basic, earned, gross, flags: structure, rates: rules, month });
  const x = extras(advances, adjustments);
  earnings.push(...x.earnings);
  const deductions = [...st.lines, ...x.deductions];
  const totalDeductions = deductions.reduce((s, d) => s + d.amount, 0);
  const monthSalary = daysInMonth ? Math.round((gross * (daysInMonth - notJoined)) / daysInMonth) : 0;
  const net = earned + x.plus - totalDeductions;
  return {
    paidDays, earned, additions: x.plus, earnings, deductions, totalDeductions, net,
    calc: {
      salary: gross, monthSalary, cuts: Math.max(0, monthSalary - earned), overtime: 0, overtimeMinutes: 0,
      advance: x.advance, petrol: x.petrol, pf: st.pf, esi: st.esi, pt: st.pt, tds: st.tds, statutory: st.pf + st.esi + st.pt + st.tds,
      employerPf: st.employerPf, employerEsi: st.employerEsi, otherPlus: x.plus, otherMinus: x.minus,
    },
  };
}

/**
 * Simple monthly salary slip.
 * `counts` come from the attendance register (calendar.js summarise): leave and absent days
 * (fractions allowed), short-hour half days, own permissions, present / working days and days
 * before joining.
 */
export function computeMonthly({ salary, daysInMonth, counts = {}, rules = RULE_DEFAULTS, flags = {}, rates = PAY_DEFAULTS, month = '', overtimeMinutes = 0, advances = [], adjustments = [] }) {
  const notJoined = counts.notJoined || 0;
  const monthSalary = notJoined && daysInMonth ? roundRupee((salary * (daysInMonth - notJoined)) / daysInMonth) : salary;
  const perDay = salary / 30;
  const halfDay = salary / 60;
  const freeLeaveDays = rules.freeLeaveDays ?? RULE_DEFAULTS.freeLeaveDays;
  const freePermissions = rules.freePermissions ?? RULE_DEFAULTS.freePermissions;
  const leave = r1(counts.leave || 0);
  const absent = r1(counts.absent || 0);
  const halfDays = counts.halfDays || 0;
  const permissions = counts.permissions || 0;
  const extraDays = Math.max(0, r1(leave + absent - freeLeaveDays));
  const extraPermissions = Math.max(0, permissions - freePermissions);
  const cuts = Math.min(monthSalary, roundRupee(extraDays * perDay + (extraPermissions + halfDays) * halfDay));
  const earned = monthSalary - cuts;
  const rate = rules.overtimePerHour || 0;
  const overtime = rate > 0 ? roundRupee((overtimeMinutes / 60) * rate) : 0;

  const st = statutory({ basic: Math.round((earned * (rates.pfBasicPct ?? 50)) / 100), earned, gross: salary, flags, rates, month });
  const x = extras(advances, adjustments);
  const earnings = [{ key: 'salary', label: 'Salary for the month', amount: monthSalary }];
  if (overtime) earnings.push({ key: 'overtime', label: `Overtime (${r1(overtimeMinutes / 60)} h × ${rs(rate)})`, amount: overtime });
  earnings.push(...x.earnings);
  const deductions = [];
  if (cuts) deductions.push({ key: 'cuts', label: 'Leave / permission deductions', amount: cuts });
  deductions.push(...x.deductions.filter((d) => d.key === 'advance' || d.key === 'petrol' || d.key === 'advance_recovery'), ...st.lines, ...x.deductions.filter((d) => d.key === 'deduction'));
  const additions = overtime + x.plus;
  const totalDeductions = deductions.reduce((s, d) => s + d.amount, 0);
  const lopDays = r1(extraDays + (extraPermissions + halfDays) / 2);
  return {
    paidDays: Math.max(0, r1(daysInMonth - notJoined - lopDays)),
    lopDays,
    earned: monthSalary,
    additions,
    earnings,
    deductions,
    totalDeductions,
    net: monthSalary + additions - totalDeductions,
    calc: {
      salary, perDay: Math.round(perDay), halfDay: Math.round(halfDay), monthSalary,
      leave, absent, halfDays, permissions, freeLeaveDays, freePermissions, extraDays, extraPermissions, cuts,
      overtimeMinutes: rate > 0 ? overtimeMinutes : 0, overtimeRate: rate, overtime,
      advance: x.advance, petrol: x.petrol, pf: st.pf, esi: st.esi, pt: st.pt, tds: st.tds, statutory: st.pf + st.esi + st.pt + st.tds,
      employerPf: st.employerPf, employerEsi: st.employerEsi, otherPlus: x.plus, otherMinus: x.minus,
    },
  };
}

/**
 * Overtime minutes from register days: minutes beyond the shift on working days (only when at
 * least 30 minutes over) plus all minutes worked on a week-off, holiday or company leave day.
 */
export function overtimeFromDays(days, shiftMinutes) {
  let total = 0;
  for (const d of days) {
    if (!(d.minutes > 0)) continue;
    if (d.extra) total += d.minutes;
    else if (shiftMinutes > 0 && d.minutes - shiftMinutes >= 30) total += d.minutes - shiftMinutes;
  }
  return total;
}

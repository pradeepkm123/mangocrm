import { User, PayAdjustment } from '../../models/index.js';
import { HrProfile, Payslip, LeaveRequest } from '../hr/models.js';
import { attSettings, todayYmd, monthLabel } from '../hr/calendar.js';
import { list as advanceList } from '../hr/advances.service.js';
import { unreturnedOrDamagedForUser } from './assets-api.js';
import { noticeOf } from './exit-calc.js';
import { ASSET_NOTICE, LIMITS } from './settlement-catalog.js';
import { partMonthSlip, unpaidMonths, lastDayOfMonth } from './settlement-salary.js';
import { orderLines } from './settlement-lines.js';

/**
 * THE CALCULATION (docs/HRMS_PLAN.md H5, brief 7): the system lines of a settlement, each with where its figure came from and
 * the numbers it used. READ-ONLY: nothing is saved, no payroll is run, no advance is recovered, no asset is touched.
 *
 * Where each figure comes from, and which lines are MANUAL because nothing in the codebase holds the figure:
 *  - final salary           system: the payroll calculation for the last part-month (settlement-salary.js), cut at the last working day
 *  - overtime               system: the same calculation, when the person has an overtime rate; else no line (manual)
 *  - statutory lines        system: PF, ESI, professional tax and TDS as the payroll calculation yields for that part-month
 *  - unpaid earlier months  system, information: months with no finalised payslip of the person; HR confirms each with an amount
 *  - pending bonus, reimbursement, deduction   system: the payroll adjustments (PayAdjustment) of months payroll has not paid
 *  - leave encashment       system: the leave balance of the year of the last day x the daily rate, for the leave types the company listed
 *  - advances               system: what is still owed of each salary or petrol advance (recoveries in finalised payroll months)
 *  - notice recovery        system, only when the company switched it on and the notice was not waived
 *  - unreturned, damaged or lost assets   system, information only: NEVER an amount (the purchase value is not used at all)
 *  - incentives, gratuity and other benefits, loan recovery, other deductions, adjustments, asset recoveries   MANUAL: no record exists, or the
 *    decision is a person's (settlement-catalog.js MANUAL_COMPONENTS)
 */

/** The month alone, in words ("December"), from a YYYY-MM month. */
const monthName = (ym) => new Date(`${ym}-15T12:00:00Z`).toLocaleDateString('en-IN', { month: 'long', timeZone: 'UTC' });
/** A day in words ("5 August 2026"), from a YYYY-MM-DD day. */
const dayWords = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
/** The days of the last part-month that are paid for, in words and from the real last working day: "1 to 15 December". */
export const partMonthWords = (lastDay) => `1 to ${Number(lastDay.slice(8))} ${monthName(lastDay.slice(0, 7))}`;

export const rs = (paise) => `Rs. ${((paise || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const sys = (f) => ({
  kind: 'system', info: false, capped: false, needsConfirmation: false, order: 0, ...f, systemPaise: f.amountPaise,
});

/** Leave taken (approved) and waiting (pending) of one type in a year: the same sums the leave page's balances use. */
async function usedDays(ctx, userId, leaveType, year) {
  const rows = await LeaveRequest.aggregate([
    { $match: { tenantId: ctx.tenantId, userId, kind: 'leave', leaveType, status: { $in: ['approved', 'pending'] }, from: { $gte: `${year}-01-01`, $lte: `${year}-12-31` } } },
    { $group: { _id: '$status', days: { $sum: '$days' } } },
  ]);
  const of = (s) => rows.find((r) => r._id === s)?.days || 0;
  return { taken: of('approved'), pending: of('pending') };
}

/** Leave encashment of the year of the last working day: each listed type's balance, the days (capped), the rate. */
async function leaveEncashment(ctx, r, profile, settings) {
  if (!settings.encashableLeaveTypes.length) return { line: null, note: 'No leave type is marked as encashable in the settlement settings, so no leave encashment is computed.' };
  const year = r.lastDay.slice(0, 4);
  const att = await attSettings(ctx);
  const gross = profile?.salary?.gross || 0;
  const types = [];
  for (const name of settings.encashableLeaveTypes) {
    const t = (att.leaveTypes || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!t || t.paid === false) { types.push({ type: name, missing: true, perYear: null, taken: 0, pending: 0, left: null }); continue; }
    const used = await usedDays(ctx, r.userId, t.name, year);
    const perYear = t.perYear > 0 ? t.perYear : null;
    types.push({ type: t.name, perYear, taken: used.taken, pending: used.pending, left: perYear === null ? null : Math.max(0, perYear - used.taken - used.pending) });
  }
  const available = types.reduce((sum, t) => sum + (t.left || 0), 0);
  const capped = settings.encashCapDays !== null && available > settings.encashCapDays;
  const days = capped ? settings.encashCapDays : available;
  const ratePaise = gross ? Math.round(gross / settings.dailyRateDays) : 0;
  const amountPaise = gross ? Math.round((days * gross) / settings.dailyRateDays) : 0;
  const noBalance = types.filter((t) => t.left === null && !t.missing).map((t) => t.type);
  return {
    line: sys({
      key: 'leave_encashment', side: 'earning', topic: 'leave_encashment', label: 'Leave encashment', amountPaise,
      source: `Leave balances of ${year} and the daily rate (monthly salary / ${settings.dailyRateDays})`,
      basis: {
        year, types, availableDays: available, days, capDays: settings.encashCapDays, capped, dailyRateDays: settings.dailyRateDays, monthlySalaryPaise: gross, dailyRatePaise: ratePaise,
        summary: `${days} day${days === 1 ? '' : 's'} x ${rs(ratePaise)} a day (monthly salary ${rs(gross)} / ${settings.dailyRateDays})${capped ? `, capped at ${settings.encashCapDays} days` : ''}`,
        ...(noBalance.length ? { unlimited: noBalance } : {}),
        ...(gross ? {} : { reason: 'No salary is set for this person, so no rate can be worked out.' }),
      },
    }),
    note: noBalance.length ? `${noBalance.join(', ')} has no yearly allowance in the attendance settings, so its balance is not known and nothing is encashed for it.` : null,
  };
}

/** What is still owed of each advance: the amount less the recoveries in FINALISED payroll months (a draft month has not taken anything yet). */
async function advanceLines(ctx, userId) {
  const { items } = await advanceList(ctx, { userId: String(userId) });
  const lines = [];
  let scheduled = 0;
  for (const a of items) {
    if (a.status === 'cancelled') continue; // written off in payroll
    const balance = Math.max(0, a.amount - a.recovered);
    scheduled += a.scheduled || 0;
    if (!balance) continue;
    const title = a.kind === 'petrol' ? 'Petrol advance' : 'Advance';
    lines.push(sys({
      key: `advance:${String(a.id || a._id)}`, side: 'deduction', topic: 'advance', label: `${title} given ${dayWords(a.givenOn)}`, amountPaise: balance, capped: true,
      source: 'Advances (the amount given less the recoveries in finalised payroll months)',
      basis: { advanceId: String(a.id || a._id), kind: a.kind || 'advance', givenOn: a.givenOn, amountPaise: a.amount, recoveredPaise: a.recovered, balancePaise: balance, status: a.status, summary: `${rs(a.amount)} given, ${rs(a.recovered)} recovered in finalised payroll, ${rs(balance)} still owed` },
    }));
  }
  return { lines, scheduled };
}

const PENDING_KINDS = { bonus: { side: 'earning', topic: 'bonus', title: 'Bonus' }, reimbursement: { side: 'earning', topic: 'reimbursement', title: 'Reimbursement' }, deduction: { side: 'deduction', topic: 'other', title: 'Deduction' } };

/**
 * The lines of a settlement for one resignation. `r` is the resignation (a plain object), `settings` the effective settlement
 * settings. Returns `{ lines, warnings, notes, lastDay, today }`: `warnings` are things to look at (payroll overlap), `notes` explain
 * what was not computed and why.
 */
export async function calculate(ctx, r, settings, { today = todayYmd() } = {}) {
  const userId = r.userId;
  const lastDay = r.lastDay;
  const lastMonth = lastDay.slice(0, 7);
  const [user, profile] = await Promise.all([
    User.findOne({ tenantId: ctx.tenantId, _id: userId }).select('name').setOptions({ withDeleted: true }).lean(),
    HrProfile.findOne({ tenantId: ctx.tenantId, userId }),
  ]);
  const lines = [];
  const warnings = [];
  const notes = [];
  const gross = profile?.salary?.gross || 0;

  // ----- Final salary, statutory lines and overtime: the payroll calculation for the last part-month -----
  const paid = await Payslip.findOne({ tenantId: ctx.tenantId, userId, month: lastMonth, status: 'finalised' }).select('net').lean();
  if (paid) {
    lines.push(sys({
      key: 'final_salary', side: 'earning', topic: 'salary', label: `Final salary for ${monthLabel(lastMonth)}`, amountPaise: 0, info: false,
      source: 'Payroll: the salary of this month was already paid in a finalised payroll run',
      basis: { month: lastMonth, alreadyPaid: true, slipNetPaise: paid.net, summary: `Payroll for ${lastMonth} is finalised with a slip for this person (net ${rs(paid.net)}): the salary is not paid again here.` },
    }));
    warnings.push({ code: 'month_already_paid', text: `Payroll for ${lastMonth} is finalised with a slip for this employee, so no final salary is added. If that slip paid days after the last working day, record the difference as a deduction with a reason.` });
  } else {
    const slip = await partMonthSlip(ctx, userId, lastDay, { today });
    if (!slip.available) {
      lines.push(sys({
        key: 'final_salary', side: 'earning', topic: 'salary', label: `Final salary for ${monthLabel(lastMonth)}`, amountPaise: 0, needsConfirmation: true,
        source: 'Payroll calculation (not possible: no salary set)', basis: { month: lastMonth, reason: slip.reason, summary: slip.reason },
      }));
    } else {
      const c = slip.counts;
      lines.push(sys({
        key: 'final_salary', side: 'earning', topic: 'salary', label: `Final salary for ${monthLabel(lastMonth)} (${partMonthWords(lastDay)})`, amountPaise: slip.salaryPaise,
        source: `Payroll calculation for the last part-month, cut at the last working day ${lastDay}`,
        basis: {
          month: lastMonth, mode: slip.mode, lastDay, daysInMonth: slip.daysInMonth, daysPaidFor: slip.daysPaidFor, daysNotEmployed: slip.notEmployed, monthlySalaryPaise: slip.grossPaise,
          monthSalaryPaise: slip.monthSalaryPaise, cutsPaise: slip.cutsPaise, leaveDays: c.leave, absentDays: c.absent, halfDays: c.halfDays, permissions: c.permissions, freeLeaveDays: c.freeLeaveDays, freePermissions: c.freePermissions,
          paidDays: slip.paidDays, lopDays: slip.lopDays,
          summary: `${slip.daysPaidFor} of ${slip.daysInMonth} days of ${rs(slip.grossPaise)}${slip.cutsPaise ? `, less ${rs(slip.cutsPaise)} for leave and permissions` : ''}${slip.mode === 'structured' && slip.lopDays ? `, ${slip.lopDays} days of loss of pay` : ''}`,
        },
      }));
      if (slip.overtimePaise > 0) {
        lines.push(sys({
          key: 'overtime', side: 'earning', topic: 'overtime', label: 'Overtime', amountPaise: slip.overtimePaise, source: 'Attendance (minutes beyond the shift) x the overtime rate of the person',
          basis: { month: lastMonth, overtimeMinutes: slip.overtimeMinutes, ratePerHourPaise: slip.overtimeRatePaise, summary: `${Math.round((slip.overtimeMinutes / 60) * 10) / 10} h at ${rs(slip.overtimeRatePaise)} an hour` },
        }));
      } else notes.push('No overtime is added: the person has no overtime rate, or worked no overtime. Enter it by hand if it is owed.');
      for (const d of slip.statutoryLines) {
        lines.push(sys({
          key: `stat:${d.key}`, side: 'deduction', topic: 'statutory', label: d.label, amountPaise: d.amount, source: `Payroll calculation for the part-month (${d.key.toUpperCase()}), on the salary above`,
          basis: { month: lastMonth, code: d.key, onSalaryPaise: slip.salaryPaise, summary: `${d.label}: as the payroll calculation yields for this month` },
        }));
      }
    }
  }

  // ----- Earlier months payroll has not paid: information lines HR confirms -----
  const unpaid = await unpaidMonths(ctx, userId, { joinDate: profile?.joinDate, lastDay });
  for (const m of unpaid.months) {
    const slip = await partMonthSlip(ctx, userId, lastDayOfMonth(m.month), { today });
    lines.push(sys({
      key: `unpaid_month:${m.month}`, side: 'earning', topic: 'unpaid_month', label: `Salary for ${monthLabel(m.month)}: no finalised payslip`, amountPaise: 0, needsConfirmation: true,
      source: 'Payroll: no finalised payslip of this person for the month',
      basis: {
        month: m.month, payrollRun: m.payrollRun, ...(slip.available ? { suggestedPaise: slip.salaryPaise } : { suggestedPaise: null }),
        summary: `${m.payrollRun === 'none' ? 'Payroll was not run for this month' : m.payrollRun === 'draft' ? 'Payroll for this month is still a draft' : 'Payroll for this month is finalised without a slip for this person'}. ${slip.available ? `At the current salary and the attendance register the month comes to ${rs(slip.salaryPaise)} before deductions.` : 'No salary is set, so no figure is suggested.'} Enter the amount that is owed, or 0 with the reason if it was paid another way.`,
      },
    }));
  }
  if (unpaid.cut) notes.push(`More than ${LIMITS.unpaidMonths} earlier months have no finalised payslip: only the latest ${LIMITS.unpaidMonths} are listed.`);

  // ----- Payroll adjustments not paid yet: bonuses, reimbursements, deductions -----
  const finalised = new Set((await Payslip.find({ tenantId: ctx.tenantId, userId, status: 'finalised' }).select('month').lean()).map((s) => s.month));
  const adjustments = await PayAdjustment.find({ tenantId: ctx.tenantId, userId, kind: { $in: Object.keys(PENDING_KINDS) }, month: { $lte: lastMonth } }).sort({ month: 1, createdAt: 1 });
  for (const a of adjustments.filter((x) => !finalised.has(x.month))) {
    const k = PENDING_KINDS[a.kind];
    lines.push(sys({
      key: `adj:${a._id}`, side: k.side, topic: k.topic, label: `${k.title} of ${monthLabel(a.month)}`, amountPaise: a.amount,
      source: 'Payroll adjustments (recorded for a month payroll has not paid to this person)',
      basis: { adjustmentId: String(a._id), kind: a.kind, month: a.month, reason: a.reason, summary: `${k.title} of ${monthLabel(a.month)}: ${a.reason}` },
    }));
  }

  // ----- Leave encashment -----
  const enc = await leaveEncashment(ctx, r, profile, settings);
  if (enc.line) lines.push(enc.line);
  if (enc.note) notes.push(enc.note);

  // ----- Advances -----
  const adv = await advanceLines(ctx, userId);
  lines.push(...adv.lines);
  if (adv.scheduled > 0) warnings.push({ code: 'advance_scheduled', text: 'A payroll month that is still a draft already has an advance recovery scheduled for this employee. Do not finalise that month with their slip: the settlement recovers what is owed.' });

  // ----- Notice recovery -----
  if (settings.recoverShortNotice) {
    const n = noticeOf(r, today);
    if (n.waived) notes.push('The Super Admin waived the notice period, so no notice recovery is computed.');
    else if (n.shorterThanNotice && n.shortBy > 0) {
      const rate = gross ? Math.round(gross / settings.dailyRateDays) : 0;
      lines.push(sys({
        key: 'notice_recovery', side: 'deduction', topic: 'notice', label: 'Notice period not served', amountPaise: rate * n.shortBy, capped: true,
        source: `Notice of ${n.noticeDays} days against the last working day, at the daily rate (monthly salary / ${settings.dailyRateDays})`,
        basis: { noticeDays: n.noticeDays, endsOn: n.endsOn, lastDay, shortByDays: n.shortBy, dailyRatePaise: rate, monthlySalaryPaise: gross, summary: `${n.shortBy} day${n.shortBy === 1 ? '' : 's'} short of the ${n.noticeDays}-day notice x ${rs(rate)} a day`, ...(gross ? {} : { reason: 'No salary is set, so no rate can be worked out.' }) },
      }));
    } else notes.push('The notice period was served in full, so no notice recovery is computed.');
  }

  // ----- Assets: information only, never an amount -----
  for (const a of await unreturnedOrDamagedForUser(ctx, userId)) {
    lines.push(sys({
      key: `asset:${a.id}:${a.state}`, side: 'deduction', topic: 'asset', label: `${a.tag} ${a.name}: ${a.state}`, amountPaise: 0, info: true,
      source: 'Asset register (shown for information: no amount is ever taken from the purchase value)',
      basis: { assetId: a.id, tag: a.tag, category: a.category, state: a.state, notice: ASSET_NOTICE, detail: a.note, summary: `${a.name} (${a.tag}) is ${a.state}. ${ASSET_NOTICE}` },
    }));
  }

  if (!user) notes.push('The employee record could not be read.');
  return { lines: orderLines(lines), warnings, notes, lastDay, today };
}

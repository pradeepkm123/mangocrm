import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const YM = /^\d{4}-\d{2}$/;
const HM = /^\d{2}:\d{2}$/;

/**
 * HR profile: employment and pay details kept outside the User model (date of birth, joining
 * date, salary structure, bank account). One row per user. The bank account number is stored
 * AES-256-GCM encrypted (`bank.accountEnc`, never selected by default); responses carry only the
 * last four digits.
 */
const hrProfileSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  employeeCode: { type: String, trim: true, maxlength: 30 },
  dob: { type: String, match: YMD },
  birthdayWishedOn: { type: String, match: YMD }, // the day this year's birthday wishes went out (holidays job)
  joinDate: { type: String, match: YMD },
  salary: {
    // 'monthly' = one monthly salary with ÷30 / ÷60 cuts beyond free days; 'structured' = basic + HRA + allowances.
    // Unset on older profiles: those with a basic are structured, the rest monthly (see payroll.service salaryMode).
    mode: { type: String, enum: ['monthly', 'structured'] },
    monthly: { type: Number, default: 0, min: 0 }, // paise per month (monthly mode)
    basic: { type: Number, default: 0, min: 0 }, // paise per month
    hra: { type: Number, default: 0, min: 0 },
    allowances: { type: Number, default: 0, min: 0 },
    gross: { type: Number, default: 0, min: 0 }, // basic + hra + allowances
    pfEnabled: { type: Boolean, default: false },
    pfCapped: { type: Boolean, default: true },
    esiEnabled: { type: Boolean, default: false },
    ptEnabled: { type: Boolean, default: false },
    tds: { type: Number, default: 0, min: 0 }, // paise per month when tdsMode is 'fixed'
    tdsMode: { type: String, enum: ['none', 'new', 'old', 'fixed'] }, // unset: 'fixed' if tds > 0, else 'none'
  },
  // Per-person pay rules (monthly mode). Missing values fall back to RULE_DEFAULTS in pay-calc.js.
  payRules: {
    freeLeaveDays: { type: Number, min: 0, max: 31 }, // leave + absent days a month without a cut
    freePermissions: { type: Number, min: 0, max: 31 }, // permissions a month without a cut
    overtimePerHour: { type: Number, min: 0 }, // paise
  },
  bank: {
    accountName: { type: String, trim: true, maxlength: 120 },
    bankName: { type: String, trim: true, maxlength: 120 },
    accountEnc: { type: String, select: false },
    last4: { type: String, maxlength: 4 },
    ifsc: { type: String, trim: true, uppercase: true, maxlength: 11 },
    branch: { type: String, trim: true, maxlength: 120 },
    upi: { type: String, trim: true, maxlength: 80 },
  },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
// Department and skills (modules/work): used to suggest who could take a to-do. The person sees their
// own and can ask HR to correct them.
hrProfileSchema.add({
  department: { type: String, trim: true, maxlength: 60 },
  skills: { type: [{ type: String, trim: true, maxlength: 40 }], default: undefined },
});
applyCommon(hrProfileSchema, { soft: false });
hrProfileSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
/**
 * Optional per-person shift rules laid over the organization's attendance settings (calendar.js
 * effectiveRules). A missing field means "use the organization's"; weeklyOff [] means no week-off.
 * Payroll and the register read the same effective rules.
 */
hrProfileSchema.add({
  attendanceRules: {
    type: new Schema({
      shiftStart: { type: String, match: HM },
      shiftEnd: { type: String, match: HM },
      graceMinutes: { type: Number, min: 0, max: 240 },
      weeklyOff: { type: [Number], default: undefined },
    }, { _id: false }),
    default: undefined,
  },
});
export const HrProfile = model('HrProfile', hrProfileSchema);

const punchSchema = new Schema({
  at: { type: Date, required: true },
  lat: Number,
  lng: Number,
  accuracy: Number, // metres, as reported by the device
  distanceM: Number, // to the nearest office
  officeName: String,
  outside: { type: Boolean, default: false }, // beyond the office radius (flagged)
  selfieId: { type: ObjectId, ref: 'FileObject' },
  by: { type: String, enum: ['self', 'admin', 'request'], default: 'self' },
  place: String, // customer site or place, for punches from an approved attendance request
  requestId: { type: ObjectId, ref: 'LeaveRequest' },
}, { _id: false });

/**
 * One attendance day per user (IST date). Check-in/out are stored as instants; `late` is fixed at
 * check-in time using the shift rules in force then. `override` is an admin decision for the day
 * (present / half / absent / leave / holiday / weekoff) that wins over computed status.
 */
const attendanceSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  date: { type: String, required: true, match: YMD },
  checkIn: { type: punchSchema, default: undefined },
  checkOut: { type: punchSchema, default: undefined },
  late: { type: Boolean, default: false },
  lateMinutes: { type: Number, default: 0 },
  override: {
    status: { type: String, enum: ['present', 'half', 'absent', 'leave', 'holiday', 'weekoff'] },
    reason: String,
    by: { type: ObjectId, ref: 'User' },
    byName: String,
    at: Date,
  },
  corrections: [{
    by: { type: ObjectId, ref: 'User' },
    byName: String,
    at: { type: Date, default: Date.now },
    reason: String,
    changes: Schema.Types.Mixed,
  }],
}, { timestamps: true });
applyCommon(attendanceSchema, { soft: false });
attendanceSchema.index({ tenantId: 1, userId: 1, date: 1 }, { unique: true });
attendanceSchema.index({ tenantId: 1, date: 1 });
export const Attendance = model('Attendance', attendanceSchema);

/**
 * A request that needs approval:
 * - leave: a date range, optional half day;
 * - permission: a few hours on one date (morning = come in late, evening = leave early);
 * - weekoff: take `from` off instead of the usual week-off `workDate` of the same Monday–Sunday week;
 * - attendance: a check-in and/or check-out (`site`) from the office, home, a customer site or
 *   another place (or forgotten), with the location pin and the place; it becomes the punch once approved.
 * Cancelling an approved request needs approval again: `cancelRequest` holds the ask while the
 * request stays approved; approving it moves the request to `cancelled`.
 */
const siteSchema = new Schema({
  type: { type: String, enum: ['in', 'out', 'both'], required: true }, // both = a check-in and a check-out of the same day
  at: { type: Date, required: true }, // the check-in (in / both) or the check-out (out)
  outAt: Date, // both: the check-out
  // Where they worked: at an office, from home, at a customer site or another place (unset on older requests).
  where: { type: String, enum: ['office', 'home', 'customer', 'other'] },
  customerId: { type: ObjectId, ref: 'Customer' }, // the customer visited, when picked from the CRM
  place: { type: String, maxlength: 120 },
  phone: { type: String, maxlength: 20 },
  lat: Number,
  lng: Number,
  accuracy: Number,
  distanceM: Number,
  officeName: String,
  outside: Boolean, // the pin was beyond the office radius (unset on older requests: they always were)
}, { _id: false });

const leaveSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: ['leave', 'permission', 'weekoff', 'attendance'], required: true },
  slot: { type: String, enum: ['morning', 'evening'] }, // permission: come in late / leave early
  workDate: { type: String, match: YMD }, // weekoff: the usual week-off that becomes a working day
  site: { type: siteSchema, default: undefined }, // attendance request
  appliedBy: { type: ObjectId, ref: 'User' }, // set when someone applied on the person's behalf
  appliedByName: String,
  leaveType: { type: String, maxlength: 60 },
  paid: { type: Boolean, default: true }, // from the leave type at the time of applying
  from: { type: String, required: true, match: YMD },
  to: { type: String, required: true, match: YMD },
  half: { type: String, enum: ['first', 'second'] }, // half-day leave (from === to)
  fromTime: { type: String, match: HM },
  toTime: { type: String, match: HM },
  days: { type: Number, default: 0 }, // working days requested (0.5 for a half day)
  // Required for leave, permission and week-off; optional on an attendance request (where and the pin say most of it).
  reason: { type: String, required: function () { return this.kind !== 'attendance'; }, maxlength: 500 },
  status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  decisionNote: String,
  cancelRequest: { reason: String, at: Date },
  cancelNote: String,
}, { timestamps: true });
applyCommon(leaveSchema);
leaveSchema.index({ tenantId: 1, userId: 1, from: 1 });
leaveSchema.index({ tenantId: 1, status: 1, from: 1 });
leaveSchema.index({ tenantId: 1, userId: 1, workDate: 1 }, { partialFilterExpression: { workDate: { $exists: true } } });
export const LeaveRequest = model('LeaveRequest', leaveSchema);

/**
 * Leave or permission given by the company (festivals, special days) to everyone or chosen people.
 * Not counted against anyone's leave; the register shows it as a paid day off.
 */
const companyLeaveSchema = new Schema({
  kind: { type: String, enum: ['leave', 'permission'], required: true },
  from: { type: String, required: true, match: YMD },
  to: { type: String, required: true, match: YMD },
  fromTime: { type: String, match: HM },
  toTime: { type: String, match: HM },
  reason: { type: String, required: true, maxlength: 300 },
  everyone: { type: Boolean, default: false },
  userIds: [{ type: ObjectId, ref: 'User' }], // active grants
  cancelledUserIds: [{ type: ObjectId, ref: 'User' }],
  status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(companyLeaveSchema);
companyLeaveSchema.index({ tenantId: 1, from: 1 });
export const CompanyLeave = model('CompanyLeave', companyLeaveSchema);

/** A payroll month. Draft runs can be recomputed; finalised runs are locked. */
const payrollRunSchema = new Schema({
  month: { type: String, required: true, match: YM },
  status: { type: String, enum: ['draft', 'finalised'], default: 'draft' },
  computedAt: Date,
  computedBy: { type: ObjectId, ref: 'User' },
  finalisedAt: Date,
  finalisedBy: { type: ObjectId, ref: 'User' },
  finalisedByName: String,
  notifiedAt: Date,
  totals: {
    employees: { type: Number, default: 0 },
    gross: { type: Number, default: 0 },
    earned: { type: Number, default: 0 },
    statutory: { type: Number, default: 0 },
    adjustmentsPlus: { type: Number, default: 0 },
    adjustmentsMinus: { type: Number, default: 0 },
    cuts: { type: Number, default: 0 }, // leave / permission cuts (monthly model) and loss of pay
    advances: { type: Number, default: 0 },
    petrol: { type: Number, default: 0 },
    net: { type: Number, default: 0 },
  },
}, { timestamps: true });
applyCommon(payrollRunSchema, { soft: false });
payrollRunSchema.index({ tenantId: 1, month: 1 }, { unique: true });
export const PayrollRun = model('PayrollRun', payrollRunSchema);

const lineSchema = new Schema({ key: String, label: String, amount: Number }, { _id: false });

/** One employee's salary slip for a month (a snapshot: later profile edits do not change it). */
const payslipSchema = new Schema({
  runId: { type: ObjectId, ref: 'PayrollRun', required: true },
  month: { type: String, required: true, match: YM },
  status: { type: String, enum: ['draft', 'finalised'], default: 'draft' },
  userId: { type: ObjectId, ref: 'User', required: true },
  mode: { type: String, enum: ['monthly', 'structured'], default: 'structured' },
  employee: { name: String, title: String, email: String, employeeCode: String, joinDate: String, roleName: String, branchId: ObjectId, branchName: String },
  structure: { basic: Number, hra: Number, allowances: Number, gross: Number },
  attendance: {
    daysInMonth: Number, notJoined: Number, present: Number, halfDays: Number, absent: Number,
    paidLeave: Number, unpaidLeave: Number, holidays: Number, weekOffs: Number, late: Number,
    lopDays: Number, paidDays: Number,
  },
  earnings: [lineSchema],
  deductions: [lineSchema],
  adjustments: [{ id: ObjectId, kind: String, amount: Number, reason: String, _id: false }],
  earned: Number, // prorated gross
  additions: Number, // bonuses + reimbursements
  totalDeductions: Number,
  net: Number,
  bank: { accountName: String, bankName: String, last4: String, ifsc: String, branch: String, upi: String },
  // The figures behind the slip (pay-calc.js computeMonthly / computeSlip `calc`).
  calc: {
    salary: Number, perDay: Number, halfDay: Number, monthSalary: Number,
    leave: Number, absent: Number, halfDays: Number, permissions: Number, present: Number, workingDays: Number, elapsedWorking: Number,
    freeLeaveDays: Number, freePermissions: Number, extraDays: Number, extraPermissions: Number, cuts: Number,
    overtimeMinutes: Number, overtimeRate: Number, overtime: Number, advance: Number, petrol: Number,
    pf: Number, esi: Number, pt: Number, tds: Number, statutory: Number, employerPf: Number, employerEsi: Number,
    otherPlus: Number, otherMinus: Number, weeklyOff: [Number],
  },
}, { timestamps: true });
applyCommon(payslipSchema, { soft: false });
payslipSchema.index({ tenantId: 1, month: 1, userId: 1 }, { unique: true });
payslipSchema.index({ tenantId: 1, userId: 1, month: -1 });
export const Payslip = model('Payslip', payslipSchema);

/**
 * Salary or petrol advance. By default it is deducted in full from the salary of the month it is
 * given (perMonth = amount, startMonth = that month); a recovery plan can spread it over months.
 * Each payroll run syncs one `advance_recovery` PayAdjustment per advance and month
 * (ref { kind: 'Advance', id }) until the advance is repaid. `ref` links the advance to what caused
 * it, e.g. { kind: 'issue', id, label: 'Ticket #123 · item × 2 missing' } for missing material.
 */
const advanceSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: ['advance', 'petrol'], default: 'advance' },
  ref: { kind: String, id: ObjectId, label: String },
  amount: { type: Number, required: true, min: 1 }, // paise
  givenOn: { type: String, required: true, match: YMD },
  perMonth: { type: Number, required: true, min: 1 }, // paise recovered each month
  startMonth: { type: String, required: true, match: YM },
  status: { type: String, enum: ['active', 'paused', 'cancelled'], default: 'active' },
  note: { type: String, maxlength: 300 },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(advanceSchema);
advanceSchema.index({ tenantId: 1, userId: 1, givenOn: -1 });
export const Advance = model('Advance', advanceSchema);

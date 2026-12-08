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
  joinDate: { type: String, match: YMD },
  salary: {
    basic: { type: Number, default: 0, min: 0 }, // paise per month
    hra: { type: Number, default: 0, min: 0 },
    allowances: { type: Number, default: 0, min: 0 },
    gross: { type: Number, default: 0, min: 0 }, // basic + hra + allowances
    pfEnabled: { type: Boolean, default: false },
    pfCapped: { type: Boolean, default: true },
    esiEnabled: { type: Boolean, default: false },
    ptEnabled: { type: Boolean, default: false },
    tds: { type: Number, default: 0, min: 0 }, // paise per month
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
applyCommon(hrProfileSchema, { soft: false });
hrProfileSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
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
  by: { type: String, enum: ['self', 'admin'], default: 'self' },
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
 * Leave (date range, optional half day) or permission (a few hours on one date).
 * Cancelling an approved request needs approval again: `cancelRequest` holds the ask while the
 * request stays approved; approving it moves the request to `cancelled`.
 */
const leaveSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: ['leave', 'permission'], required: true },
  leaveType: { type: String, maxlength: 60 },
  paid: { type: Boolean, default: true }, // from the leave type at the time of applying
  from: { type: String, required: true, match: YMD },
  to: { type: String, required: true, match: YMD },
  half: { type: String, enum: ['first', 'second'] }, // half-day leave (from === to)
  fromTime: { type: String, match: HM },
  toTime: { type: String, match: HM },
  days: { type: Number, default: 0 }, // working days requested (0.5 for a half day)
  reason: { type: String, required: true, maxlength: 500 },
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
  employee: { name: String, title: String, email: String, employeeCode: String, joinDate: String },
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
}, { timestamps: true });
applyCommon(payslipSchema, { soft: false });
payslipSchema.index({ tenantId: 1, month: 1, userId: 1 }, { unique: true });
payslipSchema.index({ tenantId: 1, userId: 1, month: -1 });
export const Payslip = model('Payslip', payslipSchema);

/**
 * Salary advance with a recovery plan. Each payroll run syncs one `advance_recovery`
 * PayAdjustment per advance and month (ref { kind: 'Advance', id }) until the advance is repaid.
 */
const advanceSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  amount: { type: Number, required: true, min: 1 }, // paise
  givenOn: { type: String, required: true, match: YMD },
  perMonth: { type: Number, required: true, min: 1 }, // paise recovered each month
  startMonth: { type: String, required: true, match: YM },
  status: { type: String, enum: ['active', 'paused', 'cancelled'], default: 'active' },
  note: { type: String, maxlength: 300 },
  // What the advance recovers when another module raised it, e.g. { kind: 'issue', id, label: 'Ticket #12 · Cable × 3 missing' }.
  ref: { kind: String, id: ObjectId, label: String },
  createdBy: { type: ObjectId, ref: 'User' },
  createdByName: String,
}, { timestamps: true });
applyCommon(advanceSchema);
advanceSchema.index({ tenantId: 1, userId: 1, givenOn: -1 });
export const Advance = model('Advance', advanceSchema);

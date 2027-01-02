import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { STATUS_KEYS, SIDES, EVENT_TYPES, MODE_KEYS, LIMITS } from './settlement-catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * One line of a settlement (an earning or a deduction). Money is integer paise.
 *  - `kind` 'system': the calculation made it; `systemPaise` is the figure it computed (refreshed on recalculation),
 *    `source` says where it came from and `basis` holds the numbers used (days, rate, balance, month...). HR may override
 *    the amount with a reason: the line stays 'system', keeps `systemPaise` and gets `override` (the reason, who, when and
 *    the figure it replaced). `info` lines (an unreturned asset) carry 0 on purpose and can not be overridden.
 *  - `kind` 'manual': HR typed it; `reason` is required.
 *  - `needsConfirmation`: a system line whose amount HR must confirm (by overriding it with a reason, 0 is a figure too)
 *    before the settlement may be approved: an earlier month payroll has not paid.
 *  - `capped`: the amount may be lowered but never raised above `systemPaise` (an advance, a notice recovery).
 */
const lineSchema = new Schema({
  key: { type: String, required: true, maxlength: 80 },
  side: { type: String, enum: SIDES, required: true },
  topic: { type: String, required: true, maxlength: 30 },
  label: { type: String, required: true, maxlength: LIMITS.label },
  kind: { type: String, enum: ['system', 'manual'], required: true },
  source: { type: String, maxlength: 200 },
  basis: { type: Schema.Types.Mixed },
  amountPaise: { type: Number, required: true, min: 0 },
  systemPaise: { type: Number, min: 0, default: null },
  reason: { type: String, trim: true, maxlength: LIMITS.reason },
  note: { type: String, trim: true, maxlength: LIMITS.note },
  order: { type: Number, default: 0 },
  info: { type: Boolean, default: false },
  capped: { type: Boolean, default: false },
  needsConfirmation: { type: Boolean, default: false },
  override: {
    type: new Schema({
      reason: { type: String, maxlength: LIMITS.reason },
      originalPaise: { type: Number },
      by: { type: ObjectId, ref: 'User' },
      at: { type: Date },
    }, { _id: false }),
    default: undefined,
  },
}, { _id: false });

const stamp = () => ({
  type: new Schema({ by: { type: ObjectId, ref: 'User' }, at: { type: Date }, note: { type: String, maxlength: LIMITS.verifyNote } }, { _id: false }),
  default: undefined,
});

/** What happened to the settlement, with the lines before and after (amounts are HR's eyes only: this never reaches the audit log). */
const historySchema = new Schema({
  at: { type: Date, default: Date.now },
  by: { type: ObjectId, ref: 'User' },
  type: { type: String, enum: EVENT_TYPES, required: true },
  summary: { type: String, maxlength: 300 },
  lines: {
    type: [new Schema({
      key: String, label: String, change: { type: String, enum: ['added', 'changed', 'removed'] },
      before: { type: Schema.Types.Mixed }, after: { type: Schema.Types.Mixed },
    }, { _id: false })],
    default: undefined,
  },
}, { _id: false });

/**
 * A full and final settlement (docs/HRMS_PLAN.md H5): a record of record, never deleted (soft:false), one per
 * resignation (a cancelled one is started again on the same record, its history kept). HR and the Super Admin only
 * (hrms.manage); the employee has no page for it and is told nothing. The totals are ALWAYS worked out from the lines on
 * the server (`totalsOf`), never accepted from a client; the net may be negative (an amount the employee owes).
 * `version` counts changes to the LINES: a request names the version it looked at, so a stale screen can not save over
 * or approve figures it did not see.
 */
const settlementSchema = new Schema({
  settlementNo: { type: String, required: true, trim: true, maxlength: 20 },
  year: { type: Number, required: true },
  seq: { type: Number, required: true },
  resignationId: { type: ObjectId, ref: 'Resignation', required: true },
  caseNo: { type: String, required: true, maxlength: 20 },
  userId: { type: ObjectId, ref: 'User', required: true },
  status: { type: String, enum: STATUS_KEYS, default: 'draft' },
  version: { type: Number, default: 1 },
  lastDay: { type: String, match: YMD, required: true }, // the last working day the lines were calculated for
  calcAt: { type: Date },
  calcBy: { type: ObjectId, ref: 'User' },
  lines: { type: [lineSchema], default: [] },
  totals: {
    earningsPaise: { type: Number, default: 0 },
    deductionsPaise: { type: Number, default: 0 },
    netPaise: { type: Number, default: 0 }, // earnings minus deductions: negative when the employee owes
  },
  verification: {
    attendanceSalary: stamp(),
    incentivesClaims: stamp(),
    benefitsDeductions: stamp(),
  },
  preparedBy: { type: ObjectId, ref: 'User', required: true },
  preparedAt: { type: Date, default: Date.now },
  hrApprovedBy: { type: ObjectId, ref: 'User', default: null },
  hrApprovedAt: { type: Date, default: null },
  saApprovedBy: { type: ObjectId, ref: 'User', default: null },
  saApprovedAt: { type: Date, default: null },
  payment: {
    type: new Schema({
      reference: { type: String, maxlength: LIMITS.reference },
      referenceKey: { type: String, maxlength: LIMITS.reference }, // lower case, no spaces: the unique key
      date: { type: String, match: YMD },
      mode: { type: String, enum: MODE_KEYS },
      note: { type: String, maxlength: LIMITS.note },
      netPaise: { type: Number }, // the net at the moment it was paid
      direction: { type: String, enum: ['to_employee', 'from_employee', 'nil'] },
      recordedBy: { type: ObjectId, ref: 'User' },
      recordedAt: { type: Date },
      // Finance: one expense entry at most, claimed before it is made so that two requests never make two.
      financeState: { type: String, enum: ['pending', 'posted', 'not_needed', 'billing_off', 'failed'], default: 'pending' },
      financeExpenseId: { type: ObjectId, default: null },
      financeClaimedAt: { type: Date, default: null },
      financeReason: { type: String, maxlength: 200 },
    }, { _id: false }),
    default: undefined,
  },
  statement: {
    type: new Schema({
      documentId: { type: ObjectId },
      referenceNo: { type: String, maxlength: 40 },
      version: { type: Number }, // the version of the document in the vault
      basedOnVersion: { type: Number }, // the version of the LINES the statement prints: an edit afterwards makes it out of date
      final: { type: Boolean, default: false }, // false: a draft with the watermark (made before the payment)
      generatedAt: { type: Date },
      generatedBy: { type: ObjectId, ref: 'User' },
      netPaise: { type: Number }, // the net the statement prints
    }, { _id: false }),
    default: undefined,
  },
  cancelled: {
    type: new Schema({ by: { type: ObjectId, ref: 'User' }, at: { type: Date }, reason: { type: String, maxlength: LIMITS.cancelReason }, from: { type: String } }, { _id: false }),
    default: undefined,
  },
  history: { type: [historySchema], default: [] },
  sample: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(settlementSchema, { soft: false });
settlementSchema.index({ tenantId: 1, settlementNo: 1 }, { unique: true });
// ONE settlement per resignation: two requests at the same moment cannot both make one (the second is a 409).
settlementSchema.index({ tenantId: 1, resignationId: 1 }, { unique: true });
// A payment reference is used once in a company (compared without spaces and ignoring case).
settlementSchema.index({ tenantId: 1, 'payment.referenceKey': 1 }, { unique: true, partialFilterExpression: { 'payment.referenceKey': { $type: 'string' } }, name: 'one_payment_reference' });
settlementSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
settlementSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
export const Settlement = model('Settlement', settlementSchema);

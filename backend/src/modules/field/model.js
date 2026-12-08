import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/** A GPS fix as stored by the field module. `acc` is the reported accuracy radius in metres. */
const fixSchema = new Schema({ lat: Number, lng: Number, acc: Number, at: Date }, { _id: false });

/**
 * The customer or lead a visit or plan is for. `label` / `name` (the contact) / `company` /
 * `phone` / `address` are snapshots for lists and reports.
 */
const targetSchema = new Schema({
  kind: { type: String, enum: ['customer', 'lead'], required: true },
  id: { type: ObjectId, required: true },
  label: { type: String, maxlength: 200 },
  name: { type: String, maxlength: 200 },
  company: { type: String, maxlength: 200 },
  phone: { type: String, maxlength: 20 },
  address: { type: String, maxlength: 300 },
}, { _id: false });

/** Kilometres the person noted by hand while the day was running (e.g. GPS off for a stretch). */
const kmEntrySchema = new Schema({ km: { type: Number, min: 0 }, note: { type: String, maxlength: 300 }, at: Date, by: { type: ObjectId, ref: 'User' } }, { _id: false });

/**
 * One person's field day (local date, Asia/Kolkata). Distance is computed on the server from
 * the stored track; `km` is the figure that counts: the manual override when set, else the
 * track plus `addedKm` (kilometres noted by hand during the day). `allowance` (paise) = km × rate,
 * `petrol` (paise) = km × petrolRate, and the travel claim is allowance + petrol. Both rates are
 * frozen when the day ends.
 */
const fieldDaySchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  startedAt: { type: Date, required: true },
  start: fixSchema,
  startPhotoId: { type: ObjectId, ref: 'FileObject' },
  startOdometer: { type: Number, min: 0 },
  endedAt: Date,
  end: fixSchema,
  endPhotoId: { type: ObjectId, ref: 'FileObject' },
  endOdometer: { type: Number, min: 0 },
  autoEnded: { type: Boolean, default: false },
  trackKm: { type: Number, default: 0 },
  manualKm: { type: Number, default: null, min: 0 },
  manualReason: { type: String, maxlength: 300 },
  manualBy: { type: ObjectId, ref: 'User' },
  addedKm: { type: Number, default: 0, min: 0 }, // sum of kmEntries
  kmEntries: { type: [kmEntrySchema], default: [] },
  km: { type: Number, default: 0 },
  rate: { type: Number, default: 0 }, // paise per km
  allowance: { type: Number, default: 0 }, // paise
  petrolRate: { type: Number, default: 0 }, // paise per km (0 = no petrol amount)
  petrol: { type: Number, default: 0 }, // paise
  lastPoint: fixSchema, // last known location (track, check-in/out, start/end)
  points: { type: Number, default: 0 }, // accepted track points
  dropped: { type: Number, default: 0 }, // rejected track points (low accuracy / implausible)
}, { timestamps: true });
applyCommon(fieldDaySchema);
fieldDaySchema.index({ tenantId: 1, userId: 1, date: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
fieldDaySchema.index({ tenantId: 1, date: 1 });
export const FieldDay = model('FieldDay', fieldDaySchema);

/** Accepted GPS track points of a field day. */
const fieldPointSchema = new Schema({
  dayId: { type: ObjectId, ref: 'FieldDay', required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  lat: { type: Number, required: true },
  lng: { type: Number, required: true },
  acc: Number,
  at: { type: Date, required: true },
}, { timestamps: false });
applyCommon(fieldPointSchema, { soft: false });
fieldPointSchema.index({ tenantId: 1, dayId: 1, at: 1 });
export const FieldPoint = model('FieldPoint', fieldPointSchema);

export const OUTCOMES = ['Interested', 'Order received', 'Payment collected', 'Demo given', 'Follow-up needed', 'Not interested', 'Not available'];
export const PURPOSES = ['Sales visit', 'Follow-up', 'Demo', 'Collection', 'Service / support', 'Survey'];

/** A check-in at a customer or lead, closed by a check-out with the outcome. */
const fieldVisitSchema = new Schema({
  dayId: { type: ObjectId, ref: 'FieldDay', required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  date: { type: String, required: true },
  planId: { type: ObjectId, ref: 'FieldPlan' },
  target: { type: targetSchema, required: true },
  createdHere: { type: Boolean, default: false }, // the customer / lead was created at this check-in
  purpose: { type: String, maxlength: 60 },
  checkIn: { type: fixSchema, required: true },
  checkInPhotoIds: [{ type: ObjectId, ref: 'FileObject' }],
  checkOut: fixSchema,
  checkOutPhotoIds: [{ type: ObjectId, ref: 'FileObject' }],
  outcome: { type: String, maxlength: 60 },
  notes: { type: String, maxlength: 2000 },
  nextStep: {
    kind: { type: String, enum: [null, 'followup', 'task'], default: null },
    date: String,
    taskId: { type: ObjectId, ref: 'Task' },
    title: String,
  },
  minutes: { type: Number, default: 0 },
  autoClosed: { type: Boolean, default: false },
}, { timestamps: true });
applyCommon(fieldVisitSchema);
fieldVisitSchema.index({ tenantId: 1, dayId: 1, 'checkIn.at': 1 });
fieldVisitSchema.index({ tenantId: 1, userId: 1, date: 1 });
fieldVisitSchema.index({ tenantId: 1, 'target.kind': 1, 'target.id': 1 });
export const FieldVisit = model('FieldVisit', fieldVisitSchema);

/** A visit a manager plans for a field person on a date. */
const fieldPlanSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  target: { type: targetSchema, required: true },
  note: { type: String, maxlength: 500 },
  status: { type: String, enum: ['planned', 'visited', 'cancelled'], default: 'planned' },
  visitId: { type: ObjectId, ref: 'FieldVisit' },
  createdBy: { type: ObjectId, ref: 'User' },
  cancelReason: { type: String, maxlength: 300 },
}, { timestamps: true });
applyCommon(fieldPlanSchema);
fieldPlanSchema.index({ tenantId: 1, userId: 1, date: 1 });
fieldPlanSchema.index({ tenantId: 1, date: 1, status: 1 });
export const FieldPlan = model('FieldPlan', fieldPlanSchema);

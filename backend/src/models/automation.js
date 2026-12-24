import mongoose from 'mongoose';
import { applyCommon } from './plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * A business event (lead created, invoice issued, stock low…), kept until every listener has handled
 * it: the outbox behind `jobs/events.js`. Nothing is lost when the server restarts, a failed listener
 * is tried again later, and a listener that already succeeded is not run again (`handled`).
 * `key`: an optional idempotency key, so the same happening recorded twice is one event.
 */
const businessEventSchema = new Schema({
  name: { type: String, required: true, maxlength: 80 },
  userId: { type: ObjectId, ref: 'User', default: null },
  payload: { type: Schema.Types.Mixed, default: {} },
  key: { type: String, maxlength: 200, default: undefined },
  status: { type: String, enum: ['pending', 'done', 'failed'], default: 'pending' },
  attempts: { type: Number, default: 0 },
  nextAt: { type: Date, default: () => new Date() },
  lockedUntil: { type: Date, default: null },
  /** The run holding the lock: only it may renew the lock or finish the event. */
  lockId: { type: String, maxlength: 40, default: null },
  handled: [{ type: String, maxlength: 120 }],
  lastError: { type: String, maxlength: 500 },
  doneAt: Date,
}, { timestamps: true });
businessEventSchema.index({ status: 1, nextAt: 1 });
businessEventSchema.index({ tenantId: 1, name: 1, createdAt: -1 });
businessEventSchema.index({ tenantId: 1, key: 1 }, { unique: true, partialFilterExpression: { key: { $type: 'string' } } });
// Handled events are kept 60 days, for the activity history and the optimisation reports.
businessEventSchema.index({ doneAt: 1 }, { expireAfterSeconds: 60 * 86400 });
applyCommon(businessEventSchema, { soft: false });
export const BusinessEvent = mongoose.models.BusinessEvent || model('BusinessEvent', businessEventSchema);

/**
 * A background job's lease for one company: while `until` is in the future, no other server (and no
 * slower earlier run on this one) runs that job for that company. Released when the run ends;
 * expires by itself if the server stops in the middle. Not tenant-scoped (the scheduler is not a
 * request), so the key holds the company: `<job>:<tenantId>`.
 */
const jobLeaseSchema = new Schema({
  key: { type: String, required: true, unique: true, maxlength: 200 },
  owner: { type: String, maxlength: 80 },
  until: { type: Date, required: true },
  startedAt: Date,
}, { timestamps: true });
export const JobLease = mongoose.models.JobLease || model('JobLease', jobLeaseSchema);

/** Something to do once only (a reminder for one day, a notice for one record): the key can be claimed once. */
const jobOnceSchema = new Schema({
  key: { type: String, required: true, unique: true, maxlength: 300 },
  at: { type: Date, default: () => new Date() },
}, { timestamps: false });
jobOnceSchema.index({ at: 1 }, { expireAfterSeconds: 120 * 86400 });
export const JobOnce = mongoose.models.JobOnce || model('JobOnce', jobOnceSchema);

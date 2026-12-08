import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * A staff phone registered for automatic call capture by the companion app. The device token is
 * shown once when the phone is registered; only its SHA-256 hash is stored.
 */
const callDeviceSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  deviceModel: { type: String, trim: true, maxlength: 80 }, // as reported by the app (registration or upload)
  sims: { type: [String], default: [] }, // SIM labels seen in uploads, e.g. "SIM 1"
  tokenHash: { type: String, required: true, select: false },
  tokenTail: { type: String, maxlength: 8 },
  createdBy: { type: ObjectId, ref: 'User' },
  lastSeenAt: Date,
  lastBatch: { received: Number, created: Number, at: Date },
  totalCalls: { type: Number, default: 0 },
  revokedAt: Date,
  revokedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(callDeviceSchema, { soft: false });
callDeviceSchema.index({ tokenHash: 1 }, { unique: true });
callDeviceSchema.index({ tenantId: 1, userId: 1 });
export const CallDevice = model('CallDevice', callDeviceSchema);

/**
 * Review state of a call from an unknown number ("call lead"), incoming or (when enabled) outgoing:
 *   pending → accepted (lead created) | existing (number already a lead)
 *   pending → ignore_requested (staff) → ignored (approved) | pending (rejected)
 *   pending → ignored (calls.manage)
 * Missed and rejected calls (when enabled), whatever their length or caller:
 *   missed → called_back (a later outgoing or answered incoming call with the number, or marked by hand)
 * Calls that are not call leads (too short, known customers, staff, untracked SIM, capture
 * switched off) have status null.
 */
export const CALL_STATUSES = ['pending', 'missed', 'called_back', 'accepted', 'existing', 'ignore_requested', 'ignored'];
export const DIRECTIONS = ['incoming', 'outgoing', 'missed', 'rejected'];
/** Which SIM of a staff member's phones produces call leads. */
export const TRACK_OPTIONS = ['all', 'sim1', 'sim2'];

const callLogSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  deviceId: { type: ObjectId, ref: 'CallDevice', default: null },
  source: { type: String, enum: ['device', 'manual'], required: true },
  phone: { type: String, required: true, maxlength: 20 }, // national number, digits only
  rawNumber: { type: String, maxlength: 32 },
  contactName: { type: String, maxlength: 120 }, // as saved on the phone
  direction: { type: String, enum: DIRECTIONS, required: true },
  startedAt: { type: Date, required: true },
  durationSec: { type: Number, default: 0, min: 0 },
  simSlot: { type: Number, min: 1, max: 4 }, // 1 = first SIM slot, when the phone reports it
  simLabel: { type: String, maxlength: 40 }, // SIM name as the phone reports it (carrier or "SIM 1")
  match: { kind: { type: String, enum: [null, 'lead', 'customer', 'staff'], default: null }, id: ObjectId, label: String },
  status: { type: String, enum: [null, ...CALL_STATUSES], default: null },
  leadId: { type: ObjectId, ref: 'Lead' },
  ignoreReason: { type: String, maxlength: 120 },
  ignoreNote: { type: String, maxlength: 300 },
  requestedBy: { type: ObjectId, ref: 'User' },
  requestedAt: Date,
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedAt: Date,
  decisionNote: { type: String, maxlength: 300 },
  reviewedBy: { type: ObjectId, ref: 'User' },
  reviewedAt: Date,
  calledBackAt: Date, // missed → called_back: when the number was called back
  calledBackBy: { type: ObjectId, ref: 'User' },
  calledBackCallId: { type: ObjectId, ref: 'CallLog' }, // the call that cleared it (none when marked by hand)
  note: { type: String, maxlength: 500 },
}, { timestamps: true });
applyCommon(callLogSchema);
// Idempotent ingestion: one row per device + number + start time.
callLogSchema.index({ tenantId: 1, deviceId: 1, phone: 1, startedAt: 1 }, { unique: true, partialFilterExpression: { deviceId: { $type: 'objectId' } } });
callLogSchema.index({ tenantId: 1, userId: 1, startedAt: -1 });
callLogSchema.index({ tenantId: 1, status: 1, startedAt: -1 });
callLogSchema.index({ tenantId: 1, phone: 1, startedAt: 1 }); // missed-call call-back lookups
export const CallLog = model('CallLog', callLogSchema);

/** Calling list: leads handed to one person to call, with per-lead progress. */
export const ITEM_STATUSES = ['pending', 'called', 'not_reachable', 'interested', 'not_interested'];
const listItemSchema = new Schema({
  leadId: { type: ObjectId, ref: 'Lead', required: true },
  status: { type: String, enum: ITEM_STATUSES, default: 'pending' },
  note: { type: String, maxlength: 500 },
  updatedAt: Date,
  updatedBy: { type: ObjectId, ref: 'User' },
}, { _id: false });

const leadListSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, maxlength: 500 },
  assigneeId: { type: ObjectId, ref: 'User', required: true },
  createdBy: { type: ObjectId, ref: 'User' },
  items: { type: [listItemSchema], default: [] },
}, { timestamps: true });
applyCommon(leadListSchema);
leadListSchema.index({ tenantId: 1, assigneeId: 1, updatedAt: -1 });
export const LeadList = model('LeadList', leadListSchema);

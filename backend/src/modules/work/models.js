import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const { ObjectId } = Schema.Types;

/**
 * A person asking HR to correct their own work profile (department, skills, or anything else in a
 * note). HR applies or declines it; nothing changes until they do.
 */
const correctionSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  userName: String,
  department: { type: String, trim: true, maxlength: 60 },
  skills: { type: [{ type: String, trim: true, maxlength: 40 }], default: undefined },
  note: { type: String, trim: true, maxlength: 500 },
  status: { type: String, enum: ['pending', 'applied', 'declined'], default: 'pending' },
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  decisionNote: { type: String, maxlength: 500 },
}, { timestamps: true });
applyCommon(correctionSchema, { soft: false });
correctionSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
correctionSchema.index({ tenantId: 1, userId: 1, createdAt: -1 });
export const ProfileCorrection = model('ProfileCorrection', correctionSchema);

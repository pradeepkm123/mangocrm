import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;

export const VACANCY_TYPES = ['full_time', 'part_time', 'contract', 'internship'];
export const VACANCY_STATUSES = ['open', 'on_hold', 'closed'];

/**
 * A job the company is hiring for, posted by HR or the Super Admin and seen by everyone. `branchId`
 * is the branch the job is in (null = any branch / the head office). `closesOn` is the last day to
 * apply: after it the job counts as closed even while `status` is still open. Deleting marks it
 * deleted (applyCommon), so the audit log keeps its trail.
 */
const vacancySchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 120 },
  department: { type: String, trim: true, maxlength: 80 },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
  type: { type: String, enum: VACANCY_TYPES, default: 'full_time' },
  openings: { type: Number, min: 1, max: 999, default: 1 },
  experience: { type: String, trim: true, maxlength: 60 },
  salary: { type: String, trim: true, maxlength: 80 },
  skills: { type: [{ type: String, trim: true, maxlength: 40 }], default: [] },
  description: { type: String, required: true, trim: true, maxlength: 4000 },
  howToApply: { type: String, trim: true, maxlength: 300 },
  closesOn: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
  status: { type: String, enum: VACANCY_STATUSES, default: 'open' },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(vacancySchema);
vacancySchema.index({ tenantId: 1, status: 1, createdAt: -1 });
export const Vacancy = model('Vacancy', vacancySchema);

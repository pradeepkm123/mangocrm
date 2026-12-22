import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;

/**
 * Company holiday calendar. `isHoliday` marks an office holiday (office closed; the attendance
 * register shows "Holiday" instead of absent). Festivals and special days without it are listed
 * for information and greetings only. `branchId` limits the day to one branch's staff (null = all
 * branches). `wishSentAt` / `reminderSentAt` record the greeting on the day and the evening-before
 * reminder so the jobs never send twice. `repeat: 'last-saturday'` marks a day added by "Last
 * Saturdays off": copying the year puts it on the next year's last Saturdays, not the same date.
 */
const holidaySchema = new Schema({
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  kind: { type: String, enum: ['government', 'festival', 'special'], default: 'festival' },
  isHoliday: { type: Boolean, default: true },
  greeting: { type: String, trim: true, maxlength: 300 },
  emoji: { type: String, trim: true, maxlength: 16 },
  branchId: { type: Schema.Types.ObjectId, ref: 'Branch', default: null },
  repeat: { type: String, enum: ['last-saturday'], default: undefined },
  wishSentAt: { type: Date, default: null },
  reminderSentAt: { type: Date, default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(holidaySchema);
holidaySchema.index({ tenantId: 1, date: 1 });
export const Holiday = model('Holiday', holidaySchema);

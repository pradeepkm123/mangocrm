import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;

/** A personal note. `userId` is whose note it is; `createdBy` differs when a manager writes it for them. */
const noteSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  title: { type: String, default: '', maxlength: 200 },
  body: { type: String, default: '', maxlength: 20000 },
  pinned: { type: Boolean, default: false },
  // Optional reminder time on `day` (HH:MM, IST): the owner is notified then (notes module job).
  time: { type: String, match: /^\d{2}:\d{2}$/, default: null },
  remindedAt: { type: Date, default: null },
}, { timestamps: true });
applyCommon(noteSchema);
noteSchema.index({ tenantId: 1, userId: 1, day: -1 });
noteSchema.index({ tenantId: 1, createdBy: 1 });
noteSchema.index({ tenantId: 1, remindedAt: 1, day: 1 });
export const Note = model('Note', noteSchema);

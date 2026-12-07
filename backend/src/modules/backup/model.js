import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;

/** Who downloaded a backup and when (drives "Last backup" and the month-end reminder). */
const backupLogSchema = new Schema({
  by: { type: Schema.Types.ObjectId, ref: 'User' },
  byName: String,
  rows: Number,
  files: Number,
  withFiles: Boolean,
}, { timestamps: true });
applyCommon(backupLogSchema, { soft: false });
backupLogSchema.index({ tenantId: 1, createdAt: -1 });

export const BackupLog = model('BackupLog', backupLogSchema);

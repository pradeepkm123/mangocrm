import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { ID_RE, ID_MAX, LAYOUT_VERSION, MAX_WIDGETS, SPANS } from './rules.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * One person's arrangement of their own dashboard: which widgets are hidden and how wide each is, in order.
 * One row per person (tenantId + userId, unique). It lives in its own collection, not on the user, so it
 * never travels with the profile every request reads. It is a personal preference: a reset deletes the row,
 * so nothing of it is kept (no soft delete, no audit row).
 */
const widgetSchema = new Schema({
  id: { type: String, required: true, match: ID_RE, maxlength: ID_MAX },
  hidden: { type: Boolean, required: true },
  span: { type: Number, required: true, enum: SPANS },
}, { _id: false });

const layoutSchema = new Schema({
  userId: { type: ObjectId, ref: 'User', required: true },
  version: { type: Number, default: LAYOUT_VERSION },
  widgets: {
    type: [widgetSchema],
    validate: { validator: (list) => Array.isArray(list) && list.length >= 1 && list.length <= MAX_WIDGETS, message: `A layout holds 1 to ${MAX_WIDGETS} widgets` },
  },
}, { timestamps: true });
applyCommon(layoutSchema, { soft: false });
layoutSchema.index({ tenantId: 1, userId: 1 }, { unique: true });
export const DashboardLayout = model('DashboardLayout', layoutSchema);

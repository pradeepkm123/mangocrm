import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

const measureSchema = new Schema({ value: Number, at: Date, note: String }, { _id: false });

/**
 * A change Mango suggests to how the company works (switching on one of its rules), with the figure
 * it should improve measured before and after. Nothing changes until a person approves it; after
 * approval the figure is measured again until the measuring period ends.
 */
const proposalSchema = new Schema({
  key: { type: String, required: true }, // one open proposal per rule
  metric: { type: String, required: true },
  rule: { type: String, required: true },
  title: { type: String, required: true, maxlength: 200 },
  why: { type: String, maxlength: 600 },
  status: { type: String, enum: ['proposed', 'measuring', 'done', 'rejected'], default: 'proposed' },
  before: { type: measureSchema, default: undefined },
  after: { type: measureSchema, default: undefined },
  readings: { type: [measureSchema], default: [] },
  measureDays: { type: Number, default: 14 },
  measureUntil: Date,
  decidedBy: { type: ObjectId, ref: 'User' },
  decidedByName: String,
  decidedAt: Date,
  note: { type: String, maxlength: 500 },
}, { timestamps: true });
proposalSchema.index({ tenantId: 1, key: 1, status: 1 });
applyCommon(proposalSchema);

export const ImprovementProposal = mongoose.models.ImprovementProposal || model('ImprovementProposal', proposalSchema);

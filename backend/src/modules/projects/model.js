import mongoose from 'mongoose';
import { applyCommon, branchPlugin } from '../../models/plugins.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

export const PROJECT_STATUSES = ['Planning', 'In progress', 'On hold', 'Completed', 'Cancelled'];
export const OPEN_PROJECT_STATUSES = ['Planning', 'In progress', 'On hold'];
export const TASK_STATUSES = ['todo', 'doing', 'done'];

/**
 * Record visibility for roles with scope "team"/"own": the project manager, the creator and
 * every team member see the project. Scope "all" sees every project.
 */
export const PROJECT_SCOPE = ['ownerId', 'createdBy', 'members'];

const projectSchema = new Schema({
  projectNo: { type: Number, required: true },
  name: { type: String, required: true, trim: true, maxlength: 140 },
  status: { type: String, enum: PROJECT_STATUSES, default: 'Planning' },
  customerId: { type: ObjectId, ref: 'Customer', default: null },
  leadId: { type: ObjectId, ref: 'Lead', default: null },
  // The service ticket the project was made from (also in serviceIds), for "· #ticket" on cards.
  fromServiceId: { type: ObjectId, ref: 'Service', default: null },
  contact: {
    name: { type: String, trim: true, maxlength: 140 },
    phone: { type: String, trim: true, maxlength: 20 },
    email: { type: String, trim: true, lowercase: true, maxlength: 160 },
    company: { type: String, trim: true, maxlength: 140 },
  },
  siteAddress: { type: String, trim: true, maxlength: 500 },
  mapUrl: { type: String, trim: true, maxlength: 500 },
  scopeNotes: { type: String, maxlength: 5000 },
  value: { type: Number, default: 0, min: 0 }, // paise
  startDate: { type: String, match: YMD },
  endDate: { type: String, match: YMD },
  ownerId: { type: ObjectId, ref: 'User' }, // project manager
  createdBy: { type: ObjectId, ref: 'User' },
  members: [{ type: ObjectId, ref: 'User' }],
  serviceIds: [{ type: ObjectId, ref: 'Service' }],
  docIds: [{ type: ObjectId, ref: 'BillingDoc' }],
  fileIds: [{ type: ObjectId, ref: 'FileObject' }],
  completedAt: { type: Date, default: null },
}, { timestamps: true });
applyCommon(projectSchema);
projectSchema.plugin(branchPlugin);
projectSchema.index({ tenantId: 1, projectNo: 1 }, { unique: true });
projectSchema.index({ tenantId: 1, status: 1, updatedAt: -1 });
projectSchema.index({ tenantId: 1, leadId: 1 });
projectSchema.index({ tenantId: 1, members: 1 });
projectSchema.index({ tenantId: 1, serviceIds: 1 });
export const Project = model('Project', projectSchema);

const projectTaskSchema = new Schema({
  projectId: { type: ObjectId, ref: 'Project', required: true },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  notes: { type: String, trim: true, maxlength: 2000 },
  assigneeId: { type: ObjectId, ref: 'User', default: null },
  dueDate: { type: String, match: YMD },
  status: { type: String, enum: TASK_STATUSES, default: 'todo' },
  order: { type: Number, default: 0 },
  doneAt: { type: Date, default: null },
  doneBy: { type: ObjectId, ref: 'User', default: null },
  createdBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(projectTaskSchema);
projectTaskSchema.index({ tenantId: 1, projectId: 1, status: 1, order: 1 });
projectTaskSchema.index({ tenantId: 1, assigneeId: 1, status: 1 });
export const ProjectTask = model('ProjectTask', projectTaskSchema);

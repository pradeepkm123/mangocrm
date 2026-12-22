import mongoose from 'mongoose';
import { z } from 'zod';
import { applyCommon } from '../../models/plugins.js';
import { requirePerm, assertId } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { audit } from '../../services/audit.service.js';
import { ApiError, ok } from '../../utils/errors.js';
import { fields } from '../../validators/index.js';

/**
 * Branches (brands / offices) for multi-branch companies, e.g. two trading names run by one team.
 * Users get a home branch; leads, customers, service tickets, bills, projects and warranty cases are
 * tagged with one (models with branchPlugin). The topbar switcher sends X-Branch to narrow lists.
 * A company with no branches sees no switcher and nothing changes.
 */
const { Schema, model } = mongoose;
const branchSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  code: { type: String, trim: true, maxlength: 12 },
  phone: { type: String, trim: true, maxlength: 20 },
  address: { type: String, trim: true, maxlength: 300 },
  active: { type: Boolean, default: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(branchSchema);
branchSchema.index({ tenantId: 1, name: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });
export const Branch = mongoose.models.Branch || model('Branch', branchSchema);

/** Models whose records carry a branchId; a branch in use by any of them cannot be deleted. */
const TAGGED = ['User', 'Lead', 'Customer', 'Service', 'BillingDoc', 'Project', 'WarrantyCase'];

const { str, optStr, optPhone } = fields;
const body = z.object({ name: str(80).min(1), code: optStr(12), phone: optPhone, address: optStr(300), active: z.boolean().optional() });
const patch = body.partial();

async function list(ctx) {
  // Someone held to a branch sees only theirs.
  const rows = await Branch.find({ tenantId: ctx.tenantId, ...(ctx.branchLocked ? { _id: ctx.homeBranchId } : {}) }).sort({ active: -1, name: 1 }).lean();
  const counts = await mongoose.models.User.aggregate([
    { $match: { tenantId: ctx.tenantId, deletedAt: null, status: { $ne: 'disabled' }, branchId: { $ne: null } } },
    { $group: { _id: '$branchId', n: { $sum: 1 } } },
  ]);
  const by = new Map(counts.map((c) => [String(c._id), c.n]));
  // Who runs each branch: its Admin staff (the earliest added, if there are several). When the Super
  // Admin picks the branch, the To-do page opens on this person's list.
  const roles = await mongoose.models.Role.find({ tenantId: ctx.tenantId, key: 'branch_admin' }).select('_id').lean();
  const heads = roles.length
    ? await mongoose.models.User.find({ tenantId: ctx.tenantId, status: 'active', branchId: { $in: rows.map((b) => b._id) }, roleId: { $in: roles.map((r) => r._id) } })
      .sort({ createdAt: 1, _id: 1 }).select('name title branchId').lean()
    : [];
  const admin = new Map();
  for (const u of heads) if (!admin.has(String(u.branchId))) admin.set(String(u.branchId), { id: String(u._id), name: u.name, title: u.title || '' });
  return rows.map((b) => ({
    id: String(b._id), name: b.name, code: b.code || '', phone: b.phone || '', address: b.address || '', active: b.active,
    members: by.get(String(b._id)) || 0, admin: admin.get(String(b._id)) || null,
  }));
}

async function findBranch(ctx, id) {
  const b = await Branch.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!b) throw ApiError.notFound('Branch not found');
  return b;
}

async function assertUniqueName(ctx, name, exceptId) {
  // Case-insensitive match without building a regex from user input.
  const clash = await Branch.findOne({ tenantId: ctx.tenantId, name: name.trim(), ...(exceptId ? { _id: { $ne: exceptId } } : {}) })
    .collation({ locale: 'en', strength: 2 }).lean();
  if (clash) throw ApiError.conflict(`A branch called ${clash.name} already exists`);
}

export default {
  key: 'branches',
  paths: ['/branches'],
  routes(r) {
    r.get('/branches', async (req, res, next) => { try { ok(res, await list(req.ctx)); } catch (e) { next(e); } });

    r.post('/branches', requirePerm('settings.manage'), validate({ body }), async (req, res, next) => {
      try {
        await assertUniqueName(req.ctx, req.body.name);
        const b = await Branch.create({ ...req.body, tenantId: req.ctx.tenantId, createdBy: req.ctx.userId });
        await audit(req.ctx, 'branch.create', { entity: 'Branch', entityId: b._id, summary: `Added branch ${b.name}` });
        ok(res, { id: String(b._id) }, undefined, 201);
      } catch (e) { next(e); }
    });

    r.patch('/branches/:id', requirePerm('settings.manage'), validate({ body: patch }), async (req, res, next) => {
      try {
        const b = await findBranch(req.ctx, req.params.id);
        if (req.body.name) await assertUniqueName(req.ctx, req.body.name, b._id);
        Object.assign(b, req.body);
        await b.save();
        await audit(req.ctx, 'branch.update', { entity: 'Branch', entityId: b._id, summary: `Updated branch ${b.name}`, changes: req.body });
        ok(res, { id: String(b._id) });
      } catch (e) { next(e); }
    });

    r.delete('/branches/:id', requirePerm('settings.manage'), async (req, res, next) => {
      try {
        const b = await findBranch(req.ctx, req.params.id);
        for (const name of TAGGED) {
          const M = mongoose.models[name];
          if (M?.schema.path('branchId') && await M.exists({ tenantId: req.ctx.tenantId, branchId: b._id }).setOptions({ allBranches: true })) {
            throw ApiError.badRequest(`${b.name} is still used by ${name === 'User' ? 'team members' : 'records'}. Switch it off instead of deleting it.`);
          }
        }
        b.deletedAt = new Date();
        b.deletedBy = req.ctx.userId;
        await b.save();
        await audit(req.ctx, 'branch.delete', { entity: 'Branch', entityId: b._id, summary: `Deleted branch ${b.name}` });
        ok(res, { ok: true });
      } catch (e) { next(e); }
    });
  },
  wipe: [],
};

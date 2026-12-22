import mongoose from 'mongoose';
import { currentTenantId, currentBranchId, creationBranchId, branchLocked } from '../utils/tenantContext.js';
import { ApiError } from '../utils/errors.js';

const GUARDED_OPS = [
  'find', 'findOne', 'findOneAndUpdate', 'findOneAndDelete', 'findOneAndReplace',
  'countDocuments', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'replaceOne',
];

/**
 * Tenant isolation plugin.
 * - Adds a required, indexed tenantId.
 * - A query whose filter has no tenantId is scoped to the request's tenant (AsyncLocalStorage),
 *   which covers Mongoose populate. With no request tenant either, the query is refused unless it
 *   explicitly opts out with `.setOptions({ crossTenant: true })` (auth lookups, platform admin).
 * - Refuses aggregate pipelines that do not start with a $match on tenantId.
 */
export function tenantPlugin(schema) {
  schema.add({ tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true, immutable: true } });

  schema.pre(GUARDED_OPS, function guard() {
    if (this.getOptions().crossTenant) return;
    const f = this.getFilter();
    const tid = currentTenantId();
    if (f && f.tenantId !== undefined && f.tenantId !== null) {
      // A request may never query a tenant other than its own.
      const ft = f.tenantId;
      const scalar = typeof ft !== 'object' || ft?._bsontype === 'ObjectId';
      if (tid && scalar && String(ft) !== String(tid)) throw new Error(`Tenant guard: ${this.model.modelName}.${this.op} for a foreign tenant`);
      return;
    }
    if (tid) { this.where({ tenantId: tid }); return; }
    throw new Error(`Tenant guard: ${this.model.modelName}.${this.op} executed without tenantId`);
  });

  schema.pre('aggregate', function guardAgg() {
    if (this.options?.crossTenant) return;
    const first = this.pipeline()[0];
    if (!first?.$match?.tenantId) throw new Error(`Tenant guard: ${this._model?.modelName} aggregate without leading tenantId $match`);
  });
}

/**
 * Branch (brand / office) tagging for multi-branch companies.
 * - Adds an optional branchId; a new record without one takes the request's branch (the branch
 *   being viewed, else the creator's own branch).
 * - While the Super Admin views one branch (topbar switcher), list reads (find / countDocuments)
 *   show that branch's records only; records with no branch show under "All branches". Reads by _id
 *   are not narrowed, so links across branches keep working; `.setOptions({ allBranches: true })`
 *   opts out. Aggregates add `branchMatch()`.
 * - A user held to their home branch (role scope 'branch') sees their branch's records plus the
 *   ones with no branch (shared by every branch), and is narrowed everywhere: lists, reads by id and
 *   single-record writes (the allBranches opt-out stays for cross-branch counts and checks).
 */
export function branchPlugin(schema) {
  schema.add({ branchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Branch', default: null, index: true } });
  schema.pre(['find', 'countDocuments'], function narrowToBranch() {
    const v = branchValue();
    if (!v || this.getOptions().allBranches) return;
    const f = this.getFilter();
    if ('branchId' in f) return;
    // Look-ups by id (links, populate) cross branches, except for someone held to their branch.
    if ('_id' in f && !branchLocked()) return;
    this.where({ branchId: v });
  });
  // Someone held to their branch (Admin staff, Sales admin) cannot open, change or delete another
  // branch's record by its id either: single-record reads and writes are narrowed the same way.
  schema.pre(['findOne', 'findOneAndUpdate', 'findOneAndDelete', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany'], function holdToBranch() {
    const b = currentBranchId();
    if (!b || !branchLocked() || this.getOptions().allBranches) return;
    const f = this.getFilter();
    if (f && f.branchId !== undefined) {
      // An explicit branch must still be theirs (or untagged).
      const ok = [String(b), 'null'];
      const vals = f.branchId && typeof f.branchId === 'object' && Array.isArray(f.branchId.$in) ? f.branchId.$in : [f.branchId];
      if (vals.every((v) => ok.includes(String(v)))) return;
    }
    this.where({ branchId: { $in: [b, null] } });
  });
  schema.pre('validate', async function tagBranch() {
    if (this.isNew && !this.branchId) {
      const b = creationBranchId();
      if (b) this.branchId = b;
      return;
    }
    // Someone held to their branch cannot file or move a record into another branch.
    if (this.branchId && this.isModified('branchId') && branchLocked() && String(this.branchId) !== String(currentBranchId())) {
      throw ApiError.forbidden('You can only work in your own branch');
    }
    // A branch chosen by hand must be a branch of the same company.
    if (this.branchId && this.isModified('branchId')) {
      const Branch = mongoose.models.Branch;
      const found = Branch && await Branch.exists({ tenantId: this.tenantId, _id: this.branchId });
      if (!found) throw new ApiError(400, 'VALIDATION', 'Branch not found');
    }
  });
}

/**
 * How a branchId is matched while one branch is open, or null for all branches: the viewed branch
 * alone for the Super Admin's switcher; the home branch plus no branch for someone held to theirs.
 */
export function branchValue() {
  const b = currentBranchId();
  if (!b) return null;
  const id = new mongoose.Types.ObjectId(String(b));
  return branchLocked() ? { $in: [id, null] } : id;
}

/** $match fragment for aggregates on branch-tagged models: {} when viewing all branches. */
export function branchMatch() {
  const v = branchValue();
  return v ? { branchId: v } : {};
}

/** Soft delete: records are flagged rather than removed; default queries hide them. */
export function softDeletePlugin(schema) {
  schema.add({ deletedAt: { type: Date, default: null, index: true }, deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' } });
  schema.pre(['find', 'findOne', 'countDocuments', 'findOneAndUpdate', 'updateMany'], function hideDeleted() {
    if (this.getOptions().withDeleted) return;
    const f = this.getFilter();
    if (!('deletedAt' in f)) this.where({ deletedAt: null });
  });
}

/** Strip internal fields when serialising. */
export function toJsonPlugin(schema) {
  schema.set('toJSON', {
    virtuals: true,
    versionKey: false,
    transform(_doc, ret) {
      ret.id = ret._id?.toString();
      delete ret._id;
      delete ret.passwordHash;
      delete ret.deletedBy;
      return ret;
    },
  });
}

export function applyCommon(schema, { tenant = true, soft = true } = {}) {
  if (tenant) schema.plugin(tenantPlugin);
  if (soft) schema.plugin(softDeletePlugin);
  schema.plugin(toJsonPlugin);
  return schema;
}

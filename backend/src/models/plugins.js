import mongoose from 'mongoose';
import { currentTenantId } from '../utils/tenantContext.js';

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

import mongoose from 'mongoose';
import { User, Role } from '../models/index.js';
import { ApiError } from '../utils/errors.js';
import { asCompany } from '../utils/tenantContext.js';
import { PartnerRole } from '../modules/partners/model.js';

/**
 * "The organization needs at least one active Super Admin", made safe when two requests arrive at the same moment.
 *
 * The old check counted the active Super Admins and THEN wrote. Two Super Admins who disabled each other at the same instant both
 * counted two, both passed, both wrote: the company was left with no admin. A check and a write that are two steps cannot be made
 * safe by making the check better, so the step that takes a Super Admin out is done like this:
 *   1. A short per-company lock (one row, taken with one atomic update that matches only a row nobody holds) puts such changes in
 *      a line: the second request waits for the first to finish and then counts what is really left.
 *   2. Inside the lock the target is read again (it may already have been disabled or moved by the request that went first) and the
 *      OTHER active Super Admins are counted: none means refuse (400) and nothing is written.
 *   3. The write is made, and the active Super Admins are counted again: a company left with none (by a writer that does not take
 *      the lock, a script, a change of the database) has the write undone and the request refused.
 * A lock whose holder died frees itself after `ttlMs`. Not a model of the company: the row is keyed by the company id, has no
 * `tenantId` path, and so is in no backup.
 */

const guardSchema = new mongoose.Schema({ _id: { type: String }, lockedUntil: { type: Date, default: null }, token: { type: String } }, { versionKey: false });
export const AdminGuard = mongoose.models.AdminGuard || mongoose.model('AdminGuard', guardSchema);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `fn` while holding the lock `key`. Waits up to `waitMs` for a holder to finish, then gives up with 409 and `busy` (what the person is told). */
export async function withGuard(key, fn, { ttlMs = 15_000, waitMs = 10_000, busy = 'Another change to the Super Admins is being saved. Try again in a moment.' } = {}) {
  const token = new mongoose.Types.ObjectId().toString();
  const take = () => AdminGuard.findOneAndUpdate(
    { _id: key, $or: [{ lockedUntil: null }, { lockedUntil: { $lt: new Date() } }] },
    { $set: { lockedUntil: new Date(Date.now() + ttlMs), token } },
    { upsert: true, returnDocument: 'after' },
  ).then(() => true, (err) => { if (err?.code === 11000) return false; throw err; }); // the row exists and somebody holds it
  const until = Date.now() + waitMs;
  let held = await take();
  while (!held) {
    if (Date.now() > until) throw ApiError.conflict(busy);
    await sleep(15 + Math.floor(Math.random() * 35));
    held = await take();
  }
  try {
    return await fn();
  } finally {
    await AdminGuard.updateOne({ _id: key, token }, { $set: { lockedUntil: null } }).catch(() => {});
  }
}

/**
 * Makes a change that may take `user` out of the active Super Admins (disable, delete, another role) with at least one active Super
 * Admin left. `apply()` makes the change and `undo()` puts it back (used only when the count afterwards is none). `message` is what the
 * refused request is told. When `user` is not an active Super Admin now, the change cannot reduce them: `apply()` just runs.
 */
export async function keepOneAdmin(ctx, user, { apply, undo, message = 'The organization needs at least one active Super Admin' }) {
  const adminRole = await Role.findOne({ tenantId: ctx.tenantId, key: 'tenant_admin' }).select('_id').lean();
  if (!adminRole) return apply();
  const counted = (extra = {}) => User.countDocuments({ tenantId: ctx.tenantId, roleId: adminRole._id, status: 'active', ...extra });
  return withGuard(`admins:${ctx.tenantId}`, async () => {
    const now = await User.findOne({ tenantId: ctx.tenantId, _id: user._id }).select('roleId status').lean();
    const isActiveAdmin = Boolean(now) && String(now.roleId) === String(adminRole._id) && now.status === 'active';
    if (!isActiveAdmin) return apply();
    if (!(await counted({ _id: { $ne: user._id } }))) throw ApiError.badRequest(message);
    const out = await apply();
    if (!(await counted())) {
      await undo?.();
      throw ApiError.badRequest(message);
    }
    return out;
  });
}

/**
 * The same rule for a partner (vendor, distributor, dealer): its own business needs at least one ACTIVE business administrator
 * (a login with no role of its own, or with the partner's built-in `admin` role). Its portal's Team page changes logins (another role,
 * switched off), and two administrators who change each other at the same moment both counted the other and both wrote. One lock per
 * partner (`partner-admins:<company>:<partner>`) puts those changes in a line, exactly as keepOneAdmin does for the company:
 * inside the lock the target is read again, the OTHER active administrators are counted (none: refused with 409, nothing written),
 * the write is made, and they are counted again (none: `undo()` and refused). A target that is not an active administrator now
 * cannot reduce them: `apply()` just runs. The company's own Super Admin switching a login off is a different power and not counted here.
 */
export async function keepOnePartnerAdmin(ctx, partnerId, user, { apply, undo, message = 'Your business needs at least one active business administrator', waitMs }) {
  const adminRole = await asCompany(() => PartnerRole.findOne({ tenantId: ctx.tenantId, partnerId, key: 'admin' }).select('_id').lean());
  const isAdminRow = (u) => !u.partnerRoleId || String(u.partnerRoleId) === String(adminRole?._id);
  const admins = async () => (await asCompany(() => User.find({ tenantId: ctx.tenantId, tradePartnerId: partnerId, status: 'active' }).select('partnerRoleId status').lean())).filter(isAdminRow);
  // A partner's people are told about THEIR business administrators, not the company's Super Admins.
  return withGuard(`partner-admins:${ctx.tenantId}:${partnerId}`, async () => {
    const now = await asCompany(() => User.findOne({ tenantId: ctx.tenantId, tradePartnerId: partnerId, _id: user._id }).select('partnerRoleId status').lean());
    const isActiveAdmin = Boolean(now) && now.status === 'active' && isAdminRow(now);
    if (!isActiveAdmin) return apply();
    if (!(await admins()).some((a) => String(a._id) !== String(user._id))) throw ApiError.conflict(message);
    const out = await apply();
    if (!(await admins()).length) {
      await undo?.();
      throw ApiError.conflict(message);
    }
    return out;
  }, { waitMs, busy: 'Another change to your business administrators is being saved. Try again in a moment.' });
}

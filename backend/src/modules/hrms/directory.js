import { User, Role, AuditLog } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { logger } from '../../utils/logger.js';
import { audit, diff } from '../../services/audit.service.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { Branch } from '../branches/index.js';
import { HrProfile } from '../hr/models.js';
import { profilePublic } from '../hr/payroll.service.js';
import { refreshHr, sid } from './common.js';
import { employeeOf, documentFacts, expiryOf } from './documents.js';
import { EmployeeDocument } from './documents-models.js';
import { getLettersSettings } from './documents-settings.js';
import { exactly, writeWithFreeCode } from './employee-code.js';
import { typeLabel } from './documents-catalog.js';

/**
 * The employee directory (docs/HRMS_PLAN.md H3): who works here, with the profile fields HR owns and how complete
 * their document vault is. It never carries a salary, a bank detail or a tax number: pay is shown only when asked
 * for (`include=pay`) and that look is audited as `hrms.employee.view`. HR and the Super Admin only.
 */

export async function list(ctx, { status, branchId, department, q, page, limit }) {
  const and = [];
  if (department) and.push({ _id: { $in: await HrProfile.distinct('userId', { tenantId: ctx.tenantId, department: exactly(department) }) } });
  if (q) {
    const rx = { $regex: escapeRegex(q.trim()), $options: 'i' };
    const byCode = await HrProfile.distinct('userId', { tenantId: ctx.tenantId, employeeCode: rx });
    and.push({ $or: [{ name: rx }, { email: rx }, { _id: { $in: byCode } }] });
  }
  const filter = { tenantId: ctx.tenantId, tradePartnerId: null, ...(status ? { status } : {}), ...(branchId ? { branchId: assertId(branchId) } : {}), ...(and.length ? { $and: and } : {}) };
  const paging = parsePaging({ page, limit });
  const [users, total, departments, settings] = await Promise.all([
    User.find(filter).sort({ name: 1, _id: 1 }).skip(paging.skip).limit(paging.limit).select('name email title status branchId').lean(),
    User.countDocuments(filter),
    HrProfile.distinct('department', { tenantId: ctx.tenantId, department: { $nin: [null, ''] } }),
    getLettersSettings(ctx),
  ]);
  const userIds = users.map((u) => u._id);
  const [profiles, branches, facts] = await Promise.all([
    HrProfile.find({ tenantId: ctx.tenantId, userId: { $in: userIds } }).select('userId employeeCode department joinDate').lean(),
    Branch.find({ tenantId: ctx.tenantId, _id: { $in: users.map((u) => u.branchId).filter(Boolean) } }).select('name').lean(),
    documentFacts(ctx, userIds),
  ]);
  const prof = new Map(profiles.map((p) => [String(p.userId), p]));
  const branchName = new Map(branches.map((b) => [String(b._id), b.name]));
  return {
    data: {
      items: users.map((u) => {
        const p = prof.get(String(u._id));
        const f = facts.get(String(u._id));
        const missing = settings.requiredTypes.filter((t) => !f.present.has(t));
        return {
          id: sid(u), name: u.name, email: u.email, title: u.title || null, status: u.status,
          branch: u.branchId ? { id: sid(u.branchId), name: branchName.get(String(u.branchId)) || null } : null,
          employeeCode: p?.employeeCode || null, department: p?.department || null, joinDate: p?.joinDate || null,
          documentCount: f.count, missingCount: missing.length, missing, expiredCount: f.expired,
        };
      }),
      filters: { departments: departments.sort((a, b) => a.localeCompare(b)), statuses: ['active', 'invited', 'disabled'] },
    },
    meta: pageMeta(total, paging),
  };
}

/** The pay of one person for HR: the salary structure and the bank with the account number masked. Never the full account number. */
function payOf(profile) {
  const p = profilePublic(profile);
  if (!p) return { salary: null, bank: null };
  const b = p.bank || {};
  return { salary: p.salary, bank: { accountName: b.accountName, bankName: b.bankName, accountMasked: b.accountMasked, ifsc: b.ifsc, branch: b.branch } };
}

/** One employee: the profile fields and a summary of the vault. `include: 'pay'` adds salary and the masked bank, and is audited (the read is refused if the audit cannot be written). */
export async function get(ctx, id, { include } = {}) {
  const user = await employeeOf(ctx, id);
  const [profile, branch, manager, role, facts, settings, docs] = await Promise.all([
    HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id }),
    user.branchId ? Branch.findOne({ tenantId: ctx.tenantId, _id: user.branchId }).select('name').lean() : null,
    user.managerId ? User.findOne({ tenantId: ctx.tenantId, _id: user.managerId }).select('name').setOptions({ withDeleted: true }).lean() : null,
    Role.findOne({ tenantId: ctx.tenantId, _id: user.roleId }).select('name').lean(),
    documentFacts(ctx, [user._id]),
    getLettersSettings(ctx),
    EmployeeDocument.find({ tenantId: ctx.tenantId, userId: user._id, status: { $ne: 'revoked' }, validUntil: { $ne: null } }).select('type title validUntil'),
  ]);
  const f = facts.get(String(user._id));
  const missing = settings.requiredTypes.filter((t) => !f.present.has(t));
  const out = {
    id: sid(user), name: user.name, email: user.email, phone: user.phone || null, title: user.title || null, status: user.status,
    role: role?.name || null, manager: manager ? { id: sid(manager), name: manager.name } : null,
    branch: branch ? { id: sid(branch), name: branch.name } : null,
    profile: { employeeCode: profile?.employeeCode || null, department: profile?.department || null, joinDate: profile?.joinDate || null, dob: profile?.dob || null },
    documents: {
      count: f.count, missing: missing.map((t) => ({ type: t, label: typeLabel(t) })),
      expiry: docs.map((d) => ({ id: sid(d), type: d.type, title: d.title, validUntil: d.validUntil, expiry: expiryOf(d.validUntil, undefined, settings.expiryWarnDays) })).filter((d) => d.expiry === 'expired' || d.expiry === 'expiring'),
    },
  };
  if (include === 'pay') {
    try {
      await AuditLog.create({ tenantId: ctx.tenantId, userId: ctx.userId, userName: ctx.userName, action: 'hrms.employee.view', entity: 'User', entityId: user._id, summary: `Viewed the salary and bank details of ${user.name}`, ip: ctx.ip });
    } catch (err) {
      logger.error({ err }, 'pay details not shown: the audit entry could not be written');
      throw new ApiError(503, 'AUDIT_UNAVAILABLE', 'The pay details were not shown because the look could not be recorded. Try again.');
    }
    out.pay = payOf(profile);
  }
  return out;
}

/** Changes the profile fields HR owns: employee code (one person each in the company), department, joining date, date of birth. A changed field is audited with before and after. */
export async function updateProfile(ctx, id, input) {
  const user = await employeeOf(ctx, id);
  const profile = (await HrProfile.findOne({ tenantId: ctx.tenantId, userId: user._id })) || new HrProfile({ tenantId: ctx.tenantId, userId: user._id });
  const before = { employeeCode: profile.employeeCode || null, department: profile.department || null, joinDate: profile.joinDate || null, dob: profile.dob || null };
  const next = { ...before };
  for (const k of Object.keys(before)) if (input[k] !== undefined) next[k] = input[k] || null;
  const changes = diff(before, next, Object.keys(before));
  if (!changes) throw ApiError.badRequest('Nothing to change');
  const write = async () => {
    for (const k of Object.keys(next)) profile[k] = next[k] || undefined;
    profile.updatedBy = ctx.userId;
    await profile.save();
  };
  // A code is one person's (employee-code.js, the same rule as the payroll screen): the check and the write are one step, so two requests for the same code at the same moment cannot both pass.
  if (next.employeeCode && next.employeeCode !== before.employeeCode) await writeWithFreeCode(ctx, user._id, next.employeeCode, write); else await write();
  await audit(ctx, 'hrms.employee.update', { entity: 'HrProfile', entityId: profile._id, summary: `Changed the HR details of ${user.name} (${Object.keys(changes).join(', ')})`, changes });
  await refreshHr(ctx);
  return get(ctx, id);
}

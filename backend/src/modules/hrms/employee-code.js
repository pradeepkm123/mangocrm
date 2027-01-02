import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { escapeRegex } from '../../utils/query.js';
import { HrProfile } from '../hr/models.js';
import { withLock } from './documents-settings.js';
import { CODE_PATTERN, CODE_MESSAGE } from './code-form.js';

/**
 * The one rule for an employee code (a code is one person's in the company, whatever its letters' case), shared by
 * every route that can set one: the HR directory (PATCH /hrms/employees/:id/profile) and the payroll screen
 * (PUT /payroll/employees/:userId). There is no unique index to lean on (older companies may already hold two of the
 * same code, and an index that cannot be built would stop the server), so the check and the write are ONE step under a
 * short company lock (withLock, a row of DocumentCounter): two requests for the same code at the same moment, from
 * either route, cannot both pass the check. The same step holds the code to one FORM (code-form.js), so a code that
 * only looks like another person's (a zero-width space, a non-breaking space, another script) cannot get through the
 * payroll screen, which took any text, though the directory always refused it. Only a changed code comes here, so
 * an older code of another form stays editable around.
 */

/** A case-insensitive whole-text match of `text`. */
export const exactly = (text) => new RegExp(`^${escapeRegex(String(text).trim())}$`, 'i');

/** 422, as the directory's validator words it, when `code` is not of the form a code has. */
export function assertCodeForm(code) {
  if (CODE_PATTERN.test(String(code).trim())) return;
  throw new ApiError(422, 'VALIDATION_ERROR', 'Please check the highlighted fields', { formErrors: [], fieldErrors: { employeeCode: [CODE_MESSAGE] } });
}

/**
 * 409 when another person of the company already has `code`, with the name of the person who has it. Someone held to
 * their branch (a payroll manager of a branch) reaches only the people of that branch and those of no branch, so a
 * holder of another branch is not named to them ("another employee"): the clash is told, the person is not.
 */
export async function assertCodeFree(ctx, userId, code) {
  const clash = await HrProfile.findOne({ tenantId: ctx.tenantId, userId: { $ne: userId }, employeeCode: exactly(code) }).select('userId').lean();
  if (!clash) return;
  const held = Boolean(ctx.branchLocked && ctx.homeBranchId);
  const other = await User.findOne({ tenantId: ctx.tenantId, _id: clash.userId, ...(held ? { branchId: { $in: [ctx.homeBranchId, null] } } : {}) }).select('name').setOptions({ withDeleted: true }).lean();
  throw ApiError.conflict(`The employee code ${String(code).trim()} is already used by ${other?.name || 'another employee'}.`, { field: 'employeeCode' });
}

/** Runs `write` (which saves the profile with `code`) only if `code` has the form of a code and no one else has it, the check and the write under one lock. */
export async function writeWithFreeCode(ctx, userId, code, write) {
  assertCodeForm(code); // before the lock: a code of the wrong form never makes anyone wait
  return withLock(ctx, 'employee-code', async () => {
    await assertCodeFree(ctx, userId, code);
    return write();
  });
}

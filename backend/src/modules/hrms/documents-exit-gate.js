import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { typeLabel } from './documents-catalog.js';
import { statusLabel, LETTER_TYPES } from './exit-catalog.js';
import { Resignation } from './exit-models.js';
import { employeeOf, findDoc, isSuperAdmin } from './documents.js';
import { lettersBlockers } from './exit-letters.js';

/**
 * The relieving letter and the experience certificate of a person who is LEAVING are made by the exit case (the button of the
 * exit area), because only there do the exit's gates apply: the Super Admin has approved the resignation, the clearance is
 * complete and the full and final settlement is paid. The H3 route `POST /hrms/documents/generate` makes any letter from any
 * template, so for these two types it refuses while the person has an OPEN exit case (recorded, reviewed or approved, not yet
 * completed or withdrawn) and says where to go (409).
 *
 * It stays open for:
 *  - a person with no exit case at all (somebody who left before MangoFlo: HR still has to give them papers);
 *  - a person whose exit is completed or withdrawn (a letter issued again, a copy).
 * The exit area's own letter button calls the H3 service directly (`generateForEmployee`), so it is not stopped by this: the gate is
 * on the route, not on the service.
 *
 * `generate` is not the only road to such a letter, so the same file closes the others:
 *  - filing a SCAN of one (`POST /hrms/documents`) is refused in the same way (`assertOutsideOpenExit` on that route too): a scan is filed
 *    approved, and one release later the employee would hold a relieving letter that no Super Admin approved;
 *  - a letter that already EXISTS (a draft made before the exit was recorded, or a scan filed before it) moves on (made again, approved,
 *    released) only when the exit area would make the letter (`assertExitLetterMayGoOn`): the resignation approved, the clearance complete and,
 *    when a settlement is registered, paid. The exit area makes a letter only when all of that holds, so its own flow is not stopped.
 *
 * `POST /hrms/documents/:id/regenerate` is gated by that last rule, the same as approve and release, and not refused outright like `generate`: while
 * the exit is open it goes on exactly when the exit area would make the letter, and what it makes is a DRAFT version (the DRAFT watermark, not
 * approved, not released, nobody told), which then needs a second person to approve and release it, each through the same rule. With no exit
 * case, or a completed or withdrawn one, it is open like `generate` (a letter issued again, a copy). It cannot turn into another type of paper
 * (the type is kept) and the statement of a settlement is not made from a template, so it cannot be made again here at all.
 * (tests/hrms-documents-regenerate-gate.test.js holds every one of these.)
 */
export async function assertOutsideOpenExit(ctx, { userId, type }) {
  if (!LETTER_TYPES.includes(type)) return;
  const user = await employeeOf(ctx, userId); // 404 for a stranger, exactly as the service would say
  const open = await Resignation.findOne({ tenantId: ctx.tenantId, userId: assertId(String(userId)), open: true }).select('caseNo status').lean();
  if (!open) return;
  // The person whose own exit it is (an HR person who is leaving) does not find their case (404 everywhere else): the answer does not name it.
  const own = String(user._id) === String(ctx.userId) && !isSuperAdmin(ctx);
  throw new ApiError(
    409, 'EXIT_IN_PROGRESS',
    `${user.name} has an exit in progress${own ? '' : ` (${open.caseNo}, ${statusLabel(open.status).toLowerCase()})`}, so the ${typeLabel(type).toLowerCase()} is made from the exit area: use the letter button there, where the approval, the clearance and the settlement are checked first.`,
    own ? { type } : { type, caseNo: open.caseNo, status: open.status },
  );
}

/**
 * Makes a letter that EXISTS (made again, approved, released) wait for what the exit area asks before it makes one: while the person has an
 * open exit case, `lettersBlockers` (the list the exit area's letter button uses) must be empty, else 409 `EXIT_NOT_READY` listing what is
 * missing. Any other paper, and a person with no open case (none, withdrawn or completed), is not affected. For the person whose own exit it
 * is (an HR person who is leaving) the answer does not name the case, as in `assertOutsideOpenExit`.
 */
export async function assertExitLetterMayGoOn(ctx, id) {
  const doc = await findDoc(ctx, id); // 404 for a stranger, exactly as the service would say
  if (!LETTER_TYPES.includes(doc.type)) return;
  const open = await Resignation.findOne({ tenantId: ctx.tenantId, userId: doc.userId, open: true });
  if (!open) return;
  if (String(doc.userId) === String(ctx.userId) && !isSuperAdmin(ctx)) {
    throw new ApiError(409, 'EXIT_IN_PROGRESS', `Your exit is in progress, so the ${typeLabel(doc.type).toLowerCase()} is made from the exit area by someone else.`, { type: doc.type });
  }
  const missing = await lettersBlockers(ctx, open);
  if (!missing.length) return;
  throw new ApiError(
    409, 'EXIT_NOT_READY',
    `The ${typeLabel(doc.type).toLowerCase()} cannot go on yet, because the exit (${open.caseNo}) is not ready for it: ${missing.map((m) => m.label).join('; ')}.`,
    { type: doc.type, caseNo: open.caseNo, status: open.status, missing },
  );
}

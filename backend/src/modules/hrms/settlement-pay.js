import { ApiError } from '../../utils/errors.js';
import { Settlement } from './settlement-models.js';
import { statusLabel } from './settlement-catalog.js';
import { totalsOf } from './settlement-lines.js';
import {
  link, findSettlement, transition, tellHr, refreshHr, today, mayRecordPayment, refuse,
} from './settlement-common.js';
import { gate, present, directionOf, unprocessable } from './settlement.js';
import { postFinance } from './settlement-finance.js';

/**
 * Recording the payment (docs/HRMS_PLAN.md H5). ONE atomic move, approved to paid: two people recording it at the same moment (or a
 * double click) give one winner and a 409 to the other. The figures are checked against their sources once more before the money
 * moves (the approvals were days ago). The payment reference is used once in a company (the unique index is the guarantee; the
 * look beforehand only gives the friendlier message). HR and the Super Admin record it (hrms.manage), but not the person who prepared the figures or
 * gave the HR approval unless they are the Super Admin (mayRecordPayment: prepared, approved and paid by three different hands). What is recorded is what HR
 * says happened: MangoFlo moves no money.
 */

/** A reference compared without spaces and ignoring case ("UTR 123" and "utr123" are the same payment). */
export const referenceKey = (reference) => String(reference).replace(/\s+/g, '').toLowerCase();

export async function recordPayment(ctx, id, {
  reference, date, mode, note, version,
}) {
  const s = await findSettlement(ctx, id);
  if (s.status !== 'approved') {
    throw ApiError.conflict(['paid', 'released'].includes(s.status) ? 'The payment of this settlement is already recorded.' : `A payment is recorded after the Super Admin's approval (this settlement is: ${statusLabel(s.status).toLowerCase()}).`);
  }
  if (!mayRecordPayment(ctx, s)) {
    throw refuse('The payment is recorded by someone other than the person who prepared the figures or gave the HR approval: the figures are prepared, approved and paid by three different people. Ask another HR person or the Super Admin.');
  }
  if (s.version !== version) throw ApiError.conflict('The lines were changed by someone else. Open the settlement again and check the figures before you record the payment.', { version: s.version });
  if (date > today()) throw unprocessable('date', 'The payment day can not be in the future: record it when it is made.');
  if (date < s.lastDay) throw unprocessable('date', `The payment day can not be before the last working day (${s.lastDay}).`);
  const key = referenceKey(reference);
  if (await Settlement.exists({ tenantId: ctx.tenantId, 'payment.referenceKey': key, _id: { $ne: s._id } })) {
    throw ApiError.conflict('This payment reference is already used for another settlement. Use the reference of this payment.');
  }
  await gate(ctx, s);
  const net = totalsOf(s.lines).netPaise; // what the lines add up to, never a stored figure
  const direction = directionOf(net);
  let saved;
  try {
    saved = await transition(ctx, s, {
      expect: { status: 'approved', version },
      set: {
        status: 'paid',
        payment: {
          reference, referenceKey: key, date, mode, ...(note ? { note } : {}), netPaise: net, direction, recordedBy: ctx.userId, recordedAt: new Date(), financeState: 'pending', financeClaimedAt: null,
        },
      },
      // The history and the audit trail say what happened: nothing was paid when the employee owes the company or the net is nil.
      type: 'paid', summary: direction === 'to_employee' ? `Recorded the payment (${mode})` : `Closed with nothing paid to the employee (recorded as ${mode})`,
      conflict: 'This settlement was changed or its payment was recorded by someone else a moment ago. Open it again.',
    });
  } catch (err) {
    if (err?.code === 11000) throw ApiError.conflict('This payment reference is already used for another settlement. Use the reference of this payment.');
    throw err;
  }
  const after = await postFinance(ctx, saved);
  // Nothing was paid when the employee owes the company or the net is nil: the record is closed, and the notice says so.
  const title = after.payment?.direction === 'to_employee' ? 'A settlement was paid: the letters can be made' : 'A settlement was closed with nothing paid: the letters can be made';
  await tellHr(ctx, after, { type: 'hrms.settlement.paid', title, body: `${after.settlementNo} (${after.caseNo})`, link: link(after) }, { except: ctx.userId });
  await refreshHr(ctx, { leaver: s.userId });
  return present(ctx, after);
}

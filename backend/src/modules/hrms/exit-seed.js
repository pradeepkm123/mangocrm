import { addDays } from '../hr/calendar.js';
import { today } from './common.js';
import { Resignation } from './exit-models.js';
import * as X from './exit.js';
import { setItem } from './exit-clearance.js';
import { saveInterview } from './exit-interview.js';

/**
 * Demo company only: three sample resignations (flagged `sample: true`; a real company starts with none), made through
 * the same services the routes use, so the history and the audit trail are real:
 *  - Divya: only recorded, waiting for HR's review;
 *  - Karthik: approved and serving notice, the expense claims item cleared, the work handover still pending (he holds
 *    open leads), the access and the financial clearance not yet done;
 *  - Prakash: reviewed, with the exit interview held and written down.
 * Only demo people who are not sign-ins the test suites and the browser checks use (never admin, hr, finance, manager, the
 * branch admins and so on), and no case is ever completed, so no demo login is closed. Each person is skipped when they
 * already have a resignation, so running the seed twice changes nothing.
 */
export async function seedExits({ users, ctxFor }) {
  const person = (local) => users.team?.find((u) => u.email === `${local}@demo.local`);
  const hr = person('hr');
  if (!hr || !users.admin) return;
  const [hrCtx, adminCtx] = await Promise.all([ctxFor(hr), ctxFor(users.admin)]);
  const t = today();
  const fresh = async (u) => u && !(await Resignation.exists({ tenantId: hrCtx.tenantId, userId: u._id }));
  const record = (u, { ago, days = 30, reason, text }) => {
    const on = addDays(t, -ago);
    return X.create(hrCtx, { userId: String(u._id), receivedOn: on, resignationDate: on, proposedLastDay: addDays(on, days), reasonCategory: reason, reasonText: text }, { sample: true });
  };

  // ---------- Recorded, waiting for review ----------
  const divya = person('divya');
  if (await fresh(divya)) await record(divya, { ago: 2, reason: 'relocation', text: 'Moving to Bengaluru with family' });

  // ---------- Approved, serving notice, clearance partly done, handover pending ----------
  const karthik = person('karthik');
  if (await fresh(karthik)) {
    const c = await record(karthik, { ago: 12, reason: 'better_opportunity' });
    await X.review(adminCtx, c.id, { notes: 'Accepted. Handover of the open enquiries to be planned with the team leader.' });
    await X.approve(adminCtx, c.id, {});
    await X.addNote(hrCtx, c.id, { text: 'Offered a raise to stay; he has declined. Handover plan to be agreed this week.' });
    await setItem(hrCtx, c.id, 'pending_expense_claims', { status: 'cleared', notes: 'No claim pending in the last month.' });
  }

  // ---------- Reviewed, exit interview held ----------
  const prakash = person('prakash');
  if (await fresh(prakash)) {
    const c = await record(prakash, { ago: 6, reason: 'higher_studies' });
    await X.review(adminCtx, c.id, {});
    await saveInterview(hrCtx, c.id, {
      conductedOn: addDays(t, -2), conductedBy: String(hr._id),
      reasonForLeaving: 'Joining a full-time MBA programme next term.',
      experience: 'Enjoyed the customer calls; wanted more training on the product range.',
      managementFeedback: 'Supportive team leader; targets were clear.',
      workplaceConcerns: 'Travel between branches was not planned well in advance.',
      suggestions: 'A written onboarding plan for the first month.',
      rehireEligible: 'yes', confidentialNotes: 'Would be welcome back after the course.', complete: true,
    });
  }
}

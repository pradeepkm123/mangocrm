import { Grievance } from './grievance-models.js';
import * as G from './grievance.js';

/**
 * Demo company only: a few feedback and complaint tickets in different places, so the employee's own list and
 * HR's inbox have something in every state (flagged `sample: true`; a real company starts with none): a
 * suggestion that was resolved and acknowledged, a clarification waiting for the employee, a new leave query, an
 * ordinary complaint under review with an internal note, a confidential one given to an HR officer by the Super
 * Admin, and one "about HR" that only the Super Admin reads. Skipped once the company has any ticket.
 */
export async function seedGrievances({ users, ctxFor }) {
  const person = (mail) => users.team?.find((u) => u.email === mail);
  const hr = person('hr@demo.local');
  if (!hr) return;
  const [hrCtx, adminCtx] = await Promise.all([ctxFor(hr), ctxFor(users.admin)]);
  if (await Grievance.exists({ tenantId: hrCtx.tenantId })) return;
  const as = async (mail) => (person(mail) ? ctxFor(person(mail)) : null);
  const send = async (ctx, input) => (ctx ? G.submit(ctx, input, { sample: true }) : null);

  // 1. A suggestion, answered, and the answer accepted: closed.
  const sales = await as('sales@demo.local');
  const idea = await send(sales, {
    category: 'improvement_suggestion', subject: 'A shared calendar for site visits',
    description: 'The technicians and the sales team book the same customer on the same day. A shared calendar of site visits, visible to both teams, would stop the double bookings.',
  });
  if (idea) {
    await G.reply(hrCtx, idea.id, { text: 'Thank you. We are looking at how the visit schedule can be shared between the two teams.' });
    await G.resolve(hrCtx, idea.id, { resolution: 'The field visit schedule now shows on the calendar of both teams. Please tell us if a double booking still happens.' });
    await G.myAcknowledge(sales, idea.id);
  }

  // 2. A question from HR that the employee has not answered yet.
  const tech = await as('tech@demo.local');
  const slow = await send(tech, {
    category: 'it_infrastructure', subject: 'The office laptop is very slow',
    description: 'The laptop I use for quotations takes several minutes to start and the billing page freezes. It slows down my customer visits.',
  });
  if (slow) {
    await G.triage(hrCtx, slow.id, { priority: 'high' });
    await G.assign(hrCtx, slow.id, { userId: String(hr._id) });
    await G.reply(hrCtx, slow.id, { text: 'Which laptop is it, and since when has it been slow? Please tell us the model written on the base.', waitForEmployee: true });
  }

  // 3. A new leave query: triaged, nobody on it yet.
  const support = await as('support@demo.local');
  const leave = await send(support, {
    category: 'leave_attendance', subject: 'Approved leave still shows as pending',
    description: 'My casual leave for last Friday was approved, but my leave balance still counts it as pending and my attendance shows absent.',
  });
  if (leave) await G.triage(hrCtx, leave.id, { priority: 'medium' });

  // 4. An ordinary complaint under review, with an internal note the employee never reads.
  const staff = await as('staff@demo.local');
  const cool = await send(staff, {
    category: 'workplace_complaint', subject: 'The air conditioning in the service bay does not work',
    description: 'The air conditioner in the service bay has not worked for two weeks. The room is very hot in the afternoon and it is hard to work with the equipment.',
  });
  if (cool) {
    await G.reply(hrCtx, cool.id, { text: 'We have asked the facilities vendor to inspect it and will tell you the date.' });
    await G.note(hrCtx, cool.id, { text: 'Vendor visit booked for this week. Check the quote before approving.' });
  }

  // 5. A confidential complaint: the Super Admin gives it to the HR officer who will handle it.
  const manager = await as('manager@demo.local');
  const conduct = await send(manager, {
    category: 'harassment', subject: 'Remarks made in team meetings',
    description: 'A colleague has repeatedly made personal remarks about me in team meetings. I would like to talk about it privately.',
  });
  if (conduct) {
    await G.triage(adminCtx, conduct.id, { priority: 'high' });
    await G.assign(adminCtx, conduct.id, { userId: String(hr._id) });
  }

  // 6. A question about HR itself: HR cannot see it, only the Super Admin (and the escalation contact, once named).
  const about = await send(await as('sales@demo.local'), {
    category: 'workplace_complaint', concerns: 'hr', subject: 'How my probation review was handled',
    description: 'My probation review was moved twice without notice and I was not told why. I would like someone outside HR to look at how it was handled.',
  });
  if (about) await G.triage(adminCtx, about.id, { priority: 'medium' });
}

import { Branch } from '../branches/index.js';
import { Announcement, CompanyEvent, EventResponse } from './models.js';
import * as A from './announcements.js';
import * as E from './events.js';
import { today } from './common.js';

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** A moment in India time: `days` from today at hh:mm. */
const at = (days, hh, mm = 0) => new Date(Date.parse(`${addDays(today(), days)}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`));

/**
 * Demo company only: a few announcements and events written by HR, so the Company Updates and Company
 * Events pages and the HR pages have something in every state (live, pinned, scheduled, draft, archived;
 * upcoming, past with attendance marked). A real company writes its own. Skipped once the company has any.
 */
export async function seedHrms({ users, ctxFor }) {
  const person = (mail) => users.team?.find((u) => u.email === mail);
  const hr = person('hr@demo.local') || users.admin;
  const ctx = await ctxFor(hr);
  if (await Announcement.exists({ tenantId: ctx.tenantId }) || await CompanyEvent.exists({ tenantId: ctx.tenantId })) return;
  const t = today();
  const branches = await Branch.find({ tenantId: ctx.tenantId }).select('_id code').lean();
  const branch = (...codes) => branches.filter((b) => codes.includes(b.code)).map((b) => String(b._id));

  // Oldest first, so the feed (newest first) starts with the most recent.
  const old = await A.create(ctx, {
    title: 'The Anna Salai office moves to the first floor from Monday',
    body: 'From Monday the Head Office team sits on the first floor of the same building. The ground floor stays as the walk-in customer desk. Please collect your new desk number from the front office and take your things upstairs by Friday evening.',
    category: 'circular', priority: 'normal', publish: 'now', commentsEnabled: false,
  });
  await A.archive(ctx, old.id);

  const policy = await A.create(ctx, {
    title: 'Deepavali holidays and shop timings',
    body: 'The company is closed on the two days around Deepavali (see Holidays for the dates). Branches that serve customers on the festival eve close at 2 pm. Technicians on the emergency roster will be told by their branch admin. Please read this and acknowledge it, so we know every branch has seen the timings.',
    category: 'holiday', priority: 'important', publish: 'now', pinned: true, ackRequired: true, expiresOn: addDays(t, 20),
  });
  await A.create(ctx, {
    title: 'New product: 4 MP colour night-vision camera',
    body: 'Sales and service teams: the 4 MP colour night-vision dome camera is now in the price list. It records in full colour in very low light and works with the existing NVRs. Ask your branch admin for the product sheet before quoting it.',
    category: 'new_product', priority: 'normal', publish: 'now',
  });
  await A.create(ctx, {
    title: 'Fire drill on Friday at 4 pm, every branch',
    body: 'A fire drill is held on Friday at 4 pm in every branch. When the alarm sounds, stop work, leave through the nearest exit and gather at your branch’s assembly point. Branch admins keep the headcount and send it to HR.',
    category: 'training', priority: 'urgent', publish: 'now', ackRequired: true, expiresOn: addDays(t, 6),
  });
  const cbe = branch('CBE');
  if (cbe.length) {
    await A.create(ctx, {
      title: 'Coimbatore: stock count on Saturday',
      body: 'The Coimbatore branch counts its stock on Saturday morning. Please finish pending issues and returns by Friday evening so the count starts from a clean book.',
      category: 'company_news', priority: 'normal', publish: 'now', audience: { mode: 'branches', branchIds: cbe },
    });
  }
  await A.create(ctx, {
    title: 'Annual day greetings',
    body: 'A message from the management to every employee on the company’s annual day, with thanks for the year’s work.',
    category: 'festival', priority: 'normal', publish: 'later', publishAt: at(3, 9),
  });
  await A.create(ctx, {
    title: 'Revised leave policy (draft for review)',
    body: 'Draft of the revised leave policy: casual leave is counted in half days, and a permission of up to two hours is not counted as leave. To be read by the management before it is published.',
    category: 'policy', priority: 'normal', publish: 'draft',
  });

  // Acknowledgements and views on the live ones: a few people have read the holiday notice.
  const readers = ['manager', 'sales', 'tech', 'support', 'staff'].map((k) => person(`${k}@demo.local`)).filter(Boolean);
  for (const u of readers.slice(0, 3)) {
    const c = await ctxFor(u);
    await A.open(c, policy.id);
    await A.acknowledge(c, policy.id);
  }
  const c4 = readers[3] && await ctxFor(readers[3]);
  if (c4) await A.open(c4, policy.id);

  // Events: a team lunch for everyone, a training day for two branches, a draft, and one that has been.
  const lunch = await E.create(ctx, {
    name: 'Team lunch at the Head Office',
    description: 'A lunch for the whole team to celebrate the quarter. Vegetarian and non-vegetarian food. Tell us if you are coming so the caterer knows the count.',
    place: 'Head Office terrace, Anna Salai', startsAt: at(10, 13), endsAt: at(10, 15), publish: 'now', remindMinutes: [1440, 60],
  });
  const training = branch('CBE', 'MDU');
  if (training.length) {
    await E.create(ctx, {
      name: 'Night-vision camera training',
      description: 'A half-day product training for the sales and service staff of Coimbatore and Madurai, by the vendor’s engineer.',
      place: 'Coimbatore branch training room', startsAt: at(4, 10), endsAt: at(4, 13), audience: { mode: 'branches', branchIds: training }, publish: 'now', remindMinutes: [1440],
    });
  }
  await E.create(ctx, {
    name: 'Annual day planning meeting', description: 'Who does what for the annual day. Agenda to follow.',
    place: 'Head Office meeting room', startsAt: at(14, 11), publish: 'draft',
  });
  for (const [k, response] of [['manager', 'attending'], ['sales', 'attending'], ['tech', 'not_attending'], ['support', 'attending']]) {
    const u = person(`${k}@demo.local`);
    if (u) await E.rsvp(await ctxFor(u), lunch.id, { response, note: response === 'not_attending' ? 'On a site visit that day' : undefined });
  }

  // A past event with attendance marked by HR (written directly: the service refuses to invite people to the past).
  const past = await CompanyEvent.create({
    tenantId: ctx.tenantId, name: 'Safety training day', description: 'Working at height and electrical safety for the field staff.', place: 'Head Office training hall',
    startsAt: at(-20, 10), endsAt: at(-20, 16), closesAt: at(-20, 16), audience: { mode: 'all' }, status: 'published', publishedAt: at(-30, 10), remindersFrom: at(-30, 10),
    createdBy: hr._id, updatedBy: hr._id,
  });
  const came = [...readers, person('karthik@demo.local'), person('anand@demo.local')].filter(Boolean);
  for (const [i, u] of came.entries()) {
    await EventResponse.create({
      tenantId: ctx.tenantId, eventId: past._id, userId: u._id, response: i === 1 ? 'not_attending' : 'attending', respondedAt: at(-25, 11),
      attended: i === 1 ? false : true, attendedAt: at(-20, 16), attendedBy: hr._id,
    });
  }
}

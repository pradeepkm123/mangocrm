import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { audienceInput } from './audience.js';
import { CATEGORY_KEYS, PRIORITIES, RESPONSES, LIMITS } from './catalog.js';
import { STATES as POST_STATES } from './announcements.js';
import { STATES as EVENT_STATES } from './events.js';

/**
 * A moment as these pages take it: with a zone ("…Z", "…+05:30") it is that moment; without one ("2027-01-05T10:00",
 * or just a day) it is India time, not the time zone the server happens to run in (a server in UTC would otherwise
 * read 10:00 as 15:30 India time and send a post five and a half hours late).
 */
const NO_ZONE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/;
const when = z.preprocess((v) => {
  if (typeof v !== 'string') return v;
  const m = NO_ZONE.exec(v.trim());
  return m ? `${m[1]}T${m[2] || '00:00:00'}+05:30` : v;
}, fields.when);
/** A moment, or null for "none". (null first: the date coercion would turn null into 1970.) */
const moment = z.null().or(when);
const day = fields.ymd.nullish().or(z.literal('').transform(() => null));
const paging = {
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
const q = fields.optStr(100);

// ---------- Announcements ----------

const post = z.object({
  title: fields.str(LIMITS.title).min(3, 'Give the announcement a title'),
  body: fields.str(LIMITS.body).min(5, 'Write the announcement'),
  category: z.enum(CATEGORY_KEYS, { message: 'Choose a category' }),
  priority: z.enum(PRIORITIES, { message: 'Choose normal, important or urgent' }).optional(),
  audience: audienceInput.optional(),
  fileIds: z.array(fields.id).max(LIMITS.files, `Attach up to ${LIMITS.files} files`).optional(),
  pinned: z.boolean().optional(),
  expiresOn: day.optional(),
  commentsEnabled: z.boolean().optional(),
  ackRequired: z.boolean().optional(),
});
export const createPost = post.extend({
  publish: z.enum(['draft', 'now', 'later'], { message: 'Choose draft, publish now or publish later' }).optional(),
  publishAt: when.optional(),
});
export const patchPost = post.partial();
export const publishBody = z.object({ at: moment.optional() });
export const postList = z.object({ state: z.enum(POST_STATES).optional(), category: z.enum(CATEGORY_KEYS).optional(), q, ...paging });
export const trackingQuery = z.object({ state: z.enum(['viewed', 'not_viewed', 'acknowledged', 'not_acknowledged']).optional(), q, ...paging });
export const feedQuery = z.object({ category: z.enum(CATEGORY_KEYS).optional(), q, only: z.enum(['unread', 'ack']).optional(), ...paging });
export const pageQuery = z.object(paging);
export const commentBody = z.object({ text: fields.str(LIMITS.comment).min(1, 'Write a comment') });

// ---------- Events ----------

const event = z.object({
  name: fields.str(LIMITS.title).min(3, 'Name the event'),
  description: fields.str(LIMITS.body).optional(),
  place: fields.str(LIMITS.place).optional(),
  startsAt: when,
  endsAt: moment.optional(),
  audience: audienceInput.optional(),
  imageFileId: fields.optId,
  remindMinutes: z.array(z.number().int('Use whole minutes')).max(LIMITS.reminders, `Up to ${LIMITS.reminders} reminders`).optional(),
});
export const createEvent = event.extend({
  publish: z.enum(['draft', 'now', 'later'], { message: 'Choose draft, publish now or publish later' }).optional(),
  publishAt: when.optional(),
});
export const patchEvent = event.partial();
export const cancelBody = z.object({ reason: fields.str(300).optional() });
export const eventList = z.object({ state: z.enum(EVENT_STATES).optional(), q, ...paging });
export const inviteesQuery = z.object({
  response: z.enum(RESPONSES).optional(), attended: z.enum(['yes', 'no', 'unmarked']).optional(), q, ...paging,
});
export const attendanceBody = z.object({
  marks: z.array(z.object({ userId: fields.id, attended: z.boolean().nullable() })).min(1, 'Mark at least one person').max(200, 'Up to 200 people at a time'),
});
export const photosBody = z.object({ fileIds: z.array(fields.id).min(1, 'Choose at least one photograph').max(20, 'Up to 20 photographs at a time') });
export const myEventsQuery = z.object({ state: z.enum(['upcoming', 'past', 'all']).optional(), response: z.enum(RESPONSES).optional(), ...paging });
export const rsvpBody = z.object({ response: z.enum(RESPONSES, { message: 'Answer attending, not attending or pending' }), note: fields.str(300).optional() });

// ---------- HR audit history ----------

export const auditQuery = z.object({
  action: z.string().trim().regex(/^hrms(\.[a-z_]+)*$/, 'Use an action such as hrms.announcement').optional(),
  userId: fields.id.optional(),
  from: fields.ymd.optional(),
  to: fields.ymd.optional(),
  q,
  ...paging,
});

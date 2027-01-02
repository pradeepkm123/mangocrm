import { User, FileObject } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit, diff } from '../../services/audit.service.js';
import { assertFiles, linkFiles, NEWS_PREFIX } from '../../services/files.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { CompanyEvent, EventResponse } from './models.js';
import { LIMITS, PICTURE_MIME } from './catalog.js';
import { normaliseAudience, recipientsFilter, recipientIds, addressedTo, describeAudience, audienceKey, tellMany, snippet } from './audience.js';
import { changed, sid, digest, endOfDayIST, fmtWhen, peopleNamed, filesById } from './common.js';

/**
 * Company events (docs/HRMS_PLAN.md H1). HR and the Super Admin (hrms.manage) set one up: when, where, who is
 * invited, the invitation picture, reminders; mark who came; add photographs afterwards. Every invitee
 * (hrms.self) answers attending, not attending or pending. An invitee with no answer on file is pending.
 */

const DEFAULT_REMINDERS = [1440]; // a day before

/** Where an event is, from its dates and status: draft, scheduled, upcoming, past, cancelled or archived. */
export const stateOf = (e, now = new Date()) => (e.status === 'published' ? (e.closesAt >= now ? 'upcoming' : 'past') : e.status);
export const STATES = ['draft', 'scheduled', 'upcoming', 'past', 'cancelled', 'archived'];
const STATE_CONDITIONS = {
  draft: () => ({ status: 'draft' }),
  scheduled: () => ({ status: 'scheduled' }),
  cancelled: () => ({ status: 'cancelled' }),
  archived: () => ({ status: 'archived' }),
  upcoming: (now) => ({ status: 'published', closesAt: { $gte: now } }),
  past: (now) => ({ status: 'published', closesAt: { $lt: now } }),
};

const find = async (ctx, id) => {
  const e = await CompanyEvent.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!e) throw ApiError.notFound('Event not found');
  return e;
};
const quoted = (e) => `“${e.name}”`;
const audienceText = (a) => (a.mode === 'all' ? 'every employee' : a.mode === 'branches' ? `${a.branchIds.length} branch${a.branchIds.length === 1 ? '' : 'es'}` : `${a.userIds.length} ${a.userIds.length === 1 ? 'person' : 'people'}`);
const whereWhen = (e) => `${fmtWhen(e.startsAt)}${e.place ? `, ${e.place}` : ''}`;

// ---------- Shaping ----------

/** For each event: how many are invited, how many answered each way, and how many HR marked as having come. */
export async function statsFor(tenantId, events) {
  const out = new Map();
  if (!events.length) return out;
  const rows = await EventResponse.find({ tenantId, eventId: { $in: events.map((e) => e._id) } }).select('eventId userId response attended').lean();
  const byEvent = new Map();
  for (const r of rows) {
    const k = String(r.eventId);
    if (!byEvent.has(k)) byEvent.set(k, []);
    byEvent.get(k).push(r);
  }
  const audiences = new Map();
  for (const e of events) {
    const key = audienceKey(e.audience);
    if (!audiences.has(key)) audiences.set(key, new Set(await recipientIds(tenantId, e.audience)));
    const who = audiences.get(key);
    let attending = 0;
    let notAttending = 0;
    let attended = 0;
    let absent = 0;
    for (const r of byEvent.get(sid(e)) || []) {
      if (!who.has(String(r.userId))) continue;
      if (r.response === 'attending') attending += 1;
      if (r.response === 'not_attending') notAttending += 1;
      if (r.attended === true) attended += 1;
      if (r.attended === false) absent += 1;
    }
    out.set(sid(e), { invited: who.size, attending, notAttending, pending: who.size - attending - notAttending, attended, absent });
  }
  return out;
}

async function shapeForManager(ctx, events) {
  if (!events.length) return [];
  const now = new Date();
  const [files, people, stats, describe] = await Promise.all([
    filesById(ctx.tenantId, events.flatMap((e) => [e.imageFileId, ...(e.photoFileIds || [])])),
    peopleNamed(ctx.tenantId, events.map((e) => e.createdBy)),
    statsFor(ctx.tenantId, events),
    describeAudience(ctx.tenantId, events.map((e) => e.audience)),
  ]);
  return events.map((e) => ({
    id: sid(e), name: e.name, description: e.description || '', place: e.place || '', startsAt: e.startsAt, endsAt: e.endsAt, closesAt: e.closesAt,
    status: e.status, state: stateOf(e, now), audience: describe(e.audience),
    image: e.imageFileId ? files.get(String(e.imageFileId)) || null : null,
    photos: (e.photoFileIds || []).map((f) => files.get(String(f))).filter(Boolean),
    reminders: (e.reminders || []).map((r) => ({ minutes: r.minutes, at: r.at, sentAt: r.sentAt, skipped: r.skipped })).sort((a, b) => b.minutes - a.minutes),
    publishAt: e.publishAt, publishedAt: e.publishedAt, cancelledAt: e.cancelledAt, cancelReason: e.cancelReason || null,
    editedAt: e.editedAt, archivedAt: e.archivedAt, author: people.get(String(e.createdBy)) || null, createdAt: e.createdAt, updatedAt: e.updatedAt,
    stats: stats.get(sid(e)) || { invited: 0, attending: 0, notAttending: 0, pending: 0, attended: 0, absent: 0 },
  }));
}

// ---------- HR: reading ----------

export async function counts(tenantId, now = new Date()) {
  const entries = await Promise.all(STATES.map(async (s) => [s, await CompanyEvent.countDocuments({ tenantId, ...STATE_CONDITIONS[s](now) })]));
  return Object.fromEntries(entries);
}

/** Published events that are not over (the soonest first), for counting who has not answered. */
/** The next published events, soonest first: at most `limit` (the caller asks for one more than it shows, to know there are more). */
export const upcomingEvents = (tenantId, now = new Date(), limit = 50) => CompanyEvent.find({ tenantId, ...STATE_CONDITIONS.upcoming(now) }).sort({ startsAt: 1 }).limit(limit);

export async function list(ctx, { state, q, page, limit }) {
  const now = new Date();
  const filter = {
    tenantId: ctx.tenantId,
    ...(state ? STATE_CONDITIONS[state](now) : {}),
    ...(q ? { $or: [{ name: { $regex: escapeRegex(q), $options: 'i' } }, { place: { $regex: escapeRegex(q), $options: 'i' } }] } : {}),
  };
  const paging = parsePaging({ page, limit });
  // Upcoming first (soonest), everything else latest first.
  const sort = !state || state === 'upcoming' || state === 'scheduled' || state === 'draft' ? { startsAt: 1 } : { startsAt: -1 };
  const [items, total, byState] = await Promise.all([
    CompanyEvent.find(filter).sort(sort).skip(paging.skip).limit(paging.limit),
    CompanyEvent.countDocuments(filter),
    counts(ctx.tenantId, now),
  ]);
  return { data: { items: await shapeForManager(ctx, items), counts: byState, now }, meta: pageMeta(total, paging) };
}

export async function get(ctx, id) {
  return (await shapeForManager(ctx, [await find(ctx, id)]))[0];
}

/** Everyone invited, one page: their answer, when they gave it, and whether HR marked them as having come. */
export async function invitees(ctx, id, { response, attended, q, page, limit }) {
  const ev = await find(ctx, id);
  const base = await recipientsFilter(ctx.tenantId, ev.audience);
  const rows = await EventResponse.find({ tenantId: ctx.tenantId, eventId: ev._id }).select('userId response note respondedAt attended attendedAt').lean();
  const byUser = new Map(rows.map((r) => [String(r.userId), r]));
  const idsWhere = (test) => rows.filter(test).map((r) => r.userId);
  const extra = [];
  if (response === 'attending' || response === 'not_attending') extra.push({ _id: { $in: idsWhere((r) => r.response === response) } });
  if (response === 'pending') extra.push({ _id: { $nin: idsWhere((r) => r.response === 'attending' || r.response === 'not_attending') } });
  if (attended === 'yes') extra.push({ _id: { $in: idsWhere((r) => r.attended === true) } });
  if (attended === 'no') extra.push({ _id: { $in: idsWhere((r) => r.attended === false) } });
  if (attended === 'unmarked') extra.push({ _id: { $nin: idsWhere((r) => r.attended === true || r.attended === false) } });
  if (q) extra.push({ name: { $regex: escapeRegex(q), $options: 'i' } });
  const filter = { ...base, $and: [...base.$and, ...extra] };
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  const [users, total, stats] = await Promise.all([
    User.find(filter).sort({ name: 1 }).skip(paging.skip).limit(paging.limit).select('name title').lean(),
    User.countDocuments(filter),
    statsFor(ctx.tenantId, [ev]),
  ]);
  return {
    data: {
      event: { id: sid(ev), name: ev.name, state: stateOf(ev), startsAt: ev.startsAt },
      summary: stats.get(sid(ev)),
      items: users.map((u) => {
        const r = byUser.get(String(u._id));
        return {
          id: String(u._id), name: u.name, title: u.title || null, response: r?.response || 'pending', note: r?.note || null, respondedAt: r?.respondedAt || null,
          attended: r?.attended ?? null, attendedAt: r?.attendedAt || null,
        };
      }),
    },
    meta: pageMeta(total, paging),
  };
}

// ---------- HR: writing ----------

/** The invitation picture or photographs: the caller's own news.* uploads, pictures, not on another record. */
async function checkPictures(ctx, ids) {
  const loaded = await assertFiles(ctx, ids, { purpose: NEWS_PREFIX });
  for (const f of loaded) {
    if (!PICTURE_MIME.test(f.mime)) throw ApiError.badRequest(`${f.name} is not a picture`);
    if (f.ref?.id) throw ApiError.badRequest(`${f.name} is already attached to something else: upload it again`);
  }
  return loaded;
}
const dropFiles = (ctx, ids, eventId) => (ids.length
  ? FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids }, 'ref.id': eventId, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } })
  : null);

function checkDates(startsAt, endsAt, now) {
  if (startsAt.getTime() <= now.getTime()) throw ApiError.badRequest('Choose a start time in the future');
  if (endsAt && endsAt.getTime() <= startsAt.getTime()) throw ApiError.badRequest('The end must be after the start');
  if (endsAt && endsAt.getTime() - startsAt.getTime() > 31 * 864e5) throw ApiError.badRequest('An event lasts at most a month');
}
const closesAtOf = (startsAt, endsAt) => endsAt || endOfDayIST(startsAt);

function checkSchedule(at, startsAt, now) {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw ApiError.badRequest('Choose the time to send the invitations');
  if (at.getTime() <= now.getTime()) throw ApiError.badRequest('Choose a time in the future to send the invitations at, or publish the event now');
  if (at.getTime() > now.getTime() + LIMITS.scheduleDays * 864e5) throw ApiError.badRequest('Choose a time within the next year');
  if (at.getTime() >= startsAt.getTime()) throw ApiError.badRequest('The invitations must go out before the event starts');
}

function buildReminders(startsAt, minutes, now, live) {
  const list = [...new Set(minutes)].sort((a, b) => b - a);
  const [lo, hi] = LIMITS.reminderMinutes;
  if (list.length > LIMITS.reminders) throw ApiError.badRequest(`Up to ${LIMITS.reminders} reminders`);
  if (list.some((m) => !Number.isInteger(m) || m < lo || m > hi)) throw ApiError.badRequest('A reminder comes between 5 minutes and 14 days before the event');
  // On a live event a reminder whose time has already gone is never sent.
  return list.map((m) => { const at = new Date(startsAt.getTime() - m * 60_000); return { minutes: m, at, sentAt: null, skipped: Boolean(live && at.getTime() <= now.getTime()) }; });
}

/** Tells the people invited (type hrms.event.invite), not the person who sent the invitations. */
async function invite(ctx, ev, { ids } = {}) {
  const who = ids || await recipientIds(ctx.tenantId, ev.audience);
  const skip = String(ctx.userId || ev.createdBy || '');
  const notified = await tellMany(ctx.tenantId, who.filter((id) => id !== skip), {
    type: 'hrms.event.invite', title: `You are invited: ${ev.name}`, body: `${whereWhen(ev)}${ev.description ? ` — ${snippet(ev.description, 100)}` : ''}`, link: `/hrms/events?event=${ev._id}`,
  });
  return { invited: who.length, notified };
}

/** People to tell about a change or a cancellation: invitees who have not said they are not coming. */
async function stillInvited(ctx, ev) {
  const [who, declined] = await Promise.all([
    recipientIds(ctx.tenantId, ev.audience),
    EventResponse.find({ tenantId: ctx.tenantId, eventId: ev._id, response: 'not_attending' }).select('userId').lean(),
  ]);
  const no = new Set(declined.map((r) => String(r.userId)));
  return who.filter((id) => !no.has(id) && id !== String(ctx.userId || ''));
}

export async function create(ctx, input) {
  const now = new Date();
  checkDates(input.startsAt, input.endsAt || null, now);
  const audience = await normaliseAudience(ctx, input.audience);
  const publish = input.publish || 'draft';
  let publishAt = null;
  if (publish === 'later') {
    publishAt = input.publishAt;
    checkSchedule(publishAt, input.startsAt, now);
  } else if (input.publishAt) {
    throw ApiError.badRequest('A time to send the invitations goes with “publish later”');
  }
  if (publish === 'now' && !(await recipientIds(ctx.tenantId, audience)).length) throw ApiError.badRequest('Nobody is in this audience yet: choose a branch with staff, or choose people');
  const reminders = buildReminders(input.startsAt, input.remindMinutes ?? DEFAULT_REMINDERS, now, publish === 'now');
  const image = input.imageFileId ? (await checkPictures(ctx, [input.imageFileId]))[0] : null;
  const ev = await CompanyEvent.create({
    name: input.name, description: input.description, place: input.place, startsAt: input.startsAt, endsAt: input.endsAt || null, closesAt: closesAtOf(input.startsAt, input.endsAt),
    audience, imageFileId: image?._id || null, reminders,
    status: publish === 'now' ? 'published' : publish === 'later' ? 'scheduled' : 'draft',
    publishAt, publishedAt: publish === 'now' ? now : null, remindersFrom: publish === 'now' ? now : null,
    tenantId: ctx.tenantId, createdBy: ctx.userId, updatedBy: ctx.userId,
  });
  if (image) await linkFiles(ctx, [image._id], { kind: 'CompanyEvent', id: ev._id });
  const verb = { now: 'Published', later: 'Scheduled', draft: 'Saved a draft of' }[publish];
  await audit(ctx, 'hrms.event.create', { entity: 'CompanyEvent', entityId: ev._id, summary: `${verb} the event ${quoted(ev)} on ${fmtWhen(ev.startsAt)} for ${audienceText(audience)}` });
  const told = publish === 'now' ? await invite(ctx, ev) : null;
  changed(ctx);
  return { ...(await get(ctx, ev._id)), ...(told ? { told } : {}) };
}

const TRACKED = ['name', 'place', 'startsAt', 'endsAt'];
const stamp = (d) => (d ? new Date(d).toISOString() : null);
/** What the audit trail compares: long and list-like parts carry a fingerprint, so a rewording of the same length or one branch swapped for another is a change. */
const snapshot = (e) => ({
  name: e.name, place: e.place || '', startsAt: stamp(e.startsAt), endsAt: stamp(e.endsAt),
  audience: `${audienceText(e.audience)} (${digest(audienceKey(e.audience))})`,
  description: `${(e.description || '').length} characters (${digest(e.description)})`,
  image: e.imageFileId ? String(e.imageFileId) : '',
  reminders: (e.reminders || []).map((r) => r.minutes).sort((a, b) => b - a).join(', '),
});

/** Changes the fields sent (the rest stay). A move of the time or place tells the invitees; a wider audience invites the people added. */
export async function update(ctx, id, input) {
  const ev = await find(ctx, id);
  const now = new Date();
  if (ev.status === 'archived') throw ApiError.conflict('This event is archived: restore it to change it');
  if (ev.status === 'cancelled') throw ApiError.conflict('This event was cancelled: create a new one instead');
  const live = ev.status === 'published';
  if (live && ev.closesAt < now) throw ApiError.conflict('This event is over: add photographs or mark attendance instead');
  const was = snapshot(ev);
  let before = null;
  if (input.audience) {
    const audience = await normaliseAudience(ctx, input.audience);
    if (audienceKey(audience) !== audienceKey(ev.audience)) {
      if (live) before = new Set(await recipientIds(ctx.tenantId, ev.audience));
      ev.audience = audience;
    }
  }
  if (input.name !== undefined) ev.name = input.name;
  for (const k of ['description', 'place']) if (input[k] !== undefined) ev[k] = input[k] || undefined;
  if (input.startsAt !== undefined) ev.startsAt = input.startsAt;
  if (input.endsAt !== undefined) ev.endsAt = input.endsAt || null;
  const moved = stamp(ev.startsAt) !== was.startsAt || stamp(ev.endsAt) !== was.endsAt;
  if (moved) {
    checkDates(ev.startsAt, ev.endsAt, now);
    ev.closesAt = closesAtOf(ev.startsAt, ev.endsAt);
  }
  if (ev.status === 'scheduled' && ev.publishAt && ev.publishAt >= ev.startsAt) throw ApiError.badRequest('The invitations must go out before the event starts: change the time they go out first');
  if (input.remindMinutes !== undefined || moved) {
    const minutes = input.remindMinutes ?? (ev.reminders || []).map((r) => r.minutes);
    ev.reminders = buildReminders(ev.startsAt, minutes, now, live);
    if (live) ev.remindersFrom = now;
  }
  let dropped = null;
  if (input.imageFileId !== undefined && String(input.imageFileId || '') !== String(ev.imageFileId || '')) {
    const next = input.imageFileId ? (await checkPictures(ctx, [input.imageFileId]))[0] : null;
    dropped = ev.imageFileId ? String(ev.imageFileId) : null;
    ev.imageFileId = next?._id || null;
    ev.$locals.image = next;
  }
  ev.updatedBy = ctx.userId;
  if (live) ev.editedAt = now;
  await ev.save();
  if (ev.$locals.image) await linkFiles(ctx, [ev.$locals.image._id], { kind: 'CompanyEvent', id: ev._id });
  if (dropped) await dropFiles(ctx, [dropped], ev._id);
  const changes = diff(was, snapshot(ev), [...TRACKED, 'audience', 'description', 'image', 'reminders']);
  if (changes) await audit(ctx, 'hrms.event.update', { entity: 'CompanyEvent', entityId: ev._id, summary: `Changed the event ${quoted(ev)}`, changes });
  const told = {};
  if (live && changes && (changes.startsAt || changes.endsAt || changes.place)) {
    told.moved = await tellMany(ctx.tenantId, await stillInvited(ctx, ev), {
      type: 'hrms.event.update', title: `Changed: ${ev.name}`, body: `Now ${whereWhen(ev)}`, link: `/hrms/events?event=${ev._id}`,
    });
  }
  if (live && before) {
    const now2 = await recipientIds(ctx.tenantId, ev.audience);
    told.invited = await invite(ctx, ev, { ids: now2.filter((x) => !before.has(x)) });
  }
  changed(ctx);
  return { ...(await get(ctx, ev._id)), ...(Object.keys(told).length ? { told } : {}) };
}

/** Sends the invitations now (a draft or a scheduled event), or schedules them. Two people pressing it at once send them once. */
export async function publish(ctx, id, { at } = {}) {
  const ev = await find(ctx, id);
  if (!['draft', 'scheduled'].includes(ev.status)) throw ApiError.conflict(ev.status === 'published' ? 'This event is already published' : 'This event is archived or cancelled');
  const now = new Date();
  if (ev.startsAt.getTime() <= now.getTime()) throw ApiError.badRequest('Its start time has passed: change the time first');
  if (at) {
    checkSchedule(at, ev.startsAt, now);
    // One atomic update on the status it was read in: an event the job has sent in the meantime is not put back to scheduled (it would go out twice).
    const scheduled = await CompanyEvent.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: ev._id, status: { $in: ['draft', 'scheduled'] } },
      { $set: { status: 'scheduled', publishAt: at, updatedBy: ctx.userId } },
      { returnDocument: 'after' },
    );
    if (!scheduled) throw ApiError.conflict('This event was just published by someone else');
    await audit(ctx, 'hrms.event.schedule', { entity: 'CompanyEvent', entityId: ev._id, summary: `Scheduled the invitations to ${quoted(ev)} for ${at.toISOString()}` });
    changed(ctx);
    return get(ctx, ev._id);
  }
  if (!(await recipientIds(ctx.tenantId, ev.audience)).length) throw ApiError.badRequest('Nobody is in this audience yet: choose a branch with staff, or choose people');
  const claimed = await CompanyEvent.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: ev._id, status: { $in: ['draft', 'scheduled'] } },
    { $set: { status: 'published', publishedAt: now, remindersFrom: now, publishAt: null, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw ApiError.conflict('This event was just published by someone else');
  await audit(ctx, 'hrms.event.publish', { entity: 'CompanyEvent', entityId: claimed._id, summary: `Sent the invitations to ${quoted(claimed)} (${fmtWhen(claimed.startsAt)}) to ${audienceText(claimed.audience)}` });
  const told = await invite(ctx, claimed);
  changed(ctx);
  return { ...(await get(ctx, claimed._id)), told };
}

export async function unschedule(ctx, id) {
  const ev = await CompanyEvent.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: assertId(id), status: 'scheduled' },
    { $set: { status: 'draft', publishAt: null, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!ev) {
    await find(ctx, id);
    throw ApiError.conflict('Only a scheduled event can be taken back to a draft');
  }
  await audit(ctx, 'hrms.event.unschedule', { entity: 'CompanyEvent', entityId: ev._id, summary: `Took the scheduled event ${quoted(ev)} back to a draft` });
  changed(ctx);
  return get(ctx, ev._id);
}

/** Calls an event off: it stays on the invitees' list as cancelled, and they are told. */
export async function cancel(ctx, id, { reason } = {}) {
  const now = new Date();
  const ev = await CompanyEvent.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: assertId(id), status: 'published', closesAt: { $gte: now } },
    { $set: { status: 'cancelled', cancelledAt: now, cancelReason: reason || undefined, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!ev) {
    await find(ctx, id);
    throw ApiError.conflict('Only an event that has been published and is not over can be cancelled');
  }
  await audit(ctx, 'hrms.event.cancel', { entity: 'CompanyEvent', entityId: ev._id, summary: `Cancelled the event ${quoted(ev)}${reason ? `: ${reason}` : ''}` });
  const notified = await tellMany(ctx.tenantId, await stillInvited(ctx, ev), {
    type: 'hrms.event.cancel', title: `Cancelled: ${ev.name}`, body: reason || `The event on ${fmtWhen(ev.startsAt)} will not take place.`, link: `/hrms/events?event=${ev._id}`,
  });
  changed(ctx);
  return { ...(await get(ctx, ev._id)), told: { notified } };
}

export async function archive(ctx, id) {
  const ev = await CompanyEvent.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: assertId(id), status: { $ne: 'archived' } },
    { $set: { status: 'archived', archivedAt: new Date(), archivedBy: ctx.userId, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!ev) {
    await find(ctx, id);
    throw ApiError.conflict('This event is already archived');
  }
  await audit(ctx, 'hrms.event.archive', { entity: 'CompanyEvent', entityId: ev._id, summary: `Archived the event ${quoted(ev)}` });
  changed(ctx);
  return get(ctx, ev._id);
}

/** An archived event comes back as published if it had been (cancelled if it was called off), else as a draft. */
export async function restore(ctx, id) {
  const ev = await find(ctx, id);
  if (ev.status !== 'archived') throw ApiError.conflict('This event is not archived');
  ev.status = ev.cancelledAt ? 'cancelled' : ev.publishedAt ? 'published' : 'draft';
  ev.publishAt = null;
  ev.archivedAt = null;
  ev.archivedBy = undefined;
  ev.updatedBy = ctx.userId;
  await ev.save();
  await audit(ctx, 'hrms.event.restore', { entity: 'CompanyEvent', entityId: ev._id, summary: `Restored the event ${quoted(ev)} as ${ev.status}` });
  changed(ctx);
  return get(ctx, ev._id);
}

export async function remove(ctx, id) {
  const ev = await find(ctx, id);
  if (ev.status !== 'draft') throw ApiError.conflict('Only a draft is deleted: cancel or archive an event that went out');
  ev.deletedAt = new Date();
  ev.deletedBy = ctx.userId;
  await ev.save();
  await dropFiles(ctx, [ev.imageFileId, ...(ev.photoFileIds || [])].filter(Boolean).map(String), ev._id);
  await audit(ctx, 'hrms.event.delete', { entity: 'CompanyEvent', entityId: ev._id, summary: `Deleted the draft event ${quoted(ev)}` });
  changed(ctx);
}

/**
 * HR marks who came (attended: true), who did not (false), or clears the mark (null) for invitees of an
 * event that has started. An answer is never changed by it.
 */
export async function markAttendance(ctx, id, marks) {
  const ev = await find(ctx, id);
  const now = new Date();
  if (ev.status !== 'published') throw ApiError.conflict('Attendance is marked for an event that was published and not cancelled');
  if (ev.startsAt > now) throw ApiError.badRequest('Attendance can be marked once the event has started');
  const who = new Set(await recipientIds(ctx.tenantId, ev.audience));
  const outsiders = marks.filter((m) => !who.has(String(m.userId)));
  if (outsiders.length) throw ApiError.badRequest('Mark only people who were invited');
  const latest = new Map(marks.map((m) => [String(m.userId), m.attended]));
  for (const [userId, attended] of latest) {
    const key = { tenantId: ctx.tenantId, eventId: ev._id, userId };
    const set = { attended, attendedAt: attended === null ? null : now, attendedBy: attended === null ? null : ctx.userId };
    try {
      await EventResponse.updateOne(key, { $set: set }, { upsert: true });
    } catch (err) {
      if (err?.code !== 11000) throw err;
      await EventResponse.updateOne(key, { $set: set });
    }
  }
  const stats = (await statsFor(ctx.tenantId, [ev])).get(sid(ev));
  await audit(ctx, 'hrms.event.attendance', { entity: 'CompanyEvent', entityId: ev._id, summary: `Marked attendance of ${latest.size} ${latest.size === 1 ? 'person' : 'people'} at ${quoted(ev)} (${stats.attended} came, ${stats.absent} did not)`, changes: { marked: latest.size } });
  changed(ctx);
  return { summary: stats };
}

/** Photographs of the event, once it has started. */
export async function addPhotos(ctx, id, fileIds) {
  const ev = await find(ctx, id);
  if (ev.status !== 'published' && ev.status !== 'cancelled') throw ApiError.conflict('Photographs go on an event that was published');
  if (ev.startsAt > new Date()) throw ApiError.badRequest('Photographs can be added once the event has started');
  const have = new Set((ev.photoFileIds || []).map(String));
  const fresh = [...new Set(fileIds.map(String))].filter((f) => !have.has(f));
  if (have.size + fresh.length > LIMITS.photos) throw ApiError.badRequest(`An event has up to ${LIMITS.photos} photographs`);
  const loaded = await checkPictures(ctx, fresh);
  ev.photoFileIds = [...(ev.photoFileIds || []), ...loaded.map((f) => f._id)];
  ev.updatedBy = ctx.userId;
  await ev.save();
  await linkFiles(ctx, loaded.map((f) => f._id), { kind: 'CompanyEvent', id: ev._id });
  await audit(ctx, 'hrms.event.photos.add', { entity: 'CompanyEvent', entityId: ev._id, summary: `Added ${loaded.length} photograph${loaded.length === 1 ? '' : 's'} to ${quoted(ev)}` });
  changed(ctx);
  return get(ctx, ev._id);
}

export async function removePhoto(ctx, id, fileId) {
  const ev = await find(ctx, id);
  if (!(ev.photoFileIds || []).some((f) => String(f) === String(fileId))) throw ApiError.notFound('Photograph not found');
  ev.photoFileIds = ev.photoFileIds.filter((f) => String(f) !== String(fileId));
  ev.updatedBy = ctx.userId;
  await ev.save();
  await dropFiles(ctx, [String(fileId)], ev._id);
  await audit(ctx, 'hrms.event.photos.remove', { entity: 'CompanyEvent', entityId: ev._id, summary: `Removed a photograph of ${quoted(ev)}` });
  changed(ctx);
  return get(ctx, ev._id);
}

// ---------- Employees ----------

/** Events an employee may see: published or cancelled (not drafts, scheduled or archived) and addressed to them. */
export const visibleTo = (ctx) => ({ tenantId: ctx.tenantId, status: { $in: ['published', 'cancelled'] }, $and: [addressedTo(ctx)] });

async function readable(ctx, id) {
  const ev = await CompanyEvent.findOne({ ...visibleTo(ctx), _id: assertId(id) });
  if (!ev) throw ApiError.notFound('Event not found');
  return ev;
}

async function shapeForEmployee(ctx, events) {
  if (!events.length) return [];
  const now = new Date();
  const [files, mine, going] = await Promise.all([
    filesById(ctx.tenantId, events.flatMap((e) => [e.imageFileId, ...(e.photoFileIds || [])])),
    EventResponse.find({ tenantId: ctx.tenantId, userId: ctx.userId, eventId: { $in: events.map((e) => e._id) } }).lean(),
    EventResponse.aggregate([
      { $match: { tenantId: ctx.tenantId, response: 'attending', eventId: { $in: events.map((e) => e._id) } } },
      { $group: { _id: '$eventId', n: { $sum: 1 } } },
    ]),
  ]);
  const answer = new Map(mine.map((r) => [String(r.eventId), r]));
  const attending = new Map(going.map((r) => [String(r._id), r.n]));
  return events.map((e) => {
    const r = answer.get(sid(e));
    const over = e.closesAt < now;
    return {
      id: sid(e), name: e.name, description: e.description || '', place: e.place || '', startsAt: e.startsAt, endsAt: e.endsAt,
      status: e.status, state: e.status === 'cancelled' ? (over ? 'past' : 'cancelled') : over ? 'past' : 'upcoming', cancelReason: e.status === 'cancelled' ? e.cancelReason || null : null,
      image: e.imageFileId ? files.get(String(e.imageFileId)) || null : null,
      photos: (e.photoFileIds || []).map((f) => files.get(String(f))).filter(Boolean),
      myResponse: r?.response || 'pending', myNote: r?.note || null, respondedAt: r?.respondedAt || null, attended: r?.attended ?? null,
      canRespond: e.status === 'published' && !over, attendingCount: attending.get(sid(e)) || 0,
    };
  });
}

/** The events the caller is invited to: `state` upcoming (also cancelled ones not yet over), past or all; `response` narrows to their answer. */
export async function myEvents(ctx, { state = 'upcoming', response, page, limit }) {
  const now = new Date();
  const and = [...visibleTo(ctx).$and];
  if (state === 'upcoming') and.push({ closesAt: { $gte: now } });
  if (state === 'past') and.push({ closesAt: { $lt: now } });
  if (response) {
    const given = await EventResponse.find({ tenantId: ctx.tenantId, userId: ctx.userId, response: { $in: ['attending', 'not_attending'] } }).select('eventId response').lean();
    if (response === 'pending') and.push({ _id: { $nin: given.map((r) => r.eventId) } });
    else and.push({ _id: { $in: given.filter((r) => r.response === response).map((r) => r.eventId) } });
  }
  const filter = { ...visibleTo(ctx), $and: and };
  const paging = parsePaging({ page, limit });
  const [items, total] = await Promise.all([
    CompanyEvent.find(filter).sort({ startsAt: state === 'past' ? -1 : 1 }).skip(paging.skip).limit(paging.limit),
    CompanyEvent.countDocuments(filter),
  ]);
  return { data: { items: await shapeForEmployee(ctx, items) }, meta: pageMeta(total, paging) };
}

export async function myEvent(ctx, id) {
  return (await shapeForEmployee(ctx, [await readable(ctx, id)]))[0];
}

/** The caller's answer to an invitation: attending, not attending or pending, with an optional note. Changeable until the event is over. */
export async function rsvp(ctx, id, { response, note }) {
  const ev = await readable(ctx, id);
  if (ev.status === 'cancelled') throw ApiError.badRequest('This event was cancelled');
  if (ev.closesAt < new Date()) throw ApiError.badRequest('This event is over');
  const key = { tenantId: ctx.tenantId, eventId: ev._id, userId: ctx.userId };
  const set = { response, note: note || null, respondedAt: new Date() };
  const write = () => EventResponse.findOneAndUpdate(key, { $set: set }, { upsert: true, returnDocument: 'before' });
  let before;
  try {
    before = await write();
  } catch (err) {
    if (err?.code !== 11000) throw err;
    before = await write(); // the other request made the row first
  }
  // Saying the same thing again changes nothing and is not written to the history again (one person pressing a button must not fill it).
  const same = before && before.response === response && (before.note || null) === (note || null);
  if (!same) {
    await audit(ctx, 'hrms.event.rsvp', { entity: 'CompanyEvent', entityId: ev._id, summary: `${ctx.userName} answered ${response.replace('_', ' ')} to ${quoted(ev)}` });
    changed(ctx);
  }
  return (await shapeForEmployee(ctx, [ev]))[0];
}

// ---------- The scheduled job ----------

/**
 * Sends the invitations of scheduled events whose time has come (claimed with one atomic update, so two
 * servers send them once). A scheduled event whose time ran out before it could go out goes back to a draft.
 */
export async function publishDue(tenantId, now = new Date()) {
  const ctx = { tenantId, userId: null, userName: 'Scheduled publishing', ip: null };
  const due = await CompanyEvent.find({ tenantId, status: 'scheduled', publishAt: { $lte: now } }).select('_id').limit(50).lean();
  let published = 0;
  let notified = 0;
  for (const d of due) {
    const ev = await CompanyEvent.findOneAndUpdate(
      { tenantId, _id: d._id, status: 'scheduled', publishAt: { $lte: now }, startsAt: { $gt: now } },
      { $set: { status: 'published', publishedAt: now, remindersFrom: now, publishAt: null } },
      { returnDocument: 'after' },
    );
    if (!ev) {
      const missed = await CompanyEvent.findOneAndUpdate({ tenantId, _id: d._id, status: 'scheduled', startsAt: { $lte: now } }, { $set: { status: 'draft', publishAt: null } }, { returnDocument: 'after' });
      if (missed) await audit(ctx, 'hrms.event.unschedule', { entity: 'CompanyEvent', entityId: missed._id, summary: `The scheduled event ${quoted(missed)} started before its invitations could go out: back to a draft` });
      continue;
    }
    await audit(ctx, 'hrms.event.publish', { entity: 'CompanyEvent', entityId: ev._id, summary: `Sent the scheduled invitations to ${quoted(ev)} (${fmtWhen(ev.startsAt)}) to ${audienceText(ev.audience)}` });
    const told = await invite(ctx, ev);
    published += 1;
    notified += told.notified;
    emitToTenant(tenantId, 'changed', { entity: 'hrms' });
  }
  return { published, notified };
}

/**
 * Sends the reminders that are due: for each published event that has not started, the reminder whose time
 * has come (claimed on the reminder itself, so two servers send it once). When several are due together (the
 * server was off) only the nearest is sent and the others are marked skipped; a reminder whose time was past
 * when the invitations went out (or the event was moved) is skipped too. Told: invitees who have not said
 * they are not coming.
 */
export async function sendReminders(tenantId, now = new Date()) {
  const ctx = { tenantId, userId: null, userName: 'Event reminders', ip: null };
  const events = await CompanyEvent.find({
    tenantId, status: 'published', startsAt: { $gt: now },
    reminders: { $elemMatch: { sentAt: null, skipped: { $ne: true }, at: { $lte: now } } },
  }).limit(50);
  let sent = 0;
  let notified = 0;
  const claim = (ev, r, $set) => CompanyEvent.updateOne({ tenantId, _id: ev._id, reminders: { $elemMatch: { _id: r._id, sentAt: null, skipped: { $ne: true } } } }, { $set });
  for (const ev of events) {
    const due = ev.reminders.filter((r) => !r.sentAt && !r.skipped && r.at <= now);
    const from = ev.remindersFrom || ev.publishedAt || new Date(0);
    const fresh = due.filter((r) => r.at > from).sort((a, b) => a.minutes - b.minutes);
    for (const r of due.filter((x) => x.at <= from || x !== fresh[0])) await claim(ev, r, { 'reminders.$.skipped': true });
    const next = fresh[0];
    if (!next) continue;
    const won = await claim(ev, next, { 'reminders.$.sentAt': now });
    if (!won.modifiedCount) continue;
    const left = Math.max(1, Math.round((ev.startsAt.getTime() - now.getTime()) / 60_000));
    const when = left >= 1440 ? `in ${Math.round(left / 1440)} day${Math.round(left / 1440) === 1 ? '' : 's'}` : left >= 60 ? `in ${Math.round(left / 60)} hour${Math.round(left / 60) === 1 ? '' : 's'}` : `in ${left} minute${left === 1 ? '' : 's'}`;
    const n = await tellMany(tenantId, await stillInvited(ctx, ev), {
      type: 'hrms.event.reminder', title: `Reminder: ${ev.name} ${when}`, body: whereWhen(ev), link: `/hrms/events?event=${ev._id}`,
    });
    sent += 1;
    notified += n;
  }
  return { sent, notified };
}

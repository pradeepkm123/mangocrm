import { User, FileObject } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { audit, diff } from '../../services/audit.service.js';
import { assertFiles, linkFiles, NEWS_PREFIX } from '../../services/files.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { today, ymdIST, changed, sid, digest, peopleNamed, filesById } from './common.js';
import { parsePaging, pageMeta, escapeRegex } from '../../utils/query.js';
import { Announcement, AnnouncementReceipt, AnnouncementComment } from './models.js';
import { CATEGORIES, PRIORITIES, PRIORITY_LABEL, LIMITS, NEWS_MIME, categoryLabel } from './catalog.js';
import { normaliseAudience, recipientsFilter, recipientIds, addressedTo, describeAudience, audienceKey, tellMany, snippet } from './audience.js';

/**
 * Company announcements (docs/HRMS_PLAN.md H1). Two sides:
 * - HR and the Super Admin (hrms.manage): write, edit, schedule, pin, archive, see who read and who
 *   acknowledged, remind the ones who have not, moderate comments.
 * - Every employee (hrms.self): read what is published and addressed to them, acknowledge, comment.
 */

/** What a post is: its stored status, except a published post past its last day, which is `expired`. */
export const stateOf = (a, t = today()) => (a.status === 'published' && a.expiresOn && a.expiresOn < t ? 'expired' : a.status);
/** A post that is not past its last day (a missing last day never ends). */
const notExpired = (t) => ({ $or: [{ expiresOn: null }, { expiresOn: { $gte: t } }] });
export const STATES = ['draft', 'scheduled', 'published', 'expired', 'archived'];
const STATE_CONDITIONS = {
  draft: () => [{ status: 'draft' }],
  scheduled: () => [{ status: 'scheduled' }],
  archived: () => [{ status: 'archived' }],
  published: (t) => [{ status: 'published' }, notExpired(t)],
  expired: (t) => [{ status: 'published', expiresOn: { $lt: t } }],
};

const find = async (ctx, id) => {
  const post = await Announcement.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!post) throw ApiError.notFound('Announcement not found');
  return post;
};

const searchCond = (q) => {
  const rx = { $regex: escapeRegex(q), $options: 'i' };
  return { $or: [{ title: rx }, { body: rx }] };
};

// ---------- Shaping ----------

async function commentCounts(tenantId, ids) {
  if (!ids.length) return new Map();
  const rows = await AnnouncementComment.aggregate([
    { $match: { tenantId, deletedAt: null, announcementId: { $in: ids } } },
    { $group: { _id: '$announcementId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.n]));
}

/**
 * How many people a post is for, how many opened it and how many acknowledged it: of the people it is for
 * now (a person who left, or lost hrms.self, does not count). One look-up per distinct audience.
 */
export async function trackingFor(tenantId, posts) {
  const out = new Map();
  if (!posts.length) return out;
  const receipts = await AnnouncementReceipt.find({ tenantId, announcementId: { $in: posts.map((p) => p._id) } }).select('announcementId userId viewedAt acknowledgedAt').lean();
  const byPost = new Map();
  for (const r of receipts) {
    const k = String(r.announcementId);
    if (!byPost.has(k)) byPost.set(k, []);
    byPost.get(k).push(r);
  }
  const audiences = new Map();
  for (const p of posts) {
    const key = audienceKey(p.audience);
    if (!audiences.has(key)) audiences.set(key, new Set(await recipientIds(tenantId, p.audience)));
    const who = audiences.get(key);
    let viewed = 0;
    let acknowledged = 0;
    for (const r of byPost.get(sid(p)) || []) {
      if (!who.has(String(r.userId))) continue;
      if (r.viewedAt) viewed += 1;
      if (r.acknowledgedAt) acknowledged += 1;
    }
    out.set(sid(p), { audience: who.size, viewed, acknowledged });
  }
  return out;
}

/** The posts as HR sees them: everything, with who they are for and how far they have been read. */
async function shapeForManager(ctx, posts) {
  if (!posts.length) return [];
  const t = today();
  const [files, people, track, comments, describe] = await Promise.all([
    filesById(ctx.tenantId, posts.flatMap((p) => p.fileIds || [])),
    peopleNamed(ctx.tenantId, posts.flatMap((p) => [p.createdBy, p.updatedBy])),
    trackingFor(ctx.tenantId, posts),
    commentCounts(ctx.tenantId, posts.map((p) => p._id)),
    describeAudience(ctx.tenantId, posts.map((p) => p.audience)),
  ]);
  return posts.map((p) => ({
    id: sid(p), title: p.title, body: p.body, category: p.category, categoryLabel: categoryLabel(p.category), priority: p.priority,
    status: p.status, state: stateOf(p, t), audience: describe(p.audience),
    attachments: (p.fileIds || []).map((f) => files.get(String(f))).filter(Boolean),
    pinned: p.pinned, expiresOn: p.expiresOn || null, commentsEnabled: p.commentsEnabled, ackRequired: p.ackRequired,
    publishAt: p.publishAt, publishedAt: p.publishedAt, editedAt: p.editedAt, archivedAt: p.archivedAt, remindedAt: p.remindedAt,
    author: people.get(String(p.createdBy)) || null, updatedBy: people.get(String(p.updatedBy)) || null,
    createdAt: p.createdAt, updatedAt: p.updatedAt,
    stats: { ...(track.get(sid(p)) || { audience: 0, viewed: 0, acknowledged: 0 }), comments: comments.get(sid(p)) || 0 },
  }));
}

/** A post as an employee sees it: what it says and their own part in it; nothing about who else it is for or who read it. */
async function shapeForEmployee(ctx, posts, { full = false } = {}) {
  if (!posts.length) return [];
  const [files, people, comments, mine] = await Promise.all([
    filesById(ctx.tenantId, posts.flatMap((p) => p.fileIds || [])),
    peopleNamed(ctx.tenantId, posts.map((p) => p.createdBy)),
    commentCounts(ctx.tenantId, posts.map((p) => p._id)),
    AnnouncementReceipt.find({ tenantId: ctx.tenantId, userId: ctx.userId, announcementId: { $in: posts.map((p) => p._id) } }).select('announcementId viewedAt acknowledgedAt').lean(),
  ]);
  const receipt = new Map(mine.map((r) => [String(r.announcementId), r]));
  return posts.map((p) => {
    const r = receipt.get(sid(p));
    const author = people.get(String(p.createdBy));
    return {
      id: sid(p), title: p.title, snippet: snippet(p.body, 240), ...(full ? { body: p.body } : {}),
      category: p.category, categoryLabel: categoryLabel(p.category), priority: p.priority, pinned: p.pinned,
      publishedAt: p.publishedAt, expiresOn: p.expiresOn || null, edited: Boolean(p.editedAt),
      author: author ? { name: author.name, title: author.title } : null,
      attachments: (p.fileIds || []).map((f) => files.get(String(f))).filter(Boolean),
      commentsEnabled: p.commentsEnabled, commentCount: p.commentsEnabled ? comments.get(sid(p)) || 0 : 0,
      ackRequired: p.ackRequired, viewed: Boolean(r?.viewedAt), acknowledged: Boolean(r?.acknowledgedAt), acknowledgedAt: r?.acknowledgedAt || null,
    };
  });
}

// ---------- HR: reading ----------

export async function counts(tenantId, t = today()) {
  const entries = await Promise.all(STATES.map(async (s) => [s, await Announcement.countDocuments({ tenantId, $and: STATE_CONDITIONS[s](t) })]));
  return Object.fromEntries(entries);
}

export async function list(ctx, { state, category, q, page, limit }) {
  const t = today();
  const and = [...(state ? STATE_CONDITIONS[state](t) : []), ...(category ? [{ category }] : []), ...(q ? [searchCond(q)] : [])];
  const filter = { tenantId: ctx.tenantId, ...(and.length ? { $and: and } : {}) };
  const paging = parsePaging({ page, limit });
  const [items, total, byState] = await Promise.all([
    Announcement.find(filter).sort({ pinned: -1, createdAt: -1 }).skip(paging.skip).limit(paging.limit),
    Announcement.countDocuments(filter),
    counts(ctx.tenantId, t),
  ]);
  return { data: { items: await shapeForManager(ctx, items), counts: byState, categories: CATEGORIES, priorities: PRIORITIES, today: t }, meta: pageMeta(total, paging) };
}

export async function get(ctx, id) {
  return (await shapeForManager(ctx, [await find(ctx, id)]))[0];
}

/** Who has opened and who has acknowledged one post: everyone it is for, one page of them, with their times. */
export async function tracking(ctx, id, { state, q, page, limit }) {
  const post = await find(ctx, id);
  const base = await recipientsFilter(ctx.tenantId, post.audience);
  const receipts = await AnnouncementReceipt.find({ tenantId: ctx.tenantId, announcementId: post._id }).select('userId viewedAt acknowledgedAt').lean();
  const received = new Map(receipts.map((r) => [String(r.userId), r]));
  const idsWhere = (test) => receipts.filter(test).map((r) => r.userId);
  const extra = [];
  if (state === 'viewed') extra.push({ _id: { $in: idsWhere((r) => r.viewedAt) } });
  if (state === 'not_viewed') extra.push({ _id: { $nin: idsWhere((r) => r.viewedAt) } });
  if (state === 'acknowledged') extra.push({ _id: { $in: idsWhere((r) => r.acknowledgedAt) } });
  if (state === 'not_acknowledged') extra.push({ _id: { $nin: idsWhere((r) => r.acknowledgedAt) } });
  if (q) extra.push({ name: { $regex: escapeRegex(q), $options: 'i' } });
  const filter = { ...base, $and: [...base.$and, ...extra] };
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  const [users, total, summary] = await Promise.all([
    User.find(filter).sort({ name: 1 }).skip(paging.skip).limit(paging.limit).select('name title').lean(),
    User.countDocuments(filter),
    trackingFor(ctx.tenantId, [post]),
  ]);
  return {
    data: {
      post: { id: sid(post), title: post.title, ackRequired: post.ackRequired, state: stateOf(post) },
      summary: summary.get(sid(post)),
      items: users.map((u) => {
        const r = received.get(String(u._id));
        return { id: String(u._id), name: u.name, title: u.title || null, viewedAt: r?.viewedAt || null, acknowledgedAt: r?.acknowledgedAt || null };
      }),
    },
    meta: pageMeta(total, paging),
  };
}

// ---------- HR: writing ----------

/** Files for a post: the caller's own uploads of purpose news.*, pictures, videos or PDFs, not on another record. */
async function checkFiles(ctx, ids, current = []) {
  const wanted = [...new Set((ids || []).map(String))];
  if (wanted.length > LIMITS.files) throw ApiError.badRequest(`Attach up to ${LIMITS.files} files`);
  const had = new Set(current.map(String));
  const fresh = wanted.filter((id) => !had.has(id));
  const loaded = await assertFiles(ctx, fresh, { purpose: NEWS_PREFIX });
  for (const f of loaded) {
    if (!NEWS_MIME.test(f.mime)) throw ApiError.badRequest(`${f.name} is not a picture, a video or a PDF`);
    if (f.ref?.id) throw ApiError.badRequest(`${f.name} is already attached to something else: upload it again`);
  }
  return { ids: wanted, fresh };
}

/** Files taken off a post stop opening (their links die with them). */
const dropFiles = (ctx, ids, postId) => (ids.length
  ? FileObject.updateMany({ tenantId: ctx.tenantId, _id: { $in: ids }, 'ref.id': postId, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: ctx.userId } })
  : null);

function checkExpiry(expiresOn, from, what = 'today') {
  if (expiresOn && expiresOn < from) throw ApiError.badRequest(`The last day to show it cannot be before ${what}`);
}

function checkSchedule(at, now = new Date()) {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw ApiError.badRequest('Choose the time to publish');
  if (at.getTime() <= now.getTime()) throw ApiError.badRequest('Choose a time in the future to publish at, or publish it now');
  if (at.getTime() > now.getTime() + LIMITS.scheduleDays * 864e5) throw ApiError.badRequest('Choose a time within the next year');
}

const audienceText = (a) => (a.mode === 'all' ? 'every employee' : a.mode === 'branches' ? `${a.branchIds.length} branch${a.branchIds.length === 1 ? '' : 'es'}` : `${a.userIds.length} ${a.userIds.length === 1 ? 'person' : 'people'}`);
const quoted = (p) => `“${p.title}”`;

/**
 * Tells the audience of a post that has just gone out: one notification each (type hrms.announcement), the
 * title leading with Important or Urgent when it is, and the priority carried on the notification. Not the
 * person who published it. Returns how many people it is for and how many were told. In-app (and push, where a
 * person has it on); nothing is emailed.
 */
export async function announce(ctx, post, { ids } = {}) {
  const who = ids || await recipientIds(ctx.tenantId, post.audience);
  const skip = String(ctx.userId || post.createdBy || '');
  const marked = post.priority !== 'normal';
  const notified = await tellMany(ctx.tenantId, who.filter((id) => id !== skip), {
    type: 'hrms.announcement',
    title: marked ? `${PRIORITY_LABEL[post.priority]}: ${post.title}` : post.title,
    body: snippet(post.body, 140),
    link: `/hrms/updates?post=${post._id}`,
    ...(marked ? { priority: post.priority } : {}),
  });
  return { audience: who.length, notified };
}

export async function create(ctx, input) {
  const now = new Date();
  const audience = await normaliseAudience(ctx, input.audience);
  const { ids: fileIds } = await checkFiles(ctx, input.fileIds);
  const publish = input.publish || 'draft';
  let publishAt = null;
  if (publish === 'later') {
    publishAt = input.publishAt;
    checkSchedule(publishAt, now);
  } else if (input.publishAt) {
    throw ApiError.badRequest('A time to publish at goes with “publish later”');
  }
  const expiresOn = input.expiresOn || null;
  checkExpiry(expiresOn, publish === 'later' ? ymdIST(publishAt) : today(), publish === 'later' ? 'the day it is published' : 'today');
  if (publish === 'now' && !(await recipientIds(ctx.tenantId, audience)).length) throw ApiError.badRequest('Nobody is in this audience yet: choose a branch with staff, or choose people');
  const post = await Announcement.create({
    title: input.title, body: input.body, category: input.category, priority: input.priority || 'normal', audience, fileIds,
    status: publish === 'now' ? 'published' : publish === 'later' ? 'scheduled' : 'draft',
    publishAt, publishedAt: publish === 'now' ? now : null,
    pinned: Boolean(input.pinned), expiresOn, commentsEnabled: input.commentsEnabled ?? true, ackRequired: Boolean(input.ackRequired),
    tenantId: ctx.tenantId, createdBy: ctx.userId, updatedBy: ctx.userId,
  });
  await linkFiles(ctx, fileIds, { kind: 'Announcement', id: post._id });
  const verb = { now: 'Published', later: 'Scheduled', draft: 'Saved a draft of' }[publish];
  await audit(ctx, 'hrms.announcement.create', {
    entity: 'Announcement', entityId: post._id,
    summary: `${verb} the announcement ${quoted(post)} (${categoryLabel(post.category)}, ${post.priority}) for ${audienceText(audience)}${publish === 'later' ? ` at ${publishAt.toISOString()}` : ''}`,
  });
  const told = publish === 'now' ? await announce(ctx, post) : null;
  changed(ctx);
  return { ...(await get(ctx, post._id)), ...(told ? { told } : {}) };
}

const TRACKED = ['title', 'category', 'priority', 'pinned', 'expiresOn', 'commentsEnabled', 'ackRequired'];
/** What the audit trail compares: each long or list-like part carries a fingerprint, so a rewording of the same length or one branch swapped for another is a change. */
const snapshot = (p) => ({
  ...Object.fromEntries(TRACKED.map((k) => [k, p[k]])),
  audience: `${audienceText(p.audience)} (${digest(audienceKey(p.audience))})`,
  body: `${p.body.length} characters (${digest(p.body)})`,
  files: `${(p.fileIds || []).length} (${digest((p.fileIds || []).map(String).sort().join(','))})`,
});

/** Changes the fields sent (the rest stay). Archived posts are restored first. A widened audience tells the people added. */
export async function update(ctx, id, input) {
  const post = await find(ctx, id);
  if (post.status === 'archived') throw ApiError.conflict('This announcement is archived: restore it to change it');
  const before = snapshot(post);
  const live = post.status === 'published';
  let addressed = null;
  if (input.audience) {
    const audience = await normaliseAudience(ctx, input.audience);
    const changedAudience = audienceKey(audience) !== audienceKey(post.audience);
    if (changedAudience && live) addressed = new Set(await recipientIds(ctx.tenantId, post.audience));
    if (changedAudience) post.audience = audience;
  }
  if (input.fileIds) {
    const { ids, fresh } = await checkFiles(ctx, input.fileIds, post.fileIds);
    const removed = (post.fileIds || []).map(String).filter((f) => !ids.includes(f));
    post.fileIds = ids;
    post.$locals.fresh = fresh;
    post.$locals.removed = removed;
  }
  for (const k of ['title', 'body', 'category', 'priority', 'pinned', 'commentsEnabled', 'ackRequired']) if (input[k] !== undefined) post[k] = input[k];
  if (input.expiresOn !== undefined) {
    const expiresOn = input.expiresOn || null;
    if (expiresOn !== post.expiresOn) checkExpiry(expiresOn, today());
    post.expiresOn = expiresOn;
  }
  if (post.status === 'scheduled' && post.expiresOn && post.publishAt) checkExpiry(post.expiresOn, ymdIST(post.publishAt), 'the day it is published');
  post.updatedBy = ctx.userId;
  if (live) post.editedAt = new Date();
  await post.save();
  if (post.$locals.fresh?.length) await linkFiles(ctx, post.$locals.fresh, { kind: 'Announcement', id: post._id });
  if (post.$locals.removed?.length) await dropFiles(ctx, post.$locals.removed, post._id);
  const changes = diff(before, snapshot(post), [...TRACKED, 'audience', 'body', 'files']);
  const onlyPin = changes && Object.keys(changes).length === 1 && changes.pinned;
  if (changes) {
    await audit(ctx, onlyPin ? (post.pinned ? 'hrms.announcement.pin' : 'hrms.announcement.unpin') : 'hrms.announcement.update', {
      entity: 'Announcement', entityId: post._id, summary: `${onlyPin ? (post.pinned ? 'Pinned' : 'Unpinned') : 'Changed'} the announcement ${quoted(post)}`, changes,
    });
  }
  let told = null;
  if (addressed && live) {
    const now = await recipientIds(ctx.tenantId, post.audience);
    told = await announce(ctx, post, { ids: now.filter((x) => !addressed.has(x)) });
  }
  changed(ctx);
  return { ...(await get(ctx, post._id)), ...(told ? { told } : {}) };
}

/** Publishes a draft or a scheduled post now, or (with `at`) schedules it. Two people pressing it at once publish it once. */
export async function publish(ctx, id, { at } = {}) {
  const post = await find(ctx, id);
  if (!['draft', 'scheduled'].includes(post.status)) throw ApiError.conflict(post.status === 'published' ? 'This announcement is already published' : 'This announcement is archived: restore it first');
  const now = new Date();
  if (at) checkSchedule(at, now);
  checkExpiry(post.expiresOn, at ? ymdIST(at) : today(), at ? 'the day it is published' : 'today');
  if (at) {
    // One atomic update on the status it was read in: a post the job has published in the meantime is not put back to scheduled (it would go out twice).
    const scheduled = await Announcement.findOneAndUpdate(
      { tenantId: ctx.tenantId, _id: post._id, status: { $in: ['draft', 'scheduled'] } },
      { $set: { status: 'scheduled', publishAt: at, updatedBy: ctx.userId } },
      { returnDocument: 'after' },
    );
    if (!scheduled) throw ApiError.conflict('This announcement was just published by someone else');
    await audit(ctx, 'hrms.announcement.schedule', { entity: 'Announcement', entityId: post._id, summary: `Scheduled the announcement ${quoted(post)} for ${at.toISOString()}` });
    changed(ctx);
    return get(ctx, post._id);
  }
  if (!(await recipientIds(ctx.tenantId, post.audience)).length) throw ApiError.badRequest('Nobody is in this audience yet: choose a branch with staff, or choose people');
  const claimed = await Announcement.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: post._id, status: { $in: ['draft', 'scheduled'] } },
    { $set: { status: 'published', publishedAt: now, publishAt: null, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!claimed) throw ApiError.conflict('This announcement was just published by someone else');
  await audit(ctx, 'hrms.announcement.publish', { entity: 'Announcement', entityId: claimed._id, summary: `Published the announcement ${quoted(claimed)} for ${audienceText(claimed.audience)}` });
  const told = await announce(ctx, claimed);
  changed(ctx);
  return { ...(await get(ctx, claimed._id)), told };
}

/** A scheduled post goes back to a draft. */
export async function unschedule(ctx, id) {
  const post = await Announcement.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: assertId(id), status: 'scheduled' },
    { $set: { status: 'draft', publishAt: null, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!post) {
    await find(ctx, id);
    throw ApiError.conflict('Only a scheduled announcement can be taken back to a draft');
  }
  await audit(ctx, 'hrms.announcement.unschedule', { entity: 'Announcement', entityId: post._id, summary: `Took the scheduled announcement ${quoted(post)} back to a draft` });
  changed(ctx);
  return get(ctx, post._id);
}

/** Takes a post out of the feed. Kept for good (who read it, who acknowledged it); restore brings it back. */
export async function archive(ctx, id) {
  const now = new Date();
  const post = await Announcement.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: assertId(id), status: { $ne: 'archived' } },
    { $set: { status: 'archived', archivedAt: now, archivedBy: ctx.userId, updatedBy: ctx.userId } },
    { returnDocument: 'after' },
  );
  if (!post) {
    await find(ctx, id);
    throw ApiError.conflict('This announcement is already archived');
  }
  await audit(ctx, 'hrms.announcement.archive', { entity: 'Announcement', entityId: post._id, summary: `Archived the announcement ${quoted(post)}` });
  changed(ctx);
  return get(ctx, post._id);
}

/** An archived post comes back as it was: published if it had been published, else a draft (no one is told again). */
export async function restore(ctx, id) {
  const post = await find(ctx, id);
  if (post.status !== 'archived') throw ApiError.conflict('This announcement is not archived');
  post.status = post.publishedAt ? 'published' : 'draft';
  post.publishAt = null;
  post.archivedAt = null;
  post.archivedBy = undefined;
  post.updatedBy = ctx.userId;
  await post.save();
  await audit(ctx, 'hrms.announcement.restore', { entity: 'Announcement', entityId: post._id, summary: `Restored the announcement ${quoted(post)} as ${post.status === 'published' ? 'published' : 'a draft'}` });
  changed(ctx);
  return get(ctx, post._id);
}

/** Only a draft is deleted (nobody has read it); a published post is archived instead. */
export async function remove(ctx, id) {
  const post = await find(ctx, id);
  if (post.status !== 'draft') throw ApiError.conflict('Only a draft is deleted: archive a post that was published or scheduled');
  post.deletedAt = new Date();
  post.deletedBy = ctx.userId;
  await post.save();
  await dropFiles(ctx, (post.fileIds || []).map(String), post._id);
  await audit(ctx, 'hrms.announcement.delete', { entity: 'Announcement', entityId: post._id, summary: `Deleted the draft ${quoted(post)}` });
  changed(ctx);
}

/**
 * "Remind them": a notification to everyone the post is for who has not acknowledged it yet. Only for a live
 * post that asks for acknowledgement; once an hour at most (claimed on the post, so a double click or two
 * servers send it once). Reaches the app (and push where a person has it on); nothing is emailed.
 */
export async function remind(ctx, id) {
  const post = await find(ctx, id);
  if (stateOf(post) !== 'published') throw ApiError.badRequest('Only a live announcement can be followed up');
  if (!post.ackRequired) throw ApiError.badRequest('This announcement does not ask for acknowledgement');
  const base = await recipientsFilter(ctx.tenantId, post.audience);
  const done = (await AnnouncementReceipt.find({ tenantId: ctx.tenantId, announcementId: post._id, acknowledgedAt: { $ne: null } }).select('userId').lean()).map((r) => r.userId);
  const pending = (await User.find({ ...base, $and: [...base.$and, { _id: { $nin: done } }] }).select('_id').lean()).map((u) => String(u._id));
  if (!pending.length) throw ApiError.badRequest('Everyone has acknowledged it');
  const now = new Date();
  const claimed = await Announcement.findOneAndUpdate(
    { tenantId: ctx.tenantId, _id: post._id, $or: [{ remindedAt: null }, { remindedAt: { $lt: new Date(now.getTime() - LIMITS.remindEveryMs) } }] },
    { $set: { remindedAt: now } },
    { returnDocument: 'before' },
  );
  if (!claimed) {
    const last = (await Announcement.findOne({ tenantId: ctx.tenantId, _id: post._id }).select('remindedAt'))?.remindedAt || now;
    const next = new Date(last.getTime() + LIMITS.remindEveryMs);
    throw new ApiError(429, 'TOO_SOON', 'They were reminded less than an hour ago. Try again later.', { nextAt: next.toISOString() });
  }
  const notified = await tellMany(ctx.tenantId, pending.filter((x) => x !== String(ctx.userId)), {
    type: 'hrms.announcement.reminder',
    title: `Please acknowledge: ${post.title}`,
    body: 'HR is waiting for your acknowledgement of this announcement.',
    link: `/hrms/updates?post=${post._id}`,
    ...(post.priority !== 'normal' ? { priority: post.priority } : {}),
  });
  if (!notified) await Announcement.updateOne({ tenantId: ctx.tenantId, _id: post._id, remindedAt: now }, { $set: { remindedAt: claimed.remindedAt || null } });
  await audit(ctx, 'hrms.announcement.remind', { entity: 'Announcement', entityId: post._id, summary: `Reminded ${notified} of ${pending.length} people to acknowledge ${quoted(post)}`, changes: { pending: pending.length, notified } });
  return {
    pending: pending.length, notified, remindedAt: now, nextAt: new Date(now.getTime() + LIMITS.remindEveryMs),
    channels: { app: notified },
    note: notified ? 'Sent to their notifications in the app (and as a push alert on devices that have it on). Nothing is emailed.' : 'No notification could be sent.',
  };
}

// ---------- Comments ----------

const commentShape = (c, people, ctx) => ({
  id: sid(c), text: c.text, createdAt: c.createdAt,
  author: people.get(String(c.userId)) ? { id: String(c.userId), name: people.get(String(c.userId)).name, title: people.get(String(c.userId)).title } : { id: String(c.userId), name: 'Former employee', title: null },
  mine: String(c.userId) === String(ctx.userId),
});

async function commentsOf(ctx, post, { page, limit }) {
  const filter = { tenantId: ctx.tenantId, announcementId: post._id };
  const paging = parsePaging({ page, limit }, { defaultLimit: 50 });
  const [rows, total] = await Promise.all([
    AnnouncementComment.find(filter).sort({ createdAt: 1 }).skip(paging.skip).limit(paging.limit),
    AnnouncementComment.countDocuments(filter),
  ]);
  const people = await peopleNamed(ctx.tenantId, rows.map((c) => c.userId));
  return { data: { enabled: post.commentsEnabled, items: rows.map((c) => commentShape(c, people, ctx)) }, meta: pageMeta(total, paging) };
}

/** HR reads the comments of any post. */
export async function managerComments(ctx, id, q) {
  return commentsOf(ctx, await find(ctx, id), q);
}

/** HR removes any comment (kept, marked deleted). */
export async function removeAnyComment(ctx, id, commentId) {
  const post = await find(ctx, id);
  const c = await AnnouncementComment.findOne({ tenantId: ctx.tenantId, announcementId: post._id, _id: assertId(commentId) });
  if (!c) throw ApiError.notFound('Comment not found');
  c.deletedAt = new Date();
  c.deletedBy = ctx.userId;
  await c.save();
  await audit(ctx, 'hrms.announcement.comment.delete', { entity: 'Announcement', entityId: post._id, summary: `Removed a comment on ${quoted(post)}` });
  changed(ctx);
}

// ---------- Employees ----------

export const feedBase = (ctx, t) => ({ tenantId: ctx.tenantId, status: 'published', $and: [notExpired(t), addressedTo(ctx)] });

/** A post the caller may read: published, not past its last day, addressed to them. Anything else is not found (a draft, an archived or another audience's post is not revealed). */
async function readable(ctx, id) {
  const post = await Announcement.findOne({ ...feedBase(ctx, today()), _id: assertId(id) });
  if (!post) throw ApiError.notFound('Announcement not found');
  return post;
}

/** The company updates addressed to the caller: pinned first, then newest. `only`: unread, or ack (waiting for their acknowledgement). */
export async function feed(ctx, { category, q, only, page, limit }) {
  const t = today();
  const base = feedBase(ctx, t);
  // What this person has opened and acknowledged, as the posts' ids (their own receipts only). The unread and waiting-for-acknowledgement
  // counts and filters are COUNTED from those, never from a capped list of every addressed post, so no number of posts makes them wrong.
  const [viewedIds, ackedIds] = await Promise.all([
    AnnouncementReceipt.distinct('announcementId', { tenantId: ctx.tenantId, userId: ctx.userId, viewedAt: { $ne: null } }),
    AnnouncementReceipt.distinct('announcementId', { tenantId: ctx.tenantId, userId: ctx.userId, acknowledgedAt: { $ne: null } }),
  ]);
  const unreadCond = { _id: { $nin: viewedIds } };
  const needsAckCond = { ackRequired: true, _id: { $nin: ackedIds } };
  const [unreadCount, needsAckCount] = await Promise.all([
    Announcement.countDocuments({ ...base, ...unreadCond }),
    Announcement.countDocuments({ ...base, ...needsAckCond }),
  ]);
  const and = [...base.$and];
  if (category) and.push({ category });
  if (q) and.push(searchCond(q));
  if (only === 'unread') and.push(unreadCond);
  if (only === 'ack') and.push(needsAckCond);
  const filter = { ...base, $and: and };
  const paging = parsePaging({ page, limit });
  const [items, total] = await Promise.all([
    Announcement.find(filter).sort({ pinned: -1, publishedAt: -1 }).skip(paging.skip).limit(paging.limit),
    Announcement.countDocuments(filter),
  ]);
  return {
    data: { items: await shapeForEmployee(ctx, items), counts: { unread: unreadCount, needsAck: needsAckCount }, categories: CATEGORIES },
    meta: pageMeta(total, paging),
  };
}

/** Records that the caller has opened a post (the first time only). Two requests at once make one row. */
async function ensureReceipt(ctx, postId) {
  const key = { tenantId: ctx.tenantId, announcementId: postId, userId: ctx.userId };
  try {
    await AnnouncementReceipt.updateOne(key, { $setOnInsert: { viewedAt: new Date() } }, { upsert: true });
  } catch (err) {
    if (err?.code !== 11000) throw err; // the other request made the row first
  }
  return key;
}

/** One update in full. Opening it is what counts as having read it. */
export async function open(ctx, id) {
  const post = await readable(ctx, id);
  await ensureReceipt(ctx, post._id);
  return (await shapeForEmployee(ctx, [post], { full: true }))[0];
}

/** The caller acknowledges a post that asks for it: once (a second press changes nothing). */
export async function acknowledge(ctx, id) {
  const post = await readable(ctx, id);
  if (!post.ackRequired) throw ApiError.badRequest('This announcement does not ask for acknowledgement');
  const key = await ensureReceipt(ctx, post._id);
  const first = await AnnouncementReceipt.updateOne({ ...key, acknowledgedAt: null }, { $set: { acknowledgedAt: new Date() } });
  if (first.modifiedCount) {
    await audit(ctx, 'hrms.announcement.acknowledge', { entity: 'Announcement', entityId: post._id, summary: `${ctx.userName} acknowledged ${quoted(post)}` });
    changed(ctx);
  }
  return (await shapeForEmployee(ctx, [post], { full: true }))[0];
}

export async function comments(ctx, id, q) {
  const post = await readable(ctx, id);
  // Comments switched off are hidden from employees (HR still reads them): what was said stays out of sight, as the feed's count says.
  if (!post.commentsEnabled) return { data: { enabled: false, items: [] }, meta: pageMeta(0, parsePaging(q, { defaultLimit: 50 })) };
  return commentsOf(ctx, post, q);
}

export async function addComment(ctx, id, text) {
  const post = await readable(ctx, id);
  if (!post.commentsEnabled) throw ApiError.forbidden('Comments are switched off for this announcement');
  const mine = await AnnouncementComment.countDocuments({ tenantId: ctx.tenantId, announcementId: post._id, userId: ctx.userId });
  if (mine >= LIMITS.commentsPerPerson) throw new ApiError(429, 'TOO_MANY_COMMENTS', `You have already written ${LIMITS.commentsPerPerson} comments on this announcement. Remove one to write another.`);
  const c = await AnnouncementComment.create({ tenantId: ctx.tenantId, announcementId: post._id, userId: ctx.userId, text });
  await audit(ctx, 'hrms.announcement.comment', { entity: 'Announcement', entityId: post._id, summary: `${ctx.userName} commented on ${quoted(post)}` });
  changed(ctx);
  const people = await peopleNamed(ctx.tenantId, [ctx.userId]);
  return commentShape(c, people, ctx);
}

/** The writer removes their own comment. Someone else's comment is not found (HR removes those from the manage side). */
export async function removeOwnComment(ctx, id, commentId) {
  const post = await readable(ctx, id);
  const c = await AnnouncementComment.findOne({ tenantId: ctx.tenantId, announcementId: post._id, _id: assertId(commentId), userId: ctx.userId });
  if (!c) throw ApiError.notFound('Comment not found');
  c.deletedAt = new Date();
  c.deletedBy = ctx.userId;
  await c.save();
  await audit(ctx, 'hrms.announcement.comment.delete', { entity: 'Announcement', entityId: post._id, summary: `${ctx.userName} removed their comment on ${quoted(post)}` });
  changed(ctx);
}

// ---------- The scheduled job ----------

/**
 * Publishes the scheduled posts whose time has come and tells their audiences. Each post is claimed
 * with one atomic update (still scheduled, time reached), so two servers, or a manual publish at the same
 * moment, send it once.
 */
export async function publishDue(tenantId, now = new Date()) {
  const due = await Announcement.find({ tenantId, status: 'scheduled', publishAt: { $lte: now } }).select('_id').limit(50).lean();
  let published = 0;
  let notified = 0;
  for (const d of due) {
    const post = await Announcement.findOneAndUpdate(
      { tenantId, _id: d._id, status: 'scheduled', publishAt: { $lte: now } },
      { $set: { status: 'published', publishedAt: now, publishAt: null } },
      { returnDocument: 'after' },
    );
    if (!post) continue;
    const ctx = { tenantId, userId: null, userName: 'Scheduled publishing', ip: null };
    // A post whose last day went by before the job got to it (the server was down) is published, but nobody is told of what they cannot open.
    const lapsed = stateOf(post, ymdIST(now)) === 'expired';
    await audit(ctx, 'hrms.announcement.publish', { entity: 'Announcement', entityId: post._id, summary: `Published the scheduled announcement ${quoted(post)} for ${audienceText(post.audience)}${lapsed ? ': its last day had already passed, so nobody was told' : ''}` });
    const told = lapsed ? { audience: 0, notified: 0 } : await announce(ctx, post);
    published += 1;
    notified += told.notified;
    emitToTenant(tenantId, 'changed', { entity: 'hrms' });
  }
  return { published, notified };
}

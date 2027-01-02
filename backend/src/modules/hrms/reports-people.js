import { User } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { today, ymdIST } from './common.js';
import { Announcement, AnnouncementReceipt } from './models.js';
import { CATEGORIES as POST_CATEGORIES, categoryLabel as postCategoryLabel } from './catalog.js';
import { recipientsFilter, audienceKey } from './audience.js';
import { getLettersSettings } from './documents-settings.js';
import { documentFacts } from './documents.js';
import { REQUIRABLE_TYPES, typeLabel } from './documents-catalog.js';
import { Grievance } from './grievance-models.js';
import { visibleFilter } from './grievance-access.js';
import { CATEGORIES as TICKET_CATEGORIES, STATUSES as TICKET_STATUSES, PRIORITIES, categoryLabel as ticketCategoryLabel, statusLabel as ticketStatusLabel } from './grievance-catalog.js';
import {
  effectiveBranch, momentRange, hoursBetween, average, countBy, readCapped, limited, peopleRows, personCells, slicePage, branchUserIds,
} from './reports-common.js';
import { REPORT_LIMITS } from './reports-catalog.js';

/**
 * The people-side reports (docs/HRMS_PLAN.md H7): employee documents, announcements, feedback and grievances. Each one
 * builds its scope from the phase's own rule before it counts anything, and each `run` answers
 * `{ rows, total, totals, notes }` where `rows` is the page asked for (`paging` is `{ skip, limit }`).
 */

const opt = (list, label = (x) => x) => list.map((k) => ({ key: k, label: label(k) }));
const F = {
  from: { key: 'from', type: 'date', label: 'From' },
  to: { key: 'to', type: 'date', label: 'To' },
  branch: { key: 'branchId', type: 'id', label: 'Branch' },
};
const pct = (n, of) => (of ? Math.round((n / of) * 100) : 0);

// =====================================================================================================
// Employee documents
// =====================================================================================================

export const employeeDocuments = {
  key: 'employee_documents',
  title: 'Employee documents',
  counts: 'Each active employee against the documents the company requires: how many the vault holds, which are missing, and how many papers have expired. Counted from the vault (approved or released papers count as available).',
  filters: [F.branch, { key: 'type', type: 'enum', label: 'Only this document type', options: opt(REQUIRABLE_TYPES, typeLabel) }, { key: 'state', type: 'enum', label: 'Show', options: [{ key: 'incomplete', label: 'Missing something' }, { key: 'complete', label: 'Complete' }] }],
  columns: () => [
    { key: 'employee', label: 'Employee' }, { key: 'employeeCode', label: 'Employee code' }, { key: 'title', label: 'Title' }, { key: 'department', label: 'Department' }, { key: 'branch', label: 'Branch' },
    { key: 'required', label: 'Required', type: 'number' }, { key: 'available', label: 'Available', type: 'number' }, { key: 'missing', label: 'Missing', type: 'number' },
    { key: 'missingTypes', label: 'Missing documents' }, { key: 'expired', label: 'Expired papers', type: 'number' }, { key: 'complete', label: 'Complete', type: 'bool' },
  ],
  async run(ctx, f, paging) {
    const settings = await getLettersSettings(ctx);
    const required = f.type ? [f.type] : settings.requiredTypes;
    const branchId = effectiveBranch(ctx, f);
    const people = await limited(User.find({ tenantId: ctx.tenantId, status: 'active', tradePartnerId: null, ...(branchId ? { branchId } : {}) }).select('_id').sort({ name: 1, _id: 1 }).limit(REPORT_LIMITS.readRows + 1)).lean();
    const truncated = people.length > REPORT_LIMITS.readRows;
    const ids = (truncated ? people.slice(0, REPORT_LIMITS.readRows) : people).map((p) => p._id);
    const facts = await documentFacts(ctx, ids);
    let all = ids.map((id) => {
      const fact = facts.get(String(id));
      const missing = required.filter((t) => !fact.present.has(t));
      return { id: String(id), missing, available: required.length - missing.length, expired: fact.expired };
    });
    const totals = {
      employees: all.length, complete: all.filter((r) => !r.missing.length).length, incomplete: all.filter((r) => r.missing.length).length,
      missingDocuments: all.reduce((n, r) => n + r.missing.length, 0), expiredPapers: all.reduce((n, r) => n + r.expired, 0),
      required: required.map((t) => ({ key: t, label: typeLabel(t) })),
      byMissingType: required.map((t) => ({ key: t, label: typeLabel(t), employees: all.filter((r) => r.missing.includes(t)).length })),
    };
    if (f.state === 'incomplete') all = all.filter((r) => r.missing.length);
    else if (f.state === 'complete') all = all.filter((r) => !r.missing.length);
    const slice = slicePage(all, paging);
    const names = await peopleRows(ctx, slice.map((r) => r.id));
    const rows = slice.map((r) => ({
      userId: r.id, ...personCells(names, r.id), required: required.length, available: r.available, missing: r.missing.length,
      missingTypes: r.missing.map(typeLabel).join('; '), expired: r.expired, complete: !r.missing.length,
    }));
    return { rows, total: all.length, totals, notes: truncated ? [`Only the first ${REPORT_LIMITS.readRows} employees were read. Narrow the report by branch.`] : [], truncated };
  },
};

// =====================================================================================================
// Announcements
// =====================================================================================================

const STATE_CONDITIONS = (t) => ({
  draft: { status: 'draft' },
  scheduled: { status: 'scheduled' },
  archived: { status: 'archived' },
  published: { status: 'published', $or: [{ expiresOn: null }, { expiresOn: { $gte: t } }] },
  expired: { status: 'published', expiresOn: { $lt: t } },
});
const POST_STATES = ['published', 'expired', 'archived', 'draft', 'scheduled'];
const stateOf = (p, t) => (p.status === 'published' && p.expiresOn && p.expiresOn < t ? 'expired' : p.status);

/**
 * How many people each post is for, how many opened it and how many acknowledged it: of the people it is for now (a person
 * who has left, or lost hrms.self, does not count), narrowed to one branch for a caller held to a branch. One look-up per
 * distinct audience, and one aggregate per audience over the receipts.
 */
async function trackingIn(ctx, posts, branchId) {
  const groups = new Map();
  for (const p of posts) {
    const k = audienceKey(p.audience);
    if (!groups.has(k)) groups.set(k, { audience: p.audience, posts: [] });
    groups.get(k).posts.push(p);
  }
  const out = new Map();
  for (const { audience, posts: group } of groups.values()) {
    const filter = await recipientsFilter(ctx.tenantId, audience);
    if (branchId) filter.branchId = branchId;
    // At most REPORT_LIMITS.audienceRows people of one audience are counted; one more is read, to know that there are more (the answer says so).
    const found = await limited(User.find(filter).select('_id').sort({ _id: 1 }).limit(REPORT_LIMITS.audienceRows + 1)).lean();
    const cut = found.length > REPORT_LIMITS.audienceRows;
    const ids = (cut ? found.slice(0, REPORT_LIMITS.audienceRows) : found).map((u) => u._id);
    const rows = ids.length
      ? await AnnouncementReceipt.aggregate([
        { $match: { tenantId: ctx.tenantId, announcementId: { $in: group.map((p) => p._id) }, userId: { $in: ids } } },
        { $group: { _id: '$announcementId', viewed: { $sum: { $cond: [{ $gt: ['$viewedAt', null] }, 1, 0] } }, acknowledged: { $sum: { $cond: [{ $gt: ['$acknowledgedAt', null] }, 1, 0] } } } },
      ]).option({ maxTimeMS: REPORT_LIMITS.maxTimeMs })
      : [];
    const by = new Map(rows.map((r) => [String(r._id), r]));
    for (const p of group) {
      const r = by.get(String(p._id));
      out.set(String(p._id), { audience: ids.length, viewed: r?.viewed || 0, acknowledged: r?.acknowledged || 0, truncated: cut });
    }
  }
  return out;
}

export const announcements = {
  key: 'announcements',
  title: 'Announcements: views and acknowledgments',
  counts: 'Each announcement: how many people it is for, how many opened it and how many acknowledged it (people who have since left are not counted). With an announcement chosen, the names of the people who have not acknowledged it (or not opened it).',
  filters: [
    F.from, F.to, F.branch,
    { key: 'state', type: 'enum', label: 'State', options: opt(POST_STATES) },
    { key: 'category', type: 'enum', label: 'Category', options: POST_CATEGORIES.map((c) => ({ key: c.key, label: c.label })) },
    { key: 'announcementId', type: 'id', label: 'One announcement: name who has not answered' },
    { key: 'who', type: 'enum', label: 'Who to name', options: [{ key: 'not_acknowledged', label: 'Not acknowledged' }, { key: 'not_viewed', label: 'Not opened' }] },
  ],
  columns: (f) => (f.announcementId
    ? [
      { key: 'employee', label: 'Employee' }, { key: 'employeeCode', label: 'Employee code' }, { key: 'title', label: 'Title' }, { key: 'department', label: 'Department' }, { key: 'branch', label: 'Branch' },
      { key: 'viewedOn', label: 'Opened on' }, { key: 'acknowledgedOn', label: 'Acknowledged on' },
    ]
    : [
      { key: 'title', label: 'Announcement' }, { key: 'category', label: 'Category' }, { key: 'state', label: 'State' }, { key: 'publishedOn', label: 'Published on' }, { key: 'expiresOn', label: 'Last day' },
      { key: 'priority', label: 'Priority' }, { key: 'ackRequired', label: 'Asks for acknowledgement', type: 'bool' }, { key: 'audience', label: 'People it is for', type: 'number' },
      { key: 'viewed', label: 'Opened', type: 'number' }, { key: 'viewedPercent', label: 'Opened %', type: 'number' }, { key: 'acknowledged', label: 'Acknowledged', type: 'number' },
      { key: 'notAcknowledged', label: 'Not acknowledged', type: 'number' },
    ]),
  async run(ctx, f, paging) {
    const t = today();
    const branchId = effectiveBranch(ctx, f);
    if (f.announcementId) return announcements.people(ctx, f, paging, branchId);
    const state = f.state ? STATE_CONDITIONS(t)[f.state] : { status: { $in: ['published', 'archived'] } };
    const { $or, ...rest } = state;
    const filter = { tenantId: ctx.tenantId, ...rest, ...($or ? { $or } : {}), ...(f.category ? { category: f.category } : {}) };
    const range = momentRange(f);
    if (range) filter.publishedAt = range;
    const { rows: posts, truncated } = await readCapped(Announcement.find(filter).select('title category status priority publishedAt expiresOn ackRequired audience').sort({ publishedAt: -1, _id: -1 }));
    const track = await trackingIn(ctx, posts, branchId);
    // An audience of more than REPORT_LIMITS.audienceRows people was counted from its first people only: the report says so (`truncated`, and the `cap` it counted from).
    const audienceCut = [...track.values()].some((s) => s.truncated);
    const all = posts.map((p) => {
      const s = track.get(String(p._id)) || { audience: 0, viewed: 0, acknowledged: 0 };
      return {
        id: String(p._id), title: p.title, category: postCategoryLabel(p.category), state: stateOf(p, t), publishedOn: p.publishedAt ? ymdIST(p.publishedAt) : '', expiresOn: p.expiresOn || '',
        priority: p.priority, ackRequired: Boolean(p.ackRequired), audience: s.audience, viewed: s.viewed, viewedPercent: pct(s.viewed, s.audience), acknowledged: s.acknowledged,
        notAcknowledged: p.ackRequired ? Math.max(0, s.audience - s.acknowledged) : null,
      };
    });
    const asking = all.filter((r) => r.ackRequired);
    const totals = {
      announcements: all.length, askingAcknowledgement: asking.length, fullyAcknowledged: asking.filter((r) => r.notAcknowledged === 0).length,
      withOutstanding: asking.filter((r) => r.notAcknowledged > 0).length, outstandingAcknowledgements: asking.reduce((n, r) => n + r.notAcknowledged, 0),
      byState: countBy(all, 'state'), byCategory: countBy(all, 'category'),
    };
    return {
      rows: slicePage(all, paging), total: all.length, totals, notes: truncated ? [`Only the first ${REPORT_LIMITS.readRows} announcements were read. Narrow the report with a date range.`] : [],
      truncated: truncated || audienceCut, ...(audienceCut ? { cap: truncated ? Math.min(REPORT_LIMITS.readRows, REPORT_LIMITS.audienceRows) : REPORT_LIMITS.audienceRows } : {}),
    };
  },
  /** The people who have not acknowledged (or not opened) one announcement, by name. */
  async people(ctx, f, paging, branchId) {
    const post = await Announcement.findOne({ tenantId: ctx.tenantId, _id: f.announcementId }).select('title ackRequired audience').lean();
    if (!post) throw ApiError.notFound('Announcement not found');
    const who = f.who || 'not_acknowledged';
    const base = await recipientsFilter(ctx.tenantId, post.audience);
    if (branchId) base.branchId = branchId;
    const receipts = await limited(AnnouncementReceipt.find({ tenantId: ctx.tenantId, announcementId: post._id }).select('userId viewedAt acknowledgedAt')).lean();
    const done = receipts.filter((r) => (who === 'not_viewed' ? r.viewedAt : r.acknowledgedAt)).map((r) => r.userId);
    const by = new Map(receipts.map((r) => [String(r.userId), r]));
    const notes = [];
    if (who === 'not_acknowledged' && !post.ackRequired) notes.push('This announcement does not ask for acknowledgement, so nobody is listed. Choose "Not opened" to see who has not opened it.');
    const filter = { ...base, $and: [...base.$and, { _id: { $nin: done } }] };
    const none = who === 'not_acknowledged' && !post.ackRequired;
    const [users, total, audience] = none ? [[], 0, await limited(User.countDocuments(base))] : await Promise.all([
      limited(User.find(filter).select('_id').sort({ name: 1, _id: 1 }).skip(paging.skip).limit(paging.limit)).lean(),
      limited(User.countDocuments(filter)),
      limited(User.countDocuments(base)),
    ]);
    const names = await peopleRows(ctx, users.map((u) => u._id));
    const rows = users.map((u) => {
      const r = by.get(String(u._id));
      return { userId: String(u._id), ...personCells(names, u._id), viewedOn: r?.viewedAt ? ymdIST(r.viewedAt) : '', acknowledgedOn: r?.acknowledgedAt ? ymdIST(r.acknowledgedAt) : '' };
    });
    return { rows, total, totals: { announcement: post.title, audience, answered: audience - total, notAnswered: total, who }, notes };
  },
};

// =====================================================================================================
// Feedback and grievances (one rule: the tickets the caller may read)
// =====================================================================================================

/**
 * The tickets of one kind that this caller may read (the H2 rule, `officerClauses`), narrowed by the filters. A ticket
 * about HR never reaches an HR reader, a confidential one only the Super Admin and the officer it was assigned to. The
 * fields read leave out the sender, the subject and every word of the thread: nothing here could leak them.
 */
async function ticketsFor(ctx, f, kind) {
  const { tenantId, ...rule } = await visibleFilter(ctx);
  const conds = [rule, { kind }];
  const range = momentRange(f);
  if (range) conds.push({ createdAt: range });
  if (f.category) conds.push({ category: f.category });
  if (f.status) conds.push({ status: f.status });
  if (f.priority) conds.push({ priority: f.priority });
  const branchId = effectiveBranch(ctx, f);
  if (branchId) conds.push({ submittedBy: { $in: await branchUserIds(ctx, branchId) } });
  return readCapped(Grievance.find({ tenantId, $and: conds })
    .select('ticketId kind category status priority assignedTo createdAt lastActivityAt closedAt resolution.at reopenRequests.status sample thread.by thread.kind thread.at')
    .sort({ createdAt: -1, _id: -1 }));
}

const firstReplyAt = (t) => (t.thread || []).filter((m) => m.by === 'officer' && m.kind === 'reply').map((m) => new Date(m.at).getTime()).sort((a, b) => a - b)[0] || null;
const labelled = (counts, list, label) => list.map((k) => ({ key: k, label: label(k), count: counts[k] || 0 }));

const STATUS_FILTER = { key: 'status', type: 'enum', label: 'Status', options: TICKET_STATUSES.map((s) => ({ key: s.key, label: s.label })) };

export const feedback = {
  key: 'feedback',
  title: 'Employee feedback',
  counts: 'Feedback tickets you may read, by category and status, with the average hours to the first reply and to the resolution. No sender, no subject and no words of any ticket.',
  filters: [F.from, F.to, F.branch, STATUS_FILTER, { key: 'category', type: 'enum', label: 'Category', options: TICKET_CATEGORIES.filter((c) => c.kind === 'feedback').map((c) => ({ key: c.key, label: c.label })) }],
  noRowCountInAudit: true,
  columns: () => [
    { key: 'category', label: 'Category' }, { key: 'total', label: 'Tickets', type: 'number' }, { key: 'open', label: 'Not closed', type: 'number' },
    ...TICKET_STATUSES.map((s) => ({ key: s.key, label: s.label, type: 'number' })),
    { key: 'replied', label: 'With a reply', type: 'number' }, { key: 'avgFirstReplyHours', label: 'Average hours to first reply', type: 'number' },
    // `resolved` is a status (above, with the other statuses); this is how many tickets have a resolution time to average: a key of its own, never the status's.
    { key: 'withResolution', label: 'With a resolution time', type: 'number' }, { key: 'avgResolutionHours', label: 'Average hours to resolution', type: 'number' },
  ],
  async run(ctx, f, paging) {
    const { rows: tickets, truncated } = await ticketsFor(ctx, f, 'feedback');
    const replyHours = (t) => { const at = firstReplyAt(t); return at ? hoursBetween(t.createdAt, at) : null; };
    const resolveHours = (t) => hoursBetween(t.createdAt, t.resolution?.at);
    const summarize = (list) => {
      const byStatus = countBy(list, 'status');
      const replies = list.map(replyHours).filter((x) => x !== null);
      const resolutions = list.map(resolveHours).filter((x) => x !== null);
      return {
        total: list.length, open: list.filter((t) => t.status !== 'closed').length, ...Object.fromEntries(TICKET_STATUSES.map((s) => [s.key, byStatus[s.key] || 0])),
        replied: replies.length, avgFirstReplyHours: average(replies), withResolution: resolutions.length, avgResolutionHours: average(resolutions),
      };
    };
    const cats = TICKET_CATEGORIES.filter((c) => c.kind === 'feedback' && (!f.category || c.key === f.category));
    const all = cats.map((c) => ({ categoryKey: c.key, category: c.label, ...summarize(tickets.filter((t) => t.category === c.key)) }));
    const byStatus = countBy(tickets, 'status');
    const totals = { ...summarize(tickets), byStatus: labelled(byStatus, TICKET_STATUSES.map((s) => s.key), ticketStatusLabel), sample: tickets.filter((t) => t.sample).length };
    return { rows: slicePage(all, paging), total: all.length, totals, notes: truncated ? [`Only the first ${REPORT_LIMITS.readRows} tickets were read. Narrow the report with a date range.`] : [], truncated };
  },
};

const AGE_BUCKETS = [
  { key: 'days_0_7', label: '0 to 7 days', test: (d) => d <= 7 },
  { key: 'days_8_30', label: '8 to 30 days', test: (d) => d > 7 && d <= 30 },
  { key: 'days_31_90', label: '31 to 90 days', test: (d) => d > 30 && d <= 90 },
  { key: 'over_90', label: 'Over 90 days', test: (d) => d > 90 },
];
const DAY_MS = 864e5;
/** What a ticket row carries to work with and not to show. */
const INTERNAL = new Set(['categoryKey', 'statusKey', 'open', 'bucket']);

export const grievances = {
  key: 'grievances',
  title: 'Complaints and grievances',
  counts: 'Complaint tickets you may read, by category, status, priority and age (open tickets), with the unassigned ones and the reopen requests waiting. Ticket numbers only: no names, no subjects and no words of any ticket. A ticket you are not allowed to read is not counted.',
  filters: [
    F.from, F.to, F.branch, STATUS_FILTER,
    { key: 'category', type: 'enum', label: 'Category', options: TICKET_CATEGORIES.filter((c) => c.kind === 'complaint').map((c) => ({ key: c.key, label: c.label })) },
    { key: 'priority', type: 'enum', label: 'Priority', options: opt(PRIORITIES) },
    { key: 'age', type: 'enum', label: 'Age of open tickets', options: AGE_BUCKETS.map((b) => ({ key: b.key, label: b.label })) },
    { key: 'unassigned', type: 'bool', label: 'Not yet given to an officer' },
    { key: 'reopen', type: 'bool', label: 'With a reopen request waiting' },
  ],
  noRowCountInAudit: true,
  columns: () => [
    { key: 'ticketId', label: 'Ticket' }, { key: 'category', label: 'Category' }, { key: 'status', label: 'Status' }, { key: 'priority', label: 'Priority' },
    { key: 'createdOn', label: 'Sent on' }, { key: 'lastActivityOn', label: 'Last activity on' }, { key: 'ageDays', label: 'Age in days (open tickets)', type: 'number' },
    { key: 'assigned', label: 'Given to an officer', type: 'bool' }, { key: 'reopenRequests', label: 'Reopen requests', type: 'number' }, { key: 'pendingReopen', label: 'Reopen request waiting', type: 'bool' },
    { key: 'sample', label: 'Sample row', type: 'bool' },
  ],
  async run(ctx, f, paging) {
    const { rows: tickets, truncated } = await ticketsFor(ctx, f, 'complaint');
    const now = Date.now();
    const shaped = tickets.map((t) => {
      const open = t.status !== 'closed';
      const ageDays = open ? Math.max(0, Math.floor((now - new Date(t.createdAt).getTime()) / DAY_MS)) : null;
      const pending = (t.reopenRequests || []).filter((r) => r.status === 'pending').length;
      return {
        ticketId: t.ticketId, categoryKey: t.category, category: ticketCategoryLabel(t.category), status: ticketStatusLabel(t.status), statusKey: t.status, priority: t.priority,
        createdOn: ymdIST(t.createdAt), lastActivityOn: t.lastActivityAt ? ymdIST(t.lastActivityAt) : '', ageDays, open, assigned: Boolean(t.assignedTo),
        reopenRequests: (t.reopenRequests || []).length, pendingReopen: pending > 0, sample: Boolean(t.sample),
        bucket: ageDays === null ? null : AGE_BUCKETS.find((b) => b.test(ageDays))?.key,
      };
    });
    let all = shaped;
    if (f.age) all = all.filter((r) => r.bucket === f.age);
    if (f.unassigned === true) all = all.filter((r) => r.open && !r.assigned);
    if (f.reopen === true) all = all.filter((r) => r.pendingReopen);
    const openRows = all.filter((r) => r.open);
    const totals = {
      tickets: all.length, open: openRows.length, unassigned: openRows.filter((r) => !r.assigned).length, reopenRequestsWaiting: all.filter((r) => r.pendingReopen).length,
      byCategory: labelled(countBy(all, 'categoryKey'), TICKET_CATEGORIES.filter((c) => c.kind === 'complaint').map((c) => c.key), ticketCategoryLabel),
      byStatus: labelled(countBy(all, 'statusKey'), TICKET_STATUSES.map((s) => s.key), ticketStatusLabel),
      byPriority: labelled(countBy(all, 'priority'), PRIORITIES, (p) => p),
      byAge: AGE_BUCKETS.map((b) => ({ key: b.key, label: b.label, count: openRows.filter((r) => r.bucket === b.key).length })),
      sample: all.filter((r) => r.sample).length,
    };
    const rows = slicePage(all, paging).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !INTERNAL.has(k)))); // the working keys of a row are not columns
    return { rows, total: all.length, totals, notes: truncated ? [`Only the first ${REPORT_LIMITS.readRows} tickets were read. Narrow the report with a date range.`] : [], truncated };
  },
};

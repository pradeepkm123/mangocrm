import { User, AuditLog } from '../../models/index.js';
import { Announcement } from './models.js';
import { today, COUNT_LIMITS } from './common.js';
import * as A from './announcements.js';
import * as E from './events.js';
import { counts as grievanceCounts } from './grievance.js';
import { auditHidden } from './grievance-access.js';
import { ownExitAuditHidden, mergeHidden } from './audit-scope.js';
import { hrCounts } from './overview-counts.js';

/**
 * The HR landing page's counts, every one read from the data (docs/HRMS_PLAN.md H0). Later phases add their
 * own keys (grievances, documents, exit, assets).
 */
export async function overview(ctx) {
  const tenantId = ctx.tenantId;
  const now = new Date();
  const t = today();
  // Tickets the caller may not see are neither counted nor shown in the latest actions (grievance-access.js).
  const hide = mergeHidden(await auditHidden(ctx), await ownExitAuditHidden(ctx)); // and the caller's own exit, when they are leaving
  const cap = COUNT_LIMITS.landingPosts;
  const [employees, posts, events, liveRead, upcomingRead, recent, grievances, h7] = await Promise.all([
    User.countDocuments({ tenantId, status: 'active' }),
    A.counts(tenantId, t),
    E.counts(tenantId, now),
    // Live announcements asking for acknowledgement, and upcoming published events: to see who has not answered yet.
    // One more than the cap is read, to know whether there are more than the tile counts from (then `awaitingTruncated` says so).
    Announcement.find({ tenantId, status: 'published', ackRequired: true, $or: [{ expiresOn: null }, { expiresOn: { $gte: t } }] }).sort({ publishedAt: -1 }).limit(cap + 1),
    E.upcomingEvents(tenantId, now, cap + 1),
    AuditLog.find({ tenantId, action: { $regex: '^hrms\\.' }, ...hide }).sort({ createdAt: -1 }).limit(5).lean(),
    grievanceCounts(ctx),
    hrCounts(ctx),
  ]);
  const liveCut = liveRead.length > cap;
  const upcomingCut = upcomingRead.length > cap;
  const live = liveCut ? liveRead.slice(0, cap) : liveRead;
  const upcoming = upcomingCut ? upcomingRead.slice(0, cap) : upcomingRead;
  const [track, answers] = await Promise.all([A.trackingFor(tenantId, live), E.statsFor(tenantId, upcoming)]);
  return {
    today: t,
    employees: { active: employees },
    announcements: {
      ...posts,
      pinned: await Announcement.countDocuments({ tenantId, status: 'published', pinned: true, $or: [{ expiresOn: null }, { expiresOn: { $gte: t } }] }),
      // Live posts asking for acknowledgement where someone has not yet acknowledged.
      awaitingAcknowledgement: live.filter((p) => { const s = track.get(String(p._id)); return s && s.acknowledged < s.audience; }).length,
      // True when more live posts ask for acknowledgement than the tile counts from (the newest `awaitingCap`): the page says so in words.
      awaitingTruncated: liveCut,
      awaitingCap: cap,
    },
    grievances,
    // Phase H7: employee papers missing, exits open, settlements waiting for an approval, policies in force.
    documents: h7.documents,
    exits: h7.exits,
    settlements: h7.settlements,
    policies: h7.policies,
    events: {
      ...events,
      // People who have not answered, across the upcoming events.
      awaitingReplies: [...answers.values()].reduce((n, s) => n + s.pending, 0),
      // True when more events are coming up than the tile counts from (the nearest `awaitingCap`).
      awaitingTruncated: upcomingCut,
      awaitingCap: cap,
    },
    recent: recent.map((a) => ({ id: String(a._id), action: a.action, summary: a.summary || '', userName: a.userName || null, createdAt: a.createdAt })),
  };
}

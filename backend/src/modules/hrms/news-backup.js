/**
 * What a backup (modules/backup) may hold of the company news and the events. A backup is a copy of every table of the company, so
 * it would be a way round "a draft or a scheduled post is nobody's but HR's" (audit-scope.js keeps the titles out of the audit viewer,
 * the dashboard feed and the staff report, and it would be pointless to keep them there and hand them over in a download): a person who
 * may download one (someone who manages the settings, who need not be HR) would read every draft, every scheduled post, every post
 * for one branch only, the comments on them, who opened or acknowledged each, and who answered what to which invitation. So for a
 * downloader who does not hold hrms.manage the posts, their receipts and comments, the events and their answers come out empty, the
 * notices that name them (an announcement, a reminder, an invitation, a change, a cancellation) are left out, and so are the
 * pictures of news (purpose `news.`); the traces go through audit-scope.js. HR and the Super Admin get all of it. Every employee
 * still reads the posts and the events addressed to them in their own News and Events pages.
 *
 * Same shape as policies-backup.js: `Model: async (ctx) => filter`, ANDed to the backup's own filter (modules/index.js).
 */

const isHr = (ctx) => Boolean(ctx.permissions?.has('hrms.manage'));
/** A filter that matches nothing. */
const none = { _id: { $in: [] } };
const onlyHr = async (ctx) => (isHr(ctx) ? {} : none);

export const newsBackupFilters = {
  Announcement: onlyHr,
  AnnouncementReceipt: onlyHr,
  AnnouncementComment: onlyHr,
  CompanyEvent: onlyHr,
  EventResponse: onlyHr,
  // hrms.announcement, hrms.announcement.reminder, hrms.event.invite, .update, .cancel, .reminder: each carries a title or a name.
  Notification: async (ctx) => (isHr(ctx) ? {} : { type: { $not: /^hrms\.(announcement|event)(\.|$)/ } }),
  // The picture of a post or an event (news.announcement, news.event, ...), which may be of a draft.
  FileObject: async (ctx) => (isHr(ctx) ? {} : { purpose: { $not: /^news\./ } }),
};

/** `base` (the filters the module already has) with these added, ANDed where a model is in both. */
export function withNewsFilters(base = {}) {
  return Object.fromEntries([...new Set([...Object.keys(base), ...Object.keys(newsBackupFilters)])].map((model) => [
    model,
    async (ctx) => {
      const parts = await Promise.all([base[model], newsBackupFilters[model]].filter(Boolean).map((make) => make(ctx)));
      const real = parts.filter((p) => p && Object.keys(p).length);
      return real.length > 1 ? { $and: real } : real[0] || {};
    },
  ]));
}

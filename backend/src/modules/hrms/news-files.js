import { today } from './common.js';
import { Announcement, CompanyEvent } from './models.js';
import { feedBase } from './announcements.js';
import { visibleTo } from './events.js';

/**
 * Who may ask for a news file (purpose `news.…`: the pictures, videos and PDFs of announcements and events) by its
 * id (GET /files/:id, which answers with a 12-hour link). HR and the Super Admin may for any of them. An employee
 * only for a file that is on an announcement or an event they may read right now: published, not past its last
 * day, and addressed to them. So the files of a draft, a scheduled, an archived or an expired post, or of one for
 * other people, cannot be fetched by guessing their ids (ids of files uploaded together are close to each other).
 * (A link already handed out with a feed keeps working until it runs out: that is what a signed link is.)
 */
export async function mayOpenNewsFile(ctx, f) {
  if (ctx.permissions.has('hrms.manage')) return true;
  if (!ctx.permissions.has('hrms.self') || !f.ref?.id) return false;
  if (f.ref.kind === 'Announcement') return Boolean(await Announcement.exists({ ...feedBase(ctx, today()), _id: f.ref.id, fileIds: f._id }));
  if (f.ref.kind === 'CompanyEvent') return Boolean(await CompanyEvent.exists({ ...visibleTo(ctx), _id: f.ref.id, $or: [{ imageFileId: f._id }, { photoFileIds: f._id }] }));
  return false;
}

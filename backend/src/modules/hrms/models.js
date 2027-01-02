import mongoose from 'mongoose';
import { applyCommon } from '../../models/plugins.js';
import { CATEGORY_KEYS, PRIORITIES, POST_STATUSES, EVENT_STATUSES, RESPONSES, AUDIENCE_MODES } from './catalog.js';

const { Schema, model } = mongoose;
const ObjectId = Schema.Types.ObjectId;

/**
 * Who a post or an event is for: every employee, the staff of chosen branches (their home branch), or
 * chosen people. Worked out when it is used (audience.js), so a person who joins later is in "every
 * employee", and a person who is disabled or loses hrms.self is not.
 */
const audienceShape = {
  mode: { type: String, enum: AUDIENCE_MODES, default: 'all' },
  branchIds: { type: [{ type: ObjectId, ref: 'Branch' }], default: [] },
  userIds: { type: [{ type: ObjectId, ref: 'User' }], default: [] },
};

/**
 * A company announcement (docs/HRMS_PLAN.md H1). Written by HR and the Super Admin (hrms.manage); read by
 * the employees it is addressed to (hrms.self) once it is `published` and until its last day (`expiresOn`,
 * an IST day, shown through that day). `scheduled` posts go out by themselves at `publishAt` (the job in
 * jobs.js). Deleting a draft marks it deleted; a published post is archived instead, never deleted.
 */
const announcementSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 150 },
  body: { type: String, required: true, trim: true, maxlength: 8000 },
  category: { type: String, enum: CATEGORY_KEYS, required: true },
  priority: { type: String, enum: PRIORITIES, default: 'normal' },
  audience: audienceShape,
  fileIds: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] }, // purpose news.*
  status: { type: String, enum: POST_STATUSES, default: 'draft' },
  publishAt: { type: Date, default: null }, // when a scheduled post goes out
  publishedAt: { type: Date, default: null },
  pinned: { type: Boolean, default: false },
  expiresOn: { type: String, match: /^\d{4}-\d{2}-\d{2}$/, default: null },
  commentsEnabled: { type: Boolean, default: true },
  ackRequired: { type: Boolean, default: false },
  remindedAt: { type: Date, default: null }, // the last "please acknowledge" sent to those who had not
  editedAt: { type: Date, default: null }, // the last change after it was published
  archivedAt: { type: Date, default: null },
  archivedBy: { type: ObjectId, ref: 'User' },
  createdBy: { type: ObjectId, ref: 'User' },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(announcementSchema);
announcementSchema.index({ tenantId: 1, status: 1, publishedAt: -1 });
announcementSchema.index({ tenantId: 1, status: 1, publishAt: 1 });
export const Announcement = model('Announcement', announcementSchema);

/** One person's look at one announcement: when they opened it and when they acknowledged it. One row per person per post. */
const receiptSchema = new Schema({
  announcementId: { type: ObjectId, ref: 'Announcement', required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  viewedAt: { type: Date, default: null },
  acknowledgedAt: { type: Date, default: null },
}, { timestamps: true });
applyCommon(receiptSchema, { soft: false });
receiptSchema.index({ tenantId: 1, announcementId: 1, userId: 1 }, { unique: true });
receiptSchema.index({ tenantId: 1, userId: 1, announcementId: 1 });
export const AnnouncementReceipt = model('AnnouncementReceipt', receiptSchema);

/** A comment on an announcement (only while its `commentsEnabled`). Deleted by its writer or by HR; kept as deleted. */
const commentSchema = new Schema({
  announcementId: { type: ObjectId, ref: 'Announcement', required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  text: { type: String, required: true, trim: true, maxlength: 1000 },
}, { timestamps: true });
applyCommon(commentSchema);
commentSchema.index({ tenantId: 1, announcementId: 1, createdAt: 1 });
export const AnnouncementComment = model('AnnouncementComment', commentSchema);

/** A reminder to the invitees, `minutes` before the start. `skipped`: its time had already passed when the event went out. */
const reminderSchema = new Schema({
  minutes: { type: Number, required: true },
  at: { type: Date, required: true },
  sentAt: { type: Date, default: null },
  skipped: { type: Boolean, default: false },
});

/**
 * A company event (a festival, a training day, a get-together). Written by HR and the Super Admin; the
 * people it is addressed to answer attending, not attending or pending (EventResponse). `closesAt` is when
 * it is over: its end, or the end of its day when no end was given. Reminders go out by the job (jobs.js).
 */
const eventSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 150 },
  description: { type: String, trim: true, maxlength: 8000 },
  place: { type: String, trim: true, maxlength: 200 },
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, default: null },
  closesAt: { type: Date, required: true },
  audience: audienceShape,
  imageFileId: { type: ObjectId, ref: 'FileObject', default: null }, // the invitation picture, purpose news.*
  photoFileIds: { type: [{ type: ObjectId, ref: 'FileObject' }], default: [] }, // photographs afterwards, purpose news.*
  status: { type: String, enum: EVENT_STATUSES, default: 'draft' },
  publishAt: { type: Date, default: null },
  publishedAt: { type: Date, default: null },
  reminders: { type: [reminderSchema], default: [] },
  remindersFrom: { type: Date, default: null }, // when the invitations went out (or the event was moved): a reminder due before it is never sent
  cancelledAt: { type: Date, default: null },
  cancelReason: { type: String, trim: true, maxlength: 300 },
  editedAt: { type: Date, default: null },
  archivedAt: { type: Date, default: null },
  archivedBy: { type: ObjectId, ref: 'User' },
  createdBy: { type: ObjectId, ref: 'User' },
  updatedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(eventSchema);
eventSchema.index({ tenantId: 1, status: 1, startsAt: 1 });
eventSchema.index({ tenantId: 1, status: 1, publishAt: 1 });
export const CompanyEvent = model('CompanyEvent', eventSchema);

/**
 * One invitee's answer to one event, and whether HR marked them as having come. Nobody has a row until they
 * answer or HR marks them; an invitee with no row is pending. One row per person per event.
 */
const responseSchema = new Schema({
  eventId: { type: ObjectId, ref: 'CompanyEvent', required: true },
  userId: { type: ObjectId, ref: 'User', required: true },
  response: { type: String, enum: RESPONSES, default: 'pending' },
  note: { type: String, trim: true, maxlength: 300 },
  respondedAt: { type: Date, default: null },
  attended: { type: Boolean, default: null }, // null: not marked yet
  attendedAt: { type: Date, default: null },
  attendedBy: { type: ObjectId, ref: 'User' },
}, { timestamps: true });
applyCommon(responseSchema, { soft: false });
responseSchema.index({ tenantId: 1, eventId: 1, userId: 1 }, { unique: true });
responseSchema.index({ tenantId: 1, userId: 1, response: 1 });
export const EventResponse = model('EventResponse', responseSchema);

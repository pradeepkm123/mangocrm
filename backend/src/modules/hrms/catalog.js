/** Fixed lists of the HR engagement pages: what a post or an event can be, and the limits on them. */

/** Announcement categories (brief 2.1), in the order the pages offer them. */
export const CATEGORIES = [
  { key: 'company_news', label: 'Company news' },
  { key: 'management', label: 'Management announcement' },
  { key: 'new_product', label: 'New product information' },
  { key: 'achievement', label: 'Employee achievement' },
  { key: 'policy', label: 'Company policy' },
  { key: 'festival', label: 'Festival greeting' },
  { key: 'holiday', label: 'Holiday announcement' },
  { key: 'training', label: 'Training programme' },
  { key: 'event', label: 'Company event' },
  { key: 'emergency', label: 'Emergency announcement' },
  { key: 'circular', label: 'Circular and notice' },
];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);
export const categoryLabel = (key) => CATEGORIES.find((c) => c.key === key)?.label || key;

export const PRIORITIES = ['normal', 'important', 'urgent'];
export const PRIORITY_LABEL = { normal: 'Normal', important: 'Important', urgent: 'Urgent' };

/** Where a post or an event is in its life. `expired` and `past` are worked out from the dates, never stored. */
export const POST_STATUSES = ['draft', 'scheduled', 'published', 'archived'];
export const EVENT_STATUSES = ['draft', 'scheduled', 'published', 'cancelled', 'archived'];
export const RESPONSES = ['attending', 'not_attending', 'pending'];

export const AUDIENCE_MODES = ['all', 'branches', 'people'];

export const LIMITS = {
  title: 150,
  body: 8000,
  place: 200,
  comment: 1000,
  commentsPerPerson: 50, // live comments one person may have on one post
  files: 10, // attachments to one post
  photos: 60, // photographs of one event
  branches: 50,
  people: 500,
  reminders: 3,
  /** The earliest and the latest a reminder may come before an event: 5 minutes to 14 days. */
  reminderMinutes: [5, 14 * 24 * 60],
  /** How far ahead a post or an event may be scheduled. */
  scheduleDays: 366,
  /** A reminder to people who have not acknowledged can be sent again after this long. */
  remindEveryMs: 60 * 60_000,
};

/** The kinds of file a post or an event carries: pictures, videos and PDFs (brief 2.2). */
export const NEWS_MIME = /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm)|application\/pdf)$/;
export const PICTURE_MIME = /^image\/(jpeg|png|webp|gif)$/;

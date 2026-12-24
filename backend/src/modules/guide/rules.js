/**
 * MangoFlo Guide — priority rules.
 *
 * Every recommendation is put in one of four classes by fixed business rules, never by a model:
 *
 *   critical  a commitment already broken or about to break today:
 *             overdue customer follow-up, overdue to-do of High priority (or 2+ days late),
 *             not checked in after shift start, meeting starting within 30 minutes,
 *             ticket waiting for a technician for 24 h+, assigned job past its visit time,
 *             leave request that starts today or tomorrow, invoice 30+ days overdue
 *   high      due today, or someone is waiting on this person:
 *             follow-up due today, to-do due today (or late by a day), approvals and decisions
 *             (leave, discount, parts, ignored calls), approved quotation to convert, overdue invoice,
 *             assigned job not started, payment to collect on site, missing part to explain,
 *             planned field visit today, overdue warranty case, project task due or late
 *   normal    work that moves things on but nobody is blocked yet:
 *             draft quotation, quotation sent 3+ days ago with no answer, job on Work Pending,
 *             missing part waiting for a decision, warranty case ready to hand back, first contact
 *             with a new enquiry, payroll to finalise, team follow-ups overdue (managers)
 *   upcoming  due in the next three days (not today)
 *
 * Within a class, items are ordered by score (days late weigh most, then work a manager assigned,
 * then a set time that is near), then by due date. Nothing here invents a deadline: every date and
 * time comes from the record itself.
 */

export const CLASSES = ['critical', 'high', 'normal', 'upcoming'];
const RANK = { critical: 0, high: 1, normal: 2, upcoming: 3 };

/** Days from ymd a to ymd b (b − a); both local dates YYYY-MM-DD. */
export function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
}

/** Adds n days to a local date. */
export function addDays(ymd, n) {
  return new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
}

/** Minutes since midnight of "HH:MM" (null for none). */
export function toMin(hm) {
  if (!hm || !/^\d{2}:\d{2}$/.test(hm)) return null;
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

/** How far ahead a dated item still shows (as "upcoming"). */
export const UPCOMING_DAYS = 3;

/**
 * Class of a dated commitment.
 *  `due`   its local date; `today` today's local date
 *  `strict` true when any lateness is critical (customer follow-ups)
 *  `important` true for work marked High priority
 */
export function dateClass({ due, today, strict = false, important = false }) {
  if (!due) return 'normal';
  const late = daysBetween(due, today);
  if (late > 0) return strict || important || late >= 2 ? 'critical' : 'high';
  if (late === 0) return 'high';
  return -late <= UPCOMING_DAYS ? 'upcoming' : null; // null: too far ahead to show
}

/** Score inside a class: lateness first, then a manager's assignment, then a near set time. */
export function score({ overdueDays = 0, assignedByOther = false, minutesAway = null, weight = 0, value = 0 }) {
  let s = weight + Math.min(overdueDays, 60) * 10 + valuePoints(value);
  if (assignedByOther) s += 5;
  if (minutesAway != null) s += minutesAway <= 0 ? 8 : minutesAway <= 60 ? 6 : minutesAway <= 180 ? 3 : 0;
  return s;
}

/**
 * Money at stake (paise) as points: ₹1,000 = 6, ₹10,000 = 8, ₹1 lakh = 10, at most 12, so a day late
 * (10 points) still counts as much as a large amount. The daily plan is ordered by value and deadline.
 */
export function valuePoints(value) {
  const rupees = Number(value) / 100;
  return rupees >= 100 ? Math.min(12, Math.round(Math.log10(rupees) * 2)) : 0;
}

/** Sort: class, then score (high first), then money at stake, then due date (earliest first), then key for a stable order. */
export function sortItems(items) {
  return items.sort((a, b) => RANK[a.priority] - RANK[b.priority]
    || b.score - a.score
    || (b.value || 0) - (a.value || 0)
    || String(a.due || '9999').localeCompare(String(b.due || '9999'))
    || String(a.time || '99').localeCompare(String(b.time || '99'))
    || a.key.localeCompare(b.key));
}

/** The next best action: the first item that is not merely upcoming (or the first upcoming one). */
export function nextOf(items) {
  return items.find((i) => i.priority !== 'upcoming') || items[0] || null;
}

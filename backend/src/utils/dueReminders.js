/**
 * When a bill is reminded before it falls due, and every week once it is overdue: the one ladder behind the always-on reminder to
 * distributors and dealers (modules/partners/dues.js) and the Mango rules "Partner bill due", "Supplier bill due" and "Invoice due
 * soon" (modules/rules/catalog.js). Pure: nothing here reads the database, so it can be imported from anywhere.
 *
 * The ladder: 7, 3 and 1 day(s) before the due date, on the due date, and then once a week while the bill stays unpaid. A rule may
 * start earlier ("first reminder", 0 to 30 days before); the steps below it are the same ones (10 gives 10, 7, 3, 1, 0).
 *
 * Days are CALENDAR days in India time (IST, UTC+5:30, no daylight saving), never chunks of 24 hours: a bill due on 9 Jan is "in 3 days"
 * at every hour of 6 Jan. A bill is in the LOWEST step it has reached (5 days left is the 7 step, 2 days left is the 3 step), and each
 * step is told once per bill and due date: a job that missed a day catches up with the step the bill is in now, never with the ones
 * before it, and a bill whose due date is moved is reminded afresh for the new date.
 *
 * Keys: claim `<prefix>:<bill id>:<key>` once. The claim has to outlive the step it stands for, or the same reminder goes out again:
 * the longest step is the first one (up to 23 days when the first reminder is 30), a weekly key is needed for 7, and the claims of the
 * job (jobs/lease.js once, 120 days) and of the rules (WorkflowRun, 90 days) are kept longer than either.
 */

const IST = 330 * 6e4;
const DAY = 864e5;

/** Days before the due date at which a reminder goes (0 is the due date itself). */
export const REMIND_STEPS = [7, 3, 1, 0];
/** The first reminder when nothing else is set: the always-on reminder and the rules' default. */
export const DEFAULT_FIRST = 7;
/** The earliest a first reminder may be set. */
export const MAX_FIRST = 30;

/** The India-time day of an instant as a whole number of days (1 Jan 1970 is 0). */
export const istDayNo = (at) => Math.floor((new Date(at).getTime() + IST) / DAY);

/** The India-time day of an instant as YYYY-MM-DD. */
export const istYmd = (at) => new Date(new Date(at).getTime() + IST).toISOString().slice(0, 10);

/**
 * "2027-W02": the ISO week of the India-time day of `at`, so a weekly reminder has one key per week. The same label as isoWeek in
 * rules/catalog.js, which imports this file (so it cannot be imported here); this one reads the day in India, not in UTC.
 */
export function istWeek(at) {
  const d = new Date(new Date(at).getTime() + IST);
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - start) / DAY + 1) / 7)).padStart(2, '0')}`;
}

/** A rule's first-reminder setting as a whole number from 0 to 30; the default when it is not a number. */
function firstOf(first) {
  if (first === undefined || first === null || first === '') return DEFAULT_FIRST;
  const n = Math.trunc(Number(first));
  return Number.isFinite(n) ? Math.min(MAX_FIRST, Math.max(0, n)) : DEFAULT_FIRST;
}

/** The steps for a first reminder, the earliest first: the first value, then the steps below it (10 gives 10, 7, 3, 1, 0). */
export function stepsFor(first = DEFAULT_FIRST) {
  const f = firstOf(first);
  return [f, ...REMIND_STEPS.filter((s) => s < f)];
}

/**
 * Where a bill due at `due` stands at `now`, for a ladder that starts `first` days before the due date.
 *  - null: the bill is not that close yet (or there is no due date).
 *  - { stage, daysLeft, key }: `stage` is the LOWEST step the bill has reached (a number of days, 0 is the due date), `daysLeft` the
 *    calendar days from today to the due date, `key` what to claim once for this step and due date.
 *  - after the due date the stage is 'overdue': { stage: 'overdue', daysLeft (negative), week, key } where the key is the ISO week, so
 *    it repeats every week (the key the weekly reminder has always had).
 */
export function dueStage(due, now = new Date(), first = DEFAULT_FIRST) {
  const at = due === undefined || due === null ? NaN : new Date(due).getTime();
  const on = new Date(now).getTime();
  if (!Number.isFinite(at) || !Number.isFinite(on)) return null;
  const daysLeft = istDayNo(at) - istDayNo(on);
  if (daysLeft < 0) {
    const week = istWeek(on);
    return { stage: 'overdue', daysLeft, week, key: week };
  }
  const steps = stepsFor(first);
  if (daysLeft > steps[0]) return null;
  const stage = Math.min(...steps.filter((s) => s >= daysLeft));
  return { stage, daysLeft, key: `${stage}@${istYmd(at)}` };
}

/**
 * A sort for bills to be reminded, most pressing first: the ones still to fall due (the soonest first), then the overdue (the longest
 * overdue first). `a.ds` and `b.ds` are what dueStage returned. A run reminds only so many bills, so a long list of old overdue bills
 * must not keep a bill that falls due tomorrow waiting.
 */
export const mostPressing = (a, b) => {
  const x = a.ds.daysLeft;
  const y = b.ds.daysLeft;
  if ((x < 0) !== (y < 0)) return x < 0 ? 1 : -1;
  return x - y;
};

/** The start (India time) of the day `at` falls in. */
export const istDayStart = (at = new Date()) => new Date(istDayNo(at) * DAY - IST);

/**
 * The first moment too far off to be reminded yet, for a query: due dates before it are on or inside the first step (a bill due
 * `first` days from today is in, one due the day after is not). Bills already overdue are before it too.
 */
export const remindBefore = (now = new Date(), first = DEFAULT_FIRST) => new Date((istDayNo(now) + firstOf(first) + 1) * DAY - IST);

/** The words a title starts with: "Due soon" (7 and 3 steps, and a first reminder earlier), "Due tomorrow", "Due today", "Overdue". */
export const dueLead = (stage) => (stage === 'overdue' ? 'Overdue' : stage === 0 ? 'Due today' : stage === 1 ? 'Due tomorrow' : 'Due soon');

const days = (n) => `${n} day${n === 1 ? '' : 's'}`;

/**
 * Where the bill stands in words, for the end of a sentence: "falls due in 3 days (9 Jan 2027)", "falls due tomorrow (9 Jan 2027)",
 * "falls due today (9 Jan 2027)" or "was due on 9 Jan 2027, 3 days ago". `day` is the due date as text, written by the caller.
 */
export function dueWhen(ds, day) {
  if (ds.daysLeft < 0) return `was due on ${day}, ${days(-ds.daysLeft)} ago`;
  if (ds.daysLeft === 0) return `falls due today (${day})`;
  if (ds.daysLeft === 1) return `falls due tomorrow (${day})`;
  return `falls due in ${days(ds.daysLeft)} (${day})`;
}

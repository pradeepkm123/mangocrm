import { diffDays, addDays } from './exit-common.js';

/**
 * Pure arithmetic of a case: the notice period, the days left, the state of the notice. Every figure is worked out
 * from the dates of the case and from today's date in India, when it is read; none is typed or stored as a number
 * of days left. Days are IST `YYYY-MM-DD` texts.
 */

/** The last working day as the case stands: the waiver's, else the confirmed one, else the proposed one. */
export const lastDayOf = (r) => r.noticeWaiver?.newLastDay || r.confirmedLastDay || r.proposedLastDay;

/**
 * The notice of one case on day `t`:
 *  - `lastDay` and `kind` (`proposed` until the Super Admin approves, then `confirmed`, or `waived` after a waiver);
 *  - `daysLeft` (from today to the last day; 0 on the day itself; negative once it has passed);
 *  - `state`: `serving`, `last_day` (today is the last day), `overdue` (the last day passed and the case is not closed),
 *    `completed` or `withdrawn`;
 *  - `endsOn`: the day the notice period ends (the resignation date plus the notice days), `shorterThanNotice` when the
 *    last day falls before it.
 */
export function noticeOf(r, t) {
  const lastDay = r.lastDay || lastDayOf(r);
  const daysLeft = diffDays(t, lastDay);
  const endsOn = addDays(r.resignationDate, r.noticePeriodDays);
  let state = 'serving';
  if (r.status === 'withdrawn') state = 'withdrawn';
  else if (r.status === 'completed') state = 'completed';
  else if (daysLeft < 0) state = 'overdue';
  else if (daysLeft === 0) state = 'last_day';
  const kind = r.noticeWaiver ? 'waived' : r.confirmedLastDay ? 'confirmed' : 'proposed';
  return {
    lastDay, kind, confirmed: kind !== 'proposed', daysLeft: state === 'withdrawn' || state === 'completed' ? null : daysLeft, state,
    noticeDays: r.noticePeriodDays, endsOn, shorterThanNotice: lastDay < endsOn, shortBy: lastDay < endsOn ? diffDays(lastDay, endsOn) : 0,
    waived: Boolean(r.noticeWaiver),
  };
}

/** `done` of `total` as the page shows it: a count and a percent, never typed. */
export const progressOf = (done, total) => ({ completed: done, total, percent: total ? Math.round((done / total) * 100) : 0 });

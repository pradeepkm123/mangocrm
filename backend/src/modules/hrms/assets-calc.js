import { lifeFor, salvageFor } from './assets-settings.js';

/**
 * The arithmetic of the assets area, kept pure so every figure can be checked by hand: days between two
 * India-time days, the warranty state against the company's alert windows, and the straight-line book value
 * ESTIMATE. Nothing here is posted to any account.
 */

/** Whole days from `a` to `b` (both YYYY-MM-DD); negative when `b` is before `a`. */
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

/**
 * Where a warranty stands today. `windows` are the company's alert windows (days). A warranty that ends within a
 * window is `expiring`, and `window` is the tightest one it has entered (30 when 12 days are left and the windows
 * are 60, 30 and 7); one that ended is `expired`; no date is `none`.
 */
export function warrantyOf(expiry, today, windows = []) {
  if (!expiry) return { expiry: null, state: 'none', daysLeft: null, window: null };
  const daysLeft = daysBetween(today, expiry);
  if (daysLeft < 0) return { expiry, state: 'expired', daysLeft, window: null };
  const window = [...windows].sort((a, b) => a - b).find((w) => daysLeft <= w) ?? null;
  return { expiry, state: window ? 'expiring' : 'valid', daysLeft, window };
}

/**
 * Straight-line book value, from the purchase date to `today`: purchase value minus the salvage (a percent of it),
 * spread evenly over the useful life (years of 365 days). It never goes below the salvage value. This is an
 * ESTIMATE for planning (`estimate: true`): it is not posted to any account and is not the company's accounting depreciation.
 * With no purchase value, no purchase date or no useful life for the category there is no estimate, and `reason` says why.
 */
export function bookValueOf(asset, today, settings) {
  const base = { estimate: true, method: 'straight_line', asOf: today };
  const cost = asset.purchaseValuePaise;
  if (cost === null || cost === undefined) return { ...base, valuePaise: null, reason: 'No purchase value is recorded' };
  if (!asset.purchaseDate) return { ...base, valuePaise: null, reason: 'No purchase date is recorded' };
  const life = lifeFor(asset, settings);
  if (!life) return { ...base, valuePaise: null, reason: 'No useful life is set for this category' };
  const salvagePercent = salvageFor(asset, settings);
  const salvage = Math.round((cost * salvagePercent) / 100);
  const depreciable = cost - salvage;
  const lifeDays = Math.round(life * 365);
  const elapsed = Math.max(0, daysBetween(asset.purchaseDate, today));
  const used = Math.min(elapsed, lifeDays);
  const depreciation = Math.round((depreciable * used) / lifeDays);
  return {
    ...base, valuePaise: cost - depreciation, purchaseValuePaise: cost, salvagePaise: salvage, depreciationPaise: depreciation,
    usefulLifeYears: life, salvagePercent, elapsedDays: elapsed, lifeDays, fullyDepreciated: used >= lifeDays,
  };
}

/** The years between a purchase date and today, to one decimal (null without a date). */
export const ageYears = (purchaseDate, today) => (purchaseDate ? Math.round((Math.max(0, daysBetween(purchaseDate, today)) / 365) * 10) / 10 : null);

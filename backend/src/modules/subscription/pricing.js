import { FEATURES, SELLABLE } from '../../config/permissions.js';
import { ApiError } from '../../utils/errors.js';

/** True when the platform owner has set at least one price. */
export const pricingSet = (p = {}) => Boolean(p.wholeCrm || p.perModule);

/**
 * Price a plan on the server; the client's own total is never trusted.
 * Prices are paise per user per month. Picking modules that cost as much as the whole CRM
 * gives the whole CRM, at the whole-CRM price.
 */
export function quote(cfg, { modules = [], seats, months, users = 1 }) {
  const p = cfg.pricing || {};
  if (!pricingSet(p)) throw new ApiError(409, 'PRICING_NOT_SET', 'Plan prices are not set up yet. Ask the platform owner to renew your plan.');
  const offered = p.months?.length ? p.months : [1, 3, 6, 12];
  if (!offered.includes(months)) throw ApiError.badRequest(`Choose ${offered.join(', ')} months`);
  if (!Number.isInteger(seats) || seats < 1) throw ApiError.badRequest('Choose the number of users');
  if (seats < users) throw ApiError.badRequest(`You have ${users} active users — choose at least ${users}`);

  const picked = SELLABLE.filter((s) => modules.includes(s.key));
  let all = modules.includes('all') || picked.length === SELLABLE.length;
  if (!all && !picked.length) throw ApiError.badRequest('Choose at least one module');
  const priceOf = (key) => (key === 'attendance' && p.attendance ? p.attendance : p.perModule);
  const sum = picked.reduce((n, s) => n + priceOf(s.key), 0);
  if (!all && p.wholeCrm && sum >= p.wholeCrm) all = true;
  const perUser = all ? (p.wholeCrm || SELLABLE.reduce((n, s) => n + priceOf(s.key), 0)) : sum;
  if (!perUser) throw new ApiError(409, 'PRICING_NOT_SET', 'A price for this module is not set yet. Ask the platform owner.');

  const gstRate = p.gstRate ?? 18;
  const monthly = perUser * seats;
  const subtotal = monthly * months;
  const gst = Math.round((subtotal * gstRate) / 100);
  return {
    all,
    modules: all ? [...FEATURES] : picked.map((s) => s.key),
    seats,
    months,
    quote: { perUser, monthly, subtotal, gstRate, gst, total: subtotal + gst },
  };
}

/** Split a GST-inclusive amount (an offline payment the owner records) into taxable value and GST. */
export function fromTotal(total, gstRate = 18) {
  const subtotal = Math.round((total * 100) / (100 + gstRate));
  return { subtotal, gstRate, gst: total - subtotal, total };
}

/** Indian financial year label for invoice numbers, e.g. 2026-27. */
export function financialYear(ymd) {
  const [y, m] = ymd.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

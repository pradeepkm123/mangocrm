import { Customer } from '../../../models/index.js';
import { escapeRegex } from '../../../utils/query.js';

/**
 * What every agent's answer looks like (the Help panel draws it as one card, and says `say` aloud):
 *
 *   { title, say, stats?: [{ label, value, note?, tone? }], rows?: [{ title, sub?, right?, tone?, to? }],
 *     more?: { label, to }, open?: path to open now, choices?: [{ label, args }],
 *     proposal?: { action, needs: 'confirm' | 'password', args }, done?: true, empty?: true }
 *
 * Card words stay in English like the rest of MangoFlo's screens; `say` follows the person's
 * language (English, Tamil or Hindi).
 */

/** ₹ from paise, Indian grouping, no paise. */
export const inr = (paise) => `₹${Math.round((Number(paise) || 0) / 100).toLocaleString('en-IN')}`;

/** The sentence in the person's language (English when that language has none). */
export const t = (lang, by) => (by[lang] || by.en)();

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "A", "A and B", "A, B and C" (and "and 3 more" past `max`). */
export function names(list, max = 4) {
  const shown = list.slice(0, max);
  const extra = list.length - shown.length;
  const all = extra > 0 ? [...shown, `${extra} more`] : shown;
  return all.length <= 1 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
}

/** Change from `before` to `now` in whole percent; null when there was nothing before. */
export const change = (now, before) => (before > 0 ? Math.round(((now - before) / before) * 100) : null);

const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'mister', 'missus', 'dr', 'doctor', 'prof', 'shri', 'sri', 'smt', 'kumari']);

/** The words of a name, in lower case, without punctuation or a title in front ("Dr. Ravi" → ["ravi"]). */
export function nameWords(s) {
  // \p{M}: a Tamil or Hindi name keeps its vowel signs ("ரவி" stays one word).
  const w = String(s || '').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  while (w.length > 1 && TITLES.has(w[0])) w.shift();
  return w;
}

/** The same name, whatever the case, the punctuation or a title in front ("dr ravi shankar" = "Dr. Ravi Shankar"). */
export const sameName = (a, b) => {
  const x = nameWords(a).join(' ');
  return !!x && x === nameWords(b).join(' ');
};

/**
 * Customers matching what was said: by name, company or phone; exact names first. Speech and typing
 * drop the dots and titles ("mr vikram singh" for "Mr. Vikram Singh"), so the words are matched in
 * order with any spaces or punctuation between them.
 */
export async function findCustomers(ctx, q, limit = 5) {
  const words = String(q || '').trim();
  if (!words) return [];
  const digits = words.replace(/\D/g, '');
  const parts = nameWords(words);
  const rx = new RegExp(parts.length ? parts.map(escapeRegex).join("[\\s.,'’&()/-]+") : escapeRegex(words), 'i');
  const or = [{ name: rx }, { company: rx }];
  if (digits.length >= 6) or.push({ phone: new RegExp(escapeRegex(digits.slice(-10))) });
  const rows = await Customer.find({ tenantId: ctx.tenantId, $or: or }).sort({ updatedAt: -1 }).limit(20).select('name company phone city').lean();
  const exact = (c) => sameName(c.name, words) || sameName(c.company, words);
  return rows.sort((a, b) => Number(exact(b)) - Number(exact(a))).slice(0, limit);
}

export const customerLine = (c) => [c.company && c.company !== c.name ? c.company : null, c.phone, c.city].filter(Boolean).join(' · ');

/** YYYY-MM-DD plus n days. */
export const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

/** "23 Dec" for a YYYY-MM-DD or a Date, in India. */
export const shortDate = (d) => new Date(typeof d === 'string' ? `${d}T00:00:00+05:30` : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });

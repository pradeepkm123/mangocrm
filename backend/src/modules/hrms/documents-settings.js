import mongoose from 'mongoose';
import { ApiError } from '../../utils/errors.js';
import { getSetting, setSetting } from '../../services/settings.service.js';
import { audit, diff } from '../../services/audit.service.js';
import { getBillingSettings } from '../billing-plus/settings.js';
import { today, refreshHr } from './common.js';
import { DOC_TYPES, typeOf, DEFAULT_REQUIRED, REQUIRABLE_TYPES, DOC_LIMITS } from './documents-catalog.js';
import { EmployeeDocument, DocumentCounter } from './documents-models.js';

/**
 * The company's choices for its letters (settings key `hrms.letters`): who signs and whether the signature
 * picture (the one in the billing settings) is placed, the reference number format of each type, the document
 * types every employee must have, and how many days ahead an expiring paper is flagged. Nothing here is
 * hardcoded policy: the defaults below are only where a company starts.
 */
export const LETTERS_KEY = 'hrms.letters';

/** `{year}` the four-digit year, `{yy}` its last two digits, `{seq}` the running number, `{seq:4}` padded to four digits. */
export const FORMAT_TOKENS = ['{year}', '{yy}', '{seq}', '{seq:N}'];
const FORMAT_SHAPE = /^[A-Za-z0-9/_.{}:-]+$/;

export const defaultFormat = (type) => {
  const prefix = typeOf(type)?.prefix;
  return prefix ? `${prefix}/{year}/{seq:4}` : null;
};

/** The reference formats every type with a series has, a company's own where it set one. */
const effectiveFormats = (own = {}) => Object.fromEntries(DOC_TYPES.filter((t) => t.prefix).map((t) => [t.key, own[t.key] || defaultFormat(t.key)]));

/** Why a format cannot be used, or null. */
export function formatProblem(format) {
  if (typeof format !== 'string' || !format) return 'Write a format such as OFR/{year}/{seq:4}';
  if (format.length > DOC_LIMITS.format) return `A format is up to ${DOC_LIMITS.format} characters`;
  if (!FORMAT_SHAPE.test(format)) return 'A format uses letters, digits and / - _ . only, besides the tokens';
  const tokens = format.match(/\{[^{}]*\}/g) || [];
  for (const t of tokens) {
    if (!/^\{(year|yy|seq|seq:[1-8])\}$/.test(t)) return `${t} is not a token. Use {year}, {yy}, {seq} or {seq:4}`;
  }
  if (format.replace(/\{[^{}]*\}/g, '').match(/[{}]/)) return 'A { or } is not closed';
  const seq = tokens.filter((t) => t.startsWith('{seq'));
  if (seq.length !== 1) return 'A format has exactly one {seq} (the running number)';
  if (tokens.filter((t) => t === '{year}').length > 1 || tokens.filter((t) => t === '{yy}').length > 1) return 'Use {year} or {yy} once';
  return null;
}

/** A reference number from a format. */
export function formatReference(format, { year, seq }) {
  return format
    .replace(/\{year\}/g, String(year))
    .replace(/\{yy\}/g, String(year).slice(-2))
    .replace(/\{seq:(\d)\}/g, (_m, n) => String(seq).padStart(Number(n), '0'))
    .replace(/\{seq\}/g, String(seq));
}

/** A series restarts each year when the format has a year in it; otherwise it runs on. */
const scopeOf = (format, year) => (/\{(year|yy)\}/.test(format) ? String(year) : 'all');

export async function getLettersSettings(ctx) {
  const s = await getSetting(ctx, LETTERS_KEY, {});
  const required = Array.isArray(s.requiredTypes) ? s.requiredTypes.filter((t) => REQUIRABLE_TYPES.includes(t)) : DEFAULT_REQUIRED;
  return {
    signatoryName: s.signatoryName || '',
    signatoryTitle: s.signatoryTitle || '',
    placeSignature: s.placeSignature === true,
    referenceFormats: effectiveFormats(s.referenceFormats),
    requiredTypes: required,
    expiryWarnDays: Number.isInteger(s.expiryWarnDays) ? s.expiryWarnDays : 30,
  };
}

/** What the settings page shows: the settings, the types, the tokens, an example of each format and whether a signature picture exists. */
export async function lettersSettingsView(ctx) {
  const s = await getLettersSettings(ctx);
  const year = Number(today().slice(0, 4));
  const billing = await getBillingSettings(ctx);
  return {
    ...s,
    signatureAvailable: Boolean(billing.signatureId),
    tokens: FORMAT_TOKENS,
    types: DOC_TYPES.map((t) => ({ key: t.key, label: t.label, how: t.how, salary: Boolean(t.salary), hasSeries: Boolean(t.prefix), requirable: REQUIRABLE_TYPES.includes(t.key) })),
    // Illustrations only: no number is taken from a series to show them.
    examples: Object.fromEntries(Object.entries(s.referenceFormats).map(([k, f]) => [k, formatReference(f, { year, seq: 1 })])),
  };
}

export async function saveLettersSettings(ctx, input) {
  const before = await getLettersSettings(ctx);
  const own = {};
  for (const [type, format] of Object.entries(before.referenceFormats)) if (format !== defaultFormat(type)) own[type] = format;
  for (const [type, format] of Object.entries(input.referenceFormats || {})) {
    if (!typeOf(type)?.prefix) throw ApiError.badRequest(`${type} has no reference number series`);
    if (format === '' || format === null || format === defaultFormat(type)) { delete own[type]; continue; }
    const problem = formatProblem(format);
    if (problem) throw new ApiError(422, 'VALIDATION_ERROR', `${typeOf(type).label}: ${problem}`, { formErrors: [], fieldErrors: { referenceFormats: [`${typeOf(type).label}: ${problem}`] } });
    own[type] = format;
  }
  const next = {
    signatoryName: input.signatoryName ?? before.signatoryName,
    signatoryTitle: input.signatoryTitle ?? before.signatoryTitle,
    placeSignature: input.placeSignature ?? before.placeSignature,
    referenceFormats: own,
    requiredTypes: input.requiredTypes ? [...new Set(input.requiredTypes)] : before.requiredTypes,
    expiryWarnDays: input.expiryWarnDays ?? before.expiryWarnDays,
  };
  await setSetting(ctx, LETTERS_KEY, next);
  const after = await getLettersSettings(ctx);
  const changes = diff(
    { ...before, referenceFormats: JSON.stringify(before.referenceFormats), requiredTypes: before.requiredTypes.join(',') },
    { ...after, referenceFormats: JSON.stringify(after.referenceFormats), requiredTypes: after.requiredTypes.join(',') },
    ['signatoryName', 'signatoryTitle', 'placeSignature', 'referenceFormats', 'requiredTypes', 'expiryWarnDays'],
  );
  await audit(ctx, 'hrms.letters.settings', { entity: 'Setting', summary: 'Changed the letter settings (signatory, reference numbers, required documents)', changes });
  await refreshHr(ctx);
  return lettersSettingsView(ctx);
}

/**
 * The next reference number of a type's series, taken with one atomic update, so two letters made at the
 * same moment never share a number. A number already used in the company (a format changed in the middle of
 * a year) is skipped.
 */
export async function nextReference(ctx, type) {
  const settings = await getLettersSettings(ctx);
  const format = settings.referenceFormats[type];
  if (!format) throw ApiError.badRequest(`${typeOf(type)?.label || type} has no reference number series`);
  const year = Number(today().slice(0, 4));
  const scope = scopeOf(format, year);
  for (let i = 0; i < 50; i += 1) {
    const take = () => DocumentCounter.findOneAndUpdate({ tenantId: ctx.tenantId, type, scope }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });
    // Two first-ever requests can both try to create the row: the loser of that race simply asks again.
    const row = await take().catch((err) => { if (err?.code === 11000) return take(); throw err; });
    const referenceNo = formatReference(format, { year, seq: row.seq });
    if (!(await EmployeeDocument.exists({ tenantId: ctx.tenantId, referenceNo }))) return referenceNo;
  }
  throw ApiError.conflict('Could not find a free reference number. Check the reference format in the letter settings.');
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs `fn` while holding a short lock of the company (one row of DocumentCounter, type `lock:<name>`), so that two
 * requests made at the same moment cannot both pass a check and then both write (an employee code is one person's).
 * The lock is taken with one atomic update that matches only a row nobody holds; a second request waits a moment and
 * tries again, and gives up with 409 after `waitMs`. A lock whose holder died frees itself after `ttlMs`.
 */
export async function withLock(ctx, name, fn, { ttlMs = 15_000, waitMs = 8_000 } = {}) {
  const token = new mongoose.Types.ObjectId().toString();
  const key = { tenantId: ctx.tenantId, type: `lock:${name}`, scope: 'all' };
  const take = () => DocumentCounter.findOneAndUpdate(
    { ...key, $or: [{ lockedUntil: null }, { lockedUntil: { $lt: new Date() } }] },
    { $set: { lockedUntil: new Date(Date.now() + ttlMs), lockToken: token } },
    { upsert: true, returnDocument: 'after' },
  ).then(() => true, (err) => { if (err?.code === 11000) return false; throw err; }); // the row exists and someone holds it
  const until = Date.now() + waitMs;
  let held = await take();
  while (!held) {
    if (Date.now() > until) throw ApiError.conflict('Another change of the same kind is being saved. Try again in a moment.');
    await sleep(20 + Math.floor(Math.random() * 40));
    held = await take();
  }
  try {
    return await fn();
  } finally {
    await DocumentCounter.updateOne({ ...key, lockToken: token }, { $set: { lockedUntil: null } }).catch(() => {});
  }
}

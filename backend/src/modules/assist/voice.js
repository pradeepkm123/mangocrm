import { z } from 'zod';
import { User } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { encrypt, decrypt } from '../../utils/crypto.js';
import { audit } from '../../services/audit.service.js';
import { MangoVoice } from './models.js';
import { mangoSettings } from './mango.js';

/**
 * Voice profiles for voice mode (the web app's help/voiceprint.ts makes the prints). A print is 40
 * numbers: 19 cepstral means, 19 spreads, pitch level and range. Matching uses the cepstral means
 * and the pitch; the limit for the means comes from how far the person's own readings were from each
 * other at enrolment (within 4.5–6.5), the pitch limit is fixed.
 *
 * Not authentication: it only decides whether voice mode answers. Signing in, and the password for
 * money actions, are unchanged.
 */
export const PRINT_DIMS = 40;
const MEANS = [0, 19];
const PITCH = [38, 40];
const PITCH_LIMIT = 0.35;

const print = z.array(z.number().finite().min(-1000).max(1000)).length(PRINT_DIMS);
export const enrollBody = z.object({
  prints: z.array(print).min(3).max(6),
  consent: z.literal(true, { error: 'Please agree to keeping your voice profile first' }),
  lock: z.boolean().default(true),
}).strict();
export const checkBody = z.object({ print }).strict();
export const lockBody = z.object({ lock: z.boolean() }).strict();

const avg = (ps) => ps[0].map((_, k) => ps.reduce((a, p) => a + p[k], 0) / ps.length);
const dist = (a, b, [from, to]) => Math.sqrt(a.slice(from, to).reduce((s, v, k) => s + (v - b[from + k]) ** 2, 0) / (to - from));

/** Who may keep a voice profile: people who manage settings, and everyone when the company allows it. */
async function mayEnroll(ctx) {
  return can(ctx, 'settings.manage') || (await mangoSettings(ctx)).employeeVoices;
}

export async function voiceStatus(ctx) {
  const v = await MangoVoice.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }).lean();
  return { allowed: await mayEnroll(ctx), enrolled: !!v, lock: v?.lock ?? false, samples: v?.samples ?? 0, consentAt: v?.consentAt ?? null, updatedAt: v?.updatedAt ?? null };
}

export async function enroll(ctx, { prints, lock }) {
  if (!(await mayEnroll(ctx))) throw ApiError.forbidden('Your company has not turned on voice profiles for employees');
  const mean = avg(prints);
  // How far each reading is from the others: the person's own variation.
  const own = Math.max(...prints.map((p, i) => dist(p, avg(prints.filter((_, j) => j !== i)), MEANS)));
  const pitchSpread = Math.max(...prints.map((p) => dist(p, mean, PITCH)));
  if (own > 8 || pitchSpread > 0.5) throw ApiError.badRequest('Your readings sounded too different from each other. Try again in a quiet place, at the same distance from the microphone.');
  const limit = Math.min(6.5, Math.max(4.5, 1.3 * own));
  const profile = encrypt(JSON.stringify({ v: 1, mean, limit }));
  const at = new Date();
  await MangoVoice.findOneAndUpdate(
    { tenantId: ctx.tenantId, userId: ctx.userId },
    { $set: { profile, version: 1, samples: prints.length, lock, consentAt: at }, $setOnInsert: { tenantId: ctx.tenantId, userId: ctx.userId } },
    { upsert: true },
  );
  await audit(ctx, 'mango.voice_enrolled', { entity: 'User', entityId: ctx.userId, summary: 'Set up a Mango voice profile' });
  return voiceStatus(ctx);
}

/** Does this print sound like the person's profile? { enrolled, match }. */
export async function checkVoice(ctx, { print: p }) {
  const v = await MangoVoice.findOne({ tenantId: ctx.tenantId, userId: ctx.userId }).select('+profile').lean();
  if (!v || !(await mayEnroll(ctx))) return { enrolled: false, match: true };
  const { mean, limit } = JSON.parse(decrypt(v.profile));
  return { enrolled: true, match: dist(p, mean, MEANS) <= limit && dist(p, mean, PITCH) <= PITCH_LIMIT };
}

export async function setLock(ctx, { lock }) {
  const v = await MangoVoice.findOneAndUpdate({ tenantId: ctx.tenantId, userId: ctx.userId }, { $set: { lock } }, { returnDocument: 'after' });
  if (!v) throw ApiError.notFound('You have no voice profile');
  return voiceStatus(ctx);
}

/** Deletes a voice profile: one's own, or (managing settings) an employee's. Nothing of it is kept. */
export async function removeVoice(ctx, userId = ctx.userId) {
  const own = String(userId) === String(ctx.userId);
  if (!own && !can(ctx, 'settings.manage')) throw ApiError.forbidden();
  const r = await MangoVoice.deleteOne({ tenantId: ctx.tenantId, userId });
  if (!r.deletedCount) throw ApiError.notFound('There is no voice profile to delete');
  await audit(ctx, 'mango.voice_deleted', { entity: 'User', entityId: userId, summary: own ? 'Deleted their Mango voice profile' : 'Deleted an employee’s Mango voice profile' });
  return own ? voiceStatus(ctx) : { ok: true };
}

/** For people who manage settings: who has a voice profile (names and dates only). */
export async function voiceProfiles(ctx) {
  if (!can(ctx, 'settings.manage')) throw ApiError.forbidden();
  const list = await MangoVoice.find({ tenantId: ctx.tenantId }).sort({ updatedAt: -1 }).lean();
  const people = await User.find({ tenantId: ctx.tenantId, _id: { $in: list.map((v) => v.userId) } }).select('name').setOptions({ withDeleted: true }).lean();
  const name = new Map(people.map((u) => [String(u._id), u.name]));
  return list.map((v) => ({ userId: String(v.userId), name: name.get(String(v.userId)) || 'Former user', lock: v.lock, updatedAt: v.updatedAt }));
}

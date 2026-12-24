import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import env from '../../config/env.js';
import { User } from '../../models/index.js';
import { can } from '../../middleware/auth.js';
import { ApiError } from '../../utils/errors.js';
import { audit } from '../../services/audit.service.js';
import { getSetting, setSetting } from '../../services/settings.service.js';

/**
 * Mango's company settings and its autonomy levels.
 *
 *   0  answer general questions                        nothing needed
 *   1  read business data the person may see            their login
 *   2  open pages and fill forms                         their login
 *   3  create customers, leads, tickets, to-dos          the person says yes
 *   4  change money records, approve credit              yes + their password again (5 minutes)
 *   5  run approved workflows by itself (follow up delegated to-dos, the morning briefing)
 *
 * `maxLevel` is the highest level the company allows (Settings → Mango AI). Every action also needs
 * the person's own permission for it, exactly as on its page: a level never grants access.
 */
export const KEY = 'mango.settings';
export const LEVELS = [0, 1, 2, 3, 4, 5];

/** Mango's agents, one per department (skills.js checks every skill names one of these). */
export const AGENTS = ['crm', 'sales', 'finance', 'purchase', 'hr', 'inventory', 'service', 'tasks', 'exec', 'memory'];

export const DEFAULTS = {
  maxLevel: 3,
  // A lower level for one agent ({ crm: 1 }), or for one action ([{ id: 'finance.payment', level: 0 }]),
  // under `maxLevel`. Never higher.
  agents: {},
  skills: [],
  // The pause switch: everything back to level 0 at once, and Mango's background work stops.
  paused: false,
  // Each morning at `time`, people who manage settings get their business summary as a notification.
  briefing: { on: false, time: '09:00' },
  // People may turn on "Hey Mango" (listening while MangoFlo is open).
  handsFree: true,
  // Voice profiles: the Super Admin's own, or employees' too.
  employeeVoices: false,
};

const level = z.number().int().min(0).max(5);
export const settingsBody = z.object({
  maxLevel: level.optional(),
  agents: z.partialRecord(z.enum(AGENTS), level.nullable()).optional(),
  // A list, not an object: skill ids have a dot, and request keys with dots are removed (sanitize).
  // Each entry replaces that action's level; level null takes it away.
  skills: z.array(z.object({ id: z.string().regex(/^[a-z]+\.[a-z]+$/).max(40), level: level.nullable() }).strict()).max(100).optional(),
  paused: z.boolean().optional(),
  briefing: z.object({ on: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 09:00') }).strict().optional(),
  handsFree: z.boolean().optional(),
  employeeVoices: z.boolean().optional(),
}).strict();

/** Only real levels, for known agents (an old or hand-edited setting cannot widen anything). */
const levels = (o, keep) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => keep(k) && LEVELS.includes(v)));

// Skill ids have a dot, so the per-action levels are a list of { id, level }, stored and sent.
const SKILL_ID = /^[a-z]+\.[a-z]+$/;
const skillLevels = (list) => (Array.isArray(list) ? list : [])
  .filter((x) => x && typeof x.id === 'string' && SKILL_ID.test(x.id) && LEVELS.includes(x.level))
  .map((x) => ({ id: x.id, level: x.level }));

export async function mangoSettings(ctx) {
  const s = await getSetting(ctx, KEY, {});
  return {
    maxLevel: LEVELS.includes(s.maxLevel) ? s.maxLevel : DEFAULTS.maxLevel,
    agents: levels(s.agents, (k) => AGENTS.includes(k)),
    skills: skillLevels(s.skills),
    paused: s.paused === true,
    briefing: { ...DEFAULTS.briefing, ...(s.briefing || {}) },
    handsFree: s.handsFree ?? DEFAULTS.handsFree,
    employeeVoices: s.employeeVoices ?? DEFAULTS.employeeVoices,
  };
}

/**
 * The level Mango may use for one skill ({ id, agent }), or for an agent's area when `skill` has no
 * id: the company's level, lowered by that agent's and that action's own level. Paused: 0.
 */
const actionLevel = (s, id) => (id ? s.skills.find((x) => x.id === id)?.level : undefined);

export function levelFor(s, skill = {}) {
  if (s.paused) return 0;
  return Math.min(s.maxLevel, s.agents[skill.agent] ?? 5, actionLevel(s, skill.id) ?? 5);
}

/** Refuses with the reason when `need` is above what the company allows here. */
export function needLevel(s, need, skill = {}) {
  const have = levelFor(s, skill);
  if (need <= have) return;
  if (s.paused) throw new ApiError(403, 'MANGO_PAUSED', 'Mango is paused for this company (Settings → Mango AI).');
  if (have === 0 && s.maxLevel === 0) throw new ApiError(403, 'MANGO_LEVEL', 'Mango’s business actions are switched off for this company (Settings → Mango AI).');
  const own = actionLevel(s, skill.id);
  const where = own != null && own < Math.min(s.maxLevel, s.agents[skill.agent] ?? 5)
    ? 'for this action'
    : s.agents[skill.agent] != null && s.agents[skill.agent] < s.maxLevel ? `for its ${skill.agent} agent` : '';
  throw new ApiError(403, 'MANGO_LEVEL', `Your company lets Mango go up to level ${have}${where ? ` ${where}` : ''}, and this needs level ${need} (Settings → Mango AI).`);
}

export async function saveSettings(ctx, body) {
  if (!can(ctx, 'settings.manage')) throw ApiError.forbidden();
  const before = await mangoSettings(ctx);
  // A level of null takes that agent's or action's own level away (back to the company's).
  const merged = (old, add) => Object.fromEntries(Object.entries({ ...old, ...(add || {}) }).filter(([, v]) => v != null));
  const skills = new Map(before.skills.map((x) => [x.id, x.level]));
  for (const x of body.skills || []) {
    if (x.level == null) skills.delete(x.id);
    else skills.set(x.id, x.level);
  }
  const next = {
    ...before, ...body,
    agents: merged(before.agents, body.agents),
    skills: [...skills].map(([id, lv]) => ({ id, level: lv })),
    briefing: { ...before.briefing, ...(body.briefing || {}) },
  };
  await setSetting(ctx, KEY, next, { merge: false });
  const changes = Object.keys(body).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(next[k]));
  if (changes.length) {
    const summary = body.paused === true && !before.paused ? 'Paused Mango AI'
      : body.paused === false && before.paused ? 'Resumed Mango AI'
        : `Changed Mango AI settings: ${changes.join(', ')}`;
    await audit(ctx, 'mango.settings', { entity: 'Setting', summary, changes: Object.fromEntries(changes.map((k) => [k, { from: before[k], to: next[k] }])) });
  }
  return next;
}

// ---------------------------------------------------------------- password again (level 4)

const STEP_UP_MINUTES = 5;
const PURPOSE = 'mango.stepup';
// Its own key (derived from the access-token secret), so this token can never pass as a sign-in token.
const stepUpKey = () => crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update(PURPOSE).digest();
/** Failed tries per person: 5 in 15 minutes, then a wait (kept in memory, like the other limits). */
const tries = new Map();
const LIMIT = 5;
const WINDOW = 15 * 60_000;

function tooMany(userId) {
  const now = Date.now();
  const t = (tries.get(userId) || []).filter((at) => now - at < WINDOW);
  tries.set(userId, t);
  return t.length >= LIMIT;
}

/** The person's password again: a token for level-4 actions, valid for 5 minutes. */
export async function stepUp(ctx, { password }) {
  const id = String(ctx.userId);
  if (tooMany(id)) throw new ApiError(429, 'RATE_LIMITED', 'Too many wrong passwords. Wait a few minutes and try again.');
  const user = await User.findOne({ _id: ctx.userId, tenantId: ctx.tenantId });
  if (!user?.passwordHash) throw ApiError.badRequest('Your account has no password. Set one in your profile first.');
  const okPw = await bcrypt.compare(password, user.passwordHash);
  if (!okPw) {
    tries.get(id).push(Date.now());
    await audit(ctx, 'mango.stepup_failed', { entity: 'User', entityId: ctx.userId, summary: 'Wrong password when confirming a Mango action' });
    throw ApiError.badRequest('That password is not right.');
  }
  tries.delete(id);
  const token = jwt.sign({ purpose: PURPOSE, tid: String(ctx.tenantId) }, stepUpKey(), { algorithm: 'HS256', subject: id, expiresIn: `${STEP_UP_MINUTES}m` });
  return { token, until: new Date(Date.now() + STEP_UP_MINUTES * 60_000).toISOString() };
}

/** True when the token is this person's, for Mango, and not expired. */
export function stepUpValid(ctx, token) {
  if (!token) return false;
  try {
    const p = jwt.verify(token, stepUpKey(), { algorithms: ['HS256'] });
    return p.purpose === PURPOSE && p.sub === String(ctx.userId) && p.tid === String(ctx.tenantId);
  } catch {
    return false;
  }
}

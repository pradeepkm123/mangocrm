import { Setting } from '../models/index.js';
import { encrypt, decrypt } from '../utils/crypto.js';

/**
 * Module settings: one JSON document per (tenant, key[, user]).
 * Keys are namespaced by module, e.g. `attendance.office`, `whatsapp.cloud`, `mail.account`.
 * Secrets (API tokens, passwords) are stored encrypted in a separate field and are only
 * returned by getSecret() — never by getSetting() or in API responses.
 */
export async function getSetting(ctx, key, defaults = {}, { userId = null } = {}) {
  const s = await Setting.findOne({ tenantId: ctx.tenantId, key, userId });
  return { ...defaults, ...(s?.value || {}) };
}

export async function setSetting(ctx, key, value, { userId = null, merge = true } = {}) {
  const prev = merge ? await getSetting(ctx, key, {}, { userId }) : {};
  const next = { ...prev, ...value };
  await Setting.findOneAndUpdate({ tenantId: ctx.tenantId, key, userId }, { $set: { value: next } }, { upsert: true, setDefaultsOnInsert: true });
  return next;
}

export async function hasSecret(ctx, key, { userId = null } = {}) {
  const s = await Setting.findOne({ tenantId: ctx.tenantId, key, userId }).select('+secret');
  return Boolean(s?.secret);
}

/** Store a secret object (JSON) encrypted at rest. Pass null to remove it. */
export async function setSecret(ctx, key, secret, { userId = null } = {}) {
  const update = secret == null ? { $unset: { secret: 1 } } : { $set: { secret: encrypt(JSON.stringify(secret)) } };
  await Setting.findOneAndUpdate({ tenantId: ctx.tenantId, key, userId }, update, { upsert: true, setDefaultsOnInsert: true });
}

export async function getSecret(ctx, key, { userId = null } = {}) {
  const s = await Setting.findOne({ tenantId: ctx.tenantId, key, userId }).select('+secret');
  return s?.secret ? JSON.parse(decrypt(s.secret)) : null;
}

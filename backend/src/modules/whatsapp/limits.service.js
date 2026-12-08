import { ApiError } from '../../utils/errors.js';
import { can } from '../../middleware/auth.js';
import { resolveRange } from '../../services/helpers.js';
import { WaMessage, WaCampaign, WaRecipient } from './model.js';
import { loadSettings, DEFAULT_MONTHLY_LIMIT } from './config.js';

/**
 * CRM safety limits for paid WhatsApp messages, per calendar month (IST). Both limits come from the
 * WhatsApp settings (`bulkMonthlyLimit`, `templateMonthlyLimit`); usage is counted from stored
 * messages, so the numbers are always the database's.
 *   bulk     → messages of bulk campaigns (template or free text)
 *   template → template messages, from chats, tests and campaigns
 * People still waiting in a running or scheduled campaign are reserved, so two campaigns cannot
 * both claim the same allowance.
 */
const COUNTED = ['sending', 'sent', 'delivered', 'read'];
const fmt = (n) => Number(n).toLocaleString('en-IN');

const limitOf = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.floor(Number(v)) : DEFAULT_MONTHLY_LIMIT);

export async function monthlyUsage(ctx, settings) {
  settings ||= await loadSettings(ctx);
  const { from, to, fromYmd, toYmd } = resolveRange({ range: 'month' });
  const base = { tenantId: ctx.tenantId, direction: 'out', status: { $in: COUNTED }, createdAt: { $gte: from, $lt: to } };
  const [bulkSent, templateSent, active] = await Promise.all([
    WaMessage.countDocuments({ ...base, campaignId: { $ne: null } }),
    WaMessage.countDocuments({ ...base, type: 'template' }),
    WaCampaign.find({ tenantId: ctx.tenantId, status: { $in: ['sending', 'scheduled'] } }).select('_id kind'),
  ]);
  let bulkReserved = 0;
  let templateReserved = 0;
  if (active.length) {
    const waiting = await WaRecipient.aggregate([
      { $match: { tenantId: ctx.tenantId, campaignId: { $in: active.map((c) => c._id) }, status: 'queued' } },
      { $group: { _id: '$campaignId', n: { $sum: 1 } } },
    ]);
    for (const w of waiting) {
      bulkReserved += w.n;
      if (active.find((c) => String(c._id) === String(w._id))?.kind !== 'text') templateReserved += w.n;
    }
  }
  const part = (limit, sent, reserved) => ({ limit, sent, reserved, left: Math.max(0, limit - sent - reserved) });
  const next = new Date(Date.parse(`${toYmd}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
  return {
    month: fromYmd.slice(0, 7),
    resetsOn: next,
    bulk: part(limitOf(settings.bulkMonthlyLimit), bulkSent, bulkReserved),
    template: part(limitOf(settings.templateMonthlyLimit), templateSent, templateReserved),
  };
}

/** GET /whatsapp/limits */
export async function limits(ctx) {
  return { ...(await monthlyUsage(ctx)), canEdit: can(ctx, 'whatsapp.manage') };
}

const resetText = (u) => new Date(`${u.resetsOn}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Refuse a send of `n` template messages beyond this month's template limit. */
export async function assertTemplateAllowance(ctx, n = 1, usage) {
  const u = usage || (await monthlyUsage(ctx));
  if (u.template.left < n) {
    throw new ApiError(409, 'TEMPLATE_LIMIT', u.template.left
      ? `Only ${fmt(u.template.left)} of this month’s ${fmt(u.template.limit)} template messages are left, but this needs ${fmt(n)}. An administrator can raise the limit in WhatsApp settings → Limits; it counts again from ${resetText(u)}.`
      : `This month’s limit of ${fmt(u.template.limit)} template messages is used up. An administrator can raise it in WhatsApp settings → Limits; it counts again from ${resetText(u)}.`,
    { limit: u.template.limit, left: u.template.left, needed: n });
  }
  return u;
}

/** Refuse a campaign of `n` people beyond this month's bulk limit (and the template limit for template campaigns). */
export async function assertBulkAllowance(ctx, n, kind = 'template', usage) {
  const u = usage || (await monthlyUsage(ctx));
  if (u.bulk.left < n) {
    throw new ApiError(409, 'BULK_LIMIT', `This campaign needs ${fmt(n)} messages, but only ${fmt(u.bulk.left)} of this month’s ${fmt(u.bulk.limit)} bulk messages are left. Choose fewer people, or ask an administrator to raise the limit in WhatsApp settings → Limits. It counts again from ${resetText(u)}.`,
      { limit: u.bulk.limit, left: u.bulk.left, needed: n });
  }
  if (kind !== 'text') await assertTemplateAllowance(ctx, n, u);
  return u;
}

import { logger } from '../../utils/logger.js';
import { WaHookEvent, WaNumber } from './model.js';

/**
 * "Last messages from Meta" in WhatsApp setup: what the webhook really received, so an admin can
 * see that Meta is reaching the CRM. Rows are written only by the webhook handler — never seeded,
 * never invented. The log is capped per organization; the oldest rows are dropped.
 */
export const KEEP_EVENTS = 50;
const MAX_PER_CALL = 20; // one webhook call can batch many updates; keep the log readable
const REJECT_EVERY_MS = 60_000; // log at most one refused call a minute (the URL is public)

const tail = (phone) => {
  const d = String(phone ?? '').replace(/\D/g, '');
  return d ? d.slice(-4) : undefined;
};
const clip = (s, n = 200) => (s == null ? undefined : String(s).slice(0, n));

/** Log rows for one signed webhook payload (Meta's `entry[].changes[]`). */
export function eventsFromPayload(payload) {
  const rows = [];
  for (const entry of payload?.entry || []) {
    for (const change of entry?.changes || []) {
      const v = change?.value || {};
      if (change?.field === 'messages') {
        const phoneNumberId = clip(v.metadata?.phone_number_id, 40);
        for (const m of v.messages || []) rows.push({ kind: 'message', phoneNumberId, type: clip(m?.type, 30), phoneTail: tail(m?.from) });
        for (const s of v.statuses || []) {
          const failed = s?.status === 'failed';
          rows.push({ kind: 'status', ok: !failed, phoneNumberId, type: clip(s?.status, 30), phoneTail: tail(s?.recipient_id), detail: failed ? clip(s?.errors?.[0]?.title || s?.errors?.[0]?.message || 'Message failed') : undefined });
        }
        if (!v.messages?.length && !v.statuses?.length) {
          rows.push({ kind: 'other', ok: !v.errors?.length, phoneNumberId, type: 'messages', detail: clip(v.errors?.[0]?.title || 'An update without messages or statuses') });
        }
      } else if (change?.field === 'message_template_status_update') {
        rows.push({ kind: 'template', type: clip(v.event, 30), detail: clip(`${v.message_template_name || 'Template'}: ${String(v.event || 'updated').toLowerCase()}${v.reason && v.reason !== 'NONE' ? ` (${v.reason})` : ''}`) });
      } else {
        rows.push({ kind: 'other', type: clip(change?.field, 30), detail: clip(`Webhook field “${change?.field || 'unknown'}”`) });
      }
    }
  }
  return rows.slice(0, MAX_PER_CALL);
}

/** Store rows (with the number's name at that moment) and drop the oldest beyond KEEP_EVENTS. */
export async function logEvents(ctx, rows, { keep = KEEP_EVENTS } = {}) {
  if (!rows.length) return 0;
  try {
    const ids = [...new Set(rows.map((r) => r.phoneNumberId).filter(Boolean))];
    const numbers = ids.length ? await WaNumber.find({ tenantId: ctx.tenantId, phoneNumberId: { $in: ids } }).select('label phoneNumberId').lean() : [];
    const byId = new Map(numbers.map((n) => [n.phoneNumberId, n]));
    const at = new Date();
    await WaHookEvent.insertMany(rows.map((r) => {
      const n = r.phoneNumberId ? byId.get(r.phoneNumberId) : null;
      return { ...r, tenantId: ctx.tenantId, at, numberId: n?._id || null, numberLabel: n?.label };
    }));
    await capEvents(ctx, keep);
    return rows.length;
  } catch (err) {
    logger.warn({ err, tenantId: String(ctx.tenantId) }, 'WhatsApp webhook event log failed');
    return 0;
  }
}

/** A refused webhook call (bad signature or body), at most one a minute. */
export async function logRejected(ctx, detail) {
  try {
    const recent = await WaHookEvent.exists({ tenantId: ctx.tenantId, kind: 'rejected', at: { $gte: new Date(Date.now() - REJECT_EVERY_MS) } });
    if (recent) return 0;
  } catch (err) {
    logger.warn({ err }, 'WhatsApp webhook event log failed');
    return 0;
  }
  return logEvents(ctx, [{ kind: 'rejected', ok: false, detail: clip(detail) }]);
}

export async function capEvents(ctx, keep = KEEP_EVENTS) {
  const [cut] = await WaHookEvent.find({ tenantId: ctx.tenantId }).sort({ _id: -1 }).skip(keep).limit(1).select('_id').lean();
  if (cut) await WaHookEvent.deleteMany({ tenantId: ctx.tenantId, _id: { $lte: cut._id } });
}

export async function listEvents(ctx, { limit = KEEP_EVENTS } = {}) {
  const rows = await WaHookEvent.find({ tenantId: ctx.tenantId }).sort({ _id: -1 }).limit(Math.min(limit, KEEP_EVENTS)).lean();
  return {
    keep: KEEP_EVENTS,
    items: rows.map((e) => ({
      id: String(e._id), kind: e.kind, ok: e.ok !== false, type: e.type || null,
      number: e.numberLabel || null, phoneNumberId: e.phoneNumberId || null,
      from: e.phoneTail ? `…${e.phoneTail}` : null, detail: e.detail || null, at: e.at,
    })),
  };
}

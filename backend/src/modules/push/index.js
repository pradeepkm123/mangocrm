import mongoose from 'mongoose';
import * as webpush from 'web-push';
import { z } from 'zod';
import env from '../../config/env.js';
import { applyCommon } from '../../models/plugins.js';
import { validate } from '../../middleware/common.js';
import { onNotify } from '../../services/notification.service.js';
import { ok } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { runWithTenant } from '../../utils/tenantContext.js';

/**
 * Web push: delivers bell notifications to the user's installed app / browser even when the
 * tab is closed. Needs VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY; without them the API reports
 * `configured: false` and nothing is sent.
 */
const subSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  endpoint: { type: String, required: true, maxlength: 1000 },
  keys: { p256dh: { type: String, required: true }, auth: { type: String, required: true } },
  userAgent: { type: String, maxlength: 300 },
  lastSuccessAt: Date,
}, { timestamps: true });
applyCommon(subSchema, { soft: false });
subSchema.index({ tenantId: 1, userId: 1 });
subSchema.index({ endpoint: 1 }, { unique: true });
export const PushSubscription = mongoose.model('PushSubscription', subSchema);

export const pushConfigured = () => Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
if (pushConfigured()) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);

/** Send to every device of the user; prune subscriptions the push service says are gone. */
export async function pushToUser(tenantId, userId, payload) {
  if (!pushConfigured()) return { sent: 0, configured: false };
  return runWithTenant(tenantId, async () => {
    const subs = await PushSubscription.find({ tenantId, userId });
    let sent = 0;
    for (const s of subs) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, JSON.stringify(payload), { TTL: 3600 });
        sent++;
        await PushSubscription.updateOne({ _id: s._id, tenantId }, { $set: { lastSuccessAt: new Date() } });
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) await PushSubscription.deleteOne({ _id: s._id, tenantId });
        else logger.warn({ status: err.statusCode }, 'web push failed');
      }
    }
    return { sent, configured: true };
  });
}

onNotify((n) => pushToUser(n.tenantId, n.userId, { title: n.title, body: n.body || '', link: n.link || '/', tag: n.type }));

const subscribeBody = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'Push endpoints must use https'),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
});
const unsubscribeBody = z.object({ endpoint: z.string().max(1000) });

export default {
  key: 'push',
  routes(r) {
    r.get('/push/key', (req, res) => ok(res, { configured: pushConfigured(), publicKey: pushConfigured() ? env.VAPID_PUBLIC_KEY : null }));
    r.post('/push/subscribe', validate({ body: subscribeBody }), async (req, res) => {
      if (!pushConfigured()) return ok(res, { subscribed: false, reason: 'Push notifications are not configured on the server' });
      const { endpoint, keys } = req.body;
      // An endpoint belongs to one browser profile; re-subscribing moves it to the current user.
      await PushSubscription.deleteOne({ endpoint }).setOptions({ crossTenant: true });
      await PushSubscription.create({ tenantId: req.ctx.tenantId, userId: req.ctx.userId, endpoint, keys, userAgent: String(req.get('user-agent') || '').slice(0, 300) });
      return ok(res, { subscribed: true }, undefined, 201);
    });
    r.post('/push/unsubscribe', validate({ body: unsubscribeBody }), async (req, res) => {
      await PushSubscription.deleteOne({ tenantId: req.ctx.tenantId, userId: req.ctx.userId, endpoint: req.body.endpoint });
      res.status(204).end();
    });
    r.post('/push/test', async (req, res) => ok(res, await pushToUser(req.ctx.tenantId, req.ctx.userId, { title: 'Test notification', body: 'Push notifications work on this device.', link: '/profile' })));
  },
};

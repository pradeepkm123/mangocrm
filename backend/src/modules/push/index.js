import mongoose from 'mongoose';
import * as webpush from 'web-push';
import { z } from 'zod';
import env from '../../config/env.js';
import { applyCommon } from '../../models/plugins.js';
import { validate } from '../../middleware/common.js';
import { onNotify, onLoginEnded } from '../../services/notification.service.js';
import { loginIsLive } from '../../services/notification-guard.js';
import { ok } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { runWithTenant } from '../../utils/tenantContext.js';
import { fcmConfigured, sendFcm } from './fcm.js';

/**
 * Web push: delivers bell notifications to the user's installed app / browser even when the
 * tab is closed. Needs VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY; without them the API reports
 * `configured: false` and nothing is sent.
 * The Android app gets the same notifications through Firebase (PushDevice below, ./fcm.js).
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

/** Android app phones (Firebase Cloud Messaging tokens). A token belongs to one phone and one person at a time. */
const deviceSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  token: { type: String, required: true, maxlength: 4096 },
  platform: { type: String, enum: ['android'], default: 'android' },
  appVersion: { type: String, maxlength: 40 },
  lastSuccessAt: Date,
}, { timestamps: true });
applyCommon(deviceSchema, { soft: false });
deviceSchema.index({ tenantId: 1, userId: 1 });
deviceSchema.index({ token: 1 }, { unique: true });
export const PushDevice = mongoose.model('PushDevice', deviceSchema);

export const pushConfigured = () => Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY);
if (pushConfigured()) webpush.setVapidDetails(env.VAPID_SUBJECT, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);

/** Send to every device of the user; prune subscriptions the push service says are gone. Callers outside notify() use pushToUser below. */
async function sendWeb(tenantId, userId, payload) {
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

/**
 * Web push to one login's browsers. Everything that is not a notification the guard already let through (the test button) comes
 * here, and is sent only if the login still exists in the company and is active.
 */
export async function pushToUser(tenantId, userId, payload) {
  if (!(await loginIsLive(tenantId, userId))) return { sent: 0, configured: pushConfigured() };
  return sendWeb(tenantId, userId, payload);
}

/**
 * What a phone is given for a notice. A notice of the HR module (type `hrms.` + anything: exit, settlement, assets, documents,
 * grievance, engage, access) names a person, a case number, an amount or a document in its title and body, and Firebase shows a
 * notification message on the lock screen in plain text, so the phone gets a generic title and a line that says where to read it. The
 * tag (the notice's type) and the link (an address inside the app, with ids only) are kept: a tap still opens the right page, and the
 * bell inside the app, behind the sign-in, holds the whole text. Nothing else changes.
 */
export const HR_PHONE_TITLE = 'HR update';
export const HR_PHONE_BODY = 'Open MangoFlo to read it';
export const phoneNotice = (payload) => (/^hrms\./.test(String(payload?.tag || ''))
  ? { title: HR_PHONE_TITLE, body: HR_PHONE_BODY, link: payload.link, tag: payload.tag }
  : payload);

/** Send to every Android phone of the user; forget tokens Firebase says are gone. */
async function sendPhones(tenantId, userId, payload) {
  if (!fcmConfigured()) return { sent: 0, configured: false };
  const notice = phoneNotice(payload);
  return runWithTenant(tenantId, async () => {
    const devices = await PushDevice.find({ tenantId, userId });
    let sent = 0;
    for (const d of devices) {
      try {
        const r = await sendFcm(d.token, notice);
        if (r.ok) {
          sent++;
          await PushDevice.updateOne({ _id: d._id, tenantId }, { $set: { lastSuccessAt: new Date() } });
        } else if (r.gone) {
          await PushDevice.deleteOne({ _id: d._id, tenantId });
        } else {
          logger.warn({ status: r.status, code: r.code }, 'phone push failed');
        }
      } catch (err) {
        logger.warn({ err: err.message }, 'phone push failed');
      }
    }
    return { sent, configured: true };
  });
}

/** Phone push to one login's Android phones, with the same check as pushToUser. */
export async function nativePushToUser(tenantId, userId, payload) {
  if (!(await loginIsLive(tenantId, userId))) return { sent: 0, configured: fcmConfigured() };
  return sendPhones(tenantId, userId, payload);
}

// A stored notification is one the guard has let through (notification.service.js notify): its devices are sent it at once.
onNotify((n) => sendWeb(n.tenantId, n.userId, { title: n.title, body: n.body || '', link: n.link || '/', tag: n.type }));
onNotify((n) => sendPhones(n.tenantId, n.userId, { title: n.title, body: n.body || '', link: n.link || '/', tag: n.type }));

// An account that is switched off or removed keeps no device: nothing is sent to it, and it is not handed to whoever signs in next.
onLoginEnded(async (tenantId, userId) => {
  await PushSubscription.deleteMany({ tenantId, userId });
  await PushDevice.deleteMany({ tenantId, userId });
});

const subscribeBody = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'Push endpoints must use https'),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
});
const unsubscribeBody = z.object({ endpoint: z.string().max(1000) });
const nativeToken = z.string().trim().min(20, 'Not a notification token').max(4096).regex(/^[\w:.-]+$/, 'Not a notification token');
const nativeBody = z.object({ token: nativeToken, platform: z.enum(['android']).default('android'), appVersion: z.string().trim().max(40).optional() });
const nativeUnregisterBody = z.object({ token: z.string().trim().max(4096) });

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
    // Android app (Firebase Cloud Messaging)
    r.get('/push/native', (req, res) => ok(res, { configured: fcmConfigured() }));
    r.post('/push/native', validate({ body: nativeBody }), async (req, res) => {
      if (!fcmConfigured()) return ok(res, { registered: false, reason: 'Phone notifications are not configured on the server' });
      const { token, platform, appVersion } = req.body;
      // A phone's token moves to whoever signs in on it now.
      await PushDevice.deleteOne({ token }).setOptions({ crossTenant: true });
      await PushDevice.create({ tenantId: req.ctx.tenantId, userId: req.ctx.userId, token, platform, appVersion });
      return ok(res, { registered: true }, undefined, 201);
    });
    r.post('/push/native/unregister', validate({ body: nativeUnregisterBody }), async (req, res) => {
      await PushDevice.deleteOne({ tenantId: req.ctx.tenantId, userId: req.ctx.userId, token: req.body.token });
      res.status(204).end();
    });
    r.post('/push/test', async (req, res) => {
      const payload = { title: 'Test notification', body: 'Push notifications work on this device.', link: '/profile' };
      const [web, phone] = await Promise.all([pushToUser(req.ctx.tenantId, req.ctx.userId, payload), nativePushToUser(req.ctx.tenantId, req.ctx.userId, payload)]);
      return ok(res, { sent: web.sent + phone.sent, configured: web.configured || phone.configured });
    });
  },
};

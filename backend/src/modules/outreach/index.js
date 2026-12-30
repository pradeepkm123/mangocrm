import rateLimit from 'express-rate-limit';
import { validate } from '../../middleware/common.js';
import { requirePerm as P, can } from '../../middleware/auth.js';
import { ok, ApiError } from '../../utils/errors.js';
import { resolveRange } from '../../services/helpers.js';
import env from '../../config/env.js';
import { Contact } from './model.js';
import * as C from './contacts.js';
import * as T from './templates.js';
import * as K from './campaigns.js';
import * as F from './followups.js';
import * as H from './channels.js';
import * as U from './public.js';
import { overview } from './overview.js';
import * as V from './validators.js';

const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
/** Any one of these permissions (requirePerm needs all of its own). */
const ANY = (...perms) => (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: ${perms.join(' or ')}`)));
const VIEW = P('outreach.view');
const SEND = P('outreach.send');
const MANAGE = P('outreach.manage');
const WORK = P('outreach.followup');
const SEE_FOLLOWUPS = ANY('outreach.followup', 'outreach.view');

/** The customer's page is opened from messages: keep guessing and scraping slow. */
const pageLimiter = rateLimit({
  windowMs: 60_000, limit: env.isTest ? 10000 : 30, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait a minute.' } },
});

/**
 * Customer CRM (docs/CHANNEL_NETWORK_PLAN.md, phase C): one list of the company's customers and its
 * dealers' end customers, with consent per channel and purpose; groups; message templates for
 * WhatsApp, SMS and email; campaigns (now or at a time); follow-ups and their automations; the
 * customer's own page (invitation reply, product enquiry, stop messages); analytics; the channels'
 * set-up, including the company's own SMS gateway. Nothing is reported sent unless the provider took it.
 */
export default {
  key: 'outreach',
  feature: 'whatsapp',
  paths: ['/outreach'],
  publicRoutes(r) {
    // The customer's page: no login; the signed link of one message is the capability.
    r.get('/public/c/:token', pageLimiter, async (req, res) => ok(res, await U.view(req.params.token)));
    r.post('/public/c/:token/rsvp', pageLimiter, validate({ body: V.rsvp }), async (req, res) => ok(res, await U.rsvp(req.params.token, req.body)));
    r.post('/public/c/:token/enquiry', pageLimiter, validate({ body: V.enquiry }), async (req, res) => ok(res, await U.enquiry(req.params.token, req.body)));
    r.post('/public/c/:token/stop', pageLimiter, validate({ body: V.stop }), async (req, res) => ok(res, await U.stopMessages(req.params.token, req.body)));
  },
  routes(r) {
    r.get('/outreach/overview', SEE_FOLLOWUPS, async (req, res) => ok(res, await overview(req.ctx)));

    // The customer list
    r.get('/outreach/contacts', VIEW, validate({ query: V.listQuery }), async (req, res) => res.json(await C.listContacts(req.ctx, q(req))));
    r.post('/outreach/contacts/refresh', VIEW, async (req, res) => ok(res, await C.refresh(req.ctx)));
    r.post('/outreach/contacts/consent', SEND, validate({ body: V.bulkConsent }), async (req, res) => ok(res, await C.bulkConsent(req.ctx, req.body)));
    r.get('/outreach/options', VIEW, async (req, res) => ok(res, await C.filterOptions(req.ctx)));
    r.get('/outreach/contacts/:id', VIEW, async (req, res) => ok(res, await C.getContact(req.ctx, req.params.id)));
    r.patch('/outreach/contacts/:id', SEND, validate({ body: V.contactUpdate }), async (req, res) => ok(res, await C.updateContact(req.ctx, req.params.id, req.body)));
    r.put('/outreach/contacts/:id/prefs', SEND, validate({ body: V.prefs }), async (req, res) => ok(res, await C.setContactPrefs(req.ctx, req.params.id, req.body)));

    // Groups
    r.get('/outreach/groups', VIEW, async (req, res) => ok(res, await C.listGroups(req.ctx)));
    r.post('/outreach/groups', SEND, validate({ body: V.group }), async (req, res) => created(res, await C.saveGroup(req.ctx, null, req.body)));
    r.put('/outreach/groups/:id', SEND, validate({ body: V.group }), async (req, res) => ok(res, await C.saveGroup(req.ctx, req.params.id, req.body)));
    r.delete('/outreach/groups/:id', SEND, async (req, res) => { await C.removeGroup(req.ctx, req.params.id); res.status(204).end(); });

    // Templates
    r.get('/outreach/templates', ANY('outreach.view', 'outreach.manage'), async (req, res) => ok(res, await T.listTemplates(req.ctx)));
    r.post('/outreach/templates', SEND, validate({ body: V.template }), async (req, res) => created(res, await T.saveTemplate(req.ctx, null, req.body)));
    r.put('/outreach/templates/:id', SEND, validate({ body: V.template }), async (req, res) => ok(res, await T.saveTemplate(req.ctx, req.params.id, req.body)));
    r.delete('/outreach/templates/:id', SEND, async (req, res) => { await T.removeTemplate(req.ctx, req.params.id); res.status(204).end(); });

    // Campaigns
    r.get('/outreach/campaigns', VIEW, validate({ query: V.campaignList }), async (req, res) => ok(res, await K.list(req.ctx, q(req))));
    r.post('/outreach/campaigns/preview', SEND, validate({ body: V.campaign }), async (req, res) => ok(res, await K.preview(req.ctx, req.body)));
    r.post('/outreach/campaigns', SEND, validate({ body: V.campaign }), async (req, res) => created(res, await K.create(req.ctx, req.body)));
    r.get('/outreach/campaigns/:id', VIEW, validate({ query: V.campaignGet }), async (req, res) => ok(res, await K.get(req.ctx, req.params.id, q(req))));
    r.post('/outreach/campaigns/:id/stop', SEND, async (req, res) => ok(res, await K.stop(req.ctx, req.params.id)));
    r.post('/outreach/campaigns/:id/resume', SEND, async (req, res) => ok(res, await K.resume(req.ctx, req.params.id)));
    r.post('/outreach/campaigns/:id/cancel', SEND, async (req, res) => ok(res, await K.cancel(req.ctx, req.params.id)));
    r.get('/outreach/analytics', VIEW, validate({ query: V.analytics }), async (req, res) => {
      const { range = 'month', from, to } = q(req);
      const rg = resolveRange({ range, from, to });
      ok(res, await K.analytics(req.ctx, { from: rg.from, to: rg.to }));
    });

    // Follow-ups
    r.get('/outreach/followups', SEE_FOLLOWUPS, validate({ query: V.followUpList }), async (req, res) => res.json(await F.listFollowUps(req.ctx, q(req))));
    r.post('/outreach/followups', WORK, validate({ body: V.followUp }), async (req, res) => created(res, await F.createFollowUp(req.ctx, req.body)));
    r.get('/outreach/followups/:id', SEE_FOLLOWUPS, async (req, res) => ok(res, await F.getFollowUp(req.ctx, req.params.id)));
    r.put('/outreach/followups/:id', WORK, validate({ body: V.followUpUpdate }), async (req, res) => ok(res, await F.updateFollowUp(req.ctx, req.params.id, req.body)));
    r.post('/outreach/followups/:id/done', WORK, validate({ body: V.followUpDone }), async (req, res) => ok(res, await F.completeFollowUp(req.ctx, req.params.id, req.body)));
    r.post('/outreach/followups/:id/cancel', WORK, validate({ body: V.followUpCancel }), async (req, res) => ok(res, await F.cancelFollowUp(req.ctx, req.params.id, req.body)));

    // Channels, rules and automations. The gateway's address and parameters are the Super Admin's only.
    r.get('/outreach/settings', ANY('outreach.view', 'outreach.manage'), async (req, res) => {
      const s = await H.getChannelSettings(req.ctx);
      const manage = can(req.ctx, 'outreach.manage');
      ok(res, { ...s, canEdit: manage, sms: manage ? s.sms : { enabled: s.sms.enabled, senderId: s.sms.senderId } });
    });
    r.put('/outreach/settings', MANAGE, validate({ body: V.settings }), async (req, res) => ok(res, { ...(await H.updateChannelSettings(req.ctx, req.body)), canEdit: true }));
    r.post('/outreach/settings/test', MANAGE, validate({ body: V.channelTest }), async (req, res) => ok(res, await H.testChannel(req.ctx, req.body)));
    r.get('/outreach/automations', ANY('outreach.view', 'outreach.manage'), async (req, res) => ok(res, await F.loadAutomations(req.ctx)));
    r.put('/outreach/automations', MANAGE, validate({ body: V.automations }), async (req, res) => ok(res, await F.saveAutomations(req.ctx, req.body)));
  },
  jobs: [
    { name: 'outreach.send', everyMs: 20_000, run: K.runOutreach },
    { name: 'outreach.whatsappStatus', everyMs: 60_000, run: K.syncWhatsApp },
    { name: 'outreach.followups', everyMs: 60 * 60_000, run: F.runAutomations },
    // Keep the list fresh for a company that uses it (one that never opened it is left alone).
    {
      name: 'outreach.contacts', everyMs: 15 * 60_000,
      run: async ({ tenantId }) => ((await Contact.exists({ tenantId })) ? C.freshen({ tenantId, userId: null, userName: 'Customer CRM', permissions: new Set(), system: true }) : null),
    },
  ],
  wipe: [{ key: 'outreach', label: 'Customer CRM — customer list, consent, groups, templates, campaigns, messages and follow-ups', models: ['Contact', 'ContactGroup', 'OutreachTemplate', 'OutreachCampaign', 'OutreachMessage', 'OutreachReply', 'FollowUp'] }],
};

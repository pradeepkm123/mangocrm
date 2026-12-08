import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { onEvent } from '../../jobs/events.js';
import * as C from './controller.js';
import * as V from './validators.js';
import { runBulk, startScheduled, onLeadCreated } from './bulk.service.js';
import { watchJob } from './template.service.js';
import { systemCtx } from './config.js';
import { seedWhatsApp } from './seed.js';

// A lead created anywhere (form, import, chat) whose phone was in a campaign counts as "added to leads".
onEvent('lead.created', onLeadCreated);

/**
 * WhatsApp Business Cloud API: inbox, templates, bulk campaigns and usage.
 * Public webhook: /whatsapp/webhook/:hookKey (GET verification, POST signed events).
 */
export default {
  key: 'whatsapp',
  wipe: [{ key: 'whatsapp', label: 'WhatsApp chats, messages & campaigns', models: ['WaThread', 'WaMessage', 'WaCampaign', 'WaRecipient', 'WaHookEvent'] }],
  feature: 'whatsapp',
  paths: ['/whatsapp'],
  publicRoutes(r) {
    r.get('/whatsapp/webhook/:hookKey', C.hookVerify);
    r.post('/whatsapp/webhook/:hookKey', C.hookReceive);
  },
  routes(r) {
    const view = P('whatsapp.view');
    const sendP = P('whatsapp.send');
    const manage = P('whatsapp.manage');
    const tplP = P('whatsapp.templates');
    const bulkP = P('whatsapp.bulk');

    r.get('/whatsapp/status', view, C.status);
    r.get('/whatsapp/settings', manage, C.getSettings);
    r.put('/whatsapp/settings', manage, validate({ body: V.settings }), C.updateSettings);
    r.delete('/whatsapp/settings/credentials', manage, C.clearCredentials);
    r.post('/whatsapp/settings/rotate-webhook', manage, C.rotateWebhook);
    r.post('/whatsapp/settings/test', manage, C.testConnection);
    r.get('/whatsapp/settings/events', manage, C.hookEvents);
    r.post('/whatsapp/numbers', manage, validate({ body: V.number.create }), C.createNumber);
    r.patch('/whatsapp/numbers/:id', manage, validate({ body: V.number.update }), C.updateNumber);
    r.delete('/whatsapp/numbers/:id', manage, C.removeNumber);
    r.get('/whatsapp/usage', view, validate({ query: V.usage }), C.usage);
    r.get('/whatsapp/limits', view, C.monthlyLimits);
    r.get('/whatsapp/people', view, validate({ query: V.people }), C.people);

    r.get('/whatsapp/threads', view, validate({ query: V.threadList }), C.threads);
    r.get('/whatsapp/unread', view, C.unread);
    r.post('/whatsapp/threads', sendP, validate({ body: V.threadStart }), C.startThread);
    r.get('/whatsapp/threads/:id', view, validate({ query: V.threadGet }), C.thread);
    r.patch('/whatsapp/threads/:id', sendP, validate({ body: V.threadUpdate }), C.updateThread);
    r.post('/whatsapp/threads/:id/read', view, C.readThread);
    r.post('/whatsapp/threads/:id/unread', view, C.unreadThread);
    r.post('/whatsapp/threads/:id/messages', sendP, validate({ body: V.send }), C.sendMessage);
    r.post('/whatsapp/threads/:id/notes', sendP, validate({ body: V.note }), C.addNote);
    r.post('/whatsapp/threads/:id/lead', view, P('leads.create'), validate({ body: V.lead }), C.createLead);
    r.post('/whatsapp/messages/:id/retry', sendP, C.retryMessage);
    r.post('/whatsapp/messages/:id/fetch-media', view, C.fetchMedia);

    r.get('/whatsapp/labels', view, C.labels);
    r.post('/whatsapp/labels', manage, validate({ body: V.label.create }), C.createLabel);
    r.patch('/whatsapp/labels/:id', manage, validate({ body: V.label.update }), C.updateLabel);
    r.delete('/whatsapp/labels/:id', manage, C.removeLabel);
    r.get('/whatsapp/quick-replies', view, C.quickReplies);
    r.post('/whatsapp/quick-replies', manage, validate({ body: V.quick.create }), C.createQuickReply);
    r.patch('/whatsapp/quick-replies/:id', manage, validate({ body: V.quick.update }), C.updateQuickReply);
    r.delete('/whatsapp/quick-replies/:id', manage, C.removeQuickReply);

    r.get('/whatsapp/templates', view, validate({ query: V.template.list }), C.templates);
    r.post('/whatsapp/templates/sync', tplP, validate({ body: V.template.sync }), C.syncTemplates);
    r.post('/whatsapp/templates', tplP, validate({ body: V.template.create }), C.createTemplate);
    r.put('/whatsapp/templates/:id', tplP, validate({ body: V.template.update }), C.updateTemplate);
    r.post('/whatsapp/templates/:id/submit', tplP, validate({ body: V.template.submit }), C.submitTemplate);
    r.delete('/whatsapp/templates/:id', tplP, C.removeTemplate);

    r.get('/whatsapp/campaigns', bulkP, validate({ query: V.campaign.list }), C.campaigns);
    r.post('/whatsapp/campaigns/preview', bulkP, validate({ body: V.campaign.preview }), C.previewCampaign);
    r.post('/whatsapp/campaigns/test', bulkP, validate({ body: V.campaign.test }), C.testCampaign);
    r.post('/whatsapp/campaigns', bulkP, validate({ body: V.campaign.create }), C.createCampaign);
    r.get('/whatsapp/campaigns/:id', bulkP, validate({ query: V.campaign.get }), C.campaign);
    r.get('/whatsapp/campaigns/:id/export', bulkP, C.exportCampaign);
    r.post('/whatsapp/campaigns/:id/stop', bulkP, C.stopCampaign);
    r.post('/whatsapp/campaigns/:id/resume', bulkP, C.resumeCampaign);
    r.post('/whatsapp/campaigns/:id/cancel', bulkP, C.cancelCampaign);
    r.get('/whatsapp/optouts', bulkP, validate({ query: V.optOut.list }), C.optOuts);
    r.post('/whatsapp/optouts', manage, validate({ body: V.optOut.create }), C.addOptOut);
    r.delete('/whatsapp/optouts/:id', manage, C.removeOptOut);
  },
  jobs: [
    { name: 'whatsapp.bulkSend', everyMs: 20_000, run: ({ tenantId, now }) => runBulk({ tenantId, now }) },
    // Starts scheduled campaigns when their time comes (and sends their first batch).
    { name: 'whatsapp.bulkSchedule', everyMs: 30_000, run: ({ tenantId, now }) => startScheduled({ tenantId, now }) },
    { name: 'whatsapp.templateWatch', everyMs: 10 * 60_000, run: ({ tenantId }) => watchJob(systemCtx(tenantId)) },
  ],
  seed: seedWhatsApp,
};

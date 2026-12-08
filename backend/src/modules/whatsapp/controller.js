import { ok } from '../../utils/errors.js';
import * as webhook from './webhook.service.js';
import * as inbox from './inbox.service.js';
import * as send from './send.service.js';
import * as tpl from './template.service.js';
import * as bulk from './bulk.service.js';
import * as setup from './setup.service.js';
import * as limits from './limits.service.js';
import * as hookLog from './events.service.js';

const q = (req) => req.valid?.query || {};
const created = (res, data) => ok(res, data, undefined, 201);
const gone = (res) => res.status(204).end();

// ---------- Public webhook (Meta) ----------
export const hookVerify = async (req, res) => {
  const r = await webhook.verify(req.params.hookKey, req.originalUrl);
  res.status(r.status).type('text/plain').send(r.body);
};
export const hookReceive = async (req, res) => {
  const r = await webhook.receive(req.params.hookKey, { rawBody: req.rawBody, signature: req.get('x-hub-signature-256') });
  res.status(r.status).type('text/plain').send(r.body);
};

// ---------- Setup ----------
export const status = async (req, res) => ok(res, await setup.status(req.ctx));
export const getSettings = async (req, res) => ok(res, await setup.getSettings(req.ctx));
export const updateSettings = async (req, res) => ok(res, await setup.updateSettings(req.ctx, req.body));
export const clearCredentials = async (req, res) => ok(res, await setup.clearCredentials(req.ctx));
export const rotateWebhook = async (req, res) => ok(res, await setup.rotateWebhook(req.ctx));
export const testConnection = async (req, res) => ok(res, await setup.testConnection(req.ctx));
export const hookEvents = async (req, res) => ok(res, await hookLog.listEvents(req.ctx));
export const createNumber = async (req, res) => created(res, await setup.createNumber(req.ctx, req.body));
export const updateNumber = async (req, res) => ok(res, await setup.updateNumber(req.ctx, req.params.id, req.body));
export const removeNumber = async (req, res) => { await setup.removeNumber(req.ctx, req.params.id); gone(res); };
export const usage = async (req, res) => ok(res, await setup.usage(req.ctx, q(req)));
export const people = async (req, res) => ok(res, await inbox.assignablePeople(req.ctx, q(req).numberId));
export const monthlyLimits = async (req, res) => ok(res, await limits.limits(req.ctx));

// ---------- Inbox ----------
export const threads = async (req, res) => res.json(await inbox.listThreads(req.ctx, q(req)));
export const unread = async (req, res) => res.json({ data: await inbox.unreadTotal(req.ctx) });
export const startThread = async (req, res) => created(res, await inbox.startThread(req.ctx, req.body));
export const thread = async (req, res) => ok(res, await inbox.getThread(req.ctx, req.params.id, q(req)));
export const updateThread = async (req, res) => ok(res, await inbox.updateThread(req.ctx, req.params.id, req.body));
export const readThread = async (req, res) => ok(res, await inbox.markRead(req.ctx, req.params.id));
export const unreadThread = async (req, res) => ok(res, await inbox.markUnread(req.ctx, req.params.id));
export const sendMessage = async (req, res) => created(res, await send.sendFromThread(req.ctx, req.params.id, req.body));
export const addNote = async (req, res) => created(res, await inbox.addNote(req.ctx, req.params.id, req.body.text));
export const createLead = async (req, res) => created(res, await inbox.createLead(req.ctx, req.params.id, req.body));
export const retryMessage = async (req, res) => ok(res, await send.retry(req.ctx, req.params.id));
export const fetchMedia = async (req, res) => ok(res, await inbox.fetchMedia(req.ctx, req.params.id));

export const labels = async (req, res) => ok(res, await inbox.listLabels(req.ctx));
export const createLabel = async (req, res) => created(res, await inbox.createLabel(req.ctx, req.body));
export const updateLabel = async (req, res) => ok(res, await inbox.updateLabel(req.ctx, req.params.id, req.body));
export const removeLabel = async (req, res) => { await inbox.removeLabel(req.ctx, req.params.id); gone(res); };
export const quickReplies = async (req, res) => ok(res, await inbox.listQuickReplies(req.ctx));
export const createQuickReply = async (req, res) => created(res, await inbox.createQuickReply(req.ctx, req.body));
export const updateQuickReply = async (req, res) => ok(res, await inbox.updateQuickReply(req.ctx, req.params.id, req.body));
export const removeQuickReply = async (req, res) => { await inbox.removeQuickReply(req.ctx, req.params.id); gone(res); };

// ---------- Templates ----------
export const templates = async (req, res) => ok(res, await tpl.list(req.ctx, q(req)));
export const syncTemplates = async (req, res) => ok(res, await tpl.sync(req.ctx, req.body));
export const createTemplate = async (req, res) => created(res, await tpl.create(req.ctx, req.body));
export const updateTemplate = async (req, res) => ok(res, await tpl.updateDraft(req.ctx, req.params.id, req.body));
export const submitTemplate = async (req, res) => ok(res, await tpl.submitDraft(req.ctx, req.params.id, req.body));
export const removeTemplate = async (req, res) => { await tpl.remove(req.ctx, req.params.id); gone(res); };

// ---------- Bulk ----------
export const campaigns = async (req, res) => ok(res, await bulk.list(req.ctx, q(req)));
export const previewCampaign = async (req, res) => ok(res, await bulk.preview(req.ctx, req.body));
export const testCampaign = async (req, res) => ok(res, await bulk.testSend(req.ctx, req.body));
export const createCampaign = async (req, res) => created(res, await bulk.create(req.ctx, req.body));
export const campaign = async (req, res) => ok(res, await bulk.get(req.ctx, req.params.id, q(req)));
export const stopCampaign = async (req, res) => ok(res, await bulk.stop(req.ctx, req.params.id));
export const resumeCampaign = async (req, res) => ok(res, await bulk.resume(req.ctx, req.params.id));
export const cancelCampaign = async (req, res) => ok(res, await bulk.cancel(req.ctx, req.params.id));
export const exportCampaign = async (req, res) => {
  const body = await bulk.exportCsv(req.ctx, req.params.id);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="campaign-${req.params.id}.csv"`);
  res.send('﻿' + body);
};
export const optOuts = async (req, res) => res.json(await bulk.listOptOuts(req.ctx, q(req)));
export const addOptOut = async (req, res) => created(res, await bulk.addOptOut(req.ctx, req.body));
export const removeOptOut = async (req, res) => { await bulk.removeOptOut(req.ctx, req.params.id); gone(res); };

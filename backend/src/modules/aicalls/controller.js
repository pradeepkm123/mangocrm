import { ok } from '../../utils/errors.js';
import * as S from './service.js';
import * as cfg from './config.js';
import { AGENT_PROMPT, WELCOME_MESSAGE, LANGUAGE_SETUP } from './brief.js';

const q = (req) => req.valid?.query || {};
const created = (res, data) => ok(res, data, undefined, 201);

// ---------- Settings ----------
export const getSettings = async (req, res) => ok(res, { ...(await cfg.publicSettings(req.ctx)), agentPrompt: AGENT_PROMPT, welcomeMessage: WELCOME_MESSAGE, languages: LANGUAGE_SETUP });
export const updateSettings = async (req, res) => ok(res, await cfg.updateSettings(req.ctx, req.body));
export const newHook = async (req, res) => ok(res, await cfg.newHook(req.ctx));
export const testCall = async (req, res) => ok(res, await S.testCall(req.ctx, req.body));

// ---------- Campaigns ----------
export const preview = async (req, res) => ok(res, await S.preview(req.ctx, req.body));
export const createCampaign = async (req, res) => created(res, await S.createCampaign(req.ctx, req.body));
export const campaigns = async (req, res) => ok(res, await S.listCampaigns(req.ctx, q(req)));
export const campaign = async (req, res) => ok(res, await S.getCampaign(req.ctx, req.params.id));
export const items = async (req, res) => ok(res, await S.listItems(req.ctx, req.params.id, q(req)));
export const start = async (req, res) => ok(res, await S.start(req.ctx, req.params.id));
export const pause = async (req, res) => ok(res, await S.pause(req.ctx, req.params.id));
export const cancel = async (req, res) => ok(res, await S.cancel(req.ctx, req.params.id));
export const remove = async (req, res) => { await S.remove(req.ctx, req.params.id); res.status(204).end(); };

// ---------- Calls ----------
export const item = async (req, res) => ok(res, await S.getItem(req.ctx, req.params.id));
export const retry = async (req, res) => ok(res, await S.retryItem(req.ctx, req.params.id));
export const skip = async (req, res) => ok(res, await S.skipItem(req.ctx, req.params.id));

// ---------- Do-not-call list ----------
export const optOuts = async (req, res) => ok(res, await S.listOptOuts(req.ctx, q(req)));
export const addOptOut = async (req, res) => created(res, await S.addOptOut(req.ctx, req.body));
export const removeOptOut = async (req, res) => { await S.removeOptOut(req.ctx, req.params.id); res.status(204).end(); };

// ---------- Bolna's call reports (public, private link) ----------
export const hook = async (req, res) => {
  const r = await S.hook(req.params.token, req.body);
  res.status(r.status).json(r.status === 200 ? { ok: true } : { error: { code: 'NOT_FOUND', message: 'Unknown link' } });
};

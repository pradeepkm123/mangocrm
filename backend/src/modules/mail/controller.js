import { ok } from '../../utils/errors.js';
import * as S from './service.js';

const q = (req) => req.valid?.query || {};

export const status = async (req, res) => ok(res, await S.status(req.ctx));
export const saveAccount = async (req, res) => ok(res, await S.saveAccount(req.ctx, req.body));
export const testAccount = async (req, res) => ok(res, await S.testAccount(req.ctx));
export const disconnect = async (req, res) => ok(res, await S.disconnect(req.ctx));
export const getRelay = async (req, res) => ok(res, await S.getRelay(req.ctx));
export const saveRelay = async (req, res) => ok(res, await S.saveRelay(req.ctx, req.body));
export const testRelay = async (req, res) => ok(res, await S.testRelay(req.ctx));
export const removeRelay = async (req, res) => ok(res, await S.removeRelay(req.ctx));
export const send = async (req, res) => ok(res, await S.send(req.ctx, req.body), undefined, 201);
export const docDraft = async (req, res) => ok(res, await S.docDraft(req.ctx, req.params.id));
export const related = async (req, res) => ok(res, await S.relatedLog(req.ctx, req.params.kind, req.params.id));
export const log = async (req, res) => res.json(await S.log(req.ctx, q(req)));
export const inbox = async (req, res) => res.json(await S.inbox(req.ctx, q(req)));
export const message = async (req, res) => ok(res, await S.message(req.ctx, req.params.uid, q(req)));
export const seen = async (req, res) => ok(res, await S.setSeen(req.ctx, req.params.uid, req.body));
export const attachment = async (req, res) => {
  const a = await S.attachment(req.ctx, req.params.uid, req.params.index, q(req));
  res.setHeader('Content-Type', a.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(a.filename)}"`);
  res.send(a.content);
};

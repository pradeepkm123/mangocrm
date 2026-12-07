import { ok } from '../../utils/errors.js';
import * as S from './service.js';

const sent = (res, r) => res.json(r);

export const list = async (req, res) => sent(res, await S.list(req.ctx, req.valid.query));
export const unread = async (req, res) => ok(res, await S.unreadTotal(req.ctx));
export const people = async (req, res) => ok(res, await S.people(req.ctx, req.valid.query));
export const createGroup = async (req, res) => ok(res, await S.createGroup(req.ctx, req.body), undefined, 201);
export const dm = async (req, res) => ok(res, await S.openDm(req.ctx, req.body.userId));
export const record = async (req, res) => ok(res, await S.recordChat(req.ctx, req.body));
export const get = async (req, res) => ok(res, await S.get(req.ctx, req.params.id));
export const rename = async (req, res) => ok(res, await S.rename(req.ctx, req.params.id, req.body));
export const addMembers = async (req, res) => ok(res, await S.addMembers(req.ctx, req.params.id, req.body));
export const removeMember = async (req, res) => ok(res, await S.removeMember(req.ctx, req.params.id, req.params.userId));
export const setRole = async (req, res) => ok(res, await S.setMemberRole(req.ctx, req.params.id, req.params.userId, req.body));
export const leave = async (req, res) => ok(res, await S.leave(req.ctx, req.params.id));
export const mute = async (req, res) => ok(res, await S.mute(req.ctx, req.params.id, req.body));
export const read = async (req, res) => ok(res, await S.markRead(req.ctx, req.params.id, req.body));
export const messages = async (req, res) => sent(res, await S.messages(req.ctx, req.params.id, req.valid.query));
export const send = async (req, res) => ok(res, await S.send(req.ctx, req.params.id, req.body), undefined, 201);
export const files = async (req, res) => ok(res, await S.files(req.ctx, req.params.id));
export const editMessage = async (req, res) => ok(res, await S.editMessage(req.ctx, req.params.id, req.body));
export const removeMessage = async (req, res) => { await S.removeMessage(req.ctx, req.params.id); res.status(204).end(); };

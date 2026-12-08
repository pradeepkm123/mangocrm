import { ok } from '../../utils/errors.js';
import * as S from './service.js';
import * as L from './lists.js';

const query = (req) => req.valid?.query || {};
const sent = (res, r) => res.json(r);

// Companion app (device token)
export const ingest = async (req, res) => ok(res, await S.ingest(req.ctx, req.device, req.body.calls, { deviceModel: req.body.deviceModel }));
export const deviceStatus = async (req, res) => ok(res, await S.deviceStatus(req.ctx, req.device));

export const settings = async (req, res) => ok(res, await S.publicSettings(req.ctx));
export const updateSettings = async (req, res) => ok(res, await S.updateSettings(req.ctx, req.body));

export const devices = async (req, res) => ok(res, await S.listDevices(req.ctx));
export const registerDevice = async (req, res) => ok(res, await S.registerDevice(req.ctx, req.body), undefined, 201);
export const revokeDevice = async (req, res) => { await S.revokeDevice(req.ctx, req.params.id); res.status(204).end(); };
export const setTrack = async (req, res) => ok(res, await S.setTrack(req.ctx, req.params.userId, req.body));

export const list = async (req, res) => sent(res, await S.list(req.ctx, query(req)));
export const counts = async (req, res) => ok(res, await S.counts(req.ctx, query(req)));
export const logManual = async (req, res) => ok(res, await S.logManual(req.ctx, req.body), undefined, 201);
export const removeManual = async (req, res) => { await S.removeManual(req.ctx, req.params.id); res.status(204).end(); };
export const accept = async (req, res) => ok(res, await S.accept(req.ctx, req.params.id, req.body));
export const ignore = async (req, res) => ok(res, await S.ignore(req.ctx, req.params.id, req.body));
export const decide = async (req, res) => ok(res, await S.decide(req.ctx, req.params.id, req.body));
export const undo = async (req, res) => ok(res, await S.undo(req.ctx, req.params.id));
export const calledBack = async (req, res) => ok(res, await S.markCalledBack(req.ctx, req.params.id));

export const report = async (req, res) => ok(res, await S.report(req.ctx, query(req)));
export const exportReport = async (req, res) => {
  const q = query(req);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="calls-${q.from}-to-${q.to}.csv"`);
  res.send('﻿' + (await S.exportReport(req.ctx, q)));
};

export const lists = {
  list: async (req, res) => ok(res, await L.list(req.ctx)),
  preview: async (req, res) => ok(res, await L.preview(req.ctx, req.body)),
  get: async (req, res) => ok(res, await L.get(req.ctx, req.params.id)),
  create: async (req, res) => ok(res, await L.create(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await L.update(req.ctx, req.params.id, req.body)),
  add: async (req, res) => ok(res, await L.addItems(req.ctx, req.params.id, req.body)),
  removeItem: async (req, res) => ok(res, await L.removeItem(req.ctx, req.params.id, req.params.leadId)),
  setItem: async (req, res) => ok(res, await L.setItem(req.ctx, req.params.id, req.params.leadId, req.body)),
  remove: async (req, res) => { await L.remove(req.ctx, req.params.id); res.status(204).end(); },
};

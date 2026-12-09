import { ok } from '../../utils/errors.js';
import * as S from './service.js';

const query = (req) => req.valid?.query || {};

export const meta = async (req, res) => ok(res, await S.meta(req.ctx));
export const settings = async (req, res) => ok(res, await S.getSettings(req.ctx));
export const updateSettings = async (req, res) => ok(res, await S.updateSettings(req.ctx, req.body));

export const day = async (req, res) => ok(res, await S.dayView(req.ctx, query(req)));
export const start = async (req, res) => ok(res, await S.startDay(req.ctx, req.body), undefined, 201);
export const track = async (req, res) => ok(res, await S.track(req.ctx, req.body.points));
export const end = async (req, res) => ok(res, await S.endDay(req.ctx, req.body));
export const manualKm = async (req, res) => ok(res, await S.setManualKm(req.ctx, req.params.id, req.body));
export const addKm = async (req, res) => ok(res, await S.addKm(req.ctx, req.body));

export const targets = async (req, res) => ok(res, await S.targets(req.ctx, query(req)));
export const checkIn = async (req, res) => ok(res, await S.checkIn(req.ctx, req.body), undefined, 201);
export const checkOut = async (req, res) => ok(res, await S.checkOut(req.ctx, req.params.id, req.body));

export const dashboard = async (req, res) => ok(res, await S.dashboard(req.ctx, query(req)));
export const team = async (req, res) => ok(res, await S.team(req.ctx, query(req)));
export const month = async (req, res) => ok(res, await S.month(req.ctx, query(req)));
export const report = async (req, res) => ok(res, await S.report(req.ctx, query(req)));
export const exportReport = async (req, res) => {
  const q = query(req);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="field-visits-${q.from}-to-${q.to}.csv"`);
  res.send('﻿' + (await S.exportReport(req.ctx, q)));
};

export const plans = async (req, res) => ok(res, await S.listPlans(req.ctx, query(req)));
export const forTarget = async (req, res) => ok(res, await S.forTarget(req.ctx, { kind: req.params.kind, id: req.params.id }));
export const createPlan = async (req, res) => ok(res, await S.createPlan(req.ctx, req.body), undefined, 201);
export const updatePlan = async (req, res) => ok(res, await S.updatePlan(req.ctx, req.params.id, req.body));
export const removePlan = async (req, res) => { await S.removePlan(req.ctx, req.params.id); res.status(204).end(); };

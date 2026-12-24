import { ok } from '../../utils/errors.js';
import * as A from './attendance.service.js';
import * as L from './leave.service.js';
import * as P from './payroll.service.js';
import * as V from './advances.service.js';

const csv = (res, name, body) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.send('﻿' + body);
};
const q = (req) => req.valid?.query || {};

export const attendance = {
  today: async (req, res) => ok(res, await A.today(req.ctx)),
  checkIn: async (req, res) => ok(res, await A.checkIn(req.ctx, req.body), undefined, 201),
  checkOut: async (req, res) => ok(res, await A.checkOut(req.ctx, req.body)),
  settings: async (req, res) => ok(res, await A.getSettings(req.ctx)),
  updateSettings: async (req, res) => ok(res, await A.updateSettings(req.ctx, req.body)),
  register: async (req, res) => ok(res, await A.register(req.ctx, q(req))),
  correct: async (req, res) => ok(res, await A.correct(req.ctx, req.body)),
  board: async (req, res) => ok(res, await A.board(req.ctx, q(req))),
  team: async (req, res) => ok(res, await A.team(req.ctx, q(req))),
  teamCsv: async (req, res) => csv(res, `attendance-${q(req).month || 'month'}`, await A.teamCsv(req.ctx, q(req))),
  overview: async (req, res) => ok(res, await A.overview(req.ctx, q(req))),
  rules: async (req, res) => ok(res, await A.setPersonRules(req.ctx, req.params.userId, req.body)),
  siteRequest: async (req, res) => ok(res, await L.requestSite(req.ctx, req.body), undefined, 201),
};

export const leave = {
  list: async (req, res) => ok(res, await L.list(req.ctx, q(req))),
  apply: async (req, res) => ok(res, await L.apply(req.ctx, req.body), undefined, 201),
  decide: async (req, res) => ok(res, await L.decide(req.ctx, req.params.id, req.body)),
  cancel: async (req, res) => ok(res, await L.cancel(req.ctx, req.params.id, req.body)),
  cancelDecide: async (req, res) => ok(res, await L.cancelDecide(req.ctx, req.params.id, req.body)),
  remove: async (req, res) => { await L.remove(req.ctx, req.params.id); res.status(204).end(); },
  workingDays: async (req, res) => ok(res, await L.workingDaysPreview(req.ctx, q(req))),
  balances: async (req, res) => ok(res, await L.balances(req.ctx, q(req))),
  companyList: async (req, res) => ok(res, await L.listCompanyLeave(req.ctx, q(req))),
  companyGrant: async (req, res) => ok(res, await L.grantCompanyLeave(req.ctx, req.body), undefined, 201),
  companyCancel: async (req, res) => ok(res, await L.cancelCompanyLeave(req.ctx, req.params.id, req.body)),
};

export const payroll = {
  my: async (req, res) => ok(res, await P.mySalary(req.ctx)),
  slip: async (req, res) => ok(res, await P.getSlip(req.ctx, req.params.id)),
  employees: async (req, res) => ok(res, await P.employees(req.ctx)),
  employee: async (req, res) => ok(res, await P.employee(req.ctx, req.params.userId)),
  month: async (req, res) => ok(res, await P.monthView(req.ctx, req.params.month)),
  personSlip: async (req, res) => ok(res, await P.personSlip(req.ctx, req.params.month, req.params.userId)),
  printSlips: async (req, res) => ok(res, await P.printSlips(req.ctx, req.params.month)),
  monthCsv: async (req, res) => csv(res, `salaries-${req.params.month}`, await P.monthCsv(req.ctx, req.params.month)),
  sendSlips: async (req, res) => ok(res, await P.sendSlips(req.ctx, req.params.month)),
  upsertEmployee: async (req, res) => ok(res, await P.upsertEmployee(req.ctx, req.params.userId, req.body)),
  settings: async (req, res) => ok(res, await P.paySettings(req.ctx)),
  updateSettings: async (req, res) => ok(res, await P.updatePaySettings(req.ctx, req.body)),
  runs: async (req, res) => ok(res, await P.listRuns(req.ctx)),
  getRun: async (req, res) => ok(res, await P.getRun(req.ctx, req.params.month)),
  run: async (req, res) => ok(res, await P.runPayroll(req.ctx, req.body)),
  finalise: async (req, res) => ok(res, await P.finalise(req.ctx, req.params.month)),
  reopen: async (req, res) => ok(res, await P.reopen(req.ctx, req.params.month)),
  notify: async (req, res) => ok(res, await P.notifySlips(req.ctx, req.params.month)),
  bankCsv: async (req, res) => csv(res, `bank-transfer-${req.params.month}`, await P.bankCsv(req.ctx, req.params.month)),
  adjustments: async (req, res) => ok(res, await P.listAdjustments(req.ctx, q(req))),
  addAdjustment: async (req, res) => ok(res, await P.createAdjustment(req.ctx, req.body), undefined, 201),
  removeAdjustment: async (req, res) => { await P.removeAdjustment(req.ctx, req.params.id); res.status(204).end(); },
};

export const advances = {
  list: async (req, res) => ok(res, await V.list(req.ctx, q(req))),
  mine: async (req, res) => ok(res, await V.mine(req.ctx)),
  create: async (req, res) => ok(res, await V.create(req.ctx, req.body), undefined, 201),
  update: async (req, res) => ok(res, await V.update(req.ctx, req.params.id, req.body)),
  remove: async (req, res) => { await V.remove(req.ctx, req.params.id); res.status(204).end(); },
};

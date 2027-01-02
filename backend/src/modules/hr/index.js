import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ApiError } from '../../utils/errors.js';
import { attendance as A, leave as L, payroll as R, advances as V } from './controller.js';
import * as S from './validators.js';
import { seed } from './seed.js';
import { payBackupFilters } from './backup.js';

/** Any one of the permissions (the plain requirePerm needs all of them). */
const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${perms.join(', ')}`)));
  mw.permissions = perms;
  return mw;
};
const TEAM = anyOf('attendance.view_team', 'attendance.manage');
/** The MD overview is the Super Admin's alone: HR and every other login get a 403 (the tab is hidden for them too). */
const SUPER_ADMIN = (req, _res, next) => (req.ctx?.roleKey === 'tenant_admin' ? next() : next(ApiError.forbidden('Only the Super Admin sees the MD overview')));

/**
 * HR: attendance (GPS check-in/out, register, corrections, team views), leave & permission,
 * company leave, payroll and advances. Plan feature `attendance` gates every path below.
 * Holidays and birthdays live in the separate `holidays` module (not plan-gated).
 */
export default {
  key: 'hr',
  wipe: [
    { key: 'attendance', label: 'Attendance, leave & permission', models: ['Attendance', 'LeaveRequest', 'CompanyLeave'] },
    { key: 'payroll', label: 'Payroll — salary runs, slips, advances and bonus/deductions', models: ['PayrollRun', 'Payslip', 'Advance', 'PayAdjustment'] },
  ],
  // A backup holds the pay tables only for people who hold payroll.manage or hrms.manage (backup.js).
  backupFilters: payBackupFilters,
  feature: 'attendance',
  paths: ['/attendance', '/leave', '/company-leave', '/payroll', '/advances'],
  routes(r) {
    // ---------- Attendance ----------
    r.get('/attendance/today', P('attendance.mark'), A.today);
    r.post('/attendance/check-in', P('attendance.mark'), validate({ body: S.punch }), A.checkIn);
    r.post('/attendance/check-out', P('attendance.mark'), validate({ body: S.punch }), A.checkOut);
    r.get('/attendance/settings', P('attendance.mark'), A.settings);
    r.put('/attendance/settings', P('attendance.manage'), validate({ body: S.settings }), A.updateSettings);
    r.get('/attendance/register', P('attendance.mark'), validate({ query: S.monthQuery }), A.register);
    r.post('/attendance/corrections', P('attendance.manage'), validate({ body: S.correction }), A.correct);
    r.get('/attendance/board', TEAM, validate({ query: S.dateQuery }), A.board);
    r.get('/attendance/team', TEAM, validate({ query: S.monthQuery }), A.team);
    r.get('/attendance/team/export', TEAM, validate({ query: S.teamExport }), A.teamCsv);
    r.get('/attendance/overview', P('attendance.manage'), SUPER_ADMIN, validate({ query: S.monthQuery }), A.overview);
    r.put('/attendance/rules/:userId', P('attendance.manage'), validate({ body: S.personRules }), A.rules);
    r.post('/attendance/requests', P('attendance.mark'), validate({ body: S.siteRequest }), A.siteRequest);

    // ---------- Leave & permission ----------
    r.get('/leave', anyOf('leave.apply', 'leave.approve', 'attendance.view_team', 'attendance.manage'), validate({ query: S.leaveList }), L.list);
    r.get('/leave/working-days', anyOf('leave.apply', 'attendance.manage'), validate({ query: S.workingDaysQuery }), L.workingDays);
    r.get('/leave/balances', anyOf('leave.apply', 'leave.approve', 'attendance.view_team', 'attendance.manage'), validate({ query: S.balancesQuery }), L.balances);
    r.post('/leave', anyOf('leave.apply', 'attendance.manage'), validate({ body: S.apply }), L.apply);
    r.post('/leave/:id/decide', P('leave.approve'), validate({ body: S.decide }), L.decide);
    r.post('/leave/:id/cancel', P('leave.apply'), validate({ body: S.cancel }), L.cancel);
    r.post('/leave/:id/cancel-decide', P('leave.approve'), validate({ body: S.cancelDecide }), L.cancelDecide);
    r.delete('/leave/:id', P('attendance.manage'), L.remove);

    // ---------- Company leave ----------
    r.get('/company-leave', anyOf('attendance.mark', 'leave.approve', 'attendance.manage'), validate({ query: S.yearQuery }), L.companyList);
    r.post('/company-leave', P('attendance.manage'), validate({ body: S.companyLeave }), L.companyGrant);
    r.post('/company-leave/:id/cancel', P('attendance.manage'), validate({ body: S.companyCancel }), L.companyCancel);

    // ---------- Payroll / My salary ----------
    r.get('/payroll/my', P('payroll.self'), R.my);
    r.get('/payroll/slips/:id', anyOf('payroll.self', 'payroll.manage'), R.slip);
    r.get('/payroll/employees', P('payroll.manage'), R.employees);
    r.get('/payroll/employees/:userId', P('payroll.manage'), R.employee);
    r.put('/payroll/employees/:userId', P('payroll.manage'), validate({ body: S.employee }), R.upsertEmployee);
    // The month: live "so far" while open, the saved slips once finalised.
    r.get('/payroll/months/:month', P('payroll.manage'), R.month);
    r.get('/payroll/months/:month/people/:userId', anyOf('payroll.self', 'payroll.manage'), R.personSlip);
    r.get('/payroll/months/:month/slips', P('payroll.manage'), R.printSlips);
    r.get('/payroll/months/:month/csv', P('payroll.manage'), R.monthCsv);
    r.post('/payroll/months/:month/send-slips', P('payroll.manage'), R.sendSlips);
    r.get('/payroll/settings', P('payroll.manage'), R.settings);
    r.put('/payroll/settings', P('payroll.manage'), validate({ body: S.paySettings }), R.updateSettings);
    r.get('/payroll/runs', P('payroll.manage'), R.runs);
    r.post('/payroll/runs', P('payroll.manage'), validate({ body: S.runBody }), R.run);
    r.get('/payroll/runs/:month', P('payroll.manage'), R.getRun);
    r.post('/payroll/runs/:month/finalise', P('payroll.manage'), R.finalise);
    r.post('/payroll/runs/:month/reopen', P('payroll.manage'), R.reopen);
    r.post('/payroll/runs/:month/notify', P('payroll.manage'), R.notify);
    r.get('/payroll/runs/:month/bank-csv', P('payroll.manage'), R.bankCsv);
    r.get('/payroll/adjustments', P('payroll.manage'), validate({ query: S.adjustmentList }), R.adjustments);
    r.post('/payroll/adjustments', P('payroll.manage'), validate({ body: S.adjustment }), R.addAdjustment);
    r.delete('/payroll/adjustments/:id', P('payroll.manage'), R.removeAdjustment);

    // ---------- Advances ----------
    r.get('/advances/my', P('payroll.self'), V.mine);
    r.get('/advances', P('advances.manage'), validate({ query: S.advanceList }), V.list);
    r.post('/advances', P('advances.manage'), validate({ body: S.advance }), V.create);
    r.patch('/advances/:id', P('advances.manage'), validate({ body: S.advanceUpdate }), V.update);
    r.delete('/advances/:id', P('advances.manage'), V.remove);
  },
  seed,
};

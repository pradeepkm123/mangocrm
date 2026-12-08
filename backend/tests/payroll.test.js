import { describe, it, expect, beforeAll, vi } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { computeMonthly, statutory, ptFor, ptMonth, annualTax, tdsMonth, overtimeFromDays, PAY_DEFAULTS, RULE_DEFAULTS } from '../src/modules/hr/pay-calc.js';
import { localDate } from '../src/services/helpers.js';

useTestApp();

const V = '/api/v1';
const today = localDate('Asia/Kolkata');
const month = today.slice(0, 7);
const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const prevMonth = shiftMonth(month, -1);
const daysIn = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm, 0)).getUTCDate(); };
const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const monthDates = (m) => Array.from({ length: daysIn(m) }, (_, i) => `${m}-${String(i + 1).padStart(2, '0')}`);
/** Last month's Monday–Saturday dates (Sunday is the default week-off). */
const prevWorking = monthDates(prevMonth).filter((d) => dow(d) !== 0);
const roundRupee = (p) => Math.round(p / 100) * 100;

// ---------------------------------------------------------------------------------------------
describe('monthly salary maths (pure)', () => {
  const run = (salary, counts, extra = {}) => computeMonthly({ salary, daysInMonth: 30, counts, rates: PAY_DEFAULTS, month: '2026-12', ...extra });

  it('cuts salary ÷ 30 a day beyond the free leave / absent days', () => {
    expect(run(2000000, { leave: 1 }).calc.cuts).toBe(0); // within the one free day
    const a = run(2000000, { leave: 7 });
    expect(a.calc).toMatchObject({ extraDays: 6, cuts: 400000, perDay: 66667, halfDay: 33333 });
    expect(a.net).toBe(1600000);
    const b = run(2900000, { leave: 1, absent: 1 }); // one day beyond the free one
    expect(b.calc.cuts).toBe(96700); // ₹966.67 rounded to the rupee
    expect(b.net).toBe(2803300);
    expect(run(1000000, { absent: 6 }).calc.cuts).toBe(166700); // 5 × ₹333.33
    expect(run(1700000, { leave: 4, absent: 1 }).calc.cuts).toBe(226700); // 4 × ₹566.67
    expect(run(2000000, { leave: 1.5 }).calc.cuts).toBe(33300); // half a day beyond
    expect(run(2000000, { leave: 3 }, { rules: { ...RULE_DEFAULTS, freeLeaveDays: 3 } }).calc.cuts).toBe(0);
  });

  it('cuts salary ÷ 60 for each permission beyond the free ones and each half day', () => {
    expect(run(1500000, { permissions: 1, absent: 1 }).calc.cuts).toBe(0); // 1 permission (2 free), 1 absent (1 free)
    expect(run(2000000, { permissions: 2 }).calc.cuts).toBe(0);
    const c = run(2000000, { permissions: 3, halfDays: 1 });
    expect(c.calc).toMatchObject({ extraPermissions: 1, halfDays: 1, cuts: 66700 }); // 2 × ₹333.33
    expect(run(2000000, { permissions: 4 }, { rules: { ...RULE_DEFAULTS, freePermissions: 0 } }).calc.cuts).toBe(133300);
    // Cuts never exceed the month's salary.
    expect(run(1000000, { absent: 40 }).calc.cuts).toBe(1000000);
  });

  it('pro-rates the month for someone who joined mid-month', () => {
    const joined = computeMonthly({ salary: 2000000, daysInMonth: 30, counts: { notJoined: 9 } });
    expect(joined.calc.monthSalary).toBe(1400000); // 21 of 30 days
    expect(joined.earned).toBe(1400000);
    const odd = computeMonthly({ salary: 2000000, daysInMonth: 31, counts: { notJoined: 9 } });
    expect(odd.calc.monthSalary).toBe(roundRupee((2000000 * 22) / 31));
    // Per-day cuts stay salary ÷ 30.
    expect(computeMonthly({ salary: 2000000, daysInMonth: 30, counts: { notJoined: 9, absent: 2 } }).calc.cuts).toBe(66700);
  });

  it('applies PF, ESI and the half-year professional tax slab', () => {
    const flags = { pfEnabled: true, pfCapped: true, esiEnabled: true, ptEnabled: true };
    const s = computeMonthly({ salary: 1800000, daysInMonth: 30, counts: {}, flags, rates: PAY_DEFAULTS, month: '2026-12' });
    expect(s.calc).toMatchObject({ pf: 108000, employerPf: 108000, esi: 13500, employerEsi: 58500, pt: 20800 });
    expect(s.net).toBe(1800000 - 108000 - 13500 - 20800);
    // Above the ESI limit there is no ESI; PF is on the capped ₹15,000 wage.
    const high = statutory({ basic: 2000000, earned: 4000000, gross: 4000000, flags, rates: PAY_DEFAULTS, month: '2026-12' });
    expect(high).toMatchObject({ pf: 180000, esi: 0 });
    // Slabs: half-year income up to → tax for the half year.
    expect(ptFor(2100000, PAY_DEFAULTS.ptSlabs)).toBe(0);
    expect(ptFor(2500000, PAY_DEFAULTS.ptSlabs)).toBe(18000);
    expect(ptFor(4500000, PAY_DEFAULTS.ptSlabs)).toBe(42500);
    expect(ptFor(9900000, PAY_DEFAULTS.ptSlabs)).toBe(125000);
    expect(ptMonth(400000, PAY_DEFAULTS)).toBe(3000); // ₹24,000 a half year → ₹180 ÷ 6
    const half = { ...PAY_DEFAULTS, ptMode: 'halfyear' };
    expect(ptMonth(400000, half, '2026-09')).toBe(18000);
    expect(ptMonth(400000, half, '2026-10')).toBe(0);
  });

  it('estimates TDS from the new and old regime slabs or takes a fixed amount', () => {
    expect(annualTax(1250000, 'new')).toBe(0); // taxable ₹11.75 lakh is within the rebate
    expect(annualTax(1280000, 'new')).toBe(5200); // marginal relief: ₹5,000 + cess
    expect(annualTax(1500000, 'new')).toBe(97500);
    expect(annualTax(600000, 'old')).toBe(23400);
    expect(tdsMonth(12500000, 'new')).toBe(812500);
    expect(tdsMonth(2000000, 'fixed', 50000)).toBe(50000);
    expect(tdsMonth(2000000, 'none', 50000)).toBe(0);
  });

  it('adds overtime, advances and adjustments to the slip', () => {
    const days = [{ minutes: 600 }, { minutes: 560 }, { minutes: 300, extra: true }, { minutes: 0 }];
    expect(overtimeFromDays(days, 540)).toBe(60 + 300); // 20 minutes over is ignored
    const s = computeMonthly({
      salary: 2000000, daysInMonth: 30, counts: {}, rules: { ...RULE_DEFAULTS, overtimePerHour: 10000 }, overtimeMinutes: 360,
      advances: [{ kind: 'advance', amount: 200000, label: 'Advance' }, { kind: 'petrol', amount: 50000, label: 'Petrol advance' }],
      adjustments: [{ kind: 'bonus', amount: 100000, reason: 'Festival' }, { kind: 'deduction', amount: 30000, reason: 'Missing tool' }],
    });
    expect(s.calc).toMatchObject({ overtime: 60000, advance: 200000, petrol: 50000, otherPlus: 100000, otherMinus: 30000 });
    expect(s.net).toBe(2000000 + 60000 + 100000 - 200000 - 50000 - 30000);
  });
});

// ---------------------------------------------------------------------------------------------
describe('payroll month, slips, advances and permissions', () => {
  let org, emp, peer, other;
  beforeAll(async () => {
    org = await newOrg('PayMonth');
    emp = await addMember(org, 'staff');
    peer = await addMember(org, 'staff');
    other = await newOrg('PayMonthOther');
  });

  const mark = (userId, date, status) => api.post(`${V}/attendance/corrections`).set(org.auth).send({ userId, date, status, reason: 'Test register' });

  it('saves the monthly salary and per-person rules (payroll managers only)', async () => {
    const body = { joinDate: '2024-01-01', salary: { mode: 'monthly', monthly: 20000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' }, rules: { freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 } };
    expect((await api.put(`${V}/payroll/employees/${emp.id}`).set(emp.auth).send(body)).status).toBe(403);
    const r = await api.put(`${V}/payroll/employees/${emp.id}`).set(org.auth).send(body);
    expect(r.status).toBe(200);
    expect(r.body.data.profile.salary).toMatchObject({ mode: 'monthly', monthly: 2000000, gross: 2000000, tdsMode: 'none' });
    expect(r.body.data.profile.rules).toEqual({ freeLeaveDays: 1, freePermissions: 2, overtimePerHour: 0 });
    // A person without saved rules gets the defaults; joined mid last month.
    const p = await api.put(`${V}/payroll/employees/${peer.id}`).set(org.auth).send({ joinDate: `${prevMonth}-16`, salary: { monthly: 15000 } });
    expect(p.body.data.profile.salary.mode).toBe('monthly');
    expect(p.body.data.profile.rules).toEqual(RULE_DEFAULTS);
    const one = await api.get(`${V}/payroll/employees/${emp.id}`).set(org.auth);
    expect(one.status).toBe(200);
    expect(one.body.data.profile.rules.freePermissions).toBe(2);
    expect((await api.get(`${V}/payroll/employees/${emp.id}`).set(emp.auth)).status).toBe(403);
    expect((await api.put(`${V}/payroll/employees/${emp.id}`).set(org.auth).send({ rules: { freeLeaveDays: -1 } })).status).toBe(422);
  });

  it('computes last month from the register and agrees with the finalised run', async () => {
    const [abs1, abs2, leaveDay, halfDay, ...rest] = prevWorking;
    void abs1; void abs2; // no attendance → absent
    expect((await mark(emp.id, leaveDay, 'leave')).status).toBe(200);
    expect((await mark(emp.id, halfDay, 'half')).status).toBe(200);
    for (const d of rest) expect((await mark(emp.id, d, 'present')).status).toBe(200);
    for (const d of rest.slice(0, 3)) {
      const p = await api.post(`${V}/leave`).set(emp.auth).send({ kind: 'permission', date: d, fromTime: '10:00', toTime: '11:00', reason: 'Bank work' });
      expect(p.status).toBe(201);
      expect((await api.post(`${V}/leave/${p.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).status).toBe(200);
    }
    for (const d of prevWorking.filter((x) => x >= `${prevMonth}-16`)) expect((await mark(peer.id, d, 'present')).status).toBe(200);

    // Staff cannot see a past month that is not finalised, even their own.
    expect((await api.get(`${V}/payroll/months/${prevMonth}/people/${emp.id}`).set(emp.auth)).status).toBe(404);

    const live = await api.get(`${V}/payroll/months/${prevMonth}`).set(org.auth);
    expect(live.status).toBe(200);
    expect(live.body.data.final).toBe(false);
    const row = live.body.data.rows.find((r) => r.userId === emp.id);
    // Leave 1 + absent 2 (1 free) → 2 days ÷ 30; permissions 3 (2 free) + 1 half day → 2 × ÷ 60.
    expect(row).toMatchObject({ salary: 2000000, leave: 1, absent: 2, permissions: 3, halfDays: 1, cuts: 200000, net: 1800000 });
    const p = live.body.data.rows.find((r) => r.userId === peer.id);
    const days = daysIn(prevMonth);
    expect(p).toMatchObject({ salary: 1500000, monthSalary: roundRupee((1500000 * (days - 15)) / days), cuts: 0 });
    expect(live.body.data.totals).toMatchObject({ people: 2, salary: 3500000, cuts: 200000, net: row.net + p.net });

    const slip = await api.get(`${V}/payroll/months/${prevMonth}/people/${emp.id}`).set(org.auth);
    expect(slip.body.data).toMatchObject({ status: 'live', mode: 'monthly', calc: { perDay: 66667, halfDay: 33333, freeLeaveDays: 1, freePermissions: 2, extraDays: 2, extraPermissions: 1, weeklyOff: [0] } });
    expect(slip.body.data.calc.present).toBe(rest.length + 0.5);

    const fin = await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(org.auth);
    expect(fin.status).toBe(200);
    const saved = await api.get(`${V}/payroll/months/${prevMonth}`).set(org.auth);
    expect(saved.body.data.final).toBe(true);
    for (const r of live.body.data.rows) {
      const s = saved.body.data.rows.find((x) => x.userId === r.userId);
      expect({ ...s, slipId: null, status: null }).toEqual({ ...r, slipId: null, status: null });
    }
    expect(saved.body.data.totals).toEqual(live.body.data.totals);
    // Now staff see their own finalised slip but not anyone else's.
    const own = await api.get(`${V}/payroll/months/${prevMonth}/people/${emp.id}`).set(emp.auth);
    expect(own.status).toBe(200);
    expect(own.body.data).toMatchObject({ status: 'finalised', net: 1800000 });
    expect((await api.get(`${V}/payroll/months/${prevMonth}/people/${peer.id}`).set(emp.auth)).status).toBe(404);
  });

  it('gives an advance, notifies the person with the salary left and lists it for the month', async () => {
    expect((await api.post(`${V}/advances`).set(emp.auth).send({ userId: emp.id, amount: 500, givenOn: today })).status).toBe(403);
    // A finalised month is locked.
    expect((await api.post(`${V}/advances`).set(org.auth).send({ userId: emp.id, amount: 500, givenOn: `${prevMonth}-10` })).status).toBe(409);

    const before = (await api.get(`${V}/payroll/months/${month}/people/${emp.id}`).set(org.auth)).body.data.net;
    const r = await api.post(`${V}/advances`).set(org.auth).send({ userId: emp.id, kind: 'petrol', amount: 500, givenOn: today, note: 'Fuel', ref: { kind: 'issue', label: 'should be ignored' } });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ kind: 'petrol', amount: 50000, perMonth: 50000, startMonth: month, salaryLeft: before - 50000 });
    expect(r.body.data.ref?.label).toBeUndefined(); // refs come only from internal callers

    const notes = await api.get(`${V}/notifications`).set(emp.auth);
    const n = notes.body.data.items.find((x) => x.type === 'advance.given');
    expect(n.title).toContain('Petrol advance of ₹500');
    expect(n.body).toContain(`Salary to pay so far for`);
    expect(n.body).toContain(`₹${((before - 50000) / 100).toLocaleString('en-IN')}`);
    expect(n.link).toBe(`/payroll?tab=mine&month=${month}`);

    const view = await api.get(`${V}/payroll/months/${month}`).set(org.auth);
    expect(view.body.data.rows.find((x) => x.userId === emp.id)).toMatchObject({ petrol: 50000, advance: 0 });
    expect(view.body.data.totals.petrol).toBe(50000);
    expect(view.body.data.advances.find((a) => a.id === r.body.data.id)).toMatchObject({ kind: 'petrol', thisMonth: 50000, givenOn: today, createdByName: expect.any(String), note: 'Fuel' });

    expect((await api.delete(`${V}/advances/${r.body.data.id}`).set(org.auth)).status).toBe(204);
    const after = await api.get(`${V}/payroll/months/${month}`).set(org.auth);
    expect(after.body.data.advances.find((a) => a.id === r.body.data.id)).toBeUndefined();
    expect(after.body.data.rows.find((x) => x.userId === emp.id).petrol).toBe(0);
  });

  it('keeps the link to what caused an advance (internal callers, e.g. missing material)', async () => {
    const { buildContext } = await import('../src/middleware/auth.js');
    const { runWithTenant } = await import('../src/utils/tenantContext.js');
    const advances = await import('../src/modules/hr/advances.service.js');
    const ctx = await buildContext(org.token);
    const refId = '64b7f0c2a1b2c3d4e5f60718';
    const a = await runWithTenant(ctx.tenantId, () => advances.create(ctx, { userId: emp.id, amount: 30000, givenOn: today, ref: { kind: 'issue', id: refId, label: 'Ticket #123 · Cable × 2 missing' } }));
    expect(a.ref).toMatchObject({ kind: 'issue', label: 'Ticket #123 · Cable × 2 missing' });
    expect(String(a.ref.id)).toBe(refId);
    const view = await api.get(`${V}/payroll/months/${month}`).set(org.auth);
    expect(view.body.data.advances.find((x) => x.id === String(a.id))).toMatchObject({ kind: 'advance', thisMonth: 30000, ref: { kind: 'issue', id: refId, label: 'Ticket #123 · Cable × 2 missing' } });
    expect(view.body.data.rows.find((x) => x.userId === emp.id).advance).toBe(30000);
    const slip = await api.get(`${V}/payroll/months/${month}/people/${emp.id}`).set(org.auth);
    expect(slip.body.data.deductions.find((d) => d.key === 'advance').label).toContain('Ticket #123 · Cable × 2 missing');
    const notes = await api.get(`${V}/notifications`).set(emp.auth);
    expect(notes.body.data.items.some((x) => x.type === 'advance.given' && x.title.includes('Ticket #123'))).toBe(true);
  });

  it('sends slips to everyone in the app and says push is not set up', async () => {
    const r = await api.post(`${V}/payroll/months/${month}/send-slips`).set(org.auth);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ notified: 2, final: false, push: { configured: false }, email: null });
    const notes = await api.get(`${V}/notifications`).set(peer.auth);
    const n = notes.body.data.items.find((x) => x.type === 'payroll.slip');
    expect(n.title).toContain('so far');
    expect(n.link).toBe(`/payroll?tab=mine&month=${month}`);
    // A past month that is not finalised cannot be sent; a finalised one goes out with the email status.
    expect((await api.post(`${V}/payroll/months/${shiftMonth(month, -3)}/send-slips`).set(org.auth)).status).toBe(409);
    const fin = await api.post(`${V}/payroll/months/${prevMonth}/send-slips`).set(org.auth);
    expect(fin.body.data).toMatchObject({ notified: 2, final: true, email: { delivered: false, reason: 'SMTP_NOT_CONFIGURED' }, push: { configured: false } });
    expect((await api.post(`${V}/payroll/months/${month}/send-slips`).set(emp.auth)).status).toBe(403);
  });

  it('prints every slip and downloads the month as CSV for payroll managers only', async () => {
    const print = await api.get(`${V}/payroll/months/${month}/slips`).set(org.auth);
    expect(print.status).toBe(200);
    expect(print.body.data).toMatchObject({ month, final: false, inProgress: true });
    expect(print.body.data.slips).toHaveLength(2);
    expect(print.body.data.slips[0]).toMatchObject({ status: 'live', mode: 'monthly', calc: expect.objectContaining({ perDay: expect.any(Number) }) });
    expect(JSON.stringify(print.body.data)).not.toMatch(/accountEnc/);

    const csv = await api.get(`${V}/payroll/months/${prevMonth}/csv`).set(org.auth);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Salary to pay (Rs)');
    expect(csv.text).toContain('18000.00');
    const { AuditLog } = await import('../src/models/index.js');
    expect(await AuditLog.exists({ tenantId: org.user.tenantId, action: 'payroll.export_month' }).setOptions({ crossTenant: true })).toBeTruthy();

    for (const path of [`/payroll/months/${month}`, `/payroll/months/${month}/slips`, `/payroll/months/${month}/csv`]) {
      expect((await api.get(`${V}${path}`).set(emp.auth)).status).toBe(403);
    }
  });

  it('shows staff only their own slip so far, and nothing across organizations', async () => {
    const own = await api.get(`${V}/payroll/months/${month}/people/${emp.id}`).set(emp.auth);
    expect(own.status).toBe(200);
    expect(own.body.data).toMatchObject({ status: 'live', inProgress: true, userId: emp.id });
    expect((await api.get(`${V}/payroll/months/${month}/people/${peer.id}`).set(emp.auth)).status).toBe(404);
    expect((await api.get(`${V}/payroll/months/${month}/people/${emp.id}`).set(other.auth)).status).toBe(404);
    const theirs = await api.get(`${V}/payroll/months/${month}`).set(other.auth);
    expect(theirs.body.data.rows).toHaveLength(0);
    expect((await api.get(`${V}/payroll/months/${shiftMonth(month, 1)}`).set(org.auth)).status).toBe(400);
  });

  it('counts only days up to today in the month so far, but pro-rates a joiner over the whole month', async () => {
    const later = monthDates(month).filter((d) => d > today && dow(d) !== 0);
    if (!later.length) return; // last working day of the month: nothing later to test
    const before = (await api.get(`${V}/payroll/months/${month}`).set(org.auth)).body.data.rows.find((r) => r.userId === emp.id);
    const lv = await api.post(`${V}/leave`).set(emp.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: later[0], reason: 'Family function' });
    expect(lv.status).toBe(201);
    expect((await api.post(`${V}/leave/${lv.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).status).toBe(200);
    const after = (await api.get(`${V}/payroll/months/${month}`).set(org.auth)).body.data.rows.find((r) => r.userId === emp.id);
    expect(after).toMatchObject({ leave: before.leave, cuts: before.cuts, net: before.net });

    const late = await addMember(org, 'technician');
    expect((await api.put(`${V}/payroll/employees/${late.id}`).set(org.auth).send({ joinDate: later[0], salary: { monthly: 30000 } })).status).toBe(200);
    const row = (await api.get(`${V}/payroll/months/${month}`).set(org.auth)).body.data.rows.find((r) => r.userId === late.id);
    const days = daysIn(month);
    const notJoined = Number(later[0].slice(8)) - 1;
    expect(row).toMatchObject({ salary: 3000000, monthSalary: roundRupee((3000000 * (days - notJoined)) / days), cuts: 0, absent: 0 });
  });

  it('keeps the deduction rates (half-year PT slabs) editable by payroll managers', async () => {
    const def = await api.get(`${V}/payroll/settings`).set(org.auth);
    expect(def.body.data).toMatchObject({ pfRate: 12, pfCompanyRate: 12, pfBasicPct: 50, pfWageCap: 1500000, esiRate: 0.75, esiCompanyRate: 3.25, esiLimit: 2100000, ptState: 'Tamil Nadu', ptMode: 'monthly' });
    expect(def.body.data.ptSlabs.map((s) => [s.upTo, s.amount])).toEqual([[2100000, 0], [3000000, 18000], [4500000, 42500], [6000000, 93000], [7500000, 102500], [null, 125000]]);
    const body = { pfRate: 12, pfCompanyRate: 13, pfBasicPct: 40, pfWageCap: 15000, esiRate: 0.75, esiCompanyRate: 3.25, esiLimit: 21000, ptState: 'Karnataka', ptMode: 'halfyear', ptSlabs: [{ upTo: null, amount: 1200 }, { upTo: 90000, amount: 0 }] };
    expect((await api.put(`${V}/payroll/settings`).set(emp.auth).send(body)).status).toBe(403);
    const s = await api.put(`${V}/payroll/settings`).set(org.auth).send(body);
    expect(s.status).toBe(200);
    expect(s.body.data).toMatchObject({ pfCompanyRate: 13, pfBasicPct: 40, ptState: 'Karnataka', ptMode: 'halfyear', ptSlabs: [{ upTo: 9000000, amount: 0 }, { upTo: null, amount: 120000 }] });
  });

  it('reads slabs saved in the old monthly form as the same tax', async () => {
    const o = await newOrg('LegacyRates');
    const { setSetting } = await import('../src/services/settings.service.js');
    await setSetting({ tenantId: o.user.tenantId }, 'payroll.rules', { ptSlabs: [{ upTo: 2499900, amount: 0 }, { upTo: null, amount: 20000 }] });
    const r = await api.get(`${V}/payroll/settings`).set(o.auth);
    expect(r.body.data.ptMode).toBe('monthly');
    expect(r.body.data.ptSlabs).toEqual([{ upTo: 2499900 * 6, amount: 0 }, { upTo: null, amount: 120000 }]);
    expect(ptMonth(3000000, r.body.data)).toBe(20000); // still ₹200 a month above ₹24,999
  });
});

// ---------------------------------------------------------------------------------------------
describe('demo payroll seed', () => {
  it('gives every active member a salary, advances both months and last month finalised', async () => {
    const { logger } = await import('../src/utils/logger.js');
    const errors = vi.spyOn(logger, 'error');
    const { seedDemo } = await import('../src/scripts/seed-lib.js');
    const res = await seedDemo({ email: 'admin@demo.local' });
    expect(res?.email).toBe('admin@demo.local');
    expect(errors.mock.calls.filter(([o]) => o?.module === 'hr')).toEqual([]);
    errors.mockRestore();

    const { User } = await import('../src/models/index.js');
    const { HrProfile, PayrollRun, Advance } = await import('../src/modules/hr/models.js');
    const admin = await User.findOne({ email: 'admin@demo.local' }).setOptions({ crossTenant: true });
    const tid = admin.tenantId;
    const people = await User.find({ tenantId: tid, status: 'active' }).setOptions({ crossTenant: true });
    const profiles = await HrProfile.find({ tenantId: tid }).setOptions({ crossTenant: true });
    for (const u of people) {
      const p = profiles.find((x) => String(x.userId) === String(u._id));
      expect(p, u.name).toBeTruthy();
      expect(p.salary.mode).toBe('monthly');
      expect(p.salary.monthly).toBeGreaterThanOrEqual(1000000);
      expect(p.salary.monthly).toBeLessThanOrEqual(4500000);
      expect(p.bank.bankName).toContain('Sample');
      expect(p.joinDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(profiles.some((p) => p.joinDate.startsWith(prevMonth))).toBe(true);
    expect(profiles.some((p) => p.salary.pfEnabled) && profiles.some((p) => p.salary.esiEnabled) && profiles.some((p) => p.salary.ptEnabled)).toBe(true);
    expect(await PayrollRun.exists({ tenantId: tid, month: prevMonth, status: 'finalised' }).setOptions({ crossTenant: true })).toBeTruthy();
    const advs = await Advance.find({ tenantId: tid }).setOptions({ crossTenant: true });
    expect(advs.some((a) => a.kind === 'petrol' && a.startMonth === month)).toBe(true);
    expect(advs.some((a) => a.kind === 'petrol' && a.startMonth === prevMonth)).toBe(true);
    expect(advs.some((a) => a.kind === 'advance' && a.startMonth === month)).toBe(true);

    const login = await api.post(`${V}/auth/login`).send({ email: 'admin@demo.local', password: res.password });
    const auth = { Authorization: `Bearer ${login.body.data.accessToken}` };
    const view = await api.get(`${V}/payroll/months/${month}`).set(auth);
    expect(view.status).toBe(200);
    expect(view.body.data.rows).toHaveLength(people.length);
    expect(view.body.data.totals.salary).toBe(view.body.data.rows.reduce((t, r) => t + r.salary, 0));
    expect(view.body.data.advances.length).toBeGreaterThan(0);
    const last = await api.get(`${V}/payroll/months/${prevMonth}`).set(auth);
    expect(last.body.data.final).toBe(true);
    expect(last.body.data.rows.length).toBeGreaterThan(0);
  }, 180000);
});

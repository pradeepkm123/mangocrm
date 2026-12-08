import { User } from '../../models/index.js';
import { addPayAdjustment } from '../../services/stock.service.js';
import { encrypt } from '../../utils/crypto.js';
import { HrProfile } from './models.js';
import { todayYmd } from './calendar.js';
import { runPayroll, finalise, notifySlips } from './payroll.service.js';
import * as advances from './advances.service.js';

const prevMonthOf = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 2, 1)).toISOString().slice(0, 7); };
const monthsAgo = (today, n) => { const [y, m] = today.split('-').map(Number); return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 10); };

/**
 * Monthly salary (₹), joining date, PF / ESI / PT, TDS and per-person rules for the demo team.
 * `joined`: a fixed date, or { monthsAgo } for someone who joined within the last year.
 */
const PLAN = {
  admin: { salary: 45000, joined: '2021-04-01', pf: true, pt: true, tdsMode: 'fixed', tds: 500 },
  manager: { salary: 38000, joined: '2022-06-01', pf: true, pt: true, tdsMode: 'new' },
  leader: { salary: 32000, joined: '2023-01-02', pf: true, pt: true },
  sales: { salary: 26000, joined: { monthsAgo: 10 }, pf: true, pt: true },
  sales2: { salary: 22000, joined: 'mid-last-month', pf: true },
  tech: { salary: 20000, joined: '2023-08-01', pf: true, esi: true, overtime: 100 },
  tech2: { salary: 18000, joined: { monthsAgo: 7 }, pf: true, esi: true, overtime: 100 },
  support: { salary: 17000, joined: { monthsAgo: 4 }, esi: true },
  staff: { salary: 12000, joined: '2024-02-01', freeLeaveDays: 2 },
};
/** For people added by other demo seeds: cycled. */
const MORE = [
  { salary: 15000, joined: { monthsAgo: 3 }, esi: true },
  { salary: 24000, joined: '2022-11-01', pf: true, pt: true },
  { salary: 13000, joined: { monthsAgo: 6 }, esi: true },
  { salary: 30000, joined: '2021-09-01', pf: true, pt: true },
  { salary: 10000, joined: { monthsAgo: 2 } },
  { salary: 19000, joined: '2024-07-01', pf: true, esi: true, overtime: 80 },
  { salary: 35000, joined: '2022-03-01', pf: true, pt: true, tdsMode: 'old' },
  { salary: 16000, joined: { monthsAgo: 9 }, esi: true },
];

/**
 * Demo payroll: a monthly salary, pay rules and sample bank details for every active member, salary
 * and petrol advances this month and last month, a bonus, and last month's payroll finalised (slips
 * sent in the app). Runs after the attendance demo data, because salaries are cut from attendance.
 */
export async function seedPayroll({ users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const tid = ctx.tenantId;
  const today = todayYmd();
  const month = today.slice(0, 7);
  const prev = prevMonthOf(month);
  const keyOf = new Map(Object.entries(users).map(([k, u]) => [String(u._id), k]));

  const people = await User.find({ tenantId: tid, status: 'active' }).sort({ createdAt: 1 }).select('name');
  let extra = 0;
  for (const [i, u] of people.entries()) {
    const k = keyOf.get(String(u._id));
    const plan = PLAN[k] || MORE[extra++ % MORE.length];
    const joinDate = plan.joined === 'mid-last-month' ? `${prev}-10` : typeof plan.joined === 'object' ? monthsAgo(today, plan.joined.monthsAgo) : plan.joined;
    const account = `9999${String(10000000 + i * 7919).slice(-8)}`; // sample numbers, not real accounts
    const first = u.name.split(' ')[0].toLowerCase().replace(/[^a-z]/g, '') || 'staff';
    await HrProfile.findOneAndUpdate({ tenantId: tid, userId: u._id }, {
      $set: {
        employeeCode: `EMP${String(101 + i).padStart(3, '0')}`,
        joinDate,
        salary: {
          mode: 'monthly', monthly: plan.salary * 100, gross: plan.salary * 100, basic: 0, hra: 0, allowances: 0,
          pfEnabled: !!plan.pf, pfCapped: true, esiEnabled: !!plan.esi, ptEnabled: !!plan.pt,
          tdsMode: plan.tdsMode || 'none', tds: plan.tdsMode === 'fixed' ? plan.tds * 100 : 0,
        },
        payRules: { freeLeaveDays: plan.freeLeaveDays ?? 1, freePermissions: 2, overtimePerHour: (plan.overtime || 0) * 100 },
        bank: {
          accountName: u.name, bankName: 'Sample Bank (demo)', branch: 'Demo branch', ifsc: `SMPL0${String(100001 + i).slice(-6)}`,
          accountEnc: encrypt(account), last4: account.slice(-4), upi: `${first}.sample@upi`,
        },
        updatedBy: ctx.userId,
      },
    }, { upsert: true, setDefaultsOnInsert: true });
  }

  // Last month: a bonus, two advances, a petrol advance and one advance spread over three months.
  const who = (k) => users[k]?._id;
  const give = async (k, body) => { if (who(k)) await advances.create(ctx, { userId: String(who(k)), ...body }); };
  if (who('sales')) await addPayAdjustment(ctx, { userId: who('sales'), month: prev, kind: 'bonus', amount: 200000, reason: 'Target achievement bonus', ref: { kind: 'Manual', label: 'Added in Payroll' } });
  await give('tech2', { kind: 'advance', amount: 300000, givenOn: `${prev}-05`, note: 'Medical expenses' });
  await give('staff', { kind: 'petrol', amount: 60000, givenOn: `${prev}-12`, note: 'Fuel for deliveries' });
  await give('support', { kind: 'advance', amount: 150000, givenOn: `${prev}-20`, note: 'School fees' });
  await give('leader', { kind: 'advance', amount: 600000, givenOn: `${prev}-08`, perMonth: 200000, startMonth: prev, note: 'House shifting, recovered over three months' });

  await runPayroll(ctx, { month: prev });
  await finalise(ctx, prev);
  await notifySlips(ctx, prev);

  // This month (dates up to today, so the "so far" view has them).
  const day = (n) => { const d = `${month}-${String(n).padStart(2, '0')}`; return d > today ? today : d; };
  await give('tech', { kind: 'advance', amount: 200000, givenOn: day(2), note: 'Bike repair' });
  await give('staff', { kind: 'petrol', amount: 50000, givenOn: day(3), note: 'Fuel for site visits' });
  await give('sales', { kind: 'petrol', amount: 80000, givenOn: day(4), note: 'Fuel for customer visits' });
  if (today >= `${month}-06`) await give('tech2', { kind: 'advance', amount: 100000, givenOn: day(6), note: 'Phone repair' });
}

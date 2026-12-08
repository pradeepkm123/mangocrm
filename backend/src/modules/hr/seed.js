import { setSetting } from '../../services/settings.service.js';
import { addPayAdjustment } from '../../services/stock.service.js';
import { encrypt } from '../../utils/crypto.js';
import { HrProfile, Advance } from './models.js';
import { ATT_KEY, ATT_DEFAULTS, todayYmd } from './calendar.js';
import { runPayroll, finalise } from './payroll.service.js';
import { seedAttendance } from './seed-attendance.js';

const OFFICE = { id: 'hq', name: 'Head office, Anna Salai', lat: 13.0604, lng: 80.2496, radius: 200 };
/** Deterministic 0..1 noise so the demo looks the same on every seed. */
const noise = (a, b) => { const x = Math.sin(a * 9301.7 + b * 49297.3) * 233280; return x - Math.floor(x); };
const prevMonth = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 2, 1)).toISOString().slice(0, 7); };

const SALARY = {
  // gross ₹/month, PF, ESI, PT, TDS ₹
  manager: [60000, true, false, true, 2500],
  leader: [42000, true, false, true, 0],
  sales: [25000, true, false, true, 0],
  sales2: [22000, true, false, false, 0],
  tech: [19000, true, true, false, 0],
  tech2: [18000, true, true, false, 0],
  support: [20000, true, true, false, 0],
  staff: [14000, false, true, false, 0],
};
const BANKS = [['State Bank of India', 'SBIN0000812', 'Anna Salai'], ['Indian Bank', 'IDIB000A031', 'Mount Road'], ['HDFC Bank', 'HDFC0001234', 'T. Nagar']];

/** Demo HR data: office rules, salary structures, attendance (seed-attendance.js), an advance and last month's payroll. */
export async function seed({ users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const tid = ctx.tenantId;
  const settings = { ...ATT_DEFAULTS, offices: [OFFICE], geofence: 'flag', selfie: 'optional', shiftStart: '09:30', shiftEnd: '18:30', graceMinutes: 15, halfDayHours: 4, weeklyOff: [0] };
  await setSetting(ctx, ATT_KEY, settings);

  const month = todayYmd().slice(0, 7);
  const prev = prevMonth(month);
  const keys = Object.keys(SALARY);

  // HR profiles: joining dates, structures (50% basic, 20% HRA, rest allowances), bank accounts.
  for (const [i, k] of keys.entries()) {
    const [gross, pf, esi, pt, tds] = SALARY[k];
    const basic = Math.round(gross * 0.5) * 100, hra = Math.round(gross * 0.2) * 100;
    const [bankName, ifsc, branch] = BANKS[i % BANKS.length];
    const account = `${3000 + i}${String(Math.floor(noise(i, 7) * 1e8)).padStart(8, '0')}`;
    await HrProfile.findOneAndUpdate({ tenantId: tid, userId: users[k]._id }, {
      $set: {
        employeeCode: `EMP${String(i + 101).padStart(3, '0')}`,
        joinDate: k === 'sales2' ? `${prev}-10` : `${2021 + (i % 4)}-${String(1 + ((i * 5) % 12)).padStart(2, '0')}-01`,
        salary: { basic, hra, allowances: gross * 100 - basic - hra, gross: gross * 100, pfEnabled: pf, pfCapped: true, esiEnabled: esi, ptEnabled: pt, tds: tds * 100 },
        ...(k === 'staff' ? {} : { bank: { accountName: users[k].name, bankName, ifsc, branch, accountEnc: encrypt(account), last4: account.slice(-4), upi: `${users[k].name.split(' ')[0].toLowerCase()}@okaxis` } }),
        updatedBy: ctx.userId,
      },
    }, { upsert: true, setDefaultsOnInsert: true });
  }

  // Attendance, leave, permissions, attendance requests and special leave for every active person.
  await seedAttendance({ ctx, users });

  // A bonus last month, an advance being recovered, then last month's payroll (finalised).
  await addPayAdjustment(ctx, { userId: users.sales._id, month: prev, kind: 'bonus', amount: 200000, reason: 'Target achievement bonus', ref: { kind: 'Manual', label: 'Added in Payroll' } });
  await Advance.create({ tenantId: tid, userId: users.tech._id, amount: 1000000, givenOn: `${prev}-05`, perMonth: 250000, startMonth: prev, note: 'Bike repair', createdBy: ctx.userId, createdByName: users.admin.name });
  await runPayroll(ctx, { month: prev });
  await finalise(ctx, prev);
}

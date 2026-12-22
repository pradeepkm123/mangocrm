import { setSetting } from '../../services/settings.service.js';
import { ATT_KEY, ATT_DEFAULTS } from './calendar.js';
import { seedAttendance } from './seed-attendance.js';
import { seedPayroll } from './seed-payroll.js';
import { EAST_OFFICES } from '../../scripts/demo-data.js';
import { Branch } from '../branches/index.js';

const OFFICE = { id: 'hq', name: 'Head office, Anna Salai', lat: 13.0604, lng: 80.2496, radius: 200 };

/**
 * Demo HR data: office rules (the head office, and the Bhubaneswar and Kolkata branch offices, where
 * those branches' people check in), then attendance, leave, permissions, attendance requests and special
 * leave for every active person (seed-attendance.js), then salaries, advances and last month's
 * finalised payroll (seed-payroll.js). Payroll reads attendance and leave, so it always runs last.
 */
export async function seed({ users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const leaveTypes = [...ATT_DEFAULTS.leaveTypes.slice(0, 2), { name: 'Emergency Leave', paid: true }, ...ATT_DEFAULTS.leaveTypes.slice(2)];
  // A branch office only where the demo has that branch (its id is the branch code in lower case).
  const codes = new Set((await Branch.find({ tenantId: ctx.tenantId }).select('code').lean()).map((b) => String(b.code || '').toLowerCase()));
  const settings = { ...ATT_DEFAULTS, offices: [OFFICE, ...EAST_OFFICES.filter((o) => codes.has(o.id))], geofence: 'flag', selfie: 'optional', shiftStart: '09:30', shiftEnd: '18:30', graceMinutes: 15, halfDayHours: 4, weeklyOff: [0], leaveTypes };
  await setSetting(ctx, ATT_KEY, settings);

  await seedAttendance({ ctx, users });
  await seedPayroll({ users, ctxFor });
}

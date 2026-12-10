import { setSetting } from '../../services/settings.service.js';
import { ATT_KEY, ATT_DEFAULTS } from './calendar.js';
import { seedAttendance } from './seed-attendance.js';
import { seedPayroll } from './seed-payroll.js';

const OFFICE = { id: 'hq', name: 'Head office, Anna Salai', lat: 13.0604, lng: 80.2496, radius: 200 };

/**
 * Demo HR data: office rules, then attendance, leave, permissions, attendance requests and special
 * leave for every active person (seed-attendance.js), then salaries, advances and last month's
 * finalised payroll (seed-payroll.js). Payroll reads attendance and leave, so it always runs last.
 */
export async function seed({ users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const leaveTypes = [...ATT_DEFAULTS.leaveTypes.slice(0, 2), { name: 'Emergency Leave', paid: true }, ...ATT_DEFAULTS.leaveTypes.slice(2)];
  const settings = { ...ATT_DEFAULTS, offices: [OFFICE], geofence: 'flag', selfie: 'optional', shiftStart: '09:30', shiftEnd: '18:30', graceMinutes: 15, halfDayHours: 4, weeklyOff: [0], leaveTypes };
  await setSetting(ctx, ATT_KEY, settings);

  await seedAttendance({ ctx, users });
  await seedPayroll({ users, ctxFor });
}

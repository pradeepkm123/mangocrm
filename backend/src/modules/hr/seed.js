import { setSetting } from '../../services/settings.service.js';
import { Holiday } from '../holidays/model.js';
import { Attendance, LeaveRequest, CompanyLeave } from './models.js';
import { ATT_KEY, ATT_DEFAULTS, todayYmd, addDays, dow, atIST, istHM, lateInfo, monthBounds, fromMin, workingDaysIn } from './calendar.js';
import { seedPayroll } from './seed-payroll.js';

const OFFICE = { id: 'hq', name: 'Head office, Anna Salai', lat: 13.0604, lng: 80.2496, radius: 200 };
/** Deterministic 0..1 noise so the demo looks the same on every seed. */
const noise = (a, b) => { const x = Math.sin(a * 9301.7 + b * 49297.3) * 233280; return x - Math.floor(x); };
const prevMonth = (m) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 2, 1)).toISOString().slice(0, 7); };

const STAFF = ['manager', 'leader', 'sales', 'sales2', 'tech', 'tech2', 'support', 'staff'];

/** Demo HR data: office rules, ~5 weeks of attendance and leave; then payroll (seed-payroll.js). */
export async function seed({ users, ctxFor }) {
  const ctx = await ctxFor(users.admin);
  const tid = ctx.tenantId;
  const settings = { ...ATT_DEFAULTS, offices: [OFFICE], geofence: 'flag', selfie: 'optional', shiftStart: '09:30', shiftEnd: '18:30', graceMinutes: 15, halfDayHours: 4, weeklyOff: [0] };
  await setSetting(ctx, ATT_KEY, settings);

  const today = todayYmd();
  const month = today.slice(0, 7);
  const prev = prevMonth(month);
  const start = monthBounds(prev).from;
  const keys = STAFF;

  // Leave (created first so attendance skips those days).
  const offDays = new Set((await Holiday.find({ tenantId: tid, isHoliday: true, date: { $gte: start, $lte: addDays(today, 30) } })).map((h) => h.date));
  const isWorking = (d) => !offDays.has(d) && !settings.weeklyOff.includes(dow(d));
  const nthWorking = (from, n) => { let d = from, c = 0; for (;;) { if (isWorking(d) && ++c === n) return d; d = addDays(d, 1); } };
  const decided = { decidedBy: users.admin._id, decidedByName: users.admin.name, decidedAt: new Date() };
  const leaves = [
    { userId: users.tech._id, kind: 'leave', leaveType: 'Casual Leave', paid: true, from: nthWorking(start, 9), to: nthWorking(start, 10), reason: 'Family function in native place', status: 'approved', ...decided },
    { userId: users.staff._id, kind: 'leave', leaveType: 'Unpaid Leave', paid: false, from: nthWorking(start, 15), to: nthWorking(start, 15), reason: 'Personal work', status: 'approved', ...decided },
    { userId: users.sales2._id, kind: 'leave', leaveType: 'Casual Leave', paid: true, from: nthWorking(addDays(today, 6), 1), to: nthWorking(addDays(today, 6), 2), reason: 'Sister’s wedding', status: 'pending' },
    { userId: users.leader._id, kind: 'leave', leaveType: 'Earned Leave', paid: true, from: nthWorking(addDays(today, 12), 1), to: nthWorking(addDays(today, 12), 3), reason: 'Vacation with family', status: 'approved', ...decided, cancelRequest: { reason: 'Trip postponed, will apply again later', at: new Date() } },
    { userId: users.tech2._id, kind: 'leave', leaveType: 'Sick Leave', paid: true, from: nthWorking(start, 18), to: nthWorking(start, 18), reason: 'Fever', status: 'rejected', ...decided, decisionNote: 'Urgent installation that day — please take another day' },
    { userId: users.support._id, kind: 'permission', from: addDays(today, 1), to: addDays(today, 1), fromTime: '09:30', toTime: '11:00', reason: 'Bank work in the morning', status: 'pending' },
  ];
  if (!isWorking(leaves[5].from)) leaves[5].from = leaves[5].to = nthWorking(addDays(today, 1), 1);
  for (const l of leaves) l.days = l.kind === 'leave' ? await workingDaysIn(ctx, settings, l.from, l.to) : 0;
  await LeaveRequest.insertMany(leaves.map((l) => ({ ...l, tenantId: tid })));
  const onLeave = new Set(leaves.filter((l) => l.status === 'approved' && !l.cancelRequest).flatMap((l) => {
    const out = []; for (let d = l.from; d <= l.to; d = addDays(d, 1)) out.push(`${l.userId}|${d}`); return out;
  }));

  // Company permission: everyone may leave early on one day last month.
  const poojaDay = nthWorking(start, 20);
  await CompanyLeave.create({ tenantId: tid, kind: 'permission', from: poojaDay, to: poojaDay, fromTime: '16:00', toTime: '18:30', reason: 'Office pooja — leave early', everyone: true, userIds: Object.values(users).map((u) => u._id), createdBy: ctx.userId, createdByName: users.admin.name });

  // Attendance from the first of last month to today.
  const nowMin = Number(istHM(new Date()).slice(0, 2)) * 60 + Number(istHM(new Date()).slice(3));
  const people = ['admin', ...keys];
  const docs = [];
  for (let d = start, di = 0; d <= today; d = addDays(d, 1), di++) {
    if (!isWorking(d)) continue;
    for (const [ui, k] of people.entries()) {
      const u = users[k];
      if (k === 'sales2' && d < `${prev}-10`) continue;
      if (onLeave.has(`${u._id}|${d}`)) continue;
      const r = noise(ui + 1, di + 1);
      if (d !== today && r < 0.05) continue; // absent
      const late = r > 0.88;
      const inMin = late ? 590 + Math.floor(noise(ui, di) * 40) : 545 + Math.floor(noise(di, ui) * 35);
      if (d === today && (nowMin < inMin || r < 0.2)) continue; // not in yet today
      const half = r > 0.05 && r < 0.09;
      const outMin = half ? 780 + Math.floor(noise(ui, di + 3) * 30) : 1110 + Math.floor(noise(ui + 3, di) * 45);
      const field = (k === 'tech' || k === 'tech2') && noise(di, ui + 9) > 0.7;
      const at = (m) => ({
        at: atIST(d, fromMin(m)), lat: OFFICE.lat + (field ? 0.028 : (noise(m, ui) - 0.5) * 0.0015), lng: OFFICE.lng + (field ? 0.011 : (noise(ui, m) - 0.5) * 0.0015),
        accuracy: 8 + Math.floor(noise(m, di) * 30), distanceM: field ? 3260 : Math.floor(noise(di, m) * 90), officeName: OFFICE.name, outside: field, by: 'self',
      });
      const doc = { tenantId: tid, userId: u._id, date: d, checkIn: at(inMin), ...lateInfo(settings, fromMin(inMin)) };
      if (d !== today) doc.checkOut = at(outMin);
      docs.push(doc);
    }
  }
  await Attendance.insertMany(docs);

  // Payroll reads attendance and leave, so it seeds last (keep it after any other attendance seed).
  await seedPayroll({ users, ctxFor });
}

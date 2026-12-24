import { z } from 'zod';
import { fields } from '../../validators/index.js';

const { id, ymd, str, optStr, rupees } = fields;
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
const optHm = hm.optional().or(z.literal('').transform(() => undefined));
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
const positive = rupees.refine((v) => v > 0, 'Enter an amount greater than zero');
const bool = z.boolean();

// ---------- Attendance ----------
export const punch = z.object({
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  accuracy: z.number().min(0).max(100000).optional(),
  selfieId: id.optional(),
}).refine((v) => (v.lat === undefined) === (v.lng === undefined), { message: 'Send both latitude and longitude', path: ['lat'] });

export const settings = z.object({
  offices: z.array(z.object({
    id: optStr(24),
    name: str(80).min(2, 'Name the office'),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    radius: z.coerce.number().int().min(20).max(5000),
  })).max(20).optional(),
  geofence: z.enum(['flag', 'block', 'request']).optional(),
  selfie: z.enum(['off', 'optional', 'required']).optional(),
  shiftStart: hm.optional(),
  shiftEnd: hm.optional(),
  graceMinutes: z.coerce.number().int().min(0).max(240).optional(),
  halfDayHours: z.coerce.number().min(0).max(12).optional(),
  weeklyOff: z.array(z.number().int().min(0).max(6)).max(6).optional(),
  // perYear: days a person may take of this type in a calendar year (unset or 0: no limit).
  leaveTypes: z.array(z.object({ name: str(60).min(2), paid: bool, perYear: z.coerce.number().min(0).max(366).optional().nullable() })).min(1, 'Keep at least one leave type').max(20).optional(),
});

export const correction = z.object({
  userId: id,
  date: ymd,
  checkIn: hm.optional().or(z.literal('')),
  checkOut: hm.optional().or(z.literal('')),
  status: z.enum(['auto', 'present', 'half', 'absent', 'leave', 'holiday', 'weekoff']).optional(),
  reason: str(300).min(3, 'Give a reason for the correction'),
}).refine((v) => v.checkIn !== undefined || v.checkOut !== undefined || v.status !== undefined, { message: 'Change a time or the day status', path: ['status'] });

export const monthQuery = z.object({ month: month.optional(), userId: id.optional() });
export const teamExport = z.object({ month: month.optional(), sort: z.enum(['best', 'late', 'absent', 'hours']).optional() });
export const dateQuery = z.object({ date: ymd.optional() });

/**
 * Attendance request, sent for approval with the location pin, the customer and a reason.
 * - From the check-in button outside the office radius: `type`, a punch now.
 * - From the request form (at a customer site, or forgot to check in / out): `date` (today or the
 *   last 30 days) with a check-in and/or check-out time.
 * `where` says where they worked: `office` (place: which office, else the nearest) and `home` need
 * nothing more; `customer` takes a customer from the CRM (`customerId`) or typed (`place`); `other`
 * (and older clients that send no `where`) types the place.
 */
export const SITE_WHERE = ['office', 'home', 'customer', 'other'];
export const siteRequest = z.object({
  type: z.enum(['in', 'out']).optional(),
  date: ymd.optional(),
  checkIn: optHm,
  checkOut: optHm,
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  accuracy: z.number().min(0).max(100000).optional(),
  where: z.enum(SITE_WHERE).optional(),
  customerId: id.optional(),
  place: optStr(120),
  phone: fields.optPhone,
  reason: optStr(300), // optional: where they worked and the pin already explain most requests
})
  .refine((v) => v.type || v.checkIn || v.checkOut, { message: 'Fill the check-in or the check-out time', path: ['checkIn'] })
  .refine((v) => !v.type || (!v.date && !v.checkIn && !v.checkOut), { message: 'Send either a punch now or a date with times', path: ['type'] })
  .refine((v) => !v.customerId || !v.where || v.where === 'customer', { message: 'A customer goes with “Customer site”', path: ['customerId'] })
  .refine((v) => v.where === 'office' || v.where === 'home' || v.customerId || (v.place || '').length >= 2, {
    message: 'Pick the customer or type the place, e.g. the customer’s name or area', path: ['place'],
  });

/** One person's own shift rules; null clears them (back to the organization's). */
export const personRules = z.object({
  rules: z.object({
    shiftStart: hm.optional(),
    shiftEnd: hm.optional(),
    graceMinutes: z.coerce.number().int().min(0).max(240).optional(),
    weeklyOff: z.array(z.number().int().min(0).max(6)).max(6).optional(),
  }).nullable(),
});

// ---------- Leave & permission ----------
const onBehalf = { userId: id.optional() }; // attendance.manage may apply for someone else
export const apply = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('leave'),
    leaveType: str(60).min(1, 'Choose a leave type'),
    from: ymd,
    to: ymd.optional(),
    half: z.enum(['first', 'second']).optional(),
    reason: str(500).min(3, 'Write the reason'),
    ...onBehalf,
  }),
  z.object({
    kind: z.literal('permission'),
    slot: z.enum(['morning', 'evening']).optional(),
    date: ymd,
    fromTime: hm,
    toTime: hm,
    reason: str(500).min(3, 'Write the reason'),
    ...onBehalf,
  }),
  z.object({
    kind: z.literal('weekoff'),
    date: ymd, // the day to take off
    workDate: ymd.optional(), // the usual week-off of that week to work instead (worked out if omitted)
    reason: str(500).min(3, 'Write the reason'),
    ...onBehalf,
  }),
]);
export const workingDaysQuery = z.object({ from: ymd, to: ymd.optional(), userId: id.optional() });
export const balancesQuery = z.object({ userId: id.optional(), year: z.string().regex(/^\d{4}$/).optional() });
export const decide = z.object({ status: z.enum(['approved', 'rejected']), note: optStr(300) });
export const cancel = z.object({ reason: optStr(300) });
export const cancelDecide = z.object({ approve: bool, note: optStr(300) });
export const leaveList = z.object({
  scope: z.enum(['mine', 'team']).optional(),
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'waiting']).optional(),
  month: month.optional(),
  userId: id.optional(),
});

export const companyLeave = z.object({
  kind: z.enum(['leave', 'permission']),
  from: ymd,
  to: ymd.optional().or(z.literal('').transform(() => undefined)),
  fromTime: optHm,
  toTime: optHm,
  reason: str(300).min(3, 'Write the reason, e.g. Deepavali'),
  everyone: bool,
  userIds: z.array(id).max(1000).optional(),
});
export const companyCancel = z.object({ userIds: z.array(id).max(1000).optional() });
export const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });

// ---------- Payroll ----------
const ifsc = z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid 11-character IFSC');
export const employee = z.object({
  employeeCode: optStr(30),
  dob: ymd.optional().or(z.literal('')),
  joinDate: ymd.optional().or(z.literal('')),
  // Monthly model: send `monthly`. Structured: send basic / hra / allowances. `mode` defaults from what is sent.
  salary: z.object({
    mode: z.enum(['monthly', 'structured']).optional(),
    monthly: rupees.optional(),
    basic: rupees.optional(), hra: rupees.optional(), allowances: rupees.optional(),
    pfEnabled: bool.optional(), pfCapped: bool.optional(), esiEnabled: bool.optional(), ptEnabled: bool.optional(),
    tds: rupees.optional(),
    tdsMode: z.enum(['none', 'new', 'old', 'fixed']).optional(),
  }).optional(),
  rules: z.object({
    freeLeaveDays: z.coerce.number().int('Use whole days').min(0).max(31).optional(),
    freePermissions: z.coerce.number().int('Use a whole number').min(0).max(31).optional(),
    overtimePerHour: rupees.optional(),
  }).optional(),
  bank: z.object({
    accountName: optStr(120),
    bankName: optStr(120),
    // Write-only: omit to keep the stored number, send '' to remove it.
    accountNumber: z.string().trim().regex(/^\d{6,20}$/, 'Account number must be 6–20 digits').optional().or(z.literal('')),
    ifsc: ifsc.optional().or(z.literal('').transform(() => undefined)),
    branch: optStr(120),
    upi: z.string().trim().regex(/^[\w.-]{2,64}@[A-Za-z]{2,32}$/, 'Enter a UPI ID like name@bank').optional().or(z.literal('').transform(() => undefined)),
  }).optional(),
});

const pct = (max) => z.coerce.number().min(0).max(max);
export const paySettings = z.object({
  pfRate: pct(100).optional(),
  pfCompanyRate: pct(100).optional(),
  pfBasicPct: z.coerce.number().min(1).max(100).optional(),
  pfWageCap: rupees.optional(),
  esiRate: pct(10).optional(),
  esiCompanyRate: pct(10).optional(),
  esiLimit: rupees.optional(),
  ptState: optStr(60),
  ptMode: z.enum(['monthly', 'halfyear']).optional(),
  // Half-year income up to (₹) → tax for the half year (₹); one slab with no limit (null) for "above".
  ptSlabs: z.array(z.object({ upTo: rupees.nullable(), amount: rupees })).min(1).max(15).optional(),
});

export const runBody = z.object({ month });
export const adjustment = z.object({
  userId: id,
  month,
  kind: z.enum(['bonus', 'deduction', 'reimbursement']),
  amount: positive,
  reason: str(300).min(3, 'Write the reason'),
});
export const adjustmentList = z.object({ month: month.optional() });
export const myQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });

// ---------- Advances ----------
// Without perMonth / startMonth the whole advance comes off the salary of the month it is given.
export const advance = z.object({
  userId: id,
  kind: z.enum(['advance', 'petrol']).optional(),
  amount: positive,
  givenOn: ymd,
  perMonth: positive.optional(),
  startMonth: month.optional(),
  note: optStr(300),
}).refine((v) => v.perMonth === undefined || v.perMonth <= v.amount, { message: 'Monthly recovery cannot be more than the advance', path: ['perMonth'] });
export const advanceUpdate = z.object({
  perMonth: positive.optional(),
  startMonth: month.optional(),
  status: z.enum(['active', 'paused', 'cancelled']).optional(),
  note: optStr(300),
});
export const advanceList = z.object({ userId: id.optional(), status: z.enum(['active', 'paused', 'cancelled', 'open']).optional() });

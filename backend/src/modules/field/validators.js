import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { OUTCOMES, PURPOSES } from './model.js';

const { id, optId, optStr, str, ymd, rupees, optPhone } = fields;
const lat = z.coerce.number().min(-90).max(90);
const lng = z.coerce.number().min(-180).max(180);
const accuracy = z.coerce.number().min(0).max(100000).optional();
const gps = { lat, lng, accuracy };
const photoIds = z.array(id).max(6).optional();
const km = z.coerce.number().min(0).max(3000);
const month = z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM');
const target = z.object({ kind: z.enum(['customer', 'lead']), id });

const DAY = 864e5;
const range = (o) => o.refine((v) => v.from <= v.to, { message: 'From must be on or before To', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / DAY <= 366, { message: 'Choose at most one year', path: ['to'] });

export const start = z.object({ ...gps, photoId: optId, odometer: z.coerce.number().min(0).max(10_000_000).optional() });

export const track = z.object({
  points: z.array(z.object({ lat, lng, accuracy: z.coerce.number().min(0).max(100000), at: z.coerce.date() })).min(1).max(500),
});

export const end = z.object({
  lat: lat.optional(), lng: lng.optional(), accuracy, photoId: optId, odometer: z.coerce.number().min(0).max(10_000_000).optional(),
  manualKm: km.optional().nullable(), reason: optStr(300),
}).refine((v) => v.manualKm == null || (v.reason && v.reason.length >= 3), { message: 'Say why the kilometres differ from the GPS track', path: ['reason'] });

export const manualKm = z.object({ km: km.nullable(), reason: optStr(300) })
  .refine((v) => v.km == null || (v.reason && v.reason.length >= 3), { message: 'Say why the kilometres differ from the GPS track', path: ['reason'] });

/** Kilometres noted by hand while the day is running; they add to the GPS distance. */
export const addKm = z.object({ km: z.coerce.number().min(0.1, 'Enter at least 0.1 km').max(1000, 'Enter at most 1000 km'), note: optStr(300) });

export const checkIn = z.object({
  ...gps,
  planId: optId,
  target: target.optional(),
  create: z.object({ kind: z.enum(['customer', 'lead']), name: str(140).min(1, 'Name is required'), company: optStr(140), phone: optPhone, address: optStr(300), allowDuplicate: z.boolean().optional() }).optional(),
  purpose: z.enum(PURPOSES).optional(),
  photoIds,
});

export const checkOut = z.object({
  ...gps,
  outcome: z.enum(OUTCOMES, { message: 'Choose how the visit went' }),
  notes: optStr(2000),
  photoIds,
  nextStep: z.object({ kind: z.enum(['followup', 'task']), date: ymd, title: optStr(200) }).optional().nullable(),
});

export const settings = z.object({
  ratePerKm: rupees.optional(),
  petrolPerKm: rupees.optional(), // ₹/km added to the travel claim; 0 = off
  minAccuracyM: z.coerce.number().int().min(10).max(5000).optional(),
  maxSpeedKmh: z.coerce.number().min(20).max(400).optional(),
  requireCheckinPhoto: z.boolean().optional(),
  trackingIntervalSec: z.coerce.number().int().min(15).max(900).optional(),
});

export const planCreate = z.object({ userId: id, date: ymd, target, note: optStr(500) });
/** GET /field/for/:kind/:id — a customer's or lead's visits. */
export const forTarget = target;
export const planUpdate = z.object({ date: ymd.optional(), note: optStr(500), status: z.enum(['cancelled']).optional(), cancelReason: optStr(300) });

export const q = {
  day: z.object({ date: ymd.optional(), userId: id.optional() }),
  team: z.object({ date: ymd.optional() }),
  dashboard: z.object({ date: ymd.optional() }),
  month: z.object({ month: month.optional(), userId: id.optional() }),
  report: range(z.object({ from: ymd, to: ymd, userId: id.optional() })),
  plans: z.object({ date: ymd.optional(), from: ymd.optional(), to: ymd.optional(), userId: id.optional(), status: z.enum(['planned', 'visited', 'cancelled']).optional() }),
  targets: z.object({ q: optStr(100), phone: optStr(20), kind: z.enum(['customer', 'lead']).optional(), limit: z.coerce.number().int().min(1).max(100).optional() }),
};

import { Customer, Lead } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import * as tasks from '../../services/task.service.js';
import * as leads from '../../services/lead.service.js';
import { setSetting } from '../../services/settings.service.js';
import { FieldDay, FieldPoint, FieldVisit, FieldPlan } from './model.js';
import { haversineKm, pathKm, round1 } from './geo.js';

// Places around Chennai used for demo routes.
const P = {
  office: { lat: 13.0604, lng: 80.2496, name: 'Office, Anna Salai' },
  tnagar: { lat: 13.0418, lng: 80.2341 }, guindy: { lat: 13.0067, lng: 80.2206 }, adyar: { lat: 13.0012, lng: 80.2565 },
  velachery: { lat: 12.9815, lng: 80.218 }, mylapore: { lat: 13.0368, lng: 80.2676 }, nungambakkam: { lat: 13.0569, lng: 80.2425 },
  annanagar: { lat: 13.085, lng: 80.2101 }, egmore: { lat: 13.0732, lng: 80.2609 }, kilpauk: { lat: 13.0827, lng: 80.242 },
};
const RATE = 350; // ₹3.50 per km, in paise

const IST_MS = 330 * 60_000;
const istTime = (ymd, hh, mm) => new Date(Date.parse(`${ymd}T00:00:00Z`) - IST_MS + (hh * 60 + mm) * 60_000);
const daysAgo = (n) => localDate('Asia/Kolkata', new Date(Date.now() - n * 864e5));

/** Deterministic jitter so the demo track looks like a road, not a ruler line. */
let seedN = 7;
const rnd = () => ((seedN = (seedN * 9301 + 49297) % 233280) / 233280) - 0.5;

/**
 * Builds a day: from the office through `stops` (each a visit of `stay` minutes), optionally back.
 * One GPS fix a minute while moving at ~22 km/h. `scale` shrinks every duration to fit today.
 */
function timeline(startMs, stops, { back = true, scale = 1 } = {}) {
  const points = [];
  const visits = [];
  let t = startMs, cur = P.office;
  const leg = (to) => {
    const km = haversineKm(cur, to) * 1.25;
    const mins = Math.max(4, (km / 22) * 60) * scale;
    const n = Math.max(3, Math.round(mins));
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      const bend = Math.sin(f * Math.PI) * 0.004;
      points.push({ lat: cur.lat + (to.lat - cur.lat) * f + bend + rnd() * 0.0006, lng: cur.lng + (to.lng - cur.lng) * f - bend + rnd() * 0.0006, acc: 8 + Math.round(Math.abs(rnd()) * 20), at: new Date(t + (mins * 60_000 * i) / n) });
    }
    t += mins * 60_000;
    cur = to;
  };
  for (const s of stops) {
    leg(s.at);
    const stay = s.stay * scale * 60_000;
    visits.push({ ...s, inAt: new Date(t), outAt: new Date(t + stay) });
    t += stay;
  }
  if (back) leg(P.office);
  return { points, visits, endAt: new Date(t) };
}

const labelOf = (kind, d) => (kind === 'customer'
  ? { kind, id: d._id, label: d.company && d.company !== d.name ? `${d.name} · ${d.company}` : d.name, phone: d.phone, address: [d.address, d.city].filter(Boolean).join(', ') }
  : { kind, id: d._id, label: `#${d.leadNo} ${[d.firstName, d.lastName].filter(Boolean).join(' ')}${d.company ? ` · ${d.company}` : ''}`, phone: d.phone, address: d.location });

async function writeDay({ tenantId, user, date, tl, ended, odometer, manual, cutAt }) {
  const pts = cutAt ? tl.points.filter((p) => p.at <= cutAt) : tl.points;
  const startedAt = new Date(tl.points[0].at.getTime() - 3 * 60_000);
  const start = { lat: P.office.lat, lng: P.office.lng, acc: 12, at: startedAt };
  const endedAt = ended ? tl.endAt : null;
  const end = ended ? { lat: P.office.lat, lng: P.office.lng, acc: 10, at: tl.endAt } : undefined;
  const trackKm = pathKm([start, ...pts, ...(end ? [end] : [])]);
  const km = round1(manual?.km ?? trackKm);
  const last = end || pts.at(-1) || start;
  const day = await FieldDay.create({
    tenantId, userId: user._id, date, startedAt, start, endedAt, end, trackKm, km, rate: RATE, allowance: Math.round(km * RATE), lastPoint: last, points: pts.length,
    startOdometer: odometer?.start, endOdometer: ended ? odometer?.end : undefined,
    manualKm: manual?.km ?? null, manualReason: manual?.reason, manualBy: manual ? user._id : undefined,
  });
  await FieldPoint.insertMany(pts.map((p) => ({ tenantId, dayId: day._id, userId: user._id, ...p })));
  return day;
}

async function writeVisits({ tenantId, user, day, visits, cutAt }) {
  const out = [];
  for (const v of visits) {
    if (cutAt && v.inAt > cutAt) break;
    const open = cutAt && v.outAt > cutAt;
    const fix = (at) => ({ lat: v.at.lat + rnd() * 0.0002, lng: v.at.lng + rnd() * 0.0002, acc: 9, at });
    out.push(await FieldVisit.create({
      tenantId, dayId: day._id, userId: user._id, date: day.date, target: v.target, createdHere: !!v.createdHere, purpose: v.purpose,
      checkIn: fix(v.inAt), ...(open ? {} : { checkOut: fix(v.outAt), outcome: v.outcome, notes: v.notes, minutes: Math.round((v.outAt - v.inAt) / 60_000), nextStep: v.nextStep }),
      planId: v.planId,
    }));
  }
  return out;
}

/** Demo field days with GPS tracks around Chennai for the two sales executives, plus today's plans. */
export async function seed({ tenant, users, ctxFor }) {
  const tenantId = tenant._id;
  const admin = await ctxFor(users.admin);
  await setSetting(admin, 'field.settings', { ratePerKm: RATE, minAccuracyM: 100, maxSpeedKmh: 150, requireCheckinPhoto: false, trackingIntervalSec: 60 });

  const custs = await Customer.find({ tenantId }).sort({ createdAt: 1 }).limit(9);
  const rahulLeads = await Lead.find({ tenantId, assigneeId: users.sales._id }).sort({ leadNo: 1 });
  const snehaLeads = await Lead.find({ tenantId, assigneeId: users.sales2._id }).sort({ leadNo: 1 });
  const c = (i) => labelOf('customer', custs[i % custs.length]);
  const lr = (i) => labelOf('lead', rahulLeads[i % rahulLeads.length]);
  const ls = (i) => labelOf('lead', snehaLeads[i % snehaLeads.length]);

  // ---- Past days (ended) ----
  const d2 = daysAgo(2), d1 = daysAgo(1);
  const rahul2 = timeline(istTime(d2, 9, 40).getTime(), [
    { at: P.tnagar, stay: 35, target: c(0), purpose: 'Sales visit', outcome: 'Interested', notes: 'Wants 6 dome cameras for the new showroom. Sending quotation.' },
    { at: P.guindy, stay: 50, target: lr(0), purpose: 'Demo', outcome: 'Demo given', notes: 'Showed the NVR app on phone. Decision maker travelling.' },
    { at: P.velachery, stay: 25, target: c(3), purpose: 'Collection', outcome: 'Payment collected', notes: 'Collected cheque for the last invoice.' },
  ]);
  const rahul2Day = await writeDay({ tenantId, user: users.sales, date: d2, tl: rahul2, ended: true, odometer: { start: 18240, end: 18273 } });
  await writeVisits({ tenantId, user: users.sales, day: rahul2Day, visits: rahul2.visits });

  const sneha2 = timeline(istTime(d2, 10, 5).getTime(), [
    { at: P.annanagar, stay: 40, target: ls(0), purpose: 'Sales visit', outcome: 'Follow-up needed', notes: 'Owner asked for a call back next week.' },
    { at: P.kilpauk, stay: 30, target: c(1), purpose: 'Service / support', outcome: 'Interested', notes: 'Wants AMC renewal pricing.' },
  ]);
  const sneha2Day = await writeDay({ tenantId, user: users.sales2, date: d2, tl: sneha2, ended: true });
  await writeVisits({ tenantId, user: users.sales2, day: sneha2Day, visits: sneha2.visits });

  const rahul1 = timeline(istTime(d1, 9, 30).getTime(), [
    { at: P.mylapore, stay: 30, target: c(4), purpose: 'Follow-up', outcome: 'Order received', notes: 'Confirmed order for 4 cameras and installation.' },
    { at: P.adyar, stay: 45, target: lr(1), purpose: 'Sales visit', outcome: 'Interested', notes: 'Needs biometric attendance for 40 staff.' },
    { at: P.guindy, stay: 20, target: c(2), purpose: 'Survey', outcome: 'Not available', notes: 'Manager on leave; reschedule.' },
  ]);
  const rahul1Day = await writeDay({ tenantId, user: users.sales, date: d1, tl: rahul1, ended: true, odometer: { start: 18273, end: 18311 } });
  await writeVisits({ tenantId, user: users.sales, day: rahul1Day, visits: rahul1.visits });

  // Sneha found a new prospect at the door yesterday and noted bike-meter km by hand (GPS was off for a while).
  const snehaCtx = await ctxFor(users.sales2);
  const fresh = await leads.create(snehaCtx, { firstName: 'Karthika', lastName: 'Raj', company: 'Velachery Fitness Studio', phone: '9790011223', location: 'Velachery, Chennai', source: 'Field visit', interest: 'CCTV installation' }, { skipDuplicateCheck: true });
  const sneha1 = timeline(istTime(d1, 10, 0).getTime(), [
    { at: P.velachery, stay: 35, target: labelOf('lead', fresh), createdHere: true, purpose: 'Sales visit', outcome: 'Interested', notes: 'New gym; needs 8 cameras. Site measured.' },
    { at: P.nungambakkam, stay: 25, target: c(5), purpose: 'Collection', outcome: 'Payment collected', notes: 'UPI payment received for the AMC.' },
  ]);
  const sneha1Day = await writeDay({ tenantId, user: users.sales2, date: d1, tl: sneha1, ended: true, manual: { km: round1(pathKm(sneha1.points) + 6), reason: 'GPS was off in the morning; bike meter reading' } });
  await writeVisits({ tenantId, user: users.sales2, day: sneha1Day, visits: sneha1.visits });

  // ---- Today (running) ----
  const today = localDate();
  const now = Date.now();
  const midnight = istTime(today, 0, 1).getTime();
  // Today's timelines end "now" (squeezed when the seed runs early in the morning).
  const fit = (wantMs) => {
    const start = Math.max(midnight, now - wantMs);
    return { start, scale: Math.min(1, (now - start) / wantMs) };
  };
  // Plans made by the manager this morning.
  const managerCtx = await ctxFor(users.manager);
  const plan = (user, target, note, date = today) => FieldPlan.create({ tenantId, userId: user._id, date, target, note, createdBy: managerCtx.userId });
  const pRahul1 = await plan(users.sales, c(6), 'Collect signed quotation');
  await plan(users.sales, lr(2), 'Show biometric device demo');
  await plan(users.sales2, c(7), 'Check camera angles after installation');
  await plan(users.sales2, ls(1), 'Introduce AMC plans', localDate('Asia/Kolkata', new Date(now + 864e5)));

  // Rahul: two visits done, travelling now (about 2.5 h of work).
  const rStops = [
    { at: P.egmore, stay: 30, target: c(6), purpose: 'Follow-up', outcome: 'Order received', notes: 'Signed quotation collected.', planId: pRahul1._id },
    { at: P.nungambakkam, stay: 35, target: lr(3), purpose: 'Sales visit', outcome: 'Follow-up needed', notes: 'Needs approval from partner.', nextStep: { kind: 'task', date: localDate('Asia/Kolkata', new Date(now + 2 * 864e5)), title: 'Call back about partner approval' } },
  ];
  const rf = fit(100 * 60_000);
  const rToday = timeline(rf.start, rStops, { back: false, scale: rf.scale });
  rToday.points.push(...[1, 2, 3, 4].map((i) => ({ lat: P.nungambakkam.lat + i * 0.002, lng: P.nungambakkam.lng - i * 0.0015, acc: 15, at: new Date(rToday.endAt.getTime() + i * 2 * 60_000 * rf.scale) })));
  const cutR = new Date(now - 60_000);
  const rDay = await writeDay({ tenantId, user: users.sales, date: today, tl: rToday, ended: false, odometer: { start: 18311 }, cutAt: cutR });
  const rVisits = await writeVisits({ tenantId, user: users.sales, day: rDay, visits: rToday.visits, cutAt: cutR });
  if (rVisits[0]) await FieldPlan.updateOne({ tenantId, _id: pRahul1._id }, { $set: { status: 'visited', visitId: rVisits[0]._id } });
  if (rVisits[1]?.checkOut?.at) {
    const rahulCtx = await ctxFor(users.sales);
    const t = await tasks.create(rahulCtx, { title: rStops[1].nextStep.title, date: rStops[1].nextStep.date, type: 'Follow-up', related: { kind: 'lead', id: String(rStops[1].target.id) } });
    await FieldVisit.updateOne({ tenantId, _id: rVisits[1]._id }, { $set: { 'nextStep.taskId': t._id } });
  }

  // Sneha: at a site right now.
  const sStops = [
    { at: P.kilpauk, stay: 25, target: ls(2), purpose: 'Sales visit', outcome: 'Interested', notes: 'Wants a video door phone for the clinic.' },
    { at: P.annanagar, stay: 120, target: c(8), purpose: 'Service / support' },
  ];
  const sf = fit(110 * 60_000);
  const sToday = timeline(sf.start, sStops, { back: false, scale: sf.scale });
  const sDay = await writeDay({ tenantId, user: users.sales2, date: today, tl: sToday, ended: false, cutAt: new Date(now - 60_000) });
  await writeVisits({ tenantId, user: users.sales2, day: sDay, visits: sToday.visits, cutAt: new Date(now - 60_000) });
}

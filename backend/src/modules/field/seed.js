import mongoose from 'mongoose';
import { Customer, Lead, Task } from '../../models/index.js';
import { localDate } from '../../services/helpers.js';
import * as tasks from '../../services/task.service.js';
import * as leads from '../../services/lead.service.js';
import { setSetting } from '../../services/settings.service.js';
import { FieldDay, FieldPoint, FieldVisit, FieldPlan } from './model.js';
import { haversineKm, pathKm, round1 } from './geo.js';
import { rng, inBranch, backdate, IST_MS, DAY_MS } from '../../scripts/demo-kit.js';
import { BRANCHES } from '../../scripts/demo-data.js';

const RATE = 350; // ₹3.50 per km allowance, in paise
const PETROL = 250; // ₹2.50 per km petrol, in paise
const MIN = 60_000;

/** Field staff: [person, branch, share of working days on the field, bike odometer at the start]. */
const FIELD_STAFF = [['sales', 'CHN', 0.8, 18010], ['sales2', 'CHN', 0.75, null], ['karthik', 'CHN', 0.7, 9120], ['divya', 'CBE', 0.75, null], ['prakash', 'CBE', 0.7, 26400], ['ganesh', 'MDU', 0.7, null]];

const LEAD_VISITS = [
  ['Sales visit', 'Interested', 'Wants {n} cameras; sending the quotation today.'],
  ['Demo', 'Demo given', 'Showed the recorder app on the phone. Decision maker travelling.'],
  ['Survey', 'Interested', 'Measured the site; cable run about {m} m.'],
  ['Follow-up', 'Follow-up needed', 'Owner asked for a call back next week.'],
  ['Sales visit', 'Not interested', 'Already bought from a local shop.'],
  ['Follow-up', 'Order received', 'Confirmed the order; installation next week.'],
  ['Sales visit', 'Not available', 'Shop closed; will try again on Monday.'],
];
const CUSTOMER_VISITS = [
  ['Collection', 'Payment collected', 'Collected the cheque for the last invoice.'],
  ['Service / support', 'Interested', 'Wants AMC renewal pricing.'],
  ['Follow-up', 'Order received', 'Ordered {n} more cameras for the back side.'],
  ['Collection', 'Not available', 'Accounts person on leave; come back on Friday.'],
  ['Service / support', 'Follow-up needed', 'Recorder beeping; asked the service desk to send a technician.'],
];

const istTime = (ymd, hh, mm) => new Date(Date.parse(`${ymd}T00:00:00Z`) - IST_MS + (hh * 60 + mm) * MIN);
const ymdOf = (n) => localDate('Asia/Kolkata', new Date(Date.now() - n * DAY_MS));
const dowOf = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();

const labelOf = (kind, d) => (kind === 'customer'
  ? { kind, id: d._id, label: d.company && d.company !== d.name ? `${d.name} · ${d.company}` : d.name, name: d.name, company: d.company, phone: d.phone, address: [d.address, d.city].filter(Boolean).join(', ') }
  : { kind, id: d._id, label: `#${d.leadNo} ${[d.firstName, d.lastName].filter(Boolean).join(' ')}${d.company ? ` · ${d.company}` : ''}`, name: [d.firstName, d.lastName].filter(Boolean).join(' '), company: d.company, phone: d.phone, address: d.location });

/**
 * A day's movement: from `office` through `stops` (each a visit of `stay` minutes), optionally
 * back. A GPS fix every `stepMin` minutes while moving at ~22 km/h; `scale` shrinks every duration
 * to fit today.
 */
function route(R, office, startMs, stops, { back = true, scale = 1, stepMin = 1 } = {}) {
  const points = [];
  const visits = [];
  let t = startMs, cur = office;
  const jitter = () => R.next() - 0.5;
  const leg = (to) => {
    const km = haversineKm(cur, to) * 1.25;
    const mins = Math.max(4, (km / 22) * 60) * scale;
    const n = Math.max(3, Math.round(mins / stepMin));
    for (let i = 1; i <= n; i++) {
      const f = i / n;
      const bend = Math.sin(f * Math.PI) * 0.004;
      points.push({ lat: cur.lat + (to.lat - cur.lat) * f + bend + jitter() * 0.0006, lng: cur.lng + (to.lng - cur.lng) * f - bend + jitter() * 0.0006, acc: 8 + Math.round(Math.abs(jitter()) * 20), at: new Date(t + (mins * MIN * i) / n) });
    }
    t += mins * MIN;
    cur = to;
  };
  for (const s of stops) {
    leg(s.at);
    const stay = s.stay * scale * MIN;
    visits.push({ ...s, inAt: new Date(t), outAt: new Date(t + stay) });
    t += stay;
  }
  if (back) leg(office);
  return { points, visits, endAt: new Date(t), endFix: back ? office : cur };
}

/**
 * Demo field work for the sales staff of all three branches: three weeks of field days with GPS
 * tracks, check-ins and check-outs at leads and customers around each branch, km, allowance and
 * petrol; planned visits (visited, overdue, cancelled, today and tomorrow); and today's running
 * days. Field days come from the phone app (GPS), so they are written directly with the same
 * fields the app's endpoints store.
 */
export async function seed({ tenant, users, ctxFor }) {
  const tenantId = tenant._id;
  const R = rng(9203);
  const admin = await ctxFor(users.admin);
  await setSetting(admin, 'field.settings', { ratePerKm: RATE, petrolPerKm: PETROL, minAccuracyM: 100, maxSpeedKmh: 150, requireCheckinPhoto: false, trackingIntervalSec: 60 });
  const team = users.team?.length ? users.team : Object.values(users);
  const person = (k) => users[k] || team.find((u) => u.email.split('@')[0] === k) || null;
  const branchDoc = (code) => (users.branches || []).find((b) => b.code === code) || null;
  const planner = { CHN: users.manager, CBE: person('suresh') || users.manager, MDU: person('meenakshi') || users.manager };
  const now = Date.now();
  const today = localDate();

  const staff = [];
  for (const [key, code, share, odo] of FIELD_STAFF) {
    const u = person(key);
    if (!u) continue;
    const b = BRANCHES.find((x) => x.code === code);
    const bid = branchDoc(code)?._id;
    const myLeads = await Lead.find({ tenantId, assigneeId: u._id }).sort({ leadNo: 1 });
    const custs = await Customer.find({ tenantId, ...(bid ? { branchId: bid } : {}) }).sort({ createdAt: 1 });
    const places = Object.entries(b.places).map(([name, [lat, lng]]) => ({ name, lat, lng }));
    staff.push({ key, code, share, odo, u, office: b.office, places, myLeads, custs });
  }

  const dayDocs = [], pointDocs = [], visitDocs = [], planDocs = [];
  const mkDay = (s, date, rt, { ended = true, cutAt, manual, odometer } = {}) => {
    const pts = cutAt ? rt.points.filter((p) => p.at <= cutAt) : rt.points;
    const startedAt = new Date(rt.points[0].at.getTime() - 3 * MIN);
    const start = { lat: s.office.lat, lng: s.office.lng, acc: 12, at: startedAt };
    const end = ended ? { lat: rt.endFix.lat, lng: rt.endFix.lng, acc: 10, at: rt.endAt } : undefined;
    const trackKm = round1(pathKm([start, ...pts, ...(end ? [end] : [])]));
    const km = round1(manual?.km ?? trackKm);
    const day = {
      _id: new mongoose.Types.ObjectId(), tenantId, userId: s.u._id, date, startedAt, start, endedAt: ended ? rt.endAt : null, end, trackKm, km,
      rate: RATE, allowance: Math.round(km * RATE), petrolRate: PETROL, petrol: Math.round(km * PETROL), lastPoint: end || pts.at(-1) || start, points: pts.length,
      startOdometer: odometer?.start, endOdometer: ended ? odometer?.end : undefined,
      manualKm: manual?.km ?? null, manualReason: manual?.reason, manualBy: manual ? s.u._id : undefined, addedKm: 0, kmEntries: [], dropped: 0,
      createdAt: startedAt, updatedAt: end?.at || pts.at(-1)?.at || startedAt, deletedAt: null,
    };
    dayDocs.push(day);
    for (const p of pts) pointDocs.push({ tenantId, dayId: day._id, userId: s.u._id, ...p });
    return day;
  };
  const mkVisits = (s, day, visits, cutAt) => {
    const out = [];
    for (const v of visits) {
      if (cutAt && v.inAt > cutAt) break;
      const open = cutAt && v.outAt > cutAt;
      const fix = (at) => ({ lat: v.at.lat + (R.next() - 0.5) * 0.0002, lng: v.at.lng + (R.next() - 0.5) * 0.0002, acc: 9, at });
      const doc = {
        _id: new mongoose.Types.ObjectId(), tenantId, dayId: day._id, userId: s.u._id, date: day.date, target: v.target, createdHere: !!v.createdHere, purpose: v.purpose,
        checkIn: fix(v.inAt), checkInPhotoIds: [], checkOutPhotoIds: [], planId: v.planId, autoClosed: false,
        ...(open ? { minutes: 0, nextStep: { kind: null } } : { checkOut: fix(v.outAt), outcome: v.outcome, notes: v.notes, minutes: Math.round((v.outAt - v.inAt) / MIN), nextStep: v.nextStep || { kind: null } }),
        createdAt: v.inAt, updatedAt: open ? v.inAt : v.outAt, deletedAt: null,
      };
      visitDocs.push(doc);
      out.push(doc);
    }
    return out;
  };
  // A plan is made by the branch head the evening before its date.
  const mkPlan = (s, date, target, { status = 'planned', note, visitId, cancelReason, madeAt } = {}) => {
    const eve = localDate('Asia/Kolkata', new Date(istTime(date, 12, 0).getTime() - DAY_MS));
    const at = madeAt || new Date(Math.min(istTime(eve, 18, 30).getTime(), now - 5 * MIN));
    const doc = { _id: new mongoose.Types.ObjectId(), tenantId, userId: s.u._id, date, target, note, status, visitId, cancelReason, createdBy: planner[s.code]._id, createdAt: at, updatedAt: at, deletedAt: null };
    planDocs.push(doc);
    return doc;
  };
  const fill = (text) => text.replace('{n}', String(R.int(4, 12))).replace('{m}', String(R.int(4, 18) * 10));

  // ---- Three weeks of past field days (Sundays off) ----
  for (let n = 21; n >= 1; n--) {
    const date = ymdOf(n);
    if (dowOf(date) === 0) continue;
    const dayStart = istTime(date, 0, 0);
    for (const s of staff) {
      if (n <= 2 && (s.key === 'sales' || s.key === 'sales2')) continue; // written below with their own story
      if (!R.chance(s.share)) continue;
      const leadsThen = s.myLeads.filter((l) => l.createdAt < dayStart && !/^Closed/.test(l.stage));
      const custsThen = s.custs.filter((c) => c.createdAt < dayStart);
      const stops = R.shuffle(s.places).slice(0, R.int(2, 4)).map((place) => {
        const asLead = leadsThen.length && (R.chance(0.6) || !custsThen.length);
        const rec = asLead ? R.pick(leadsThen) : custsThen.length ? R.pick(custsThen) : null;
        if (!rec) return null;
        const [purpose, outcome, notes] = R.pick(asLead ? LEAD_VISITS : CUSTOMER_VISITS);
        return { at: place, stay: R.int(15, 55), target: labelOf(asLead ? 'lead' : 'customer', rec), purpose, outcome, notes: `${fill(notes)} (${place.name})` };
      }).filter(Boolean);
      if (!stops.length) continue;
      const rt = route(R, s.office, istTime(date, 9, R.int(15, 70)).getTime(), stops, { back: R.chance(0.8), stepMin: 2 });
      // A visit planned the evening before for about a third of the stops.
      for (const v of rt.visits) if (R.chance(0.35)) v.plan = true;
      const manual = R.chance(0.08) ? { km: round1(pathKm(rt.points) + R.int(4, 9)), reason: 'GPS was off for a while; bike meter reading' } : undefined;
      const km = pathKm(rt.points);
      const odometer = s.odo ? { start: s.odo, end: (s.odo += Math.round(km + R.int(1, 4))) } : undefined;
      const day = mkDay(s, date, rt, { manual, odometer });
      const visits = mkVisits(s, day, rt.visits);
      for (const [k, v] of visits.entries()) {
        if (rt.visits[k].plan) {
          const p = mkPlan(s, date, v.target, { status: 'visited', visitId: v._id, note: `${v.purpose} – ${v.target.label.split(' · ')[0]}` });
          v.planId = p._id;
        }
      }
    }
  }

  // ---- Plans not visited: overdue, cancelled, today and tomorrow ----
  const pickTarget = (s, i) => {
    const open = s.myLeads.filter((l) => !/^Closed/.test(l.stage));
    if (open.length && i % 2 === 0) return labelOf('lead', open[i % open.length]);
    return s.custs.length ? labelOf('customer', s.custs[(i * 3) % s.custs.length]) : null;
  };
  const S = Object.fromEntries(staff.map((s) => [s.key, s]));
  const plans = [
    ['prakash', 3, 'planned', 'Collect the signed AMC agreement'], ['ganesh', 2, 'planned', 'Site survey for the new branch office'], ['karthik', 4, 'planned', 'Demo of the video door phone'],
    ['divya', 5, 'cancelled', 'Follow-up on the quotation', 'Customer postponed to next month'], ['sales2', 6, 'cancelled', 'Survey for 8 cameras', 'Customer asked to call before coming'],
    ['karthik', 0, 'planned', 'Collect payment for the last invoice'], ['divya', 0, 'planned', 'Show the 4MP camera samples'], ['divya', 0, 'planned', 'Measure cable length for the clinic'], ['ganesh', 0, 'planned', 'Meet the school principal about AMC'],
    ['sales2', -1, 'planned', 'Introduce AMC plans'], ['prakash', -1, 'planned', 'Quotation discussion'], ['ganesh', -1, 'planned', 'Biometric demo'],
  ];
  for (const [i, [key, d, status, note, cancelReason]] of plans.entries()) {
    const s = S[key];
    const target = s && pickTarget(s, i);
    if (target) mkPlan(s, ymdOf(d), target, { status, note, cancelReason });
  }

  // ---- Yesterday and the day before: Rahul and Sneha (their usual story) ----
  const rahul = S.sales, sneha = S.sales2;
  const c = (s, i) => labelOf('customer', s.custs[i % s.custs.length]);
  const l = (s, i) => { const open = s.myLeads.filter((x) => !/^Closed/.test(x.stage)); return labelOf('lead', (open.length ? open : s.myLeads)[i % (open.length || s.myLeads.length)]); };
  const at = (s, name) => s.places.find((p) => p.name === name) || s.places[0];
  if (rahul?.custs.length && rahul.myLeads.length && sneha?.custs.length && sneha.myLeads.length) {
    for (const n of [2, 1]) {
      const date = ymdOf(n);
      if (dowOf(date) === 0) continue;
      const rStops = n === 2
        ? [{ at: at(rahul, 'T. Nagar'), stay: 35, target: c(rahul, 0), purpose: 'Sales visit', outcome: 'Interested', notes: 'Wants 6 dome cameras for the new showroom. Sending quotation.' },
          { at: at(rahul, 'Guindy'), stay: 50, target: l(rahul, 0), purpose: 'Demo', outcome: 'Demo given', notes: 'Showed the NVR app on phone. Decision maker travelling.' },
          { at: at(rahul, 'Velachery'), stay: 25, target: c(rahul, 3), purpose: 'Collection', outcome: 'Payment collected', notes: 'Collected cheque for the last invoice.' }]
        : [{ at: at(rahul, 'Mylapore'), stay: 30, target: c(rahul, 4), purpose: 'Follow-up', outcome: 'Order received', notes: 'Confirmed order for 4 cameras and installation.' },
          { at: at(rahul, 'Adyar'), stay: 45, target: l(rahul, 1), purpose: 'Sales visit', outcome: 'Interested', notes: 'Needs biometric attendance for 40 staff.' },
          { at: at(rahul, 'Guindy'), stay: 20, target: c(rahul, 2), purpose: 'Survey', outcome: 'Not available', notes: 'Manager on leave; reschedule.' }];
      const rt = route(R, rahul.office, istTime(date, 9, n === 2 ? 40 : 30).getTime(), rStops);
      const km = pathKm(rt.points);
      const rDay = mkDay(rahul, date, rt, { odometer: { start: rahul.odo, end: (rahul.odo += Math.round(km + 2)) } });
      mkVisits(rahul, rDay, rt.visits);

      let sStops;
      if (n === 2) {
        sStops = [{ at: at(sneha, 'Anna Nagar'), stay: 40, target: l(sneha, 0), purpose: 'Sales visit', outcome: 'Follow-up needed', notes: 'Owner asked for a call back next week.' },
          { at: at(sneha, 'Kilpauk'), stay: 30, target: c(sneha, 1), purpose: 'Service / support', outcome: 'Interested', notes: 'Wants AMC renewal pricing.' }];
      } else {
        // Sneha found a new prospect at the door and noted bike-meter km by hand (GPS was off for a while).
        const sctx = await ctxFor(sneha.u);
        const fresh = await inBranch(tenantId, branchDoc('CHN')?._id, () => leads.create(sctx, { firstName: 'Karthika', lastName: 'Raj', company: 'Velachery Fitness Studio', phone: '9790011223', location: 'Velachery, Chennai', source: 'Field visit', interest: 'CCTV installation' }, { skipDuplicateCheck: true }));
        sStops = [{ at: at(sneha, 'Velachery'), stay: 35, target: labelOf('lead', fresh), createdHere: true, purpose: 'Sales visit', outcome: 'Interested', notes: 'New gym; needs 8 cameras. Site measured.' },
          { at: at(sneha, 'Nungambakkam'), stay: 25, target: c(sneha, 5), purpose: 'Collection', outcome: 'Payment collected', notes: 'UPI payment received for the AMC.' }];
      }
      const st = route(R, sneha.office, istTime(date, 10, n === 2 ? 5 : 0).getTime(), sStops);
      const sDay = mkDay(sneha, date, st, n === 1 ? { manual: { km: round1(pathKm(st.points) + 6), reason: 'GPS was off in the morning; bike meter reading' } } : {});
      mkVisits(sneha, sDay, st.visits);
      if (n === 1) {
        const t = st.visits[0].inAt;
        await Lead.collection.updateOne({ tenantId, _id: sStops[0].target.id }, { $set: { createdAt: t, updatedAt: t, stageChangedAt: t, 'history.$[].at': t, 'notes.$[].at': t } });
      }
    }
  }

  // ---- Today (running days end "now", squeezed when the seed runs early in the morning) ----
  const midnight = istTime(today, 0, 1).getTime();
  const fit = (wantMs) => {
    const start = Math.max(midnight, now - wantMs);
    return { start, scale: Math.min(1, (now - start) / wantMs) };
  };
  const cut = new Date(now - MIN);
  let rahulFollowUp = null;
  if (rahul?.custs.length && rahul.myLeads.length) {
    const p1 = mkPlan(rahul, today, c(rahul, 6), { note: 'Collect signed quotation', madeAt: new Date(Math.max(midnight - 5 * 3600_000, now - 20 * 3600_000)) });
    mkPlan(rahul, today, l(rahul, 2), { note: 'Show biometric device demo' });
    const rStops = [
      { at: at(rahul, 'Egmore'), stay: 30, target: c(rahul, 6), purpose: 'Follow-up', outcome: 'Order received', notes: 'Signed quotation collected.', planId: p1._id },
      { at: at(rahul, 'Nungambakkam'), stay: 35, target: l(rahul, 3), purpose: 'Sales visit', outcome: 'Follow-up needed', notes: 'Needs approval from partner.', nextStep: { kind: 'task', date: localDate('Asia/Kolkata', new Date(now + 2 * DAY_MS)), title: 'Call back about partner approval' } },
    ];
    const rf = fit(100 * MIN);
    const rt = route(R, rahul.office, rf.start, rStops, { back: false, scale: rf.scale });
    const nung = at(rahul, 'Nungambakkam');
    rt.points.push(...[1, 2, 3, 4].map((i) => ({ lat: nung.lat + i * 0.002, lng: nung.lng - i * 0.0015, acc: 15, at: new Date(rt.endAt.getTime() + i * 2 * MIN * rf.scale) })));
    const rDay = mkDay(rahul, today, rt, { ended: false, cutAt: cut, odometer: { start: rahul.odo } });
    const rv = mkVisits(rahul, rDay, rt.visits, cut);
    if (rv[0]) { p1.status = 'visited'; p1.visitId = rv[0]._id; }
    if (rv[1]?.checkOut) rahulFollowUp = { visit: rv[1], step: rStops[1] };
  }
  if (sneha?.custs.length && sneha.myLeads.length) {
    mkPlan(sneha, today, c(sneha, 7), { note: 'Check camera angles after installation' });
    const sStops = [
      { at: at(sneha, 'Kilpauk'), stay: 25, target: l(sneha, 2), purpose: 'Sales visit', outcome: 'Interested', notes: 'Wants a video door phone for the clinic.' },
      { at: at(sneha, 'Anna Nagar'), stay: 120, target: c(sneha, 8), purpose: 'Service / support' },
    ];
    const sf = fit(110 * MIN);
    const st = route(R, sneha.office, sf.start, sStops, { back: false, scale: sf.scale });
    const sDay = mkDay(sneha, today, st, { ended: false, cutAt: cut });
    mkVisits(sneha, sDay, st.visits, cut);
  }
  const divya = S.divya;
  if (divya?.custs.length) {
    // Divya: started from the Coimbatore office and is at her first visit now.
    const df = fit(70 * MIN);
    const dStops = [{ at: at(divya, 'RS Puram'), stay: 60, target: pickTarget(divya, 0) || c(divya, 0), purpose: 'Survey' }];
    const dt = route(R, divya.office, df.start, dStops, { back: false, scale: df.scale });
    const dDay = mkDay(divya, today, dt, { ended: false, cutAt: cut });
    mkVisits(divya, dDay, dt.visits, cut);
  }

  await FieldDay.insertMany(dayDocs, { timestamps: false });
  for (let i = 0; i < pointDocs.length; i += 5000) await FieldPoint.insertMany(pointDocs.slice(i, i + 5000), { timestamps: false });
  await FieldVisit.insertMany(visitDocs, { timestamps: false });
  await FieldPlan.insertMany(planDocs, { timestamps: false });

  // Rahul's follow-up task from today's second visit, made through the task service.
  if (rahulFollowUp) {
    const rctx = await ctxFor(rahul.u);
    const t = await tasks.create(rctx, { title: rahulFollowUp.step.nextStep.title, date: rahulFollowUp.step.nextStep.date, type: 'Follow-up', related: { kind: 'lead', id: String(rahulFollowUp.step.target.id) } });
    await FieldVisit.updateOne({ tenantId, _id: rahulFollowUp.visit._id }, { $set: { 'nextStep.taskId': t._id } });
    await backdate(Task, tenantId, [[t._id, { createdAt: rahulFollowUp.visit.checkOut.at, updatedAt: rahulFollowUp.visit.checkOut.at }]]);
  }
}

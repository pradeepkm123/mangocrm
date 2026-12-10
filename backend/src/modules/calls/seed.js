import { Lead, Customer } from '../../models/index.js';
import { CallDevice, CallLog, LeadList } from './model.js';
import * as S from './service.js';
import * as L from './lists.js';
import { rng, ago, timeline, backdate, inBranch, oid, IST_MS, DAY_MS } from '../../scripts/demo-kit.js';
import { BRANCHES, MALE, FEMALE, SURNAMES } from '../../scripts/demo-data.js';

const MIN = 60_000;
const INTERESTS = ['CCTV installation', 'Biometric attendance', 'Video door phone', 'Access control', 'AMC contract', 'Wi-Fi cameras'];
const ACCEPT_NOTES = ['Wants a quotation this week.', 'Asked for a site visit on Saturday.', 'Comparing prices; send the brochure on WhatsApp.', 'Needs it before the shop opening next month.'];
const ASK = [['Personal call', 'Relative calling about a function'], ['Job enquiry', 'Asked for a technician job'], ['Wrong number', 'Was looking for a courier office'], ['Vendor or supplier', 'Cable supplier following up on payment']];
const SPAM = [['Spam / promotional call', 'Loan offer'], ['Spam / promotional call', 'Credit card sales'], ['Wrong number', undefined]];

/**
 * Phones registered for call capture: [person, name, model, last upload (days ago; null = never
 * uploaded), days of call history, SIM tracked, what the admin answers to an ignore request].
 * The device tokens are discarded, so nobody can upload as these phones. Two phones have not
 * uploaded for days (shown as not syncing) and one never uploaded.
 */
const PHONES = [
  ['sales', 'Rahul · Redmi Note', 'Redmi Note 12', 0, 14, null, 'wait'],
  ['sales2', 'Sneha · Galaxy A54', 'Samsung Galaxy A54', 0, 12, null, 'approve'],
  ['karthik', 'Karthik · Vivo Y27', 'Vivo Y27', 0, 10, null, 'wait'],
  ['divya', 'Divya · Realme 11', 'Realme 11 Pro', 0, 12, 'sim1', 'reject'],
  ['prakash', 'Prakash · Oppo A78', 'Oppo A78', 3, 14, null, 'approve'],
  ['ganesh', 'Ganesh · Moto G54', 'Motorola G54', 5, 14, null, 'wait'],
  ['leader', 'Kavya · Pixel 7a', 'Pixel 7a', null, 0, null, null],
];

/**
 * Demo call leads: registered phones for six sales staff with two weeks of captured calls in every
 * review state (waiting, missed / called back, added to leads, already a lead, waiting for ignore
 * approval, ignored), a phone that never uploaded, calls logged by hand and two calling lists.
 */
export async function seed({ tenant, users, ctxFor }) {
  const tenantId = tenant._id;
  const R = rng(7301);
  const tl = timeline(tenantId);
  const now = Date.now();
  const team = users.team?.length ? users.team : Object.values(users);
  const person = (k) => users[k] || team.find((u) => u.email.split('@')[0] === k) || null;
  const [admin, manager] = await Promise.all([ctxFor(users.admin), ctxFor(users.manager)]);
  await S.updateSettings(admin, { minCallMinutes: 1, reasons: S.DEFAULT_REASONS });

  const leads = await Lead.find({ tenantId, phone: { $nin: [null, ''] } }).select('phone assigneeId branchId stage').lean();
  const customers = await Customer.find({ tenantId, phone: { $nin: [null, ''] } }).select('phone branchId').lean();
  const used = new Set([...leads.map((l) => l.phone), ...customers.map((c) => c.phone), ...team.map((u) => u.phone)]);
  const prefixes = ['63', '70', '73', '80', '89', '93', '95', '99'];
  const unknown = () => {
    for (;;) {
      const n = `${R.pick(prefixes)}${String(R.int(10000000, 99999999))}`;
      if (!used.has(n)) { used.add(n); return n; }
    }
  };
  const spoken = (n) => (R.chance(0.3) ? `+91 ${n.slice(0, 5)} ${n.slice(5)}` : n); // as phones report some numbers
  const moment = (day, minute) => new Date(Date.parse(`${new Date(now + IST_MS - day * DAY_MS).toISOString().slice(0, 10)}T00:00:00Z`) - IST_MS + minute * MIN);
  const clamp = (t) => new Date(Math.min(t, now - MIN));

  const callRows = new Map(); // CallLog id -> fields to back-date
  const mark = (id, set) => callRows.set(String(id), { ...(callRows.get(String(id)) || {}), ...set });
  const leadTimes = [];
  const deviceRows = [];

  for (const [i, [key, name, model, syncDay, days, track, askOutcome]] of PHONES.entries()) {
    const u = person(key);
    if (!u) continue;
    const ctx = await ctxFor(u);
    const branch = (users.branches || []).find((b) => String(b._id) === String(u.branchId));
    const places = Object.keys(BRANCHES.find((b) => b.code === branch?.code)?.places || BRANCHES[0].places);
    const registeredAt = ago((days || 2) + 1, 10, 5 + i * 7);
    const reg = await tl.at(registeredAt, () => S.registerDevice(ctx, { name, deviceModel: model }));
    const device = await CallDevice.findOne({ tenantId, _id: reg.device.id });
    if (track) await tl.at(ago(days + 1, 11), () => S.setTrack(admin, String(u._id), { track }));
    if (syncDay === null) { deviceRows.push([device._id, { createdAt: registeredAt, updatedAt: registeredAt }]); continue; }

    // The last upload: minutes ago for active phones, days ago for the two that stopped syncing.
    const lastSeen = syncDay ? moment(syncDay, 18 * 60 + 40) : new Date(now - R.int(3, 35) * MIN);
    const mine = leads.filter((l) => String(l.assigneeId) === String(u._id) && !/^Closed/.test(l.stage));
    const branchLeads = leads.filter((l) => String(l.branchId) === String(u.branchId));
    const leadPool = mine.length >= 3 ? mine : branchLeads.length ? branchLeads : leads;
    const custPool = customers.filter((c) => String(c.branchId) === String(u.branchId));
    const others = team.filter((x) => x.phone && String(x._id) !== String(u._id));

    // 19 moments on working days between `days` ago and the last upload, oldest first.
    const times = [];
    for (let guard = 0; times.length < 19 && guard < 5000; guard++) {
      let day = R.int(syncDay, days);
      const minute = R.int(9 * 60 + 15, 19 * 60 + 30);
      let t = moment(day, minute);
      if (new Date(t.getTime() + IST_MS).getUTCDay() === 0) { day += 1; t = moment(day, minute); }
      if (t.getTime() > lastSeen.getTime() - 15 * MIN || times.some((x) => Math.abs(x - t) < 10 * MIN)) continue;
      times.push(t);
    }
    times.sort((a, b) => a - b);
    const roles = R.shuffle(['lead', 'lead', 'lead', 'lead', 'lead', 'lead', 'existing', 'existing', 'short', 'short', 'cust-in', 'cust-out', 'out-lead', 'out-lead', 'out-lead', 'staff', 'missed', 'missed', 'missed']);
    const tracked = { simSlot: 1, simLabel: 'Jio' };
    // With only SIM 1 tracked (Divya), a quarter of her other calls are on her personal SIM 2 and are only logged.
    const sim = () => (R.chance(track ? 0.75 : 0.85) ? tracked : { simSlot: 2, simLabel: 'Airtel' });
    const calls = [];
    const leadCalls = [];
    const missedCalls = [];
    for (const [k, role] of roles.entries()) {
      const startedAt = times[k];
      if (!startedAt) continue;
      if (role === 'lead') {
        const number = unknown();
        calls.push({ number: spoken(number), direction: 'incoming', startedAt, durationSec: R.int(95, 540), ...tracked });
        leadCalls.push({ number, startedAt });
      } else if (role === 'existing') {
        calls.push({ number: R.pick(leadPool).phone, direction: 'incoming', startedAt, durationSec: R.int(70, 420), ...tracked });
      } else if (role === 'short') {
        calls.push({ number: unknown(), direction: 'incoming', startedAt, durationSec: R.int(8, 45), ...sim() });
      } else if (role === 'cust-in' || role === 'cust-out') {
        const c = custPool.length ? R.pick(custPool) : R.pick(customers);
        if (c) calls.push({ number: c.phone, direction: role === 'cust-in' ? 'incoming' : 'outgoing', startedAt, durationSec: R.int(60, 600), ...sim() });
      } else if (role === 'out-lead') {
        calls.push({ number: R.pick(leadPool).phone, direction: 'outgoing', startedAt, durationSec: R.int(40, 480), ...sim() });
      } else if (role === 'staff') {
        const o = R.pick(others);
        calls.push({ number: o.phone, name: o.name, direction: R.chance(0.5) ? 'incoming' : 'outgoing', startedAt, durationSec: R.int(30, 300), ...sim() });
      } else if (role === 'missed') {
        const number = unknown();
        calls.push({ number, direction: R.chance(0.75) ? 'missed' : 'rejected', startedAt, durationSec: 0, ...tracked });
        missedCalls.push({ number, startedAt });
      }
    }
    // Missed calls, newest first: the newest still waits for a call-back, the next is marked "called
    // back" by hand, the oldest was called back from this phone (which clears it on upload).
    missedCalls.sort((a, b) => b.startedAt - a.startedAt);
    const back = missedCalls[2];
    if (back) {
      const t = new Date(Math.min(back.startedAt.getTime() + R.int(20, 150) * MIN, lastSeen.getTime() - 5 * MIN));
      calls.push({ number: back.number, direction: 'outgoing', startedAt: t, durationSec: R.int(60, 240), ...tracked });
    }
    await tl.at(lastSeen, () => S.ingest({ tenantId, userId: u._id, userName: u.name }, device, calls, { deviceModel: model }));
    deviceRows.push([device._id, { createdAt: registeredAt, updatedAt: lastSeen, lastSeenAt: lastSeen, 'lastBatch.at': lastSeen }]);
    const stored = await CallLog.find({ tenantId, deviceId: device._id }).select('_id startedAt status phone');
    for (const c of stored) {
      const set = { createdAt: clamp(Math.min(c.startedAt.getTime() + R.int(2, 25) * MIN, lastSeen.getTime())), updatedAt: lastSeen };
      if (c.status === 'called_back') set.calledBackAt = lastSeen;
      mark(c._id, set);
    }
    const find = (number, startedAt) => stored.find((c) => c.phone === number && c.startedAt.getTime() === startedAt.getTime());

    const handBack = missedCalls[1] && find(missedCalls[1].number, missedCalls[1].startedAt);
    if (handBack?.status === 'missed') {
      const t = clamp(Math.min(handBack.startedAt.getTime() + R.int(30, 200) * MIN, now - 2 * MIN));
      await tl.at(t, () => S.markCalledBack(ctx, handBack._id));
      mark(handBack._id, { calledBackAt: t, updatedAt: t });
    }

    // Call leads, newest first: two still wait for review; the rest were added to leads, asked to
    // be ignored (the admin's answer differs per person) or ignored by the admin as spam.
    leadCalls.sort((a, b) => b.startedAt - a.startedAt);
    const plan = ['wait', 'wait', 'accept', 'ask', 'accept', 'spam'];
    for (const [k, lc] of leadCalls.entries()) {
      const c = find(lc.number, lc.startedAt);
      if (!c || c.status !== 'pending') continue;
      const t = clamp(Math.min(lc.startedAt.getTime() + R.int(15, 180) * MIN, now - 3 * MIN));
      const what = plan[k] || 'accept';
      if (what === 'accept') {
        const female = R.chance(0.4);
        const input = {
          firstName: R.pick(female ? FEMALE : MALE), lastName: R.pick(SURNAMES), interest: R.pick(INTERESTS), location: R.pick(places),
          company: R.chance(0.4) ? `${R.pick(['Sri', 'New', 'Royal', 'Classic', 'Annai'])} ${R.pick(['Traders', 'Textiles', 'Medicals', 'Hardwares', 'Bakery', 'Enterprises'])}` : undefined,
          note: R.pick(ACCEPT_NOTES),
        };
        const res = await tl.at(t, () => inBranch(tenantId, u.branchId, () => S.accept(ctx, c._id, input)));
        mark(c._id, { reviewedAt: t, updatedAt: t });
        if (res?.status === 'accepted') leadTimes.push([res.lead.id, t]);
      } else if (what === 'ask') {
        const [reason, note] = ASK[i % ASK.length];
        await tl.at(t, () => S.ignore(ctx, c._id, { reason, note }));
        mark(c._id, { requestedAt: t, updatedAt: t });
        if (askOutcome === 'approve' || askOutcome === 'reject') {
          const d = clamp(Math.min(t.getTime() + R.int(40, 300) * MIN, now - 2 * MIN));
          await tl.at(d, () => S.decide(admin, c._id, askOutcome === 'approve' ? { approve: true } : { approve: false, note: 'Sounds like a real enquiry. Please call back once.' }));
          mark(c._id, { decidedAt: d, updatedAt: d });
        }
      } else if (what === 'spam') {
        const [reason, note] = SPAM[i % SPAM.length];
        const d = clamp(Math.min(t.getTime() + R.int(60, 600) * MIN, now - 2 * MIN));
        await tl.at(d, () => S.ignore(admin, c._id, { reason, note }));
        mark(c._id, { decidedAt: d, updatedAt: d });
      }
    }
  }

  // Calls logged by hand (a personal phone, the desk phone).
  const manual = [
    ['sales2', { phone: '9600123456', direction: 'incoming', startedAt: ago(0, 9, 10), durationSec: 200, contactName: 'Clinic reception', note: 'Asked about door phone prices' }],
    ['leader', { phone: '7708812345', direction: 'incoming', startedAt: ago(1, 15, 20), durationSec: 320, contactName: 'Hotel front office', note: 'Wants cameras for the parking area; called on the desk phone' }],
    ['leader', { phone: '9944012345', direction: 'missed', startedAt: ago(0, 9, 45), durationSec: 0, note: 'Missed on the desk phone' }],
  ];
  for (const [key, input] of manual) {
    const u = person(key);
    if (!u) continue;
    const at = clamp(input.startedAt.getTime() + 5 * MIN);
    const c = await tl.at(at, async () => S.logManual(await ctxFor(u), input));
    if (c) mark(c._id, { createdAt: at, updatedAt: at });
  }

  // Calling lists from each branch's lead: Chennai enquiries for Sneha (Arjun, Sales admin), Coimbatore
  // ones for Divya (Suresh, who runs Coimbatore).
  const lists = [
    ['sales2', 'CHN', 'New enquiries – call this week', 'Introduce the AMC offer and book site visits.', 4, [['interested', 'Site visit on Friday'], ['not_reachable'], ['called', 'Will decide next month']]],
    ['divya', 'CBE', 'Coimbatore follow-ups – December', 'Old enquiries from the Coimbatore expo. Offer the festive discount.', 2, [['called', 'Sent prices on WhatsApp'], ['not_interested', 'Bought from a local shop'], ['interested', 'Wants 8 cameras, visit on Monday'], ['not_reachable']]],
  ];
  const listRows = [];
  for (const [key, code, name, description, daysAgo, updates] of lists) {
    const u = person(key);
    const branch = (users.branches || []).find((b) => b.code === code);
    if (!u) continue;
    const open = await Lead.find({ tenantId, stage: { $in: ['New Enquiry', 'Contacted', 'Site Visit'] }, phone: { $nin: [null, ''] }, ...(branch ? { branchId: branch._id } : {}) }).sort({ leadNo: 1 }).limit(6).select('_id');
    if (!open.length) continue;
    const createdAt = ago(daysAgo, 9, 30);
    const by = code === 'CHN' ? manager : await ctxFor(person('suresh') || users.admin);
    const list = await tl.at(createdAt, () => L.create(by, { name, description, assigneeId: String(u._id), leadIds: open.map((l) => String(l._id)) }));
    listRows.push([list.id, { createdAt, updatedAt: createdAt }]);
    const uctx = await ctxFor(u);
    for (const [k, [status, note]] of updates.entries()) {
      const leadId = list.items[k]?.leadId;
      if (!leadId) continue;
      const when = ago(Math.max(0, daysAgo - 1 - (k % 2)), 11 + k, 10);
      const s = new Date();
      await tl.at(when, () => L.setItem(uctx, list.id, leadId, { status, note }));
      // The note the list adds to the lead carries the same time.
      await Lead.collection.updateOne({ tenantId: oid(String(tenantId)), _id: oid(String(leadId)) }, { $set: { 'notes.$[n].at': when } }, { arrayFilters: [{ 'n.at': { $gte: s } }] });
    }
  }

  // Move everything to when it happened.
  await tl.apply();
  await backdate(CallLog, tenantId, [...callRows]);
  await backdate(CallDevice, tenantId, deviceRows);
  await backdate(LeadList, tenantId, listRows);
  for (const [id, t] of leadTimes) {
    await Lead.collection.updateOne({ tenantId, _id: oid(String(id)) }, { $set: { createdAt: t, updatedAt: t, stageChangedAt: t, 'history.$[].at': t, 'notes.$[].at': t } });
  }
}

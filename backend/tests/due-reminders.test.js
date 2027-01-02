import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, JobOnce, Notification, Task, Tenant } from '../src/models/index.js';
import * as mailer from '../src/utils/mailer.js';
import { ApprovalRequest } from '../src/modules/assist/models.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { TradeTransfer } from '../src/modules/partners/model.js';
import { remindDues } from '../src/modules/partners/dues.js';
import { isoWeek, ruleByKey, settingsOf } from '../src/modules/rules/catalog.js';
import { scanJob } from '../src/modules/rules/index.js';
import { WorkflowRule, WorkflowRun } from '../src/modules/rules/models.js';
import { REMIND_STEPS, dueLead, dueStage, dueWhen, istDayStart, istWeek, remindBefore, stepsFor } from '../src/utils/dueReminders.js';

useTestApp();

/**
 * Reminders before a bill falls due, and every week once it is overdue: one ladder (utils/dueReminders.js) behind the reminder that is
 * always on for distributors and dealers (partners/dues.js) and the rules "Partner bill due", "Supplier bill due" and "Invoice due
 * soon" (rules/catalog.js). 7, 3 and 1 day before the due date, on the due date, then once a week while the bill is unpaid; a rule
 * may start earlier (0 to 30 days); each step once per bill; days are calendar days in India time. Notices in the app only.
 *
 * The walks below move a clock (`now` is handed to the job, as the scheduler does) from 10 days before a due date to 15 days after
 * it in 6-hour steps, and run the job three times at every step. What each person was told is read back from the notices and from
 * the rule's runs (WorkflowRun: which step of which bill went to whom).
 */
const V = '/api/v1';
const HOUR = 36e5;
const DAY = 864e5;
const IST = 330 * 6e4;
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
let n = 0;
const mail = (who) => `${who}.${Date.now()}.${(n += 1)}@example.com`;
afterEach(() => vi.restoreAllMocks());

// ---------------------------------------------------------------- the clock
/** A moment in India time: istAt('2027-01-19', '23:59'). */
const istAt = (ymd, hm = '00:00') => new Date(`${ymd}T${hm}:00+05:30`);
/** "2027-01-19 23:59": a moment as India time, to say when something happened. */
const stamp = (d) => new Date(+d + IST).toISOString().slice(0, 16).replace('T', ' ');
/** Every 6 hours from the start of India day `from` to the end of India day `to`. */
const every6h = (from, to) => {
  const out = [];
  for (let t = +istAt(from); t < +istAt(to) + DAY; t += 6 * HOUR) out.push(new Date(t));
  return out;
};
/** Once a day, at noon in India, from day `from` to day `to`. */
const noons = (from, to) => {
  const out = [];
  for (let t = +istAt(from, '12:00'); t <= +istAt(to, '12:00'); t += DAY) out.push(new Date(t));
  return out;
};

/** A due date on a Tuesday, walked from 9 January to 3 February 2027: when each reminder goes, what it says, and its claim. */
const DUE = '2027-01-19';
const LADDER = [
  ['2027-01-12 00:00', 'Due soon', (d) => `falls due in 7 days (${d})`, '7@2027-01-19'],
  ['2027-01-16 00:00', 'Due soon', (d) => `falls due in 3 days (${d})`, '3@2027-01-19'],
  ['2027-01-18 00:00', 'Due tomorrow', (d) => `falls due tomorrow (${d})`, '1@2027-01-19'],
  ['2027-01-19 00:00', 'Due today', (d) => `falls due today (${d})`, '0@2027-01-19'],
  ['2027-01-20 00:00', 'Overdue', (d) => `was due on ${d}, 1 day ago`, '2027-W03'],
  ['2027-01-25 00:00', 'Overdue', (d) => `was due on ${d}, 6 days ago`, '2027-W04'],
  ['2027-02-01 00:00', 'Overdue', (d) => `was due on ${d}, 13 days ago`, '2027-W05'],
];
const PAY = ' Please pay it on or before that day.';
/** The portal notices a buyer gets about one bill due on 19 Jan 2027 (`seller`: a distributor's bill, else the company's). */
const toBuyer = (number, money, { from = 'the company', seller = null } = {}) => LADDER.map(([when, lead, words]) => ({
  at: when,
  title: `${lead}${seller ? ` to ${seller}` : ''}: ${typeof money === 'function' ? money(when) : money} on ${number}`,
  body: `Your bill ${number} from ${seller || from} ${words('19 Jan 2027')}.${lead === 'Overdue' ? '' : PAY}`,
}));
/** What the seller of a distributor's bill is told by the rule: the same steps, no "please pay". */
const toSeller = (number, money, buyer) => LADDER.map(([when, lead, words]) => ({
  at: when, title: `${lead} from ${buyer}: ${money} on ${number}`, body: `Your bill ${number} to ${buyer} ${words('19 Jan 2027')}.`,
}));
/** The notices a login got about one bill, as { at, title, body }. */
const about = (notices, login, number) => notices.filter((x) => x.to === login && x.title.endsWith(` on ${number}`)).map((x) => ({ at: x.at, title: x.title, body: x.body }));

// ---------------------------------------------------------------- the records
let seq = 0;
const pad = () => String((seq += 1)).padStart(3, '0');
/** An invoice of the company (paise): unpaid unless said. */
function invoice(tenantId, customerId, o = {}) {
  const total = o.total ?? 118000;
  return BillingDoc.create({
    tenantId, type: 'invoice', number: `DUE/${pad()}`, seq, customerId, customerSnapshot: { name: o.who || 'A customer' },
    items: [{ name: 'Goods', qty: 1, unitPrice: total }], totals: { grandTotal: total },
    status: o.status || 'Unpaid', amountPaid: o.paid || 0, amountCredited: o.credited || 0, dueDate: o.due, createdBy: o.by, branchId: o.branchId || null,
  });
}
/** A vendor's bill to the company (paise). */
function purchase(tenantId, o = {}) {
  const total = o.total ?? 236000;
  return Purchase.create({
    tenantId, number: `PUR/${pad()}`, seq, billNo: o.billNo, vendorId: new mongoose.Types.ObjectId(), vendorSnapshot: { name: 'Acme Supplies' },
    items: [{ name: 'Goods', qty: 1, unitPrice: total }], totals: { grandTotal: total },
    status: o.status || 'Unpaid', amountPaid: o.paid || 0, dueDate: o.due, branchId: o.branchId || null,
  });
}
/** A distributor's bill to a dealer (paise). */
function sale(tenantId, o) {
  const total = o.total ?? 590000;
  return TradeTransfer.create({
    tenantId, key: `due-${pad()}`, number: `S/${pad()}`, sellerId: o.seller.id, buyerId: o.buyer.id,
    lines: [{ productId: new mongoose.Types.ObjectId(), name: 'Camera', qty: 1, rate: total }], totals: { grandTotal: total },
    dueDate: o.due, paid: o.paid || 0, credited: o.credited || 0, state: o.state || 'received',
  });
}
/** Every bill so far is paid off, so the next walk has only its own bills to look at. */
async function settle(tenantId) {
  await BillingDoc.updateMany({ tenantId }, { $set: { status: 'Cancelled' } });
  await Purchase.updateMany({ tenantId }, { $set: { status: 'Cancelled' } });
  await TradeTransfer.updateMany({ tenantId }, { $set: { state: 'cancelled' } });
}

// ---------------------------------------------------------------- walking a clock
/**
 * Moves a clock along `times`. At each one the job runs `each` times (it does run again and again: every step of a bill must still be
 * told once), then each collector says what is new. Returns what the collectors found, each with the India-time moment it appeared,
 * and what the first runs and the repeats returned.
 */
async function walk(times, step, collectors, { each = 3, before = async () => {} } = {}) {
  const out = { firsts: [], repeats: [] };
  for (const name of Object.keys(collectors)) out[name] = [];
  for (const now of times) {
    await before(now);
    out.firsts.push(await step(now));
    for (let i = 1; i < each; i++) out.repeats.push(await step(now));
    for (const [name, collect] of Object.entries(collectors)) out[name].push(...(await collect()).map((x) => ({ at: stamp(now), ...x })));
  }
  return out;
}
/** A collector of the notices of these types that are new since it was last asked. */
const noticesOf = (tenantId, types) => {
  const since = new Date();
  const seen = [];
  return async () => {
    const rows = await Notification.find({ tenantId, type: { $in: types }, createdAt: { $gte: since }, _id: { $nin: seen } }).sort({ _id: 1 }).lean();
    seen.push(...rows.map((r) => r._id));
    return rows.map((r) => ({ to: String(r.userId), title: r.title, body: r.body, link: r.link }));
  };
};
/** A collector of the runs of a rule that are new: which step of which bill went to whom. */
const runsOf = (tenantId, rule) => {
  const since = new Date();
  const seen = [];
  return async () => {
    const rows = await WorkflowRun.find({ tenantId, rule, createdAt: { $gte: since }, _id: { $nin: seen } }).sort({ _id: 1 }).lean();
    seen.push(...rows.map((r) => r._id));
    return rows.map((r) => ({ key: r.key, status: r.status, notified: (r.notified || []).map(String).sort() }));
  };
};
/** Nothing may leave the app but notices: no call to an SMS or WhatsApp gateway, no mail. */
const outboundSpies = () => ({
  http: vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('nothing is sent outside the app')),
  mail: vi.spyOn(mailer, 'sendMail').mockResolvedValue({ delivered: true }),
});

/** A company with a distributor and four dealers, each with a portal login (one dealer is then switched off), and a finance person. */
async function network(name) {
  const org = await newOrg(name);
  await setOrgPlan(org, 'enterprise');
  const tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
  const fin = await addMember(org, 'finance');
  const p = {};
  let phone = 0;
  const add = async (key, kind, label) => {
    const customer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: label, phone: `984009${String(7000 + (phone += 1))}`, company: label }), 201);
    const partner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: customer.id, kind }), 201);
    const login = async (who) => {
      const added = ok(await api.post(`${V}/partners/network/${partner.id}/logins`).set(org.auth).send({ name: who, email: mail(key) }), 201);
      ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(added.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
      return added.login.id;
    };
    p[key] = { id: partner.id, customerId: customer.id, name: label, login: await login(`Person at ${label}`), addLogin: login };
  };
  await add('D', 'distributor', 'Distributor A');
  await add('R', 'dealer', 'Dealer One');
  await add('R2', 'dealer', 'Dealer Two');
  await add('R3', 'dealer', 'Dealer Three');
  await add('Rx', 'dealer', 'Dealer Gone');
  // Dealer One has a second login that is then switched off; Dealer Gone is switched off altogether.
  p.R.loginOff = await p.R.addLogin('Person who left Dealer One');
  ok(await api.patch(`${V}/partners/network/${p.R.id}/logins/${p.R.loginOff}`).set(org.auth).send({ status: 'disabled' }));
  ok(await api.patch(`${V}/partners/network/${p.Rx.id}`).set(org.auth).send({ status: 'disabled' }));
  const tenantName = (await Tenant.findById(tenantId).select('name').lean()).name;
  return { org, tenantId, fin, p, tenantName };
}

// ================================================================ the ladder itself
describe('the reminder ladder (utils/dueReminders.js)', () => {
  it('is 7, 3 and 1 day before the due date and the day itself; a rule may start earlier, up to 30 days', () => {
    expect(REMIND_STEPS).toEqual([7, 3, 1, 0]);
    for (const [first, steps] of [
      [undefined, [7, 3, 1, 0]], [7, [7, 3, 1, 0]], [10, [10, 7, 3, 1, 0]], [30, [30, 7, 3, 1, 0]], [8, [8, 7, 3, 1, 0]],
      [5, [5, 3, 1, 0]], [3, [3, 1, 0]], [2, [2, 1, 0]], [1, [1, 0]], [0, [0]],
      [45, [30, 7, 3, 1, 0]], [-4, [0]], ['12', [12, 7, 3, 1, 0]], ['x', [7, 3, 1, 0]], [null, [7, 3, 1, 0]],
    ]) expect(stepsFor(first), String(first)).toEqual(steps);
  });

  it('puts a bill in the lowest step it has reached, counting calendar days in India time, at every time of the day', () => {
    const due = istAt(DUE, '23:59');
    const want = {
      '2027-01-10': null, '2027-01-11': null, '2027-01-12': 7, '2027-01-13': 7, '2027-01-14': 7, '2027-01-15': 7,
      '2027-01-16': 3, '2027-01-17': 3, '2027-01-18': 1, '2027-01-19': 0,
    };
    for (const [day, stage] of Object.entries(want)) {
      for (const hm of ['00:00', '00:01', '06:00', '12:00', '18:00', '23:59']) expect(dueStage(due, istAt(day, hm))?.stage ?? null, `${day} ${hm}`).toBe(stage);
    }
    expect(dueStage(due, istAt('2027-01-12', '10:00'))).toEqual({ stage: 7, daysLeft: 7, key: '7@2027-01-19' });
    expect(dueStage(due, istAt('2027-01-17', '10:00'))).toEqual({ stage: 3, daysLeft: 2, key: '3@2027-01-19' });
  });

  it('turns the day at midnight in India, not in UTC', () => {
    // 23:59 and 00:01 India time are 18:29 and 18:31 UTC: one UTC day, two India days.
    const due = istAt('2027-01-09', '12:00');
    expect(dueStage(due, istAt('2027-01-05', '23:59'))).toMatchObject({ stage: 7, daysLeft: 4 });
    expect(dueStage(due, istAt('2027-01-06', '00:01'))).toMatchObject({ stage: 3, daysLeft: 3 });
    // A due date of midnight India time (the evening before in UTC) is that India day, not the day before.
    expect(dueStage(istAt('2027-01-09'), istAt('2027-01-08', '23:59'))).toMatchObject({ stage: 1, daysLeft: 1 });
    expect(dueStage(istAt('2027-01-09'), istAt('2027-01-09', '00:01'))).toMatchObject({ stage: 0, daysLeft: 0 });
    // One typed into a form (midnight UTC, 05:30 in India) is that day too.
    expect(dueStage(new Date('2027-01-09T00:00:00Z'), istAt('2027-01-09', '23:59'))).toMatchObject({ stage: 0, daysLeft: 0 });
    expect(dueStage(new Date('2027-01-09T00:00:00Z'), istAt('2027-01-10'))).toMatchObject({ stage: 'overdue', daysLeft: -1 });
  });

  it('agrees with a plain count of calendar days, for every first reminder, day and hour', () => {
    const ymd = (d) => new Date(+d + IST).toISOString().slice(0, 10);
    const dayNo = (d) => Date.parse(`${ymd(d)}T00:00:00Z`) / DAY;
    const due = istAt('2027-03-10', '15:30');
    for (const first of [0, 1, 2, 3, 5, 7, 10, 30]) {
      const steps = stepsFor(first);
      for (let left = -2; left <= 35; left++) {
        for (const hm of ['00:00', '05:29', '05:30', '12:00', '18:29', '18:30', '23:59']) {
          const now = new Date(+istAt('2027-03-10', hm) - left * DAY);
          expect(dayNo(due) - dayNo(now)).toBe(left);
          const want = left < 0 ? 'overdue' : left > first ? null : Math.min(...steps.filter((s) => s >= left));
          expect(dueStage(due, now, first)?.stage ?? null, `first ${first}, ${left} days left, ${hm}`).toBe(want);
        }
      }
    }
  });

  it('is overdue after the due day, with one key a week that turns over on Monday in India', () => {
    const due = istAt(DUE, '23:59');
    expect(dueStage(due, istAt('2027-01-20'))).toEqual({ stage: 'overdue', daysLeft: -1, week: '2027-W03', key: '2027-W03' });
    expect(dueStage(due, istAt('2027-01-24', '23:59')).key).toBe('2027-W03'); // Sunday night: still that week
    expect(dueStage(due, istAt('2027-01-25'))).toMatchObject({ key: '2027-W04', daysLeft: -6 }); // Monday 00:00 in India (Sunday 18:30 UTC)
    expect(dueStage(due, istAt('2027-02-01')).key).toBe('2027-W05');
    expect(istWeek(istAt('2027-01-01', '12:00'))).toBe('2026-W53'); // the ISO week of a New Year's Day that is a Friday
    // The weekly reminder has always been claimed under isoWeek's label: the same text, so a bill told this week is not told twice.
    for (let i = 0; i < 400; i++) {
      const noon = new Date(+istAt('2026-06-01', '12:00') + i * DAY);
      expect(istWeek(noon)).toBe(isoWeek(noon));
    }
  });

  it('reminds nothing without a usable due date or time', () => {
    const now = istAt(DUE);
    for (const due of [null, undefined, '', 'soon', NaN]) expect(dueStage(due, now), String(due)).toBeNull();
    expect(dueStage(istAt(DUE), 'now')).toBeNull();
  });

  it('asks the database for bills up to the end of the first reminder day, and no further', () => {
    const now = istAt('2027-01-10', '15:30');
    expect(istDayStart(now)).toEqual(istAt('2027-01-10'));
    expect(remindBefore(now)).toEqual(istAt('2027-01-18'));
    expect(remindBefore(now, 7)).toEqual(istAt('2027-01-18'));
    expect(remindBefore(now, 0)).toEqual(istAt('2027-01-11'));
    expect(remindBefore(now, 30)).toEqual(istAt('2027-02-10'));
    expect(remindBefore(now, 45)).toEqual(istAt('2027-02-10')); // never more than 30
    // The last moment it takes in is a bill on its first step; the next one is not yet.
    expect(dueStage(new Date(+remindBefore(now, 7) - 1), now, 7)).toMatchObject({ stage: 7, daysLeft: 7 });
    expect(dueStage(remindBefore(now, 7), now, 7)).toBeNull();
  });

  it('words each step', () => {
    for (const stage of [7, 3, 2, 10, 30]) expect(dueLead(stage), String(stage)).toBe('Due soon');
    expect(dueLead(1)).toBe('Due tomorrow');
    expect(dueLead(0)).toBe('Due today');
    expect(dueLead('overdue')).toBe('Overdue');
    const say = (ymd) => dueWhen(dueStage(istAt(DUE, '23:59'), istAt(ymd, '10:00')), '19 Jan 2027');
    expect(say('2027-01-12')).toBe('falls due in 7 days (19 Jan 2027)');
    expect(say('2027-01-18')).toBe('falls due tomorrow (19 Jan 2027)');
    expect(say('2027-01-19')).toBe('falls due today (19 Jan 2027)');
    expect(say('2027-01-20')).toBe('was due on 19 Jan 2027, 1 day ago');
    expect(say('2027-01-25')).toBe('was due on 19 Jan 2027, 6 days ago');
  });

  it('is the first reminder setting of the three rules: 7 days unless saved, within 0 to 30', () => {
    for (const key of ['partner_bill_due', 'vendor_bill_due', 'invoice_due_soon']) {
      const rule = ruleByKey(key);
      expect(rule.settings, key).toEqual({ days: { label: 'First reminder (days before the due date)', def: 7, min: 0, max: 30 } });
      expect(settingsOf(rule, {}), key).toEqual({ days: 7 });
      // A number saved by a company that chose it (3 was the old default) is kept; one out of range or not whole goes back to 7.
      for (const [saved, want] of [[10, 10], [0, 0], [30, 30], [3, 3], [31, 7], [-1, 7], [2.5, 7], ['x', 7]]) expect(settingsOf(rule, { days: saved }), `${key} ${saved}`).toEqual({ days: want });
    }
  });
});

// ================================================================ the reminder that is always on
describe('distributors and dealers: the reminder that is always on (partners/dues.js)', () => {
  let net;
  beforeAll(async () => { net = await network('Due Always'); }, 300_000);

  it('walks bills from 10 days before the due date to 15 days after: each step once, to the right logins only', async () => {
    const { org, tenantId, fin, p } = net;
    const { D, R, R2, R3, Rx } = p;
    const eod = istAt(DUE, '23:59'); // the end of the due day, India time
    const typed = new Date(`${DUE}T00:00:00Z`); // a date typed into a form: midnight UTC, 05:30 in India
    const midnight = istAt(DUE); // midnight in India, which is the evening before in UTC
    const i1 = await invoice(tenantId, R.customerId, { due: eod }); // ₹1,180
    const i2 = await invoice(tenantId, R.customerId, { due: typed, total: 236000 }); // ₹2,360, due the same day: its own notice
    const ip = await invoice(tenantId, R.customerId, { due: eod, total: 100000 }); // ₹1,000, ₹400 of it paid on 17 Jan
    const im = await invoice(tenantId, R3.customerId, { due: eod, total: 50000 }); // ₹500, paid in full on 17 Jan
    const ir2 = await invoice(tenantId, R2.customerId, { due: eod }); // another dealer's bill
    const s1 = await sale(tenantId, { seller: D, buyer: R, due: midnight }); // ₹5,900 from the distributor
    // Nothing left to pay, or not a bill to be reminded about:
    await invoice(tenantId, R.customerId, { due: eod, status: 'Paid', paid: 118000 });
    await invoice(tenantId, R.customerId, { due: eod, credited: 118000 }); // fully credited
    await invoice(tenantId, R.customerId, { due: eod, status: 'Cancelled' });
    await invoice(tenantId, Rx.customerId, { due: eod }); // a dealer that is switched off
    await sale(tenantId, { seller: D, buyer: R, due: midnight, paid: 590000 });
    await sale(tenantId, { seller: D, buyer: R, due: midnight, credited: 590000 });
    await sale(tenantId, { seller: D, buyer: R, due: midnight, state: 'cancelled' });

    const out = outboundSpies();
    const { notices, firsts, repeats } = await walk(every6h('2027-01-09', '2027-02-03'), (now) => remindDues({ tenantId, now }), { notices: noticesOf(tenantId, ['portal.payment_due']) }, {
      // On 17 January a payment of ₹400 is recorded on one bill, and another bill is paid in full.
      before: async (now) => {
        if (stamp(now) !== '2027-01-17 00:00') return;
        await BillingDoc.updateOne({ tenantId, _id: ip._id }, { $set: { status: 'Partially Paid', amountPaid: 40000 } });
        await BillingDoc.updateOne({ tenantId, _id: im._id }, { $set: { status: 'Paid', amountPaid: 50000 } });
      },
    });

    // Only notices: no SMS or WhatsApp gateway was called and no mail sent.
    expect(out.http).not.toHaveBeenCalled();
    expect(out.mail).not.toHaveBeenCalled();
    // The job ran three times at every step; what it told the first time it did not tell again.
    expect(repeats.length).toBe(104 * 2);
    expect(repeats.every((r) => r.told === 0)).toBe(true);
    expect(firsts.reduce((sum, r) => sum + r.told, 0)).toBe(notices.length);
    // Each step, once, in its own words: the bill, who it is from, the date, the days left.
    expect(about(notices, R.login, i1.number)).toEqual(toBuyer(i1.number, '₹1,180'));
    expect(about(notices, R.login, i2.number)).toEqual(toBuyer(i2.number, '₹2,360'));
    // The payment of 17 January shows in what is left to pay.
    expect(about(notices, R.login, ip.number)).toEqual(toBuyer(ip.number, (when) => (when < '2027-01-17' ? '₹1,000' : '₹600')));
    expect(about(notices, R.login, s1.number)).toEqual(toBuyer(s1.number, '₹5,900', { seller: 'Distributor A' }));
    // A bill paid in full in the middle is reminded no more.
    expect(about(notices, R3.login, im.number)).toEqual(toBuyer(im.number, '₹500').slice(0, 2));
    expect(about(notices, R2.login, ir2.number)).toEqual(toBuyer(ir2.number, '₹1,180'));
    // Only that partner's own active logins were told, and only about their own bills.
    const count = (login) => notices.filter((x) => x.to === login).length;
    expect([count(R.login), count(R2.login), count(R3.login)]).toEqual([28, 7, 2]);
    for (const nobody of [D.login, Rx.login, R.loginOff, org.user.id, fin.id]) expect(count(nobody), nobody).toBe(0);
    expect(notices).toHaveLength(37);
    expect(notices.every((x) => x.link === '/portal/money')).toBe(true);
  }, 300_000);

  it('counts India-time days: a minute either side of midnight is a different step, and a weekly key turns over on Monday', async () => {
    const { tenantId, p } = net;
    await settle(tenantId);
    const b = await invoice(tenantId, p.R2.customerId, { due: istAt('2027-02-15', '12:00') });
    const told = [];
    for (const [ymd, hm] of [
      ['2027-02-07', '23:59'], ['2027-02-08', '00:01'], // 8 days left, then 7
      ['2027-02-11', '23:59'], ['2027-02-12', '00:01'], // 4 days left (still the 7 step), then 3
      ['2027-02-13', '23:59'], ['2027-02-14', '00:01'], // 2 days left (still the 3 step), then 1
      ['2027-02-14', '23:59'], ['2027-02-15', '00:01'], // 1 day left, then the due day
      ['2027-02-15', '23:59'], ['2027-02-16', '00:01'], // still the due day (its hour has gone), then overdue
      ['2027-02-21', '23:59'], ['2027-02-22', '00:01'], // Sunday night, the same week; Monday, the next
    ]) told.push((await remindDues({ tenantId, now: istAt(ymd, hm) })).told);
    expect(told).toEqual([0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]);
    const rows = (await Notification.find({ tenantId, userId: p.R2.login, type: 'portal.payment_due' }).sort({ _id: 1 }).lean()).filter((x) => x.title.endsWith(` on ${b.number}`));
    expect(rows.map((x) => x.title.split(':')[0])).toEqual(['Due soon', 'Due soon', 'Due tomorrow', 'Due today', 'Overdue', 'Overdue']);
    expect(rows.at(-1).body).toBe(`Your bill ${b.number} from the company was due on 15 Feb 2027, 7 days ago.`);
  }, 120_000);

  it('reminds afresh for a due date that is moved', async () => {
    const { tenantId, p } = net;
    await settle(tenantId);
    const b = await invoice(tenantId, p.R2.customerId, { due: istAt('2027-04-20', '12:00') });
    const run = async (ymd) => (await remindDues({ tenantId, now: istAt(ymd, '12:00') })).told;
    expect(await run('2027-04-13')).toBe(1); // 7 days before 20 April
    await BillingDoc.updateOne({ tenantId, _id: b._id }, { $set: { dueDate: istAt('2027-04-27', '12:00') } });
    expect(await run('2027-04-13')).toBe(0); // 14 days before the new date
    expect(await run('2027-04-20')).toBe(1); // 7 days before 27 April
    const rows = (await Notification.find({ tenantId, userId: p.R2.login, type: 'portal.payment_due' }).sort({ _id: 1 }).lean()).filter((x) => x.title.endsWith(` on ${b.number}`));
    expect(rows.map((x) => x.body)).toEqual([
      `Your bill ${b.number} from the company falls due in 7 days (20 Apr 2027).${PAY}`,
      `Your bill ${b.number} from the company falls due in 7 days (27 Apr 2027).${PAY}`,
    ]);
  });

  it('leaves it to the rule when "Partner bill due" is on', async () => {
    const { tenantId, org } = net;
    // As the screen does it: the person who switched the rule on is its owner (a rule with no owner cannot run, and the job then reminds).
    await WorkflowRule.create({ tenantId, key: 'partner_bill_due', on: true, ownerId: org.user.id });
    const before = await Notification.countDocuments({ tenantId, type: 'portal.payment_due' });
    expect(await remindDues({ tenantId, now: istAt('2027-04-27', '12:00') })).toEqual({ told: 0, rule: true });
    expect(await Notification.countDocuments({ tenantId, type: 'portal.payment_due' })).toBe(before);
  });
});

// ================================================================ the rule "Partner bill due"
describe('distributors and dealers: the rule "Partner bill due" (rules/catalog.js)', () => {
  let net;
  beforeAll(async () => {
    net = await network('Due Rule');
    ok(await api.put(`${V}/rules/partner_bill_due`).set(net.org.auth).send({ on: true }));
  }, 300_000);
  const scan = (tenantId) => (now) => scanJob.run({ tenantId, now });

  it('tells the buyer at each step (the seller of a distributor’s bill too), once each, and nobody on staff', async () => {
    const { org, tenantId, fin, p, tenantName } = net;
    const { D, R, R2, R3, Rx } = p;
    const eod = istAt(DUE, '23:59');
    const i1 = await invoice(tenantId, R.customerId, { due: eod }); // ₹1,180
    const i2 = await invoice(tenantId, R.customerId, { due: new Date(`${DUE}T00:00:00Z`), total: 236000 }); // ₹2,360, the same day
    const s1 = await sale(tenantId, { seller: D, buyer: R2, due: istAt(DUE) }); // ₹5,900: Dealer Two owes Distributor A
    const ip = await invoice(tenantId, R3.customerId, { due: eod, total: 100000, paid: 40000, status: 'Partially Paid' }); // ₹600 left
    await invoice(tenantId, R.customerId, { due: eod, status: 'Paid', paid: 118000 });
    await invoice(tenantId, R.customerId, { due: eod, credited: 118000 });
    await invoice(tenantId, R.customerId, { due: eod, status: 'Cancelled' });
    await invoice(tenantId, Rx.customerId, { due: eod }); // a dealer that is switched off
    await sale(tenantId, { seller: D, buyer: R2, due: istAt(DUE), paid: 590000 });
    await sale(tenantId, { seller: D, buyer: R2, due: istAt(DUE), credited: 590000 });
    await sale(tenantId, { seller: D, buyer: R2, due: istAt(DUE), state: 'cancelled' });

    const out = outboundSpies();
    const { notices, runs } = await walk(every6h('2027-01-09', '2027-02-03'), scan(tenantId), {
      notices: noticesOf(tenantId, ['portal.rule', 'mango.rule']), runs: runsOf(tenantId, 'partner_bill_due'),
    });
    expect(out.http).not.toHaveBeenCalled();
    expect(out.mail).not.toHaveBeenCalled();

    // The buyer of a distributor's bill, the seller, and the buyer of the company's invoice, step by step, in their own words.
    expect(about(notices, R2.login, s1.number)).toEqual(toBuyer(s1.number, '₹5,900', { seller: 'Distributor A' }));
    expect(about(notices, D.login, s1.number)).toEqual(toSeller(s1.number, '₹5,900', 'Dealer Two'));
    expect(about(notices, R3.login, ip.number)).toEqual(toBuyer(ip.number, '₹600', { from: tenantName }));
    // Two bills due the same day are two findings but one notice to that login: the rule groups what one run tells a person.
    const forR = notices.filter((x) => x.to === R.login);
    expect(forR.map((x) => [x.at, x.title, x.link])).toEqual(LADDER.map(([when]) => [when, 'Bills due: 2 to look at', '/portal/money']));
    for (const x of forR) for (const b of [i1, i2]) expect(x.body, x.at).toContain(`on ${b.number}`);
    // Only those logins, and the rule tells nobody on staff.
    const count = (login) => notices.filter((x) => x.to === login).length;
    expect([count(R.login), count(R2.login), count(D.login), count(R3.login)]).toEqual([7, 7, 7, 7]);
    for (const nobody of [Rx.login, R.loginOff, org.user.id, fin.id]) expect(count(nobody), nobody).toBe(0);
    expect(notices).toHaveLength(28);
    expect(notices.every((x) => x.link === '/portal/money')).toBe(true);

    // The runs: every step of every bill once, told to exactly its logins.
    const stepsOf = (kind, bill) => runs.filter((r) => r.key.startsWith(`${kind}:${bill._id}:`)).map((r) => [r.at, r.key.split(':')[2], r.status, r.notified]);
    const steps = (...logins) => LADDER.map(([when, , , step]) => [when, step, 'told', logins.sort()]);
    expect(stepsOf('partner_bill', i1)).toEqual(steps(R.login));
    expect(stepsOf('partner_bill', i2)).toEqual(steps(R.login));
    expect(stepsOf('partner_bill', ip)).toEqual(steps(R3.login));
    expect(stepsOf('partner_sale', s1)).toEqual(steps(R2.login, D.login));
    expect(runs).toHaveLength(28);
    // With the rule on, the always-on reminder stands aside.
    expect(await remindDues({ tenantId, now: istAt('2027-01-19', '12:00') })).toEqual({ told: 0, rule: true });
  }, 300_000);

  it('starts at the first reminder set on the rule: 10 days before, on the day only, or 30 days before', async () => {
    const { org, tenantId, p, tenantName } = net;
    const { R } = p;
    const phases = [
      { days: 10, due: '2027-03-19', from: '2027-03-07', to: '2027-03-22', steps: [
        ['2027-03-09', 'Due soon', 'falls due in 10 days (19 Mar 2027)'], ['2027-03-12', 'Due soon', 'falls due in 7 days (19 Mar 2027)'],
        ['2027-03-16', 'Due soon', 'falls due in 3 days (19 Mar 2027)'], ['2027-03-18', 'Due tomorrow', 'falls due tomorrow (19 Mar 2027)'],
        ['2027-03-19', 'Due today', 'falls due today (19 Mar 2027)'], ['2027-03-20', 'Overdue', 'was due on 19 Mar 2027, 1 day ago'],
        ['2027-03-22', 'Overdue', 'was due on 19 Mar 2027, 3 days ago'],
      ] },
      { days: 0, due: '2027-05-19', from: '2027-05-10', to: '2027-05-25', steps: [
        ['2027-05-19', 'Due today', 'falls due today (19 May 2027)'], ['2027-05-20', 'Overdue', 'was due on 19 May 2027, 1 day ago'],
        ['2027-05-24', 'Overdue', 'was due on 19 May 2027, 5 days ago'],
      ] },
      { days: 30, due: '2027-08-19', from: '2027-07-15', to: '2027-08-22', steps: [
        ['2027-07-20', 'Due soon', 'falls due in 30 days (19 Aug 2027)'], ['2027-08-12', 'Due soon', 'falls due in 7 days (19 Aug 2027)'],
        ['2027-08-16', 'Due soon', 'falls due in 3 days (19 Aug 2027)'], ['2027-08-18', 'Due tomorrow', 'falls due tomorrow (19 Aug 2027)'],
        ['2027-08-19', 'Due today', 'falls due today (19 Aug 2027)'], ['2027-08-20', 'Overdue', 'was due on 19 Aug 2027, 1 day ago'],
      ] },
    ];
    for (const ph of phases) {
      await settle(tenantId);
      ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ settings: { days: ph.days } }));
      const bill = await invoice(tenantId, R.customerId, { due: istAt(ph.due, '18:00') });
      const { notices } = await walk(noons(ph.from, ph.to), (now) => scanJob.run({ tenantId, now }), { notices: noticesOf(tenantId, ['portal.rule']) }, { each: 2 });
      expect(notices.map((x) => [x.to, x.at.slice(0, 10), x.title, x.body]), `first reminder ${ph.days}`).toEqual(ph.steps.map(([day, lead, words]) => [
        R.login, day, `${lead}: ₹1,180 on ${bill.number}`, `Your bill ${bill.number} from ${tenantName} ${words}.${lead === 'Overdue' ? '' : PAY}`,
      ]));
    }
    ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ settings: { days: 7 } }));
  }, 300_000);

  it('reaches every bill in a long list: the next run takes up where the last stopped', async () => {
    const { tenantId, p } = net;
    const { R2 } = p;
    await settle(tenantId);
    const due = istAt('2027-10-19', '18:00');
    for (let i = 0; i < 26; i++) await invoice(tenantId, R2.customerId, { due });
    const now = istAt('2027-10-12', '12:00');
    const since = new Date();
    const runs = () => WorkflowRun.countDocuments({ tenantId, rule: 'partner_bill_due', key: /:7@2027-10-19$/ });
    await scanJob.run({ tenantId, now });
    expect(await runs()).toBe(25);
    await scanJob.run({ tenantId, now });
    expect(await runs()).toBe(26);
    await scanJob.run({ tenantId, now });
    expect(await runs()).toBe(26);
    const titles = (await Notification.find({ tenantId, userId: R2.login, type: 'portal.rule', createdAt: { $gte: since } }).sort({ _id: 1 }).lean()).map((x) => x.title);
    expect(titles).toHaveLength(2);
    expect(titles[0]).toBe('Bills due: 25 to look at');
    expect(titles[1]).toMatch(/^Due soon: ₹1,180 on DUE\/\d{3}$/);
  }, 120_000);
});

// ================================================================ the staff rules
describe('staff: the rules "Supplier bill due" and "Invoice due soon" (rules/catalog.js)', () => {
  let org, tenantId, fin, s1, s2, tech, dealer, baseline;
  const WHO = {};
  const named = (ids) => ids.map((i) => WHO[i] || `?${i}`).sort();
  beforeAll(async () => {
    org = await newOrg('Due Staff');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    fin = await addMember(org, 'finance');
    s1 = await addMember(org, 'sales_executive');
    s2 = await addMember(org, 'sales_executive');
    tech = await addMember(org, 'technician');
    Object.assign(WHO, { [org.user.id]: 'admin', [fin.id]: 'fin', [s1.id]: 'sales1', [s2.id]: 'sales2', [tech.id]: 'tech' });
    // A dealer is a customer like any other: its invoices are reminded about too.
    dealer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer Two', phone: '9840097801', company: 'Dealer Two' }), 201);
    ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: dealer.id, kind: 'dealer' }), 201);
    ok(await api.put(`${V}/rules/vendor_bill_due`).set(org.auth).send({ on: true }));
    ok(await api.put(`${V}/rules/invoice_due_soon`).set(org.auth).send({ on: true }));
    baseline = { tasks: await Task.countDocuments({ tenantId }), approvals: await ApprovalRequest.countDocuments({ tenantId }) };
  }, 300_000);

  it('walks a bill through the ladder: the people who record payments and pay vendors are told, each step once', async () => {
    const due = istAt(DUE, '23:59');
    const ci = await invoice(tenantId, dealer.id, { due, by: s1.id, who: 'Dealer Two' }); // ₹1,180, made by Sales staff
    const cp = await purchase(tenantId, { due, billNo: 'AS-77' }); // ₹2,360
    // Not reminded about: paid, fully credited, cancelled, a draft.
    await invoice(tenantId, dealer.id, { due, by: s1.id, who: 'Dealer Two', status: 'Paid', paid: 118000 });
    await invoice(tenantId, dealer.id, { due, by: s1.id, who: 'Dealer Two', credited: 118000 });
    await invoice(tenantId, dealer.id, { due, by: s1.id, who: 'Dealer Two', status: 'Cancelled' });
    await invoice(tenantId, dealer.id, { due, by: s1.id, who: 'Dealer Two', status: 'Draft' });
    await purchase(tenantId, { due, status: 'Paid', paid: 236000 });
    await purchase(tenantId, { due, status: 'Cancelled' });

    const out = outboundSpies();
    const { invoiceRuns, vendorRuns, notices } = await walk(every6h('2027-01-09', '2027-02-03'), (now) => scanJob.run({ tenantId, now }), {
      invoiceRuns: runsOf(tenantId, 'invoice_due_soon'), vendorRuns: runsOf(tenantId, 'vendor_bill_due'), notices: noticesOf(tenantId, ['mango.rule']),
    });
    expect(out.http).not.toHaveBeenCalled();
    expect(out.mail).not.toHaveBeenCalled();

    // The invoice: its four steps before the due date (once it is late it is "Overdue payment"'s), to the people who record payments
    // and the person who made it.
    expect(invoiceRuns.map((r) => [r.at, r.key, r.status, named(r.notified)])).toEqual(
      LADDER.slice(0, 4).map(([when, , , step]) => [when, `invoice_due:${ci._id}:${step}`, 'told', ['admin', 'fin', 'sales1']]),
    );
    // The vendor's bill: the same steps, then every week while it is overdue, to the people who pay vendors.
    expect(vendorRuns.map((r) => [r.at, r.key, r.status, named(r.notified)])).toEqual(
      LADDER.map(([when, , , step]) => [when, `vendor_bill:${cp._id}:${step}`, 'told', ['admin', 'fin']]),
    );
    const by = (id) => notices.filter((x) => x.to === id).map((x) => ({ at: x.at, title: x.title, body: x.body }));
    const invoiceRows = LADDER.slice(0, 4).map(([when, lead, words]) => ({
      at: when, title: `${lead}: ₹1,180 from Dealer Two (${ci.number})`, body: `It ${words('19 Jan')}; the money can be asked for before it is late.`,
    }));
    const vendorRows = LADDER.map(([when, lead, words]) => ({
      at: when,
      title: lead === 'Overdue' ? `Overdue to Acme Supplies: ₹2,360 on ${cp.number}` : `${lead}: ₹2,360 to Acme Supplies (${cp.number})`,
      body: `It ${words('19 Jan')}. Their bill AS-77.`,
    }));
    for (const u of [org.user, fin, s1]) expect(by(u.id).filter((x) => x.title.includes('Dealer Two')), WHO[u.id]).toEqual(invoiceRows);
    for (const u of [org.user, fin]) expect(by(u.id).filter((x) => x.title.includes('Acme Supplies')), WHO[u.id]).toEqual(vendorRows);
    expect(by(s1.id).filter((x) => x.title.includes('Acme Supplies'))).toEqual([]); // Sales staff pays no vendors
    expect(notices.filter((x) => [s2.id, tech.id].includes(x.to))).toEqual([]);
    expect(notices).toHaveLength(3 * 4 + 2 * 7);
  }, 300_000);

  it('tells only the people who may see the bill: billing permission, branch, and whose record it is; it makes no to-do', async () => {
    await settle(tenantId);
    const since = new Date();
    const east = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'East' }), 201).id;
    const west = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'West' }), 201).id;
    ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Branch accounts', scope: 'branch', permissions: ['dashboard.view', 'billing.view', 'payments.create', 'purchases.view', 'purchases.edit'] }), 201);
    const roleKey = ok(await api.get(`${V}/roles`).set(org.auth)).roles.find((r) => r.name === 'Branch accounts').key;
    const bE = await addMember(org, roleKey, { branchId: east });
    const bW = await addMember(org, roleKey, { branchId: west });
    const mE = await addMember(org, 'sales_executive', { branchId: east });
    const mW = await addMember(org, 'sales_executive', { branchId: west });
    Object.assign(WHO, { [bE.id]: 'branchE', [bW.id]: 'branchW', [mE.id]: 'makerE', [mW.id]: 'makerW' });

    const due = istAt('2027-03-15', '18:00');
    const mk = (by, extra = {}) => invoice(tenantId, dealer.id, { due, by, who: 'Dealer Two', ...extra });
    const k1 = await mk(s1.id); // made by Sales staff, no branch
    const k2 = await mk(tech.id); // made by someone who cannot see billing
    const k3 = await mk(mE.id, { branchId: east }); // East
    const k4 = await mk(mW.id, { branchId: west }); // West
    const k5 = await mk(org.user.id); // the Super Admin's own
    await mk(s1.id, { status: 'Paid', paid: 118000 });
    await mk(s1.id, { credited: 118000 });
    await mk(s1.id, { status: 'Cancelled' });
    const p1 = await purchase(tenantId, { due }); // no branch
    const p2 = await purchase(tenantId, { due, branchId: east });
    const p3 = await purchase(tenantId, { due, branchId: west });
    await purchase(tenantId, { due, status: 'Paid', paid: 236000 });

    const now = istAt('2027-03-08', '12:00'); // 7 days before
    await scanJob.run({ tenantId, now });
    await scanJob.run({ tenantId, now });
    const told = async (key) => named(((await WorkflowRun.findOne({ tenantId, key }).lean())?.notified || []).map(String));
    const inv = (d) => told(`invoice_due:${d._id}:7@2027-03-15`);
    const ven = (b) => told(`vendor_bill:${b._id}:7@2027-03-15`);
    // Who records payments (and the maker), the record's branch and its maker's branch.
    expect(await inv(k1)).toEqual(['admin', 'fin', 'sales1']);
    expect(await inv(k2)).toEqual(['admin', 'fin']); // its maker cannot see billing: told nothing
    expect(await inv(k3)).toEqual(['admin', 'branchE', 'fin', 'makerE']);
    expect(await inv(k4)).toEqual(['admin', 'branchW', 'fin', 'makerW']);
    expect(await inv(k5)).toEqual(['admin', 'fin']);
    // Who pays vendors: a branch desk hears about its own branch's bills and those of no branch.
    expect(await ven(p1)).toEqual(['admin', 'branchE', 'branchW', 'fin']);
    expect(await ven(p2)).toEqual(['admin', 'branchE', 'fin']);
    expect(await ven(p3)).toEqual(['admin', 'branchW', 'fin']);
    // Bills with nothing left to pay were not looked at, and a second run told nobody again.
    expect(await WorkflowRun.countDocuments({ tenantId, rule: 'invoice_due_soon', key: /:7@2027-03-15$/ })).toBe(5);
    expect(await WorkflowRun.countDocuments({ tenantId, rule: 'vendor_bill_due', key: /:7@2027-03-15$/ })).toBe(3);
    const titles = async (u) => (await Notification.find({ tenantId, userId: u.id, type: 'mango.rule', createdAt: { $gte: since } }).lean()).map((x) => x.title).sort();
    expect(await titles(bW)).toEqual([`Due soon: ₹1,180 from Dealer Two (${k4.number})`, 'Supplier bill due: 2 to look at'].sort());
    expect(await titles(mE)).toEqual([`Due soon: ₹1,180 from Dealer Two (${k3.number})`]);
    // People who may not see the bills were told nothing at all.
    expect(await Notification.countDocuments({ tenantId, userId: { $in: [s2.id, tech.id] }, type: 'mango.rule' })).toBe(0);
    // It only tells: no to-do and no request for approval.
    expect(await Task.countDocuments({ tenantId })).toBe(baseline.tasks);
    expect(await ApprovalRequest.countDocuments({ tenantId })).toBe(baseline.approvals);
  }, 120_000);

  it('starts at the first reminder set on the rule: 10 days before, on the day only, or 30 days before', async () => {
    const phases = [
      { rule: 'invoice_due_soon', days: 10, due: '2027-05-19', from: '2027-05-06', to: '2027-05-23', steps: [
        ['2027-05-09', '10@2027-05-19'], ['2027-05-12', '7@2027-05-19'], ['2027-05-16', '3@2027-05-19'], ['2027-05-18', '1@2027-05-19'], ['2027-05-19', '0@2027-05-19'],
      ] },
      { rule: 'invoice_due_soon', days: 0, due: '2027-06-16', from: '2027-06-10', to: '2027-06-20', steps: [['2027-06-16', '0@2027-06-16']] },
      { rule: 'vendor_bill_due', days: 30, due: '2027-08-19', from: '2027-07-15', to: '2027-08-22', steps: [
        ['2027-07-20', '30@2027-08-19'], ['2027-08-12', '7@2027-08-19'], ['2027-08-16', '3@2027-08-19'], ['2027-08-18', '1@2027-08-19'],
        ['2027-08-19', '0@2027-08-19'], ['2027-08-20', '2027-W33'],
      ] },
    ];
    for (const ph of phases) {
      await settle(tenantId);
      ok(await api.put(`${V}/rules/${ph.rule}`).set(org.auth).send({ settings: { days: ph.days } }));
      const due = istAt(ph.due, '18:00');
      if (ph.rule === 'invoice_due_soon') await invoice(tenantId, dealer.id, { due, by: s1.id, who: 'Dealer Two' });
      else await purchase(tenantId, { due });
      const { runs } = await walk(noons(ph.from, ph.to), (now) => scanJob.run({ tenantId, now }), { runs: runsOf(tenantId, ph.rule) }, { each: 2 });
      expect(runs.map((r) => [r.at.slice(0, 10), r.key.split(':')[2]]), `${ph.rule}, first reminder ${ph.days}`).toEqual(ph.steps);
    }
    for (const key of ['invoice_due_soon', 'vendor_bill_due']) ok(await api.put(`${V}/rules/${key}`).set(org.auth).send({ settings: { days: 7 } }));
  }, 300_000);

  it('reaches every bill in a long list: the next run takes up where the last stopped', async () => {
    await settle(tenantId);
    const due = istAt('2027-10-19', '18:00');
    for (let i = 0; i < 27; i++) await invoice(tenantId, dealer.id, { due, who: 'Dealer Two' });
    for (let i = 0; i < 30; i++) await purchase(tenantId, { due });
    const now = istAt('2027-10-12', '12:00');
    const since = new Date();
    const counts = async () => [
      await WorkflowRun.countDocuments({ tenantId, rule: 'invoice_due_soon', key: /:7@2027-10-19$/ }),
      await WorkflowRun.countDocuments({ tenantId, rule: 'vendor_bill_due', key: /:7@2027-10-19$/ }),
    ];
    await scanJob.run({ tenantId, now });
    expect(await counts()).toEqual([25, 25]);
    await scanJob.run({ tenantId, now });
    expect(await counts()).toEqual([27, 30]);
    await scanJob.run({ tenantId, now });
    expect(await counts()).toEqual([27, 30]);
    expect(await WorkflowRun.countDocuments({ tenantId, key: /:7@2027-10-19$/, status: 'told' })).toBe(57);
    const titles = (await Notification.find({ tenantId, userId: org.user.id, type: 'mango.rule', createdAt: { $gte: since } }).lean()).map((x) => x.title).sort();
    expect(titles).toEqual(['Invoice due soon: 2 to look at', 'Invoice due soon: 25 to look at', 'Supplier bill due: 25 to look at', 'Supplier bill due: 5 to look at'].sort());
  }, 120_000);
});

// ================================================================ the rules screen and the claims
describe('the rules screen and the claims behind the reminders', () => {
  it('lists "Invoice due soon" and the same first-reminder setting on the three rules', async () => {
    const org = await newOrg('Due Screen');
    const rules = ok(await api.get(`${V}/rules`).set(org.auth)).rules;
    const first = { key: 'days', label: 'First reminder (days before the due date)', min: 0, max: 30, def: 7, value: 7 };
    for (const key of ['partner_bill_due', 'vendor_bill_due', 'invoice_due_soon']) expect(rules.find((r) => r.key === key).settings, key).toEqual([first]);
    const soon = rules.find((r) => r.key === 'invoice_due_soon');
    expect(soon).toMatchObject({ label: 'Invoice due soon', agent: 'finance', acts: null, trigger: 'check', on: false, mayDo: 'tell' });
    expect(soon.about).toMatch(/still unpaid and falls due soon gets a heads-up for the people who record payments and for the person who made it/);
    for (const key of ['partner_bill_due', 'vendor_bill_due']) expect(rules.find((r) => r.key === key).about, key).toMatch(/then 7, 3 and 1 days before, on the due date and every week while it is overdue/);
    const keys = rules.map((r) => r.key);
    expect(keys.indexOf('invoice_due_soon')).toBe(keys.indexOf('overdue_payment') - 1);
  }, 120_000);

  it('saves a first reminder of 0 to 30 days and refuses the rest', async () => {
    const org = await newOrg('Due Screen');
    const put = (key, days) => api.put(`${V}/rules/${key}`).set(org.auth).send({ settings: { days } });
    for (const key of ['partner_bill_due', 'vendor_bill_due', 'invoice_due_soon']) {
      for (const days of [0, 1, 10, 30]) {
        const r = await put(key, days);
        expect(r.status, `${key} ${days}`).toBe(200);
        expect(r.body.data.rules.find((x) => x.key === key).settings[0].value, `${key} ${days}`).toBe(days);
      }
      for (const days of [31, 45, -1, 2.5]) expect((await put(key, days)).status, `${key} ${days}`).toBe(422);
    }
  }, 120_000);

  it('keeps each claim longer than the longest step it has to hold', async () => {
    // A step is claimed once per bill: a claim that ran out before its step did would let the same reminder go out again. The longest
    // step is the first one of a rule set to 30 days, from 30 days before the due date to 8 days before it.
    const span = stepsFor(30)[0] - stepsFor(30)[1];
    expect(span).toBe(23);
    const ttl = async (model, field) => (await model.collection.indexes()).find((i) => Object.keys(i.key).length === 1 && i.key[field] === 1)?.expireAfterSeconds;
    expect(await ttl(JobOnce, 'at')).toBeGreaterThan((span + 1) * 86400); // the always-on reminder's claims (once in jobs/lease.js)
    expect(await ttl(WorkflowRun, 'createdAt')).toBeGreaterThan((span + 1) * 86400); // the rules' claims
  });
});

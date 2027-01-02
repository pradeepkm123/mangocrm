import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { BillingDoc, JobOnce, Notification, Task, Tenant, User } from '../src/models/index.js';
import * as mailer from '../src/utils/mailer.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { TradeTransfer } from '../src/modules/partners/model.js';
import { remindDues } from '../src/modules/partners/dues.js';
import { scanJob } from '../src/modules/rules/index.js';
import { ruleByKey } from '../src/modules/rules/catalog.js';
import { runRule } from '../src/modules/rules/engine.js';
import { WorkflowRule, WorkflowRun } from '../src/modules/rules/models.js';
import { onNotify } from '../src/services/notification.service.js';

useTestApp();

/**
 * Review of the reminders before a bill falls due (rule 4), with a clock that moves ONE HOUR at a time from 10 days before a due date
 * to 15 days after it, and a promise written out day by day, apart from the code, to compare with:
 *
 *   7, 3 and 1 day(s) before the due date, on the due date, then once a week while the bill stays unpaid (the first overdue notice the
 *   day after, then every Monday, as the week is the ISO week); a bill seen for the first time between two steps gets the step it is in
 *   (never the earlier ones); nothing once a bill has nothing left to pay, is cancelled, or its partner / login is switched off; a due
 *   date that is moved starts its own steps; nobody is told twice, however often (or by however many servers at once) the job runs.
 *
 * Made-up data only. Days are India-time days; a "stamp" is the India-time hour the job ran at ("2027-01-16 00:00").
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

// ---------------------------------------------------------------- the clock, in plain day arithmetic
const istAt = (ymd, hm = '00:00') => new Date(`${ymd}T${hm}:00+05:30`);
const stamp = (d) => `${new Date(+d + IST).toISOString().slice(0, 13).replace('T', ' ')}:00`;
const dayOf = (d) => new Date(+d + IST).toISOString().slice(0, 10);
const plus = (ymd, k) => new Date(Date.parse(`${ymd}T00:00:00Z`) + k * DAY).toISOString().slice(0, 10);
const between = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const isMonday = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay() === 1;
/** Every hour from the start of India day `from` to 23:00 of India day `to`. */
const hourly = (from, to) => {
  const out = [];
  for (let t = +istAt(from); t <= +istAt(to, '23:00'); t += HOUR) out.push(new Date(t));
  return out;
};
/** The ladder steps of a first reminder: the first value, then the usual 7, 3, 1 and 0 that are below it. */
const stepsOf = (first) => [first, ...[7, 3, 1, 0].filter((s) => s < first)];

/**
 * The promise for ONE bill, as the India-time hours at which it must be reminded.
 *  due    the India day it falls due        first   the rule's first reminder (7 for the always-on job)
 *  seen   the first hour the job could see it (it was made, or the walk began)
 *  until  the first hour it no longer counts (paid, credited, cancelled, moved), or null
 *  end    the last hour of the walk
 */
function promised({ due, first = 7, seen, until = null, end }) {
  const out = [];
  const lastDay = dayOf(end);
  const steps = stepsOf(first);
  const firstDay = dayOf(seen);
  const put = (day) => {
    const at = Math.max(+istAt(day), +seen);
    if (at > +end || (until && at >= +until)) return;
    out.push(stamp(new Date(at)));
  };
  for (const s of steps) if (plus(due, -s) >= firstDay) put(plus(due, -s));
  // Seen for the first time between two steps: the step it is in, once, at once.
  const left = between(firstDay, due);
  if (left >= 0 && left < first && !steps.includes(left)) put(firstDay);
  if (left < 0) put(firstDay);
  // Overdue: the day after the due date, then every Monday (the ISO week turns over).
  for (let d = plus(due, 1); d <= lastDay; d = plus(d, 1)) if ((d === plus(due, 1) || isMonday(d)) && d >= firstDay) put(d);
  return [...new Set(out)].sort();
}

// ---------------------------------------------------------------- the records
let seq = 0;
const pad = () => String((seq += 1)).padStart(3, '0');
const rupees = (p) => `₹${(p / 100).toLocaleString('en-IN')}`;
function invoice(tenantId, customerId, o = {}) {
  const total = o.total ?? 118000;
  return BillingDoc.create({
    tenantId, type: 'invoice', number: o.number || `REV/${pad()}`, seq, customerId, customerSnapshot: { name: o.who || 'A customer' },
    items: [{ name: 'Goods', qty: 1, unitPrice: total }], totals: { grandTotal: total },
    status: o.status || 'Unpaid', amountPaid: o.paid || 0, amountCredited: o.credited || 0, dueDate: o.due, createdBy: o.by, branchId: o.branchId || null,
  });
}
function sale(tenantId, o) {
  const total = o.total ?? 590000;
  return TradeTransfer.create({
    tenantId, key: `rev-${pad()}`, number: o.number || `SALE/${pad()}`, sellerId: o.seller.id, buyerId: o.buyer.id,
    lines: [{ productId: new mongoose.Types.ObjectId(), name: 'Camera', qty: 1, rate: total }], totals: { grandTotal: total },
    dueDate: o.due, paid: o.paid || 0, credited: o.credited || 0, state: o.state || 'received',
  });
}

/** A company with a distributor and dealers, each with portal logins; returns what the walks need. */
async function network(name, { dealers = 3 } = {}) {
  const org = await newOrg(name);
  await setOrgPlan(org, 'enterprise');
  const tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
  const p = {};
  let phone = 0;
  const add = async (key, kind, label, { logins = 1 } = {}) => {
    const customer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: label, phone: `984008${String(1000 + (phone += 1))}`, company: label }), 201);
    const partner = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: customer.id, kind }), 201);
    const emails = [];
    const one = async (who) => {
      const email = mail(key);
      emails.push(email);
      const added = ok(await api.post(`${V}/partners/network/${partner.id}/logins`).set(org.auth).send({ name: who, email }), 201);
      ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(added.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
      return added.login.id;
    };
    const ids = [];
    for (let i = 0; i < logins; i++) ids.push(await one(`${label} person ${i + 1}`));
    p[key] = { id: partner.id, customerId: customer.id, name: label, logins: ids, emails, addLogin: one };
  };
  await add('D', 'distributor', 'Distributor A');
  await add('R', 'dealer', 'Dealer One', { logins: 2 });
  for (let i = 2; i <= dealers; i++) await add(`R${i}`, 'dealer', `Dealer ${['Zero', 'One', 'Two', 'Three', 'Four'][i]}`);
  const tenantName = (await Tenant.findById(tenantId).select('name').lean()).name;
  return { org, tenantId, p, tenantName };
}

/** The new notices (by id order) of some types since this collector was last asked. */
function noticesOf(tenantId, types) {
  let last = new mongoose.Types.ObjectId();
  return async () => {
    const rows = await Notification.find({ tenantId, type: { $in: types }, _id: { $gt: last } }).sort({ _id: 1 }).lean();
    if (rows.length) last = rows.at(-1)._id;
    return rows;
  };
}
/** The new runs of a rule since this collector was last asked. */
function runsOf(tenantId, rule) {
  let last = new mongoose.Types.ObjectId();
  return async () => {
    const rows = await WorkflowRun.find({ tenantId, rule, _id: { $gt: last } }).sort({ _id: 1 }).lean();
    if (rows.length) last = rows.at(-1)._id;
    return rows;
  };
}

/** The words a buyer reads at `day` for a bill due on `due`: the lead of the title and the sentence about the date. */
function words(due, day) {
  const left = between(day, due);
  const date = new Date(`${due}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (left < 0) return { lead: 'Overdue', when: `was due on ${date}, ${-left} day${left === -1 ? '' : 's'} ago`, pay: '' };
  const pay = ' Please pay it on or before that day.';
  if (left === 0) return { lead: 'Due today', when: `falls due today (${date})`, pay };
  if (left === 1) return { lead: 'Due tomorrow', when: `falls due tomorrow (${date})`, pay };
  return { lead: 'Due soon', when: `falls due in ${left} days (${date})`, pay };
}

/** Nothing may leave the app but notices. */
const outboundSpies = () => ({
  http: vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('nothing is sent outside the app')),
  mail: vi.spyOn(mailer, 'sendMail').mockResolvedValue({ delivered: true }),
});

// A Saturday: the first overdue notice (Sunday) and the next (Monday, the week turns over) show how "every week" is counted.
const DUE = '2027-01-23';
const FROM = plus(DUE, -10);
const TO = plus(DUE, 15);

// ================================================================ the job that is always on, hour by hour
describe('the always-on reminder (partners/dues.js), one hour at a time', () => {
  let net;
  beforeAll(async () => { net = await network('Hourly Always'); }, 300_000);

  it('reminds each bill at exactly the promised hours, each once however often the job runs, and stops when the bill is settled', async () => {
    const { org, tenantId, p } = net;
    const { D, R, R2, R3 } = p;
    const [r1, r2] = R.logins;
    const out = outboundSpies();
    const eod = istAt(DUE, '23:59');
    const typed = new Date(`${DUE}T00:00:00Z`); // a date typed into a form: midnight UTC, 05:30 in India
    const bills = {};
    const track = (name, doc, o) => { bills[name] = { doc, number: doc.number, seen: istAt(FROM), ...o }; };
    track('a', await invoice(tenantId, R.customerId, { due: typed }), { to: [r1, r2], due: DUE });
    track('b', await invoice(tenantId, D.customerId, { due: eod, total: 236000 }), { to: D.logins, due: DUE });
    track('c', await sale(tenantId, { seller: D, buyer: R, due: eod }), { to: [r1, r2], due: DUE });
    track('d', await invoice(tenantId, R.customerId, { due: eod, total: 100000 }), { to: [r1, r2], due: DUE }); // part-paid on 21 Jan
    track('e', await invoice(tenantId, R2.customerId, { due: eod }), { to: R2.logins, due: DUE }); // paid on 18 Jan
    track('f', await invoice(tenantId, R2.customerId, { due: eod }), { to: R2.logins, due: DUE }); // credited on 25 Jan
    track('g', await invoice(tenantId, R3.customerId, { due: eod }), { to: R3.logins, due: DUE }); // cancelled on 22 Jan
    track('h', await invoice(tenantId, R3.customerId, { due: istAt('2027-01-20', '23:59') }), { to: R3.logins, due: '2027-01-20' }); // moved to 27 Jan on 15 Jan
    track('i', await invoice(tenantId, R.customerId, { due: typed, total: 59000 }), { to: [r1, r2], due: DUE }); // the same day as a
    // Bills nobody may be reminded about.
    await invoice(tenantId, R.customerId, { due: eod, status: 'Paid', paid: 118000 });
    await invoice(tenantId, R.customerId, { due: eod, credited: 118000 });
    await invoice(tenantId, R.customerId, { due: eod, status: 'Cancelled' });
    await invoice(tenantId, R.customerId, { due: null });
    await sale(tenantId, { seller: D, buyer: R, due: eod, paid: 590000 });
    await sale(tenantId, { seller: D, buyer: R, due: eod, state: 'cancelled' });

    const at = (ymd, hm) => stamp(istAt(ymd, hm));
    const events = {
      [at('2027-01-21', '12:00')]: async () => {
        await BillingDoc.updateOne({ tenantId, _id: bills.d.doc._id }, { $set: { status: 'Partially Paid', amountPaid: 40000 } });
        const k = await invoice(tenantId, R.customerId, { due: eod, total: 77000 }); // a bill made on the way, 2 days before its date
        bills.k = { doc: k, number: k.number, seen: istAt('2027-01-21', '12:00'), to: [r1, r2], due: DUE };
      },
      [at('2027-01-18', '12:00')]: async () => {
        await BillingDoc.updateOne({ tenantId, _id: bills.e.doc._id }, { $set: { status: 'Paid', amountPaid: 118000 } });
        bills.e.until = istAt('2027-01-18', '12:00');
      },
      [at('2027-01-25', '12:00')]: async () => {
        await BillingDoc.updateOne({ tenantId, _id: bills.f.doc._id }, { $set: { amountCredited: 118000 } });
        bills.f.until = istAt('2027-01-25', '12:00');
      },
      [at('2027-01-22', '12:00')]: async () => {
        await BillingDoc.updateOne({ tenantId, _id: bills.g.doc._id }, { $set: { status: 'Cancelled' } });
        bills.g.until = istAt('2027-01-22', '12:00');
      },
      [at('2027-01-15', '12:00')]: async () => {
        await BillingDoc.updateOne({ tenantId, _id: bills.h.doc._id }, { $set: { dueDate: istAt('2027-01-27', '23:59') } });
        bills.h.until = istAt('2027-01-15', '12:00');
      },
      [at('2027-01-26', '12:00')]: async () => {
        await User.updateOne({ tenantId, _id: r2 }, { $set: { status: 'disabled' } }).setOptions({ withPartners: true });
      },
    };
    const collect = noticesOf(tenantId, ['portal.payment_due']);
    const got = []; // { to, number, at, title, body }
    for (const now of hourly(FROM, TO)) {
      await events[stamp(now)]?.();
      // Three runs at once, as if three servers tried it at the same moment, then two more on their own.
      await Promise.all([remindDues({ tenantId, now }), remindDues({ tenantId, now }), remindDues({ tenantId, now })]);
      await remindDues({ tenantId, now });
      await remindDues({ tenantId, now });
      for (const x of await collect()) got.push({ to: String(x.userId), number: x.title.split(' on ').at(-1), at: stamp(now), title: x.title, body: x.body });
    }

    // The promise for every bill and login.
    const end = istAt(TO, '23:00');
    const wantOf = (name) => {
      const b = bills[name];
      let want = promised({ due: b.due, seen: b.seen, until: b.until ?? null, end });
      if (name === 'h') want = [...want, ...promised({ due: '2027-01-27', seen: b.until, end })].sort(); // the new date has its own steps from the hour it was moved
      return want;
    };
    for (const [name, b] of Object.entries(bills)) {
      for (const login of b.to) {
        const mine = got.filter((g) => g.to === String(login) && g.number === b.number).map((g) => g.at).sort();
        let want = wantOf(name);
        // The second login of dealer one is switched off at noon on 26 Jan: told before, not after.
        if (String(login) === String(r2)) want = want.filter((s) => s < at('2027-01-26', '12:00'));
        expect(mine, `bill ${name} → login ${login === r2 ? 'that left' : login}`).toEqual(want);
      }
    }
    // Nobody but the buyers: no staff, no other partner.
    const only = (name, logins) => expect(got.filter((g) => g.number === bills[name].number).every((g) => logins.map(String).includes(g.to)), name).toBe(true);
    only('b', D.logins);
    for (const k of ['a', 'c', 'd', 'i', 'k']) only(k, [r1, r2]);
    expect(got.length).toBeGreaterThan(60);
    // Two bills due the same day are two notices (a, c, d and i all reach dealer one at the 7-day step), not one.
    const sameDay = got.filter((g) => g.to === String(r1) && g.at === at('2027-01-16', '00:00'));
    expect(sameDay.map((g) => g.number).sort()).toEqual([bills.a.number, bills.c.number, bills.d.number, bills.i.number].sort());

    // The words are true at every step: the bill, the money, the date, the days.
    const real = got.filter((g) => g.to === String(r1));
    for (const g of real.filter((x) => x.number === bills.a.number)) {
      const w = words(DUE, g.at.slice(0, 10));
      expect(g.title, g.at).toBe(`${w.lead}: ${rupees(118000)} on ${bills.a.number}`);
      expect(g.body, g.at).toBe(`Your bill ${bills.a.number} from the company ${w.when}.${w.pay}`);
    }
    for (const g of real.filter((x) => x.number === bills.c.number)) {
      const w = words(DUE, g.at.slice(0, 10));
      expect(g.title, g.at).toBe(`${w.lead} to ${D.name}: ${rupees(590000)} on ${bills.c.number}`);
      expect(g.body, g.at).toBe(`Your bill ${bills.c.number} from ${D.name} ${w.when}.${w.pay}`);
    }
    // The part payment of 21 Jan 12:00 shows in the balance of the notices after it, and only after it.
    for (const g of real.filter((x) => x.number === bills.d.number)) {
      expect(g.title, g.at).toContain(g.at < at('2027-01-21', '12:00') ? rupees(100000) : rupees(60000));
    }
    // The moved bill: its 7-day notice for the old date (13 Jan), then the new date's own steps.
    const moved = got.filter((x) => x.to === String(R3.logins[0]) && x.number === bills.h.number);
    expect(moved[0].body).toContain('falls due in 7 days (20 Jan 2027)');
    expect(moved[1].body).toContain('falls due in 7 days (27 Jan 2027)');
    // No staff member is named in any text, and nothing left the app.
    for (const g of got) expect(`${g.title} ${g.body}`).not.toContain(org.user.name);
    expect(out.http).not.toHaveBeenCalled();
    expect(out.mail).not.toHaveBeenCalled();
  }, 900_000);

  it('keeps a long overdue bill to one notice a week for 200 days, even as its old claims run out', async () => {
    const { tenantId, p } = net;
    const due = '2026-06-12';
    const b = await invoice(tenantId, p.R3.customerId, { due: istAt(due, '23:59') });
    const collect = noticesOf(tenantId, ['portal.payment_due']);
    const made = new Map(); // claim key → the day it was made
    const days = [];
    for (let d = plus(due, -8); d <= plus(due, 200); d = plus(d, 1)) {
      await remindDues({ tenantId, now: istAt(d, '12:00') });
      for (const x of await collect()) if (x.title.endsWith(` on ${b.number}`)) days.push(d);
      // The claims live 120 days: drop the ones that old, as the database's own clean-up would.
      for (const c of await JobOnce.find({ key: new RegExp(`^due:${tenantId}:${b._id}:`) }).lean()) {
        if (!made.has(c.key)) made.set(c.key, d);
        if (between(made.get(c.key), d) > 120) await JobOnce.deleteOne({ key: c.key });
      }
    }
    const weekly = [];
    for (let d = plus(due, 1); d <= plus(due, 200); d = plus(d, 1)) if (d === plus(due, 1) || isMonday(d)) weekly.push(d);
    expect(days).toEqual([plus(due, -7), plus(due, -3), plus(due, -1), due, ...weekly]);
  }, 300_000);
});

// ================================================================ the rule "Partner bill due", hour by hour
describe('the rule "Partner bill due" (rules/catalog.js), one hour at a time', () => {
  for (const first of [7, 10, 3, 0, 30]) {
    it(`first reminder ${first}: each step once, to the buyer's logins (and the seller's for a distributor's sale), never twice, nobody on staff`, async () => {
      const net = await network(`Hourly Rule ${first}`, { dealers: 2 });
      const { org, tenantId, p } = net;
      const { D, R, R2 } = p;
      ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ on: true, settings: { days: first } }));
      const eod = istAt(DUE, '23:59');
      const a = await invoice(tenantId, R.customerId, { due: new Date(`${DUE}T00:00:00Z`) });
      const b = await invoice(tenantId, D.customerId, { due: eod, total: 236000 });
      const c = await sale(tenantId, { seller: D, buyer: R, due: eod });
      const e = await invoice(tenantId, R2.customerId, { due: eod }); // paid on the way
      await invoice(tenantId, R.customerId, { due: eod, credited: 118000 });
      await sale(tenantId, { seller: D, buyer: R, due: eod, state: 'cancelled' });

      const walkFrom = first === 30 ? plus(DUE, -33) : FROM;
      const runs = runsOf(tenantId, 'partner_bill_due');
      const notices = noticesOf(tenantId, ['portal.rule', 'portal.payment_due']);
      const told = [];
      const rows = [];
      const perRun = new Map();
      const out = outboundSpies();
      const paidAt = istAt('2027-01-19', '12:00');
      for (const now of hourly(walkFrom, TO)) {
        if (stamp(now) === stamp(paidAt)) await BillingDoc.updateOne({ tenantId, _id: e._id }, { $set: { status: 'Paid', amountPaid: 118000 } });
        // Two servers at once, then the same moment again.
        await Promise.all([scanJob.run({ tenantId, now }), scanJob.run({ tenantId, now })]);
        await scanJob.run({ tenantId, now });
        for (const r of await runs()) told.push({ key: r.key, at: stamp(now), who: (r.notified || []).map(String).sort() });
        for (const x of await notices()) {
          rows.push({ to: String(x.userId), type: x.type, at: stamp(now) });
          const k = `${stamp(now)}|${x.userId}`;
          perRun.set(k, (perRun.get(k) || 0) + 1);
        }
      }
      const end = istAt(TO, '23:00');
      const ofBill = (doc, prefix) => told.filter((t) => t.key.startsWith(`${prefix}:${doc._id}:`));
      const seen = istAt(walkFrom);
      const want = (until = null) => promised({ due: DUE, first, seen, end, until });
      expect(ofBill(a, 'partner_bill').map((t) => t.at), 'a').toEqual(want());
      expect(ofBill(b, 'partner_bill').map((t) => t.at), 'b').toEqual(want());
      expect(ofBill(c, 'partner_sale').map((t) => t.at), 'c').toEqual(want());
      expect(ofBill(e, 'partner_bill').map((t) => t.at), 'e').toEqual(want(paidAt));
      // Whom each was told: the dealer's logins (two), the distributor's for its own bill; both sides for the sale.
      for (const t of ofBill(a, 'partner_bill')) expect(t.who, `a ${t.at}`).toEqual([...R.logins].map(String).sort());
      for (const t of ofBill(b, 'partner_bill')) expect(t.who, `b ${t.at}`).toEqual([...D.logins].map(String).sort());
      for (const t of ofBill(c, 'partner_sale')) expect(t.who, `c ${t.at}`).toEqual([...R.logins, ...D.logins].map(String).sort());
      // The first value of the rule is the first step told (from 30 days, then 7, 3, 1 and the day).
      const keys = ofBill(a, 'partner_bill').map((t) => t.key.split(':').slice(2).join(':'));
      expect(keys.slice(0, stepsOf(first).length)).toEqual(stepsOf(first).map((s) => `${s}@${DUE}`));
      // Nobody but those logins was told, and a login never got two notices in one run.
      const allowed = new Set([...R.logins, ...D.logins, ...R2.logins].map(String));
      expect(rows.length).toBeGreaterThan(10);
      expect(rows.every((r) => allowed.has(r.to) && r.type === 'portal.rule')).toBe(true);
      expect(Math.max(0, ...perRun.values())).toBe(1);
      expect(out.http).not.toHaveBeenCalled();
      expect(out.mail).not.toHaveBeenCalled();
      // The always-on job stands aside while the rule is on.
      expect(await remindDues({ tenantId, now: end })).toEqual({ told: 0, rule: true });
    }, 900_000);
  }
});

// ================================================================ the staff rules, hour by hour
describe('the staff rules "Invoice due soon" and "Supplier bill due", one hour at a time', () => {
  it('tells the right people at exactly the promised hours, once each, with no to-do, and nobody who may not see the bill', async () => {
    const org = await newOrg('Hourly Staff');
    await setOrgPlan(org, 'enterprise');
    const tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    const fin = await addMember(org, 'finance');
    const maker = await addMember(org, 'sales_executive');
    const other = await addMember(org, 'sales_executive');
    const tech = await addMember(org, 'technician');
    const who = { [org.user.id]: 'admin', [fin.id]: 'fin', [maker.id]: 'maker', [other.id]: 'other', [tech.id]: 'tech' };
    const customer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Walk-in Traders', phone: '9840085001', company: 'Walk-in Traders' }), 201);
    ok(await api.put(`${V}/rules/invoice_due_soon`).set(org.auth).send({ on: true }));
    ok(await api.put(`${V}/rules/vendor_bill_due`).set(org.auth).send({ on: true }));
    const { ApprovalRequest } = await import('../src/modules/assist/models.js');
    const before = { tasks: await Task.countDocuments({ tenantId }), approvals: await ApprovalRequest.countDocuments({ tenantId }) };
    const eod = istAt(DUE, '23:59');

    const i1 = await invoice(tenantId, customer.id, { due: eod, by: maker.id, who: 'Walk-in Traders' }); // made by sales staff
    const i2 = await invoice(tenantId, customer.id, { due: eod, by: fin.id, who: 'Walk-in Traders', total: 236000 }); // made by finance
    const i3 = await invoice(tenantId, customer.id, { due: eod, by: maker.id, who: 'Walk-in Traders', total: 50000 }); // paid on the way
    const mkBill = (o) => Purchase.create({
      tenantId, number: `PUR/${pad()}`, seq, vendorId: new mongoose.Types.ObjectId(), vendorSnapshot: { name: 'Acme Supplies' },
      items: [{ name: 'Goods', qty: 1, unitPrice: 236000 }], totals: { grandTotal: 236000 }, status: 'Unpaid', amountPaid: 0, ...o,
    });
    const b1 = await mkBill({ dueDate: eod });
    const b2 = await mkBill({ dueDate: eod, status: 'Partially Paid', amountPaid: 100000 });
    await mkBill({ dueDate: eod, status: 'Paid', amountPaid: 236000 });
    const paidAt = istAt('2027-01-19', '12:00');

    const invRuns = runsOf(tenantId, 'invoice_due_soon');
    const venRuns = runsOf(tenantId, 'vendor_bill_due');
    const inv = [];
    const ven = [];
    const seen = istAt(FROM);
    const end = istAt(TO, '23:00');
    for (const now of hourly(FROM, TO)) {
      if (stamp(now) === stamp(paidAt)) await BillingDoc.updateOne({ tenantId, _id: i3._id }, { $set: { status: 'Paid', amountPaid: 50000 } });
      await Promise.all([scanJob.run({ tenantId, now }), scanJob.run({ tenantId, now })]);
      await scanJob.run({ tenantId, now });
      for (const r of await invRuns()) inv.push({ key: r.key, at: stamp(now), who: (r.notified || []).map((x) => who[String(x)] || `?${x}`).sort(), title: r.title, reason: r.reason });
      for (const r of await venRuns()) ven.push({ key: r.key, at: stamp(now), who: (r.notified || []).map((x) => who[String(x)] || `?${x}`).sort(), title: r.title, reason: r.reason });
    }
    const of = (list, prefix, doc) => list.filter((t) => t.key.startsWith(`${prefix}:${doc._id}:`));
    const beforeDue = (stamps) => stamps.filter((s) => s.slice(0, 10) <= DUE); // an invoice is only reminded until its due date: "Overdue payment" takes over
    // Invoice due soon: the steps only, never after the due date.
    expect(of(inv, 'invoice_due', i1).map((t) => t.at)).toEqual(beforeDue(promised({ due: DUE, seen, end })));
    expect(of(inv, 'invoice_due', i2).map((t) => t.at)).toEqual(beforeDue(promised({ due: DUE, seen, end })));
    expect(of(inv, 'invoice_due', i3).map((t) => t.at)).toEqual(beforeDue(promised({ due: DUE, seen, end, until: paidAt })));
    // ... to the people who record payments (finance, the Super Admin) and the person who made it: not another salesperson, not a technician.
    for (const t of of(inv, 'invoice_due', i1)) expect(t.who, t.at).toEqual(['admin', 'fin', 'maker']);
    for (const t of of(inv, 'invoice_due', i2)) expect(t.who, t.at).toEqual(['admin', 'fin']);
    // Supplier bill due: the steps and then every week overdue, to the people who pay vendors.
    expect(of(ven, 'vendor_bill', b1).map((t) => t.at)).toEqual(promised({ due: DUE, seen, end }));
    expect(of(ven, 'vendor_bill', b2).map((t) => t.at)).toEqual(promised({ due: DUE, seen, end }));
    for (const t of ven) expect(t.who, t.key).toEqual(['admin', 'fin']);
    // The words: the balance of a part-paid bill, the days, the date; never a person's name.
    for (const t of of(ven, 'vendor_bill', b2)) {
      const w = words(DUE, t.at.slice(0, 10));
      expect(t.title, t.at).toBe(w.lead === 'Overdue' ? `Overdue to Acme Supplies: ${rupees(136000)} on ${b2.number}` : `${w.lead}: ${rupees(136000)} to Acme Supplies (${b2.number})`);
      expect(t.reason, t.at).toContain(w.when.replace(' 2027', '').replace('on 23 Jan', 'on 23 Jan'));
    }
    for (const t of of(inv, 'invoice_due_soon', i1).concat(of(inv, 'invoice_due', i1))) {
      const w = words(DUE, t.at.slice(0, 10));
      expect(t.title, t.at).toBe(`${w.lead}: ${rupees(118000)} from Walk-in Traders (${i1.number})`);
    }
    // It only tells: no to-do, no proposal.
    expect(await Task.countDocuments({ tenantId })).toBe(before.tasks);
    expect(await ApprovalRequest.countDocuments({ tenantId })).toBe(before.approvals);
    // Nobody outside the three who may see these bills got a notice (the technician and the other salesperson got none).
    const rows = await Notification.find({ tenantId, type: 'mango.rule' }).lean();
    expect(rows.every((r) => [org.user.id, fin.id, maker.id].includes(String(r.userId)))).toBe(true);
  }, 900_000);
});

// ================================================================ a rule that cannot run does not silence the partners
describe('"Partner bill due" switched on but unable to run (Mango paused, its agent off, its owner not allowed)', () => {
  const NOW = istAt('2027-03-10', '12:00');
  const DUE_SOON = istAt('2027-03-12', '23:59'); // in 2 days

  it('leaves the reminder to the always-on job while it cannot, and stands aside again when it can', async () => {
    const net = await network('Rule Cannot Run', { dealers: 2 });
    const { org, tenantId, p } = net;
    const { R } = p;
    // The rule is switched on by someone who manages settings and sees billing (a role of their own, so it can be changed after).
    const made = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Rules desk', scope: 'all', permissions: ['dashboard.view', 'settings.manage', 'billing.view'] }), 201);
    const roleKey = ok(await api.get(`${V}/roles`).set(org.auth)).roles.find((r) => r.name === 'Rules desk').key;
    const desk = await addMember(org, roleKey);
    ok(await api.put(`${V}/rules/partner_bill_due`).set(desk.auth).send({ on: true }));
    const bills = [];
    const fresh = async (n) => {
      const b = await invoice(tenantId, R.customerId, { due: DUE_SOON, total: 10000 * (n + 1) });
      bills.push(b);
      return b;
    };
    const told = async (b) => Notification.countDocuments({ tenantId, type: 'portal.payment_due', title: new RegExp(` on ${b.number}$`) });

    // 1. Everything in order: the rule has it, the job stands aside.
    const b0 = await fresh(0);
    expect(await remindDues({ tenantId, now: NOW })).toEqual({ told: 0, rule: true });
    expect(await told(b0)).toBe(0);

    // 2. Mango paused: the rule does nothing, so the job must remind.
    ok(await api.put(`${V}/assist/mango/settings`).set(org.auth).send({ paused: true }));
    const b1 = await fresh(1);
    expect((await remindDues({ tenantId, now: NOW })).told, 'paused').toBeGreaterThan(0);
    expect(await told(b1)).toBe(R.logins.length);
    expect(await remindDues({ tenantId, now: NOW }), 'once').toEqual({ told: 0 });
    ok(await api.put(`${V}/assist/mango/settings`).set(org.auth).send({ paused: false }));
    expect(await remindDues({ tenantId, now: NOW })).toEqual({ told: 0, rule: true });

    // 3. The finance agent set to level 0: the same.
    ok(await api.put(`${V}/assist/mango/settings`).set(org.auth).send({ agents: { finance: 0 } }));
    const b2 = await fresh(2);
    expect((await remindDues({ tenantId, now: NOW })).told, 'agent off').toBeGreaterThan(0);
    expect(await told(b2)).toBe(R.logins.length);
    ok(await api.put(`${V}/assist/mango/settings`).set(org.auth).send({ agents: { finance: null } }));
    expect(await remindDues({ tenantId, now: NOW })).toEqual({ told: 0, rule: true });

    // 4. The person who switched it on can no longer see billing: the rule stops, the job reminds.
    const role = ok(await api.get(`${V}/roles`).set(org.auth)).roles.find((r) => r.name === 'Rules desk');
    ok(await api.put(`${V}/roles/${role.id}`).set(org.auth).send({ name: 'Rules desk', scope: 'all', permissions: ['dashboard.view', 'settings.manage'] }));
    const b3 = await fresh(3);
    expect((await remindDues({ tenantId, now: NOW })).told, 'owner not allowed').toBeGreaterThan(0);
    expect(await told(b3)).toBe(R.logins.length);
    // ... and the rule, for its part, says so on its own screen (one stopped run a day) and tells nobody.
    await scanJob.run({ tenantId, now: NOW });
    const stopped = await WorkflowRun.find({ tenantId, rule: 'partner_bill_due', status: 'failed' }).lean();
    expect(stopped.map((r) => r.title)).toEqual(['Partner bill due: stopped']);
    expect(await Notification.countDocuments({ tenantId, type: 'portal.rule' })).toBe(0);
    expect(made).toBeTruthy();
  }, 300_000);
});

// ================================================================ more than 500 overdue bills must not hide the bills coming due
describe('a long list of overdue bills does not hide a bill that falls due soon', () => {
  const NOW = istAt('2027-03-10', '12:00');
  const manyOverdue = (tenantId, customerId, k) => BillingDoc.insertMany(Array.from({ length: k }, (_, i) => ({
    tenantId, type: 'invoice', number: `OLD/${pad()}`, seq, customerId, customerSnapshot: { name: 'An old customer' },
    items: [{ name: 'Goods', qty: 1, unitPrice: 5000 }], totals: { grandTotal: 5000 }, status: 'Unpaid', dueDate: new Date(+istAt('2025-01-01') + i * DAY),
  })));

  it('always-on job: a dealer with a bill due in 2 days is told although 520 older bills are overdue', async () => {
    const net = await network('Many Overdue Always', { dealers: 2 });
    const { org, tenantId, p } = net;
    const quiet = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer No Login', phone: '9840085777', company: 'Dealer No Login' }), 201);
    ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: quiet.id, kind: 'dealer' }), 201);
    await manyOverdue(tenantId, quiet.id, 520);
    const soon = await invoice(tenantId, p.R.customerId, { due: istAt('2027-03-12', '23:59') });
    await remindDues({ tenantId, now: NOW });
    const got = await Notification.find({ tenantId, type: 'portal.payment_due', title: new RegExp(` on ${soon.number}$`) }).lean();
    expect(got.map((x) => String(x.userId)).sort()).toEqual(p.R.logins.map(String).sort());
    expect(got[0].body).toContain('falls due in 2 days');
  }, 300_000);

  it('rule "Partner bill due": the bill due soon is reached in the first run, ahead of the overdue ones', async () => {
    const net = await network('Many Overdue Rule', { dealers: 2 });
    const { org, tenantId, p } = net;
    ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ on: true }));
    const quiet = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer No Login', phone: '9840085778', company: 'Dealer No Login' }), 201);
    ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: quiet.id, kind: 'dealer' }), 201);
    await manyOverdue(tenantId, quiet.id, 520);
    const soon = await invoice(tenantId, p.R.customerId, { due: istAt('2027-03-12', '23:59') });
    await scanJob.run({ tenantId, now: NOW });
    const run = await WorkflowRun.findOne({ tenantId, rule: 'partner_bill_due', key: new RegExp(`^partner_bill:${soon._id}:`) }).lean();
    expect(run?.status).toBe('told');
    expect((run?.notified || []).map(String).sort()).toEqual(p.R.logins.map(String).sort());
  }, 300_000);

  it('rules reach the bill due tomorrow in the first run even when more than 25 older bills are overdue (a run reminds 25 at most)', async () => {
    const net = await network('Thirty Overdue', { dealers: 2 });
    const { org, tenantId, p } = net;
    ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ on: true }));
    ok(await api.put(`${V}/rules/vendor_bill_due`).set(org.auth).send({ on: true }));
    const quiet = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer No Login', phone: '9840085779', company: 'Dealer No Login' }), 201);
    ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: quiet.id, kind: 'dealer' }), 201);
    await manyOverdue(tenantId, quiet.id, 30);
    const mk = (due) => ({
      tenantId, number: `PUR/${pad()}`, seq, vendorId: new mongoose.Types.ObjectId(), vendorSnapshot: { name: 'Acme Supplies' },
      items: [{ name: 'Goods', qty: 1, unitPrice: 5000 }], totals: { grandTotal: 5000 }, status: 'Unpaid', amountPaid: 0, dueDate: due,
    });
    await Purchase.insertMany(Array.from({ length: 30 }, (_, i) => mk(new Date(+istAt('2025-01-01') + i * DAY))));
    const tomorrow = await invoice(tenantId, p.R.customerId, { due: istAt('2027-03-11', '23:59') });
    const [billTomorrow] = await Purchase.insertMany([mk(istAt('2027-03-11', '23:59'))]);
    await scanJob.run({ tenantId, now: NOW });
    const a = await WorkflowRun.findOne({ tenantId, rule: 'partner_bill_due', key: new RegExp(`^partner_bill:${tomorrow._id}:`) }).lean();
    const b = await WorkflowRun.findOne({ tenantId, rule: 'vendor_bill_due', key: new RegExp(`^vendor_bill:${billTomorrow._id}:`) }).lean();
    expect(a?.status, 'partner bill').toBe('told');
    expect(b?.status, 'supplier bill').toBe('told');
  }, 300_000);

  it('rule "Supplier bill due": the bill due soon is reached in the first run, ahead of 520 overdue ones', async () => {
    const org = await newOrg('Many Overdue Vendor');
    await setOrgPlan(org, 'enterprise');
    const tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    ok(await api.put(`${V}/rules/vendor_bill_due`).set(org.auth).send({ on: true }));
    const mk = (i, due, extra = {}) => ({
      tenantId, number: `PUR/${pad()}`, seq, vendorId: new mongoose.Types.ObjectId(), vendorSnapshot: { name: 'Acme Supplies' },
      items: [{ name: 'Goods', qty: 1, unitPrice: 5000 }], totals: { grandTotal: 5000 }, status: 'Unpaid', amountPaid: 0, dueDate: due, ...extra,
    });
    await Purchase.insertMany(Array.from({ length: 520 }, (_, i) => mk(i, new Date(+istAt('2025-01-01') + i * DAY))));
    const [soon] = await Purchase.insertMany([mk(0, istAt('2027-03-12', '23:59'))]);
    await scanJob.run({ tenantId, now: NOW });
    const run = await WorkflowRun.findOne({ tenantId, rule: 'vendor_bill_due', key: new RegExp(`^vendor_bill:${soon._id}:`) }).lean();
    expect(run?.status).toBe('told');
  }, 300_000);
});

// ================================================================ only the logins whose role may see money
describe('a partner\'s own people: only those whose role may see money are told', () => {
  it('tells the dealer\'s business administrator and its accountant, not its sales employee, by the job and by the rule; never another partner', async () => {
    const net = await network('Partner Roles', { dealers: 2 });
    const { org, tenantId, p } = net;
    const { R, R2 } = p;
    const token = (await api.post(`${V}/auth/login`).send({ email: R.emails[0], password: 'Passw0rd!' })).body.data.accessToken;
    const auth = { Authorization: `Bearer ${token}` };
    const teamRoles = ok(await api.get(`${V}/portal/team`).set(auth)).roles;
    const roleId = (key) => teamRoles.find((r) => r.key === key)?.id;
    const newcomer = async (key, who) => {
      const email = mail(key);
      const added = ok(await api.post(`${V}/portal/team`).set(auth).send({ name: who, email, roleId: roleId(key) }), 201);
      ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(added.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
      return added.login.id;
    };
    const accountant = await newcomer('accountant', 'Dealer accountant');
    const salesman = await newcomer('sales', 'Dealer sales employee');
    const allow = new Set([R.logins[0], R.logins[1], accountant].map(String)); // the two administrators of dealer one, and its accountant
    const NOW = istAt('2027-03-10', '12:00');
    const soon = istAt('2027-03-12', '23:59');
    const toldFor = async (doc) => (await Notification.find({ tenantId, title: new RegExp(` on ${doc.number}$`) }).lean()).map((x) => String(x.userId)).sort();

    // The job that is always on.
    const a = await invoice(tenantId, R.customerId, { due: soon });
    await invoice(tenantId, R2.customerId, { due: soon });
    await remindDues({ tenantId, now: NOW });
    expect(new Set(await toldFor(a))).toEqual(allow);
    expect(await toldFor(a)).not.toContain(String(salesman));
    // Another partner's login is never told about this bill.
    expect(R2.logins.some((l) => allow.has(String(l)))).toBe(false);

    // The rule.
    ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ on: true }));
    const b = await invoice(tenantId, R.customerId, { due: soon, total: 222000 });
    await scanJob.run({ tenantId, now: NOW });
    const run = await WorkflowRun.findOne({ tenantId, rule: 'partner_bill_due', key: new RegExp(`^partner_bill:${b._id}:`) }).lean();
    expect(new Set((run?.notified || []).map(String))).toEqual(allow);
    const rows = await Notification.find({ tenantId, type: 'portal.rule' }).lean();
    expect(rows.every((x) => allow.has(String(x.userId)) || R2.logins.map(String).includes(String(x.userId)))).toBe(true);
    expect(rows.some((x) => String(x.userId) === String(salesman))).toBe(false);
  }, 300_000);
});

// ================================================================ the way it arrives: the bell row, and the hooks web push and phones hang on
describe('how a reminder arrives: a bell row per login told, and the delivery hooks (web push, phones) for exactly those', () => {
  it('hands each notice to the push hooks once, for the logins the guard let through, with the portal link; a refused login gets neither', async () => {
    const net = await network('Arrival', { dealers: 2 });
    const { org, tenantId, p } = net;
    const { R, R2 } = p;
    const heard = [];
    onNotify((n) => { if (String(n.tenantId) === String(tenantId)) heard.push({ to: String(n.userId), type: n.type, link: n.link, title: n.title }); });
    // A login of dealer one that may not see money (a sales employee) is refused by the guard: no row, no push.
    const token = (await api.post(`${V}/auth/login`).send({ email: R.emails[0], password: 'Passw0rd!' })).body.data.accessToken;
    const auth = { Authorization: `Bearer ${token}` };
    const roles = ok(await api.get(`${V}/portal/team`).set(auth)).roles;
    const email = mail('sales');
    const added = ok(await api.post(`${V}/portal/team`).set(auth).send({ name: 'Sales person', email, roleId: roles.find((r) => r.key === 'sales').id }), 201);
    ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(added.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
    const NOW = istAt('2027-03-10', '12:00');
    const due = istAt('2027-03-12', '23:59');

    const a = await invoice(tenantId, R.customerId, { due });
    await remindDues({ tenantId, now: NOW });
    await remindDues({ tenantId, now: NOW });
    const rows = await Notification.find({ tenantId, type: 'portal.payment_due', title: new RegExp(` on ${a.number}$`) }).lean();
    const pushed = heard.filter((h) => h.title.endsWith(` on ${a.number}`));
    expect(rows.map((x) => String(x.userId)).sort()).toEqual(R.logins.map(String).sort());
    expect(pushed.map((h) => h.to).sort()).toEqual(R.logins.map(String).sort());
    expect(pushed.every((h) => h.type === 'portal.payment_due' && h.link === '/portal/money')).toBe(true);

    ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ on: true }));
    const b = await invoice(tenantId, R2.customerId, { due, total: 330000 });
    heard.length = 0;
    await scanJob.run({ tenantId, now: NOW });
    await scanJob.run({ tenantId, now: NOW });
    const ruleRows = await Notification.find({ tenantId, type: 'portal.rule', title: new RegExp(` on ${b.number}$`) }).lean();
    expect(ruleRows.map((x) => String(x.userId)).sort()).toEqual(R2.logins.map(String).sort());
    expect(heard.filter((h) => h.title.endsWith(` on ${b.number}`)).map((h) => h.to).sort()).toEqual(R2.logins.map(String).sort());
    expect(heard.every((h) => h.type === 'portal.rule' && h.link === '/portal/money')).toBe(true);
    // The sales employee of dealer one: nothing stored, nothing pushed, by either path.
    const salesId = String(added.login.id);
    expect(await Notification.countDocuments({ tenantId, userId: salesId })).toBe(0);
    expect(heard.some((h) => h.to === salesId)).toBe(false);
  }, 300_000);
});

// ================================================================ the setting's own words
describe('the first-reminder setting is refused in its own words', () => {
  it('says "0 to 30" for 31, -1 and 45 on each of the three rules, keeps what was saved, and accepts 0, 1 and 30', async () => {
    const org = await newOrg('Setting Words');
    for (const key of ['partner_bill_due', 'vendor_bill_due', 'invoice_due_soon']) {
      const words = `First reminder (days before the due date): 0 to 30`;
      ok(await api.put(`${V}/rules/${key}`).set(org.auth).send({ settings: { days: 12 } }));
      for (const bad of [31, 45, -1]) {
        const r = await api.put(`${V}/rules/${key}`).set(org.auth).send({ settings: { days: bad } });
        expect([r.status, r.body.error?.message], `${key} ${bad}`).toEqual([422, words]);
      }
      // A number that is not whole, or not a number at all, is refused too (by the request's own check).
      for (const bad of [2.5, '7', null]) expect((await api.put(`${V}/rules/${key}`).set(org.auth).send({ settings: { days: bad } })).status, `${key} ${bad}`).toBe(422);
      const kept = ok(await api.get(`${V}/rules`).set(org.auth)).rules.find((r) => r.key === key);
      expect(kept.settings[0].value, key).toBe(12);
      for (const good of [0, 1, 30]) {
        const saved = ok(await api.put(`${V}/rules/${key}`).set(org.auth).send({ settings: { days: good } })).rules.find((r) => r.key === key);
        expect(saved.settings[0].value).toBe(good);
      }
    }
  }, 120_000);
});

// ================================================================ two servers at the very same moment
describe('two servers at the very same moment', () => {
  it('the rule run four times at once with no lease between them tells each login once; so do four runs of the job', async () => {
    const net = await network('Same Moment', { dealers: 2 });
    const { org, tenantId, p } = net;
    const { R, R2 } = p;
    const NOW = istAt('2027-03-10', '12:00');
    const due = istAt('2027-03-12', '23:59');
    // The always-on job: four at once.
    const a = await invoice(tenantId, R2.customerId, { due });
    const jobs = await Promise.all([1, 2, 3, 4].map(() => remindDues({ tenantId, now: NOW })));
    expect(jobs.reduce((n, j) => n + j.told, 0)).toBe(R2.logins.length);
    expect(await Notification.countDocuments({ tenantId, type: 'portal.payment_due', title: new RegExp(` on ${a.number}$`) })).toBe(R2.logins.length);
    // The rule: four at once, straight through the engine (the lease that scanJob takes is not there to help).
    ok(await api.put(`${V}/rules/partner_bill_due`).set(org.auth).send({ on: true }));
    const b = await invoice(tenantId, R.customerId, { due, total: 415000 });
    const wf = await WorkflowRule.findOne({ tenantId, key: 'partner_bill_due' });
    const runs = await Promise.all([1, 2, 3, 4].map(() => runRule(ruleByKey('partner_bill_due'), wf, { tenantId, now: NOW })));
    expect(runs.reduce((n, r) => n + r.told, 0)).toBe(2); // two findings (the bill of dealer two too, now that the rule is on), each told once
    for (const [doc, who] of [[a, R2.logins], [b, R.logins]]) {
      const rows = await Notification.find({ tenantId, type: 'portal.rule', title: new RegExp(` on ${doc.number}$`) }).lean();
      expect(rows.map((x) => String(x.userId)).sort(), doc.number).toEqual(who.map(String).sort());
      expect(await WorkflowRun.countDocuments({ tenantId, key: new RegExp(`^partner_bill:${doc._id}:`) })).toBe(1);
    }
  }, 300_000);
});

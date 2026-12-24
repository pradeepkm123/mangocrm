import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { eventsSaved, dispatchDue } from '../src/jobs/events.js';
import mongoose from 'mongoose';
import { BillingDoc, BusinessEvent, Notification, Task, User } from '../src/models/index.js';
import { localDate } from '../src/services/helpers.js';
import { WorkflowRun } from '../src/modules/rules/models.js';
import { score, sortItems, valuePoints } from '../src/modules/guide/rules.js';

useTestApp();

const V = '/api/v1';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn) {
  for (let i = 0; i < 80; i++) {
    if (await fn()) return true;
    await sleep(50);
  }
  return false;
}
const today = localDate('Asia/Kolkata');
const addDays = (ymd, n) => { const d = new Date(`${ymd}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const todo = (who, body) => api.post(`${V}/tasks`).set(who.auth).send({ date: today, ...body });
const patch = (who, id, body) => api.patch(`${V}/tasks/${id}`).set(who.auth).send(body);
const upload = (who, { purpose = 'task.proof', type = 'image/png', name = 'proof.png' } = {}) => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', PNG, { filename: name, contentType: type });
async function settled(tenantId) {
  await eventsSaved();
  await until(async () => !(await BusinessEvent.exists({ tenantId, status: 'pending', nextAt: { $lte: new Date() } })));
}

describe('work: sub-tasks and "waits for"', () => {
  let org, mate;
  beforeAll(async () => {
    org = await newOrg('Structure');
    mate = await addMember(org, 'sales_executive');
  });

  it('a to-do with open sub-tasks cannot be finished; one level of sub-tasks only', async () => {
    const parent = (await todo(org, { title: 'Install at the warehouse', assigneeId: mate.id })).body.data;
    const sub = await todo(org, { title: 'Collect the cables', assigneeId: mate.id, parentId: parent.id });
    expect(sub.status).toBe(201);
    expect((await todo(org, { title: 'Too deep', parentId: sub.body.data.id })).status).toBe(400);
    const refused = await patch(mate, parent.id, { done: true });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/Finish its sub-task first: “Collect the cables”/);
    const day = (await api.get(`${V}/tasks`).set(org.auth).query({ date: today })).body.data;
    expect(day.work.subs[parent.id]).toEqual({ n: 1, open: 1 });
    expect(day.items.find((t) => t.id === sub.body.data.id).parentId).toMatchObject({ title: 'Install at the warehouse' });
    expect((await patch(mate, sub.body.data.id, { done: true })).body.data.done).toBe(true);
    expect((await patch(mate, parent.id, { done: true })).body.data.done).toBe(true);
    // A done to-do takes no new sub-tasks.
    expect((await todo(org, { title: 'Late addition', parentId: parent.id })).status).toBe(400);
  });

  it('a to-do waits for the ones it is blocked by, and loops are refused', async () => {
    const a = (await todo(org, { title: 'Get the purchase order' })).body.data;
    const b = (await todo(org, { title: 'Dispatch the goods', blockedBy: [a.id] })).body.data;
    expect(b.blockedBy).toEqual([a.id]);
    const day = (await api.get(`${V}/tasks`).set(org.auth).query({ date: today })).body.data;
    expect(day.work.waiting[b.id]).toEqual(['Get the purchase order']);
    expect((await patch(org, b.id, { done: true })).status).toBe(409);
    expect((await patch(org, a.id, { blockedBy: [b.id] })).status).toBe(400);
    expect((await patch(org, a.id, { blockedBy: [a.id] })).status).toBe(400);
    // Only the giver changes what it waits for.
    const given = (await todo(org, { title: 'Given', assigneeId: mate.id, blockedBy: [a.id] })).body.data;
    expect((await patch(mate, given.id, { blockedBy: [] })).status).toBe(403);
    await patch(org, a.id, { done: true });
    expect((await patch(org, b.id, { done: true })).body.data.done).toBe(true);
  });

  it('another company’s to-do can be neither a parent nor a blocker', async () => {
    const other = await newOrg('Elsewhere');
    const theirs = (await todo(other, { title: 'Their to-do' })).body.data;
    expect((await todo(org, { title: 'Mine', parentId: theirs.id })).status).toBe(404);
    expect((await todo(org, { title: 'Mine', blockedBy: [theirs.id] })).status).toBe(404);
  });
});

describe('work: proof and checking it', () => {
  let org, mate, tenantId, cust;
  beforeAll(async () => {
    org = await newOrg('Proof');
    tenantId = org.user.tenantId;
    mate = await addMember(org, 'sales_executive');
    cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Proof Traders', phone: '9840073333' })).body.data;
  });

  it('marked done without the photo asked for, it stays open, waiting for proof', async () => {
    const t = (await todo(org, { title: 'Fit the camera at the gate', assigneeId: mate.id, proofNeed: 'photo' })).body.data;
    expect(t.proof).toEqual({ need: 'photo' });
    const r = await patch(mate, t.id, { done: true });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ done: false, verify: { state: 'waiting_proof' } });
    expect(r.body.data.history.at(-1).what).toMatch(/waiting for proof/);
    // A PDF is not a photo.
    const pdf = (await upload(mate, { type: 'application/pdf', name: 'a.pdf' })).body.data;
    expect((await patch(mate, t.id, { done: true, proof: { fileIds: [pdf.id] } })).status).toBe(400);
    // A file uploaded for something else is refused.
    const other = (await upload(mate, { purpose: 'user.photo' })).body.data;
    expect((await patch(mate, t.id, { done: true, proof: { fileIds: [other.id] } })).status).toBe(400);

    const photo = (await upload(mate)).body.data;
    const done = await patch(mate, t.id, { done: true, proof: { fileIds: [photo.id], note: 'Fixed at 4 pm' } });
    expect(done.body.data).toMatchObject({ done: true, verify: { state: 'waiting_check' }, proof: { need: 'photo', fileIds: [photo.id], note: 'Fixed at 4 pm' } });
    expect(await Notification.exists({ tenantId, userId: org.user.id, type: 'task.proof', title: 'Check the proof: Fit the camera at the gate' })).toBeTruthy();

    // The person who did it cannot check their own proof; sending it back needs a reason.
    expect((await api.post(`${V}/tasks/${t.id}/verify`).set(mate.auth).send({ ok: true })).status).toBe(403);
    expect((await api.post(`${V}/tasks/${t.id}/verify`).set(org.auth).send({ ok: false })).status).toBe(422);
    const back = await api.post(`${V}/tasks/${t.id}/verify`).set(org.auth).send({ ok: false, note: 'The photo does not show the camera' });
    expect(back.body.data).toMatchObject({ done: false, verify: { state: 'disputed', note: 'The photo does not show the camera' } });
    expect(await Notification.exists({ tenantId, userId: mate.id, type: 'task.proof', title: 'Proof sent back: Fit the camera at the gate' })).toBeTruthy();

    const again = (await upload(mate)).body.data;
    await patch(mate, t.id, { done: true, proof: { fileIds: [again.id] } });
    const ok = await api.post(`${V}/tasks/${t.id}/verify`).set(org.auth).send({ ok: true });
    expect(ok.body.data).toMatchObject({ done: true, verify: { state: 'verified', byName: org.user.name } });
    expect((await api.post(`${V}/tasks/${t.id}/verify`).set(org.auth).send({ ok: true })).status).toBe(409);
  });

  it('an invoice proof is checked against the invoice itself', async () => {
    const t = (await todo(org, { title: 'Bill the dealer', assigneeId: mate.id, proofNeed: 'invoice' })).body.data;
    const quote = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'quotation', customerId: cust.id, items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 18 }] })).body.data;
    expect((await patch(mate, t.id, { done: true, proof: { docId: quote.id } })).status).toBe(400);
    const inv = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 18 }] })).body.data;
    const r = await patch(mate, t.id, { done: true, proof: { docId: inv.id } });
    expect(r.body.data).toMatchObject({ done: true, verify: { state: 'verified', byName: 'MangoFlo records' } });
    expect(r.body.data.history.at(-1).what).toBe(`Done: ${inv.number} checked`);
  });

  it('a record proves a to-do only for its own customer, and only if made after the to-do was given', async () => {
    const item = { name: 'Camera', qty: 1, unitPrice: 1000, gstRate: 18 };
    const other = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Someone Else', phone: '9840076001' })).body.data;
    const old = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [item] })).body.data;
    await BillingDoc.collection.updateOne({ _id: new mongoose.Types.ObjectId(old.id) }, { $set: { createdAt: new Date(Date.now() - 864e5) } }); // createdAt is immutable through Mongoose
    const t = (await todo(org, { title: 'Bill the shop', assigneeId: mate.id, proofNeed: 'invoice', related: { kind: 'customer', id: cust.id } })).body.data;
    // Another customer's invoice is refused.
    const theirs = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: other.id, items: [item] })).body.data;
    const wrong = await patch(mate, t.id, { done: true, proof: { docId: theirs.id } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.message).toMatch(/another customer/);
    // An invoice made before the to-do was given goes to the giver to check.
    const early = await patch(mate, t.id, { done: true, proof: { docId: old.id } });
    expect(early.body.data).toMatchObject({ done: true, verify: { state: 'waiting_check' } });
    expect(early.body.data.history.at(-1).what).toBe(`Done, with ${old.number} for the giver to check: it was made before the to-do was given`);
    // A payment proof on another customer's invoice is refused too.
    const pay = (await todo(org, { title: 'Collect from the shop', assigneeId: mate.id, proofNeed: 'payment', related: { kind: 'customer', id: cust.id } })).body.data;
    expect((await patch(mate, pay.id, { done: true, proof: { docId: theirs.id } })).status).toBe(400);
  });

  it('a to-do waiting for a payment is done when the payment is recorded, once', async () => {
    const inv = (await api.post(`${V}/billing/docs`).set(org.auth).send({ type: 'invoice', customerId: cust.id, items: [{ name: 'NVR', qty: 1, unitPrice: 8000, gstRate: 18 }] })).body.data;
    const t = (await todo(org, { title: 'Collect for the NVR', assigneeId: mate.id, proofNeed: 'payment', related: { kind: 'customer', id: cust.id } })).body.data;
    const waiting = await patch(mate, t.id, { done: true, proof: { docId: inv.id } });
    expect(waiting.body.data).toMatchObject({ done: false, verify: { state: 'waiting_proof' }, proof: { docId: inv.id } });

    expect((await api.post(`${V}/payments`).set(org.auth).send({ docId: inv.id, amount: 5000, mode: 'Cash' })).status).toBe(201);
    await settled(tenantId);
    const after = await Task.findOne({ tenantId, _id: t.id }).lean();
    expect(after).toMatchObject({ done: true, verify: { state: 'verified', byName: 'MangoFlo records' } });
    expect(after.proof.paymentId).toBeTruthy();
    expect(after.history.at(-1).what).toBe('Done: payment of ₹5,000 recorded');
    expect(await Notification.countDocuments({ tenantId, userId: mate.id, type: 'task.proof', title: 'Done: Collect for the NVR' })).toBe(1);

    // The event handed out again changes nothing.
    await BusinessEvent.updateMany({ tenantId, name: 'payment.recorded' }, { $set: { status: 'pending', handled: [], nextAt: new Date() } });
    await dispatchDue();
    expect(await Notification.countDocuments({ tenantId, userId: mate.id, type: 'task.proof', title: 'Done: Collect for the NVR' })).toBe(1);
  });

  it('a self-given photo to-do needs the photo but no one else to check it', async () => {
    const t = (await todo(mate, { title: 'Photo of the stock shelf', proofNeed: 'photo' })).body.data;
    const photo = (await upload(mate)).body.data;
    const r = await patch(mate, t.id, { done: true, proof: { fileIds: [photo.id] } });
    expect(r.body.data).toMatchObject({ done: true, verify: { state: 'verified' } });
  });
});

describe('work: blockers and the blocked to-do rule', () => {
  it('a blocker tells the giver at once, and the manager after the days set, once per blocker', async () => {
    const org = await newOrg('Blocked');
    await setOrgPlan(org, 'enterprise');
    const tenantId = org.user.tenantId;
    const lead = await addMember(org, 'sales_executive');
    const mate = await addMember(org, 'sales_executive');
    const giver = { id: org.user.id, auth: org.auth };
    await User.updateOne({ tenantId, _id: mate.id }, { $set: { managerId: lead.id } });
    const t = (await todo(giver, { title: 'Wire the second floor', assigneeId: mate.id })).body.data;

    expect((await api.put(`${V}/tasks/${t.id}/blocker`).set(mate.auth).send({ reason: 'x' })).status).toBe(422);
    const b = await api.put(`${V}/tasks/${t.id}/blocker`).set(mate.auth).send({ reason: 'The site is locked' });
    expect(b.body.data.blocker).toMatchObject({ reason: 'The site is locked', byName: expect.any(String) });
    expect(await Notification.exists({ tenantId, userId: giver.id, type: 'task.blocked', title: 'Blocked: Wire the second floor' })).toBeTruthy();

    expect((await api.put(`${V}/rules/blocked_task`).set(org.auth).send({ on: true, settings: { days: 2 } })).status).toBe(200);
    // Blocked for one day only: not yet.
    await Task.updateOne({ tenantId, _id: t.id }, { $set: { 'blocker.at': new Date(Date.now() - 864e5) } });
    expect((await api.post(`${V}/rules/blocked_task/check`).set(org.auth)).body.data.result.found).toBe(0);
    await Task.updateOne({ tenantId, _id: t.id }, { $set: { 'blocker.at': new Date(Date.now() - 3 * 864e5) } });
    const r = await api.post(`${V}/rules/blocked_task/check`).set(org.auth);
    expect(r.body.data.result).toMatchObject({ found: 1, told: 1 });
    const run = await WorkflowRun.findOne({ tenantId, rule: 'blocked_task' }).lean();
    expect(run.notified.map(String).sort()).toEqual([giver.id, lead.id].sort());
    expect(await Notification.exists({ tenantId, userId: lead.id, type: 'mango.rule', title: 'Blocked 3 days: Wire the second floor' })).toBeTruthy();
    expect((await api.post(`${V}/rules/blocked_task/check`).set(org.auth)).body.data.result).toMatchObject({ found: 1, told: 0 });

    // Another company never hears of it.
    const other = await newOrg('Quiet');
    expect(await Notification.exists({ tenantId: other.user.tenantId, type: 'mango.rule' })).toBeFalsy();

    const cleared = await api.delete(`${V}/tasks/${t.id}/blocker`).set(mate.auth);
    expect(cleared.body.data.blocker).toBeUndefined();
    expect(cleared.body.data.history.at(-1).what).toBe('No longer blocked');
  });
});

describe('work: departments, skills and suggestions', () => {
  let org, tenantId, tech, busy, away, sales;
  const day = (() => {
    const list = Array.from({ length: 14 }, (_, i) => addDays(today, i + 3)).filter((d) => dow(d) !== 0);
    return list[0];
  })();
  beforeAll(async () => {
    org = await newOrg('Skills');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    tech = await addMember(org, 'technician');
    busy = await addMember(org, 'technician');
    away = await addMember(org, 'sales_executive');
    sales = await addMember(org, 'sales_executive');
  });

  it('HR sets department and skills; the person sees their own and asks for a correction', async () => {
    expect((await api.put(`${V}/work/people/${tech.id}`).set(tech.auth).send({ skills: ['CCTV'] })).status).toBe(403);
    const saved = await api.put(`${V}/work/people/${tech.id}`).set(org.auth).send({ department: 'Service', skills: ['CCTV', ' cctv ', 'Networking'] });
    expect(saved.body.data).toMatchObject({ department: 'Service', skills: ['CCTV', 'Networking'] });
    for (const p of [busy, away]) await api.put(`${V}/work/people/${p.id}`).set(org.auth).send({ skills: ['CCTV'] });
    expect((await api.get(`${V}/work/me`).set(tech.auth)).body.data).toMatchObject({ department: 'Service', skills: ['CCTV', 'Networking'], requests: [] });

    expect((await api.post(`${V}/work/me/corrections`).set(tech.auth).send({})).status).toBe(422);
    const asked = await api.post(`${V}/work/me/corrections`).set(tech.auth).send({ skills: ['CCTV', 'Networking', 'Access control'], note: 'I finished the access control course' });
    expect(asked.status).toBe(201);
    expect(await Notification.exists({ tenantId, userId: org.user.id, type: 'work.correction' })).toBeTruthy();
    expect((await api.post(`${V}/work/corrections/${asked.body.data.id}/decide`).set(tech.auth).send({ apply: true })).status).toBe(403);
    const people = (await api.get(`${V}/work/people`).set(org.auth)).body.data;
    expect(people.requests.map((r) => r.id)).toEqual([asked.body.data.id]);
    const done = await api.post(`${V}/work/corrections/${asked.body.data.id}/decide`).set(org.auth).send({ apply: true });
    expect(done.body.data.status).toBe('applied');
    expect((await api.get(`${V}/work/me`).set(tech.auth)).body.data.skills).toEqual(['CCTV', 'Networking', 'Access control']);
    expect((await api.post(`${V}/work/corrections/${asked.body.data.id}/decide`).set(org.auth).send({ apply: false })).status).toBe(409);
  });

  it('suggestions rank by skill and workload, give reasons, and never pick someone on leave', async () => {
    // busy has open work this week; away is on approved leave that day.
    for (let i = 0; i < 3; i++) await todo(org, { title: `Visit ${i}`, assigneeId: busy.id, date: day });
    const lv = await api.post(`${V}/leave`).set(away.auth).send({ kind: 'leave', leaveType: 'Casual Leave', from: day, to: day, reason: 'Wedding' });
    expect(lv.status).toBe(201);
    expect((await api.post(`${V}/leave/${lv.body.data.id}/decide`).set(org.auth).send({ status: 'approved' })).status).toBe(200);

    expect((await api.get(`${V}/tasks/suggest`).set(sales.auth).query({ date: day })).status).toBe(403);
    const r = await api.get(`${V}/tasks/suggest`).set(org.auth).query({ date: day, title: 'Install the CCTV cameras' });
    expect(r.status).toBe(200);
    const { suggestions, onLeave } = r.body.data;
    expect(suggestions[0]).toMatchObject({ userId: tech.id, reasons: expect.arrayContaining(['Skill: CCTV', 'No open to-dos this week']) });
    const b = suggestions.find((s) => s.userId === busy.id);
    expect(b.reasons).toEqual(expect.arrayContaining(['Skill: CCTV', '3 open to-dos up to a week ahead']));
    expect(b.score).toBeLessThan(suggestions[0].score);
    expect(suggestions.some((s) => s.userId === away.id)).toBe(false);
    expect(onLeave).toEqual([expect.objectContaining({ userId: away.id, why: 'On leave (Casual Leave)' })]);

    // Only this company's people.
    const other = await newOrg('Neighbour');
    const theirs = (await api.get(`${V}/tasks/suggest`).set(other.auth).query({ date: day, title: 'CCTV' })).body.data;
    expect(theirs.suggestions.map((s) => s.userId)).toEqual([other.user.id]);
  });
});

describe('work: the daily plan ordered by value and deadline', () => {
  it('money at stake counts, but less than a day late', () => {
    expect(valuePoints(0)).toBe(0);
    expect(valuePoints(100_000)).toBe(6); // ₹1,000
    expect(valuePoints(10_000_000)).toBe(10); // ₹1 lakh
    expect(valuePoints(1e12)).toBe(12);
    const it2 = (key, overdueDays, value) => ({ key, priority: 'high', score: score({ overdueDays, value }), value, due: '2026-03-01' });
    const list = sortItems([it2('small', 2, 50_000), it2('large', 2, 5_000_000), it2('late', 3, 0)]);
    // A day later outweighs ₹50,000; between two equally late, the larger amount comes first.
    expect(list.map((i) => i.key)).toEqual(['late', 'large', 'small']);
  });
});

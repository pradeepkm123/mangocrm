import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Lead } from '../src/models/index.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { ExitClearanceItem } from '../src/modules/hrms/exit-models.js';
import { registerExitProvider, unregisterExitProvider } from '../src/modules/hrms/exit-registry.js';
import * as socket from '../src/realtime/socket.js';
import { tenantStore } from '../src/utils/tenantContext.js';

useTestApp();

/**
 * The adversarial review of phase H4 (resignation and exit): requests that got through the first build and must
 * stay refused. Each test was red before its fix.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});
const put = (who, path, body) => api.put(`${V}${path}`).set(who.auth).send(body || {});
const patch = (who, path, body) => api.patch(`${V}${path}`).set(who.auth).send(body || {});

let org;
let tenantId;
let hr1;
let hr2;
let admin;
let leadNo = 9000;
const inTenant = (fn) => tenantStore.run({ tenantId }, fn);

async function newEmp({ role = 'sales_executive', letters = false } = {}) {
  const e = await addMember(org, role, { title: 'Sales Executive' });
  if (letters) ok(await patch(hr1, `/hrms/employees/${e.id}/profile`, { employeeCode: `RV-${e.id.slice(-6)}`, department: 'Sales', joinDate: ymd(-400) }));
  return e;
}
const mkCase = async (emp, body = {}, who = hr1) => ok(await post(who, '/hrms/exits', {
  userId: emp.id, resignationDate: ymd(-2), proposedLastDay: ymd(28), reasonCategory: 'better_opportunity', ...body,
}), 201);
const review = (c, who = hr2) => post(who, `/hrms/exits/${c.id}/review`, {});
const approve = (c, who = admin) => post(who, `/hrms/exits/${c.id}/approve`, {});
const lead = (userId) => inTenant(() => Lead.create({ tenantId, leadNo: (leadNo += 1), firstName: 'Lead', lastName: `R${leadNo}`, assigneeId: userId, ownerId: userId, stage: 'New Enquiry' }));

beforeAll(async () => {
  org = await newOrg('ExitReview');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  admin = { ...org, id: org.user.id };
  hr1 = await addMember(org, 'hr');
  hr2 = await addMember(org, 'hr');
  ok(await put(hr1, '/hrms/letters/settings', { signatoryName: 'Harini Gopal', signatoryTitle: 'HR Manager' }));
  await post(hr1, '/hrms/templates/defaults', {});
  const templates = ok(await get(hr1, '/hrms/templates')).items;
  for (const t of templates.filter((x) => ['relieving_letter', 'experience_certificate'].includes(x.type) && x.status === 'draft')) ok(await post(hr2, `/hrms/templates/${t.id}/approve`));
}, 120000);

afterEach(() => { vi.restoreAllMocks(); unregisterExitProvider('settlement'); });

// =====================================================================================================
describe('the person whose exit it is learns nothing, also from the audit readers and the live channel', () => {
  it('an HR person who is leaving finds no trace of their own case in the HR audit history, the overview, the dashboard or the audit log', async () => {
    const leaver = await addMember(org, 'hr');
    const base = ok(await get(org, `/users/${leaver.id}/features`));
    ok(await put(org, `/users/${leaver.id}/features`, { permissions: [...base.effective, 'audit.view', 'reports.view'] }));
    const other = await mkCase(await newEmp());
    const mine = await mkCase(leaver);
    ok(await review(mine));
    ok(await approve(mine));
    // The last thing written is about the leaver's case, so the overview's latest five would show it.
    ok(await post(hr1, `/hrms/exits/${mine.id}/notes`, { text: 'A private note about the leaver' }), 201);

    // Their own case is in no count either (the case list, the notice list, the clearance list).
    for (const [path, pick] of [['/hrms/exits', (d) => d.counts.all], ['/hrms/exits/notice', (d) => d.counts.open], ['/hrms/exits/clearance', (d) => d.counts.cases]]) {
      expect(pick(ok(await get(hr1, path))) - pick(ok(await get(leaver, path))), path).toBe(1);
    }

    const history = ok(await get(leaver, '/hrms/audit', { limit: 100 }));
    expect(history.items.filter((i) => i.entityId === mine.id)).toEqual([]);
    expect(JSON.stringify(history)).not.toContain(mine.caseNo);
    expect(history.items.some((i) => i.entityId === other.id)).toBe(true); // other people's cases are still theirs to read
    expect(ok(await get(leaver, '/hrms/audit', { action: 'hrms.exit', limit: 100 })).items.filter((i) => i.entityId === mine.id)).toEqual([]);
    expect(JSON.stringify(ok(await get(leaver, '/hrms/overview')).recent)).not.toContain(mine.caseNo);
    expect(JSON.stringify(ok(await get(leaver, '/dashboard')).activity ?? [])).not.toContain(mine.caseNo);
    expect(JSON.stringify(ok(await get(leaver, '/audit-logs', { limit: 100 })))).not.toContain(mine.caseNo);
    expect(JSON.stringify(ok(await get(leaver, `/staff-report/people/${hr1.id}/history`)))).not.toContain(mine.caseNo);

    // The others who work HR still read it, and so does the Super Admin.
    for (const who of [hr1, hr2, admin]) {
      expect(ok(await get(who, '/hrms/audit', { limit: 100 })).items.some((i) => i.entityId === mine.id), who.id).toBe(true);
    }
    expect(JSON.stringify(ok(await get(admin, '/audit-logs', { limit: 100 })))).toContain(mine.caseNo);
  });

  it('the open pages of the person who is leaving are not told to refresh when their own case is worked', async () => {
    const leaver = await addMember(org, 'hr');
    const toUser = vi.spyOn(socket, 'emitToUser');
    const mine = await mkCase(leaver);
    ok(await review(mine));
    ok(await approve(mine));
    ok(await post(hr1, `/hrms/exits/${mine.id}/notes`, { text: 'A note' }), 201);
    ok(await put(hr1, `/hrms/exits/${mine.id}/clearance/access_revoked`, { status: 'cleared' }));
    const told = new Set(toUser.mock.calls.filter(([, event]) => event === 'changed').map(([id]) => String(id)));
    expect(told.has(hr1.id)).toBe(true);
    expect(told.has(hr2.id)).toBe(true);
    expect(told.has(leaver.id)).toBe(false);
  });

  it('the person who is leaving is not named as the interviewer or the approver of their own case', async () => {
    const leaver = await addMember(org, 'hr');
    const settings = ok(await put(hr1, '/hrms/exits/settings', { approvers: { financial_clearance: leaver.id } }));
    expect(settings.items.find((i) => i.key === 'financial_clearance').approver.id).toBe(leaver.id);
    try {
      const mine = await mkCase(leaver);
      // The default approver of an item is left empty for the leaver's own case.
      expect((await ExitClearanceItem.findOne({ tenantId, resignationId: mine.id, key: 'financial_clearance' }).setOptions(X).lean()).approverUserId ?? null).toBeNull();
      ok(await review(mine));
      ok(await approve(mine));
      const asInterviewer = await post(hr1, `/hrms/exits/${mine.id}/interview/schedule`, { scheduledFor: `${ymd(3)}T10:00`, conductedBy: leaver.id });
      expect(asInterviewer.status).toBe(422);
      const asApprover = await put(hr1, `/hrms/exits/${mine.id}/clearance/access_revoked`, { approverUserId: leaver.id });
      expect(asApprover.status).toBe(400);
      const finishing = await put(hr1, `/hrms/exits/${mine.id}/interview`, { conductedBy: leaver.id, conductedOn: ymd(-1), reasonForLeaving: 'A reason', rehireEligible: 'yes', complete: true });
      expect(finishing.status).toBe(422);
    } finally {
      ok(await put(hr1, '/hrms/exits/settings', { approvers: { financial_clearance: null } }));
    }
  });
});

// =====================================================================================================
describe('a finished exit interview stays finished', () => {
  it('cannot be emptied of the day, the reason or the rehire answer that finishing it needed', async () => {
    const e = await newEmp();
    const c = await mkCase(e);
    ok(await review(c));
    ok(await approve(c));
    const path = `/hrms/exits/${c.id}/interview`;
    ok(await put(hr1, path, { conductedOn: ymd(-1), reasonForLeaving: 'A better offer', rehireEligible: 'yes', complete: true }));
    for (const blank of [{ reasonForLeaving: '' }, { conductedOn: '' }, { rehireEligible: '' }, { rehireEligible: null }]) {
      expect((await put(hr1, path, blank)).status, JSON.stringify(blank)).toBe(422);
    }
    // The words can still be corrected, and the interview is still done.
    ok(await put(hr1, path, { reasonForLeaving: 'A better offer and a shorter journey' }));
    const one = ok(await get(hr1, `/hrms/exits/${c.id}`));
    expect(one.interview.status).toBe('completed');
    expect(one.clearance.items.find((i) => i.key === 'exit_interview_done').status).toBe('cleared');
  });
});

// =====================================================================================================
describe('an exit interview saved from a page that is older than the interview', () => {
  it('is refused with the words of the server when the page carries the time it read, and nothing is written; a page that does not carry it still saves', async () => {
    const e = await newEmp();
    const c = await mkCase(e);
    ok(await review(c));
    ok(await approve(c));
    const path = `/hrms/exits/${c.id}/interview`;
    const first = ok(await put(hr1, path, { experience: 'First words' })).interview;
    expect(first.updatedAt).toBeTruthy();
    // HR 2 opens the interview and keeps the page open; HR 1 then saves more.
    const read = ok(await get(hr2, path)).interview;
    expect(read.updatedAt).toBe(first.updatedAt);
    const later = ok(await put(hr1, path, { suggestions: 'Later words' })).interview;
    expect(later.updatedAt).not.toBe(read.updatedAt);
    // The older page saves over the same box: refused, and HR 1's words stay.
    const stale = await put(hr2, path, { experience: 'Older page words', updatedAt: read.updatedAt });
    expect(stale.status).toBe(409);
    expect(stale.body.error.message).toMatch(/changed by someone else/);
    const now = ok(await get(hr2, path)).interview;
    expect(now.experience).toBe('First words');
    expect(now.suggestions).toBe('Later words');
    // Read again, the same page saves; the answer holds the new time to send next.
    const fresh = ok(await put(hr2, path, { experience: 'Second look', updatedAt: now.updatedAt })).interview;
    expect(fresh.updatedAt).not.toBe(now.updatedAt);
    expect(ok(await get(hr1, path)).interview.experience).toBe('Second look');
    // A save that names no time (an older client) is not held back.
    ok(await put(hr1, path, { suggestions: 'Words with no time named' }));
    // A save that changes nothing is not refused for an old time: there is nothing to overwrite.
    ok(await put(hr2, path, { suggestions: 'Words with no time named', updatedAt: read.updatedAt }));
  });
});

// =====================================================================================================
describe('the handover is not open to a single person before anyone else has agreed the resignation', () => {
  it('records, reviews and approves first: a resignation that only one person recorded cannot move the leads, customers or to-dos', async () => {
    const rep = await newEmp();
    await lead(rep.id);
    await lead(rep.id);
    const c = await mkCase(rep);
    const taker = await newEmp(); // someone who can hold leads: an HR person cannot see them, so the reassignment to one is refused
    const give = (who = hr1) => post(who, `/hrms/exits/${c.id}/handover/reassign`, { kind: 'leads', all: true, toUserId: taker.id });
    const recorded = await give();
    expect(recorded.status).toBe(409);
    expect(recorded.body.error.message).toMatch(/approve/i);
    expect(ok(await get(hr1, `/hrms/exits/${c.id}/handover`)).canReassign).toBe(false);
    ok(await review(c));
    expect((await give()).status).toBe(409);
    expect(await Lead.countDocuments({ tenantId, assigneeId: rep.id }).setOptions(X)).toBe(2);
    expect(await AuditLog.countDocuments({ tenantId, action: 'hrms.exit.handover.reassign', entityId: c.id }).setOptions(X)).toBe(0);
    ok(await approve(c));
    expect(ok(await get(hr1, `/hrms/exits/${c.id}/handover`)).canReassign).toBe(true);
    expect(ok(await give()).moved).toBe(2);
    expect(await Lead.countDocuments({ tenantId, assigneeId: rep.id }).setOptions(X)).toBe(0);
  });
});

// =====================================================================================================
describe('the letters print only what the system put in them', () => {
  it('a line break typed into an extra value does not start a line, a heading or a paragraph on the letter, and a value cannot hold {{ }}', async () => {
    const tpl = ok(await post(hr1, '/hrms/templates', {
      type: 'relieving_letter', name: 'Relieving with a remark', subject: 'Relieving letter',
      body: 'This is to confirm that {{employee_name}} is relieved on {{extra.last_working_day}}.\n\nRemark: {{extra.remark}}',
    }), 201);
    ok(await post(hr2, `/hrms/templates/${tpl.id}/approve`));
    // The letters wait for a paid settlement (phase H5 provides it); this test is about the letter text, so the settlement is paid.
    registerExitProvider('settlement', async () => ({ state: 'paid', label: 'Paid' }));
    const e = await newEmp({ letters: true });
    const c = await mkCase(e, { resignationDate: ymd(-40), receivedOn: ymd(-40), proposedLastDay: ymd(0) });
    ok(await review(c));
    ok(await approve(c));
    for (const key of ['pending_expense_claims', 'access_revoked', 'financial_clearance']) ok(await put(hr1, `/hrms/exits/${c.id}/clearance/${key}`, { status: 'cleared' }));
    ok(await put(hr1, `/hrms/exits/${c.id}/interview`, { conductedOn: ymd(-1), reasonForLeaving: 'A reason', rehireEligible: 'yes', complete: true }));

    const braces = await post(hr1, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter', templateId: tpl.id, extra: { remark: 'See {{employee_code}}' } });
    expect(braces.status).toBe(422);
    const badName = await post(hr1, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter', templateId: tpl.id, extra: { 'Bad Name': 'x' } });
    expect(badName.status).toBe(422);
    expect(await EmployeeDocument.countDocuments({ tenantId, userId: e.id, type: 'relieving_letter' }).setOptions(X)).toBe(0);

    const made = ok(await post(hr1, `/hrms/exits/${c.id}/letters`, { type: 'relieving_letter', templateId: tpl.id, extra: { remark: 'Good work.\n\n## Dismissed for theft\n- and more' } }), 201);
    const doc = ok(await api.get(`${V}/hrms/documents/${made.document.id}`).query({ include: 'data' }).set(hr1.auth));
    const lines = doc.data.text.split('\n');
    expect(lines.filter((l) => /^##/.test(l) || /^- /.test(l))).toEqual([]);
    expect(doc.data.text).toContain('Remark: Good work. ## Dismissed for theft - and more');
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { HR_PRIVATE_ACTIONS, hrPrivateAuditHidden } from '../src/modules/hrms/audit-scope.js';

useTestApp();

/**
 * Closing round, item A5 (the H1 leak): the title of a DRAFT or SCHEDULED announcement or event used to show in the audit log viewer (for
 * whoever holds audit.view) and in the dashboard's recent activity (for Finance, who sees every branch), because the news and the events
 * were exempt from the rule that keeps every `hrms.` audit row on the HR pages. They are not exempt any more: the row cannot say whether the post
 * is a draft, scheduled, for a branch only, or is the record of what one employee did to it.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const grant = async (o, who, perm) => {
  const base = ok(await api.get(`${V}/users/${who.id}/features`).set(o.auth));
  ok(await api.put(`${V}/users/${who.id}/features`).set(o.auth).send({ permissions: [...base.effective, perm] }));
};
const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

// One marker word in each title, so that a leak is found by the word.
const MARK = {
  draft: 'Zephyrdraft', scheduled: 'Quincescheduled', published: 'Larkpublished', restricted: 'Wrenbranchonly',
  eventDraft: 'Ibisdraftevent', eventScheduled: 'Heronscheduledevent', eventPublished: 'Kitepublishedevent', ack: 'Swiftacked',
};
let org, hr, finance, auditor, viewer, staff, north, ids;

beforeAll(async () => {
  org = await newOrg('AuditNews');
  await setOrgPlan(org, 'enterprise');
  north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201).id;
  hr = await addMember(org, 'hr');
  finance = await addMember(org, 'finance');
  auditor = await addMember(org, 'sales_executive');
  await grant(org, auditor, 'audit.view');
  // Finance reads the staff report of every branch; with the audit permission the history carries the audit rows of a person.
  viewer = await addMember(org, 'finance');
  await grant(org, viewer, 'audit.view');
  staff = await addMember(org, 'staff');
  await addMember(org, 'sales_executive', { branchId: north });

  const post = async (title, extra = {}) => ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title, body: `The ${title} notice.`, category: 'company_news', ...extra }), 201);
  const event = async (name, extra = {}) => ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name, description: `${name}.`, place: 'Head Office', startsAt: inHours(72), ...extra }), 201);
  ids = {};
  ids.draft = (await post(MARK.draft)).id;
  ids.scheduled = (await post(MARK.scheduled, { publish: 'later', publishAt: inHours(24) })).id;
  ids.published = (await post(MARK.published, { publish: 'now', ackRequired: true })).id;
  ids.restricted = (await post(MARK.restricted, { publish: 'now', audience: { mode: 'branches', branchIds: [north] } })).id;
  ids.eventDraft = (await event(MARK.eventDraft)).id;
  ids.eventScheduled = (await event(MARK.eventScheduled, { publish: 'later', publishAt: inHours(24) })).id;
  ids.eventPublished = (await event(MARK.eventPublished, { publish: 'now' })).id;
  // What an employee did to a published post: the row names them and the title.
  ok(await api.post(`${V}/hrms/my/updates/${ids.published}/acknowledge`).set(staff.auth).send());
  ok(await api.put(`${V}/hrms/my/events/${ids.eventPublished}/rsvp`).set(staff.auth).send({ response: 'not_attending' }));
  // A later edit and an archive: more rows, all of them with the title in the text.
  ok(await api.patch(`${V}/hrms/announcements/${ids.draft}`).set(hr.auth).send({ title: `${MARK.draft} reworded` }));
});

const everything = (o) => JSON.stringify(o);
const words = Object.values(MARK);
const leaks = (text) => words.filter((w) => text.includes(w));

describe('the rule itself', () => {
  it('every hrms. action is private, whatever its area, news and events included', () => {
    for (const a of ['hrms.announcement.create', 'hrms.announcement.publish', 'hrms.announcement.acknowledge', 'hrms.announcement.comment', 'hrms.event.create', 'hrms.event.rsvp', 'hrms.event.publish', 'hrms.document.revoke', 'hrms.exit.start', 'hrms.access.role', 'hrms.a_future_area.anything']) {
      expect(HR_PRIVATE_ACTIONS.test(a), a).toBe(true);
    }
    for (const a of ['lead.create', 'hr.leave.approve', 'payroll.finalise', 'xhrms.announcement.create', 'auth.login']) expect(HR_PRIVATE_ACTIONS.test(a), a).toBe(false);
  });

  it('the fragment leaves them out for a caller without hrms.manage and is empty for one with it', () => {
    expect(hrPrivateAuditHidden({ permissions: new Set(['audit.view']) })).toEqual({ $nor: [{ action: HR_PRIVATE_ACTIONS }] });
    expect(hrPrivateAuditHidden({ permissions: new Set() })).toEqual({ $nor: [{ action: HR_PRIVATE_ACTIONS }] });
    expect(hrPrivateAuditHidden({})).toEqual({ $nor: [{ action: HR_PRIVATE_ACTIONS }] });
    expect(hrPrivateAuditHidden({ permissions: new Set(['hrms.manage']) })).toEqual({});
  });
});

describe('the dashboard’s recent activity (Finance sees every branch)', () => {
  it('shows no title of a draft, a scheduled or a branch-only post or event, and nothing of what an employee did to one', async () => {
    const d = ok(await api.get(`${V}/dashboard`).set(finance.auth));
    expect(Array.isArray(d.activity)).toBe(true);
    expect(leaks(everything(d.activity))).toEqual([]);
    expect(everything(d.activity)).not.toMatch(/hrms\.(announcement|event)/);
  });

  it('is not emptied for everybody: the rows that are not HR’s stay', async () => {
    const d = ok(await api.get(`${V}/dashboard`).set(finance.auth));
    expect(d.activity.length).toBeGreaterThan(0);
  });
});

describe('the audit log viewer (audit.view, not HR)', () => {
  it('lists none of them, and a search or a filter for them finds nothing and counts nothing', async () => {
    const all = ok(await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(auditor.auth));
    expect(leaks(everything(all))).toEqual([]);
    expect(everything(all)).not.toMatch(/hrms\.(announcement|event)/);
    for (const q of Object.values(MARK)) {
      const r = await api.get(`${V}/audit-logs`).query({ q }).set(auditor.auth);
      expect(r.status, q).toBe(200);
      expect(r.body.data, q).toEqual([]);
      expect(r.body.meta.total, q).toBe(0);
    }
    for (const entity of ['Announcement', 'CompanyEvent']) {
      const r = await api.get(`${V}/audit-logs`).query({ entity }).set(auditor.auth);
      expect(r.body.data, entity).toEqual([]);
      expect(r.body.meta.total, entity).toBe(0);
    }
  });

  it('the Super Admin (who holds hrms.manage) still reads every one of them in the viewer', async () => {
    const all = await api.get(`${V}/audit-logs`).query({ limit: 100 }).set(org.auth);
    const text = everything(all.body.data);
    for (const w of words.filter((x) => x !== MARK.ack)) expect(text, w).toContain(w);
    expect(text).toMatch(/hrms\.announcement\.create/);
    expect(text).toMatch(/hrms\.event\.rsvp/);
  });
});

describe('the staff report’s history of a person', () => {
  it('shows no title of HR’s news and events to a reader who is not HR', async () => {
    const r = await api.get(`${V}/staff-report/people/${hr.id}/history`).set(viewer.auth);
    expect(r.status).toBe(200);
    expect(leaks(everything(r.body.data))).toEqual([]);
    const theirs = await api.get(`${V}/staff-report/people/${staff.id}/history`).set(viewer.auth);
    expect(theirs.status).toBe(200);
    expect(leaks(everything(theirs.body.data))).toEqual([]);
  });

  it('the Super Admin reads them there', async () => {
    const r = await api.get(`${V}/staff-report/people/${hr.id}/history`).set(org.auth);
    expect(r.status).toBe(200);
    expect(everything(r.body.data)).toContain(MARK.draft);
  });
});

describe('HR still has the whole trail in its own history', () => {
  it('GET /hrms/audit lists the draft, the scheduled post, the event and what the employee did', async () => {
    const r = await api.get(`${V}/hrms/audit`).query({ limit: 100 }).set(hr.auth);
    expect(r.status).toBe(200);
    const text = everything(r.body.data);
    for (const w of words.filter((x) => x !== MARK.ack)) expect(text, w).toContain(w);
    expect(text).toMatch(/hrms\.announcement\.acknowledge/);
  });

  it('a person with neither the audit permission nor HR cannot read the viewer at all', async () => {
    expect((await api.get(`${V}/audit-logs`).set(staff.auth)).status).toBe(403);
    expect((await api.get(`${V}/hrms/audit`).set(staff.auth)).status).toBe(403);
    expect((await api.get(`${V}/hrms/audit`).set(auditor.auth)).status).toBe(403);
  });
});

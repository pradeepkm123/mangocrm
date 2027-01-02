import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, AuditLog, FileObject } from '../src/models/index.js';
import { Announcement, AnnouncementReceipt, AnnouncementComment, CompanyEvent, EventResponse } from '../src/modules/hrms/models.js';
import { runEngagement } from '../src/modules/hrms/jobs.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

/** Phases H0 and H1 of the HRMS (docs/HRMS_PLAN.md): company announcements and events, as HR writes them and as employees read and answer them. */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const inHours = (h) => new Date(Date.now() + h * 3_600_000);
const iso = (d) => d.toISOString();
const ymd = (n = 0) => new Date(Date.now() + 5.5 * 36e5 + n * 864e5).toISOString().slice(0, 10);

let org, admin, hr, mgr, sales, tech, staff, finance, north, south, tenantId;
/** Notifications a person got that point at one post or event. */
const told = async (who, id, type) => (await Notification.find({ userId: who.id, link: new RegExp(String(id)), ...(type ? { type } : {}) }).setOptions(X).sort({ createdAt: 1 }).lean());
const post = (who, body) => api.post(`${V}/hrms/announcements`).set(who.auth).send(body);
const publish = async (body = {}, who = hr) => ok(await post(who, { title: 'Office timings', body: 'The office opens at nine from Monday.', category: 'company_news', publish: 'now', ...body }), 201);
const feed = async (who, query = {}) => ok(await api.get(`${V}/hrms/my/updates`).query(query).set(who.auth));
const feedIds = async (who, query) => (await feed(who, query)).items.map((p) => p.id);
const jobAt = (now) => runWithTenant(tenantId, () => runEngagement({ tenantId, now }));
const upload = (who, { purpose = 'news.attachment', type = 'image/png', name = 'pic.png', data = PNG } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const event = async (body = {}, who = hr) => ok(await api.post(`${V}/hrms/events`).set(who.auth).send({
  name: 'Team lunch', description: 'Lunch for everyone.', place: 'Head Office', startsAt: iso(inHours(72)), publish: 'now', ...body,
}), 201);
const by = async (id, response, extra = {}) => ok(await api.get(`${V}/hrms/events/${id}/invitees`).query({ ...(response ? { response } : {}), ...extra }).set(hr.auth));
const myEvent = async (who, id) => ok(await api.get(`${V}/hrms/my/events/${id}`).set(who.auth));

beforeAll(async () => {
  org = await newOrg('Engage');
  await setOrgPlan(org, 'enterprise');
  tenantId = org.user.tenantId;
  admin = { ...org, id: org.user.id };
  north = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' }), 201).id;
  south = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'South' }), 201).id;
  hr = await addMember(org, 'hr');
  mgr = await addMember(org, 'branch_admin', { branchId: north });
  sales = await addMember(org, 'sales_executive', { branchId: north });
  tech = await addMember(org, 'technician', { branchId: south });
  staff = await addMember(org, 'staff');
  finance = await addMember(org, 'finance');
});

describe('announcements: HR writes, employees read what is published to them', () => {
  it('a draft is HR’s alone; publishing tells everyone but the publisher, and the priority rides on the notification', async () => {
    const draft = ok(await post(hr, { title: 'Holiday timings', body: 'The office closes at 2 pm on Friday.', category: 'holiday' }), 201);
    expect(draft).toMatchObject({
      status: 'draft', state: 'draft', priority: 'normal', pinned: false, ackRequired: false, commentsEnabled: true, expiresOn: null,
      audience: { mode: 'all', branches: [], people: [] }, author: { id: hr.id }, categoryLabel: 'Holiday announcement', stats: { audience: 7, viewed: 0, acknowledged: 0, comments: 0 },
    });
    // Nobody else finds a draft, by the feed or by its id.
    for (const who of [admin, mgr, sales, tech, staff, finance]) {
      expect(await feedIds(who), who.email).toEqual([]);
      expect((await api.get(`${V}/hrms/my/updates/${draft.id}`).set(who.auth)).status).toBe(404);
    }
    const out = ok(await api.post(`${V}/hrms/announcements/${draft.id}/publish`).set(hr.auth).send({}));
    expect(out).toMatchObject({ status: 'published', state: 'published', told: { audience: 7, notified: 6 } });
    expect(out.publishedAt).toBeTruthy();
    for (const who of [admin, mgr, sales, tech, staff, finance]) {
      expect(await feedIds(who), who.email).toEqual([draft.id]);
      const n = await told(who, draft.id);
      expect(n, who.email).toHaveLength(1);
      expect(n[0]).toMatchObject({ type: 'hrms.announcement', title: 'Holiday timings', link: `/hrms/updates?post=${draft.id}` });
      expect(n[0].priority).toBeUndefined();
    }
    expect(await told(hr, draft.id)).toHaveLength(0);
    // A second press changes nothing and tells no one again.
    expect((await api.post(`${V}/hrms/announcements/${draft.id}/publish`).set(hr.auth).send({})).status).toBe(409);
    expect(await told(sales, draft.id)).toHaveLength(1);

    // Important and urgent posts say so in the title and on the notification.
    const urgent = await publish({ title: 'Fire drill at 4 pm', priority: 'urgent', category: 'emergency' });
    const important = await publish({ title: 'New leave rule', priority: 'important', category: 'policy' });
    expect((await told(sales, urgent.id))[0]).toMatchObject({ title: 'Urgent: Fire drill at 4 pm', priority: 'urgent' });
    expect((await told(sales, important.id))[0]).toMatchObject({ title: 'Important: New leave rule', priority: 'important' });
    expect((await told(sales, draft.id))[0].priority).toBeUndefined();
    // What an employee reads: the post and their part in it, nothing about who else it is for.
    const mine = (await feed(sales)).items.find((p) => p.id === urgent.id);
    expect(mine).toMatchObject({ title: 'Fire drill at 4 pm', priority: 'urgent', category: 'emergency', viewed: false, acknowledged: false, author: { name: expect.any(String) } });
    for (const key of ['audience', 'stats', 'status', 'state', 'createdBy', 'body']) expect(mine[key], key).toBeUndefined();
    const audit = (await AuditLog.find({ tenantId, entityId: draft.id }).setOptions(X).lean()).map((a) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['hrms.announcement.create', 'hrms.announcement.publish']));
  });

  it('pinned posts come first, then the newest; filters narrow the feed; edits are marked', async () => {
    const o = await publish({ title: 'Orders desk moved', category: 'circular' });
    const pinned = await publish({ title: 'Safety rules', category: 'policy', pinned: true });
    const n = await publish({ title: 'Bonus news', body: 'The quarterly bonus is paid with this month’s salary.', category: 'company_news' });
    const ids = await feedIds(sales);
    expect(ids.slice(0, 3)).toEqual([pinned.id, n.id, o.id]);
    expect(await feedIds(sales, { category: 'policy' })).toContain(pinned.id);
    expect(await feedIds(sales, { category: 'policy' })).not.toContain(n.id);
    expect(await feedIds(sales, { q: 'bonus' })).toEqual([n.id]);
    // Reading it makes it read; "unread" leaves it out.
    expect((await feed(sales, { only: 'unread' })).items.map((p) => p.id)).toContain(n.id);
    const read = ok(await api.get(`${V}/hrms/my/updates/${n.id}`).set(sales.auth));
    expect(read).toMatchObject({ body: 'The quarterly bonus is paid with this month’s salary.', viewed: true, edited: false });
    expect(await feedIds(sales, { only: 'unread' })).not.toContain(n.id);
    expect((await feed(sales)).counts.unread).toBe((await feedIds(sales, { only: 'unread' })).length);
    // HR edits it: the title changes, employees see it marked as edited; pinning is audited as pinning.
    const edited = ok(await api.patch(`${V}/hrms/announcements/${n.id}`).set(hr.auth).send({ title: 'Bonus news: paid on the 5th' }));
    expect(edited).toMatchObject({ title: 'Bonus news: paid on the 5th', body: 'The quarterly bonus is paid with this month’s salary.' });
    expect(edited.editedAt).toBeTruthy();
    expect(ok(await api.get(`${V}/hrms/my/updates/${n.id}`).set(sales.auth)).edited).toBe(true);
    const pin = ok(await api.patch(`${V}/hrms/announcements/${n.id}`).set(hr.auth).send({ pinned: true }));
    expect(pin.pinned).toBe(true);
    expect((await feedIds(sales))[0]).toBe(n.id);
    const actions = (await AuditLog.find({ tenantId, entityId: n.id }).setOptions(X).sort({ createdAt: 1 }).lean()).map((a) => a.action);
    expect(actions).toEqual(['hrms.announcement.create', 'hrms.announcement.update', 'hrms.announcement.pin']);
    const update = await AuditLog.findOne({ tenantId, entityId: n.id, action: 'hrms.announcement.update' }).setOptions(X).lean();
    expect(update.changes.title).toEqual({ from: 'Bonus news', to: 'Bonus news: paid on the 5th' });
    // The paging says how many there are.
    const page = await api.get(`${V}/hrms/my/updates`).query({ limit: 2 }).set(sales.auth);
    expect(page.body.data.items).toHaveLength(2);
    expect(page.body.meta).toMatchObject({ limit: 2, page: 1 });
  });

  it('archiving takes a post from every feed and keeps it; restoring brings it back without telling anyone again', async () => {
    const p = await publish({ title: 'Parking change' });
    expect(await told(tech, p.id)).toHaveLength(1);
    const archived = ok(await api.post(`${V}/hrms/announcements/${p.id}/archive`).set(hr.auth).send());
    expect(archived).toMatchObject({ status: 'archived', state: 'archived' });
    expect(await feedIds(tech)).not.toContain(p.id);
    expect((await api.get(`${V}/hrms/my/updates/${p.id}`).set(tech.auth)).status).toBe(404);
    expect((await api.get(`${V}/hrms/announcements/${p.id}`).set(hr.auth)).body.data.state).toBe('archived');
    expect((await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ title: 'Changed' })).status).toBe(409);
    expect((await api.post(`${V}/hrms/announcements/${p.id}/archive`).set(hr.auth).send()).status).toBe(409);
    const back = ok(await api.post(`${V}/hrms/announcements/${p.id}/restore`).set(hr.auth).send());
    expect(back.status).toBe('published');
    expect(await feedIds(tech)).toContain(p.id);
    expect(await told(tech, p.id)).toHaveLength(1);
    // A draft is deleted (kept as deleted); a post that was published is archived, never deleted.
    expect((await api.delete(`${V}/hrms/announcements/${p.id}`).set(hr.auth)).status).toBe(409);
    const d = ok(await post(hr, { title: 'Scratch', body: 'Not for anyone yet.', category: 'circular' }), 201);
    expect((await api.delete(`${V}/hrms/announcements/${d.id}`).set(hr.auth)).status).toBe(204);
    expect((await api.get(`${V}/hrms/announcements/${d.id}`).set(hr.auth)).status).toBe(404);
    expect((await Announcement.findById(d.id).setOptions({ ...X, withDeleted: true }).lean()).deletedAt).toBeTruthy();
    // An archived post that was never published comes back as a draft.
    const e = ok(await post(hr, { title: 'Never sent', body: 'Archived before it went out.', category: 'circular' }), 201);
    await api.post(`${V}/hrms/announcements/${e.id}/archive`).set(hr.auth).send();
    expect(ok(await api.post(`${V}/hrms/announcements/${e.id}/restore`).set(hr.auth).send()).status).toBe('draft');
  });

  it('is for every employee, chosen branches or chosen people, and widening it tells only the people added', async () => {
    const b = await publish({ title: 'North branch meeting', audience: { mode: 'branches', branchIds: [north] } });
    expect(b.audience.branches).toEqual([{ id: north, name: 'North' }]);
    expect(b.told).toMatchObject({ audience: 2, notified: 2 });
    for (const who of [mgr, sales]) expect(await feedIds(who), who.email).toContain(b.id);
    for (const who of [tech, staff, finance, admin, hr]) {
      expect(await feedIds(who), who.email).not.toContain(b.id);
      expect((await api.get(`${V}/hrms/my/updates/${b.id}`).set(who.auth)).status, who.email).toBe(404);
      expect(await told(who, b.id), who.email).toHaveLength(0);
    }
    // Widen it to the South branch: Tech (South) hears now, the North people are not told twice.
    const wider = ok(await api.patch(`${V}/hrms/announcements/${b.id}`).set(hr.auth).send({ audience: { mode: 'branches', branchIds: [north, south] } }));
    expect(wider.told).toMatchObject({ audience: 1, notified: 1 });
    expect(await told(tech, b.id)).toHaveLength(1);
    expect(await told(sales, b.id)).toHaveLength(1);
    expect(await feedIds(tech)).toContain(b.id);

    const p = await publish({ title: 'For two people', audience: { mode: 'people', userIds: [staff.id, finance.id] } });
    expect(p.audience.people.map((x) => x.name).sort()).toEqual([`finance ${finance.email.match(/finance(\d+)/)[1]}`, `staff ${staff.email.match(/staff(\d+)/)[1]}`].sort());
    expect(p.told).toMatchObject({ audience: 2, notified: 2 });
    for (const who of [staff, finance]) expect(await feedIds(who), who.email).toContain(p.id);
    for (const who of [mgr, sales, tech, admin]) expect(await feedIds(who), who.email).not.toContain(p.id);

    // The audience is checked: something to choose, and only this company's own branches and people.
    const other = await newOrg('Elsewhere');
    const theirBranch = ok(await api.post(`${V}/branches`).set(other.auth).send({ name: 'Theirs' }), 201).id;
    const base = { title: 'Bad audience', body: 'Nobody should get this.', category: 'circular' };
    expect((await post(hr, { ...base, audience: { mode: 'branches', branchIds: [] } })).status).toBe(422);
    expect((await post(hr, { ...base, audience: { mode: 'people' } })).status).toBe(422);
    expect((await post(hr, { ...base, audience: { mode: 'everyone' } })).status).toBe(422);
    const foreignBranch = await post(hr, { ...base, audience: { mode: 'branches', branchIds: [theirBranch] } });
    expect(foreignBranch.status).toBe(400);
    expect(foreignBranch.body.error.message).toMatch(/your own branches/i);
    const foreignPerson = await post(hr, { ...base, audience: { mode: 'people', userIds: [other.user.id] } });
    expect(foreignPerson.status).toBe(400);
    expect(foreignPerson.body.error.message).toMatch(/work in your company/i);
    // A branch nobody works in: publishing now is refused rather than going out to no one.
    const empty = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Empty branch' }), 201).id;
    const none = await post(hr, { ...base, audience: { mode: 'branches', branchIds: [empty] }, publish: 'now' });
    expect(none.status).toBe(400);
    expect(none.body.error.message).toMatch(/Nobody is in this audience/);
  });

  it('a person who loses hrms.self, or is disabled, is neither told nor counted', async () => {
    const o2 = await newOrg('Counted');
    await setOrgPlan(o2, 'enterprise');
    const h = await addMember(o2, 'hr');
    const a = await addMember(o2, 'staff');
    const b = await addMember(o2, 'staff');
    const p = ok(await post(h, { title: 'Counting', body: 'Who is counted.', category: 'circular', publish: 'now' }), 201);
    expect(p.stats.audience).toBe(4); // the Super Admin, HR and the two staff
    const base = (await api.get(`${V}/users/${a.id}/features`).set(o2.auth)).body.data;
    ok(await api.put(`${V}/users/${a.id}/features`).set(o2.auth).send({ permissions: base.effective.filter((x) => x !== 'hrms.self') }));
    expect((await api.get(`${V}/hrms/my/updates`).set(a.auth)).status).toBe(403);
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(h.auth)).stats.audience).toBe(3);
    ok(await api.patch(`${V}/users/${b.id}`).set(o2.auth).send({ status: 'disabled' }));
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(h.auth)).stats.audience).toBe(2);
    // A person added later is in "every employee" and sees what is live.
    const c = await addMember(o2, 'staff');
    expect(await feedIds(c)).toEqual([p.id]);
  });
});

describe('scheduling, expiry and the job', () => {
  it('a scheduled post is HR’s until its time; the job publishes it once and tells its audience once', async () => {
    const at = inHours(2);
    const s = ok(await post(hr, { title: 'Annual day', body: 'Greetings on the annual day.', category: 'festival', publish: 'later', publishAt: iso(at) }), 201);
    expect(s).toMatchObject({ status: 'scheduled', state: 'scheduled' });
    expect(new Date(s.publishAt).getTime()).toBe(at.getTime());
    expect(await feedIds(sales)).not.toContain(s.id);
    expect((await api.get(`${V}/hrms/my/updates/${s.id}`).set(sales.auth)).status).toBe(404);
    // Before its time the job leaves it; at its time it goes out, once.
    expect((await jobAt(new Date())).posts.published).toBe(0);
    expect((await Announcement.findById(s.id).setOptions(X).lean()).status).toBe('scheduled');
    const later = new Date(at.getTime() + 60_000);
    const [a, b] = await Promise.all([jobAt(later), jobAt(later)]);
    expect(a.posts.published + b.posts.published).toBe(1);
    expect((await Announcement.findById(s.id).setOptions(X).lean())).toMatchObject({ status: 'published', publishAt: null });
    expect(await feedIds(sales)).toContain(s.id);
    for (const who of [admin, hr, mgr, sales, tech, staff, finance]) {
      // The author is not told of a post that went out under their name.
      expect(await told(who, s.id), who.email).toHaveLength(who.id === hr.id ? 0 : 1);
    }
    expect((await jobAt(new Date(later.getTime() + 60_000))).posts.published).toBe(0);
    expect(await told(sales, s.id)).toHaveLength(1);
    expect((await AuditLog.find({ tenantId, entityId: s.id, action: 'hrms.announcement.publish' }).setOptions(X).lean())).toHaveLength(1);
  });

  it('scheduling is checked; a scheduled post can be taken back to a draft, rescheduled or published at once', async () => {
    const base = { title: 'Later', body: 'Goes out later.', category: 'circular' };
    expect((await post(hr, { ...base, publish: 'later', publishAt: iso(inHours(-1)) })).status).toBe(400);
    expect((await post(hr, { ...base, publish: 'later', publishAt: iso(new Date(Date.now() + 400 * 864e5)) })).status).toBe(400);
    expect((await post(hr, { ...base, publish: 'later' })).status).toBe(400);
    expect((await post(hr, { ...base, publish: 'now', publishAt: iso(inHours(1)) })).status).toBe(400);
    expect((await post(hr, { ...base, publish: 'later', publishAt: '2027-02-30T10:00:00Z' })).status).toBe(422);
    const s = ok(await post(hr, { ...base, publish: 'later', publishAt: iso(inHours(5)) }), 201);
    const draft = ok(await api.post(`${V}/hrms/announcements/${s.id}/unschedule`).set(hr.auth).send());
    expect(draft).toMatchObject({ status: 'draft', publishAt: null });
    expect((await api.post(`${V}/hrms/announcements/${s.id}/unschedule`).set(hr.auth).send()).status).toBe(409);
    const again = ok(await api.post(`${V}/hrms/announcements/${s.id}/publish`).set(hr.auth).send({ at: iso(inHours(6)) }));
    expect(again.status).toBe('scheduled');
    expect((await api.post(`${V}/hrms/announcements/${s.id}/publish`).set(hr.auth).send({ at: iso(inHours(-2)) })).status).toBe(400);
    const now = ok(await api.post(`${V}/hrms/announcements/${s.id}/publish`).set(hr.auth).send({}));
    expect(now).toMatchObject({ status: 'published', told: { notified: 6 } });
    // The job never publishes it again.
    expect((await jobAt(new Date(Date.now() + 7 * 3_600_000))).posts.published).toBe(0);
    expect(await told(sales, s.id)).toHaveLength(1);
  });

  it('a post is shown through its last day; HR sees it as expired afterwards and can extend it', async () => {
    const p = await publish({ title: 'Until tomorrow', expiresOn: ymd(1) });
    expect(p.expiresOn).toBe(ymd(1));
    expect(await feedIds(sales)).toContain(p.id);
    // Its last day was yesterday.
    await Announcement.updateOne({ _id: p.id }, { $set: { expiresOn: ymd(-1) } }).setOptions(X);
    expect(await feedIds(sales)).not.toContain(p.id);
    expect((await api.get(`${V}/hrms/my/updates/${p.id}`).set(sales.auth)).status).toBe(404);
    const row = ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(hr.auth));
    expect(row).toMatchObject({ status: 'published', state: 'expired' });
    const list = ok(await api.get(`${V}/hrms/announcements`).query({ state: 'expired' }).set(hr.auth));
    expect(list.items.map((x) => x.id)).toEqual([p.id]);
    expect(list.counts.expired).toBe(1);
    expect((await api.get(`${V}/hrms/announcements`).query({ state: 'published' }).set(hr.auth)).body.data.items.map((x) => x.id)).not.toContain(p.id);
    // Extending it brings it back; its last day cannot be in the past.
    expect((await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ expiresOn: ymd(-3) })).status).toBe(400);
    expect(ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ expiresOn: ymd(10) })).state).toBe('published');
    expect(await feedIds(sales)).toContain(p.id);
    expect(ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ expiresOn: null })).expiresOn).toBeNull();
    expect((await post(hr, { title: 'Too late', body: 'Already over.', category: 'circular', expiresOn: ymd(-1) })).status).toBe(400);
    // Today is still shown.
    const today = await publish({ title: 'Today only', expiresOn: ymd(0) });
    expect(await feedIds(sales)).toContain(today.id);
  });
});

describe('acknowledgement and who has read what', () => {
  it('tracks who opened and who acknowledged, once each, and tells HR who has not', async () => {
    const p = await publish({ title: 'Sign the new code of conduct', ackRequired: true, category: 'policy' });
    expect(p.stats).toEqual({ audience: 7, viewed: 0, acknowledged: 0, comments: 0 });
    // Acknowledging needs the post to ask for it.
    const plain = await publish({ title: 'No sign-off needed' });
    expect((await api.post(`${V}/hrms/my/updates/${plain.id}/acknowledge`).set(sales.auth)).status).toBe(400);
    // Opening it counts as a view; the feed alone does not.
    expect((await feed(sales)).items.find((x) => x.id === p.id)).toMatchObject({ ackRequired: true, viewed: false, acknowledged: false });
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(hr.auth)).stats.viewed).toBe(0);
    expect(ok(await api.get(`${V}/hrms/my/updates/${p.id}`).set(sales.auth))).toMatchObject({ viewed: true, acknowledged: false });
    ok(await api.get(`${V}/hrms/my/updates/${p.id}`).set(sales.auth));
    ok(await api.get(`${V}/hrms/my/updates/${p.id}`).set(tech.auth));
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(hr.auth)).stats).toMatchObject({ audience: 7, viewed: 2, acknowledged: 0 });
    // The first acknowledgement counts; a second press changes nothing and is audited once.
    const acked = ok(await api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(sales.auth));
    expect(acked).toMatchObject({ acknowledged: true, viewed: true });
    expect(acked.acknowledgedAt).toBeTruthy();
    const again = ok(await api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(sales.auth));
    expect(again.acknowledgedAt).toBe(acked.acknowledgedAt);
    expect(await AuditLog.countDocuments({ tenantId, entityId: p.id, action: 'hrms.announcement.acknowledge' }).setOptions(X)).toBe(1);
    // Acknowledging without having opened it also counts as seen.
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(finance.auth));
    expect(await AnnouncementReceipt.countDocuments({ tenantId, announcementId: p.id, userId: sales.id }).setOptions(X)).toBe(1);

    const list = async (state, extra = {}) => ok(await api.get(`${V}/hrms/announcements/${p.id}/tracking`).query({ state, ...extra }).set(hr.auth));
    const names = (r) => r.items.map((x) => x.id).sort();
    const all = await list();
    expect(all.summary).toEqual({ audience: 7, viewed: 3, acknowledged: 2 });
    expect(all.items).toHaveLength(7);
    expect(names(await list('acknowledged'))).toEqual([sales.id, finance.id].sort());
    expect(names(await list('viewed'))).toEqual([sales.id, tech.id, finance.id].sort());
    expect(names(await list('not_viewed'))).toEqual([admin.id, hr.id, mgr.id, staff.id].sort());
    expect((await list('not_acknowledged')).items).toHaveLength(5);
    const row = (await list('acknowledged')).items.find((x) => x.id === sales.id);
    expect(row.viewedAt).toBeTruthy();
    expect(row.acknowledgedAt).toBe(acked.acknowledgedAt);
    expect(names(await list(undefined, { q: 'finance' }))).toEqual([finance.id]);
    const paged = await api.get(`${V}/hrms/announcements/${p.id}/tracking`).query({ limit: 3 }).set(hr.auth);
    expect(paged.body.data.items).toHaveLength(3);
    expect(paged.body.meta).toMatchObject({ total: 7, pages: 3 });
    expect((await api.get(`${V}/hrms/announcements/${p.id}/tracking`).query({ state: 'unknown' }).set(hr.auth)).status).toBe(422);
  });

  it('"remind them" notifies exactly the people who have not acknowledged, and not again within the hour', async () => {
    const p = await publish({ title: 'Please confirm the new timings', ackRequired: true, priority: 'important' });
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(sales.auth));
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(mgr.auth));
    const r = ok(await api.post(`${V}/hrms/announcements/${p.id}/remind`).set(hr.auth));
    // Seven people, two acknowledged, and HR (who sent it) is not reminded of their own reminder.
    expect(r).toMatchObject({ pending: 5, notified: 4, channels: { app: 4 } });
    expect(r.note).toMatch(/Nothing is emailed/);
    for (const who of [admin, tech, staff, finance]) {
      const n = await told(who, p.id, 'hrms.announcement.reminder');
      expect(n, who.email).toHaveLength(1);
      expect(n[0]).toMatchObject({ title: 'Please acknowledge: Please confirm the new timings', priority: 'important' });
    }
    for (const who of [sales, mgr, hr]) expect(await told(who, p.id, 'hrms.announcement.reminder'), who.email).toHaveLength(0);
    // Again straight away: refused, and nobody gets a second one.
    const soon = await api.post(`${V}/hrms/announcements/${p.id}/remind`).set(hr.auth);
    expect(soon.status).toBe(429);
    expect(soon.body.error).toMatchObject({ code: 'TOO_SOON', details: { nextAt: expect.any(String) } });
    expect(await told(tech, p.id, 'hrms.announcement.reminder')).toHaveLength(1);
    // An hour later it may go again, to the ones still waiting.
    await Announcement.updateOne({ _id: p.id }, { $set: { remindedAt: new Date(Date.now() - 2 * 3_600_000) } }).setOptions(X);
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(tech.auth));
    expect(ok(await api.post(`${V}/hrms/announcements/${p.id}/remind`).set(admin.auth))).toMatchObject({ pending: 4, notified: 3 });
    expect(await told(tech, p.id, 'hrms.announcement.reminder')).toHaveLength(1);
    expect(await told(staff, p.id, 'hrms.announcement.reminder')).toHaveLength(2);
    expect((await AuditLog.find({ tenantId, entityId: p.id, action: 'hrms.announcement.remind' }).setOptions(X).lean())).toHaveLength(2);

    // Nothing to remind: everyone acknowledged, the post asks for nothing, or it is not live.
    const solo = await publish({ title: 'Just you', ackRequired: true, audience: { mode: 'people', userIds: [sales.id] } });
    ok(await api.post(`${V}/hrms/my/updates/${solo.id}/acknowledge`).set(sales.auth));
    const nothing = await api.post(`${V}/hrms/announcements/${solo.id}/remind`).set(hr.auth);
    expect(nothing.status).toBe(400);
    expect(nothing.body.error.message).toMatch(/Everyone has acknowledged/);
    const noAck = await publish({ title: 'Nothing to sign' });
    expect((await api.post(`${V}/hrms/announcements/${noAck.id}/remind`).set(hr.auth)).status).toBe(400);
    const draft = ok(await post(hr, { title: 'A draft', body: 'Not live.', category: 'circular', ackRequired: true }), 201);
    expect((await api.post(`${V}/hrms/announcements/${draft.id}/remind`).set(hr.auth)).status).toBe(400);
    expect(await Announcement.findOne({ _id: draft.id }).setOptions(X).lean().then((x) => x.remindedAt)).toBeNull();
  });

  it('two people acknowledging at once make one acknowledgement each', async () => {
    const p = await publish({ title: 'Race', ackRequired: true });
    await Promise.all([sales, sales, tech, tech, staff].map((who) => api.post(`${V}/hrms/my/updates/${p.id}/acknowledge`).set(who.auth)));
    expect(await AnnouncementReceipt.countDocuments({ tenantId, announcementId: p.id }).setOptions(X)).toBe(3);
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(hr.auth)).stats).toMatchObject({ viewed: 3, acknowledged: 3 });
  });
});

describe('comments', () => {
  it('employees comment while comments are on; the writer or HR removes one', async () => {
    const p = await publish({ title: 'Ideas for the annual day' });
    const c1 = ok(await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(tech.auth).send({ text: 'A cricket match, please.' }), 201);
    expect(c1).toMatchObject({ text: 'A cricket match, please.', mine: true, author: { id: tech.id } });
    const c2 = ok(await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(sales.auth).send({ text: 'Music and food.' }), 201);
    const seen = ok(await api.get(`${V}/hrms/my/updates/${p.id}/comments`).set(sales.auth));
    expect(seen.items.map((c) => [c.text, c.mine])).toEqual([['A cricket match, please.', false], ['Music and food.', true]]);
    expect((await feed(staff)).items.find((x) => x.id === p.id).commentCount).toBe(2);
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(hr.auth)).stats.comments).toBe(2);
    // Someone else’s comment is not theirs to remove (and is not revealed as existing).
    expect((await api.delete(`${V}/hrms/my/updates/${p.id}/comments/${c1.id}`).set(sales.auth)).status).toBe(404);
    expect((await api.delete(`${V}/hrms/my/updates/${p.id}/comments/${c1.id}`).set(tech.auth)).status).toBe(204);
    expect((await api.delete(`${V}/hrms/announcements/${p.id}/comments/${c2.id}`).set(hr.auth)).status).toBe(204);
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}/comments`).set(hr.auth)).items).toEqual([]);
    expect((await AnnouncementComment.findById(c2.id).setOptions({ ...X, withDeleted: true }).lean()).deletedAt).toBeTruthy();
    const actions = (await AuditLog.find({ tenantId, entityId: p.id, action: /comment/ }).setOptions(X).lean()).map((a) => a.action).sort();
    expect(actions).toEqual(['hrms.announcement.comment', 'hrms.announcement.comment', 'hrms.announcement.comment.delete', 'hrms.announcement.comment.delete']);
    // Empty and over-long comments are refused.
    expect((await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(tech.auth).send({ text: '   ' })).status).toBe(422);
    expect((await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(tech.auth).send({ text: 'x'.repeat(1001) })).status).toBe(422);
  });

  it('switching comments off stops new ones and hides the old; they only go on a post the person can read', async () => {
    const p = await publish({ title: 'Closed for comments', commentsEnabled: false });
    expect(p.commentsEnabled).toBe(false);
    const no = await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(tech.auth).send({ text: 'Can I say something?' });
    expect(no.status).toBe(403);
    const q = await publish({ title: 'Open for comments' });
    ok(await api.post(`${V}/hrms/my/updates/${q.id}/comments`).set(tech.auth).send({ text: 'Hello' }), 201);
    ok(await api.patch(`${V}/hrms/announcements/${q.id}`).set(hr.auth).send({ commentsEnabled: false }));
    expect((await feed(tech)).items.find((x) => x.id === q.id)).toMatchObject({ commentsEnabled: false, commentCount: 0 });
    expect((await api.post(`${V}/hrms/my/updates/${q.id}/comments`).set(tech.auth).send({ text: 'Again' })).status).toBe(403);
    expect(ok(await api.get(`${V}/hrms/my/updates/${q.id}/comments`).set(tech.auth)).enabled).toBe(false);
    // A post for the North branch cannot be commented on from the South.
    const b = await publish({ title: 'North only', audience: { mode: 'branches', branchIds: [north] } });
    expect((await api.post(`${V}/hrms/my/updates/${b.id}/comments`).set(tech.auth).send({ text: 'Hi' })).status).toBe(404);
    expect((await api.get(`${V}/hrms/my/updates/${b.id}/comments`).set(tech.auth)).status).toBe(404);
    const d = ok(await post(hr, { title: 'Draft', body: 'Not out yet.', category: 'circular' }), 201);
    expect((await api.post(`${V}/hrms/my/updates/${d.id}/comments`).set(tech.auth).send({ text: 'Hi' })).status).toBe(404);
  });
});

describe('attachments', () => {
  it('pictures, videos and PDFs go on a post as news files that every reader can open; nothing else does', async () => {
    const up = ok(await upload(hr), 201);
    expect(up).toMatchObject({ purpose: 'news.attachment', mime: 'image/png', url: expect.stringContaining('/files/') });
    const p = await publish({ title: 'With a picture', fileIds: [up.id] });
    expect(p.attachments.map((f) => f.id)).toEqual([up.id]);
    const seen = (await feed(sales)).items.find((x) => x.id === p.id);
    expect(seen.attachments).toHaveLength(1);
    const raw = await api.get(seen.attachments[0].url.replace(/^https?:\/\/[^/]+/, ''));
    expect(raw.status).toBe(200);
    expect(raw.headers['content-type']).toBe('image/png');
    // The file belongs to the post now: it cannot go on a second one.
    const reuse = await post(hr, { title: 'Again', body: 'Same picture.', category: 'circular', fileIds: [up.id] });
    expect(reuse.status).toBe(400);
    expect(reuse.body.error.message).toMatch(/already attached/);
    // A PDF and a video are fine; a spreadsheet or a text file is not; someone else’s upload is not yours to attach.
    const pdf = ok(await upload(hr, { type: 'application/pdf', name: 'notice.pdf', data: Buffer.from('%PDF-1.4 notice') }), 201);
    const video = ok(await upload(hr, { type: 'video/mp4', name: 'clip.mp4', data: Buffer.from('not really a video') }), 201);
    expect(ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ fileIds: [up.id, pdf.id, video.id] })).attachments).toHaveLength(3);
    const csv = ok(await upload(hr, { type: 'text/csv', name: 'list.csv', data: Buffer.from('a,b\n1,2') }), 201);
    const wrongKind = await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ fileIds: [up.id, csv.id] });
    expect(wrongKind.status).toBe(400);
    expect(wrongKind.body.error.message).toMatch(/not a picture, a video or a PDF/);
    const theirs = ok(await upload(admin), 201);
    const notMine = await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ fileIds: [up.id, theirs.id] });
    expect(notMine.status).toBe(400);
    expect(notMine.body.error.message).toMatch(/only attach files you uploaded/);
    const other = ok(await upload(hr, { purpose: 'task.photo' }), 201);
    expect((await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ fileIds: [up.id, other.id] })).status).toBe(400);
    expect((await post(hr, { title: 'Too many', body: 'Eleven files.', category: 'circular', fileIds: Array.from({ length: 11 }, () => up.id) })).status).toBe(422);
    // Taking a file off stops its link from working.
    const link = seen.attachments[0].url.replace(/^https?:\/\/[^/]+/, '');
    ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ fileIds: [pdf.id] }));
    expect((await api.get(link)).status).toBe(404);
    expect((await feed(sales)).items.find((x) => x.id === p.id).attachments.map((f) => f.id)).toEqual([pdf.id]);
  });

  it('only HR uploads news files', async () => {
    for (const who of [sales, tech, staff, finance, mgr]) expect((await upload(who)).status, who.email).toBe(403);
    expect((await upload(admin)).status).toBe(201);
    expect((await upload(hr)).status).toBe(201);
  });
});

describe('events', () => {
  it('HR invites, employees answer, HR sees who is coming', async () => {
    const e = await event({ name: 'Annual lunch', remindMinutes: [1440, 60] });
    expect(e).toMatchObject({ status: 'published', state: 'upcoming', place: 'Head Office', stats: { invited: 7, attending: 0, notAttending: 0, pending: 7 }, told: { invited: 7, notified: 6 } });
    expect(e.reminders.map((r) => [r.minutes, r.sentAt, r.skipped])).toEqual([[1440, null, false], [60, null, false]]);
    for (const who of [admin, mgr, sales, tech, staff, finance]) {
      const n = await told(who, e.id, 'hrms.event.invite');
      expect(n, who.email).toHaveLength(1);
      expect(n[0]).toMatchObject({ title: 'You are invited: Annual lunch', link: `/hrms/events?event=${e.id}` });
      expect(n[0].body).toMatch(/Head Office/);
    }
    // Everyone is pending until they answer.
    expect(await myEvent(sales, e.id)).toMatchObject({ myResponse: 'pending', canRespond: true, attendingCount: 0, state: 'upcoming' });
    const yes = ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'attending' }));
    expect(yes).toMatchObject({ myResponse: 'attending', attendingCount: 1 });
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(tech.auth).send({ response: 'not_attending', note: 'On a site visit' }));
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(staff.auth).send({ response: 'attending' }));
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(staff.auth).send({ response: 'pending' }));
    // Changing the answer replaces it; there is one answer per person.
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'not_attending' }));
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'attending' }));
    expect(await EventResponse.countDocuments({ tenantId, eventId: e.id }).setOptions(X)).toBe(3);
    expect(await myEvent(tech, e.id)).toMatchObject({ myResponse: 'not_attending', myNote: 'On a site visit' });
    expect((await ok(await api.get(`${V}/hrms/events/${e.id}`).set(hr.auth))).stats).toEqual({ invited: 7, attending: 1, notAttending: 1, pending: 5, attended: 0, absent: 0 });
    const by = async (response) => ok(await api.get(`${V}/hrms/events/${e.id}/invitees`).query({ response }).set(hr.auth));
    expect((await by('attending')).items.map((x) => x.id)).toEqual([sales.id]);
    expect((await by('not_attending')).items).toEqual([expect.objectContaining({ id: tech.id, note: 'On a site visit', response: 'not_attending' })]);
    expect((await by('pending')).items).toHaveLength(5);
    expect((await by()).items).toHaveLength(7);
    // An employee’s list shows upcoming events with their answer, and can narrow by it.
    const mine = ok(await api.get(`${V}/hrms/my/events`).set(sales.auth));
    expect(mine.items.map((x) => [x.id, x.myResponse])).toEqual([[e.id, 'attending']]);
    expect(ok(await api.get(`${V}/hrms/my/events`).query({ response: 'not_attending' }).set(sales.auth)).items).toEqual([]);
    expect(ok(await api.get(`${V}/hrms/my/events`).query({ response: 'pending' }).set(finance.auth)).items.map((x) => x.id)).toEqual([e.id]);
    expect(ok(await api.get(`${V}/hrms/my/events`).query({ state: 'past' }).set(sales.auth)).items).toEqual([]);
    // Others’ answers are not shown to employees.
    expect(JSON.stringify(await myEvent(sales, e.id))).not.toMatch(/On a site visit/);
    expect((await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'maybe' })).status).toBe(422);
    const actions = (await AuditLog.find({ tenantId, entityId: e.id }).setOptions(X).lean()).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['hrms.event.create', 'hrms.event.rsvp']));
  });

  it('is for everyone, chosen branches or chosen people; a draft and a scheduled event are HR’s alone', async () => {
    const e = await event({ name: 'North training', audience: { mode: 'branches', branchIds: [north] } });
    expect(e.told).toMatchObject({ invited: 2, notified: 2 });
    for (const who of [mgr, sales]) expect((await api.get(`${V}/hrms/my/events/${e.id}`).set(who.auth)).status, who.email).toBe(200);
    for (const who of [tech, staff, finance, admin, hr]) {
      expect((await api.get(`${V}/hrms/my/events/${e.id}`).set(who.auth)).status, who.email).toBe(404);
      expect((await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(who.auth).send({ response: 'attending' })).status, who.email).toBe(404);
      expect(ok(await api.get(`${V}/hrms/my/events`).set(who.auth)).items.map((x) => x.id), who.email).not.toContain(e.id);
    }
    const d = await event({ name: 'Only a draft', publish: 'draft' });
    const s = await event({ name: 'Scheduled', publish: 'later', publishAt: iso(inHours(5)) });
    expect([d.status, s.status]).toEqual(['draft', 'scheduled']);
    for (const id of [d.id, s.id]) {
      expect((await api.get(`${V}/hrms/my/events/${id}`).set(sales.auth)).status).toBe(404);
      expect((await api.put(`${V}/hrms/my/events/${id}/rsvp`).set(sales.auth).send({ response: 'attending' })).status).toBe(404);
    }
    expect(ok(await api.get(`${V}/hrms/my/events`).set(sales.auth)).items.map((x) => x.id)).not.toEqual(expect.arrayContaining([d.id, s.id]));
    const people = await event({ name: 'For two', audience: { mode: 'people', userIds: [staff.id, tech.id] } });
    expect(people.told).toMatchObject({ invited: 2, notified: 2 });
    expect((await api.get(`${V}/hrms/my/events/${people.id}`).set(sales.auth)).status).toBe(404);
  });

  it('is checked: the start is in the future, the end after it, the reminders sensible', async () => {
    const base = { name: 'Checks', startsAt: iso(inHours(30)) };
    const bad = (extra) => api.post(`${V}/hrms/events`).set(hr.auth).send({ ...base, ...extra });
    expect((await bad({ startsAt: iso(inHours(-1)) })).status).toBe(400);
    expect((await bad({ endsAt: iso(inHours(29)) })).status).toBe(400);
    expect((await bad({ endsAt: iso(inHours(24 * 40)) })).status).toBe(400);
    expect((await bad({ remindMinutes: [2] })).status).toBe(400);
    expect((await bad({ remindMinutes: [30 * 24 * 60] })).status).toBe(400);
    expect((await bad({ remindMinutes: [10, 20, 30, 40] })).status).toBe(422);
    expect((await bad({ name: 'ab' })).status).toBe(422);
    expect((await bad({ startsAt: '2027-02-30T10:00:00Z' })).status).toBe(422);
    expect((await bad({ startsAt: 'soon' })).status).toBe(422);
    expect((await bad({ publish: 'later' })).status).toBe(400);
    expect((await bad({ publish: 'later', publishAt: iso(inHours(40)) })).status).toBe(400); // after it starts
    expect((await bad({ publish: 'now', publishAt: iso(inHours(2)) })).status).toBe(400);
    expect((await bad({ imageFileId: 'nope' })).status).toBe(422);
    const doc = ok(await upload(hr, { type: 'application/pdf', name: 'x.pdf', data: Buffer.from('%PDF-1.4') }), 201);
    expect((await bad({ imageFileId: doc.id })).status).toBe(400); // an invitation picture is a picture
    // No reminders at all is allowed; the default is one a day before.
    expect((ok(await bad({ remindMinutes: [] }), 201)).reminders).toEqual([]);
    expect((ok(await bad({}), 201)).reminders.map((r) => r.minutes)).toEqual([1440]);
  });

  it('an invitation picture is shown to invitees; replacing it stops the old link', async () => {
    const pic = ok(await upload(hr, { purpose: 'news.event' }), 201);
    const e = await event({ name: 'With an invitation', imageFileId: pic.id });
    expect(e.image).toMatchObject({ id: pic.id });
    expect((await myEvent(sales, e.id)).image.id).toBe(pic.id);
    const link = pic.url.replace(/^https?:\/\/[^/]+/, '');
    expect((await api.get(link)).status).toBe(200);
    const pic2 = ok(await upload(hr, { purpose: 'news.event' }), 201);
    expect(ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ imageFileId: pic2.id })).image.id).toBe(pic2.id);
    expect((await api.get(link)).status).toBe(404);
    expect(ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ imageFileId: null })).image).toBeNull();
  });

  it('moving an event tells the people still coming and rebuilds its reminders; cancelling tells them and closes it', async () => {
    const e = await event({ name: 'Moving day', remindMinutes: [1440], startsAt: iso(inHours(100)) });
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(tech.auth).send({ response: 'not_attending' }));
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'attending' }));
    const moved = ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ startsAt: iso(inHours(200)), place: 'The terrace' }));
    expect(moved).toMatchObject({ place: 'The terrace', told: { moved: 5 } });
    expect(new Date(moved.reminders[0].at).getTime()).toBe(new Date(moved.startsAt).getTime() - 1440 * 60_000);
    expect(await told(sales, e.id, 'hrms.event.update')).toHaveLength(1);
    expect(await told(tech, e.id, 'hrms.event.update')).toHaveLength(0); // said they are not coming
    expect((await told(sales, e.id, 'hrms.event.update'))[0]).toMatchObject({ title: 'Changed: Moving day' });
    // A change that is not of time or place tells no one.
    ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ description: 'Bring a friend.' }));
    expect(await told(sales, e.id, 'hrms.event.update')).toHaveLength(1);
    // Widening the audience invites only the people added.
    const narrow = await event({ name: 'Growing', audience: { mode: 'branches', branchIds: [north] } });
    const grown = ok(await api.patch(`${V}/hrms/events/${narrow.id}`).set(hr.auth).send({ audience: { mode: 'branches', branchIds: [north, south] } }));
    expect(grown.told.invited).toMatchObject({ invited: 1, notified: 1 });
    expect(await told(tech, narrow.id, 'hrms.event.invite')).toHaveLength(1);
    expect(await told(sales, narrow.id, 'hrms.event.invite')).toHaveLength(1);

    const cancelled = ok(await api.post(`${V}/hrms/events/${e.id}/cancel`).set(hr.auth).send({ reason: 'The venue is not free' }));
    expect(cancelled).toMatchObject({ status: 'cancelled', state: 'cancelled', cancelReason: 'The venue is not free', told: { notified: 5 } });
    expect((await told(sales, e.id, 'hrms.event.cancel'))[0]).toMatchObject({ title: 'Cancelled: Moving day', body: 'The venue is not free' });
    expect(await told(tech, e.id, 'hrms.event.cancel')).toHaveLength(0);
    expect(await myEvent(sales, e.id)).toMatchObject({ status: 'cancelled', state: 'cancelled', cancelReason: 'The venue is not free', canRespond: false });
    expect((await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'attending' })).status).toBe(400);
    expect((await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ name: 'Renamed' })).status).toBe(409);
    expect((await api.post(`${V}/hrms/events/${e.id}/cancel`).set(hr.auth).send({})).status).toBe(409);
    const restoredFromArchive = ok(await api.post(`${V}/hrms/events/${e.id}/archive`).set(hr.auth).send());
    expect(restoredFromArchive.status).toBe('archived');
    expect((await api.get(`${V}/hrms/my/events/${e.id}`).set(sales.auth)).status).toBe(404);
    expect(ok(await api.post(`${V}/hrms/events/${e.id}/restore`).set(hr.auth).send()).status).toBe('cancelled');
  });

  it('HR marks who came once the event has started, adds photographs afterwards, and employees see them', async () => {
    const e = await event({ name: 'Training day', startsAt: iso(inHours(5)), endsAt: iso(inHours(8)), audience: { mode: 'branches', branchIds: [north] } });
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'attending' }));
    // Not before it starts.
    const mark = (marks) => api.put(`${V}/hrms/events/${e.id}/attendance`).set(hr.auth).send({ marks });
    expect((await mark([{ userId: sales.id, attended: true }])).status).toBe(400);
    const pic = ok(await upload(hr, { purpose: 'news.photo' }), 201);
    expect((await api.post(`${V}/hrms/events/${e.id}/photos`).set(hr.auth).send({ fileIds: [pic.id] })).status).toBe(400);
    // It started an hour ago and runs for two more.
    await CompanyEvent.updateOne({ _id: e.id }, { $set: { startsAt: inHours(-1), closesAt: inHours(2) } }).setOptions(X);
    const first = ok(await mark([{ userId: sales.id, attended: true }, { userId: mgr.id, attended: false }]));
    expect(first.summary).toMatchObject({ invited: 2, attended: 1, absent: 1, attending: 1 });
    // Marking never changes an answer; a mark can be cleared; only invitees are marked.
    expect((await by(e.id, 'attending')).items.map((x) => [x.id, x.attended])).toEqual([[sales.id, true]]);
    expect(ok(await mark([{ userId: sales.id, attended: null }])).summary).toMatchObject({ attended: 0, absent: 1 });
    expect((await mark([{ userId: tech.id, attended: true }])).status).toBe(400);
    expect((await mark([])).status).toBe(422);
    expect((await by(e.id, undefined, { attended: 'no' })).items.map((x) => x.id)).toEqual([mgr.id]);
    expect((await by(e.id, undefined, { attended: 'unmarked' })).items.map((x) => x.id)).toEqual([sales.id]);
    // A draft has nobody to mark.
    const d = await event({ name: 'Draft', publish: 'draft' });
    expect((await api.put(`${V}/hrms/events/${d.id}/attendance`).set(hr.auth).send({ marks: [{ userId: sales.id, attended: true }] })).status).toBe(409);

    // Photographs: pictures only, the caller’s own uploads, shown to the invitees.
    const withPhoto = ok(await api.post(`${V}/hrms/events/${e.id}/photos`).set(hr.auth).send({ fileIds: [pic.id] }), 201);
    expect(withPhoto.photos.map((f) => f.id)).toEqual([pic.id]);
    expect((await myEvent(sales, e.id)).photos.map((f) => f.id)).toEqual([pic.id]);
    const pdf = ok(await upload(hr, { type: 'application/pdf', name: 'x.pdf', data: Buffer.from('%PDF-1.4'), purpose: 'news.photo' }), 201);
    expect((await api.post(`${V}/hrms/events/${e.id}/photos`).set(hr.auth).send({ fileIds: [pdf.id] })).status).toBe(400);
    const link = pic.url.replace(/^https?:\/\/[^/]+/, '');
    expect((await api.get(link)).status).toBe(200);
    expect(ok(await api.delete(`${V}/hrms/events/${e.id}/photos/${pic.id}`).set(hr.auth)).photos).toEqual([]);
    expect((await api.get(link)).status).toBe(404);
    expect((await api.delete(`${V}/hrms/events/${e.id}/photos/${pic.id}`).set(hr.auth)).status).toBe(404);
    // Once it is over: no more answers and no edits, but the past list has it.
    await CompanyEvent.updateOne({ _id: e.id }, { $set: { closesAt: inHours(-1) } }).setOptions(X);
    expect((await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'not_attending' })).status).toBe(400);
    expect((await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ name: 'Renamed' })).status).toBe(409);
    expect(ok(await api.get(`${V}/hrms/my/events`).query({ state: 'past' }).set(sales.auth)).items.map((x) => x.id)).toEqual([e.id]);
    expect(ok(await api.get(`${V}/hrms/events`).query({ state: 'past' }).set(hr.auth)).items.map((x) => x.id)).toContain(e.id);
  });

  it('the job sends the invitations of a scheduled event at its time, once', async () => {
    const at = inHours(3);
    const e = await event({ name: 'Scheduled party', startsAt: iso(inHours(30)), publish: 'later', publishAt: iso(at) });
    expect(e.status).toBe('scheduled');
    expect((await jobAt(new Date())).events.published).toBe(0);
    expect(await told(sales, e.id)).toHaveLength(0);
    const later = new Date(at.getTime() + 60_000);
    const [a, b] = await Promise.all([jobAt(later), jobAt(later)]);
    expect(a.events.published + b.events.published).toBe(1);
    expect(await told(sales, e.id, 'hrms.event.invite')).toHaveLength(1);
    expect(await told(hr, e.id, 'hrms.event.invite')).toHaveLength(0);
    expect((await CompanyEvent.findById(e.id).setOptions(X).lean())).toMatchObject({ status: 'published', publishAt: null });
    expect((await myEvent(sales, e.id)).state).toBe('upcoming');
    // An event whose start came before its invitations could go out falls back to a draft instead of inviting people to the past.
    const missed = await event({ name: 'Missed', startsAt: iso(inHours(30)), publish: 'later', publishAt: iso(inHours(4)) });
    await CompanyEvent.updateOne({ _id: missed.id }, { $set: { startsAt: inHours(-2), closesAt: inHours(-1) } }).setOptions(X);
    await jobAt(new Date(Date.now() + 5 * 3_600_000));
    expect((await CompanyEvent.findById(missed.id).setOptions(X).lean()).status).toBe('draft');
    expect(await told(sales, missed.id)).toHaveLength(0);
  });

  it('the job sends each reminder once, to the people not ruled out, and never one whose time had passed', async () => {
    const start = inHours(26);
    const e = await event({ name: 'Reminded', startsAt: iso(start), remindMinutes: [1440, 60] });
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(tech.auth).send({ response: 'not_attending' }));
    ok(await api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(sales.auth).send({ response: 'attending' }));
    await jobAt(new Date());
    expect(await told(sales, e.id, 'hrms.event.reminder')).toHaveLength(0);
    // A day before: the first reminder, to everyone but the one who declined; twice (two servers) it is sent once.
    const dayBefore = new Date(start.getTime() - 1440 * 60_000 + 30_000);
    await Promise.all([jobAt(dayBefore), jobAt(dayBefore)]);
    const got = await told(sales, e.id, 'hrms.event.reminder');
    expect(got).toHaveLength(1);
    expect(got[0].title).toMatch(/^Reminder: Reminded in 1 day/);
    expect(await told(tech, e.id, 'hrms.event.reminder')).toHaveLength(0);
    expect(await told(staff, e.id, 'hrms.event.reminder')).toHaveLength(1);
    expect(await told(hr, e.id, 'hrms.event.reminder')).toHaveLength(1); // a reminder is not "from" anyone
    await jobAt(new Date(dayBefore.getTime() + 60_000));
    expect(await told(sales, e.id, 'hrms.event.reminder')).toHaveLength(1);
    // An hour before: the second.
    await jobAt(new Date(start.getTime() - 59 * 60_000));
    expect(await told(sales, e.id, 'hrms.event.reminder')).toHaveLength(2);
    // After it starts there are no more.
    await jobAt(new Date(start.getTime() + 60_000));
    expect(await told(sales, e.id, 'hrms.event.reminder')).toHaveLength(2);
    const sent = (await CompanyEvent.findById(e.id).setOptions(X).lean()).reminders.map((r) => Boolean(r.sentAt));
    expect(sent).toEqual([true, true]);

    // An event invited less than a day ahead never sends the day-before reminder; the late server sends only the nearest of two.
    const soon = await event({ name: 'Soon', startsAt: iso(inHours(3)), remindMinutes: [1440, 120, 60] });
    expect(soon.reminders.map((r) => [r.minutes, r.skipped])).toEqual([[1440, true], [120, false], [60, false]]);
    const late = new Date(Date.now() + 150 * 60_000); // 30 minutes before the start: 120 and 60 are both due
    await jobAt(late);
    expect(await told(sales, soon.id, 'hrms.event.reminder')).toHaveLength(1);
    expect((await told(sales, soon.id, 'hrms.event.reminder'))[0].title).toMatch(/Reminder: Soon in 3\d minutes|Reminder: Soon in 1 hour/);
    const reminders = (await CompanyEvent.findById(soon.id).setOptions(X).lean()).reminders.sort((x, y) => y.minutes - x.minutes);
    expect(reminders.map((r) => [r.minutes, Boolean(r.sentAt), r.skipped])).toEqual([[1440, false, true], [120, false, true], [60, true, false]]);
    await jobAt(new Date(late.getTime() + 60_000));
    expect(await told(sales, soon.id, 'hrms.event.reminder')).toHaveLength(1);
  });

  it('only a draft is deleted; HR’s list counts each state; the list can be searched', async () => {
    const d = await event({ name: 'Findable draft party', publish: 'draft' });
    const live = await event({ name: 'Findable live party' });
    expect((await api.delete(`${V}/hrms/events/${live.id}`).set(hr.auth)).status).toBe(409);
    const list = ok(await api.get(`${V}/hrms/events`).query({ q: 'findable' }).set(hr.auth));
    expect(list.items.map((x) => x.id).sort()).toEqual([d.id, live.id].sort());
    const counts = ok(await api.get(`${V}/hrms/events`).set(hr.auth)).counts;
    for (const [k, n] of Object.entries(counts)) {
      expect(ok(await api.get(`${V}/hrms/events`).query({ state: k, limit: 100 }).set(hr.auth)).items.length, k).toBe(n);
    }
    expect((await api.delete(`${V}/hrms/events/${d.id}`).set(hr.auth)).status).toBe(204);
    expect((await api.get(`${V}/hrms/events/${d.id}`).set(hr.auth)).status).toBe(404);
  });
});

describe('the HR landing numbers and the audit history', () => {
  it('the overview counts what is in the data', async () => {
    const o = ok(await api.get(`${V}/hrms/overview`).set(hr.auth));
    const posts = ok(await api.get(`${V}/hrms/announcements`).query({ limit: 100 }).set(hr.auth));
    expect(o.employees.active).toBe(7);
    expect(o.announcements).toMatchObject(posts.counts);
    expect(o.announcements.published).toBeGreaterThan(5);
    const live = posts.items.filter((p) => p.state === 'published');
    expect(o.announcements.pinned).toBe(live.filter((p) => p.pinned).length);
    expect(o.announcements.awaitingAcknowledgement).toBe(live.filter((p) => p.ackRequired && p.stats.acknowledged < p.stats.audience).length);
    const events = ok(await api.get(`${V}/hrms/events`).query({ limit: 100 }).set(hr.auth));
    expect(o.events).toMatchObject(events.counts);
    const upcoming = events.items.filter((e) => e.state === 'upcoming');
    expect(o.events.awaitingReplies).toBe(upcoming.reduce((n, e) => n + e.stats.pending, 0));
    expect(o.events.awaitingReplies).toBeGreaterThan(0);
    expect(o.recent).toHaveLength(5);
    expect(o.recent[0].action).toMatch(/^hrms\./);
    expect(o.recent.map((r) => r.createdAt)).toEqual([...o.recent.map((r) => r.createdAt)].sort().reverse());
    // The Super Admin sees the same.
    expect(ok(await api.get(`${V}/hrms/overview`).set(admin.auth)).announcements.published).toBe(o.announcements.published);
  });

  it('the history lists the HR module’s actions only, newest first, and narrows by action, person, day and words', async () => {
    // Something audited elsewhere must not appear.
    await api.post(`${V}/vacancies`).set(hr.auth).send({ title: 'Technician', type: 'full_time', openings: 1, description: 'Install cameras at sites.' });
    const all = await api.get(`${V}/hrms/audit`).query({ limit: 100 }).set(hr.auth);
    expect(all.status).toBe(200);
    const items = all.body.data.items;
    expect(items.length).toBeGreaterThan(20);
    expect(items.every((a) => a.action.startsWith('hrms.'))).toBe(true);
    expect(items.map((a) => a.createdAt)).toEqual([...items.map((a) => a.createdAt)].sort().reverse());
    expect(all.body.data.actions).toEqual(expect.arrayContaining(['hrms.announcement.create', 'hrms.announcement.publish', 'hrms.event.rsvp']));
    expect(all.body.data.actions.every((a) => a.startsWith('hrms.'))).toBe(true);
    expect(all.body.data.people.map((x) => x.id)).toEqual(expect.arrayContaining([hr.id, sales.id]));
    expect(items[0]).toMatchObject({ summary: expect.any(String), userName: expect.any(String), entity: expect.any(String), createdAt: expect.any(String) });
    // By the kind of action (a prefix), by person, by words, by day.
    const q = async (query) => (await api.get(`${V}/hrms/audit`).query({ limit: 100, ...query }).set(hr.auth)).body.data.items;
    const events = await q({ action: 'hrms.event' });
    expect(events.length).toBeGreaterThan(5);
    expect(events.every((a) => a.action.startsWith('hrms.event.'))).toBe(true);
    expect((await q({ action: 'hrms.announcement.publish' })).every((a) => a.action === 'hrms.announcement.publish')).toBe(true);
    expect((await q({ action: 'hrms.announcement.pub' })).length).toBe(0); // a whole word of the name, not a partial one
    const byTech = await q({ userId: tech.id });
    expect(byTech.length).toBeGreaterThan(0);
    expect(byTech.every((a) => a.userId === tech.id)).toBe(true);
    expect((await q({ q: 'annual lunch' })).every((a) => /annual lunch/i.test(a.summary))).toBe(true);
    expect((await q({ from: ymd(0), to: ymd(0) })).length).toBe(items.length);
    expect(all.body.meta.total).toBeGreaterThanOrEqual(items.length);
    expect(await q({ from: ymd(1) })).toEqual([]);
    expect(await q({ to: ymd(-1) })).toEqual([]);
    const page = await api.get(`${V}/hrms/audit`).query({ limit: 5, page: 2 }).set(hr.auth);
    expect(page.body.data.items).toHaveLength(5);
    expect(page.body.meta).toMatchObject({ page: 2, limit: 5, total: all.body.meta.total });
    expect(page.body.data.items[0].id).toBe(items[5].id);
    for (const bad of [{ action: 'vacancies.create' }, { action: 'hrms.Announcement' }, { from: '2027-02-30' }, { userId: 'nope' }]) {
      expect((await api.get(`${V}/hrms/audit`).query(bad).set(hr.auth)).status, JSON.stringify(bad)).toBe(422);
    }
    expect((await api.get(`${V}/hrms/audit`).query({ from: ymd(2), to: ymd(1) }).set(hr.auth)).status).toBe(400);
    // The Super Admin reads it too.
    expect((await api.get(`${V}/hrms/audit`).set(admin.auth)).status).toBe(200);
  });
});

describe('checks on what HR posts', () => {
  it('names the fields that are wrong', async () => {
    const fields = async (body) => {
      const r = await post(hr, body);
      return { status: r.status, fields: Object.keys(r.body.error?.details?.fieldErrors || {}).sort() };
    };
    const good = { title: 'A good title', body: 'A body that says something.', category: 'circular' };
    expect(await fields({})).toEqual({ status: 422, fields: ['body', 'category', 'title'] });
    expect(await fields({ ...good, title: 'ab' })).toEqual({ status: 422, fields: ['title'] });
    expect(await fields({ ...good, body: 'no' })).toEqual({ status: 422, fields: ['body'] });
    expect(await fields({ ...good, category: 'gossip' })).toEqual({ status: 422, fields: ['category'] });
    expect(await fields({ ...good, priority: 'critical' })).toEqual({ status: 422, fields: ['priority'] });
    expect(await fields({ ...good, expiresOn: '2027-02-30' })).toEqual({ status: 422, fields: ['expiresOn'] });
    expect(await fields({ ...good, expiresOn: '30-01-2027' })).toEqual({ status: 422, fields: ['expiresOn'] });
    expect(await fields({ ...good, fileIds: ['nope'] })).toEqual({ status: 422, fields: ['fileIds'] });
    expect(await fields({ ...good, publish: 'tomorrow' })).toEqual({ status: 422, fields: ['publish'] });
    expect(await fields({ ...good, title: 'x'.repeat(151) })).toEqual({ status: 422, fields: ['title'] });
    expect(await fields({ ...good, body: 'x'.repeat(8001) })).toEqual({ status: 422, fields: ['body'] });
    expect((await post(hr, { ...good, pinned: 'yes' })).status).toBe(422);
    // An empty last day means none.
    expect((ok(await post(hr, { ...good, expiresOn: '' }), 201)).expiresOn).toBeNull();
    // Every category is accepted.
    for (const category of ['company_news', 'management', 'new_product', 'achievement', 'policy', 'festival', 'holiday', 'training', 'event', 'emergency', 'circular']) {
      expect((await post(hr, { ...good, category })).status, category).toBe(201);
    }
    const list = ok(await api.get(`${V}/hrms/announcements`).query({ limit: 1 }).set(hr.auth));
    expect(list.categories).toHaveLength(11);
    expect(list.categories[0]).toEqual({ key: 'company_news', label: 'Company news' });
  });

  it('keeps each company’s posts and events to itself', async () => {
    const other = await newOrg('Neighbour');
    const mine = await publish({ title: 'Ours' });
    const myEvt = await event({ name: 'Our event' });
    const theirs = ok(await post(other, { title: 'Theirs', body: 'Not for you.', category: 'circular', publish: 'now' }), 201);
    expect(ok(await api.get(`${V}/hrms/announcements`).set(other.auth)).items.map((x) => x.id)).toEqual([theirs.id]);
    for (const call of [
      api.get(`${V}/hrms/announcements/${mine.id}`).set(other.auth),
      api.patch(`${V}/hrms/announcements/${mine.id}`).set(other.auth).send({ title: 'Mine now' }),
      api.delete(`${V}/hrms/announcements/${mine.id}`).set(other.auth),
      api.post(`${V}/hrms/announcements/${mine.id}/publish`).set(other.auth).send({}),
      api.post(`${V}/hrms/announcements/${mine.id}/archive`).set(other.auth).send(),
      api.post(`${V}/hrms/announcements/${mine.id}/remind`).set(other.auth),
      api.get(`${V}/hrms/announcements/${mine.id}/tracking`).set(other.auth),
      api.get(`${V}/hrms/announcements/${mine.id}/comments`).set(other.auth),
      api.get(`${V}/hrms/my/updates/${mine.id}`).set(other.auth),
      api.post(`${V}/hrms/my/updates/${mine.id}/acknowledge`).set(other.auth),
      api.get(`${V}/hrms/events/${myEvt.id}`).set(other.auth),
      api.patch(`${V}/hrms/events/${myEvt.id}`).set(other.auth).send({ name: 'Taken' }),
      api.post(`${V}/hrms/events/${myEvt.id}/cancel`).set(other.auth).send({}),
      api.get(`${V}/hrms/events/${myEvt.id}/invitees`).set(other.auth),
      api.put(`${V}/hrms/events/${myEvt.id}/attendance`).set(other.auth).send({ marks: [{ userId: sales.id, attended: true }] }),
      api.get(`${V}/hrms/my/events/${myEvt.id}`).set(other.auth),
      api.put(`${V}/hrms/my/events/${myEvt.id}/rsvp`).set(other.auth).send({ response: 'attending' }),
    ]) {
      const r = await call;
      expect(r.status, `${r.req.method} ${r.req.path}`).toBe(404);
    }
    expect(ok(await api.get(`${V}/hrms/events`).set(other.auth)).items).toEqual([]);
    expect(ok(await api.get(`${V}/hrms/overview`).set(other.auth)).announcements.published).toBe(1);
    expect((await api.get(`${V}/hrms/announcements/not-an-id`).set(hr.auth)).status).toBe(404);
    // Their post did not reach our feed, nor ours theirs.
    expect(await feedIds(sales)).not.toContain(theirs.id);
    expect(await told(other, mine.id)).toHaveLength(0);
    expect(await Notification.countDocuments({ link: new RegExp(theirs.id), userId: sales.id }).setOptions(X)).toBe(0);
    // And the data shows each company only its own.
    expect(await FileObject.countDocuments({ tenantId: other.user.tenantId }).setOptions(X)).toBe(0);
  });
});

import { describe, it, expect, beforeAll, vi } from 'vitest';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import env from '../src/config/env.js';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, FileObject, Notification, User } from '../src/models/index.js';
import { Announcement, AnnouncementComment, CompanyEvent } from '../src/modules/hrms/models.js';
import { runEngagement } from '../src/modules/hrms/jobs.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();

/**
 * An adversarial review of phases H0 and H1: each test is a request that got through (or a write that left no
 * trace) before the fix. Kept apart from hrms-access.test.js and hrms-engage.test.js, which describe the intended behaviour.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const inHours = (h) => new Date(Date.now() + h * 3_600_000);
const iso = (d) => d.toISOString();

let org, admin, hr, sales, tech, staff, finance, mgr, north, south, tenantId;
const post = (who, body) => api.post(`${V}/hrms/announcements`).set(who.auth).send(body);
const publish = async (body = {}) => ok(await post(hr, { title: 'Office timings', body: 'The office opens at nine from Monday.', category: 'company_news', publish: 'now', ...body }), 201);
const upload = (who, { purpose = 'news.attachment', type = 'image/png', name = 'pic.png', data = PNG } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const event = async (body = {}) => ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name: 'Team lunch', description: 'Lunch for everyone.', place: 'Head Office', startsAt: iso(inHours(72)), publish: 'now', ...body }), 201);
const publishedIds = async (who) => ok(await api.get(`${V}/hrms/my/updates`).query({ limit: 100 }).set(who.auth)).items.map((p) => p.id);
const audits = (id, action) => AuditLog.find({ tenantId, entityId: id, action }).sort({ createdAt: 1, _id: 1 }).setOptions(X).lean();

beforeAll(async () => {
  org = await newOrg('Review');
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

describe('the files of news that is not out yet', () => {
  it('GET /files/:id gives an employee no link to a file of a draft, scheduled, archived, expired or other-audience post', async () => {
    const make = async (extra) => {
      const f = ok(await upload(hr), 201);
      const p = await publish({ fileIds: [f.id], ...extra });
      return { f, p };
    };
    const draft = await make({ publish: 'draft' });
    const scheduled = await make({ publish: 'later', publishAt: iso(inHours(2)) });
    const archived = await make({});
    ok(await api.post(`${V}/hrms/announcements/${archived.p.id}/archive`).set(hr.auth).send());
    const expired = await make({ expiresOn: new Date(Date.now() + 5.5 * 36e5 + 864e5).toISOString().slice(0, 10) });
    await Announcement.updateOne({ _id: expired.p.id }, { $set: { expiresOn: '2020-01-01' } }).setOptions(X);
    const elsewhere = await make({ audience: { mode: 'people', userIds: [staff.id] } });
    const live = await make({});
    for (const who of [sales, tech, mgr, finance]) {
      for (const hidden of [draft, scheduled, archived, expired, elsewhere]) {
        const r = await api.get(`${V}/files/${hidden.f.id}`).set(who.auth);
        expect(r.status, `${who.email} ${hidden.p.title}`).toBe(404);
        expect(JSON.stringify(r.body)).not.toMatch(/sig=/);
      }
      expect(ok(await api.get(`${V}/files/${live.f.id}`).set(who.auth)).url).toMatch(/\/raw\?exp=\d+&sig=/);
    }
    // The person it is addressed to opens it; HR and the Super Admin open every one.
    expect(ok(await api.get(`${V}/files/${elsewhere.f.id}`).set(staff.auth)).url).toMatch(/sig=/);
    for (const who of [hr, admin]) {
      for (const x of [draft, scheduled, archived, expired, elsewhere, live]) expect((await api.get(`${V}/files/${x.f.id}`).set(who.auth)).status).toBe(200);
    }
  });

  it('the same for an event: its picture is not found before the invitations go out, nor by someone not invited', async () => {
    const pic = async () => ok(await upload(hr), 201);
    const draftPic = await pic();
    const draft = await event({ publish: 'draft', imageFileId: draftPic.id });
    const elsewherePic = await pic();
    await event({ audience: { mode: 'people', userIds: [staff.id] }, imageFileId: elsewherePic.id });
    const livePic = await pic();
    await event({ imageFileId: livePic.id });
    const archivedPic = await pic();
    const archived = await event({ imageFileId: archivedPic.id });
    ok(await api.post(`${V}/hrms/events/${archived.id}/archive`).set(hr.auth).send());
    for (const who of [sales, tech, mgr, finance]) {
      for (const f of [draftPic, elsewherePic, archivedPic]) expect((await api.get(`${V}/files/${f.id}`).set(who.auth)).status, who.email).toBe(404);
      expect((await api.get(`${V}/files/${livePic.id}`).set(who.auth)).status).toBe(200);
    }
    expect((await api.get(`${V}/files/${elsewherePic.id}`).set(staff.auth)).status).toBe(200);
    expect((await api.get(`${V}/files/${draftPic.id}`).set(hr.auth)).status).toBe(200);
    expect(draft.image.id).toBe(draftPic.id);
  });

  it('a news file on a post is taken off through the post (audited), not by deleting the file', async () => {
    const f = ok(await upload(hr), 201);
    const p = await publish({ fileIds: [f.id] });
    for (const who of [hr, admin, sales]) expect((await api.delete(`${V}/files/${f.id}`).set(who.auth)).status, who.email).toBe(403);
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}`).set(hr.auth)).attachments).toHaveLength(1);
    // Taking it off through the post is audited; a file still on no record can be thrown away by the one who uploaded it.
    ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ fileIds: [] }));
    expect(await audits(p.id, 'hrms.announcement.update')).toHaveLength(1);
    const loose = ok(await upload(hr), 201);
    expect((await api.delete(`${V}/files/${loose.id}`).set(hr.auth)).status).toBe(204);
    expect(await FileObject.countDocuments({ _id: f.id, deletedAt: { $ne: null } }).setOptions({ ...X, withDeleted: true })).toBe(1);
  });
});

describe('every change to a post or an event leaves an audit entry', () => {
  it('a reworded post of the same length, a swapped audience and a swapped attachment are audited', async () => {
    const f1 = ok(await upload(hr), 201);
    const f2 = ok(await upload(hr), 201);
    const p = await publish({ body: 'The meeting is at 10 am sharp.', audience: { mode: 'branches', branchIds: [north] }, fileIds: [f1.id] });
    expect(await audits(p.id, 'hrms.announcement.update')).toHaveLength(0);
    // Same number of characters: "10" became "11".
    ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ body: 'The meeting is at 11 am sharp.' }));
    let rows = await audits(p.id, 'hrms.announcement.update');
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0].changes)).toEqual(['body']);
    // One branch for another: still "1 branch".
    ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ audience: { mode: 'branches', branchIds: [south] } }));
    rows = await audits(p.id, 'hrms.announcement.update');
    expect(rows).toHaveLength(2);
    expect(Object.keys(rows[1].changes)).toEqual(['audience']);
    // One picture for another: still one file.
    ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ fileIds: [f2.id] }));
    rows = await audits(p.id, 'hrms.announcement.update');
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[2].changes)).toEqual(['files']);
    // A save that changes nothing still writes nothing.
    ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ body: 'The meeting is at 11 am sharp.', audience: { mode: 'branches', branchIds: [south] }, fileIds: [f2.id] }));
    expect(await audits(p.id, 'hrms.announcement.update')).toHaveLength(3);
  });

  it('a reworded event of the same length, a swapped audience, a swapped picture and new reminders are audited', async () => {
    const pic1 = ok(await upload(hr), 201);
    const pic2 = ok(await upload(hr), 201);
    const e = await event({ description: 'Lunch at one o clock.', audience: { mode: 'branches', branchIds: [north] }, imageFileId: pic1.id, remindMinutes: [1440] });
    ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ description: 'Lunch at two o clock.' }));
    let rows = await audits(e.id, 'hrms.event.update');
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0].changes)).toEqual(['description']);
    ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ audience: { mode: 'branches', branchIds: [south] } }));
    rows = await audits(e.id, 'hrms.event.update');
    expect(rows).toHaveLength(2);
    expect(Object.keys(rows[1].changes)).toEqual(['audience']);
    ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ imageFileId: pic2.id }));
    rows = await audits(e.id, 'hrms.event.update');
    expect(rows).toHaveLength(3);
    expect(Object.keys(rows[2].changes)).toEqual(['image']);
    ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ remindMinutes: [60] }));
    rows = await audits(e.id, 'hrms.event.update');
    expect(rows).toHaveLength(4);
    expect(Object.keys(rows[3].changes)).toEqual(['reminders']);
    // Nothing changed, nothing written.
    ok(await api.patch(`${V}/hrms/events/${e.id}`).set(hr.auth).send({ description: 'Lunch at two o clock.', remindMinutes: [60] }));
    expect(await audits(e.id, 'hrms.event.update')).toHaveLength(4);
  });
});

describe('comments', () => {
  it('an employee reads no comment of a post whose comments HR has switched off; HR still does', async () => {
    const p = await publish({ title: 'Open at first' });
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(tech.auth).send({ text: 'A rude remark.' }), 201);
    ok(await api.patch(`${V}/hrms/announcements/${p.id}`).set(hr.auth).send({ commentsEnabled: false }));
    const seen = ok(await api.get(`${V}/hrms/my/updates/${p.id}/comments`).set(sales.auth));
    expect(seen).toMatchObject({ enabled: false, items: [] });
    expect(ok(await api.get(`${V}/hrms/announcements/${p.id}/comments`).set(hr.auth)).items).toHaveLength(1);
  });

  it('one person cannot flood a post with comments', async () => {
    const p = await publish({ title: 'Flood target' });
    await AnnouncementComment.insertMany(Array.from({ length: 50 }, (_, i) => ({ tenantId, announcementId: p.id, userId: tech.id, text: `Comment ${i}` })));
    const r = await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(tech.auth).send({ text: 'One more' });
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe('TOO_MANY_COMMENTS');
    // Someone else still can; the writer can again after removing one.
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(sales.auth).send({ text: 'Fine' }), 201);
    const mine = await AnnouncementComment.findOne({ announcementId: p.id, userId: tech.id }).setOptions(X);
    expect((await api.delete(`${V}/hrms/my/updates/${p.id}/comments/${mine.id}`).set(tech.auth)).status).toBe(204);
    ok(await api.post(`${V}/hrms/my/updates/${p.id}/comments`).set(tech.auth).send({ text: 'Back again' }), 201);
  });
});

describe('scheduling races and the job', () => {
  /** Runs `win` (what the job does) right after the route has read the record and before it writes. */
  const losingRace = (Model, win) => {
    const real = Model.findOne.bind(Model);
    return vi.spyOn(Model, 'findOne').mockImplementationOnce((...args) => {
      const q = real(...args);
      return { then: (resolve, reject) => q.then(async (doc) => { await win(doc); return doc; }).then(resolve, reject) };
    });
  };

  it('re-scheduling a post the job has just published does not send it a second time', async () => {
    const p = await publish({ publish: 'later', publishAt: iso(inHours(2)) });
    const spy = losingRace(Announcement, (doc) => Announcement.collection.updateOne({ _id: doc._id }, { $set: { status: 'published', publishedAt: new Date(), publishAt: null } }));
    const r = await api.post(`${V}/hrms/announcements/${p.id}/publish`).set(hr.auth).send({ at: iso(inHours(5)) });
    spy.mockRestore();
    expect(r.status).toBe(409);
    const now = await Announcement.findById(p.id).setOptions(X).lean();
    expect(now.status).toBe('published');
    expect(now.publishAt).toBeNull();
  });

  it('the same for an event whose invitations the job has just sent', async () => {
    const e = await event({ publish: 'later', publishAt: iso(inHours(2)) });
    const spy = losingRace(CompanyEvent, (doc) => CompanyEvent.collection.updateOne({ _id: doc._id }, { $set: { status: 'published', publishedAt: new Date(), publishAt: null } }));
    const r = await api.post(`${V}/hrms/events/${e.id}/publish`).set(hr.auth).send({ at: iso(inHours(5)) });
    spy.mockRestore();
    expect(r.status).toBe(409);
    const now = await CompanyEvent.findById(e.id).setOptions(X).lean();
    expect(now.status).toBe('published');
    expect(now.publishAt).toBeNull();
  });

  it('a step of the job that fails does not stop the others', async () => {
    const e = await event({ name: 'Scheduled for the job', publish: 'later', publishAt: iso(inHours(2)) });
    const spy = vi.spyOn(Announcement, 'find').mockImplementationOnce(() => { throw new Error('the posts step broke'); });
    let result;
    await expect((async () => { result = await runWithTenant(tenantId, () => runEngagement({ tenantId, now: inHours(3) })); })()).resolves.toBeUndefined();
    spy.mockRestore();
    expect(result.posts).toMatchObject({ failed: true });
    expect(result.events.published).toBeGreaterThanOrEqual(1);
    expect((await CompanyEvent.findById(e.id).setOptions(X).lean()).status).toBe('published');
  });
});

describe('who an audience may name', () => {
  it('a partner login is not one of the company’s people', async () => {
    const ghost = await addMember(org, 'staff');
    await User.updateOne({ _id: ghost.id }, { $set: { tradePartnerId: new mongoose.Types.ObjectId() } }).setOptions({ ...X, withPartners: true });
    const r = await post(hr, { title: 'For a vendor', body: 'Not for the vendor.', category: 'circular', audience: { mode: 'people', userIds: [ghost.id] } });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/work in your company/);
  });
});

describe('requests that were tried and are refused (kept so they stay refused)', () => {
  it('a body cannot set what only the server sets: status, publish time, author, view numbers', async () => {
    const forged = { status: 'published', publishedAt: '2020-01-01T00:00:00Z', createdBy: sales.id, archivedAt: '2020-01-01T00:00:00Z', remindedAt: '2020-01-01T00:00:00Z', tenantId: new mongoose.Types.ObjectId().toString(), deletedAt: null };
    const created = ok(await post(hr, { title: 'Forged fields', body: 'Try to publish it by the body.', category: 'circular', ...forged }), 201);
    expect(created).toMatchObject({ status: 'draft', publishedAt: null, archivedAt: null });
    expect(created.author.id).toBe(hr.id);
    expect((await Announcement.findById(created.id).setOptions(X).lean()).tenantId.toString()).toBe(String(tenantId));
    ok(await api.patch(`${V}/hrms/announcements/${created.id}`).set(hr.auth).send({ title: 'Still a draft', ...forged }));
    const row = await Announcement.findById(created.id).setOptions(X).lean();
    expect(row).toMatchObject({ status: 'draft', publishedAt: null, archivedAt: null, remindedAt: null });
    expect(String(row.createdBy)).toBe(hr.id);
    expect(await publishedIds(sales)).not.toContain(created.id);
    const e = await event({ publish: 'draft', status: 'published', createdBy: sales.id, cancelledAt: '2020-01-01T00:00:00Z' });
    expect(e).toMatchObject({ status: 'draft', cancelledAt: null });
  });

  it('another company’s people, branches and files cannot be put on a post or an event', async () => {
    const other = await newOrg('Neighbour');
    await setOrgPlan(other, 'enterprise');
    const theirPerson = await addMember(other, 'staff');
    const theirBranch = ok(await api.post(`${V}/branches`).set(other.auth).send({ name: 'Elsewhere' }), 201).id;
    const theirFile = ok(await upload({ auth: other.auth }), 201);
    const base = { title: 'Crossing over', body: 'Another company’s ids.', category: 'circular' };
    expect((await post(hr, { ...base, audience: { mode: 'people', userIds: [theirPerson.id] } })).status).toBe(400);
    expect((await post(hr, { ...base, audience: { mode: 'branches', branchIds: [theirBranch] } })).status).toBe(400);
    expect((await post(hr, { ...base, fileIds: [theirFile.id] })).status).toBe(400);
    const when = { name: 'Crossing over', startsAt: iso(inHours(48)) };
    expect((await api.post(`${V}/hrms/events`).set(hr.auth).send({ ...when, audience: { mode: 'people', userIds: [theirPerson.id] } })).status).toBe(400);
    expect((await api.post(`${V}/hrms/events`).set(hr.auth).send({ ...when, imageFileId: theirFile.id })).status).toBe(400);
    const mine = await publish({ title: 'Mine' });
    expect((await api.patch(`${V}/hrms/announcements/${mine.id}`).set(hr.auth).send({ audience: { mode: 'people', userIds: [theirPerson.id] } })).status).toBe(400);
  });

  it('search words are text, not patterns; operators and oversized pages are refused', async () => {
    await publish({ title: 'Plain title (a+)+$ here', body: 'A body with (a+)+$ in it.' });
    const hit = ok(await api.get(`${V}/hrms/announcements`).query({ q: '(a+)+$' }).set(hr.auth));
    expect(hit.items.length).toBeGreaterThanOrEqual(1);
    expect(ok(await api.get(`${V}/hrms/my/updates`).query({ q: '.*' }).set(sales.auth)).items).toEqual([]);
    // An operator written into the query string is not read as one: it is ignored (or refused), never run.
    const plainFeed = (await publishedIds(sales)).sort();
    const withOperator = await api.get(`${V}/hrms/my/updates`).query({ q: { $ne: 'zzz' }, limit: 100 }).set(sales.auth);
    expect([200, 422]).toContain(withOperator.status);
    if (withOperator.status === 200) expect(withOperator.body.data.items.map((p) => p.id).sort()).toEqual(plainFeed);
    const drafts = await api.get(`${V}/hrms/announcements?state[$ne]=draft&limit=100`).set(hr.auth);
    expect([200, 422]).toContain(drafts.status);
    expect((await api.get(`${V}/hrms/my/updates?limit=100000`).set(sales.auth)).status).toBe(422);
    expect((await api.get(`${V}/hrms/audit?action=${encodeURIComponent('hrms.(a+)+$')}`).set(hr.auth)).status).toBe(422);
    expect((await api.get(`${V}/hrms/audit?q=${encodeURIComponent('.*')}`).set(hr.auth)).status).toBe(200);
  });
});

describe('a scheduled post that the job reaches after its last day', () => {
  it('is published but nobody is sent a link to what they cannot open', async () => {
    const at = inHours(2);
    const lastDay = new Date(at.getTime() + 5.5 * 36e5).toISOString().slice(0, 10);
    const p = await publish({ title: 'Lapsed before it went out', publish: 'later', publishAt: iso(at), expiresOn: lastDay });
    const result = await runWithTenant(tenantId, () => runEngagement({ tenantId, now: new Date(at.getTime() + 3 * 864e5) }));
    expect(result.posts.published).toBeGreaterThanOrEqual(1);
    expect((await Announcement.findById(p.id).setOptions(X).lean()).status).toBe('published');
    expect(await Notification.countDocuments({ link: new RegExp(p.id) }).setOptions(X)).toBe(0);
    expect((await audits(p.id, 'hrms.announcement.publish'))[0].summary).toMatch(/nobody was told/);
  });
});

describe('times sent without a zone', () => {
  it('are India time, whatever zone the server runs in', async () => {
    const was = process.env.TZ;
    process.env.TZ = 'UTC';
    try {
      const day = new Date(Date.now() + 5.5 * 36e5 + 3 * 864e5).toISOString().slice(0, 10);
      const p = ok(await post(hr, { title: 'No zone given', body: 'Ten in the morning, India time.', category: 'circular', publish: 'later', publishAt: `${day}T10:00` }), 201);
      expect(new Date(p.publishAt).toISOString()).toBe(`${day}T04:30:00.000Z`);
      const e = await event({ publish: 'draft', startsAt: `${day}T15:30`, endsAt: `${day} 17:00:00` });
      expect(new Date(e.startsAt).toISOString()).toBe(`${day}T10:00:00.000Z`);
      expect(new Date(e.endsAt).toISOString()).toBe(`${day}T11:30:00.000Z`);
      // A time with its own zone is taken as written.
      const z = await event({ publish: 'draft', startsAt: `${day}T10:00:00.000Z` });
      expect(new Date(z.startsAt).toISOString()).toBe(`${day}T10:00:00.000Z`);
    } finally {
      if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    }
  });
});

describe('logins that are not staff', () => {
  it('a vendor login and an end customer’s page token reach neither the news files nor the HR routes', async () => {
    const f = ok(await upload(hr), 201);
    const live = await publish({ title: 'Not for outsiders', fileIds: [f.id] });
    // A vendor's portal login (invited by the company, invitation accepted).
    const v = ok(await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Review Vendor', phone: '9840077111' }), 201);
    const invite = ok(await api.post(`${V}/partners/vendor/${v.id}/logins`).set(org.auth).send({ name: 'Vendor Login', email: `vendor.${Date.now()}@example.com` }), 201);
    const accepted = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(invite.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
    const vendor = { Authorization: `Bearer ${accepted.accessToken}` };
    // An end customer's token (the customer pages sign theirs with a key of their own).
    const customer = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Page Customer', phone: '9840077222' }), 201);
    const key = crypto.createHmac('sha256', env.JWT_ACCESS_SECRET).update('mangoflo:end-customer-pages').digest();
    const asCustomer = { Authorization: `Bearer ${jwt.sign({ sub: customer.id, tid: String(tenantId), v: 0 }, key, { algorithm: 'HS256', audience: 'end-customer', expiresIn: '1h' })}` };
    for (const [name, auth] of Object.entries({ vendor, customer: asCustomer })) {
      for (const url of [`/files/${f.id}`, '/hrms/my/updates', `/hrms/my/updates/${live.id}`, '/hrms/announcements', '/hrms/overview', '/hrms/audit']) {
        const r = await api.get(`${V}${url}`).set(auth);
        expect([401, 403], `${name} ${url} → ${r.status}`).toContain(r.status);
        expect(JSON.stringify(r.body)).not.toMatch(/sig=|Not for outsiders/);
      }
      expect([401, 403]).toContain((await api.delete(`${V}/files/${f.id}`).set(auth)).status);
      expect([401, 403]).toContain((await upload({ auth }, { purpose: 'news.attachment' })).status);
    }
  });
});

describe('nobody makes themselves, or anyone else, an HR officer', () => {
  it('a branch admin and HR itself cannot give out the HR role or hrms.manage; only the Super Admin can', async () => {
    const roles = ok(await api.get(`${V}/roles`).set(org.auth)).roles;
    const hrRole = roles.find((r) => r.key === 'hr');
    const victim = await addMember(org, 'sales_executive', { branchId: north });
    for (const who of [mgr, hr]) {
      const r = await api.patch(`${V}/users/${victim.id}`).set(who.auth).send({ roleId: hrRole.id });
      expect(r.status, who.email).toBe(403);
      // Themselves: a branch admin to HR, HR to Super Admin.
      const self = await api.patch(`${V}/users/${who.id}`).set(who.auth).send({ roleId: who === mgr ? hrRole.id : roles.find((r) => r.key === 'tenant_admin').id });
      expect([400, 403, 404], who.email).toContain(self.status);
    }
    expect((await api.put(`${V}/users/${victim.id}/features`).set(mgr.auth).send({ permissions: ['hrms.manage', 'hrms.self'] })).status).toBe(403);
    // HR may tick it for a colleague, but it does nothing: the lock holds whatever is stored.
    const set = await api.put(`${V}/users/${victim.id}/features`).set(hr.auth).send({ permissions: ['hrms.manage', 'hrms.self'] });
    expect([200, 403]).toContain(set.status);
    expect((await api.get(`${V}/hrms/overview`).set(victim.auth)).status).toBe(403);
    // Your own features are not yours to change.
    expect((await api.put(`${V}/users/${sales.id}/features`).set(sales.auth).send({ permissions: ['hrms.manage'] })).status).toBe(403);
    // The Super Admin gives the role, and then the person is HR.
    ok(await api.patch(`${V}/users/${victim.id}`).set(org.auth).send({ roleId: hrRole.id }));
    expect((await api.get(`${V}/hrms/overview`).set(victim.auth)).status).toBe(200);
  });
});

describe('answering an invitation', () => {
  it('writes to the history when the answer changes, not each time the same one is sent', async () => {
    const e = await event({ name: 'Answer twice' });
    const rsvp = (body) => api.put(`${V}/hrms/my/events/${e.id}/rsvp`).set(tech.auth).send(body);
    ok(await rsvp({ response: 'attending' }));
    ok(await rsvp({ response: 'attending' }));
    ok(await rsvp({ response: 'attending' }));
    expect(await audits(e.id, 'hrms.event.rsvp')).toHaveLength(1);
    ok(await rsvp({ response: 'attending', note: 'Vegetarian please' }));
    ok(await rsvp({ response: 'not_attending' }));
    expect(await audits(e.id, 'hrms.event.rsvp')).toHaveLength(3);
    expect(ok(await api.get(`${V}/hrms/my/events/${e.id}`).set(tech.auth)).myResponse).toBe('not_attending');
  });
});

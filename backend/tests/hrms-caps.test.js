import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog, Role, User } from '../src/models/index.js';
import { Announcement } from '../src/modules/hrms/models.js';
import { EmployeeDocument } from '../src/modules/hrms/documents-models.js';
import { AssetRepair, Asset } from '../src/modules/hrms/assets-models.js';
import { COUNT_LIMITS } from '../src/modules/hrms/common.js';
import { REPORT_LIMITS } from '../src/modules/hrms/reports-catalog.js';
import { recipientIds } from '../src/modules/hrms/audience.js';

useTestApp();

/**
 * Closing round, item A4: no number on an HR page is cut short without a word. Where a count is worked out from a capped read, the answer
 * carries `truncated: true` and the `cap`; where the cap only guarded a query, it is gone and the count is exact. Each test lowers the
 * cap (they are plain objects) or plants more records than the old cap, and each was red before its fix.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const post = (who, path, body) => api.post(`${V}${path}`).set(who.auth).send(body || {});

let org, tenantId, hr, staff, staff2, staffRoleId;
const keep = { documentPeople: COUNT_LIMITS.documentPeople, landingPosts: COUNT_LIMITS.landingPosts, audienceRows: REPORT_LIMITS.audienceRows, readRows: REPORT_LIMITS.readRows };
afterEach(() => {
  COUNT_LIMITS.documentPeople = keep.documentPeople;
  COUNT_LIMITS.landingPosts = keep.landingPosts;
  REPORT_LIMITS.audienceRows = keep.audienceRows;
  REPORT_LIMITS.readRows = keep.readRows;
});

beforeAll(async () => {
  org = await newOrg('Caps');
  await setOrgPlan(org, 'enterprise');
  tenantId = new mongoose.Types.ObjectId(org.user.tenantId);
  hr = await addMember(org, 'hr');
  staff = await addMember(org, 'staff');
  staff2 = await addMember(org, 'staff');
  staffRoleId = (await Role.findOne({ tenantId, key: 'staff' }).setOptions(X).lean())._id;
}, 120000);

/** Straight into the database: a crowd of plain employees. */
const crowd = async (n, prefix) => {
  const docs = Array.from({ length: n }, (_, i) => ({ tenantId, name: `${prefix} ${i + 1}`, email: `${prefix.toLowerCase().replace(/\W/g, '')}${i}.${Date.now()}@crowd.example`, roleId: staffRoleId, status: 'active', tradePartnerId: null, passwordHash: 'x' }));
  const res = await User.collection.insertMany(docs);
  return Object.values(res.insertedIds);
};

describe('the landing counts say when they were counted from a capped read', () => {
  it('the employee papers tile: exact and not truncated under the cap, truncated with the cap named over it', async () => {
    const small = ok(await get(hr, '/hrms/overview')).documents;
    expect(small).toMatchObject({ truncated: false, cap: keep.documentPeople });
    const active = await User.countDocuments({ tenantId, status: 'active', tradePartnerId: null }).setOptions(X);
    COUNT_LIMITS.documentPeople = 2;
    expect(active).toBeGreaterThan(2);
    const cut = ok(await get(hr, '/hrms/overview')).documents;
    expect(cut).toMatchObject({ truncated: true, cap: 2 });
    // The count is of the first 2 people, as the answer says: never more than that many people can be missing something.
    expect(cut.employeesMissing).toBeLessThanOrEqual(2);
    // At exactly the cap it is NOT truncated (one more than the cap is read to know).
    COUNT_LIMITS.documentPeople = active;
    expect(ok(await get(hr, '/hrms/overview')).documents).toMatchObject({ truncated: false, cap: active });
  });

  it('the missing-documents report says it too (summary.truncated, summary.cap) and reads the first people by name', async () => {
    expect(ok(await get(hr, '/hrms/documents/missing')).summary).toMatchObject({ truncated: false });
    COUNT_LIMITS.documentPeople = 3;
    const r = ok(await get(hr, '/hrms/documents/missing'));
    expect(r.summary).toMatchObject({ truncated: true, cap: 3, employees: 3 });
  });

  it('the acknowledgement and answer counts say so when more posts and events than the tile reads are live', async () => {
    for (let i = 1; i <= 3; i += 1) ok(await post(hr, '/hrms/announcements', { title: `Please acknowledge ${i}`, body: 'Read and acknowledge.', category: 'circular', publish: 'now', ackRequired: true }), 201);
    for (let i = 1; i <= 3; i += 1) ok(await post(hr, '/hrms/events', { name: `Coming event ${i}`, startsAt: new Date(Date.now() + (24 + i) * 3_600_000).toISOString(), publish: 'now' }), 201);
    const full = ok(await get(hr, '/hrms/overview'));
    expect(full.announcements).toMatchObject({ awaitingAcknowledgement: 3, awaitingTruncated: false, awaitingCap: keep.landingPosts });
    expect(full.events).toMatchObject({ awaitingTruncated: false, awaitingCap: keep.landingPosts });
    const allReplies = full.events.awaitingReplies;
    expect(allReplies).toBeGreaterThan(0);
    COUNT_LIMITS.landingPosts = 2;
    const cut = ok(await get(hr, '/hrms/overview'));
    expect(cut.announcements).toMatchObject({ awaitingAcknowledgement: 2, awaitingTruncated: true, awaitingCap: 2 });
    expect(cut.events).toMatchObject({ awaitingTruncated: true, awaitingCap: 2 });
    expect(cut.events.awaitingReplies).toBeLessThan(allReplies);
    COUNT_LIMITS.landingPosts = 3;
    expect(ok(await get(hr, '/hrms/overview')).announcements).toMatchObject({ awaitingAcknowledgement: 3, awaitingTruncated: false, awaitingCap: 3 });
  });
});

describe('the announcements report says when an audience was counted from its first people', () => {
  it('truncated: true and the cap in the answer, and the rows are counted from that many people', async () => {
    const posts = ok(await get(hr, '/hrms/reports/announcements', { state: 'published' }));
    expect(posts.truncated).toBe(false);
    expect(posts.cap).toBe(keep.readRows);
    const biggest = Math.max(...posts.rows.map((r) => r.audience));
    expect(biggest).toBeGreaterThan(2);
    REPORT_LIMITS.audienceRows = 2;
    const cut = ok(await get(hr, '/hrms/reports/announcements', { state: 'published' }));
    expect(cut.truncated).toBe(true);
    expect(cut.cap).toBe(2);
    for (const r of cut.rows) expect(r.audience).toBeLessThanOrEqual(2);
    // The CSV of a cut report says so in its header too.
    const csv = await api.get(`${V}/hrms/reports/announcements/export`).set(hr.auth).query({ state: 'published' });
    expect(csv.headers['x-truncated']).toBe('true');
    // An audience exactly at the cap is not cut.
    REPORT_LIMITS.audienceRows = biggest;
    const exact = ok(await get(hr, '/hrms/reports/announcements', { state: 'published' }));
    expect(exact.truncated).toBe(false);
  });

  it('the report of the damage kinds says so when more people have left than it reads', async () => {
    const gone = await crowd(3, 'Left');
    await User.collection.updateMany({ _id: { $in: gone } }, { $set: { status: 'disabled' } });
    expect(ok(await get(hr, '/hrms/reports/asset_damage', { kind: 'unreturned' })).truncated).toBe(false);
    REPORT_LIMITS.readRows = 2;
    const cut = ok(await get(hr, '/hrms/reports/asset_damage', { kind: 'unreturned' }));
    expect(cut.truncated).toBe(true);
    expect(cut.cap).toBe(2);
  });
});

describe('caps that only guarded a query are gone: the counts and totals are exact', () => {
  it('the feed counts every post addressed to a person, not the first 5,000', async () => {
    const before = ok(await get(staff, '/hrms/my/updates')).counts;
    const N = 5_050; // more than the old cap
    const docs = Array.from({ length: N }, (_, i) => ({
      tenantId, title: `Bulk post ${i}`, body: 'x', category: 'circular', priority: 'normal', audience: { mode: 'all', branchIds: [], userIds: [] }, status: 'published', publishedAt: new Date(Date.now() - i * 1000),
      pinned: false, expiresOn: null, commentsEnabled: true, ackRequired: i % 2 === 0, fileIds: [], createdBy: hr.id, createdAt: new Date(), updatedAt: new Date(),
    }));
    await Announcement.collection.insertMany(docs);
    const after = ok(await get(staff, '/hrms/my/updates', { limit: 5 })).counts;
    expect(after.unread).toBe(before.unread + N);
    expect(after.needsAck).toBe(before.needsAck + N / 2);
    // The filters are exact as well: their totals equal the counts.
    const unread = await get(staff, '/hrms/my/updates', { only: 'unread', limit: 1 });
    expect(unread.body.meta.total).toBe(after.unread);
    const ack = await get(staff, '/hrms/my/updates', { only: 'ack', limit: 1 });
    expect(ack.body.meta.total).toBe(after.needsAck);
    // Opening one and acknowledging another moves the counts by exactly one each.
    const mine = (await get(staff, '/hrms/my/updates', { only: 'ack', limit: 2 })).body.data.items;
    ok(await post(staff, `/hrms/my/updates/${mine[0].id}/acknowledge`));
    const moved = ok(await get(staff, '/hrms/my/updates', { limit: 1 })).counts;
    expect(moved.needsAck).toBe(after.needsAck - 1);
    expect(moved.unread).toBe(after.unread - 1);
    // Another person is untouched.
    expect(ok(await get(staff2, '/hrms/my/updates', { limit: 1 })).counts.unread).toBe(after.unread);
    await Announcement.collection.deleteMany({ tenantId, title: /^Bulk post / });
  }, 60000);

  it('an audience is every person it is for, not the first 10,000', async () => {
    const before = (await recipientIds(tenantId, { mode: 'all' })).length;
    const N = 10_050;
    await crowd(N, 'Crowd');
    const all = await recipientIds(tenantId, { mode: 'all' });
    expect(all.length).toBe(before + N);
    expect(new Set(all).size).toBe(all.length);
  }, 120000);

  it('a search by name finds every matching person\'s papers and counts them all (more than 500)', async () => {
    const ids = await crowd(520, 'Zedrick');
    const docs = ids.map((id, i) => ({ tenantId, userId: id, type: 'other', title: `Paper ${i}`, status: 'approved', source: 'uploaded', versions: [], currentVersion: 0, createdAt: new Date(), updatedAt: new Date() }));
    await EmployeeDocument.collection.insertMany(docs);
    const r = await get(hr, '/hrms/documents', { q: 'Zedrick', limit: 10 });
    expect(r.status).toBe(200);
    expect(r.body.meta.total).toBe(520);
  }, 60000);

  it('a search of the repairs list finds every matching asset (more than 500)', async () => {
    const assets = Array.from({ length: 520 }, (_, i) => ({ tenantId, assetTag: `AST-Q-${String(i).padStart(4, '0')}`, category: 'laptop', name: `Quokka ${i}`, brand: 'Quokka', status: 'available' }));
    const res = await Asset.collection.insertMany(assets);
    const repairs = Object.values(res.insertedIds).map((assetId, i) => ({ tenantId, assetId, assetTag: `AST-Q-${String(i).padStart(4, '0')}`, issue: 'Screen', status: 'open', raisedAt: new Date(), createdAt: new Date(), updatedAt: new Date() }));
    await AssetRepair.collection.insertMany(repairs);
    const r = await get(hr, '/hrms/assets/repairs', { q: 'Quokka', limit: 10 });
    expect(r.status).toBe(200);
    expect(r.body.meta.total).toBe(520);
  }, 60000);
});

describe('"who last changed" of a setting is not lost behind newer rows of the others', () => {
  it('a setting changed once, long ago, still shows when and by whom after hundreds of newer changes to the others', async () => {
    const old = new Date(Date.now() - 30 * 864e5);
    await AuditLog.collection.insertOne({ tenantId, action: 'hrms.letters.settings', entity: 'HrSettings', summary: 'x', userName: 'Long Ago', createdAt: old, updatedAt: old });
    const rows = Array.from({ length: 260 }, (_, i) => ({ tenantId, action: 'hrms.exit.settings', entity: 'HrSettings', summary: 'x', userName: 'Recent', createdAt: new Date(Date.now() - i * 1000), updatedAt: new Date() }));
    await AuditLog.collection.insertMany(rows);
    const s = ok(await get(hr, '/hrms/policies/settings'));
    const letters = s.sections.find((x) => x.key === 'letters');
    expect(letters.lastChanged).toMatchObject({ by: 'Long Ago' });
    expect(new Date(letters.lastChanged.at).getTime()).toBe(old.getTime());
    expect(s.sections.find((x) => x.key === 'exit_notice').lastChanged).toMatchObject({ by: 'Recent' });
  });
});

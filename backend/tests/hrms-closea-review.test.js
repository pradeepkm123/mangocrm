import { describe, it, expect, beforeAll } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

useTestApp();

/**
 * Closing round, independent review of track A (HR backend leftovers). Each test here was red against the builder's work and is green
 * with the fix named in its describe. Marker words carry the leak: they are looked for where they must not be.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };
const grant = async (o, who, perm) => {
  const base = ok(await api.get(`${V}/users/${who.id}/features`).set(o.auth));
  ok(await api.put(`${V}/users/${who.id}/features`).set(o.auth).send({ permissions: [...base.effective, perm] }));
};
const downloadBackup = async (who, files = false) => {
  const r = await api.get(`${V}/backup/download${files ? '?files=1' : ''}`).set(who.auth).buffer(true).parse(binary);
  expect(r.status).toBe(200);
  return unzipSync(new Uint8Array(r.body));
};
const everything = (z) => {
  const book = z['backup.xlsx'] ? unzipSync(z['backup.xlsx']) : {};
  return [
    Object.keys(z).join('\n'),
    ...Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])),
    ...Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])),
  ].join('\n');
};

// ======================================================================================================
// A5 (backup): a draft, a scheduled and a branch-only post or event must not reach a downloader who is not HR through the backup either
// ======================================================================================================

describe('A5: the backup holds no news or event table for someone who is not HR', () => {
  let org, hr, keeper, staff, post, event;
  beforeAll(async () => {
    org = await newOrg('ClosingBackupNews');
    await setOrgPlan(org, 'enterprise');
    hr = await addMember(org, 'hr');
    keeper = await addMember(org, 'sales_executive');
    await grant(org, keeper, 'settings.manage');
    staff = await addMember(org, 'staff');
    const future = new Date(Date.now() + 5 * 864e5).toISOString();
    ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Quokka draft bonus plan', body: 'Quokkabody draft words', category: 'company_news' }), 201);
    ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Wallaby scheduled layoffs', body: 'Wallabybody scheduled words', category: 'company_news', publish: 'later', publishAt: future }), 201);
    post = ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Numbat published news', body: 'Numbatbody words', category: 'company_news', publish: 'now', ackRequired: true }), 201);
    ok(await api.post(`${V}/hrms/my/updates/${post.id}/acknowledge`).set(staff.auth).send());
    ok(await api.post(`${V}/hrms/my/updates/${post.id}/comments`).set(staff.auth).send({ text: 'Bilby comment words' }), 201);
    ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name: 'Dunnart draft offsite', startsAt: new Date(Date.now() + 9 * 864e5).toISOString() }), 201);
    event = ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name: 'Potoroo picnic', startsAt: new Date(Date.now() + 9 * 864e5).toISOString(), publish: 'now' }), 201);
    const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const up = await api.post(`${V}/files`).set(hr.auth).field('purpose', 'news.post').attach('file', PNG, { filename: 'Quokka-picture.png', contentType: 'image/png' });
    expect(up.status).toBe(201);
    ok(await api.put(`${V}/hrms/my/events/${event.id}/rsvp`).set(staff.auth).send({ response: 'not_attending', note: 'Bettong reason words' }));
  }, 120000);

  it('a person who may manage the settings but is not HR gets none of the words, and the tables are there, empty', async () => {
    const z = await downloadBackup(keeper);
    const all = everything(z);
    for (const w of ['Quokka', 'Wallaby', 'Numbat', 'Bilby', 'Dunnart', 'Potoroo', 'Bettong']) expect(all, w).not.toContain(w);
    for (const table of ['announcements', 'announcementreceipts', 'announcementcomments', 'companyevents', 'eventresponses']) {
      expect(z[`data/${table}.json`], table).toBeTruthy();
      expect(JSON.parse(strFromU8(z[`data/${table}.json`])), table).toEqual([]);
    }
  });

  it('and none of the pictures of news (their names can carry a title)', async () => {
    const z = await downloadBackup(keeper, true);
    expect(Object.keys(z).filter((k) => k.startsWith('files/news.'))).toEqual([]);
    expect(Object.keys(z).join('\n')).not.toContain('Quokka');
  });

  it('HR gets them (the rule is not "never")', async () => {
    const hrKeeper = await addMember(org, 'hr');
    await grant(org, hrKeeper, 'settings.manage');
    const z = await downloadBackup(hrKeeper, true);
    const all = everything(z);
    for (const w of ['Quokka', 'Wallaby', 'Numbat', 'Bilby', 'Dunnart', 'Potoroo']) expect(all, w).toContain(w);
    expect(Object.keys(z).filter((k) => k.startsWith('files/news.post/'))).toHaveLength(1);
  });
});

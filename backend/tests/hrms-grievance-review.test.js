import { describe, it, expect, beforeAll, vi } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog } from '../src/models/index.js';
import { Grievance } from '../src/modules/hrms/grievance-models.js';
import * as socket from '../src/realtime/socket.js';
import { LIMITS } from '../src/modules/hrms/grievance-catalog.js';

useTestApp();

/**
 * The adversarial review of phase H2 (feedback, complaints and grievances): requests that got through the first
 * build and must stay refused. Every word that must not leak carries a marker, and the tests look for the markers
 * where they must not be.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };

/** A company with the people the rules are about. */
async function team(name) {
  const org = await newOrg(name);
  await setOrgPlan(org, 'enterprise');
  const t = { org, tenantId: org.user.tenantId, admin: { ...org, id: org.user.id } };
  for (const k of ['hr1', 'hr2']) t[k] = await addMember(org, 'hr');
  t.sales = await addMember(org, 'sales_executive');
  t.tech = await addMember(org, 'technician');
  t.staff = await addMember(org, 'staff');
  t.clerk = await addMember(org, 'sales_executive');
  return t;
}

const upload = (who, name) => api.post(`${V}/files`).set(who.auth).field('purpose', 'hr.grievance').attach('file', PNG, { filename: name, contentType: 'image/png' });
const submit = async (who, extra) => ok(await api.post(`${V}/hrms/my/feedback`).set(who.auth).send({
  category: 'workplace_complaint', subject: 'The pantry tap leaks', description: 'The tap in the pantry leaks and the floor is wet.', ...extra,
}), 201);
const grant = async (t, who, perm) => {
  const base = ok(await api.get(`${V}/users/${who.id}/features`).set(t.org.auth));
  ok(await api.put(`${V}/users/${who.id}/features`).set(t.org.auth).send({ permissions: [...base.effective, perm] }));
};
const downloadBackup = async (who, files = true) => {
  const r = await api.get(`${V}/backup/download${files ? '?files=1' : ''}`).set(who.auth).buffer(true).parse(binary);
  expect(r.status).toBe(200);
  return unzipSync(new Uint8Array(r.body));
};
const text = (z, name) => (z[name] ? strFromU8(z[name]) : '');
/** Everything in the backup that is text: the tables, the workbook's sheets and the names of the files. */
const everything = (z) => {
  const book = z['backup.xlsx'] ? unzipSync(z['backup.xlsx']) : {};
  return [
    Object.keys(z).join('\n'),
    ...Object.keys(z).filter((k) => k.startsWith('data/')).map((k) => strFromU8(z[k])),
    ...Object.keys(book).filter((k) => k.startsWith('xl/worksheets/')).map((k) => strFromU8(book[k])),
  ].join('\n');
};

// ======================================================================================================
// The backup is a way round the rule: it holds every table of the company
// ======================================================================================================

describe('a backup holds only the tickets, files and traces its downloader may read', () => {
  let T, ordinary, harassment, aboutAdmin, aboutHr;
  beforeAll(async () => {
    T = await team('BackupRule');
    const a = ok(await upload(T.sales, 'narwhal-proof.png'), 201);
    aboutAdmin = await submit(T.sales, { concerns: 'super_admin', subject: 'The pelican about the Super Admin', description: 'The zebra about the Super Admin is long.', fileIds: [a.id] });
    const b = ok(await upload(T.tech, 'ibis-proof.png'), 201);
    harassment = await submit(T.tech, { category: 'harassment', subject: 'The heron remarks', description: 'The lynx remarks in meetings are long.', fileIds: [b.id] });
    aboutHr = await submit(T.staff, { concerns: 'hr', subject: 'The wombat about HR', description: 'The otter about HR is long.' });
    ordinary = await submit(T.clerk, { subject: 'The tapir ordinary tap', description: 'The ordinary tap leaks a lot of water.' });
  });

  it('the Super Admin does not get, in the backup, what the rule hides from them: a ticket about the Super Admin, its file, its trace', async () => {
    const z = await downloadBackup(T.admin);
    const tickets = JSON.parse(text(z, 'data/grievances.json'));
    // Readable to the Super Admin: the ordinary one, the harassment one, the one about HR. Not the one about the Super Admin.
    expect(tickets.map((t) => t.ticketId).sort()).toEqual([ordinary, harassment, aboutHr].map((t) => t.ticketId).sort());
    const all = everything(z);
    for (const hidden of ['pelican', 'zebra', 'narwhal', aboutAdmin.ticketId, aboutAdmin.id]) expect(all, hidden).not.toContain(hidden);
    // What they may read is still in it, files too.
    expect(all).toContain('ibis-proof.png');
    expect(Object.keys(z).some((k) => k.startsWith('files/hr.grievance/') && k.endsWith('ibis-proof.png'))).toBe(true);
    expect(Object.keys(z).some((k) => k.endsWith('narwhal-proof.png'))).toBe(false);
  });

  it('a person who may manage the settings but is not HR gets no ticket, no complaint file and no sender in the backup', async () => {
    const it1 = await addMember(T.org, 'sales_executive');
    await grant(T, it1, 'settings.manage');
    const z = await downloadBackup(it1);
    expect(JSON.parse(text(z, 'data/grievances.json'))).toEqual([]);
    const all = everything(z);
    for (const t of [ordinary, harassment, aboutAdmin, aboutHr]) expect(all, t.ticketId).not.toContain(t.ticketId);
    for (const secret of ['pelican', 'zebra', 'heron', 'lynx', 'wombat', 'otter', 'tapir', 'narwhal', 'ibis']) expect(all, secret).not.toContain(secret);
    expect(Object.keys(z).some((k) => k.startsWith('files/hr.'))).toBe(false);
    // Nothing of the tickets in the notifications, the numbering or the rate counters either.
    expect(text(z, 'data/notifications.json')).not.toContain('hrms.grievance');
    expect(text(z, 'data/counters.json')).not.toContain('grievance-rate');
  });

  it('an HR officer who may manage the settings gets what the rule gives HR: the ordinary ticket and the one about the Super Admin, nothing confidential', async () => {
    const hr = await addMember(T.org, 'hr');
    await grant(T, hr, 'settings.manage');
    const z = await downloadBackup(hr);
    expect(JSON.parse(text(z, 'data/grievances.json')).map((t) => t.ticketId).sort()).toEqual([ordinary, aboutAdmin].map((t) => t.ticketId).sort());
    const all = everything(z);
    for (const hidden of ['heron', 'lynx', 'wombat', 'otter', 'ibis', harassment.ticketId, aboutHr.ticketId]) expect(all, hidden).not.toContain(hidden);
  });
});

// ======================================================================================================
// A read that changes nothing is still a read
// ======================================================================================================

describe('every answer that gives the ticket is recorded before it is given', () => {
  let T, a;
  beforeAll(async () => {
    T = await team('NoopReads');
    a = await submit(T.sales, { subject: 'The marmot request', description: 'The marmot request is a few words long.' });
  });
  const looks = (who) => AuditLog.countDocuments({ tenantId: T.tenantId, entity: 'Grievance', entityId: a.id, userId: who.id }).setOptions(X);

  it('setting the priority it already has, or giving it to whoever has it, leaves a trace like opening it does', async () => {
    const before = await looks(T.hr1);
    const same = await api.patch(`${V}/hrms/grievances/${a.id}`).set(T.hr1.auth).send({ priority: 'medium' });
    expect(same.status).toBe(200);
    expect(same.body.data.description).toContain('marmot');
    expect(await looks(T.hr1)).toBeGreaterThan(before);
    const mid = await looks(T.hr1);
    const nobody = await api.post(`${V}/hrms/grievances/${a.id}/assign`).set(T.hr1.auth).send({ userId: null });
    expect(nobody.status).toBe(200);
    expect(nobody.body.data.description).toContain('marmot');
    expect(await looks(T.hr1)).toBeGreaterThan(mid);
    // Given to someone, and again to the same person.
    ok(await api.post(`${V}/hrms/grievances/${a.id}/assign`).set(T.hr1.auth).send({ userId: T.hr2.id }));
    const after = await looks(T.hr1);
    const again = await api.post(`${V}/hrms/grievances/${a.id}/assign`).set(T.hr1.auth).send({ userId: T.hr2.id });
    expect(again.status).toBe(200);
    expect(await looks(T.hr1)).toBeGreaterThan(after);
  });

  it('and when the look cannot be recorded, the ticket is not given that way either', async () => {
    for (const [method, path, data] of [['patch', `/hrms/grievances/${a.id}`, { priority: 'medium' }], ['post', `/hrms/grievances/${a.id}/assign`, { userId: T.hr2.id }]]) {
      const spy = vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('disk full'));
      const r = await api[method](`${V}${path}`).set(T.hr1.auth).send(data);
      spy.mockRestore();
      expect(r.status, `${method} ${path}`).toBe(503);
      expect(JSON.stringify(r.body)).not.toContain('marmot');
    }
  });
});

// ======================================================================================================
// The trace of an export must not count the tickets that are hidden from the reader
// ======================================================================================================

describe('the trace of an export tells nobody how many tickets there are', () => {
  let T;
  beforeAll(async () => {
    T = await team('ExportTrace');
    await submit(T.sales, { category: 'harassment', subject: 'The first harassment ticket', description: 'The first harassment ticket is long enough.' });
    await submit(T.tech, { category: 'harassment', subject: 'The second harassment ticket', description: 'The second harassment ticket is long enough.' });
    await submit(T.staff, { category: 'confidential_grievance', subject: 'The third confidential ticket', description: 'The third confidential ticket is long enough.' });
    await submit(T.clerk, { subject: 'The ordinary ticket', description: 'The ordinary ticket is long enough to send.' });
  });

  it('HR 2 cannot see the harassment tickets, and the Super Admin\'s export of them tells HR 2 nothing of how many', async () => {
    const r = await api.get(`${V}/hrms/grievances/export`).query({ category: 'harassment' }).set(T.admin.auth);
    expect(r.status).toBe(200);
    expect(r.text.replace(/^\uFEFF/, '').split('\r\n')).toHaveLength(3); // the header and two rows
    // HR 2 sees no harassment ticket at all.
    expect(ok(await api.get(`${V}/hrms/grievances`).query({ category: 'harassment' }).set(T.hr2.auth)).items).toEqual([]);
    const history = ok(await api.get(`${V}/hrms/audit`).query({ action: 'hrms.grievance.export' }).set(T.hr2.auth));
    expect(history.items).toHaveLength(1);
    // Who and when is for the history; the number of tickets is not (it counts what the reader may not see).
    expect(history.items[0].summary).not.toMatch(/\d/);
    expect(history.items[0].changes || {}).not.toHaveProperty('rows');
    const recent = ok(await api.get(`${V}/hrms/overview`).set(T.hr2.auth)).recent.filter((a) => a.action === 'hrms.grievance.export');
    expect(recent).toHaveLength(1);
    expect(recent[0].summary).not.toMatch(/\d/);
    // The Super Admin's own history says the same about HR's export of what HR sees (it holds the ticket about the Super Admin).
    await api.get(`${V}/hrms/grievances/export`).set(T.hr2.auth);
    const forAdmin = ok(await api.get(`${V}/hrms/audit`).query({ action: 'hrms.grievance.export' }).set(T.admin.auth)).items;
    expect(forAdmin).toHaveLength(2);
    for (const row of forAdmin) {
      expect(row.summary).not.toMatch(/\d/);
      expect(row.changes || {}).not.toHaveProperty('rows');
    }
    // The filters are still there for whoever asks who exported what.
    expect(history.items[0].changes).toMatchObject({ filters: { category: 'harassment' } });
  });
});

// ======================================================================================================
// What the sender is shown must not move when only HR's inside work does
// ======================================================================================================

describe('the sender sees no sign of the internal work', () => {
  it('an internal note, a priority and an assignment leave the dates the sender reads as they were', async () => {
    const T = await team('Quiet');
    const a = await submit(T.sales, { subject: 'The quiet request', description: 'The quiet request is a few words long.' });
    const read = async () => ({
      one: ok(await api.get(`${V}/hrms/my/feedback/${a.id}`).set(T.sales.auth)),
      list: ok(await api.get(`${V}/hrms/my/feedback`).set(T.sales.auth)).items[0],
    });
    const before = await read();
    await new Promise((resolve) => setTimeout(resolve, 30));
    ok(await api.post(`${V}/hrms/grievances/${a.id}/note`).set(T.hr1.auth).send({ text: 'An internal note about the ticket' }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    ok(await api.patch(`${V}/hrms/grievances/${a.id}`).set(T.hr1.auth).send({ priority: 'urgent' }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    ok(await api.post(`${V}/hrms/grievances/${a.id}/assign`).set(T.hr1.auth).send({ userId: null }));
    ok(await api.post(`${V}/hrms/grievances/${a.id}/assign`).set(T.hr1.auth).send({ userId: T.hr2.id }));
    const after = await read();
    expect(after.one.updatedAt).toBe(before.one.updatedAt);
    expect(after.list.updatedAt).toBe(before.list.updatedAt);
    expect(after.one.lastActivityAt).toBe(before.one.lastActivityAt);
  });
});

// ======================================================================================================
// Nobody is told over the company-wide channel that a complaint was made
// ======================================================================================================

describe('what is pushed live goes to the people who may know, not to the whole company', () => {
  it('sending a ticket and working it tell the sender and the officers who may see it, never every connected employee', async () => {
    const T = await team('Live');
    const toTenant = vi.spyOn(socket, 'emitToTenant');
    const toUser = vi.spyOn(socket, 'emitToUser');
    try {
      const a = await submit(T.sales, { category: 'harassment', subject: 'The live harassment', description: 'The live harassment ticket is long enough.' });
      ok(await api.post(`${V}/hrms/grievances/${a.id}/reply`).set(T.admin.auth).send({ text: 'A reply for the sender' }));
      ok(await api.post(`${V}/hrms/my/feedback/${a.id}/reply`).set(T.sales.auth).send({ text: 'A reply from the sender' }));
      const company = toTenant.mock.calls.filter(([tenant, event]) => String(tenant) === String(T.tenantId) && event === 'changed');
      expect(company).toEqual([]);
      const told = new Set(toUser.mock.calls.filter(([, event]) => event === 'changed').map(([id]) => String(id)));
      // The sender and the Super Admin, who may read a harassment ticket: nobody else (HR 1, HR 2, the other employees do not).
      expect([...told].sort()).toEqual([T.sales.id, T.admin.id].sort());
    } finally {
      toTenant.mockRestore();
      toUser.mockRestore();
    }
    expect(await Grievance.countDocuments({ tenantId: T.tenantId }).setOptions(X)).toBe(1);
  });
});

// ======================================================================================================
// The list of what is hidden has a size; past it nothing may slip through
// ======================================================================================================

describe('the history never lists a trace of a ticket the reader may not see, however many are hidden', () => {
  it('with more hidden tickets than the filter can name, the history shows no trace of any ticket rather than the ones past the list', async () => {
    const T = await team('ManyHidden');
    const saved = LIMITS.hiddenIds;
    LIMITS.hiddenIds = 2;
    try {
      const hidden = [];
      for (const who of [T.sales, T.tech, T.staff, T.clerk]) hidden.push(await submit(who, { category: 'harassment', subject: 'A harassment ticket', description: 'The harassment ticket is long enough to send.' }));
      for (const t of hidden) ok(await api.get(`${V}/hrms/grievances/${t.id}`).set(T.admin.auth)); // each is opened by the Super Admin: a trace each
      expect(await AuditLog.countDocuments({ tenantId: T.tenantId, entity: 'Grievance', action: 'hrms.grievance.view' }).setOptions(X)).toBe(4);
      // HR 2 reads none of them, and so reads no trace of any.
      expect(ok(await api.get(`${V}/hrms/grievances`).set(T.hr2.auth)).items).toEqual([]);
      const seen = JSON.stringify([
        ok(await api.get(`${V}/hrms/audit`).query({ limit: 100 }).set(T.hr2.auth)),
        ok(await api.get(`${V}/hrms/overview`).set(T.hr2.auth)).recent,
      ]);
      for (const t of hidden) expect(seen, t.ticketId).not.toContain(t.ticketId);
      // The Super Admin, who reads all four, still reads their traces (the list is long enough for what is hidden from them: nothing).
      const own = JSON.stringify(ok(await api.get(`${V}/hrms/audit`).query({ limit: 100 }).set(T.admin.auth)));
      for (const t of hidden) expect(own, t.ticketId).toContain(t.ticketId);
    } finally {
      LIMITS.hiddenIds = saved;
    }
  });
});

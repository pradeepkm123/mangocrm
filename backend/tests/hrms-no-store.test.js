import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import router from '../src/routes/index.js';
import { noStore } from '../src/modules/hrms/no-store.js';

useTestApp();

/**
 * Closing round, item A2: every answer under /hrms is `Cache-Control: private, no-store`, from ONE mount in modules/hrms/index.js that sits
 * before the routes of every area, so a new route cannot forget it. The CSV exports keep their own headers; routes outside /hrms are not changed.
 */
const V = '/api/v1';
const NO_STORE = 'private, no-store';
const NOBODY = '507f1f77bcf86cd799439011';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

let org, hr, admin, staff, finance, post, event;

beforeAll(async () => {
  org = await newOrg('NoStore');
  await setOrgPlan(org, 'enterprise');
  admin = org;
  hr = await addMember(org, 'hr');
  staff = await addMember(org, 'staff');
  finance = await addMember(org, 'finance');
  post = ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Cache check', body: 'A post to read.', category: 'circular', publish: 'now' }), 201);
  event = ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name: 'Cache event', startsAt: new Date(Date.now() + 72 * 3_600_000).toISOString(), publish: 'now' }), 201);
});

describe('the no-store rule is one mount before every HR route', () => {
  const hrmsLayers = () => router.stack.filter((l) => l.route && typeof l.route.path === 'string' && l.route.path.startsWith('/hrms'));

  it('is mounted exactly once, ahead of the first route of every area', () => {
    const mounts = router.stack.map((l, i) => [l, i]).filter(([l]) => l.handle === noStore);
    expect(mounts).toHaveLength(1);
    const at = mounts[0][1];
    const routes = hrmsLayers();
    expect(routes.length).toBeGreaterThan(100);
    const firstRoute = router.stack.indexOf(routes[0]);
    expect(at).toBeLessThan(firstRoute);
    // Nothing of /hrms sits before it, and it is not mounted on a narrower path that would leave an area out.
    for (const l of router.stack.slice(0, at)) expect(l.route?.path || '', 'a route of /hrms before the mount').not.toMatch(/^\/hrms/);
    expect(mounts[0][0].matchers?.[0]?.('/hrms/anything/at/all') ?? mounts[0][0].match?.('/hrms/anything/at/all')).toBeTruthy();
  });

  it('no area mounts its own copy (a second mount would hide a missing central one)', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const dir = new URL('../src/modules/hrms/', import.meta.url);
    const users = readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'no-store.js' && /noStore/.test(readFileSync(new URL(f, dir), 'utf8')));
    expect(users).toEqual(['index.js']);
  });
});

describe('one GET of every area, as its legitimate caller, is private and never stored', () => {
  // [area, who, path]. 'manage' is HR; 'self' is any employee (an ordinary staff member).
  const TABLE = [
    ['overview', 'hr', '/hrms/overview'],
    ['audit', 'hr', '/hrms/audit'],
    ['announcements (HR list)', 'hr', '/hrms/announcements'],
    ['events (HR list)', 'hr', '/hrms/events'],
    ['company updates (employee)', 'staff', '/hrms/my/updates'],
    ['company events (employee)', 'staff', '/hrms/my/events'],
    ['feedback and complaints (employee)', 'staff', '/hrms/my/feedback'],
    ['grievance inbox', 'hr', '/hrms/grievances'],
    ['grievance settings', 'hr', '/hrms/grievances/settings'],
    ['documents', 'hr', '/hrms/documents'],
    ['documents missing', 'hr', '/hrms/documents/missing'],
    ['templates', 'hr', '/hrms/templates'],
    ['letter settings', 'hr', '/hrms/letters/settings'],
    ['payslip files', 'hr', '/hrms/payslips?month=2026-12'],
    ['employee directory', 'hr', '/hrms/employees'],
    ['assets', 'hr', '/hrms/assets'],
    ['asset dashboard', 'hr', '/hrms/assets/dashboard'],
    ['asset assignments', 'hr', '/hrms/assets/assignments'],
    ['asset repairs', 'hr', '/hrms/assets/repairs'],
    ['exits', 'hr', '/hrms/exits'],
    ['exit clearance', 'hr', '/hrms/exits/clearance'],
    ['exit settings', 'hr', '/hrms/exits/settings'],
    ['settlements', 'hr', '/hrms/settlements'],
    ['settlement settings', 'hr', '/hrms/settlements/settings'],
    ['reports catalogue', 'hr', '/hrms/reports'],
    ['policies', 'hr', '/hrms/policies'],
    ['policy settings overview', 'hr', '/hrms/policies/settings'],
    ['who holds the HR lock', 'hr', '/hrms/access'],
  ];
  const who = () => ({ hr, staff });

  it.each(TABLE)('%s', async (_area, caller, path) => {
    const r = await api.get(`${V}${path}`).set(who()[caller].auth);
    expect(r.status, `${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
    expect(r.headers['cache-control']).toBe(NO_STORE);
  });

  it('a record by id (one announcement, one event, one of each in the employee pages) carries it too', async () => {
    for (const [caller, path] of [['hr', `/hrms/announcements/${post.id}`], ['hr', `/hrms/events/${event.id}`], ['staff', `/hrms/my/updates/${post.id}`], ['staff', `/hrms/my/events/${event.id}`]]) {
      const r = await api.get(`${V}${path}`).set(who()[caller].auth);
      expect(r.status, path).toBe(200);
      expect(r.headers['cache-control'], path).toBe(NO_STORE);
    }
  });

  it('a write answers with it too (a POST that creates, a 204 that deletes)', async () => {
    const made = await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Draft to delete', body: 'Gone soon.', category: 'circular' });
    expect(made.status).toBe(201);
    expect(made.headers['cache-control']).toBe(NO_STORE);
    const gone = await api.delete(`${V}/hrms/announcements/${made.body.data.id}`).set(hr.auth);
    expect(gone.status).toBe(204);
    expect(gone.headers['cache-control']).toBe(NO_STORE);
  });

  it('errors carry it: a refusal (403), a missing record (404) and a refused body (422)', async () => {
    const refused = await api.get(`${V}/hrms/overview`).set(finance.auth);
    expect(refused.status).toBe(403);
    expect(refused.headers['cache-control']).toBe(NO_STORE);
    const missing = await api.get(`${V}/hrms/announcements/${NOBODY}`).set(hr.auth);
    expect(missing.status).toBe(404);
    expect(missing.headers['cache-control']).toBe(NO_STORE);
    const bad = await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: '' });
    expect(bad.status).toBe(422);
    expect(bad.headers['cache-control']).toBe(NO_STORE);
    const unknown = await api.get(`${V}/hrms/no-such-area`).set(hr.auth);
    expect(unknown.status).toBe(404);
    expect(unknown.headers['cache-control']).toBe(NO_STORE);
  });

  it('the CSV exports keep their own headers (type, attachment, the row count) and are still never stored', async () => {
    const csv = await api.get(`${V}/hrms/reports/employee_documents/export`).set(hr.auth);
    expect(csv.status).toBe(200);
    expect(csv.headers['cache-control']).toBe(NO_STORE);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/^attachment; filename="hr-report-employee-documents-/);
    expect(csv.headers['x-row-count']).toBeDefined();
    const grievances = await api.get(`${V}/hrms/grievances/export`).set(hr.auth);
    expect(grievances.status).toBe(200);
    expect(grievances.headers['cache-control']).toBe(NO_STORE);
    expect(grievances.headers['content-type']).toMatch(/^text\/csv/);
  });
});

describe('routes outside /hrms are not changed', () => {
  it('a normal API route does not get the rule (it may be cached as it always was)', async () => {
    for (const path of ['/users/people', '/notifications', '/settings/organization', '/auth/me']) {
      const r = await api.get(`${V}${path}`).set(admin.auth);
      expect(r.status, path).toBe(200);
      expect(r.headers['cache-control'], path).not.toBe(NO_STORE);
    }
    expect((await api.get(`${V}/health`)).headers['cache-control']).toBeUndefined();
  });

  it('a path that only starts with the letters hrms is not /hrms', async () => {
    const r = await api.get(`${V}/hrmsx`).set(hr.auth);
    expect(r.status).toBe(404);
    expect(r.headers['cache-control']).not.toBe(NO_STORE);
  });
});

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { AuditLog } from '../src/models/index.js';
import { ALL_PERMISSIONS, SYSTEM_ROLES } from '../src/config/permissions.js';
import { ACCESS_LIMITS } from '../src/modules/hrms/access.js';

useTestApp();

/**
 * Closing round, item A7: every sentence /hrms/access sends is true now that the page exists, and plain. The notes were written before
 * the screen did: they said "Roles & features and in Team" as two places (it is a button on the Team page), "ids and actions only" of
 * entries that name who made each change, "the HR audit trail" (the page is called Audit History), and "Branch admins, Sales admins" (no
 * role is called that). Each check below reads the answer and compares it with the system it describes.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

let org, hr, staff;
beforeAll(async () => {
  org = await newOrg('AccessWords');
  await setOrgPlan(org, 'enterprise');
  hr = await addMember(org, 'hr');
  staff = await addMember(org, 'staff');
}, 120000);
afterEach(() => vi.restoreAllMocks());

const strings = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
/** The sentences of the lock (not its keys and ids). */
const prose = (lock) => [lock.assignedBy, ...lock.grantedTo.map((g) => g.why), ...lock.notHeldBy, ...lock.employees.map((e) => e.label), ...lock.rules];
const read = async () => ok(await api.get(`${V}/hrms/access`).set(hr.auth));

describe('the words of /hrms/access are true of the system they describe', () => {
  it('the top note says where things are changed: the Team page, by the Super Admin (not two places, not any role manager)', async () => {
    const d = await read();
    expect(d.note).not.toMatch(/Roles & features and in Team/);
    expect(d.note).toMatch(/Team page/);
    expect(d.note).toMatch(/only by the Super Admin/);
    expect(d.note).toMatch(/changes nothing/);
  });

  it('the recent-changes note names the real number, says who made each change, and calls the audit page by its name', async () => {
    const d = await read();
    const note = d.recentChanges.note;
    expect(note).toContain(`latest ${ACCESS_LIMITS.changes} changes`);
    expect(note).toMatch(/with who made each/);
    expect(note).toContain('Audit History');
    expect(note).not.toMatch(/Ids and actions only|audit trail/);
    // It is true: the entries do carry who made them, and the list is no longer than it says.
    expect(d.recentChanges.items.length).toBeLessThanOrEqual(ACCESS_LIMITS.changes);
    expect(d.recentChanges.items.length).toBeGreaterThan(0);
    for (const c of d.recentChanges.items) expect(c.actor).toHaveProperty('name');
  });

  it('every role the page names is a real system role under that name, and every permission it names exists', async () => {
    const d = await read();
    const names = new Set(SYSTEM_ROLES.map((r) => r.name));
    for (const g of d.lock.grantedTo.filter((x) => !x.key.startsWith('worksLike:'))) expect(names.has(g.name), g.name).toBe(true);
    const held = d.lock.notHeldBy.join(' ');
    expect(held).toContain('Admin staff');
    expect(held).toContain('Sales admin');
    expect(held).not.toMatch(/Branch admins|Sales admins/);
    expect(names.has('Admin staff') && names.has('Sales admin') && names.has('Finance')).toBe(true);
    // A permission named in a sentence is a real one (hrms.access.* in a sentence is an audit action, not a permission).
    for (const s of prose(d.lock)) for (const key of s.match(/\b(?:hrms|payroll)\.[a-z]+\b(?!\.)/g) || []) {
      if (key !== 'hrms.access') expect(ALL_PERMISSIONS, `${key} in "${s}"`).toContain(key);
    }
    expect(d.lock.employees.map((e) => e.key)).toEqual(['news', 'events', 'feedback', 'complaints']);
  });

  it('no sentence is empty, unfinished or a leftover of the plan', async () => {
    const d = await read();
    expect(strings(d.lock).length).toBeGreaterThan(20);
    for (const s of [d.note, d.recentChanges.note, ...prose(d.lock)]) {
      expect(s.trim().length, s).toBeGreaterThan(8);
      expect(s, s).not.toMatch(/\b(TODO|TBD|FIXME|XXX|lorem|placeholder|no screen yet|phase H\d|H7)\b/i);
      expect(s, s).not.toMatch(/\s{2,}/);
    }
  });

  it('when the look cannot be recorded the answer is 503 in words that say what was not shown', async () => {
    vi.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('down'));
    const r = await api.get(`${V}/hrms/access`).set(hr.auth);
    expect(r.status).toBe(503);
    expect(r.body.error.code).toBe('AUDIT_UNAVAILABLE');
    expect(r.body.error.message).toBe('Who holds the HR rights was not shown, because the look could not be recorded. Try again.');
  });

  it('an employee is refused in the same plain way as every HR route (and is told nothing of the lock)', async () => {
    const r = await api.get(`${V}/hrms/access`).set(staff.auth);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toMatch(/Team page|Super Admin/);
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { AuditLog } from '../src/models/index.js';

useTestApp();
const V = '/api/v1';

/** Profile → Issue types / Job types: creators of services add a missing choice, Organization settings removes one. */
describe('issue and job types from the profile', () => {
  let org, other, support, tech;
  const types = async (who) => (await api.get(`${V}/service-config`).set(who.auth)).body.data;
  const add = (who, kind, name) => api.post(`${V}/service-config/types/${kind}`).set(who.auth).send({ name });
  const remove = (who, kind, name) => api.delete(`${V}/service-config/types/${kind}`).query({ name }).set(who.auth);

  beforeAll(async () => {
    org = await newOrg('Types');
    other = await newOrg('Other types');
    [support, tech] = await Promise.all([addMember(org, 'support_executive'), addMember(org, 'technician')]);
  });

  it('lets someone who creates services add an issue type, tidied, once, and records who did it', async () => {
    const r = await add(support, 'issue', '  Biometric   reader fault ');
    expect(r.status).toBe(201);
    expect(r.body.data.issueTypes).toContain('Biometric reader fault');
    // The organization settings (what the new-service form reads) have it too.
    expect((await api.get(`${V}/settings/organization`).set(support.auth)).body.data.settings.issueTypes).toContain('Biometric reader fault');
    const dup = await add(support, 'issue', 'biometric READER fault');
    expect(dup.status).toBe(409);
    expect(dup.body.error.message).toContain('Biometric reader fault');
    const log = await AuditLog.findOne({ tenantId: org.user.tenantId, summary: 'Added issue type “Biometric reader fault”' });
    expect(String(log?.userId)).toBe(support.id);
    // Another organization is untouched.
    expect((await types(other)).issueTypes).not.toContain('Biometric reader fault');
  });

  it('keeps adding and removing with the right people', async () => {
    expect((await add(tech, 'issue', 'Tech idea')).status).toBe(403); // services.view only
    expect((await remove(support, 'issue', 'Biometric reader fault')).status).toBe(403); // no Organization settings
    expect((await types(tech)).issueTypes).toContain('Biometric reader fault'); // but can see the choices
  });

  it('removes an issue type by any spelling of its name, slashes included, and leaves the rest', async () => {
    expect((await add(org, 'issue', 'Door lock / access')).status).toBe(201);
    const before = (await types(org)).issueTypes;
    const r = await remove(org, 'issue', 'door LOCK / access');
    expect(r.status).toBe(200);
    expect(r.body.data.issueTypes).toEqual(before.filter((x) => x !== 'Door lock / access'));
    expect((await remove(org, 'issue', 'Door lock / access')).status).toBe(404);
    expect(await AuditLog.countDocuments({ tenantId: org.user.tenantId, summary: 'Removed issue type “Door lock / access”' })).toBe(1);
  });

  it('adds and removes job types in the service settings without touching its other values', async () => {
    const put = await api.put(`${V}/service-config`).set(org.auth).send({ overdueDays: 21 });
    expect(put.status).toBe(200);
    expect(put.body.data.jobTypes).toEqual([]);
    const a = await add(support, 'job', 'Video door phone fitting');
    expect(a.status).toBe(201);
    expect(a.body.data.jobTypes).toEqual(['Video door phone fitting']);
    expect((await add(support, 'job', 'Smart lock fitting')).body.data.jobTypes).toEqual(['Video door phone fitting', 'Smart lock fitting']);
    expect((await add(support, 'job', 'x'.repeat(61))).status).toBe(400); // job types stay within 60 characters
    const cfg = await types(org);
    expect(cfg.overdueDays).toBe(21);
    const r = await remove(org, 'job', 'video door phone fitting');
    expect(r.body.data.jobTypes).toEqual(['Smart lock fitting']);
  });

  it('refuses an unknown list, an empty name and a full list', async () => {
    expect((await add(org, 'colour', 'Red')).status).toBe(422);
    expect((await add(org, 'issue', '   ')).status).toBe(422);
    const full = Array.from({ length: 100 }, (_, i) => `Type ${i + 1}`);
    expect((await api.patch(`${V}/settings/organization`).set(other.auth).send({ issueTypes: full })).status).toBe(200);
    const r = await add(other, 'issue', 'One more');
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/full/);
  });
});

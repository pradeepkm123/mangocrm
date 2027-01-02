import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { declareHrPurpose, hrPurposes, hrPurposeInfo, hrUploadPerms, isTightQuotaPurpose } from '../src/modules/hrms/file-purposes.js';
import { GUARDS, guardFor, knownPurposes, registry, assertMayUpload } from '../src/services/file-guards.js';
import { isConfidentialPurpose, UPLOAD_QUOTA } from '../src/services/files.service.js';

useTestApp();

/**
 * Closing round, item A8: every `hr.*` file purpose is registered by the area that owns it (modules/hrms/*-catalog.js, through
 * modules/hrms/file-purposes.js), and the file guard (services/file-guards.js) and the upload rules read that registry. Nothing in the
 * guard file names an HR purpose. These tests read the IN-CODE registry and the exports of the modules, never the source text.
 */
const V = '/api/v1';
const HRMS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/modules/hrms');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ctxOf = (...perms) => ({ permissions: new Set(perms), features: new Set(['hrms']) });
const upload = (who, purpose) => api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', PNG, { filename: 'pic.png', contentType: 'image/png' });
const HR_GUARD = () => GUARDS.find((g) => g.prefix === 'hr.');

/** Every module of the HR folder, with the `hr.…` strings it exports. */
async function exportedPurposes() {
  const found = [];
  for (const file of fs.readdirSync(HRMS).filter((f) => f.endsWith('.js'))) {
    const mod = await import(pathToFileURL(path.join(HRMS, file)).href);
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value === 'string' && /^hr\.[a-z_]+$/.test(value)) found.push({ file, name, value });
    }
  }
  return found;
}

let org, hr, staff;
beforeAll(async () => {
  org = await newOrg('Purposes');
  await setOrgPlan(org, 'enterprise');
  hr = await addMember(org, 'hr');
  staff = await addMember(org, 'staff');
});

describe('each HR area declares the purposes it owns', () => {
  it('every hr.* string an HR module exports is declared, by the area whose catalog exports it', async () => {
    const found = await exportedPurposes();
    expect(found.length).toBeGreaterThanOrEqual(5);
    for (const { file, name, value } of found) {
      const info = hrPurposeInfo(value);
      expect(info, `${file} exports ${name} = ${value}, which no area declared`).not.toBeNull();
      expect(file, `${value} is declared by "${info.area}" but exported from ${file}`).toBe(`${info.area}-catalog.js`);
    }
  });

  it('every declared purpose is exported by its area (no name declared in one place and used by another by hand)', async () => {
    const found = new Set((await exportedPurposes()).map((f) => f.value));
    expect(hrPurposes().length).toBeGreaterThanOrEqual(5);
    for (const p of hrPurposes()) {
      expect(found.has(p.purpose), `${p.purpose} (area ${p.area}) is declared but its catalog does not export the name`).toBe(true);
      expect(fs.existsSync(path.join(HRMS, `${p.area}-catalog.js`)), `area ${p.area} has no catalog`).toBe(true);
    }
  });

  it('each declared purpose is guarded by the HR guard: confidential, in the list of purposes the guard names, in the printed registry', () => {
    const guard = HR_GUARD();
    expect(guard).toBeTruthy();
    const names = knownPurposes();
    const lines = registry().map((r) => r.purpose).join('\n');
    for (const p of hrPurposes()) {
      expect(guardFor(p.purpose), p.purpose).toBe(guard);
      expect(guard.purposes, p.purpose).toContain(p.purpose);
      expect(isConfidentialPurpose(p.purpose), p.purpose).toBe(true);
      expect(names, p.purpose).toContain(p.purpose);
      expect(lines, p.purpose).toContain(p.purpose);
    }
  });

  it('the guard file does not name any of them: its HR entry is the registry (a getter), not a list', () => {
    const guard = HR_GUARD();
    const own = Object.getOwnPropertyDescriptor(guard, 'purposes');
    expect(typeof own.get).toBe('function');
    expect(own.value).toBeUndefined();
    expect(guard.purposes).toEqual(hrPurposes().map((p) => p.purpose));
    // The words of the rule come from the declarations too.
    expect(guard.rule).toContain('hr.grievance');
    expect(guard.rule).not.toContain('hr.policy,');
  });
});

describe('who may upload with each, from the declaration', () => {
  it('follows uploadBy: HR holds every one, a person with only the four employee functions only the ones open to them, nobody else none', () => {
    for (const p of hrPurposes()) {
      expect(() => assertMayUpload(ctxOf('hrms.manage'), p.purpose), `HR ${p.purpose}`).not.toThrow();
      const employee = p.uploadBy.includes('hrms.self');
      if (employee) expect(() => assertMayUpload(ctxOf('hrms.self'), p.purpose), `employee ${p.purpose}`).not.toThrow();
      else expect(() => assertMayUpload(ctxOf('hrms.self'), p.purpose), `employee ${p.purpose}`).toThrow(/cannot upload HR files/);
      expect(() => assertMayUpload(ctxOf('tasks.view'), p.purpose), `nobody ${p.purpose}`).toThrow(/cannot upload HR files/);
      expect(() => assertMayUpload(ctxOf(), p.purpose), `nobody ${p.purpose}`).toThrow();
    }
    // Only the complaint attachment is open to every employee.
    expect(hrPurposes().filter((p) => p.uploadBy.includes('hrms.self')).map((p) => p.purpose)).toEqual(['hr.grievance']);
  });

  it('a purpose nobody declared is closed the same way: confidential, HR alone uploads', () => {
    expect(hrPurposeInfo('hr.zzz')).toBeNull();
    expect(guardFor('hr.zzz')).toBe(HR_GUARD());
    expect(isConfidentialPurpose('hr.zzz')).toBe(true);
    expect(hrUploadPerms('hr.zzz')).toEqual(['hrms.manage']);
    expect(() => assertMayUpload(ctxOf('hrms.manage'), 'hr.zzz')).not.toThrow();
    expect(() => assertMayUpload(ctxOf('hrms.self'), 'hr.zzz')).toThrow(/cannot upload HR files/);
    expect(() => assertMayUpload(ctxOf('hrms.self'), 'hr.')).toThrow();
  });

  it('through the real upload route: an employee is refused an HR paper and a made-up HR purpose, HR is let in, and the file has no link', async () => {
    for (const purpose of ['hr.doc', 'hr.asset', 'hr.exit', 'hr.policy', 'hr.zzz']) {
      expect((await upload(staff, purpose)).status, `employee ${purpose}`).toBe(403);
      const r = await upload(hr, purpose);
      expect(r.status, `HR ${purpose}`).toBe(201);
      expect(r.body.data.url, purpose).toBeNull();
    }
  });
});

describe('the tight upload quota belongs to the purpose that declared it', () => {
  it('only the complaint attachment, which an ordinary employee may upload, carries it', () => {
    expect(hrPurposes().filter((p) => p.tightQuota).map((p) => p.purpose)).toEqual(['hr.grievance']);
    for (const p of hrPurposes()) expect(isTightQuotaPurpose(p.purpose), p.purpose).toBe(p.purpose === 'hr.grievance');
    expect(isTightQuotaPurpose('hr.zzz')).toBe(false);
    expect(isTightQuotaPurpose('task.proof')).toBe(false);
    expect(isTightQuotaPurpose(undefined)).toBe(false);
    expect(UPLOAD_QUOTA.grievance.day.files).toBeGreaterThan(0);
  });
});

describe('declaring a purpose', () => {
  it('needs an hr. name, an owner, and is refused when another area already has the name', () => {
    for (const bad of ['policy', 'hr.', 'hr.Policy', 'hr.a', 'hr.policy-x', 'hr.1x', '', null, undefined, 'news.post', 'HR.doc']) {
      expect(() => declareHrPurpose(bad, { area: 'x' }), String(bad)).toThrow(/HR file purpose/);
    }
    expect(() => declareHrPurpose('hr.fresh_one')).toThrow(/which area owns/);
    expect(() => declareHrPurpose('hr.fresh_one', { area: '' })).toThrow(/which area owns/);
    expect(() => declareHrPurpose('hr.doc', { area: 'assets' })).toThrow(/already declared by documents/);
    expect(hrPurposeInfo('hr.fresh_one')).toBeNull();
  });

  it('declaring it again by the same area changes nothing and hands back the name', () => {
    const before = hrPurposeInfo('hr.doc');
    expect(declareHrPurpose('hr.doc', { area: 'documents' })).toBe('hr.doc');
    expect(hrPurposeInfo('hr.doc')).toEqual(before);
    expect(hrPurposes().filter((p) => p.purpose === 'hr.doc')).toHaveLength(1);
  });

  it('a declaration cannot be changed from outside', () => {
    const info = hrPurposeInfo('hr.doc');
    expect(() => { 'use strict'; info.area = 'x'; }).toThrow();
    expect(() => { info.uploadBy.push('hrms.self'); }).toThrow();
    expect(hrUploadPerms('hr.doc')).toEqual(['hrms.manage']);
  });

  it('a new area that declares its purpose is guarded and its upload rule is its own, with nobody editing the guard', async () => {
    const before = hrPurposes().length;
    declareHrPurpose('hr.newarea_paper', { area: 'newarea', uploadBy: ['hrms.manage', 'hrms.self'], tightQuota: true });
    expect(hrPurposes()).toHaveLength(before + 1);
    expect(guardFor('hr.newarea_paper')).toBe(HR_GUARD());
    expect(knownPurposes()).toContain('hr.newarea_paper');
    expect(registry().map((r) => r.purpose).join('\n')).toContain('hr.newarea_paper');
    expect(isTightQuotaPurpose('hr.newarea_paper')).toBe(true);
    expect(() => assertMayUpload(ctxOf('hrms.self'), 'hr.newarea_paper')).not.toThrow();
    expect(HR_GUARD().rule).toContain('hr.newarea_paper');
    // And it is confidential: uploaded by an employee, it carries no link.
    const r = await upload(staff, 'hr.newarea_paper');
    expect(r.status).toBe(201);
    expect(r.body.data.url).toBeNull();
  });

  it('and the tight upload limits follow the declaration: a purpose declared with tightQuota stops at the waiting allowance, with no name in the quota code', async () => {
    const wait = UPLOAD_QUOTA.grievance.unattached.files;
    const who = await addMember(org, 'staff');
    for (let i = 0; i < wait; i += 1) expect((await upload(who, 'hr.newarea_paper')).status, `file ${i + 1}`).toBe(201);
    const over = await upload(who, 'hr.newarea_paper');
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('UPLOAD_LIMIT');
    // The same person still uploads other things (only the tight purpose is held).
    expect((await upload(who, 'task.proof')).status).toBe(201);
  }, 120_000);
});

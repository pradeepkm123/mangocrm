import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { parseWhole, parseDecimal, parsePaise } from '../src/modules/hrms/numbers.js';

useTestApp();

/**
 * Closing round, item A3: a figure that arrives in an address or a query (the version of a policy paper, the "ending within" days of a
 * report) is read by numbers.js, strictly and as typed: no hex, no exponent, no space around it, no sign where there is none to be, no
 * "Infinity", no list. What the old code did with Number(text) is in the table of each test.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};

// What Number() makes of each: the reason the strict reader exists.
const LOOSE = ['0x1', '0x10', '1e2', '1E2', ' 5', '5 ', ' 5 ', '\n5', '5\n', '\t5', '', ' ', 'Infinity', '-Infinity', 'NaN', '1.5', '1.', '.5', '+5', '5_0', '0b1', '0o7', '١٢'];

describe('numbers.js: as typed (exact) and as a person types it (trimmed)', () => {
  it('exact refuses every loose spelling, including a space or a line break around plain digits', () => {
    for (const s of LOOSE) {
      expect(parseWhole(s, { exact: true }), JSON.stringify(s)).toBeNull();
      expect(parseDecimal(s, { exact: true }) === null || /^\d+(\.\d{1,2})?$/.test(s), JSON.stringify(s)).toBe(true);
    }
    expect(parseWhole('5', { exact: true })).toBe(5);
    expect(parseWhole('05', { exact: true })).toBe(5);
    expect(parseWhole('-3', { exact: true })).toBe(-3);
    expect(parseWhole(7, { exact: true })).toBe(7);
    expect(parseWhole('9007199254740993', { exact: true })).toBeNull();
    expect(parseDecimal('12.50', { exact: true })).toBe(12.5);
    expect(parseDecimal(' 12.50', { exact: true })).toBeNull();
    expect(parsePaise('1500.5', { exact: true })).toBe(150050);
    expect(parsePaise('1500.5 ', { exact: true })).toBeNull();
  });

  it('the default keeps what a person typing into a form gets: a space around digits is a slip, everything else is still refused', () => {
    expect(parseWhole(' 5 ')).toBe(5);
    expect(parsePaise(' 1500 ')).toBe(150000);
    for (const s of ['0x1', '1e2', '', ' ', 'Infinity', '-Infinity', 'NaN', '1.5', '+5', '0b1', '0o7']) expect(parseWhole(s), JSON.stringify(s)).toBeNull();
    expect(parseWhole(Infinity)).toBeNull();
    expect(parseWhole(NaN)).toBeNull();
    expect(parseWhole([5])).toBeNull();
    expect(parseWhole({ toString: () => '5' })).toBeNull();
    expect(parseWhole(null)).toBeNull();
  });
});

let org, hr, policyId;

beforeAll(async () => {
  org = await newOrg('Numbers');
  await setOrgPlan(org, 'enterprise');
  hr = await addMember(org, 'hr');
  policyId = ok(await api.post(`${V}/hrms/policies`).set(hr.auth).send({ title: 'Leave rules', category: 'attendance_leave' }), 201).id;
});

describe('the "ending within" days of the warranty report', () => {
  const run = (within) => api.get(`${V}/hrms/reports/asset_warranty`).set(hr.auth).query({ within });
  const exportCsv = (within) => api.get(`${V}/hrms/reports/asset_warranty/export`).set(hr.auth).query({ within });

  it('reads plain digits in range', async () => {
    for (const w of ['1', '30', '3650', '007']) {
      const r = await run(w);
      expect(r.status, w).toBe(200);
      expect(r.body.data.filters.within, w).toBe(Number(w));
    }
  });

  it.each(LOOSE.filter((s) => s !== '' && s !== ' '))('refuses %j in plain words, naming the filter (422), and reads nothing', async (w) => {
    const r = await run(w);
    expect(r.status).toBe(422);
    expect(r.body.error.details.fieldErrors.within[0]).toMatch(/^Use a whole number from 1 to 3650, in plain digits$/);
    expect((await exportCsv(w)).status).toBe(422);
  });

  it('refuses out of range, a sign, a hex number, a list and an object', async () => {
    for (const w of ['0', '-1', '3651', '99999999999', '-0', '0x1', '1e2', 'Infinity']) expect((await run(w)).status, w).toBe(422);
    expect((await api.get(`${V}/hrms/reports/asset_warranty?within=5&within=6`).set(hr.auth)).status).toBe(422);
    // A bracket key is not the filter at all (the query is read flat): it is ignored, and reads as no filter.
    const bracket = await api.get(`${V}/hrms/reports/asset_warranty?within[a]=5`).set(hr.auth);
    expect(bracket.status).toBe(200);
    expect(bracket.body.data.filters.within).toBeUndefined();
  });

  it('an empty box means no filter (a cleared field), never zero days', async () => {
    const r = await run('');
    expect(r.status).toBe(200);
    expect(r.body.data.filters.within).toBeUndefined();
    const blank = await api.get(`${V}/hrms/reports/asset_warranty?within=`).set(hr.auth);
    expect(blank.status).toBe(200);
    expect(blank.body.data.filters.within).toBeUndefined();
  });

  it('a filter that is not a whole number at all cannot slip in through another report (the others ignore it)', async () => {
    // employee_documents takes no `within`: the value is ignored, not read.
    const r = await api.get(`${V}/hrms/reports/employee_documents`).set(hr.auth).query({ within: '0x1' });
    expect(r.status).toBe(200);
    expect(r.body.data.filters.within).toBeUndefined();
  });
});

describe('the version number of a policy paper', () => {
  const open = (n) => api.get(`${V}/hrms/policies/${policyId}/versions/${encodeURIComponent(n)}/file`).set(hr.auth);

  it('a number written loosely is refused in words (400), a well written one that is not there is 404', async () => {
    for (const n of ['0x1', '0x10', '1e0', '1e2', '1.0', '1.5', '-1', '+1', '0', ' 1', '1 ', '1\n', 'Infinity', 'NaN', 'abc', '%201', '01x', '99999999999999999999', '1000001']) {
      const r = await open(n);
      expect(r.status, JSON.stringify(n)).toBe(400);
      expect(r.body.error.message, JSON.stringify(n)).toBe('Write the version number in plain digits, for example 2');
    }
    for (const n of ['1', '2', '01', '100', '1000000']) expect((await open(n)).status, n).toBe(404);
  });

  it('nothing is written to the audit history for a refused number (the open is recorded only once a paper is found)', async () => {
    const { AuditLog } = await import('../src/models/index.js');
    const before = await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: 'hrms.policy.open' }).setOptions({ crossTenant: true });
    await open('0x1');
    await open('1e0');
    const after = await AuditLog.countDocuments({ tenantId: org.user.tenantId, action: 'hrms.policy.open' }).setOptions({ crossTenant: true });
    expect(after).toBe(before);
  });
});

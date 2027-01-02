import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Grievance } from '../src/modules/hrms/grievance-models.js';
import { REPORTS } from '../src/modules/hrms/reports.js';

useTestApp();

/**
 * Closing round, item A6: no report has two columns with one key (the JSON of a row can hold one value for a key, so the second column
 * silently shows the first one's figure), and the CSV header names every column once. The feedback report had `resolved` twice: the
 * tickets in the status "Resolved" and the tickets that have a resolution time; the second overwrote the first in every row and total.
 */
const V = '/api/v1';
const NOBODY = '507f1f77bcf86cd799439011';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const get = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {});
const text = (res, cb) => { let s = ''; res.setEncoding('utf8'); res.on('data', (d) => { s += d; }); res.on('end', () => cb(null, s)); };
const csv = (who, path, query) => api.get(`${V}${path}`).set(who.auth).query(query || {}).buffer(true).parse(text);
/** The first line of a CSV (after the byte-order mark), split into its quoted or plain cells. */
const headerOf = (body) => {
  const line = (body.charCodeAt(0) === 0xfeff ? body.slice(1) : body).split('\r\n')[0].split('\n')[0];
  return [...line.matchAll(/"((?:[^"]|"")*)"|([^,]+)/g)].map((m) => (m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2]));
};

/** Every way the filters can change a report's columns: none, each option of each choice, each yes/no, a named record. */
const variants = (def) => {
  const out = [{}];
  for (const f of def.filters) {
    if (f.type === 'enum') for (const o of f.options) out.push({ [f.key]: o.key });
    else if (f.type === 'bool') out.push({ [f.key]: true });
    else if (f.type === 'id') out.push({ [f.key]: NOBODY });
  }
  return out;
};

describe('every report names each column once', () => {
  it('the columns of all twelve reports, under every filter that can change them, have unique keys and unique headings', () => {
    expect(REPORTS.length).toBe(12);
    let checked = 0;
    for (const def of REPORTS) {
      for (const f of variants(def)) {
        const cols = def.columns(f);
        const keys = cols.map((c) => c.key);
        const labels = cols.map((c) => c.label);
        const dupKeys = keys.filter((k, i) => keys.indexOf(k) !== i);
        const dupLabels = labels.filter((l, i) => labels.indexOf(l) !== i);
        expect(dupKeys, `${def.key} ${JSON.stringify(f)}: keys`).toEqual([]);
        expect(dupLabels, `${def.key} ${JSON.stringify(f)}: headings`).toEqual([]);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(40);
  });
});

let org, hr, staff, tid;
beforeAll(async () => {
  org = await newOrg('ReportColumns');
  await setOrgPlan(org, 'enterprise');
  tid = new mongoose.Types.ObjectId(org.user.tenantId);
  hr = await addMember(org, 'hr');
  staff = await addMember(org, 'sales_executive');
}, 120000);

describe('the feedback report: a status and a count of resolution times are two different figures', () => {
  const year = new Date().getFullYear();
  const mk = (n, extra) => Grievance.create({
    tenantId: tid, ticketId: `GRV-${year}-7${String(n).padStart(3, '0')}`, year, seq: 7000 + n, submittedBy: staff.id, kind: 'feedback', category: 'general_feedback', subject: 'A subject', description: 'Words',
    concerns: 'none', sensitive: false, status: 'submitted', ...extra,
  });

  it('JSON: resolved counts the tickets in that status, withResolution those with a resolution time (here 1 and 2), in every row and in the totals', async () => {
    const t0 = new Date(Date.now() - 100 * 3_600_000);
    // One ticket is in the status "resolved"; another was resolved and then closed (status closed, a resolution time too); a third is still open with none.
    await mk(1, { createdAt: t0, status: 'resolved', resolution: { text: 'Done', at: new Date(t0.getTime() + 10 * 3_600_000) } });
    await mk(2, { createdAt: t0, status: 'closed', resolution: { text: 'Done', at: new Date(t0.getTime() + 20 * 3_600_000) } });
    await mk(3, { createdAt: t0, status: 'in_review' });
    const r = ok(await get(hr, '/hrms/reports/feedback'));
    const keys = r.columns.map((c) => c.key);
    expect(keys.filter((k) => k === 'resolved')).toHaveLength(1);
    expect(keys).toContain('withResolution');
    expect(new Set(keys).size).toBe(keys.length);
    const gen = r.rows.find((x) => x.categoryKey === 'general_feedback');
    expect(gen).toMatchObject({ total: 3, resolved: 1, closed: 1, in_review: 1, withResolution: 2, avgResolutionHours: 15 });
    expect(r.totals).toMatchObject({ total: 3, resolved: 1, closed: 1, withResolution: 2, avgResolutionHours: 15 });
    expect(r.columns.find((c) => c.key === 'resolved').label).toBe('Resolved');
    expect(r.columns.find((c) => c.key === 'withResolution').label).toBe('With a resolution time');
  });

  it('CSV: the header names every column once, in the order of the JSON columns, and the figures sit under the right headings', async () => {
    const json = ok(await get(hr, '/hrms/reports/feedback'));
    const file = await csv(hr, '/hrms/reports/feedback/export');
    expect(file.status).toBe(200);
    const header = headerOf(file.body);
    expect(header).toEqual(json.columns.map((c) => c.label));
    expect(new Set(header).size).toBe(header.length);
    const lines = file.body.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean);
    const general = lines.map((l) => l.split(',')).find((cells) => cells[0].replace(/"/g, '') === 'General feedback');
    expect(general).toBeTruthy();
    expect(general[header.indexOf('Resolved')]).toBe('1');
    expect(general[header.indexOf('With a resolution time')]).toBe('2');
  });

  it('every report the HR person can run has unique keys in the answer it really gives, and a CSV header with no heading twice', async () => {
    for (const def of REPORTS) {
      const r = ok(await get(hr, `/hrms/reports/${def.key}`));
      const keys = r.columns.map((c) => c.key);
      expect(new Set(keys).size, def.key).toBe(keys.length);
      const file = await csv(hr, `/hrms/reports/${def.key}/export`);
      expect(file.status, def.key).toBe(200);
      const header = headerOf(file.body);
      expect(new Set(header).size, `${def.key} header`).toBe(header.length);
      expect(header.length, def.key).toBe(keys.length);
    }
  });
});

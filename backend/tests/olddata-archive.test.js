import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { PDF } from './olddata-fixtures.js';

useTestApp();

/**
 * The archive lists every filed paper, also when the upload it came in still holds papers that are not filed yet (an upload of two
 * files with only one filed must show that one).
 */

const V = '/api/v1';
const body = (r, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body.data;
};
const stored = async (who, buffer, name) =>
  body(await api.post(`${V}/files`).set(who.auth).field('purpose', 'olddata.file').field('name', name).attach('file', buffer, name), 201).id;

let finance;
let sales;

beforeAll(async () => {
  const org = await newOrg('Archive');
  await setOrgPlan(org, 'enterprise');
  finance = await addMember(org, 'finance');
  sales = await addMember(org, 'sales_executive');
});

describe('the archive', () => {
  it('shows a filed paper while another paper of the same upload is still waiting', async () => {
    const ids = [await stored(sales, PDF, 'Receipt book 1.pdf'), await stored(sales, PDF, 'Receipt book 2.pdf')];
    const up = body(await api.post(`${V}/old-data`).set(sales.auth).send({ kind: 'receipt', fileIds: ids }), 201);
    const detail = body(await api.get(`${V}/old-data/${up.id}`).set(finance.auth));
    const first = detail.files[0].id;
    const second = detail.files[1].id;
    body(await api.post(`${V}/old-data/${up.id}/files/${first}/file`).set(finance.auth).send({ reference: 'HALF-1', amount: '100.50' }));

    const rows = body(await api.get(`${V}/old-data/archive`).query({ reference: 'HALF-1' }).set(finance.auth));
    expect(rows.map((r) => r.fileId)).toEqual([first]);
    expect(rows[0]).toMatchObject({ uploadId: up.id, amount: 10050, reference: 'HALF-1' });
    expect(rows.map((r) => r.fileId)).not.toContain(second);
    // The paper that waits is not in the archive; once it is filed, both are.
    const all = body(await api.get(`${V}/old-data/archive`).set(finance.auth));
    expect(all.map((r) => r.fileId)).toEqual([first]);
    body(await api.post(`${V}/old-data/${up.id}/files/${second}/file`).set(finance.auth).send({ reference: 'HALF-2' }));
    const both = body(await api.get(`${V}/old-data/archive`).set(finance.auth));
    expect(both.map((r) => r.fileId).sort()).toEqual([first, second].sort());
    // Taking the details off the first leaves only the second.
    body(await api.delete(`${V}/old-data/${up.id}/files/${first}/file`).set(finance.auth));
    const left = body(await api.get(`${V}/old-data/archive`).set(finance.auth));
    expect(left.map((r) => r.fileId)).toEqual([second]);
  });
});

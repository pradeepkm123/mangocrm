// An archived customer's or vendor's account stays readable: what was billed and paid is still on the books. The money
// pages that list them (aging, the action centre) lead to it; the record's own page stays closed, and another branch's
// account is still not found.
import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

useTestApp();

const V = '/api/v1';
let seq = 0;
const phone = () => `96${String(Date.now() % 1e6).padStart(6, '0')}${String(++seq % 100).padStart(2, '0')}`;
const get = (who, path) => api.get(`${V}${path}`).set(who.auth);
const read = async (who, path) => {
  const r = await get(who, path);
  expect(r.status, `GET ${path} ${JSON.stringify(r.body.error || {})}`).toBe(200);
  return r.body.data;
};
const send = async (who, path, body = {}, { branch, method = 'post' } = {}) => {
  const q = api[method](`${V}${path}`).set(who.auth);
  if (branch) q.set('X-Branch', branch);
  const r = await q.send(body);
  expect(r.status, `${method.toUpperCase()} ${path} ${JSON.stringify(r.body.error || {})}`).toBeLessThan(300);
  return r.body.data;
};

let org, avadi, kolkata, avadiAdmin, kolkataAdmin, gone, invoice, vendor;

beforeAll(async () => {
  org = await newOrg('ArchivedLedger');
  await setOrgPlan(org, 'enterprise');
  avadi = (await send(org, '/branches', { name: 'Avadi', code: 'AVD' })).id;
  kolkata = (await send(org, '/branches', { name: 'Kolkata', code: 'KOL' })).id;
  avadiAdmin = await addMember(org, 'branch_admin', { branchId: avadi });
  kolkataAdmin = await addMember(org, 'branch_admin', { branchId: kolkata });
  gone = (await send(org, '/customers', { name: 'Gone Traders', phone: phone(), state: 'Tamil Nadu' }, { branch: avadi })).id;
  invoice = (await send(org, '/billing/docs', { type: 'invoice', customerId: gone, date: '2026-01-05', dueDate: '2026-01-20', items: [{ name: 'Camera', qty: 1, unitPrice: 2000, gstRate: 18 }] }, { branch: avadi })).id;
  await send(org, `/customers/${gone}`, {}, { method: 'delete' });
  vendor = (await send(org, '/billing/vendors', { name: 'Old Supplier', phone: phone() })).id;
  await send(org, `/billing/vendors/${vendor}`, {}, { method: 'delete' });
});

describe('the account of an archived party', () => {
  it('opens for a customer, says it is archived, and the record itself stays closed', async () => {
    const l = await read(org, `/billing/ledger/customer/${gone}`);
    expect(l.party).toMatchObject({ id: gone, name: 'Gone Traders', archived: true });
    expect(l.rows.some((r) => r.refId === invoice)).toBe(true);
    await read(org, `/billing/ledger/customer/${gone}/sheet`);
    expect((await get(org, `/customers/${gone}`)).status).toBe(404);
  });

  it('opens for a vendor too', async () => {
    const l = await read(org, `/billing/ledger/vendor/${vendor}`);
    expect(l.party).toMatchObject({ id: vendor, archived: true });
    await read(org, `/billing/ledger/vendor/${vendor}/sheet`);
  });

  it('is still another branch’s: not found there, found in its own', async () => {
    expect((await get(kolkataAdmin, `/billing/ledger/customer/${gone}`)).status).toBe(404);
    expect((await get(kolkataAdmin, `/billing/ledger/customer/${gone}/sheet`)).status).toBe(404);
    await read(avadiAdmin, `/billing/ledger/customer/${gone}`);
  });

  it('is what aging leads to, with no to-do offered on the archived record', async () => {
    const page = await read(org, '/finance/aging?side=receivable');
    const row = page.items.find((r) => r.customerId === gone);
    expect(row).toMatchObject({ archived: true, name: 'Gone Traders' });
    expect('open' in row).toBe(false);
  });

  it('is what an overdue invoice of theirs opens in the action centre', async () => {
    const list = await read(org, '/actions?source=overdue_invoice');
    const item = list.items.find((x) => String(x.link).includes(gone) || String(x.link).includes(invoice));
    expect(item.link).toBe(`/billing/ledger/customer/${gone}`);
  });
});

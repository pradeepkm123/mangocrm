import { describe, it, expect, beforeAll, vi } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Product } from '../src/models/index.js';
import { moveStock } from '../src/services/stock.service.js';
import { remindMonthly } from '../src/modules/backup/service.js';
import { buildContext } from '../src/middleware/auth.js';
import { runWithTenant } from '../src/utils/tenantContext.js';

useTestApp();
vi.setConfig({ testTimeout: 180000, hookTimeout: 180000 });

/**
 * Review of the backup rules (B3): the builder's tests write the material issue and the ticket history by hand. This one drives the
 * REAL flow (a job, its material issue, the manager's salary cut) and then downloads the backup as people with different rights and
 * looks for every figure and name of the cut anywhere in the files, so a text the real code writes somewhere the rules forgot is found.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const binary = (res, cb) => { const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => cb(null, Buffer.concat(parts))); };
const grant = async (o, who, ...perms) => {
  const base = ok(await api.get(`${V}/users/${who.id}/features`).set(o.auth));
  ok(await api.put(`${V}/users/${who.id}/features`).set(o.auth).send({ permissions: [...new Set([...base.effective, ...perms])] }));
};
const download = async (who, files = false) => {
  const r = await api.get(`${V}/backup/download${files ? '?files=1' : ''}`).set(who.auth).buffer(true).parse(binary);
  if (r.status !== 200) return { status: r.status };
  return { status: 200, z: unzipSync(new Uint8Array(r.body)) };
};
const everything = (z) => Object.keys(z).filter((k) => /^(data|workbook)\//.test(k) || /\.(json|csv|txt)$/.test(k)).map((k) => strFromU8(z[k])).join('\n');
const table = (z, name) => JSON.parse(strFromU8(z[`data/${name}.json`]));

describe('a salary cut written by the real flow', () => {
  let org, keeper, advKeeper, payKeeper, tech, helper, issue, ticket;

  beforeAll(async () => {
    org = await newOrg('Backup real cut');
    await setOrgPlan(org, 'enterprise');
    [tech, helper] = await Promise.all([addMember(org, 'technician', { name: 'Tarun Tecchi' }), addMember(org, 'technician', { name: 'Hema Helpi' })]);
    keeper = await addMember(org, 'sales_executive');
    advKeeper = await addMember(org, 'sales_executive');
    payKeeper = await addMember(org, 'sales_executive');
    await grant(org, keeper, 'settings.manage');
    await grant(org, advKeeper, 'settings.manage', 'advances.manage');
    await grant(org, payKeeper, 'settings.manage', 'payroll.manage');

    const cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'CAT6 cable', price: 10, gstRate: 18 }), 201);
    const ctx = await buildContext(org.token);
    await runWithTenant(ctx.tenantId, async () => {
      await Product.updateOne({ tenantId: ctx.tenantId, _id: cable.id }, { $set: { trackStock: true, purchasePrice: 600 } });
      await moveStock(ctx, { productId: cable.id, qty: 100, kind: 'opening' });
    });
    const cust = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Cuba Customer', phone: '9800000001' }), 201);
    ticket = ok(await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, issueType: 'Repair', charges: 1000, technicianId: tech.id }), 201);
    ok(await api.post(`${V}/services/${ticket.id}/assign`).set(org.auth).send({ technicianId: tech.id, helperId: helper.id }));
    ok(await api.post(`${V}/services/${ticket.id}/start`).set(tech.auth).send({ lat: 13.06, lng: 80.25, accuracy: 12 }));
    const req = ok(await api.post(`${V}/services/${ticket.id}/materials/request`).set(tech.auth).send({ items: [{ productId: cable.id, qty: 10 }] }));
    ok(await api.post(`${V}/services/${ticket.id}/materials/${req.materials[0].id}/approve`).set(org.auth).send({}));
    const done = ok(await api.post(`${V}/services/${ticket.id}/done`).set(tech.auth).send({ resolution: 'Re-cabled.' }));
    expect(done.issues).toBe(1);
    ok(await api.post(`${V}/services/${ticket.id}/settle`).set(tech.auth).send({ amount: done.service.charges / 100, mode: 'Cash' }), 201);
    issue = ok(await api.get(`${V}/mat-issues`).set(helper.auth)).data[0];
    ok(await api.post(`${V}/mat-issues/${issue.id}/reason`).set(helper.auth).send({ kind: 'lost', note: 'Left at the site' }));
    // The two salary cuts: 1357.91 for the technician and 86.53 for the helper.
    ok(await api.post(`${V}/mat-issues/${issue.id}/decide`).set(org.auth).send({ action: 'deduct', deductions: [{ userId: tech.id, amount: 1357.91 }, { userId: helper.id, amount: 86.53 }], note: 'Split' }));
  });

  // What tells who was cut and by how much: the amounts as rupees and paise, and the words "salary cut:" with a name after it.
  const CANARIES = [/1357\.91/, /1,357\.91/, /(?<![0-9A-Za-z])135791(?![0-9A-Za-z])/, /86\.53/, /(?<![0-9A-Za-z])8653(?![0-9A-Za-z])/];
  const namesWithCut = /salary cut:\s*(Tarun|Hema)/i;

  it('is not anywhere in the backup of someone who only manages the settings', async () => {
    const r = await download(keeper);
    expect(r.status).toBe(200);
    const all = everything(r.z);
    for (const c of CANARIES) expect(all, `${c} is in a settings-only backup`).not.toMatch(c);
    expect(all).not.toMatch(namesWithCut);
    // The fact that a cut was made stays: the issue is closed as "deducted".
    expect(table(r.z, 'materialissues')[0].outcome).toBe('deducted');
  });

  it('is in the advances of the holder of the advances permission, and only there', async () => {
    const r = await download(advKeeper);
    expect(r.status).toBe(200);
    expect(table(r.z, 'advances')).toHaveLength(2);
    // Payroll tables are not his.
    for (const t of ['hrprofiles', 'payslips', 'payrollruns', 'payadjustments']) expect(table(r.z, t)).toEqual([]);
  });

  it('a payroll-only holder gets no advance table and no salary-cut text', async () => {
    const r = await download(payKeeper);
    expect(r.status).toBe(200);
    expect(table(r.z, 'advances')).toEqual([]);
    const all = everything(r.z);
    for (const c of CANARIES) expect(all, `${c} is in a payroll-only backup`).not.toMatch(c);
    expect(all).not.toMatch(namesWithCut);
  });

  it('the Super Admin gets everything, the redaction does not touch them', async () => {
    const r = await download(org);
    expect(r.status).toBe(200);
    expect(table(r.z, 'advances')).toHaveLength(2);
    expect(table(r.z, 'materialissues')[0].deductions).toHaveLength(2);
    expect(everything(r.z)).toMatch(/salary cut:\s*Tarun/i);
  });
});

describe('someone held to one branch is neither offered a backup nor reminded to make one', () => {
  it('its status says it is not allowed and why; the month-end reminder goes to the others only', async () => {
    const org = await newOrg('Backup branch reminder');
    await setOrgPlan(org, 'enterprise');
    const branch = ok(await api.post(`${V}/branches`).set(org.auth).send({ name: 'Heaven' }), 201).id;
    const held = await addMember(org, 'branch_admin', { branchId: branch });
    const keeper = await addMember(org, 'sales_executive');
    await grant(org, held, 'settings.manage');
    await grant(org, keeper, 'settings.manage');
    const status = async (who) => ok(await api.get(`${V}/backup/status`).set(who.auth));
    expect(await status(held)).toMatchObject({ allowed: false, refusal: expect.stringMatching(/every branch/) });
    expect(await status(keeper)).toMatchObject({ allowed: true, refusal: null });
    expect(await status(org)).toMatchObject({ allowed: true });
    const bell = async (who) => (ok(await api.get(`${V}/notifications`).set(who.auth)).items).filter((n) => n.type === 'backup.reminder');
    const r = await remindMonthly(org.user.tenantId, new Date('2026-11-26T06:00:00Z'));
    expect(r).toMatchObject({ sent: 2 }); // the Super Admin and the one who keeps the settings, not the branch-held one
    expect(await bell(org)).toHaveLength(1);
    expect(await bell(keeper)).toHaveLength(1);
    expect(await bell(held)).toHaveLength(0);
  });
});

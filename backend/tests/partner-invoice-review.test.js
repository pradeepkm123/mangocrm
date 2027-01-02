import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { COMPANY, COMPANY_BANK, COMPANY_EXTRA, DEALER, DISTRIBUTOR, gstin } from './fixtures/supplier-made-up.js';

/**
 * Review round R3 of the partner's copy of a company sale: (1) the kind of GST of a company sale comes from the two GSTINs' states, so the
 * tax rows, the place of supply and the billed-to state on the partner's paper say the same thing; a credit note follows its invoice;
 * (2) staff "Stock sent" lists every sale of the network when no seller is chosen ("All in the network"), not only the company's own.
 * Made-up parties only.
 */

useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const labels = (s) => s.taxRows.filter((r) => r.kind === 'tax').map((r) => r.label);

describe('the partner copy: the tax type follows the GSTINs; the staff list shows the whole network', () => {
  let org, cam, cable;
  const get = (who, path) => api.get(`${V}${path}`).set(who.auth);
  async function tradeLogin(partnerId, name) {
    const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}.${Math.floor(Math.random() * 1e6)}@example.com`;
    const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
    const acc = ok(await api.post(`${V}/auth/accept-invite`).send({ token: new URL(add.devInviteLink).searchParams.get('token'), password: 'Passw0rd!' }));
    return { id: add.login.id, auth: bearer(acc.accessToken) };
  }
  const partner = async (kind, customer) => {
    const c = ok(await api.post(`${V}/customers`).set(org.auth).send(customer), 201);
    const p = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    return { c, p, login: await tradeLogin(p.id, `Person ${customer.name}`) };
  };
  const sell = async (p, lines) => ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: p.id, payment: 'full', lines: lines || [{ productId: cam.id, qty: 3 }, { productId: cable.id, qty: 11 }] }), 201);
  const copy = async (x, t) => ok(await get(x.login, `/portal/trade/transfers/${t.id}/invoice`)).sheet;

  beforeAll(async () => {
    org = await newOrg('R3 tax type');
    await setOrgPlan(org, 'enterprise');
    ok(await api.patch(`${V}/settings/organization`).set(org.auth).send({ ...COMPANY, ...COMPANY_EXTRA }));
    ok(await api.put(`${V}/billing/settings`).set(org.auth).send({ banks: [COMPANY_BANK] }));
    cam = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome camera', sku: 'DOM', price: 1250, gstRate: 18, hsn: '85258900', unit: 'Nos', trackStock: true, openingStock: 900, purchasePrice: 1000 }), 201);
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Patch cable', sku: 'PCB', price: 300, gstRate: 5, hsn: '85444200', unit: 'Nos', trackStock: true, openingStock: 900, purchasePrice: 100 }), 201);
  });

  it('a partner whose customer record has a GSTIN of another state but no typed state is sold to with IGST, and its paper says the same state three times', async () => {
    const x = await partner('distributor', { ...DISTRIBUTOR, name: 'No State Distributor', company: 'No State Distributor Ltd', state: undefined, phone: '9200000001', email: 'r3a@example.com' });
    const t = await sell(x.p);
    const s = await copy(x, t);
    expect(labels(s)).toEqual(['Add : IGST @ 5.00 %', 'Add : IGST @ 18.00 %']);
    expect(s.hsn.mode).toBe('igst');
    expect(s.billedTo).toMatchObject({ stateName: 'Maharashtra', stateCode: '27' });
    expect(s.meta.placeOfSupply).toBe('Maharashtra (27)');
    expect(s.totals.grand).toBe(t.total);
  });

  it('a partner that typed its state as an abbreviation, with a GSTIN of the company\'s own state, is sold to with CGST and SGST (not IGST)', async () => {
    const x = await partner('dealer', { ...DEALER, name: 'TN Dealer', company: 'TN Dealer Co', state: 'TN', phone: '9200000002', email: 'r3b@example.com', gstin: gstin('33AABFT7001K1Z') });
    const s = await copy(x, await sell(x.p));
    expect(labels(s)).toEqual(['Add : CGST @ 2.50 %', 'Add : SGST @ 2.50 %', 'Add : CGST @ 9.00 %', 'Add : SGST @ 9.00 %']);
    expect(s.meta.placeOfSupply).toBe('Tamil Nadu (33)');
    expect(s.hsn.mode).toBe('cgst_sgst');
  });

  it('a typed state that disagrees with the GSTIN loses to the GSTIN: the tax and the printed state agree', async () => {
    const x = await partner('dealer', { ...DEALER, name: 'Wrong State Dealer', company: 'Wrong State Dealer Co', state: 'Kerala', phone: '9200000003', email: 'r3c@example.com', gstin: gstin('33AABFT7002K1Z') });
    const s = await copy(x, await sell(x.p));
    expect(s.billedTo).toMatchObject({ stateName: 'Tamil Nadu', stateCode: '33' });
    expect(labels(s).some((l) => /IGST/.test(l))).toBe(false);
    expect(labels(s).some((l) => /CGST/.test(l))).toBe(true);
  });

  it('a GSTIN that cannot be read (a typing slip in its check character) leaves the decision to the typed states, as before; a partner with no GSTIN too', async () => {
    const good = gstin('32AABFT7003K1Z');
    const bad = `${good.slice(0, 14)}${good[14] === 'A' ? 'B' : 'A'}`;
    const x = await partner('dealer', { ...DEALER, name: 'Slip Dealer', company: 'Slip Dealer Co', state: 'Kerala', phone: '9200000004', email: 'r3d@example.com', gstin: bad });
    expect(labels(await copy(x, await sell(x.p))).some((l) => /IGST/.test(l))).toBe(true); // Kerala is not Tamil Nadu
    const y = await partner('dealer', { name: 'Walk In Dealer', phone: '9200000005', email: 'r3e@example.com', address: '5 Corner Lane', state: 'Tamil Nadu' });
    const s = await copy(y, await sell(y.p));
    expect(s.billedTo.gstin).toBe('');
    expect(s.itcNote).toBeNull();
    expect(labels(s).some((l) => /CGST/.test(l))).toBe(true);
  });

  it('a credit note for a return is of the kind of GST its invoice was made with', async () => {
    const x = await partner('distributor', { ...DISTRIBUTOR, name: 'Return Distributor', company: 'Return Distributor Ltd', state: undefined, phone: '9200000006', email: 'r3f@example.com' });
    const t = await sell(x.p, [{ productId: cable.id, qty: 11 }]);
    ok(await api.post(`${V}/partners/transfers/${t.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${t.id}/receive`).set(x.login.auth).send({}));
    const ret = ok(await api.post(`${V}/portal/trade/returns`).set(x.login.auth).send({ transferId: t.id, reason: 'Wrong length', lines: [{ productId: cable.id, qty: 3 }] }), 201);
    ok(await api.post(`${V}/partners/returns/${ret.id}/decide`).set(org.auth).send({ accept: true }));
    const cn = ok(await get(x.login, '/portal/trade/bills?limit=50')).items.find((b) => b.type === 'credit_note');
    const s = ok(await get(x.login, `/portal/trade/bills/${cn.id}/invoice`)).sheet;
    expect(s.title).toBe('CREDIT NOTE');
    expect(labels(s).some((l) => /IGST/.test(l))).toBe(true);
    expect(labels(s).some((l) => /CGST|SGST/.test(l))).toBe(false);
    expect(s.totals.grand).toBe(cn.total);
  });

  it('staff Stock sent: no seller = every sale in the network; seller=company = the company\'s own; seller=<distributor> = that distributor\'s; buyer narrows', async () => {
    const dist = await partner('distributor', { ...DISTRIBUTOR, name: 'Net Distributor', company: 'Net Distributor Ltd', phone: '9200000007', email: 'r3g@example.com' });
    const dealer = await partner('dealer', { ...DEALER, name: 'Net Dealer', company: 'Net Dealer Co', phone: '9200000008', email: 'r3h@example.com', gstin: gstin('33AABFT7004K1Z') });
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: dist.p.id, dealerId: dealer.p.id, creditDays: 15, creditLimit: 500000 }), 201);
    const fromCompany = await sell(dist.p, [{ productId: cam.id, qty: 6 }]);
    ok(await api.post(`${V}/partners/transfers/${fromCompany.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${fromCompany.id}/receive`).set(dist.login.auth).send({}));
    const direct = await sell(dealer.p, [{ productId: cable.id, qty: 2 }]);
    const between = ok(await api.post(`${V}/portal/trade/sales`).set(dist.login.auth).send({ buyerId: dealer.p.id, lines: [{ productId: cam.id, qty: 2, rate: 1500 }] }), 201);

    const numbers = async (query) => ok(await get(org, `/partners/transfers${query}`)).items.map((t) => t.number);
    const all = await numbers('?limit=100');
    expect(all).toEqual(expect.arrayContaining([fromCompany.number, direct.number, between.number]));
    const own = await numbers('?limit=100&seller=company');
    expect(own).toEqual(expect.arrayContaining([fromCompany.number, direct.number]));
    expect(own).not.toContain(between.number);
    expect(await numbers(`?limit=100&seller=${dist.p.id}`)).toEqual([between.number]);
    expect((await numbers(`?limit=100&buyer=${dealer.p.id}`)).sort()).toEqual([direct.number, between.number].sort());
    // the sale between the partners names both sides, and has no tax invoice of the company's
    const row = ok(await get(org, '/partners/transfers?limit=100')).items.find((t) => t.number === between.number);
    expect(row).toMatchObject({ seller: { id: dist.p.id }, buyer: { id: dealer.p.id } });
    expect((await get(org, `/partners/transfers/${between.id}/invoice`)).status).toBe(404);
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';

useTestApp();

const V = '/api/v1';
const formsOf = async (who) => {
  const r = await api.get(`${V}/assist/forms`).set(who.auth);
  expect(r.status).toBe(200);
  return r.body.data.forms;
};
const check = (who, key, field, value) => api.post(`${V}/assist/forms/${key}/check`).set(who.auth).send({ field, value });

describe('Mango fills in forms by conversation', () => {
  let org, sales, staff;
  beforeAll(async () => {
    org = await newOrg('Forms');
    await setOrgPlan(org, 'enterprise');
    [sales, staff] = await Promise.all([addMember(org, 'sales_executive'), addMember(org, 'staff')]);
  });

  it('offers the forms the person may add, with what is required taken from the form’s own rules', async () => {
    expect((await api.get(`${V}/assist/forms`)).status).toBe(401);
    const forms = await formsOf(org);
    expect(forms.map((f) => f.key)).toEqual(['customer', 'lead', 'service']);
    const customer = forms.find((f) => f.key === 'customer');
    expect(customer).toMatchObject({ title: 'customer', post: '/customers', open: '/customers/:id', named: ['name'] });
    const field = (f, name) => f.fields.find((x) => x.name === name);
    expect(field(customer, 'name')).toMatchObject({ required: true, ask: true, kind: 'name' });
    expect(field(customer, 'phone')).toMatchObject({ required: false, ask: true, kind: 'phone' });
    expect(field(customer, 'gstin')).toMatchObject({ required: false, ask: false, kind: 'gstin' });
    const lead = forms.find((f) => f.key === 'lead');
    expect(field(lead, 'firstName')).toMatchObject({ required: true });
    expect(field(lead, 'priority')).toMatchObject({ kind: 'choice', options: ['Hot', 'Warm', 'Cold'], required: false });
    expect((await formsOf(sales)).map((f) => f.key)).toEqual(['customer', 'lead']);
  });

  it('checks each answer with the same rule the create form uses', async () => {
    const bad = async (key, field, value, message) => {
      const r = await check(org, key, field, value);
      expect(r.status).toBe(200);
      expect(r.body.data).toEqual({ ok: false, error: message });
    };
    await bad('customer', 'phone', 'call me', 'Enter a valid phone number');
    await bad('customer', 'pincode', '6000', 'Pincode must be 6 digits');
    await bad('customer', 'gstin', 'ABC', 'Enter a valid 15-character GSTIN');
    await bad('customer', 'email', 'not-an-email', 'Enter a valid email');
    await bad('lead', 'priority', 'Lukewarm', expect.stringContaining('Hot'));
    for (const [key, field, value] of [['customer', 'name', 'Sample Traders'], ['customer', 'pincode', '600001'], ['lead', 'priority', 'Warm'], ['lead', 'value', '45000']]) {
      expect((await check(org, key, field, value)).body.data).toEqual({ ok: true });
    }
    // Unknown fields and forms.
    expect((await check(org, 'customer', 'password', 'x')).status).toBe(400);
    expect((await check(org, 'invoice', 'name', 'x')).status).toBe(422);
  });

  it('finds the customer or lead that already has the phone number, as saving would', async () => {
    const c = await api.post(`${V}/customers`).set(org.auth).send({ name: 'Existing Customer', phone: '9000012345' });
    expect(c.status).toBe(201);
    const dup = (await check(org, 'customer', 'phone', '9000012345')).body.data;
    expect(dup).toEqual({ ok: true, duplicate: { id: c.body.data._id || c.body.data.id, name: 'Existing Customer', to: `/customers/${c.body.data._id || c.body.data.id}` } });
    expect((await check(org, 'customer', 'phone', '9000099999')).body.data).toEqual({ ok: true });

    const l = await api.post(`${V}/leads`).set(org.auth).send({ firstName: 'Existing', lastName: 'Lead', phone: '9000054321', email: 'lead@example.com' });
    expect(l.status).toBe(201);
    expect((await check(org, 'lead', 'phone', '9000054321')).body.data.duplicate).toMatchObject({ name: 'Existing Lead' });
    expect((await check(org, 'lead', 'email', 'LEAD@example.com')).body.data.duplicate).toMatchObject({ name: 'Existing Lead' });
  });

  it('offers nothing to someone who may not add customers or leads', async () => {
    expect(await formsOf(staff)).toEqual([]);
    expect((await check(staff, 'customer', 'name', 'Someone')).status).toBe(403);
    expect((await check(staff, 'lead', 'phone', '9000054321')).status).toBe(403);
  });
});

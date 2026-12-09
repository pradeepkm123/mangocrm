import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { gstinCheckChar } from '../src/modules/serviceops/gstin.js';

useTestApp();

const V = '/api/v1';
const validGstin = (first14) => first14 + gstinCheckChar(first14);

describe('customer form: pincode and GSTIN fetch', () => {
  let org, tech;
  beforeAll(async () => {
    org = await newOrg('Cust form');
    tech = await addMember(org, 'technician');
  });

  it('saves a 6-digit pincode, rejects anything else, and exports it', async () => {
    const r = await api.post(`${V}/customers`).set(org.auth).send({ name: 'M/s. Maharaja Bakery', phone: '9842454157', address: 'East Main Street', city: 'Pudukkottai', pincode: '622001', state: 'Tamil Nadu' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ name: 'M/s. Maharaja Bakery', pincode: '622001', city: 'Pudukkottai' });
    const id = r.body.data.id;

    expect((await api.patch(`${V}/customers/${id}`).set(org.auth).send({ pincode: '62200' })).status).toBe(422);
    expect((await api.patch(`${V}/customers/${id}`).set(org.auth).send({ pincode: '62200A' })).status).toBe(422);
    const up = await api.patch(`${V}/customers/${id}`).set(org.auth).send({ pincode: '622002' });
    expect(up.status).toBe(200);
    expect(up.body.data.pincode).toBe('622002');

    const csv = await api.get(`${V}/customers/export`).set(org.auth);
    expect(csv.status).toBe(200);
    const [head, ...rows] = csv.text.trim().split(/\r?\n/);
    expect(head).toContain('Pincode');
    const col = head.split(',').indexOf('Pincode');
    expect(rows.find((l) => l.includes('Maharaja Bakery')).split(',')[col]).toBe('622002');
  });

  it('GSTIN fetch checks the number and fills the state; no provider means no made-up name', async () => {
    const saved = process.env.GST_LOOKUP_URL;
    delete process.env.GST_LOOKUP_URL;
    try {
      const g = validGstin('33ABCDE1234F1Z');
      const r = await api.get(`${V}/customers/gstin/${g}`).set(org.auth);
      expect(r.status).toBe(200);
      expect(r.body.data).toEqual({ gstin: g, state: 'Tamil Nadu', provider: false });

      // A typing mistake (wrong check character) is caught before any lookup.
      const wrong = g.slice(0, 14) + (g[14] === 'A' ? 'B' : 'A');
      const bad = await api.get(`${V}/customers/gstin/${wrong}`).set(org.auth);
      expect(bad.status).toBe(400);
      expect(bad.body.error?.message || bad.body.message).toMatch(/check digit/);

      // Only people who can create or edit customers may look GSTINs up.
      expect((await api.get(`${V}/customers/gstin/${g}`).set(tech.auth)).status).toBe(403);
    } finally {
      if (saved !== undefined) process.env.GST_LOOKUP_URL = saved;
    }
  });
});

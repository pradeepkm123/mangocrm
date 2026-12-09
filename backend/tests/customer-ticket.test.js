import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, addMember } from './helpers.js';
import { coordsFromMapsLink, isMapsLink } from '../src/utils/maps.js';

useTestApp();

const V = '/api/v1';

describe('Google Maps links', () => {
  it('accepts only https Google Maps links', () => {
    for (const ok of [
      'https://www.google.com/maps?q=13.0418,80.2341',
      'https://www.google.co.in/maps/place/Anna+Nagar/@13.0850,80.2101,15z',
      'https://maps.google.com/?q=11.0168,76.9558',
      'https://maps.app.goo.gl/AbCdEf123',
      'https://goo.gl/maps/xyz',
    ]) expect(isMapsLink(ok), ok).toBe(true);
    for (const bad of [
      'http://www.google.com/maps?q=13.0418,80.2341', // not https
      'https://www.google.com/search?q=cctv', // Google, but not Maps
      'https://evil.example/maps?q=13,80',
      'https://google.com.evil.example/maps',
      'https://user:pw@maps.google.com/?q=1,2',
      'https://goo.gl/abc', // a goo.gl link that is not a map
      'javascript:alert(1)',
      'not a link',
    ]) expect(isMapsLink(bad), bad).toBe(false);
  });

  it('reads the coordinates written in the link, and none from a short share link', () => {
    expect(coordsFromMapsLink('https://www.google.com/maps?q=13.0418,80.2341')).toEqual({ lat: 13.0418, lng: 80.2341 });
    expect(coordsFromMapsLink('https://www.google.com/maps/search/?api=1&query=11.0168%2C76.9558')).toEqual({ lat: 11.0168, lng: 76.9558 });
    expect(coordsFromMapsLink('https://www.google.com/maps/dir/?api=1&destination=9.9252,78.1198')).toEqual({ lat: 9.9252, lng: 78.1198 });
    // The place's own pin wins over the map's centre.
    expect(coordsFromMapsLink('https://www.google.com/maps/place/Shop/@13.08,80.21,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d13.0851!4d80.2102')).toEqual({ lat: 13.0851, lng: 80.2102 });
    expect(coordsFromMapsLink('https://www.google.co.in/maps/@12.9716,77.5946,14z')).toEqual({ lat: 12.9716, lng: 77.5946 });
    expect(coordsFromMapsLink('https://maps.app.goo.gl/AbCdEf123')).toBeNull();
    expect(coordsFromMapsLink('https://www.google.com/maps?q=95.1,80.2')).toBeNull(); // no such latitude
    expect(coordsFromMapsLink('https://www.google.com/maps?q=Anna+Nagar+Chennai')).toBeNull();
    expect(coordsFromMapsLink('')).toBeNull();
  });
});

describe('new ticket: customer list with ticket counts, issue types and a map link', () => {
  let org, other, tech, support;
  beforeAll(async () => {
    org = await newOrg('Desk');
    other = await newOrg('Other desk');
    tech = await addMember(org, 'technician');
    support = await addMember(org, 'support_executive');
  });

  it('lists customers with how many tickets they have and how many are open, counting only this company', async () => {
    const a = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Mr. Arun Prakash', phone: '9840011223', city: 'Chennai' })).body.data;
    const b = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Lakshmi Textiles', company: 'Lakshmi Textiles', phone: '9840011224' })).body.data;
    const x = (await api.post(`${V}/customers`).set(other.auth).send({ name: 'Elsewhere Traders', phone: '9840011225' })).body.data;
    const t1 = (await api.post(`${V}/services`).set(org.auth).send({ customerId: a.id, issueType: 'No display' })).body.data;
    await api.post(`${V}/services`).set(org.auth).send({ customerId: a.id, issueType: 'Camera offline' });
    expect((await api.post(`${V}/services/${t1.id}/status`).set(org.auth).send({ status: 'Cancelled', cancelReason: 'Duplicate ticket.' })).status).toBe(200);
    // Another company's ticket for its own customer never counts here.
    await api.post(`${V}/services`).set(other.auth).send({ customerId: x.id, issueType: 'No display' });

    const r = await api.get(`${V}/customers/pick`).set(support.auth);
    expect(r.status).toBe(200);
    const byId = new Map(r.body.data.map((c) => [c.id, c]));
    expect(byId.get(a.id)).toMatchObject({ name: 'Mr. Arun Prakash', tickets: 2, openTickets: 1 });
    expect(byId.get(b.id)).toMatchObject({ tickets: 0, openTickets: 0 });
    expect(byId.has(x.id)).toBe(false);
    // Search by phone keeps the counts.
    const s = await api.get(`${V}/customers/pick?q=9840011223`).set(support.auth);
    expect(s.body.data).toHaveLength(1);
    expect(s.body.data[0]).toMatchObject({ id: a.id, tickets: 2, openTickets: 1 });
  });

  it('saves several issue types, and a Google Maps link with coordinates pins the site', async () => {
    const r = await api.post(`${V}/services`).set(org.auth).send({
      kind: 'Service',
      customer: { name: 'Ms. Revathi', phone: '9840099887', address: '12, Lake View Road', city: 'Chennai' },
      issueType: 'No display, Camera offline',
      visitMode: 'onsite',
      technicianId: tech.id,
      mapUrl: 'https://www.google.com/maps?q=13.0418,80.2341',
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ issueType: 'No display, Camera offline', mapUrl: 'https://www.google.com/maps?q=13.0418,80.2341' });
    expect(r.body.data.siteLocation).toMatchObject({ lat: 13.0418, lng: 80.2341, source: 'link' });
    expect(r.body.data.history.map((h) => h.note)).toEqual(['Service created', 'Customer location pinned from the Google Maps link']);

    const job = (await api.get(`${V}/services/${r.body.data.id}/job`).set(org.auth)).body.data;
    expect(job.location).toMatchObject({ lat: 13.0418, lng: 80.2341, source: 'link' });
    // The technician's job card carries the link too.
    const cards = (await api.get(`${V}/tech/jobs`).set(tech.auth)).body.data;
    expect((cards.items || cards.data || cards).find((c) => c.id === r.body.data.id)).toMatchObject({ mapUrl: 'https://www.google.com/maps?q=13.0418,80.2341' });
  });

  it('keeps a short share link as the map link without a pin, and refuses links that are not Google Maps', async () => {
    const cust = (await api.post(`${V}/customers`).set(org.auth).send({ name: 'Kumar Stores', phone: '9840077665' })).body.data;
    const short = await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, mapUrl: 'https://maps.app.goo.gl/AbCdEf123' });
    expect(short.status).toBe(201);
    expect(short.body.data.mapUrl).toBe('https://maps.app.goo.gl/AbCdEf123');
    expect(short.body.data.siteLocation).toBeUndefined();
    expect(short.body.data.history).toHaveLength(1);

    for (const mapUrl of ['https://evil.example/maps?q=13,80', 'http://maps.google.com/?q=13,80', 'javascript:alert(1)']) {
      const bad = await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, mapUrl });
      expect(bad.status, mapUrl).toBe(422);
    }
    // An empty link is the same as none.
    const none = await api.post(`${V}/services`).set(org.auth).send({ customerId: cust.id, mapUrl: '' });
    expect(none.status).toBe(201);
    expect(none.body.data.mapUrl).toBeUndefined();
  });
});

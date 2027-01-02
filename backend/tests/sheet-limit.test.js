import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import env from '../src/config/env.js';
import { sheetLimit } from '../src/utils/sheet-limit.js';

/**
 * The limit on the sheet and PDF routes counts each signed-in person on their own (the way the general API allowance does), so an office
 * that shares one public address, or partners on one mobile network address, do not use up each other's minute. Made-up ids only.
 */
const token = (sub, secret = env.JWT_ACCESS_SECRET) => jwt.sign({ sub, tid: 'tenant-1' }, secret, { algorithm: 'HS256', expiresIn: '5m' });
const ADDRESS = '203.0.113.7';

const app = (limit) => {
  const a = express();
  a.set('trust proxy', 1);
  a.get('/sheet', sheetLimit(limit), (_req, res) => res.json({ ok: true }));
  return a;
};
const ask = (a, bearer) => {
  const r = request(a).get('/sheet').set('X-Forwarded-For', ADDRESS);
  return bearer ? r.set('Authorization', `Bearer ${bearer}`) : r;
};

describe('the sheet and PDF limit', () => {
  it('one person uses up their own minute, and a colleague on the same address still has theirs', async () => {
    const a = app(3);
    const anna = token('person-anna');
    for (let i = 0; i < 3; i++) expect((await ask(a, anna)).status).toBe(200);
    const over = await ask(a, anna);
    expect(over.status).toBe(429);
    expect(over.body.error.message).toMatch(/Please wait a minute/);
    // same address, another person: not held up by Anna
    for (let i = 0; i < 3; i++) expect((await ask(a, token('person-bilal'))).status).toBe(200);
    expect((await ask(a, token('person-bilal'))).status).toBe(429);
  });

  it('a request with no token, and one with a forged token, count against the address: nobody picks a fresh allowance by naming someone', async () => {
    const a = app(3);
    for (let i = 0; i < 3; i++) expect((await ask(a, null)).status).toBe(200);
    expect((await ask(a, null)).status).toBe(429);
    const b = app(3);
    for (let i = 0; i < 3; i++) expect((await ask(b, token(`person-${i}`, 'not-the-servers-secret-at-all-0001'))).status).toBe(200);
    expect((await ask(b, token('person-9', 'not-the-servers-secret-at-all-0001'))).status).toBe(429);
    // a real person is not held up by the forgeries from that address
    expect((await ask(b, token('person-real'))).status).toBe(200);
  });
});

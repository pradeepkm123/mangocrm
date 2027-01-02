import { describe, it, expect } from 'vitest';
import jwt from 'jsonwebtoken';
import env from '../src/config/env.js';
import { apiRateKey, PERSON_LIMIT, ADDRESS_LIMIT } from '../src/middleware/rateKey.js';

const token = (sub, tid = 't1', secret = env.JWT_ACCESS_SECRET, opts = {}) => jwt.sign({ sub, tid }, secret, { algorithm: 'HS256', expiresIn: '5m', ...opts });
const req = (authorization, ip = '203.0.113.7') => ({ headers: authorization ? { authorization } : {}, ip });

describe('the general API allowance counts each signed-in person on their own', () => {
  it('two people on one address do not share a key', () => {
    const a = apiRateKey(req(`Bearer ${token('u1')}`));
    const b = apiRateKey(req(`Bearer ${token('u2')}`));
    expect(a).toBe('u:t1:u1');
    expect(b).toBe('u:t1:u2');
    expect(a).not.toBe(b);
  });

  it('the same person from two addresses is one key', () => {
    expect(apiRateKey(req(`Bearer ${token('u1')}`, '203.0.113.7'))).toBe(apiRateKey(req(`Bearer ${token('u1')}`, '198.51.100.9')));
  });

  it('a person of another company with the same user id is another key', () => {
    expect(apiRateKey(req(`Bearer ${token('u1', 't1')}`))).not.toBe(apiRateKey(req(`Bearer ${token('u1', 't2')}`)));
  });

  it('a request with no token, or a bad one, counts against the address (a forged token cannot choose a key)', () => {
    const byAddress = apiRateKey(req(undefined));
    expect(byAddress.startsWith('ip:')).toBe(true);
    expect(apiRateKey(req('Bearer not-a-token'))).toBe(byAddress);
    expect(apiRateKey(req(`Bearer ${token('u1', 't1', 'some-other-secret-that-is-long-enough')}`))).toBe(byAddress);
    expect(apiRateKey(req(`Bearer ${token('u1', 't1', env.JWT_ACCESS_SECRET, { expiresIn: '-1m' })}`))).toBe(byAddress);
    expect(apiRateKey(req('Basic abc'))).toBe(byAddress);
  });

  it('a person gets a larger allowance than an address', () => {
    expect(PERSON_LIMIT).toBeGreaterThan(ADDRESS_LIMIT);
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { FileObject, User } from '../src/models/index.js';
import nodemailer from 'nodemailer';
import { UPLOAD_QUOTA } from '../src/services/files.service.js';
import { factories } from '../src/modules/mail/transport.js';

useTestApp();

/**
 * The adversarial review of the file guard and the upload limits (services/file-guards.js, services/files.service.js):
 * what a hostile employee can do with real requests that the builder's own tests do not try.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const upload = (who, purpose, { field = 'purpose', data = PNG, type = 'image/png' } = {}) =>
  api.post(`${V}/files`).set(who.auth).field(field, purpose).attach('file', data, { filename: type === 'image/png' ? 'pic.png' : 'doc.pdf', contentType: type });
const delFile = (who, id) => api.delete(`${V}/files/${id}`).set(who.auth);
const grant = (who, perms) => User.updateOne({ _id: who.id }, { $set: { permGrants: perms } }).setOptions(X);
const oid = () => new mongoose.Types.ObjectId();
/** Bytes held in the file store (GridFS) for this company: what a quota is there to bound. */
const stored = async (tenantId) => mongoose.connection.db.collection('files.files').countDocuments({ 'metadata.tenantId': { $in: [String(tenantId), new mongoose.Types.ObjectId(String(tenantId))] } });

let org, tenantId, plain;
let n = 0;
async function member(extra = {}) {
  n += 1;
  const email = `rev${n}-${Date.now()}@example.com`;
  const created = ok(await api.post(`${V}/users`).set(org.auth).send({ name: `Rev ${n}`, email, roleId: plain, password: 'Passw0rd!', ...extra }), 201);
  const login = await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' });
  return { id: created.user.id, email, auth: { Authorization: `Bearer ${login.body.data.accessToken}` } };
}

beforeAll(async () => {
  org = await newOrg('GuardReview');
  await setOrgPlan(org, 'enterprise');
  tenantId = org.user.tenantId;
  plain = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Plain', scope: 'own', permissions: ['dashboard.view'] }), 201).id;
  await addMember(org, 'hr');
});


const sizeOf = (who) => FileObject.countDocuments({ ownerId: who.id }).setOptions(X);

describe('what is stored is what is counted', () => {
  it('a purpose sent as a list is refused before anything is stored', async () => {
    const who = await member();
    await grant(who, ['hrms.self']);
    const before = await stored(tenantId);
    for (const field of ['purpose[]', 'purpose[x]']) {
      const res = await upload(who, 'hr.grievance', { field });
      expect(res.status, field).toBe(400);
    }
    expect(await stored(tenantId)).toBe(before);
    expect(await sizeOf(who)).toBe(0);
  });

  it('removing an upload that is on no record gives its bytes back, so deleting and uploading again never grows the storage', async () => {
    const who = await member();
    await grant(who, ['hrms.self']);
    const cap = UPLOAD_QUOTA.grievance.unattached.files;
    const ids = [];
    for (let i = 0; i < cap; i += 1) ids.push(ok(await upload(who, 'hr.grievance'), 201).id);
    expect((await upload(who, 'hr.grievance')).status).toBe(429);
    const before = await stored(tenantId);
    for (let round = 0; round < 3; round += 1) {
      expect((await delFile(who, ids.shift())).status).toBe(204);
      ids.push(ok(await upload(who, 'hr.grievance'), 201).id);
    }
    expect(await stored(tenantId), 'the file store after three rounds of delete and upload').toBe(before);
    // A file that is on a record is not the person's to take the bytes from: an administrator removing it keeps the record's copy intact until the record lets go.
    const kept = ok(await upload(who, 'user.photo'), 201);
    await FileObject.updateOne({ _id: kept.id }, { $set: { ref: { kind: 'User', id: oid() } } }).setOptions(X);
    const blobs = await stored(tenantId);
    expect((await delFile(org, kept.id)).status).toBe(204);
    expect(await stored(tenantId)).toBe(blobs);
  });

  it('uploads sent at the same moment cannot pass the limit together', async () => {
    const who = await member();
    await grant(who, ['hrms.self']);
    const cap = UPLOAD_QUOTA.grievance.unattached.files;
    const before = await stored(tenantId);
    const res = await Promise.all(Array.from({ length: cap * 3 }, () => upload(who, 'hr.grievance')));
    const accepted = res.filter((r) => r.status === 201).length;
    expect(accepted, 'accepted uploads').toBeLessThanOrEqual(cap);
    expect(res.filter((r) => r.status !== 201 && r.status !== 429).map((r) => r.status)).toEqual([]);
    // Whatever was refused left nothing behind: what is stored is what is counted.
    expect(await sizeOf(who)).toBe(accepted);
    expect((await stored(tenantId)) - before).toBe(accepted);
  });
});

describe('an upload that is used is on the record that uses it', () => {
  const original = { ...factories };
  it('an email’s attachments go with the email, so they stop counting as unused uploads', async () => {
    const sent = [];
    factories.smtp = async () => {
      const t = nodemailer.createTransport({ jsonTransport: true });
      t.verify = async () => true;
      const real = t.sendMail.bind(t);
      t.sendMail = async (mail) => { const info = await real(mail); sent.push(mail); return { ...info, response: '250 OK', accepted: [].concat(mail.to) }; };
      return t;
    };
    factories.imap = async () => ({ connect: async () => {}, logout: async () => {}, close: () => {} });
    try {
      const who = await member();
      await grant(who, ['mail.use']);
      const saved = await api.put(`${V}/mail/me`).set(who.auth).send({ email: who.email, fromName: 'Rev', password: 'app-pass-123', smtp: { host: 'smtp.example.com', port: 465, security: 'ssl' }, imap: { host: 'imap.example.com', port: 993, security: 'ssl' } });
      expect(saved.status, JSON.stringify(saved.body)).toBe(200);
      const f = ok(await upload(who, 'mail.attachment', { data: Buffer.from('%PDF-1.4 quote'), type: 'application/pdf' }), 201);
      const r = await api.post(`${V}/mail/send`).set(who.auth).send({ to: ['ravi@customer.in'], subject: 'Quote', text: 'Attached.', fileIds: [f.id] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      expect(sent).toHaveLength(1);
      expect((await FileObject.findById(f.id).setOptions(X).lean()).ref).toMatchObject({ kind: 'MailLog' });
    } finally {
      Object.assign(factories, original);
    }
  });
});

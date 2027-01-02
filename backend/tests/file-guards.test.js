import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { FileObject, User, BillingDoc, Service, Task } from '../src/models/index.js';
import { Chat } from '../src/modules/chat/model.js';
import { Conversation, ConversationMessage } from '../src/modules/conversations/model.js';
import { WaNumber, WaThread, WaMessage } from '../src/modules/whatsapp/model.js';
import { Attendance } from '../src/modules/hr/models.js';
import { FieldVisit } from '../src/modules/field/model.js';
import { Project } from '../src/modules/projects/model.js';
import { WarrantyCase } from '../src/modules/serviceops/model.js';
import { ServiceRequest } from '../src/modules/mypages/model.js';
import { Purchase } from '../src/modules/billing-plus/model.js';
import { PurchaseOrder, GoodsReceipt, VendorClaim } from '../src/modules/procure/models.js';
import { GUARDS, knownPurposes, guardFor, registry } from '../src/services/file-guards.js';
import { STALE_DAYS, UPLOAD_QUOTA } from '../src/services/files.service.js';

useTestApp();

/**
 * Files by their id (GET and DELETE /files/:id): one guard per purpose (services/file-guards.js). For every purpose in
 * the registry: the uploader gets it, a colleague who may not see the record it is on is told it is not found (404, never
 * 403, so ids are not confirmed), and the person who may see the record gets it. Unknown purposes: the uploader only.
 * A second test reads the source and fails when a purpose used anywhere is missing from the registry.
 */
const V = '/api/v1';
const X = { crossTenant: true };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const upload = (who, purpose, { type = 'image/png', name = 'pic.png', data = PNG } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', data, { filename: name, contentType: type });
const getFile = (who, id) => api.get(`${V}/files/${id}`).set(who.auth);
const delFile = (who, id) => api.delete(`${V}/files/${id}`).set(who.auth);
const oid = () => new mongoose.Types.ObjectId();

let org, tenantId, admin, hr, up, lead, stranger, other;
let n = 0;

/** A member of the company in a custom role (the role decides the scope; what the row needs is granted to the person). */
async function member(roleId, extra = {}) {
  n += 1;
  const email = `guard${n}-${Date.now()}@example.com`;
  const created = ok(await api.post(`${V}/users`).set(org.auth).send({ name: `Guard ${n}`, email, roleId, password: 'Passw0rd!', ...extra }), 201);
  const login = await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' });
  return { id: created.user.id, email, auth: { Authorization: `Bearer ${login.body.data.accessToken}` } };
}
const grant = (who, perms) => User.updateOne({ _id: who.id }, { $set: { permGrants: perms } }).setOptions(X);
/** A record of another module, inserted as the minimum its guard reads (the guards read what the module's own route reads). */
async function insert(Model, doc = {}) {
  const _id = oid();
  // Tickets and cases carry a number that is unique per company.
  const numbered = Model.modelName === 'Service' ? { ticketNo: `T-${_id}` } : Model.modelName === 'WarrantyCase' ? { caseNo: `W-${_id}` } : {};
  await Model.collection.insertOne({ _id, tenantId: new mongoose.Types.ObjectId(String(tenantId)), createdAt: new Date(), updatedAt: new Date(), ...numbered, ...doc });
  return _id;
}
const ref = (kind, id) => ({ kind, id });
/** createdAt is immutable for the model: to make a file old, write it the way the database would have had it. */
const age = (filter, days) => FileObject.collection.updateMany(filter, { $set: { createdAt: new Date(Date.now() - days * 864e5) } });
const idOf = (who) => new mongoose.Types.ObjectId(who.id);

beforeAll(async () => {
  org = await newOrg('Guards');
  await setOrgPlan(org, 'enterprise');
  tenantId = org.user.tenantId;
  admin = { ...org, id: org.user.id };
  const plain = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Plain', scope: 'own', permissions: ['dashboard.view'] }), 201);
  const team = ok(await api.post(`${V}/roles`).set(org.auth).send({ name: 'Team lead', scope: 'team', permissions: ['dashboard.view'] }), 201);
  up = await member(plain.id);
  stranger = await member(plain.id);
  lead = await member(team.id);
  // The lead leads the uploader (so a role's team scope reaches the uploader's records), the stranger leads nobody.
  await User.updateOne({ _id: up.id }, { $set: { managerId: lead.id } }).setOptions(X);
  hr = await addMember(org, 'hr');
  other = await newOrg('Other company');
  await setOrgPlan(other, 'enterprise');
});

/**
 * One row per purpose in the registry:
 *   uploader (default `up`), grants (`both`: the viewer and the stranger hold it, so only the record keeps the stranger out;
 *   `viewer`: only the viewer), `attach(f)` makes the record and returns the ref, `seen` is what the record-permitted person
 *   gets (default 200; an audited paper is a 403 that says where to go), `company` rows are open to everyone once attached.
 */
const ROWS = [
  { purpose: 'user.photo', company: true, attach: async () => ref('User', oid()) },
  { purpose: 'product.photo', company: true, attach: async () => ref('Product', oid()) },
  { purpose: 'product.document', company: true, attach: async () => ref('Product', oid()) },
  { purpose: 'billing.logo', company: true, attach: async () => ref('BillingSettings', oid()) },
  { purpose: 'billing.signature', viewer: ['billing.view'], attach: async () => ref('BillingSettings', oid()) },
  { purpose: 'billing.seal', viewer: ['billing.view'], attach: async () => ref('BillingSettings', oid()) },
  { purpose: 'billing.delivery', viewer: ['billing.view'], attach: async () => ref('BillingDoc', await insert(BillingDoc, { type: 'challan' })) },
  { purpose: 'chat.media', both: ['chat.use'], attach: async () => ref('chat', await insert(Chat, { kind: 'group', name: 'Team', members: [{ userId: idOf(lead), role: 'admin' }] })) },
  {
    purpose: 'conversation.file', viewer: ['purchases.view'], stranger: ['billing.view'],
    attach: async (f) => ref('ConversationMessage', await message(f, 'vendor')),
  },
  {
    purpose: 'portal.message', viewer: ['billing.view'], stranger: ['purchases.view'],
    attach: async (f) => ref('ConversationMessage', await message(f, 'dealer')),
  },
  {
    purpose: 'customer.64b000000000000000000001', viewer: ['warranty.view'], stranger: ['purchases.view'],
    attach: async (f) => ref('ConversationMessage', await message(f, 'customer')),
  },
  { purpose: 'customer.64b000000000000000000002', viewer: ['services.view'], attach: async () => ref('ServiceRequest', await insert(ServiceRequest, { number: 'SR-1', dealerId: null })), name: 'customer.* (a service request)' },
  { purpose: 'whatsapp.inbound', both: ['whatsapp.view'], attach: async () => ref('WaMessage', (await thread()).message) },
  { purpose: 'whatsapp.media', both: ['whatsapp.view'], attach: async () => ref('WaThread', (await thread()).thread), name: 'whatsapp.media (a chat)' },
  { purpose: 'whatsapp.media', viewer: ['whatsapp.view'], attach: async () => ref('WaTemplate', oid()), name: 'whatsapp.media (a template picture)' },
  { purpose: 'whatsapp.media', viewer: ['whatsapp.bulk'], attach: async () => ref('WaCampaign', oid()), name: 'whatsapp.media (a campaign picture)' },
  { purpose: 'whatsapp.audience', only: true },
  { purpose: 'mail.attachment', only: true },
  { purpose: 'payment.proof', viewer: ['payments.verify'], attach: async () => ref('PaymentCheck', oid()) },
  { purpose: 'portal.payment', viewer: ['payments.verify'], attach: async () => ref('PaymentCheck', oid()) },
  { purpose: 'portal.credit', viewer: ['billing.view'], attach: async () => ref('PartnerCreditRequest', oid()) },
  { purpose: 'portal.invoice', viewer: ['purchases.view'], attach: async () => ref('PurchaseOrder', await insert(PurchaseOrder)) },
  { purpose: 'grn.photo', viewer: ['inventory.view'], attach: async () => ref('GoodsReceipt', await insert(GoodsReceipt)), name: 'grn.photo (a goods receipt)' },
  { purpose: 'grn.photo', viewer: ['purchases.view'], attach: async () => ref('VendorClaim', await insert(VendorClaim)), name: 'grn.photo (a vendor claim)' },
  { purpose: 'attendance.selfie', viewer: ['attendance.manage'], attach: async () => ref('Attendance', await insert(Attendance, { userId: idOf(up), date: '2027-01-01' })) },
  { purpose: 'expense.receipt', viewer: ['expenses.view'], attach: async () => ref('Expense', oid()) },
  { purpose: 'purchase.bill', viewer: ['purchases.view'], attach: async () => ref('Purchase', await insert(Purchase)) },
  { purpose: 'price_list', viewer: ['price_list.view'], attach: async () => ref('PriceList', tenantId) },
  { purpose: 'rewards.gift', viewer: ['rewards.view'], attach: async () => ref('RewardGift', oid()) },
  { purpose: 'field.photo', viewer: ['field.view_team'], stranger: ['field.use'], attach: async () => ref('FieldVisit', await insert(FieldVisit, { userId: idOf(up) })) },
  { purpose: 'project.file', both: ['projects.view', 'chat.use'], attach: async () => ref('project', await insert(Project, { ownerId: idOf(up), createdBy: idOf(up), members: [] })) },
  { purpose: 'service.photo', both: ['services.view'], attach: async () => ref('Service', await insert(Service, { technicianId: idOf(up), createdBy: idOf(up) })) },
  { purpose: 'service.signature', both: ['services.view'], attach: async () => ref('Service', await insert(Service, { technicianId: idOf(up), createdBy: idOf(up) })) },
  { purpose: 'service.voice', both: ['services.view'], attach: async () => ref('Service', await insert(Service, { technicianId: idOf(up), createdBy: idOf(up) })) },
  { purpose: 'warranty.photo', both: ['warranty.view'], attach: async () => ref('WarrantyCase', await insert(WarrantyCase, { engineerId: idOf(up), createdBy: idOf(up) })) },
  { purpose: 'warranty.voice', both: ['warranty.view'], attach: async () => ref('WarrantyCase', await insert(WarrantyCase, { engineerId: idOf(up), createdBy: idOf(up) })) },
  { purpose: 'task.proof', both: ['tasks.view'], attach: async () => ref('task', await insert(Task, { assigneeId: idOf(up), createdBy: idOf(up), title: 'Fit the camera' })) },
  { purpose: 'task.voice', both: ['tasks.view'], attach: async () => ref('task', await insert(Task, { assigneeId: idOf(up), createdBy: idOf(up), title: 'Voice' })) },
  // A vendor's papers open only from the vendor's documents: whoever may read vendors is sent there (403), nobody else is told it exists.
  { purpose: 'vendor.document', viewer: ['vendors.view'], seen: 403, attach: async () => ref('Vendor', oid()) },
  // HR's files: the uploader sees an unattached one (without a link); on a record, HR is sent to the audited opener and nobody else is told it exists.
  ...['hr.doc', 'hr.asset', 'hr.exit', 'hr.policy'].map((purpose) => ({ purpose, uploader: 'hr', hr: true, attach: async () => ref('EmployeeDocument', oid()) })),
  { purpose: 'hr.grievance', grievance: true, hr: true, attach: async () => ref('Grievance', oid()) },
  // News: HR for any; an employee only while the post or event is addressed to them.
  { purpose: 'news.post', news: 'post' },
  { purpose: 'news.event', news: 'event' },
  // Old Data: no link ever; the sender has it until it is sent, then only Finance / Super Admin are sent to the opener (tests/olddata.test.js).
  { purpose: 'olddata.file', oldData: true },
];

/** A conversation between the company and a vendor / dealer / customer, and one message of it. */
async function message(f, counterpart) {
  const conv = await insert(Conversation, { kind: 'company_partner', company: true, counterpart, partnerIds: [], pairKey: `t:${oid()}`, refKey: 'general' });
  return insert(ConversationMessage, { conversationId: conv, seq: 1, text: 'hello', fileIds: [new mongoose.Types.ObjectId(f.id)] });
}
/** A WhatsApp chat assigned to the uploader (so the lead's team scope reaches it and the stranger's does not). */
async function thread() {
  const number = await insert(WaNumber, { label: 'Sales', enabled: true, access: 'everyone', memberIds: [] });
  const t = await insert(WaThread, { numberId: number, phone: '919999900001', assigneeId: idOf(up), helperIds: [] });
  const m = await insert(WaMessage, { threadId: t, numberId: number, direction: 'in', status: 'received', type: 'image' });
  return { thread: t, message: m };
}

const label = (r) => r.name || r.purpose;

describe('every purpose in the registry: the uploader, a colleague, and the person who may see the record', () => {
  it.each(ROWS.filter((r) => !r.news && !r.oldData).map((r) => [label(r), r]))('%s', async (_title, r) => {
    // Permissions for this row: the viewer (a team lead) holds `viewer` + `both`; the stranger only `both` + `stranger`.
    await grant(lead, [...(r.both || []), ...(r.viewer || [])]);
    await grant(stranger, [...(r.both || []), ...(r.stranger || [])]);
    const uploader = r.uploader === 'hr' ? hr : up;
    if (r.grievance) await grant(up, ['hrms.self']);
    const f = ok(await upload(uploader, r.purpose), 201);

    // Not on a record yet: the uploader has it (an HR file without a link), everybody else is told it is not found: another
    // company, a colleague, the Super Admin and HR too.
    const mine = ok(await getFile(uploader, f.id));
    expect(mine.id, label(r)).toBe(f.id);
    if (r.hr) expect(mine.url, label(r)).toBeNull();
    else expect(mine.url, label(r)).toMatch(/sig=/);
    for (const who of [lead, stranger, admin, other]) {
      expect((await getFile(who, f.id)).status, `${label(r)}: ${who.email} before it is attached`).toBe(404);
      expect((await delFile(who, f.id)).status, `${label(r)}: delete by ${who.email} before it is attached`).toBe(404);
    }

    if (r.only) {
      // Only the uploader, whatever it is put on.
      await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('MailLog', oid()) } }).setOptions(X);
      for (const who of [lead, stranger, admin]) expect((await getFile(who, f.id)).status, `${label(r)} ${who.email}`).toBe(404);
      expect((await getFile(uploader, f.id)).status).toBe(200);
      return;
    }

    // On a record.
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: await r.attach(f) } }).setOptions(X);
    expect((await getFile(other, f.id)).status, `${label(r)}: another company`).toBe(404);
    if (r.company) {
      // Company-wide once attached.
      for (const who of [lead, stranger, admin, uploader]) expect((await getFile(who, f.id)).status, `${label(r)} ${who.email}`).toBe(200);
      // ...but it leaves a record through the record, not by its id.
      for (const who of [stranger, uploader]) expect((await delFile(who, f.id)).status, `${label(r)}: delete by ${who.email}`).toBe(403);
    } else if (r.hr) {
      // HR (hrms.manage) and the uploader are sent to the audited record, 403 and never a link; nobody else is told it exists.
      for (const who of [hr, admin, uploader]) {
        const res = await getFile(who, f.id);
        expect(res.status, `${label(r)} ${who.email}`).toBe(403);
        expect(JSON.stringify(res.body)).not.toMatch(/sig=/);
      }
      for (const who of [lead, stranger]) expect((await getFile(who, f.id)).status, `${label(r)} ${who.email}`).toBe(404);
      expect((await delFile(uploader, f.id)).status).toBe(403);
      expect((await delFile(stranger, f.id)).status).toBe(404);
    } else {
      expect((await getFile(lead, f.id)).status, `${label(r)}: the person who may see the record`).toBe(r.seen || 200);
      expect((await getFile(stranger, f.id)).status, `${label(r)}: a colleague who may not`).toBe(404);
      expect((await getFile(uploader, f.id)).status, `${label(r)}: the uploader`).toBe(r.seen || 200);
      // Taken off a record through the record, not by its id: the uploader cannot, a stranger is told it is not found.
      expect((await delFile(stranger, f.id)).status, `${label(r)}: delete by a stranger`).toBe(404);
      expect((await delFile(uploader, f.id)).status, `${label(r)}: delete by the uploader once it is on a record`).toBe(403);
    }
  });

  it.each([['post'], ['event']])('news.%s: HR for any, an employee only while the post or event is addressed to them', async (kind) => {
    await grant(lead, ['hrms.self']);
    await grant(stranger, ['hrms.self']);
    const f = ok(await upload(hr, `news.${kind}`), 201);
    // Unattached: the uploader (HR) only.
    expect((await getFile(lead, f.id)).status).toBe(404);
    expect((await getFile(stranger, f.id)).status).toBe(404);
    const at = kind === 'post'
      ? ref('Announcement', ok(await api.post(`${V}/hrms/announcements`).set(hr.auth).send({ title: 'Office timings', body: 'Opens at nine.', category: 'company_news', publish: 'now', fileIds: [f.id], audience: { mode: 'people', userIds: [lead.id] } }), 201).id)
      : ref('CompanyEvent', ok(await api.post(`${V}/hrms/events`).set(hr.auth).send({ name: 'Team lunch', description: 'Lunch.', place: 'Head Office', startsAt: new Date(Date.now() + 72 * 3_600_000).toISOString(), publish: 'now', imageFileId: f.id, audience: { mode: 'people', userIds: [lead.id] } }), 201).id);
    expect(String((await FileObject.findById(f.id).setOptions(X).lean()).ref.id)).toBe(String(at.id));
    expect((await getFile(lead, f.id)).status, 'the person it is addressed to').toBe(200);
    expect((await getFile(stranger, f.id)).status, 'a colleague it is not addressed to').toBe(404);
    expect((await getFile(other, f.id)).status).toBe(404);
    for (const who of [hr, admin]) expect((await getFile(who, f.id)).status).toBe(200);
  });
});

describe('the registry is complete', () => {
  it('has a row in this table for every purpose it names, and no row for one it does not', () => {
    const rows = new Set(ROWS.map((r) => r.purpose));
    for (const p of knownPurposes()) expect(rows.has(p) || rows.has(`${p}`), `no row for ${p}`).toBe(true);
    for (const p of rows) expect(guardFor(p), `${p} is not in the registry`).toBeTruthy();
    // Each entry says in words who may get a link.
    for (const g of GUARDS) expect(g.rule.length, g.purposes.join()).toBeGreaterThan(20);
    expect(registry().length).toBe(GUARDS.length);
  });

  it('an unknown purpose is denied by default: only the uploader gets a link, and only the uploader can delete it', async () => {
    await grant(lead, ['chat.use', 'tasks.view', 'services.view', 'billing.view', 'purchases.view', 'whatsapp.view']);
    const f = ok(await upload(up, 'invented.purpose'), 201);
    expect(guardFor('invented.purpose')).toBeNull();
    expect((await getFile(up, f.id)).status).toBe(200);
    for (const who of [lead, stranger, admin, other]) expect((await getFile(who, f.id)).status, who.email).toBe(404);
    // Even on a record of any kind: nobody is named as its reader.
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('Service', oid()) } }).setOptions(X);
    for (const who of [lead, stranger, admin]) expect((await getFile(who, f.id)).status, who.email).toBe(404);
    expect((await getFile(up, f.id)).status).toBe(200);
    // Not on a record: the uploader may take it away again (what the forms do when a person cancels).
    const g = ok(await upload(up, 'invented.purpose'), 201);
    expect((await delFile(stranger, g.id)).status).toBe(404);
    expect((await delFile(up, g.id)).status).toBe(204);
    expect((await getFile(up, g.id)).status).toBe(404);
  });

  it('a file of a known purpose that was never put on a record (or is a day old and not on one) is the uploader’s alone', async () => {
    await grant(lead, ['tasks.view', 'services.view', 'chat.use']);
    const f = ok(await upload(up, 'task.proof'), 201);
    await age({ _id: new mongoose.Types.ObjectId(f.id) }, 3);
    // Even the team lead, who sees every to-do of the uploader, is told it is not found: no record holds it.
    expect((await getFile(lead, f.id)).status).toBe(404);
    expect((await getFile(up, f.id)).status).toBe(200);
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('task', await insert(Task, { assigneeId: idOf(up), createdBy: idOf(up), title: 'Proof' })) } }).setOptions(X);
    expect((await getFile(lead, f.id)).status).toBe(200);
  });
});

describe('scope: the record rule is the record’s own, not just a permission', () => {
  it('a to-do’s file is for its assignee and giver (and whoever their role’s scope reaches), not for a colleague with tasks.view', async () => {
    await grant(lead, ['tasks.view']);
    await grant(stranger, ['tasks.view']);
    const f = ok(await upload(up, 'task.proof'), 201);
    const t = await insert(Task, { assigneeId: idOf(up), createdBy: idOf(admin), title: 'Proof' });
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('task', t) } }).setOptions(X);
    expect((await getFile(lead, f.id)).status).toBe(200); // leads the assignee
    expect((await getFile(stranger, f.id)).status).toBe(404); // has the permission, not the record
    expect((await getFile(admin, f.id)).status).toBe(200); // the giver
    // Without the permission the record means nothing.
    await grant(lead, []);
    expect((await getFile(lead, f.id)).status).toBe(404);
  });

  it('a chat’s file is for the people in the chat; a ticket chat’s, for whoever may see the ticket', async () => {
    await grant(lead, ['chat.use', 'services.view']);
    await grant(stranger, ['chat.use', 'services.view']);
    const f = ok(await upload(up, 'chat.media'), 201);
    const service = await insert(Service, { technicianId: idOf(up), createdBy: idOf(up) });
    const chat = await insert(Chat, { kind: 'record', name: 'Ticket', ref: { kind: 'service', id: service }, members: [{ userId: idOf(up) }] });
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('chat', chat) } }).setOptions(X);
    expect((await getFile(lead, f.id)).status).toBe(200); // leads the technician: sees the ticket
    expect((await getFile(stranger, f.id)).status).toBe(404); // sees services, not this ticket
  });

  it('an attendance selfie is for the person, and for attendance.view_team within their team or attendance.manage over everyone', async () => {
    await grant(lead, ['attendance.view_team']);
    await grant(stranger, ['attendance.view_team']);
    const f = ok(await upload(up, 'attendance.selfie'), 201);
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('Attendance', await insert(Attendance, { userId: idOf(up), date: '2027-01-02' })) } }).setOptions(X);
    expect((await getFile(up, f.id)).status).toBe(200);
    expect((await getFile(lead, f.id)).status).toBe(200);
    expect((await getFile(stranger, f.id)).status).toBe(404);
    await grant(lead, []);
    expect((await getFile(lead, f.id)).status).toBe(404);
    expect((await getFile(admin, f.id)).status).toBe(200);
  });

  it('a WhatsApp chat’s file is for the people who may open that chat: a chat assigned to someone else is not theirs', async () => {
    await grant(lead, ['whatsapp.view']);
    await grant(stranger, ['whatsapp.view']);
    const f = ok(await upload(up, 'whatsapp.media'), 201);
    const { thread: t } = await thread();
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('WaThread', t) } }).setOptions(X);
    expect((await getFile(lead, f.id)).status).toBe(200);
    expect((await getFile(stranger, f.id)).status).toBe(404);
    // The company's own manager of WhatsApp numbers sees every chat.
    expect((await getFile(admin, f.id)).status).toBe(200);
  });

  it('a conversation’s file is for the staff who may read that kind of conversation, not for every partner’s', async () => {
    await grant(lead, ['purchases.view']);
    await grant(stranger, ['billing.view']);
    const f = ok(await upload(up, 'conversation.file'), 201);
    const conv = await insert(Conversation, { kind: 'company_partner', company: true, counterpart: 'vendor', partnerIds: [], pairKey: `t:${oid()}`, refKey: 'general' });
    const m = await insert(ConversationMessage, { conversationId: conv, seq: 1, text: 'hi', fileIds: [new mongoose.Types.ObjectId(f.id)] });
    await FileObject.updateOne({ _id: f.id }, { $set: { ref: ref('ConversationMessage', m) } }).setOptions(X);
    expect((await getFile(lead, f.id)).status).toBe(200);
    expect((await getFile(stranger, f.id)).status).toBe(404);
    // A dealer’s chat with a customer is not the company’s at all.
    const dc = await insert(Conversation, { kind: 'dealer_customer', company: false, counterpart: 'customer', partnerIds: [oid()], pairKey: `t:${oid()}`, refKey: 'general' });
    const dm = await insert(ConversationMessage, { conversationId: dc, seq: 1, text: 'hi', fileIds: [] });
    await grant(lead, ['purchases.view', 'billing.view', 'warranty.view', 'services.view']);
    const g = ok(await upload(up, 'conversation.file'), 201);
    await FileObject.updateOne({ _id: g.id }, { $set: { ref: ref('ConversationMessage', dm) } }).setOptions(X);
    expect((await getFile(lead, g.id)).status).toBe(404);
  });
});

describe('the record API still hands out its own links', () => {
  it('a to-do’s voice message is a link in the list, for whoever sees the to-do, whatever the by-id route says', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const f = ok(await upload(admin, 'task.voice', { type: 'audio/webm', name: 'v.webm', data: Buffer.from('voice') }), 201);
    const t = ok(await api.post(`${V}/tasks`).set(admin.auth).send({ title: 'Voice note', date: day, time: '17:00', voiceFileId: f.id, voiceSeconds: 3, assigneeId: up.id }), 201);
    expect(t.voiceUrl).toMatch(/sig=/);
    // The by-id route: the person it was given to (on the to-do now), the giver; not a colleague.
    await grant(up, ['tasks.view']);
    await grant(stranger, ['tasks.view']);
    expect((await getFile(up, f.id)).status).toBe(200);
    expect((await getFile(admin, f.id)).status).toBe(200);
    expect((await getFile(stranger, f.id)).status).toBe(404);
    // The link the list carried opens it (the signature is the capability), for anyone who holds it.
    expect((await api.get(t.voiceUrl.replace(/^https?:\/\/[^/]+/, ''))).status).toBe(200);
  });
});

describe('who may upload, and how much', () => {
  it('HR’s papers and company news are uploaded by HR only; an employee may upload a complaint’s attachment', async () => {
    await grant(up, ['hrms.self']);
    for (const purpose of ['hr.doc', 'hr.asset', 'hr.exit', 'hr.policy', 'hr.other', 'news.post', 'news.event']) {
      expect((await upload(up, purpose)).status, purpose).toBe(403);
      expect((await upload(hr, purpose)).status, purpose).toBe(201);
    }
    expect((await upload(up, 'hr.grievance')).status).toBe(201);
    // Without the employee pages (hrms.self) not even that.
    await grant(up, []);
    expect((await upload(up, 'hr.grievance')).status).toBe(403);
    // Any other purpose is any person's to upload (the quota below keeps it from filling the storage).
    expect((await upload(up, 'task.proof')).status).toBe(201);
  });

  const bulk = (who, purpose, count, { size = 100, ref: at, ageDays = 0 } = {}) => FileObject.insertMany(Array.from({ length: count }, () => ({
    tenantId, gridId: oid(), name: 'x.png', mime: 'image/png', size, purpose, ownerId: who.id, ...(at ? { ref: at } : {}),
    createdAt: new Date(Date.now() - ageDays * 864e5),
  })), { timestamps: false });
  const clean = (who) => FileObject.deleteMany({ ownerId: who.id }).setOptions({ ...X, withDeleted: true });

  it('a person cannot leave more than the quota of unattached files, but files on a record and stale ones do not count', async () => {
    const who = await member((await User.findById(up.id).setOptions(X).lean()).roleId);
    const cap = UPLOAD_QUOTA.unattached.files;
    await bulk(who, 'task.proof', cap - 1);
    expect((await upload(who, 'task.proof')).status, 'the last one that fits').toBe(201);
    const over = await upload(who, 'task.proof');
    expect(over.status).toBe(429);
    expect(over.body.error.code).toBe('UPLOAD_LIMIT');
    // Another person is not held to theirs; the same person's files on a record and a week-old ones are not counted.
    expect((await upload(stranger, 'task.proof')).status).toBe(201);
    await FileObject.updateMany({ ownerId: who.id }, { $set: { ref: ref('task', oid()) } }).setOptions(X);
    expect((await upload(who, 'task.proof')).status, 'once they are on records').toBe(201);
    await FileObject.updateMany({ ownerId: who.id }, { $unset: { ref: 1 } }).setOptions(X);
    await age({ ownerId: idOf(who) }, STALE_DAYS + 1);
    expect((await upload(who, 'task.proof')).status, 'once they are stale').toBe(201);
    await clean(who);
  });

  it('bytes count too', async () => {
    const who = await member((await User.findById(up.id).setOptions(X).lean()).roleId);
    await bulk(who, 'task.proof', 2, { size: Math.floor(UPLOAD_QUOTA.unattached.bytes / 2) - 50 });
    expect((await upload(who, 'task.proof')).status).toBe(201);
    expect((await upload(who, 'task.proof', { data: Buffer.concat([PNG, Buffer.alloc(200)]) })).status).toBe(429);
    await clean(who);
  });

  it('a complaint’s attachments are held tighter: so many a day, and so many waiting for a complaint that was not sent', async () => {
    const who = await member((await User.findById(up.id).setOptions(X).lean()).roleId);
    await grant(who, ['hrms.self']);
    const q = UPLOAD_QUOTA.grievance;
    // Waiting (not on a ticket): the cap.
    await bulk(who, 'hr.grievance', q.unattached.files);
    const waiting = await upload(who, 'hr.grievance');
    expect(waiting.status).toBe(429);
    expect(waiting.body.error.message).toMatch(/complaint that was not sent/);
    // Sent ones (on a ticket) count for the day: 30 in 24 hours, then no more.
    await FileObject.updateMany({ ownerId: who.id }, { $set: { ref: ref('Grievance', oid()) } }).setOptions(X);
    await bulk(who, 'hr.grievance', q.day.files - q.unattached.files, { ref: ref('Grievance', oid()) });
    const day = await upload(who, 'hr.grievance');
    expect(day.status).toBe(429);
    expect(day.body.error.message).toMatch(/24 hours/);
    // Yesterday's do not count any more.
    await age({ ownerId: idOf(who) }, 2);
    expect((await upload(who, 'hr.grievance')).status).toBe(201);
    // The complaint quota is the complaint's own: another purpose is not held to it.
    expect((await upload(who, 'task.proof')).status).toBe(201);
    await clean(who);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The source, read: every purpose the code uses is in the registry.

const HERE = path.dirname(fileURLToPath(import.meta.url));
const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|mjs|ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
};
/** Names that sit beside a file purpose in the source but are not one: a step-up token's purpose, a consent log's channel purpose. */
const NOT_A_FILE_PURPOSE = new Set(['mango.stepup', 'promo']);

/** An argument list cut at its top-level commas. */
function topLevelArgs(args) {
  const out = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < args.length; i += 1) {
    const c = args[i];
    if (quote) {
      if (c === quote && args[i - 1] !== '\\') quote = '';
    } else if (c === "'" || c === '"' || c === '`') quote = c;
    else if ('([{'.includes(c)) depth += 1;
    else if (')]}'.includes(c)) depth -= 1;
    else if (c === ',' && depth === 0) { out.push(args.slice(from, i)); from = i + 1; }
  }
  out.push(args.slice(from));
  return out;
}

/** The text of a call's argument list: from its opening bracket to the matching one. */
function callText(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (c === '(') depth += 1;
    else if (c === ')' && (depth -= 1) === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1, open + 300);
}

/**
 * Every file purpose the source names: `purpose:` / `purpose=` values (strings, and the constants they name, in a ternary
 * too), `const purpose = …`, the arguments of uploadFile / uploadPhoto / uploadFileTracked, and every constant named …PURPOSE.
 * Only files that handle uploaded files are read, so the purposes of an AI call or a campaign are not mistaken for one.
 */
function purposesInSource() {
  const root = path.join(HERE, '..', '..');
  const files = [...walk(path.join(HERE, '..', 'src')), ...walk(path.join(root, 'frontend', 'src'))];
  const constants = new Map(); // NAME → values
  const found = new Map(); // purpose → where
  const note = (p, file) => { if (p && !NOT_A_FILE_PURPOSE.has(p) && !found.has(p)) found.set(p, path.relative(root, file)); };
  const texts = files.map((file) => [file, fs.readFileSync(file, 'utf8')]);
  for (const [file, text] of texts) {
    for (const m of text.matchAll(/\b([A-Z][A-Z0-9_]*)\s*=\s*(['"])([a-z][a-z0-9_.]*)\2/g)) {
      if (!constants.has(m[1])) constants.set(m[1], []);
      constants.get(m[1]).push(m[3]);
      if (/PURPOSE$/.test(m[1])) note(m[3], file);
    }
  }
  const LIT = /(['"`])([a-z][a-z0-9_.${}]*)\1/g;
  const CONDITION = /[\w.?]+\s*[!=]==?\s*(['"`])[^'"`]*\1/g;
  const VALUE = /\bpurpose\s*[:=](?!=)\s*((?:`[^`]*`|'[^']*'|"[^"]*"|[^,;\n}`'"])+)/g;
  for (const [file, text] of texts) {
    if (!/saveFile\(|assertFiles\(|FileObject|upload(File|Photo|FileTracked)\(|PhotoPicker|FilePicker|ScanPicker|AttachButton|VoiceRecorder|BrandImage/.test(text)) continue;
    const fromExpr = (expr) => {
      // A condition such as `source === 'portal'` is not a purpose.
      const e = expr.replace(CONDITION, ' ');
      for (const m of e.matchAll(LIT)) note(m[2].replace(/\$\{[^}]*\}/g, 'X'), file);
      for (const m of e.matchAll(/\b([A-Z][A-Z0-9_]{3,})\b/g)) for (const v of constants.get(m[1]) || []) note(v, file);
    };
    for (const m of text.matchAll(VALUE)) fromExpr(m[1]);
    // uploadFile(blob, purpose, name), uploadPhoto(file, purpose), uploadFileTracked(file, purpose, …): the purpose is the second argument.
    for (const m of text.matchAll(/\bupload(?:File|Photo|FileTracked)\(/g)) fromExpr(topLevelArgs(callText(text, m.index + m[0].length - 1))[1] || '');
  }
  return found;
}

describe('the source and the registry agree', () => {
  it('every purpose the code uses (saveFile, assertFiles, the upload calls of the website, named constants) is in the registry', () => {
    const found = purposesInSource();
    // The scan must be looking at something: the purposes everyone knows.
    for (const p of ['chat.media', 'whatsapp.inbound', 'portal.payment', 'payment.proof', 'attendance.selfie', 'hr.grievance', 'news.post', 'customer.X', 'portal.message', 'conversation.file', 'task.proof', 'price_list', 'vendor.document']) {
      expect(found.has(p), `the scan did not find ${p}`).toBe(true);
    }
    expect(found.size).toBeGreaterThan(35);
    const missing = [];
    for (const [p, where] of found) {
      // A prefix the code matches on (`assertFiles(…, { purpose: 'field.' })`) must be the start of a registered purpose.
      const ok1 = p.endsWith('.') ? knownPurposes().some((k) => k.startsWith(p)) || GUARDS.some((g) => g.prefix?.startsWith(p)) : Boolean(guardFor(p));
      if (!ok1) missing.push(`${p} (${where})`);
    }
    expect(missing, `purposes used in the code but not in services/file-guards.js: ${missing.join(', ')}`).toEqual([]);
  });

  it('and nothing in the registry is stale: each purpose it names is still used', () => {
    const found = purposesInSource();
    const stale = knownPurposes().filter((p) => !found.has(p) && !(p.startsWith('customer.') && found.has('customer.X')));
    expect(stale).toEqual([]);
  });
});

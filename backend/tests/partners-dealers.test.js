import { describe, it, expect, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { Notification, AuditLog, Customer } from '../src/models/index.js';
import { TradePartner, TradeLink, DealerInvite, TradeOrder } from '../src/modules/partners/model.js';

/**
 * The corrected hierarchy (docs/CHANNEL_NETWORK_PLAN.md, phase A): a dealer has one assigned
 * distributor at a time and can always buy from the company; a distributor registers its own dealers
 * or asks one with no distributor to join it, never learning which distributor another dealer has;
 * only the Super Admin moves a dealer, and the old records stay with the old distributor.
 */
useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const fire = (n, fn) => Promise.all(Array.from({ length: n }, () => fn()));
const accept = async (devInviteLink) => {
  const token = new URL(devInviteLink).searchParams.get('token');
  return bearer(ok(await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' })).accessToken);
};
async function tradeLogin(org, partnerId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = ok(await api.post(`${V}/partners/network/${partnerId}/logins`).set(org.auth).send({ name, email }), 201);
  return { id: add.login.id, email, auth: await accept(add.devInviteLink) };
}

describe('channel network phase A: one distributor per dealer, distributors add their own dealers', () => {
  let org, tenantId, finance, cable, A, B, X, Y, Z, DA, DB, RX, RY, RZ, N, RN;

  beforeAll(async () => {
    org = await newOrg('Hierarchy');
    await setOrgPlan(org, 'enterprise');
    tenantId = new mongoose.Types.ObjectId(String(org.user.tenantId));
    finance = await addMember(org, 'finance');
    cable = ok(await api.post(`${V}/products`).set(org.auth).send({ name: 'Cable roll', sku: 'H-CBL', price: 300, gstRate: 18, trackStock: true, openingStock: 200 }), 201);
    const customer = async (name, phone, extra = {}) => ok(await api.post(`${V}/customers`).set(org.auth).send({ name, phone, company: name, ...extra }), 201);
    const add = async (c, kind) => ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: c.id, kind }), 201);
    A = await add(await customer('Distributor Alpha', '9840070001', { email: 'alpha@dist.example.com' }), 'distributor');
    B = await add(await customer('Distributor Beta', '9840070002'), 'distributor');
    X = await add(await customer('Dealer Unassigned', '9840070011', { email: 'unassigned@dealer.example.com' }), 'dealer');
    Y = await add(await customer('Dealer Of Beta', '9840070012', { gstin: '33AAAAA0000A1Z5' }), 'dealer');
    Z = await add(await customer('Dealer Wanted', '9840070013'), 'dealer');
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: B.id, dealerId: Y.id }), 201);
    [DA, DB, RX, RY, RZ] = [await tradeLogin(org, A.id, 'Alpha person'), await tradeLogin(org, B.id, 'Beta person'), await tradeLogin(org, X.id, 'X person'), await tradeLogin(org, Y.id, 'Y person'), await tradeLogin(org, Z.id, 'Z person')];
  });

  it('partners get codes by kind, and a dealer can have one active distributor only', async () => {
    const list = ok(await api.get(`${V}/partners/network`).set(org.auth));
    const byId = new Map(list.items.map((x) => [x.id, x]));
    expect(byId.get(A.id).code).toMatch(/^DST-\d{3}$/);
    expect(byId.get(X.id).code).toMatch(/^DLR-\d{3}$/);
    expect(byId.get(Y.id).distributor).toMatchObject({ id: B.id, name: 'Distributor Beta' });
    expect(byId.get(X.id).distributor).toBeNull();
    // The Super Admin cannot give Y a second distributor: that is a move, which ends the first link.
    const second = await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: A.id, dealerId: Y.id });
    expect(second.status).toBe(409);
    expect(second.body.error.message).toMatch(/Distributor Beta.*Move dealer/);
    // The database holds the rule even past the service.
    await expect(TradeLink.create({ tenantId, distributorId: A._id || A.id, dealerId: Y.id, active: true })).rejects.toMatchObject({ code: 11000 });
  });

  it('a distributor registers a new dealer itself: customer, partner, link and login in one go; the Super Admin is told', async () => {
    const check = ok(await api.get(`${V}/portal/trade/dealers/check?phone=98400 70099`).set(DA.auth));
    expect(check).toMatchObject({ status: 'new' });
    // Staff and dealers cannot register dealers.
    expect((await api.post(`${V}/portal/trade/dealers`).set(RX.auth).send({ name: 'Nope', phone: '9840070098' })).status).toBe(403);
    expect((await api.post(`${V}/portal/trade/dealers`).set(org.auth).send({ name: 'Nope', phone: '9840070098' })).status).toBe(403);
    const out = ok(await api.post(`${V}/portal/trade/dealers`).set(DA.auth).send({
      name: 'New Dealer Co', phone: '9840070099', city: 'Chennai', creditDays: 20, creditLimit: 15000, blockOverdue: true,
      login: { name: 'Counter at New Dealer', email: `new.dealer.${Date.now()}@example.com` },
    }), 201);
    expect(out.dealer).toMatchObject({ name: 'New Dealer Co', registeredBy: A.id });
    expect(out.dealer.code).toMatch(/^DLR-\d{3}$/);
    expect(out.link).toMatchObject({ creditDays: 20, creditLimit: 1500000, blockOverdue: true });
    expect(out.devInviteLink).toBeTruthy();
    // No mail channel is set up in tests: the reply says so (nothing is claimed as sent), with the address masked.
    expect(out).toMatchObject({ emailDelivered: false, emailVia: null, emailReason: 'NO_MAIL_CHANNEL' });
    expect(out.emailTo).toMatch(/^n\*\*\*@example\.com$/);
    N = out.dealer;
    RN = { auth: await accept(out.devInviteLink) };
    const cust = await Customer.findOne({ tenantId, phone: '9840070099' }).lean();
    expect(cust.tags).toContain('Dealer');
    expect(await TradeLink.countDocuments({ tenantId, dealerId: N.id, distributorId: A.id, active: true })).toBe(1);
    const notice = await Notification.findOne({ tenantId, userId: org.user.id || org.user._id, title: 'New dealer: New Dealer Co' }).lean();
    expect(notice?.link).toBe(`/partners?view=network&partner=${N.id}`);
    expect(await AuditLog.exists({ tenantId, action: 'partner.dealer_register' })).toBeTruthy();
    // The Super Admin sees who registered it.
    const view = ok(await api.get(`${V}/partners/network/${N.id}`).set(org.auth));
    expect(view.registeredBy).toMatchObject({ id: A.id, name: 'Distributor Alpha' });
    // The new dealer's login works and sees Alpha as its assigned distributor, with how to reach it.
    const sup = ok(await api.get(`${V}/portal/trade/suppliers`).set(RN.auth));
    expect(sup.items.map((s) => s.id)).toEqual(['company', A.id]);
    expect(sup.items[1]).toMatchObject({ assigned: true, phone: '9840070001', email: 'alpha@dist.example.com' });
    // Alpha manages the logins of the dealer it registered.
    const dealerLogins = ok(await api.get(`${V}/portal/trade/dealers/${N.id}/logins`).set(DA.auth)).items;
    expect(dealerLogins).toHaveLength(1);
    // The first login has set its password: nothing is kept, and there is nothing to send again (a plain 409).
    expect(dealerLogins[0].lastInviteMail).toBeNull();
    expect((await api.post(`${V}/portal/trade/dealers/${N.id}/logins/${dealerLogins[0].id}/invite`).set(DA.auth)).status).toBe(409);
    // A second login still waiting: the list keeps the last invitation email. Nothing went out (no mail channel), so "Send again" is not counted against the one-a-minute allowance and is answered plainly, not with "wait".
    const second = ok(await api.post(`${V}/portal/trade/dealers/${N.id}/logins`).set(DA.auth).send({ name: 'Second at New Dealer', email: `second.dealer.${Date.now()}@example.com` }), 201);
    expect(second).toMatchObject({ emailDelivered: false, emailVia: null, emailReason: 'NO_MAIL_CHANNEL' });
    const waiting = ok(await api.get(`${V}/portal/trade/dealers/${N.id}/logins`).set(DA.auth)).items.find((l) => l.id === second.login.id);
    expect(waiting.lastInviteMail).toMatchObject({ delivered: false, via: null, reason: 'NO_MAIL_CHANNEL' });
    const retry = ok(await api.post(`${V}/portal/trade/dealers/${N.id}/logins/${second.login.id}/invite`).set(DA.auth));
    expect(retry).toMatchObject({ emailDelivered: false, emailReason: 'NO_MAIL_CHANNEL' });
    expect((await api.get(`${V}/portal/trade/dealers/${N.id}/logins`).set(DB.auth)).status).toBe(404);
    // Registering the same details again is refused.
    const again = await api.post(`${V}/portal/trade/dealers`).set(DA.auth).send({ name: 'New Dealer Co', phone: '+91 98400 70099' });
    expect(again.status).toBe(409);
    expect(again.body.error.message).toMatch(/already yours/);
  });

  it('another distributor’s dealer is refused without naming the distributor', async () => {
    for (const q of ['phone=9840070012', 'gstin=33aaaaa0000a1z5']) {
      const r = await api.get(`${V}/portal/trade/dealers/check?${q}`).set(DA.auth);
      expect(r.status).toBe(200);
      expect(r.body.data.status).toBe('unavailable');
      expect(JSON.stringify(r.body)).not.toMatch(/Beta|Dealer Of Beta/);
      expect(JSON.stringify(r.body)).not.toContain(B.id);
      expect(JSON.stringify(r.body)).not.toContain(Y.id);
    }
    const reg = await api.post(`${V}/portal/trade/dealers`).set(DA.auth).send({ name: 'Taken', phone: '9840070012' });
    expect(reg.status).toBe(409);
    expect(JSON.stringify(reg.body)).not.toMatch(/Beta/);
    const inv = await api.post(`${V}/portal/trade/dealer-invites`).set(DA.auth).send({ phone: '9840070012' });
    expect(inv.status).toBe(409);
    expect(JSON.stringify(inv.body)).not.toMatch(/Beta/);
    // A distributor's own details are not a dealer it can take either.
    expect(ok(await api.get(`${V}/portal/trade/dealers/check?phone=9840070002`).set(DA.auth)).status).toBe('unavailable');
    // A check needs at least one detail.
    expect((await api.get(`${V}/portal/trade/dealers/check`).set(DA.auth)).status).toBe(422);
  });

  it('one of the company’s own customers is not taken by a distributor: same answer, and the Super Admin decides', async () => {
    // Its record holds the company's invoices: a login the distributor chose would read them.
    const own = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Big Direct Customer', phone: '9840070021', email: 'big@direct.example.com' }), 201);
    const chk = await api.get(`${V}/portal/trade/dealers/check?email=big@direct.example.com`).set(DA.auth);
    expect(chk.body.data).toMatchObject({ status: 'unavailable' });
    expect(JSON.stringify(chk.body)).not.toMatch(/Big Direct|customer/i);
    // The same words as for another distributor's dealer.
    expect(chk.body.data.message).toBe(ok(await api.get(`${V}/portal/trade/dealers/check?phone=9840070012`).set(DA.auth)).message);
    const reg = await api.post(`${V}/portal/trade/dealers`).set(DA.auth).send({ name: 'Renamed', phone: '+91 98400-70021', login: { name: 'Mine', email: `grab.${Date.now()}@example.com` } });
    expect(reg.status).toBe(409);
    expect(JSON.stringify(reg.body)).not.toMatch(/Big Direct/);
    expect(await TradePartner.exists({ tenantId, customerId: own.id })).toBeNull();
    expect(await Customer.countDocuments({ tenantId, phone: { $regex: '70021$' } })).toBe(1);
    const told = await Notification.findOne({ tenantId, title: 'Distributor Alpha asks to add your customer Big Direct Customer as its dealer' }).lean();
    expect(told?.link).toBe(`/customers/${own.id}`);
    expect(await AuditLog.exists({ tenantId, action: 'partner.dealer_register_refused' })).toBeTruthy();
  });

  it('a login email already taken refuses the registration before anything is made', async () => {
    const taken = ok(await api.post(`${V}/portal/trade/dealers`).set(DA.auth).send({ name: 'Email Clash', phone: '9840070031', login: { name: 'Clash person', email: RX.email } }), 409);
    expect(taken).toBeUndefined();
    expect(await Customer.exists({ tenantId, phone: '9840070031' })).toBeNull();
    expect(ok(await api.get(`${V}/portal/trade/dealers/check?phone=9840070031`).set(DA.auth)).status).toBe('new');
  });

  it('a dealer with no distributor is asked to join, and accepts in its portal', async () => {
    const r = await api.post(`${V}/portal/trade/dealers`).set(DA.auth).send({ name: 'Dealer Unassigned', phone: '9840070011' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('DEALER_EXISTS');
    expect(ok(await api.get(`${V}/portal/trade/dealers/check?email=UNASSIGNED@dealer.example.com`).set(DA.auth))).toMatchObject({ status: 'unassigned', dealer: { id: X.id } });
    const inv = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(DA.auth).send({ email: 'unassigned@dealer.example.com', creditDays: 10, creditLimit: 5000, note: 'Weekly delivery' }), 201);
    expect(inv).toMatchObject({ state: 'pending', creditDays: 10, creditLimit: 500000, dealer: { id: X.id } });
    expect((await api.post(`${V}/portal/trade/dealer-invites`).set(DA.auth).send({ phone: '9840070011' })).status).toBe(409);
    expect(ok(await api.get(`${V}/portal/trade/dealers/check?phone=9840070011`).set(DA.auth)).status).toBe('invited');
    // Only the dealer decides; another dealer cannot.
    expect((await api.post(`${V}/portal/trade/dealer-invites/${inv.id}/decide`).set(DA.auth).send({ accept: true })).status).toBe(403);
    expect((await api.post(`${V}/portal/trade/dealer-invites/${inv.id}/decide`).set(RY.auth).send({ accept: true })).status).toBe(404);
    const mine = ok(await api.get(`${V}/portal/trade/dealer-invites`).set(RX.auth));
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({ id: inv.id, distributor: { id: A.id, name: 'Distributor Alpha' }, note: 'Weekly delivery' });
    expect(ok(await api.get(`${V}/portal/trade/dealer-invites`).set(RY.auth)).items).toHaveLength(0);
    const done = ok(await api.post(`${V}/portal/trade/dealer-invites/${inv.id}/decide`).set(RX.auth).send({ accept: true }));
    expect(done).toMatchObject({ state: 'accepted', distributor: { id: A.id } });
    expect(await TradeLink.findOne({ tenantId, dealerId: X.id, active: true }).lean()).toMatchObject({ creditDays: 10, creditLimit: 500000 });
    expect((await api.post(`${V}/portal/trade/dealer-invites/${inv.id}/decide`).set(RX.auth).send({ accept: true })).status).toBe(409);
    // The company still manages X's logins: Alpha did not register it.
    expect((await api.get(`${V}/portal/trade/dealers/${X.id}/logins`).set(DA.auth)).status).toBe(403);
    // Beta now finds X taken, without being told by whom.
    const chk = ok(await api.get(`${V}/portal/trade/dealers/check?phone=9840070011`).set(DB.auth));
    expect(chk.status).toBe('unavailable');
    expect(chk.dealer).toBeUndefined();
  });

  it('two distributors ask the same dealer: it joins one, the other request closes', async () => {
    const a = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(DA.auth).send({ phone: '9840070013' }), 201);
    const b = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(DB.auth).send({ phone: '9840070013' }), 201);
    // Both at once: only one can win.
    const rs = await Promise.all([
      api.post(`${V}/portal/trade/dealer-invites/${a.id}/decide`).set(RZ.auth).send({ accept: true }),
      api.post(`${V}/portal/trade/dealer-invites/${b.id}/decide`).set(RZ.auth).send({ accept: true }),
    ]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await TradeLink.countDocuments({ tenantId, dealerId: Z.id, active: true })).toBe(1);
    const states = (await DealerInvite.find({ tenantId, dealerId: Z.id }).lean()).map((x) => x.state).sort();
    expect(states).toEqual(['accepted', 'withdrawn']);
    // A declined request tells the distributor; a withdrawn one cannot be answered.
    const w = await DealerInvite.findOne({ tenantId, dealerId: Z.id, state: 'withdrawn' }).lean();
    expect((await api.post(`${V}/portal/trade/dealer-invites/${w._id}/decide`).set(RZ.auth).send({ accept: false })).status).toBe(409);
  });

  it('a distributor withdraws its request; a dealer declines with a reason', async () => {
    const fresh = ok(await api.post(`${V}/customers`).set(org.auth).send({ name: 'Dealer Shy', phone: '9840070014' }), 201);
    const S = ok(await api.post(`${V}/partners/network`).set(org.auth).send({ customerId: fresh.id, kind: 'dealer' }), 201);
    const RS = await tradeLogin(org, S.id, 'Shy person');
    const one = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(DA.auth).send({ phone: '9840070014' }), 201);
    expect((await api.post(`${V}/portal/trade/dealer-invites/${one.id}/withdraw`).set(DB.auth)).status).toBe(409);
    expect(ok(await api.post(`${V}/portal/trade/dealer-invites/${one.id}/withdraw`).set(DA.auth))).toMatchObject({ state: 'withdrawn' });
    const two = ok(await api.post(`${V}/portal/trade/dealer-invites`).set(DA.auth).send({ phone: '9840070014' }), 201);
    expect(ok(await api.post(`${V}/portal/trade/dealer-invites/${two.id}/decide`).set(RS.auth).send({ accept: false, reason: 'Too far away' }))).toMatchObject({ state: 'declined' });
    expect(await TradeLink.exists({ tenantId, dealerId: S.id })).toBeNull();
    const told = await Notification.findOne({ tenantId, title: 'Dealer Shy declined your request' }).lean();
    expect(told?.body).toMatch(/Too far away/);
  });

  it('only the Super Admin moves a dealer; packed sales block it; the old records stay with the old distributor', async () => {
    // Alpha gets stock from the company and sells to its own dealer N.
    const supply = ok(await api.post(`${V}/partners/transfers`).set(org.auth).send({ buyerId: A.id, lines: [{ productId: cable.id, qty: 20 }] }), 201);
    ok(await api.post(`${V}/partners/transfers/${supply.id}/dispatch`).set(org.auth).send({}));
    ok(await api.post(`${V}/portal/trade/transfers/${supply.id}/receive`).set(DA.auth).send({}));
    const sale = ok(await api.post(`${V}/portal/trade/sales`).set(DA.auth).send({ buyerId: N.id, lines: [{ productId: cable.id, qty: 2, rate: 400 }] }), 201);
    const order = ok(await api.post(`${V}/portal/trade/orders`).set(RN.auth).send({ sellerId: A.id, lines: [{ productId: cable.id, qty: 1 }] }), 201);

    const review = ok(await api.get(`${V}/partners/network/${N.id}/reassign`).set(org.auth));
    expect(review).toMatchObject({ canManage: true, current: { distributor: { id: A.id } }, open: { packed: [sale.number], orders: 1 } });
    expect(review.choices.map((c) => c.id)).toEqual([B.id]);
    expect((await api.post(`${V}/partners/network/${N.id}/reassign`).set(finance.auth).send({ distributorId: B.id, reason: 'Closer to Beta' })).status).toBe(403);
    expect((await api.post(`${V}/partners/network/${N.id}/reassign`).set(DA.auth).send({ distributorId: B.id, reason: 'Closer to Beta' })).status).toBe(403);
    expect((await api.post(`${V}/partners/network/${N.id}/reassign`).set(org.auth).send({ distributorId: B.id, reason: 'x' })).status).toBe(422);
    const blocked = await api.post(`${V}/partners/network/${N.id}/reassign`).set(org.auth).send({ distributorId: B.id, reason: 'Closer to Beta' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toContain(sale.number);

    ok(await api.post(`${V}/portal/trade/sales/${sale.id}/dispatch`).set(DA.auth).send({}));
    // Two moves at the same moment: one goes through.
    const rs = await fire(2, () => api.post(`${V}/partners/network/${N.id}/reassign`).set(org.auth).send({ distributorId: B.id, reason: 'Closer to Beta', creditDays: 7 }));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    const after = rs.find((r) => r.status === 200).body.data;
    expect(after.current).toMatchObject({ distributor: { id: B.id }, creditDays: 7 });

    // History: the old link is kept, ended, with the reason.
    const links = await TradeLink.find({ tenantId, dealerId: N.id }).lean();
    expect(links).toHaveLength(2);
    expect(links.find((l) => String(l.distributorId) === A.id)).toMatchObject({ active: false, endReason: 'Closer to Beta' });
    expect((await TradeOrder.findOne({ tenantId, _id: order.id }).lean()).state).toBe('cancelled');
    expect(await AuditLog.exists({ tenantId, action: 'partner.dealer_reassign' })).toBeTruthy();
    const staffView = ok(await api.get(`${V}/partners/network/${N.id}`).set(org.auth));
    expect(staffView.links.map((l) => [l.partner.id, l.active])).toEqual(expect.arrayContaining([[A.id, false], [B.id, true]]));

    // Alpha: sees N as a past dealer, sells nothing new to it, can still be paid what N owes it.
    const mine = ok(await api.get(`${V}/portal/trade/dealers`).set(DA.auth)).items.find((x) => x.dealer.id === N.id);
    expect(mine).toMatchObject({ active: false, registeredByMe: true });
    expect(mine.credit.outstanding).toBeGreaterThan(0); // what N still owes Alpha
    expect(mine.endedAt).toBeTruthy();
    expect((await api.post(`${V}/portal/trade/sales`).set(DA.auth).send({ buyerId: N.id, lines: [{ productId: cable.id, qty: 1, rate: 400 }] })).status).toBeGreaterThanOrEqual(400);
    expect((await api.patch(`${V}/portal/trade/dealers/${mine.id}`).set(DA.auth).send({ creditDays: 20 })).status).toBe(409);
    expect((await api.get(`${V}/portal/trade/dealers/${N.id}/logins`).set(DA.auth)).status).toBe(404);
    ok(await api.post(`${V}/portal/trade/payments`).set(DA.auth).send({ buyerId: N.id, amount: 100, mode: 'Cash' }), 201);

    // N: Beta is its distributor; Alpha is listed only while N still owes it, with no contact details.
    const sup = ok(await api.get(`${V}/portal/trade/suppliers`).set(RN.auth)).items;
    expect(sup.map((s) => [s.id, s.assigned ?? null])).toEqual([['company', null], [B.id, true], [A.id, false]]);
    expect(sup[2]).toMatchObject({ phone: '', email: '', creditLimit: 0, available: null });
    expect(sup[2].owed).toBeGreaterThan(0);
    // N cannot order from Alpha any more, and never from a distributor it was not given.
    expect((await api.post(`${V}/portal/trade/orders`).set(RN.auth).send({ sellerId: A.id, lines: [{ productId: cable.id, qty: 1 }] })).status).toBeGreaterThanOrEqual(400);
    ok(await api.post(`${V}/portal/trade/orders`).set(RN.auth).send({ sellerId: B.id, lines: [{ productId: cable.id, qty: 1 }] }), 201);
    ok(await api.post(`${V}/portal/trade/orders`).set(RN.auth).send({ lines: [{ productId: cable.id, qty: 1 }] }), 201);

    // Everyone was told.
    const titles = (await Notification.find({ tenantId, title: { $in: ['New Dealer Co is no longer your dealer', 'New dealer: New Dealer Co', 'Your distributor is now Distributor Beta'] } }).lean()).map((x) => x.title);
    expect(new Set(titles)).toEqual(new Set(['New Dealer Co is no longer your dealer', 'New dealer: New Dealer Co', 'Your distributor is now Distributor Beta']));
  });

  it('a dealer moved to the company only keeps buying from the company; links re-open through Move dealer only', async () => {
    const out = ok(await api.post(`${V}/partners/network/${Z.id}/reassign`).set(org.auth).send({ distributorId: null, reason: 'Distributor closed the area' }));
    expect(out.current).toBeNull();
    expect(ok(await api.get(`${V}/portal/trade/suppliers`).set(RZ.auth)).items.map((s) => s.id)).toEqual(['company']);
    expect((await api.post(`${V}/partners/network/${Z.id}/reassign`).set(org.auth).send({ distributorId: null, reason: 'Again' })).status).toBe(400);
    // Re-opening an ended link while the dealer has another distributor is refused.
    const ended = await TradeLink.findOne({ tenantId, dealerId: N.id, distributorId: A.id }).lean();
    expect((await api.patch(`${V}/partners/links/${ended._id}`).set(org.auth).send({ active: true })).status).toBe(409);
    // Ending a link by hand records when and why.
    const yl = await TradeLink.findOne({ tenantId, dealerId: Y.id, active: true }).lean();
    ok(await api.patch(`${V}/partners/links/${yl._id}`).set(org.auth).send({ active: false }));
    expect(await TradeLink.findOne({ tenantId, _id: yl._id }).lean()).toMatchObject({ active: false, endReason: 'Ended by the company' });
    // Then the Super Admin may link Y to another distributor.
    ok(await api.post(`${V}/partners/links`).set(org.auth).send({ distributorId: A.id, dealerId: Y.id }), 201);
    expect(ok(await api.get(`${V}/portal/trade/suppliers`).set(RY.auth)).items.filter((s) => s.assigned).map((s) => s.id)).toEqual([A.id]);
  });

  it('a partner portal never reads another side’s invites, and a dealer never browses distributors', async () => {
    // Dealer invites are held to their two sides by the partner guard.
    const seen = ok(await api.get(`${V}/portal/trade/dealer-invites`).set(DB.auth)).items;
    expect(seen.every((x) => x.distributor.id === B.id)).toBe(true);
    // The network list is staff only.
    expect((await api.get(`${V}/partners/network`).set(RX.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/trade/dealers`).set(RX.auth)).status).toBe(403);
    expect((await api.get(`${V}/portal/trade/dealers/check?phone=9840070012`).set(RX.auth)).status).toBe(403);
    // Codes are kept on partners added without one.
    const bare = await TradePartner.create({ tenantId, kind: 'dealer', name: 'Old Dealer' });
    ok(await api.get(`${V}/partners/network`).set(org.auth));
    expect((await TradePartner.findOne({ tenantId, _id: bare._id }).lean()).code).toMatch(/^DLR-\d{3}$/);
  });
});

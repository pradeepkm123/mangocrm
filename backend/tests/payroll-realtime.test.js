import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { initSocket, roomsFor } from '../src/realtime/socket.js';
import { gateOf } from '../src/realtime/entities.js';
import { buildContext } from '../src/middleware/auth.js';

useTestApp();

/**
 * "Payroll changed" is not news for the company. The live-refresh event of a payroll or advances change used to go to every login
 * of the company (every employee holds payroll.self), so anyone connected learned WHEN a salary run, a finalised month or an advance
 * happened. Now it goes to the people who hold payroll.manage or advances.manage, and to the employee a change is about on their own
 * room (hr/live.js). These tests connect real sockets (the Socket.IO protocol over a WebSocket, Node's own client) to the real server.
 */
const V = '/api/v1';
const ok = (r, status = 200) => {
  if (r.status !== status) throw new Error(`${r.req?.method} ${r.req?.path} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data;
};
const grant = async (o, who, ...perms) => {
  const base = ok(await api.get(`${V}/users/${who.id}/features`).set(o.auth));
  ok(await api.put(`${V}/users/${who.id}/features`).set(o.auth).send({ permissions: [...new Set([...base.effective, ...perms])] }));
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const thisMonth = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 7);
const prevMonth = shiftMonth(thisMonth, -1);
const today = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);

let server;
let port;
const open = [];

/** A login's socket: resolves once the server accepted it; `events` collects what it is sent. */
function listen(who) {
  const events = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/?EIO=4&transport=websocket`);
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the socket was not accepted')), 8000);
    ws.onmessage = (m) => {
      const data = String(m.data);
      if (data.startsWith('0')) ws.send(`40${JSON.stringify({ token: who.token })}`);
      else if (data === '2') ws.send('3'); // the server's ping
      else if (data.startsWith('40')) { clearTimeout(timer); resolve(); }
      else if (data.startsWith('44')) { clearTimeout(timer); reject(new Error(`refused: ${data}`)); }
      else if (data.startsWith('42')) events.push(JSON.parse(data.slice(2)));
    };
    ws.onerror = () => reject(new Error('socket error'));
  });
  open.push(ws);
  return { ready, events, close: () => ws.close(), changed: () => events.filter(([name, p]) => name === 'changed' && p?.entity === 'payroll').length };
}

describe('who hears that payroll or advances changed', () => {
  let org, finance, advancesOnly, payrollOnly, ana, ben, sales, hr;
  const socks = {};

  beforeAll(async () => {
    server = http.createServer();
    initSocket(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;

    org = await newOrg('Payroll realtime');
    await setOrgPlan(org, 'enterprise');
    finance = await addMember(org, 'finance');
    hr = await addMember(org, 'hr');
    advancesOnly = await addMember(org, 'sales_executive');
    payrollOnly = await addMember(org, 'sales_executive');
    ana = await addMember(org, 'staff', { title: 'Clerk' });
    ben = await addMember(org, 'staff', { title: 'Peon' });
    sales = await addMember(org, 'sales_executive');
    await grant(org, advancesOnly, 'advances.manage');
    await grant(org, payrollOnly, 'payroll.manage');
    for (const [name, who] of Object.entries({ admin: org, finance, hr, advancesOnly, payrollOnly, ana, ben, sales })) socks[name] = listen(who);
    await Promise.all(Object.values(socks).map((s) => s.ready));

    // Two employees with pay set up, so a month can be finalised with a slip for each.
    for (const who of [ana, ben]) {
      ok(await api.put(`${V}/payroll/employees/${who.id}`).set(finance.auth).send({ employeeCode: `RT-${who.id.slice(-4)}`, joinDate: `${prevMonth}-01`, salary: { mode: 'monthly', monthly: 20000, pfEnabled: false, esiEnabled: false, ptEnabled: false, tdsMode: 'none' } }));
    }
  }, 90000);

  afterAll(async () => {
    for (const ws of open) ws.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  /** Runs `act`, waits for the events to arrive, and says how many payroll refreshes each login got. */
  const heard = async (act) => {
    const before = Object.fromEntries(Object.entries(socks).map(([k, s]) => [k, s.changed()]));
    await act();
    await sleep(500);
    return Object.fromEntries(Object.entries(socks).map(([k, s]) => [k, s.changed() - before[k]]));
  };
  const managers = ['admin', 'finance', 'hr', 'advancesOnly', 'payrollOnly'];
  const others = ['ana', 'ben', 'sales'];

  it('the entity is gated by the permissions that run pay, and not by the one every employee holds', () => {
    expect(gateOf('payroll')).toEqual(['payroll.manage', 'advances.manage']);
    expect(gateOf('payroll')).not.toContain('payroll.self');
  });

  it('a company login joins the pay room only with a pay permission (the recipient function)', async () => {
    const rooms = async (who) => roomsFor(await buildContext(who.token));
    const t = String(org.user.tenantId);
    for (const who of [finance, hr, advancesOnly, payrollOnly, org]) expect(await rooms(who), who.email).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^p:${t}:(payroll|advances)\\.manage$`))]));
    for (const who of [ana, ben, sales]) {
      const mine = await rooms(who);
      expect(mine.filter((r) => /^p:.*:(payroll|advances)\./.test(r)), who.email).toEqual([]);
    }
  });

  it('an advance given to Ana reaches the people who run pay and Ana herself, and nobody else', async () => {
    const n = await heard(async () => { ok(await api.post(`${V}/advances`).set(finance.auth).send({ userId: ana.id, amount: 500, givenOn: today, note: 'Live advance' }), 201); });
    for (const k of managers) expect(n[k], k).toBeGreaterThan(0);
    expect(n.ana).toBeGreaterThan(0);
    expect(n.ben).toBe(0);
    expect(n.sales).toBe(0);
  });

  it('a payroll setting, an adjustment and a run reach only the people who run pay', async () => {
    const n1 = await heard(async () => { ok(await api.put(`${V}/payroll/settings`).set(finance.auth).send({ pfRate: 12 })); });
    for (const k of managers) expect(n1[k], k).toBeGreaterThan(0);
    for (const k of others) expect(n1[k], k).toBe(0);
    const n2 = await heard(async () => { ok(await api.post(`${V}/payroll/adjustments`).set(finance.auth).send({ userId: ana.id, month: prevMonth, kind: 'bonus', amount: 100, reason: 'Live bonus' }), 201); });
    for (const k of managers) expect(n2[k], k).toBeGreaterThan(0);
    for (const k of others) expect(n2[k], k).toBe(0);
    const n3 = await heard(async () => { ok(await api.post(`${V}/payroll/runs`).set(finance.auth).send({ month: prevMonth })); });
    for (const k of managers) expect(n3[k], k).toBeGreaterThan(0);
    for (const k of others) expect(n3[k], k).toBe(0);
  });

  it('finalising a month reaches the people who run pay and the employees who have a slip in it, not a colleague without one', async () => {
    const n = await heard(async () => { ok(await api.post(`${V}/payroll/runs/${prevMonth}/finalise`).set(finance.auth)); });
    for (const k of managers) expect(n[k], k).toBeGreaterThan(0);
    expect(n.ana).toBeGreaterThan(0);
    expect(n.ben).toBeGreaterThan(0);
    expect(n.sales).toBe(0); // no salary set up: no slip in the month
    const n2 = await heard(async () => { ok(await api.post(`${V}/payroll/runs/${prevMonth}/reopen`).set(finance.auth)); });
    for (const k of managers) expect(n2[k], k).toBeGreaterThan(0);
    expect(n2.sales).toBe(0);
  });

  it('changing an advance or taking it back tells its employee only', async () => {
    const list = ok(await api.get(`${V}/advances`).set(finance.auth));
    const mine = (list.items || list).find((a) => a.note === 'Live advance' || a.amount === 50000);
    const n = await heard(async () => { ok(await api.patch(`${V}/advances/${mine.id}`).set(finance.auth).send({ status: 'paused' })); });
    expect(n.ana).toBeGreaterThan(0);
    expect(n.ben).toBe(0);
    expect(n.sales).toBe(0);
    const n2 = await heard(async () => { expect((await api.delete(`${V}/advances/${mine.id}`).set(finance.auth)).status).toBe(204); });
    expect(n2.ana).toBeGreaterThan(0);
    expect(n2.ben).toBe(0);
    for (const k of managers) expect(n2[k], k).toBeGreaterThan(0);
  });
});

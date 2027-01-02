import { describe, expect, it } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { notify } from '../src/services/notification.service.js';
import { closedLinks } from '../src/services/notification-rules.js';

useTestApp();

const V = '/api/v1';
const bell = async (who) => (await api.get(`${V}/notifications`).set(who.auth)).body.data;
const holding = (...perms) => (needs) => needs.some((p) => perms.includes(p));

describe('the bell leaves out a stored notice whose page the login can no longer open', () => {
  it('builds a pattern from the page table: the longest start wins, and a page the login still holds is left open', () => {
    const none = closedLinks('staff', holding('billing.view', 'leads.view', 'services.view'));
    // Everything in the table the login holds is open; a page not in the table (profile, helper) is open to every login.
    expect(none.test('/billing?tab=purchases')).toBe(false);
    expect(none.test('/leads/5')).toBe(false);
    expect(none.test('/profile')).toBe(false);
    // A page it does not hold is closed: the bare path, a sub-page, a query and a fragment; a longer name that merely starts alike is not.
    const noBilling = closedLinks('staff', holding('leads.view'));
    for (const link of ['/billing', '/billing?tab=purchases', '/billing/abc', '/billing/purchases/9?x=1', '/billing#top']) expect(noBilling.test(link), link).toBe(true);
    for (const link of ['/billings', '/leads', '/profile', '/todo-later']) expect(noBilling.test(link), link).toBe(false);
    // Crew is its own page (services.assign): a login that lost services.view but holds services.assign may still open it.
    const crewOnly = closedLinks('staff', holding('services.assign'));
    expect(crewOnly.test('/services/crew')).toBe(false);
    expect(crewOnly.test('/services/crew?x=1')).toBe(false);
    expect(crewOnly.test('/services')).toBe(true);
    expect(crewOnly.test('/services/12')).toBe(true);
    // A login that holds everything has nothing closed.
    const all = closedLinks('staff', () => true);
    expect(all).toBeNull();
  });

  it('reads the portal table the same way (the page a partner role may not open)', () => {
    const noMoney = closedLinks('portal', holding('orders.view', 'buying.view', 'selling.view'));
    for (const link of ['/portal/money', '/portal/credit', '/portal/payments', '/portal/bills/3']) expect(noMoney.test(link), link).toBe(true);
    for (const link of ['/portal/orders/7', '/portal/buying', '/portal/buying/9', '/portal']) expect(noMoney.test(link), link).toBe(false);
    // /portal/buying/ is for the transfer pages (buying, selling or stock): a login holding only stock.view opens it, but not /portal/buying.
    const stockOnly = closedLinks('portal', holding('stock.view'));
    expect(stockOnly.test('/portal/buying')).toBe(true);
    expect(stockOnly.test('/portal/buying/9')).toBe(false);
  });

  it('a Mango rule notice leaves the bell and its count when its login loses the page, and comes back with it; a notice without a link stays', async () => {
    const org = await newOrg('ClosedLinks');
    await setOrgPlan(org, 'enterprise');
    const { tenantId } = org.user;
    const finance = await addMember(org, 'finance');
    const text = 'Overdue to Some Vendor: ₹32,790 on PUR/1';
    const a = await notify(tenantId, finance.id, { type: 'mango.rule', title: 'Supplier bill due: 1 to look at', body: text, link: '/billing?tab=purchases' });
    const b = await notify(tenantId, finance.id, { type: 'mango.rule', title: 'Invoice due soon: 1 to look at', body: 'A customer invoice', link: '/billing?tab=invoice' });
    const c = await notify(tenantId, finance.id, { type: 'mango.rule', title: 'A reminder with no page', body: 'Nothing to open' });
    expect(a && b && c).toBeTruthy();
    let mine = await bell(finance);
    expect(mine.items.map((x) => x.id)).toEqual(expect.arrayContaining([String(a._id), String(b._id), String(c._id)]));
    expect(mine.unread).toBe(3);

    const features = (perms) => api.put(`${V}/users/${finance.id}/features`).set(org.auth).send(perms === 'reset' ? { reset: true } : { permissions: perms });
    const held = (await api.get(`${V}/users/${finance.id}/features`).set(org.auth)).body.data.effective;
    expect(held).toContain('billing.view');
    expect((await features(held.filter((p) => p !== 'billing.view'))).status).toBe(200);
    mine = await bell(finance);
    // Both notices that name the billing desk are gone from the list and from the count (the text with the amount is not readable any more).
    expect(mine.items.map((x) => x.id)).toEqual([String(c._id)]);
    expect(JSON.stringify(mine)).not.toContain('32,790');
    expect(mine.unread).toBe(1);

    expect((await features('reset')).status).toBe(200);
    mine = await bell(finance);
    expect(mine.items.map((x) => x.id)).toEqual(expect.arrayContaining([String(a._id), String(b._id), String(c._id)]));
    expect(mine.unread).toBe(3);
  });
});

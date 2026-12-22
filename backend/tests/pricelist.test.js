import { describe, it, expect } from 'vitest';
import { useTestApp, api, newOrg, addMember, setOrgPlan } from './helpers.js';
import { priceListPdf } from '../src/modules/pricelist/seed.js';

useTestApp();

const V = '/api/v1';
const X = { crossTenant: true, withDeleted: true };
const me = async (who) => (await api.get(`${V}/auth/me`).set(who.auth)).body.data;
const pdf = (name = 'Sample Co') =>
  priceListPdf({
    org: { name },
    date: '1 January 2027',
    products: [
      { name: 'Dome camera', category: 'Cameras', hsn: '852580', unit: 'Nos', price: 245000, gstRate: 18 },
      { name: 'Installation', category: 'Services', hsn: '998732', unit: 'Job', price: 150000, gstRate: 18, priceInclGst: true, priceGross: 177000 },
    ],
  });
const upload = (who, buffer, { name = 'Price list.pdf', type = 'application/pdf', purpose = 'price_list' } = {}) =>
  api.post(`${V}/files`).set(who.auth).field('purpose', purpose).attach('file', buffer, { filename: name, contentType: type });
/** Upload a file and put it up as the price list. */
const putUp = async (who, buffer, opts) => {
  const f = await upload(who, buffer, opts);
  expect(f.status, JSON.stringify(f.body)).toBe(201);
  return { file: f.body.data, res: await api.put(`${V}/price-list`).set(who.auth).send({ fileId: f.body.data.id }) };
};
const auditActions = async (org) => (await api.get(`${V}/audit-logs`).set(org.auth)).body.data.map((a) => a.action);

describe('Price List', () => {
  it('the Super Admin puts up the price list PDF; everyone else can only view it', async () => {
    const org = await newOrg('Prices');
    await setOrgPlan(org, 'enterprise');
    const branchId = (await api.post(`${V}/branches`).set(org.auth).send({ name: 'North' })).body.data.id;
    const people = {};
    for (const k of ['branch_admin', 'sales_admin']) people[k] = await addMember(org, k, { branchId });
    for (const k of ['sales_executive', 'technician', 'staff', 'hr', 'finance']) people[k] = await addMember(org, k);
    const sales = people.sales_executive;

    // Nothing put up yet.
    expect((await api.get(`${V}/price-list`).set(sales.auth)).body.data).toBeNull();
    expect((await api.get(`${V}/price-list/file`).set(sales.auth)).status).toBe(404);

    const bytes = await pdf();
    const { res } = await putUp(org, bytes);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ name: 'Price list.pdf', size: bytes.length, updatedBy: { name: org.user.name } });
    expect(await auditActions(org)).toContain('price_list.create');

    // Every role sees it and gets the PDF itself.
    for (const [k, who] of Object.entries(people)) {
      const perms = (await me(who)).permissions;
      expect(perms, k).toContain('price_list.view');
      expect(perms, k).not.toContain('price_list.manage');
      expect((await api.get(`${V}/price-list`).set(who.auth)).body.data.name, k).toBe('Price list.pdf');
      const file = await api.get(`${V}/price-list/file`).set(who.auth).buffer(true).parse((r, cb) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c)).on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(file.status, k).toBe(200);
      expect(file.headers['content-type']).toBe('application/pdf');
      expect(file.headers['cache-control']).toContain('no-store');
      expect(Buffer.compare(file.body, bytes), k).toBe(0);
    }

    // Nobody else can change it, even with a PDF they uploaded for it.
    for (const [k, who] of Object.entries(people)) {
      const f = await upload(who, await pdf(`Not ${k}`));
      expect(f.status).toBe(201);
      expect((await api.put(`${V}/price-list`).set(who.auth).send({ fileId: f.body.data.id })).status, k).toBe(403);
      expect((await api.delete(`${V}/price-list`).set(who.auth)).status, k).toBe(403);
    }
    expect((await api.get(`${V}/price-list`).set(sales.auth)).body.data.size).toBe(bytes.length);
    expect((await me(org)).permissions).toEqual(expect.arrayContaining(['price_list.view', 'price_list.manage']));
  });

  it('replacing keeps one price list and retires the old PDF; removing takes it down', async () => {
    const org = await newOrg('Replace');
    const sales = await addMember(org, 'sales_executive');
    const { file: first } = await putUp(org, await pdf('First'), { name: 'January prices.pdf' });
    const { file: second, res } = await putUp(org, await pdf('Second'), { name: 'February prices.pdf' });
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('February prices.pdf');
    expect((await api.get(`${V}/price-list`).set(sales.auth)).body.data.id).toBe(second.id);

    const { FileObject } = await import('../src/models/index.js');
    expect((await FileObject.findById(first.id).setOptions(X).lean()).deletedAt).toBeTruthy();
    expect((await FileObject.findById(second.id).setOptions(X).lean())).toMatchObject({ deletedAt: null, purpose: 'price_list', ref: { kind: 'PriceList' } });
    // Putting up the same PDF again changes nothing.
    expect((await api.put(`${V}/price-list`).set(org.auth).send({ fileId: second.id })).body.data.id).toBe(second.id);
    expect(await auditActions(org)).toEqual(expect.arrayContaining(['price_list.create', 'price_list.update']));

    expect((await api.delete(`${V}/price-list`).set(org.auth)).status).toBe(204);
    expect((await api.get(`${V}/price-list`).set(sales.auth)).body.data).toBeNull();
    expect((await api.get(`${V}/price-list/file`).set(sales.auth)).status).toBe(404);
    expect((await FileObject.findById(second.id).setOptions(X).lean()).deletedAt).toBeTruthy();
    expect((await api.delete(`${V}/price-list`).set(org.auth)).status).toBe(404);
    expect(await auditActions(org)).toContain('price_list.delete');
  });

  it('takes PDF, Excel, CSV, Word, pictures and text, and serves each as its own type', async () => {
    const org = await newOrg('Formats');
    const sales = await addMember(org, 'sales_executive');
    const { buildXlsx } = await import('../src/modules/backup/xlsx.js');
    const { zipSync, strToU8 } = await import('fflate');
    const docx = Buffer.from(zipSync({ '[Content_Types].xml': strToU8('<Types/>'), 'word/document.xml': strToU8('<w:document><w:body><w:p><w:r><w:t>Prices</w:t></w:r></w:p></w:body></w:document>') }));
    const samples = [
      ['Prices.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from(buildXlsx([{ name: 'Cameras', columns: ['Item', 'Price'], rows: [['Dome camera', 2450]] }]))],
      ['Prices.csv', 'text/csv', Buffer.from('Item,Price\nDome camera,2450\n')],
      ['Prices.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', docx],
      ['Prices.jpg', 'image/jpeg', Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex')],
      ['Prices.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')],
      ['Prices.webp', 'image/webp', Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 ')])],
      ['Prices.txt', 'text/plain', Buffer.from('Dome camera  Rs. 2,450\n')],
      ['Prices.pdf', 'application/pdf', await pdf()],
    ];
    for (const [name, type, bytes] of samples) {
      const { res } = await putUp(org, bytes, { name, type });
      expect(res.status, `${name}: ${JSON.stringify(res.body)}`).toBe(200);
      expect(res.body.data).toMatchObject({ name, mime: type, size: bytes.length });
      const got = await api.get(`${V}/price-list/file`).set(sales.auth).buffer(true).parse((r, cb) => {
        const chunks = [];
        r.on('data', (c) => chunks.push(c)).on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(got.status, name).toBe(200);
      expect(got.headers['content-type'], name).toContain(type);
      expect(got.headers['content-disposition'], name).toMatch(type === 'application/pdf' || type.startsWith('image/') ? /^inline/ : /^attachment/);
      expect(Buffer.compare(got.body, bytes), name).toBe(0);
    }
  });

  it('takes only real files of those types, uploaded by the Super Admin for the price list', async () => {
    const org = await newOrg('Checks');
    const hr = await addMember(org, 'hr');
    const fileOf = async (who, buffer, opts) => (await upload(who, buffer, opts)).body.data.id;
    const put = (fileId) => api.put(`${V}/price-list`).set(org.auth).send({ fileId });
    const refused = async (buffer, opts, message) => {
      const r = await put(await fileOf(org, buffer, opts));
      expect(r.status, opts.name).toBe(400);
      expect(r.body.error.message, opts.name).toMatch(message);
    };

    // A type the page cannot show (the file store takes GIFs for chat, not for the price list).
    await refused(Buffer.from('GIF89a0000'), { name: 'prices.gif', type: 'image/gif' }, /cannot be shown on the Price List page/);
    // Old Excel files are not taken by the file store at all.
    expect((await upload(org, Buffer.from('d0cf11e0a1b11ae1', 'hex'), { name: 'prices.xls', type: 'application/vnd.ms-excel' })).status).toBe(400);
    // Files whose contents are not what their type says.
    await refused(Buffer.from('Item,Price\nCamera,2450\n'), { name: 'prices.pdf' }, /not a real PDF/);
    await refused(Buffer.from('PK\u0003\u0004 just a zip'), { name: 'prices.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, /not a real Excel/);
    await refused(Buffer.from('PK\u0003\u0004 xl/workbook.xml'), { name: 'prices.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }, /not a real Word/);
    await refused(Buffer.from([0x4d, 0x5a, 0x00, 0x00, 0x01]), { name: 'prices.csv', type: 'text/csv' }, /not a real CSV/);
    await refused(Buffer.from('not a picture'), { name: 'prices.png', type: 'image/png' }, /not a real PNG/);

    const otherPurpose = await put(await fileOf(org, await pdf(), { purpose: 'chat.media' }));
    expect(otherPurpose.status).toBe(400);
    expect(otherPurpose.body.error.message).toMatch(/not uploaded for this purpose/);

    const someoneElses = await put(await fileOf(hr, await pdf()));
    expect(someoneElses.status).toBe(400);
    expect(someoneElses.body.error.message).toMatch(/only attach files you uploaded/);

    expect((await put('not-an-id')).status).toBe(422);
    expect((await api.get(`${V}/price-list`).set(org.auth)).body.data).toBeNull();
  });

  it('changing it stays with the Super Admin: no role or personal grant carries it, and Roles & features does not offer it', async () => {
    const org = await newOrg('Locked');
    const sales = await addMember(org, 'sales_executive');
    const roles = (await api.get(`${V}/roles`).set(org.auth)).body.data;
    const items = roles.catalog.items.map((i) => i.key);
    expect(items).toContain('price_list.view');
    expect(items).not.toContain('price_list.manage');
    expect(roles.catalog.items.find((i) => i.key === 'price_list.view').group).toBe('Menus');

    // A personal grant of it does nothing.
    const base = (await api.get(`${V}/users/${sales.id}/features`).set(org.auth)).body.data;
    await api.put(`${V}/users/${sales.id}/features`).set(org.auth).send({ permissions: [...base.effective, 'price_list.manage'] });
    expect((await me(sales)).permissions).not.toContain('price_list.manage');
    const f = await upload(sales, await pdf());
    expect((await api.put(`${V}/price-list`).set(sales.auth).send({ fileId: f.body.data.id })).status).toBe(403);

    // Nor does the company's own role that lists it.
    const own = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Price editors', scope: 'own', permissions: ['price_list.view', 'price_list.manage'] });
    expect(own.status).toBe(201);
    const email = `editor-${Date.now()}@example.com`;
    expect((await api.post(`${V}/users`).set(org.auth).send({ name: 'Price Editor', email, roleId: own.body.data.id, password: 'Passw0rd!' })).status).toBe(201);
    const login = await api.post(`${V}/auth/login`).send({ email, password: 'Passw0rd!' });
    const editor = { auth: { Authorization: `Bearer ${login.body.data.accessToken}` } };
    expect((await me(editor)).permissions).toContain('price_list.view');
    expect((await me(editor)).permissions).not.toContain('price_list.manage');
    const g = await upload(editor, await pdf());
    expect((await api.put(`${V}/price-list`).set(editor.auth).send({ fileId: g.body.data.id })).status).toBe(403);

    // Viewing can be taken away from a person in Roles & features.
    await api.put(`${V}/users/${sales.id}/features`).set(org.auth).send({ permissions: base.effective.filter((p) => p !== 'price_list.view') });
    expect((await api.get(`${V}/price-list`).set(sales.auth)).status).toBe(403);
    expect((await me(sales)).permissions).not.toContain('price_list.view');
  });

  it('the upgrade gives every role, the company’s own included, the Price List to view, and only the Super Admin changing it', async () => {
    const org = await newOrg('Upgrade');
    const { Role, Tenant } = await import('../src/models/index.js');
    const R = { crossTenant: true };
    const t = org.user.tenantId;
    const own = await api.post(`${V}/roles`).set(org.auth).send({ name: 'Drivers', scope: 'own', permissions: ['attendance.mark'] });
    expect(own.status).toBe(201);
    // As it was before version 10: nobody had either.
    await Role.updateMany({ tenantId: t }, { $pull: { permissions: { $in: ['price_list.view', 'price_list.manage'] } } }).setOptions(R);
    await Tenant.updateOne({ _id: t }, { $set: { 'settings.permVersion': 9 } });
    const { upgradeTenantRoles } = await import('../src/services/migrations.service.js');
    expect(await upgradeTenantRoles()).toBeGreaterThanOrEqual(1);
    const all = await Role.find({ tenantId: t }).setOptions(R).lean();
    expect(all.length).toBeGreaterThanOrEqual(8);
    for (const r of all) expect(r.permissions, r.name).toContain('price_list.view');
    for (const r of all.filter((x) => x.key !== 'tenant_admin')) expect(r.permissions, r.name).not.toContain('price_list.manage');
    expect(all.find((r) => r.key === 'tenant_admin').permissions).toContain('price_list.manage');
    expect(all.find((r) => r.name === 'Drivers').permissions).toEqual(expect.arrayContaining(['attendance.mark', 'price_list.view']));
    // Once only: a role the administrator takes it from later keeps it off.
    await Role.updateOne({ _id: own.body.data.id }, { $pull: { permissions: 'price_list.view' } }).setOptions(R);
    await upgradeTenantRoles();
    expect((await Role.findById(own.body.data.id).setOptions(R).lean()).permissions).not.toContain('price_list.view');
  });
});

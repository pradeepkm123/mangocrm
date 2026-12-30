import { describe, it, expect, beforeAll } from 'vitest';
import { useTestApp, api, newOrg, setOrgPlan } from './helpers.js';
import { DispatchSerial, VendorInvoice } from '../src/modules/procure/models.js';
import { SerialUnit } from '../src/modules/partners/model.js';

useTestApp();

const V = '/api/v1';
const bearer = (token) => ({ Authorization: `Bearer ${token}` });
const today = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
const msg = (r) => r.body.error?.message || r.body.message || '';

async function portalLogin(org, vendorId, name) {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}.${Date.now()}@example.com`;
  const add = await api.post(`${V}/partners/vendor/${vendorId}/logins`).set(org.auth).send({ name, email });
  if (add.status !== 201) throw new Error(`add login ${add.status} ${JSON.stringify(add.body)}`);
  const token = new URL(add.body.data.devInviteLink).searchParams.get('token');
  const acc = await api.post(`${V}/auth/accept-invite`).send({ token, password: 'Passw0rd!' });
  if (acc.status !== 200) throw new Error(`accept ${acc.status} ${JSON.stringify(acc.body)}`);
  return { id: add.body.data.login.id, auth: bearer(acc.body.data.accessToken) };
}

describe('dispatch documents: the vendor lists serials and its invoice; checked for duplicates; matched against the order', () => {
  let org, tenantId, vendorA, vendorB, cam, nvr, a, b;
  const order = (vendorId, items) => api.post(`${V}/procure/orders`).set(org.auth).send({ vendorId, terms: 'credit', items });
  const dispatch = (who, id, body) => api.post(`${V}/portal/vendor/orders/${id}/dispatch`).set(who.auth).send({ carrier: 'Road transport', ...body });
  const upload = (who, buf, name, type) => api.post(`${V}/portal/vendor/files`).set(who.auth).attach('file', buf, { filename: name, contentType: type });
  const staffView = async (id) => (await api.get(`${V}/procure/orders/${id}`).set(org.auth)).body.data;
  const vendorView = async (who, id) => (await api.get(`${V}/portal/vendor/orders/${id}`).set(who.auth)).body.data;
  const accepted = async (who, vendorId, items) => {
    const po = (await order(vendorId, items)).body.data;
    expect((await api.post(`${V}/portal/vendor/orders/${po.id}/accept`).set(who.auth)).status).toBe(200);
    return po;
  };

  beforeAll(async () => {
    org = await newOrg('Vendor dispatch');
    await setOrgPlan(org, 'enterprise');
    tenantId = org.user.tenantId;
    vendorA = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor A', phone: '9840074001', creditDays: 30 })).body.data;
    vendorB = (await api.post(`${V}/billing/vendors`).set(org.auth).send({ name: 'Vendor B', phone: '9840074002' })).body.data;
    cam = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Dome Camera', price: 2500, purchasePrice: 1000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    nvr = (await api.post(`${V}/products`).set(org.auth).send({ name: 'Recorder 8ch', price: 6000, purchasePrice: 4000, gstRate: 18, trackStock: true, openingStock: 0 })).body.data;
    a = await portalLogin(org, vendorA.id, 'Person at Vendor A');
    b = await portalLogin(org, vendorB.id, 'Person at Vendor B');
    await Promise.all([DispatchSerial.init(), VendorInvoice.init()]);
  });

  it('serials and the invoice with the dispatch; every duplicate refused; staff see it and the three-way match', async () => {
    const po = await accepted(a, vendorA.id, [{ productId: cam.id, qty: 5, unitPrice: 1000, gstRate: 18 }, { productId: nvr.id, qty: 1, unitPrice: 4000, gstRate: 18 }]);
    const [camLine, nvrLine] = po.items;

    // The invoice file: a PDF or a photo only.
    const pdf = await upload(a, Buffer.from('%PDF-1.4\n% invoice\n'), 'INV-77.pdf', 'application/pdf');
    expect(pdf.status).toBe(201);
    expect((await upload(a, Buffer.from('a,b\n'), 'list.csv', 'text/csv')).status).toBe(400);
    const otherFile = (await upload(b, Buffer.from('%PDF-1.4\n'), 'b.pdf', 'application/pdf')).body.data;
    expect((await api.post(`${V}/portal/vendor/files`).set(org.auth).attach('file', Buffer.from('%PDF'), { filename: 'x.pdf', contentType: 'application/pdf' })).status).toBe(403);

    // Checked before anything is saved.
    expect((await dispatch(a, po.id, { lines: [{ lineId: camLine.id, qty: 6 }] })).status).toBe(400); // more than ordered
    expect((await dispatch(a, po.id, { lines: [{ lineId: camLine.id, qty: 3, serials: ['C-1', 'C-2'] }] })).status).toBe(400); // 3 units, 2 serials
    const twice = await dispatch(a, po.id, { lines: [{ lineId: camLine.id, qty: 2, serials: ['C-1', 'c-1'] }] });
    expect(twice.status).toBe(400);
    expect(msg(twice)).toMatch(/twice in this dispatch: C-1/);
    expect((await dispatch(a, po.id, { fileIds: [pdf.body.data.id] })).status).toBe(400); // a file needs the invoice number
    expect((await dispatch(a, po.id, { invoiceNo: 'X-1', fileIds: [otherFile.id] })).status).toBe(400); // another vendor's upload
    expect((await dispatch(a, po.id, { invoiceNo: 'X-1', invoiceDate: '2099-01-01' })).status).toBe(400);
    await SerialUnit.create({ tenantId, serial: 'REG-1', name: 'Dome Camera', status: 'in_stock' });
    const held = await dispatch(a, po.id, { lines: [{ lineId: camLine.id, qty: 1, serials: ['reg-1'] }] });
    expect(held.status).toBe(409);
    expect(msg(held)).toMatch(/serial register: REG-1/);
    expect((await staffView(po.id)).shipments).toHaveLength(0); // nothing was saved

    // The dispatch: 3 cameras with their serials (spaces and case do not matter), and the invoice.
    const ok = await dispatch(a, po.id, {
      trackingNo: 'LR-1001', lines: [{ lineId: camLine.id, qty: 3, serials: ['cam-001', 'CAM-002', ' cam 003 '] }],
      invoiceNo: 'INV-77', invoiceDate: today(), invoiceAmount: 3540, fileIds: [pdf.body.data.id],
    });
    expect(ok.status).toBe(200);
    const s = ok.body.data.shipments[0];
    expect(s.lines).toMatchObject([{ lineId: camLine.id, qty: 3, serials: [{ serial: 'CAM-001', status: 'expected' }, { serial: 'CAM-002' }, { serial: 'CAM003' }] }]);
    expect(s.invoice).toMatchObject({ number: 'INV-77', amount: 354000, billed: false, files: [{ name: 'INV-77.pdf' }] });
    expect(s.invoice.files[0].url).toMatch(/\/files\/.+\/raw\?/);
    expect(ok.body.data.items.find((i) => i.id === camLine.id).dispatched).toBe(3);

    // Each serial and each invoice number once: on any order, from any vendor.
    const again = await dispatch(a, po.id, { lines: [{ lineId: camLine.id, qty: 1, serials: ['CAM-002'] }] });
    expect(again.status).toBe(409);
    expect(msg(again)).toMatch(/Already listed on a dispatch: CAM-002/);
    expect((await dispatch(a, po.id, { invoiceNo: 'inv 77' })).status).toBe(409);
    const poB = await accepted(b, vendorB.id, [{ productId: cam.id, qty: 1, unitPrice: 900, gstRate: 18 }]);
    const fromB = await dispatch(b, poB.id, { lines: [{ lineId: poB.items[0].id, qty: 1, serials: ['CAM-001'] }] });
    expect(fromB.status).toBe(409);
    expect(msg(fromB)).not.toMatch(/Vendor A|PO\//); // it is told the serial is taken, never where
    expect((await dispatch(b, poB.id, { invoiceNo: 'INV-77' })).status).toBe(200); // another vendor's numbers are its own

    // The last 2 cameras: two dispatches at once cannot both take them.
    const both = await Promise.all([
      dispatch(a, po.id, { lines: [{ lineId: camLine.id, qty: 2, serials: ['CAM-004', 'CAM-005'] }] }),
      dispatch(a, po.id, { lines: [{ lineId: camLine.id, qty: 2, serials: ['CAM-006', 'CAM-007'] }] }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id })).toBe(5);

    // Staff: the dispatches with their serials and invoice, and the order against dispatch, receipt and bill.
    let v = await staffView(po.id);
    expect(v.shipments[0].invoice.files).toHaveLength(1);
    expect(v.openInvoices).toMatchObject([{ number: 'INV-77', amount: 354000 }]);
    // The invoice is for its own dispatch (3 cameras): it agrees; the second dispatch is not invoiced yet.
    expect(v.match).toMatchObject({ ok: true, issues: [], amounts: { dispatched: 590000, invoiced: 354000 } });
    expect(v.match.lines.find((l) => l.lineId === camLine.id)).toMatchObject({ ordered: 5, dispatched: 5, received: 0, inTransit: 5 });

    // Received and billed with the vendor's invoice number: the invoice is billed by it.
    await api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ items: [{ lineId: camLine.id, qty: 3 }, { lineId: nvrLine.id, qty: 1 }] });
    const bill = await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'INV-77' });
    expect(bill.status).toBe(201);
    expect((await VendorInvoice.findOne({ tenantId, vendorId: vendorA.id, key: 'INV77' }).lean()).purchaseId).toBeTruthy();
    v = await staffView(po.id);
    expect(v.openInvoices).toEqual([]);
    expect(v.shipments[0].invoice.billed).toBe(true);
    // The recorder came without being on a dispatch; the bill (3 cameras + the recorder) is not the vendor's invoice.
    expect(v.match.issues).toEqual(expect.arrayContaining([
      'Recorder 8ch: 1 received but 0 dispatched by the vendor',
      expect.stringMatching(/^Bill .+ is ₹8,260; the vendor's invoice INV-77 is ₹3,540$/),
    ]));
    expect(v.match.ok).toBe(false);
    // The same bill number is not recorded twice for this vendor.
    await api.post(`${V}/procure/orders/${po.id}/receive`).set(org.auth).send({ items: [{ lineId: camLine.id, qty: 1 }] });
    expect((await api.post(`${V}/procure/orders/${po.id}/bill`).set(org.auth).send({ billNo: 'inv-77' })).status).toBe(409);

    // The vendor sees its own dispatches the same way; never another vendor's order.
    const mine = await vendorView(a, po.id);
    expect(mine.shipments[0].invoice).toMatchObject({ number: 'INV-77', files: [{ name: 'INV-77.pdf' }] });
    expect(mine.shipments[0].lines[0].serials).toHaveLength(3);
    expect((await api.get(`${V}/portal/vendor/orders/${po.id}`).set(b.auth)).status).toBe(404);
  });

  it('an invoice that does not match what was dispatched is flagged; a cancelled order frees its serials', async () => {
    const po = await accepted(a, vendorA.id, [{ productId: cam.id, qty: 2, unitPrice: 1000, gstRate: 18 }]);
    const r = await dispatch(a, po.id, { lines: [{ lineId: po.items[0].id, qty: 2, serials: ['CXL-1', 'CXL-2'] }], invoiceNo: 'INV-90', invoiceAmount: 2000 });
    expect(r.status).toBe(200);
    expect((await staffView(po.id)).match.issues).toEqual(["Invoice INV-90 is ₹2,000; its dispatch comes to ₹2,360 at the order's prices"]);

    expect((await api.post(`${V}/procure/orders/${po.id}/cancel`).set(org.auth)).status).toBe(200);
    expect(await DispatchSerial.countDocuments({ tenantId, orderId: po.id, live: true })).toBe(0);
    const next = await accepted(a, vendorA.id, [{ productId: cam.id, qty: 1, unitPrice: 1000, gstRate: 18 }]);
    expect((await dispatch(a, next.id, { lines: [{ lineId: next.items[0].id, qty: 1, serials: ['CXL-1'] }] })).status).toBe(200);
  });
});

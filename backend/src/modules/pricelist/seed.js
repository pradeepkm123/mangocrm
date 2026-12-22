import PDFDocument from 'pdfkit';
import { Product } from '../../models/index.js';
import { saveFile, linkFiles } from '../../services/files.service.js';
import { setSetting } from '../../services/settings.service.js';
import { KEY, PURPOSE } from './service.js';

/** Paise as "2,450.00" (Helvetica has no rupee sign, so the column heading says Rs., like the bills). */
const amount = (p) => ((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const withGst = (p) => (p.priceInclGst && p.priceGross != null ? p.priceGross : Math.round((p.price * (100 + (p.gstRate || 0))) / 100));
const gstText = (r) => `${r || 0}%`;

/**
 * A price list PDF made from the company's products, grouped by category: what a Super Admin would
 * upload. Used for the demo company only; real companies upload their own PDF on the Price List page.
 */
export async function priceListPdf({ org, products, date }) {
  const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true, info: { Title: `${org.name} price list`, Author: org.name } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => doc.on('end', resolve).on('error', reject));

  const ink = '#1f2a44', dim = '#5b6478', accent = '#6d4aff', line = '#e3e6ee', band = '#f3f0ff';
  const L = 36, W = doc.page.width - 72, bottom = doc.page.height - 56;
  const cols = [
    { key: 'n', label: '#', w: 24, align: 'left' },
    { key: 'name', label: 'Product', w: 0, align: 'left' },
    { key: 'hsn', label: 'HSN/SAC', w: 58, align: 'left' },
    { key: 'unit', label: 'Unit', w: 42, align: 'left' },
    { key: 'price', label: 'Price (Rs.)', w: 76, align: 'right' },
    { key: 'gst', label: 'GST', w: 40, align: 'right' },
    { key: 'gross', label: 'Incl. GST (Rs.)', w: 86, align: 'right' },
  ];
  cols[1].w = W - cols.reduce((s, c) => s + c.w, 0);
  const cell = (row, y, font, size, color) => {
    let x = L;
    for (const c of cols) {
      doc.font(font).fontSize(size).fillColor(color).text(String(row[c.key] ?? ''), x + 4, y, { width: c.w - 8, align: c.align, lineBreak: false, ellipsis: true });
      x += c.w;
    }
  };
  const tableHead = (y) => {
    doc.rect(L, y, W, 20).fill(ink);
    cell(Object.fromEntries(cols.map((c) => [c.key, c.label])), y + 6, 'Helvetica-Bold', 8, '#ffffff');
    return y + 20;
  };

  // Company and title.
  doc.font('Helvetica-Bold').fontSize(16).fillColor(ink).text(org.name, L, 36, { width: W * 0.6 });
  const contact = [org.address, [org.state, org.phone, org.email].filter(Boolean).join(' · '), org.gstin ? `GSTIN ${org.gstin}` : ''].filter(Boolean).join('\n');
  if (contact) doc.font('Helvetica').fontSize(8.5).fillColor(dim).text(contact, L, doc.y + 2, { width: W * 0.6 });
  const leftEnd = doc.y;
  doc.font('Helvetica-Bold').fontSize(20).fillColor(accent).text('PRICE LIST', L, 36, { width: W, align: 'right' });
  doc.font('Helvetica').fontSize(9.5).fillColor(dim).text(`Effective from ${date}`, L, 62, { width: W, align: 'right' });
  let y = Math.max(leftEnd, 78) + 14;
  doc.moveTo(L, y).lineTo(L + W, y).lineWidth(1).strokeColor(line).stroke();
  y = tableHead(y + 12);

  // Products by category.
  const groups = new Map();
  for (const p of products) groups.set(p.category || 'Other', [...(groups.get(p.category || 'Other') || []), p]);
  let n = 0;
  for (const [category, list] of groups) {
    if (y + 20 + 18 > bottom) { doc.addPage(); y = tableHead(36); }
    doc.rect(L, y, W, 20).fill(band);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(accent).text(category.toUpperCase(), L + 6, y + 6, { width: W - 12, lineBreak: false });
    y += 20;
    for (const p of list) {
      if (y + 18 > bottom) { doc.addPage(); y = tableHead(36); }
      n += 1;
      cell({ n, name: p.name, hsn: p.hsn || '', unit: p.unit || 'Nos', price: amount(p.price), gst: gstText(p.gstRate), gross: amount(withGst(p)) }, y + 5, 'Helvetica', 8.5, ink);
      y += 18;
      doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.5).strokeColor(line).stroke();
    }
  }
  doc.font('Helvetica').fontSize(8).fillColor(dim).text('Prices are in Indian rupees. GST is charged at the rate shown. Prices may change without notice; please confirm before you quote.', L, y + 10, { width: W });

  // Page numbers (no bottom margin while writing them, or PDFKit starts a new page).
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(dim).text(`${org.name} · Price list · Page ${i + 1} of ${range.count}`, L, doc.page.height - 34, { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

/** Demo company: a price list made from its products, put up by the Super Admin. */
export async function seedPriceList({ tenant, ctx }) {
  const products = await Product.find({ tenantId: ctx.tenantId, active: true }).sort({ category: 1, name: 1 }).lean();
  if (!products.length) return;
  const s = tenant.settings || {};
  const org = { name: s.legalName || tenant.name, address: s.address, state: s.state, phone: s.phone, email: s.email, gstin: s.gstin };
  const now = new Date();
  const date = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const buffer = await priceListPdf({ org, products, date });
  const file = await saveFile(ctx, { buffer, name: 'Price list.pdf', mime: 'application/pdf', purpose: PURPOSE });
  await linkFiles(ctx, [file._id], { kind: 'PriceList', id: ctx.tenantId });
  await setSetting(ctx, KEY, { fileId: String(file._id), updatedAt: now.toISOString(), updatedBy: String(ctx.userId) }, { merge: false });
}

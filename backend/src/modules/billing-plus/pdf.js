import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { BillingDoc, Tenant } from '../../models/index.js';
import { findScoped } from '../../services/helpers.js';
import { readFileBuffer } from '../../services/files.service.js';
import { logger } from '../../utils/logger.js';
import { getBillingSettings, getBillingSettingsPublic } from './settings.js';
import { BillingAccount, Purchase } from './model.js';
import { rupeesInWords } from './words.js';
import { gstLayout } from './pdf-gst.js';
import { SHEET_TYPES, sheetFromBillingDoc } from './invoice-sheet-doc.js';
import { forPdf } from './invoice-sheet-images.js';
import { SheetMismatch, sheetFailure } from './invoice-sheet.js';
import { supplierPdf } from './pdf-supplier.js';

export { rupeesInWords };

const TITLE = { quotation: 'QUOTATION', proforma: 'PROFORMA INVOICE', invoice: 'TAX INVOICE', challan: 'DELIVERY CHALLAN', credit_note: 'CREDIT NOTE', purchase: 'PURCHASE BILL' };

const money = (p) => `Rs. ${((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (p) => ((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' }) : '');

/** UPI payment link + QR (PNG data URL) for the balance of an invoice. */
export async function upiFor(settings, { amount, note, payee }) {
  if (!settings.upiId) return null;
  const params = new URLSearchParams({ pa: settings.upiId, pn: settings.upiName || payee || '', cu: 'INR', ...(amount > 0 ? { am: (amount / 100).toFixed(2) } : {}), ...(note ? { tn: note } : {}) });
  const link = `upi://pay?${params.toString()}`;
  const dataUrl = await QRCode.toDataURL(link, { margin: 1, width: 220, errorCorrectionLevel: 'M' });
  return { link, dataUrl, png: Buffer.from(dataUrl.split(',')[1], 'base64') };
}

async function image(ctx, id) {
  if (!id) return null;
  try {
    const { file, buffer } = await readFileBuffer(ctx, String(id));
    return /^image\/(png|jpeg)$/.test(file.mime) ? buffer : null; // pdfkit embeds PNG and JPEG
  } catch (err) {
    logger.warn({ err, id: String(id) }, 'billing pdf: image not readable');
    return null;
  }
}

/**
 * Bank details printed on a document: the bank account chosen on it, none (null), or — for
 * documents made before the choice existed — the first bank of the billing settings. A chosen
 * account also prints the holder name and branch of the settings bank with the same number.
 */
export async function docBank(ctx, d, s) {
  if (d.bankAccountId === null) return null;
  if (d.bankAccountId === undefined) return (s.banks || [])[0] || null;
  const a = await BillingAccount.findOne({ tenantId: ctx.tenantId, _id: d.bankAccountId }).setOptions({ withDeleted: true }).select('name bankName accountNo ifsc');
  if (!a) return null;
  const digits = (v) => String(v || '').replace(/\s+/g, '');
  const same = (s.banks || []).find((b) => digits(b.accountNo) && digits(b.accountNo) === digits(a.accountNo)) || {};
  return { label: a.name, holder: same.holder || '', bankName: a.bankName || a.name, accountNo: a.accountNo || '', ifsc: a.ifsc || '', branch: same.branch || '' };
}

/** Everything the browser print view needs besides the document itself. */
export async function printData(ctx, id) {
  const d = await findScoped(BillingDoc, ctx, id);
  const s = await getBillingSettingsPublic(ctx);
  const tenant = await Tenant.findById(ctx.tenantId);
  const due = Math.max(0, d.totals.grandTotal - d.amountPaid - (d.amountCredited || 0));
  const upi = ['invoice', 'proforma'].includes(d.type) && due > 0 ? await upiFor(s, { amount: due, note: d.number, payee: tenant.settings?.legalName || tenant.name }) : null;
  return {
    template: s.template, color: s.color, banks: s.banks || [], bank: await docBank(ctx, d, s), upiId: s.upiId || '', signName: s.signName || '',
    jurisdiction: s.jurisdiction || '',
    declaration: s.declaration || '', // the Declaration of quotations and proformas ('' = the standard sentence)
    logo: s.logo, signature: s.signature, seal: s.seal, showSeal: d.showSeal !== false,
    upi: upi ? { link: upi.link, qr: upi.dataUrl, amount: due } : null,
  };
}

/** Render a billing document (or a purchase) to a PDF buffer, honouring the print template. */
export async function renderPdf(ctx, id, { template, kind = 'doc', hideNotes = false } = {}) {
  const Model = kind === 'purchase' ? Purchase : BillingDoc;
  const d = await findScoped(Model, ctx, id);
  if (hideNotes) d.notes = undefined; // the vendor portal's copy: our own notes stay ours (never saved)
  const s = await getBillingSettings(ctx);
  const tenant = await Tenant.findById(ctx.tenantId);
  const org = { name: tenant.settings?.legalName || tenant.name, address: tenant.settings?.address, state: tenant.settings?.state, phone: tenant.settings?.phone, email: tenant.settings?.email, gstin: tenant.settings?.gstin, pan: tenant.settings?.pan };
  const type = kind === 'purchase' ? 'purchase' : d.type;
  const party = kind === 'purchase' ? d.vendorSnapshot : d.customerSnapshot;
  const due = Math.max(0, d.totals.grandTotal - (d.amountPaid || 0) - (d.amountCredited || 0));
  const tpl = template || s.template || 'gst'; // the tax invoice unless the company chose another format (a purchase bill is always laid out as Classic, below)
  if (tpl === 'supplier' && kind !== 'purchase' && SHEET_TYPES.includes(d.type)) {
    // The supplier format: the same sheet the screen shows (GET /billing/docs/:id/sheet), drawn by pdf-supplier.js. A quotation or a proforma
    // under this format is not drawn here: it falls through to the GST price sheet, and a purchase bill to Classic, below.
    try {
      const sheet = await sheetFromBillingDoc(ctx, d);
      return await supplierPdf(sheet, await forPdf(sheet, ctx));
    } catch (err) {
      if (err instanceof SheetMismatch) throw sheetFailure(err, { docId: String(d._id) });
      throw err;
    }
  }
  const showSeal = kind === 'purchase' || d.showSeal !== false;
  const [logo, sign, seal] = await Promise.all([image(ctx, s.logoId), showSeal ? image(ctx, s.signatureId) : null, showSeal && kind !== 'purchase' ? image(ctx, s.sealId) : null]);
  const upi = ['invoice', 'proforma'].includes(type) && due > 0 ? await upiFor(s, { amount: due, note: d.number, payee: org.name }) : null;
  const bos = kind !== 'purchase' && d.taxMode === 'bos';
  const bank = kind === 'purchase' ? null : await docBank(ctx, d, s);
  const title = type === 'invoice' ? (bos ? 'BILL OF SUPPLY' : party?.gstin ? TITLE.invoice : 'INVOICE') : TITLE[type];
  const data = { d, type, org, party, due, s, logo, sign, seal, upi, bos, bank, title };
  if ((tpl === 'gst' || tpl === 'supplier') && kind !== 'purchase') {
    // The challan an invoice was made from (its delivery note) and the invoice a credit note is against.
    const link = (docId) => (docId ? BillingDoc.findOne({ tenantId: ctx.tenantId, _id: docId }).select('number type date').lean() : null);
    const [source, against] = await Promise.all([link(d.sourceDocId), link(d.againstDocId)]);
    return gstLayout({ ...data, source, against, jurisdiction: s.jurisdiction || '' });
  }
  return tpl === 'thermal' ? thermal(data) : a4(data, tpl === 'gst' || tpl === 'supplier' ? 'classic' : tpl);
}

function collect(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

function a4({ d, type, org, party, due, s, logo, sign, seal, upi, bos, bank, title }, tpl) {
  const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `${title} ${d.number}`, Author: org.name } });
  const W = doc.page.width - 72, L = 36;
  const accent = /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '#1f6f5c';
  const modern = tpl === 'modern';
  const ink = '#15141f', dim = '#5f5d73', line = '#cfcdd9';
  let y = 36;

  // Header
  if (modern) {
    doc.rect(0, 0, doc.page.width, 92).fill(accent);
    if (logo) { try { doc.image(logo, L, 18, { fit: [56, 56] }); } catch { /* unsupported image */ } }
    const x = logo ? L + 66 : L;
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(16).text(org.name, x, 22, { width: W * 0.55 });
    doc.font('Helvetica').fontSize(8.5).text([org.address, [org.state, org.phone, org.email].filter(Boolean).join(' · '), org.gstin ? `GSTIN ${org.gstin}` : ''].filter(Boolean).join('\n'), x, doc.y + 2, { width: W * 0.55 });
    doc.font('Helvetica-Bold').fontSize(15).text(title, L, 24, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).text(d.number, L, 44, { width: W, align: 'right' });
    y = 106;
  } else {
    if (logo) { try { doc.image(logo, L, y, { fit: [64, 64] }); } catch { /* unsupported image */ } }
    const x = logo ? L + 74 : L;
    doc.fillColor(ink).font('Helvetica-Bold').fontSize(15).text(org.name, x, y, { width: W * 0.6 });
    doc.font('Helvetica').fontSize(8.5).fillColor(dim).text([org.address, [org.state, org.phone, org.email].filter(Boolean).join(' · ')].filter(Boolean).join('\n'), x, doc.y + 2, { width: W * 0.6 });
    if (org.gstin) doc.font('Helvetica-Bold').fillColor(ink).text(`GSTIN: ${org.gstin}`, x, doc.y + 2);
    doc.font('Helvetica-Bold').fontSize(14).fillColor(accent).text(title, L, y, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor(ink).text(d.number, L, y + 20, { width: W, align: 'right' });
    y = Math.max(doc.y, y + 70) + 8;
    doc.moveTo(L, y).lineTo(L + W, y).lineWidth(1).strokeColor(ink).stroke();
    y += 8;
  }

  // Parties and dates
  doc.fillColor(dim).font('Helvetica-Bold').fontSize(7.5).text(type === 'purchase' ? 'BILLED BY (VENDOR)' : 'BILL TO', L, y);
  doc.fillColor(ink).font('Helvetica-Bold').fontSize(10).text(party?.name || '', L, y + 11, { width: W * 0.55 });
  doc.font('Helvetica').fontSize(8.5).fillColor(dim).text([party?.company, party?.address, [party?.state, party?.phone].filter(Boolean).join(' · ')].filter(Boolean).join('\n'), L, doc.y + 1, { width: W * 0.55 });
  if (party?.gstin) doc.font('Helvetica-Bold').fillColor(ink).text(`GSTIN: ${party.gstin}`, L, doc.y + 1);
  if (type !== 'purchase' && party?.shippingAddress && party.shippingAddress !== party.address) {
    doc.fillColor(dim).font('Helvetica-Bold').fontSize(7.5).text('SHIP TO', L, doc.y + 6);
    doc.font('Helvetica').fontSize(8.5).fillColor(ink).text(party.shippingAddress, L, doc.y + 1, { width: W * 0.55 });
  }
  const leftBottom = doc.y;
  const meta = [
    ['Date', date(d.date)], d.dueDate ? ['Due date', date(d.dueDate)] : null, d.validUntil ? ['Valid until', date(d.validUntil)] : null,
    d.billNo ? ['Vendor bill no.', d.billNo] : null, d.reference ? ['Reference', d.reference] : null,
    ['Place of supply', bos ? party?.state || org.state || '-' : `${party?.state || org.state || '-'} (${d.interState ? 'IGST' : 'CGST + SGST'})`],
    bos && type !== 'invoice' ? ['Supply', 'Bill of supply'] : null,
  ].filter(Boolean);
  let my = y;
  for (const [k, v] of meta) {
    doc.font('Helvetica').fontSize(8.5).fillColor(dim).text(k, L + W * 0.58, my, { width: W * 0.17 });
    doc.font('Helvetica-Bold').fillColor(ink).text(v, L + W * 0.75, my, { width: W * 0.25, align: 'right' });
    my += 13;
  }
  y = Math.max(leftBottom, my) + 10;

  // Items table (a bill of supply has no taxable / GST columns)
  const cols = (bos ? [
    { k: '#', w: 0.04, a: 'left' }, { k: 'Item', w: 0.42, a: 'left' }, { k: 'HSN/SAC', w: 0.11, a: 'left' }, { k: 'Qty', w: 0.1, a: 'right' },
    { k: 'Rate', w: 0.12, a: 'right' }, { k: 'Disc', w: 0.07, a: 'right' }, { k: 'Amount', w: 0.14, a: 'right' },
  ] : [
    { k: '#', w: 0.04, a: 'left' }, { k: 'Item', w: 0.31, a: 'left' }, { k: 'HSN/SAC', w: 0.1, a: 'left' }, { k: 'Qty', w: 0.08, a: 'right' },
    { k: 'Rate', w: 0.11, a: 'right' }, { k: 'Disc', w: 0.06, a: 'right' }, { k: 'Taxable', w: 0.11, a: 'right' }, { k: 'GST', w: 0.06, a: 'right' }, { k: 'Amount', w: 0.13, a: 'right' },
  ]);
  const xs = []; let cx = L; for (const c of cols) { xs.push(cx); cx += c.w * W; }
  const cell = (i, txt, yy, opts = {}) => doc.text(txt, xs[i] + 3, yy, { width: cols[i].w * W - 6, align: cols[i].a, ...opts });
  const head = (yy) => {
    if (modern) doc.rect(L, yy, W, 18).fill('#f1f0f8'); else doc.rect(L, yy, W, 18).lineWidth(0.7).strokeColor(ink).stroke();
    doc.fillColor(ink).font('Helvetica-Bold').fontSize(8);
    cols.forEach((c, i) => cell(i, c.k, yy + 5));
    return yy + 18;
  };
  y = head(y);
  doc.font('Helvetica').fontSize(8.5);
  d.items.forEach((it, n) => {
    const desc = (it.description || '').trim();
    const nameH = doc.font('Helvetica').fontSize(8.5).heightOfString(it.name, { width: cols[1].w * W - 6 });
    const descH = desc ? doc.font('Helvetica-Oblique').fontSize(7.5).heightOfString(desc, { width: cols[1].w * W - 6 }) + 2 : 0;
    doc.font('Helvetica').fontSize(8.5);
    const h = Math.max(16, nameH + descH + 8);
    if (y + h > doc.page.height - 200) { doc.addPage(); y = head(36); doc.font('Helvetica').fontSize(8.5); }
    if (modern && n % 2) doc.rect(L, y, W, h).fill('#faf9fd');
    doc.fillColor(ink).font('Helvetica').fontSize(8.5);
    cell(0, String(n + 1), y + 4); cell(1, it.name, y + 4);
    if (desc) { doc.font('Helvetica-Oblique').fontSize(7.5).fillColor(dim); cell(1, desc, y + 4 + nameH + 2); doc.font('Helvetica').fontSize(8.5).fillColor(ink); }
    cell(2, it.hsn || '-', y + 4); cell(3, `${it.qty} ${it.unit || ''}`.trim(), y + 4);
    cell(4, num(it.unitPrice), y + 4); cell(5, it.discountPct ? `${it.discountPct}%` : '-', y + 4);
    if (!bos) { cell(6, num(it.taxable), y + 4); cell(7, `${it.gstRate}%`, y + 4); }
    doc.font('Helvetica-Bold'); cell(cols.length - 1, num(it.total), y + 4);
    if (!modern) { doc.lineWidth(0.5).strokeColor(line); for (const x of [...xs, L + W]) doc.moveTo(x, y).lineTo(x, y + h).stroke(); doc.moveTo(L, y + h).lineTo(L + W, y + h).stroke(); }
    y += h;
  });
  if (!modern) doc.rect(L, y - 0.5, W, 0.5).fill(ink);
  y += 10;
  if (y > doc.page.height - 220) { doc.addPage(); y = 36; }

  // Totals (right) and words / bank / UPI (left)
  const t = d.totals;
  const charges = d.otherCharges?.amount ? d.otherCharges : null;
  const rows = [
    [bos ? 'Sub total' : 'Taxable value', t.taxable - (charges?.amount || 0)],
    ...(charges ? [[charges.label || 'Other charges', charges.amount]] : []),
    ...(bos ? [] : d.interState ? [['IGST', t.igst]] : [['CGST', t.cgst], ['SGST', t.sgst]]),
    ...(d.extraDiscount ? [['Discount', -d.extraDiscount]] : []),
    ...(d.roundOff !== false || t.roundOff ? [['Round off', t.roundOff]] : []),
  ];
  let ty = y;
  const tx = L + W * 0.6, tw = W * 0.4;
  for (const [k, v] of rows) {
    doc.font('Helvetica').fontSize(9).fillColor(dim).text(k, tx, ty, { width: tw * 0.5 });
    doc.fillColor(ink).text(num(v), tx + tw * 0.5, ty, { width: tw * 0.5, align: 'right' });
    ty += 14;
  }
  if (modern) doc.rect(tx, ty, tw, 22).fill(accent); else doc.rect(tx, ty, tw, 22).lineWidth(1).strokeColor(ink).stroke();
  doc.font('Helvetica-Bold').fontSize(11).fillColor(modern ? '#ffffff' : ink).text('Total', tx + 6, ty + 6, { width: tw * 0.4 }).text(money(t.grandTotal), tx, ty + 6, { width: tw - 6, align: 'right' });
  ty += 28;
  if (['invoice', 'purchase'].includes(type)) {
    for (const [k, v] of [['Paid', d.amountPaid || 0], ...(d.amountCredited ? [['Credited', d.amountCredited]] : []), ['Balance due', due]]) {
      doc.font(k === 'Balance due' ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor(ink).text(k, tx, ty, { width: tw * 0.5 }).text(num(v), tx + tw * 0.5, ty, { width: tw * 0.5, align: 'right' });
      ty += 14;
    }
  }
  doc.font('Helvetica-Bold').fontSize(9).fillColor(ink).text(rupeesInWords(t.grandTotal), L, y, { width: W * 0.56 });
  let ly = doc.y + 8;
  if (bos) { doc.font('Helvetica').fontSize(8).fillColor(dim).text('Bill of supply · no GST charged', L, ly, { width: W * 0.56 }); ly = doc.y + 6; }
  if (bank && (bank.accountNo || bank.bankName)) {
    doc.font('Helvetica-Bold').fontSize(8).fillColor(dim).text('BANK DETAILS', L, ly);
    doc.font('Helvetica').fontSize(8.5).fillColor(ink).text([bank.holder && `A/c name: ${bank.holder}`, bank.bankName && `Bank: ${bank.bankName}${bank.branch ? `, ${bank.branch}` : ''}`, bank.accountNo && `A/c no: ${bank.accountNo}`, bank.ifsc && `IFSC: ${bank.ifsc}`].filter(Boolean).join('\n'), L, doc.y + 2, { width: W * 0.4 });
    ly = doc.y + 8;
  }
  if (upi) {
    doc.image(upi.png, L, ly, { fit: [84, 84] });
    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(ink).text('Scan to pay with UPI', L + 92, ly + 14, { width: W * 0.4 });
    doc.font('Helvetica').fontSize(8.5).fillColor(dim).text(`${s.upiId}\n${money(due)}`, L + 92, doc.y + 2, { width: W * 0.4 });
    ly += 92;
  }
  y = Math.max(ly, ty) + 6;
  if (d.notes) { doc.font('Helvetica-Bold').fontSize(8).fillColor(dim).text('NOTES', L, y); doc.font('Helvetica').fontSize(8.5).fillColor(ink).text(d.notes, L, doc.y + 2, { width: W * 0.6 }); y = doc.y + 8; }
  if (d.terms) { doc.font('Helvetica-Bold').fontSize(8).fillColor(dim).text('TERMS & CONDITIONS', L, y); doc.font('Helvetica').fontSize(8).fillColor(dim).text(d.terms, L, doc.y + 2, { width: W * 0.6 }); y = doc.y + 8; }
  if (d.delivery && (d.delivery.vehicle || d.delivery.driver || d.delivery.deliveredTo)) {
    doc.font('Helvetica-Bold').fontSize(8).fillColor(dim).text('DELIVERY', L, y);
    doc.font('Helvetica').fontSize(8.5).fillColor(ink).text([d.delivery.vehicle && `Vehicle: ${d.delivery.vehicle}`, d.delivery.driver && `Driver: ${d.delivery.driver}${d.delivery.driverPhone ? ` (${d.delivery.driverPhone})` : ''}`, d.delivery.deliveredTo && `Received by: ${d.delivery.deliveredTo}`, d.delivery.deliveredAt && `Delivered: ${date(d.delivery.deliveredAt)}`].filter(Boolean).join('   '), L, doc.y + 2, { width: W * 0.6 });
  }

  // Signature block, bottom right of the last page
  const sy = Math.max(doc.y + 16, doc.page.height - 130);
  if (seal) { try { doc.image(seal, L + W - 230, sy - 12, { fit: [62, 62], align: 'center', valign: 'center' }); } catch { /* unsupported image */ } }
  if (sign) { try { doc.image(sign, L + W - 150, sy, { fit: [150, 44], align: 'center' }); } catch { /* unsupported image */ } }
  doc.moveTo(L + W - 160, sy + 50).lineTo(L + W, sy + 50).lineWidth(0.6).strokeColor(line).stroke();
  doc.font('Helvetica').fontSize(8).fillColor(dim).text(`${s.signName ? `${s.signName} · ` : ''}Authorised signatory`, L + W - 200, sy + 54, { width: 200, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(8).fillColor(ink).text(`For ${org.name}`, L + W - 200, sy + 66, { width: 200, align: 'right' });
  doc.font('Helvetica').fontSize(7).fillColor('#9a98ad').text('This is a computer-generated document.', L, doc.page.height - 50, { width: W, align: 'center' });
  return collect(doc);
}

function thermal({ d, type, org, party, due, s, upi, bos, title }) {
  const W = 226; // 80 mm roll ≈ 3 inch
  const M = 8, IW = W - 2 * M;
  const est = 260 + d.items.length * 30 + (upi ? 150 : 0) + (d.terms ? 60 : 0);
  const doc = new PDFDocument({ size: [W, est], margin: M, info: { Title: `${title} ${d.number}` } });
  const center = (t, f = 'Helvetica', size = 8) => doc.font(f).fontSize(size).text(t, M, doc.y, { width: IW, align: 'center' });
  const rule = () => { doc.moveDown(0.3); doc.moveTo(M, doc.y).lineTo(W - M, doc.y).dash(2, { space: 2 }).lineWidth(0.5).strokeColor('#000').stroke().undash(); doc.moveDown(0.4); };
  const pair = (k, v, bold = false) => { const y = doc.y; doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).text(k, M, y, { width: IW * 0.55 }); doc.text(v, M, y, { width: IW, align: 'right' }); };
  doc.fillColor('#000');
  center(org.name, 'Helvetica-Bold', 10);
  if (org.address) center(org.address, 'Helvetica', 7);
  if (org.phone) center(`Ph: ${org.phone}`, 'Helvetica', 7);
  if (org.gstin) center(`GSTIN: ${org.gstin}`, 'Helvetica', 7);
  rule();
  center(title, 'Helvetica-Bold', 9);
  pair('No.', d.number); pair('Date', date(d.date));
  if (party?.name) pair(type === 'purchase' ? 'Vendor' : 'Customer', party.name);
  if (party?.gstin) pair('GSTIN', party.gstin);
  if (d.reference) pair('Ref.', d.reference);
  rule();
  for (const it of d.items) {
    doc.font('Helvetica-Bold').fontSize(8).text(it.name, M, doc.y, { width: IW });
    if (it.description) doc.font('Helvetica').fontSize(6.5).text(it.description, M, doc.y, { width: IW });
    pair(`  ${it.qty} x ${num(it.unitPrice)}${it.discountPct ? ` -${it.discountPct}%` : ''}${bos ? '' : ` @${it.gstRate}%`}`, num(it.total));
  }
  rule();
  const charges = d.otherCharges?.amount ? d.otherCharges : null;
  pair(bos ? 'Sub total' : 'Taxable', num(d.totals.taxable - (charges?.amount || 0)));
  if (charges) pair(charges.label || 'Other charges', num(charges.amount));
  if (!bos) { if (d.interState) pair('IGST', num(d.totals.igst)); else { pair('CGST', num(d.totals.cgst)); pair('SGST', num(d.totals.sgst)); } }
  if (d.extraDiscount) pair('Discount', `-${num(d.extraDiscount)}`);
  if (d.totals.roundOff) pair('Round off', num(d.totals.roundOff));
  doc.moveDown(0.2);
  pair('TOTAL', money(d.totals.grandTotal), true);
  if (type === 'invoice') { pair('Paid', num(d.amountPaid)); pair('Balance', num(due), true); }
  rule();
  if (upi) {
    center('Scan to pay (UPI)', 'Helvetica-Bold', 8);
    doc.image(upi.png, (W - 110) / 2, doc.y + 2, { fit: [110, 110] });
    doc.y += 114;
    center(s.upiId, 'Helvetica', 7);
    rule();
  }
  if (bos) center('Bill of supply · no GST charged', 'Helvetica', 6.5);
  if (d.terms) center(d.terms, 'Helvetica', 6.5);
  center('Thank you!', 'Helvetica-Bold', 8);
  return collect(doc);
}

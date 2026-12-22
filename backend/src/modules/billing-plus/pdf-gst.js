import PDFDocument from 'pdfkit';
import { GST_STATES } from '../serviceops/gstin.js';
import { amountWords, inrWords } from './words.js';

/**
 * The "GST format" print design, in the boxed style of Indian accounting software:
 * - invoices, delivery challans and credit notes: a tax invoice (company, consignee and buyer on the
 *   left, invoice details in a grid on the right, items, tax lines, an HSN/SAC tax summary, PAN,
 *   declaration, bank details and the signatory box); long documents continue on the next page;
 * - quotations and proformas: a price sheet (company name across the top, bill-to and ship-to with the
 *   number, date and bank details beside them, items, taxable / tax / total, amount in words, terms).
 * Everything printed comes from the document, the company's settings and its billing settings;
 * a box with nothing to show stays empty.
 */
export function gstLayout(data) {
  return ['quotation', 'proforma'].includes(data.type) ? priceSheet(data) : taxInvoice(data);
}

const F = { r: 'Helvetica', b: 'Helvetica-Bold', i: 'Helvetica-Oblique', bi: 'Helvetica-BoldOblique' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const num = (p) => ((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (p) => (p < 0 ? `(-)${num(-p)}` : num(p));
const qtyText = (q) => Number(q || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const ist = (v) => new Date(v).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-'); // [yyyy, mm, dd]
/** 15-Dec-26 */
export const dmy = (v) => { if (!v) return ''; const [y, m, d] = ist(v); return `${d}-${MONTHS[Number(m) - 1]}-${y.slice(2)}`; };
/** 15/12/2026 */
export const slashDate = (v) => { if (!v) return ''; const [y, m, d] = ist(v); return `${d}/${m}/${y}`; };
/** Address lines on one line: 'No 12,\nMain Road' → 'No 12, Main Road'. */
const oneLine = (s) => String(s || '').split(/\n/).map((l) => l.trim().replace(/,+$/, '').trim()).filter(Boolean).join(', ');

/** GST state code: the GSTIN's first two digits, else from the state name (the current code where a state has two). */
export function stateCode(gstin, state) {
  const g = String(gstin || '').trim();
  if (GST_STATES[g.slice(0, 2)]) return g.slice(0, 2);
  const name = String(state || '').trim().toLowerCase();
  if (!name) return '';
  return Object.keys(GST_STATES).filter((c) => GST_STATES[c].toLowerCase() === name).sort().pop() || '';
}

/** The PAN inside a GSTIN (characters 3 to 12), or '' when the GSTIN does not have the PAN pattern. */
export function panOf(gstin) {
  const g = String(gstin || '').trim().toUpperCase();
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}$/.test(g) ? g.slice(2, 12) : '';
}

/** Tax by HSN/SAC and rate (other charges as their own row), for the summary under a tax invoice. */
export function taxSummary(d) {
  const rows = new Map();
  for (const it of d.items) {
    const key = `${it.hsn || ''}|${it.gstRate || 0}`;
    const r = rows.get(key) || { hsn: it.hsn || '', rate: it.gstRate || 0, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    r.taxable += it.taxable || 0; r.cgst += it.cgst || 0; r.sgst += it.sgst || 0; r.igst += it.igst || 0;
    rows.set(key, r);
  }
  const out = [...rows.values()];
  const ch = d.otherCharges;
  if (ch?.amount) out.push({ hsn: ch.label || 'Other charges', rate: ch.gstRate || 0, taxable: ch.amount, cgst: ch.cgst || 0, sgst: ch.sgst || 0, igst: ch.igst || 0 });
  return out;
}

/** GST by rate, highest first (other charges count at their rate): the "TAX 18 %" lines of a price sheet. */
export function taxByRate(d) {
  const m = new Map();
  const add = (rate, v) => m.set(rate, (m.get(rate) || 0) + v);
  for (const it of d.items) add(it.gstRate || 0, (it.cgst || 0) + (it.sgst || 0) + (it.igst || 0));
  const ch = d.otherCharges;
  if (ch?.amount) add(ch.gstRate || 0, (ch.cgst || 0) + (ch.sgst || 0) + (ch.igst || 0));
  return [...m.entries()].filter(([, tax]) => tax).sort((a, b) => b[0] - a[0]).map(([rate, tax]) => ({ rate, tax }));
}

const NOUN = { invoice: 'invoice', challan: 'delivery challan', credit_note: 'credit note', quotation: 'quotation', proforma: 'proforma invoice' };
const declarationOf = (type) => `We declare that this ${NOUN[type] || 'document'} shows the actual price of the goods described and that all particulars are true and correct.`;

function collect(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

function img(doc, buf, x, y, opts) {
  if (!buf) return;
  try { doc.image(buf, x, y, opts); } catch { /* an image pdfkit cannot read is left out */ }
}

// ---------------------------------------------------------------------------------------------
// Tax invoice (invoices, delivery challans, credit notes)
// ---------------------------------------------------------------------------------------------
function taxInvoice({ d, type, org, party, s, logo, sign, seal, upi, bos, bank, source, against, jurisdiction }) {
  const title = type === 'invoice' ? (bos ? 'Bill of Supply' : party?.gstin ? 'Tax Invoice' : 'Invoice') : { challan: 'Delivery Challan', credit_note: 'Credit Note' }[type] || 'Invoice';
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `${title} ${d.number}`, Author: org.name } });
  const L = 28, W = doc.page.width - 56, R = L + W;
  const TOP = 40, BOT = doc.page.height - 50;
  const LW = Math.round(W * 0.52), RX = L + LW, RW = W - LW;
  const P = 4; // cell padding
  const t = d.totals;
  const charges = d.otherCharges?.amount ? d.otherCharges : null;
  const hline = (y, x1 = L, x2 = R) => doc.moveTo(x1, y).lineTo(x2, y).stroke();
  const vline = (x, y1, y2) => doc.moveTo(x, y1).lineTo(x, y2).stroke();
  doc.lineWidth(0.6).strokeColor('#000').fillColor('#000');

  // ----- header blocks (same on every page) -----
  const orgCode = stateCode(org.gstin, org.state);
  const partyCode = stateCode(party?.gstin, party?.state);
  const lines = (arr) => arr.filter((l) => l && (l.text || l.label));
  const companyLines = lines([
    { text: org.name, font: F.b, size: 9 },
    { text: org.address, size: 7.5 },
    org.gstin && { text: `GSTIN/UIN: ${org.gstin}`, size: 7.5 },
    org.state && { text: `State Name : ${org.state}${orgCode ? `, Code : ${orgCode}` : ''}`, size: 7.5 },
    org.phone && { text: `Contact : ${org.phone}`, size: 7.5 },
    org.email && { text: `E-Mail : ${org.email}`, size: 7.5 },
  ]);
  const partyLines = (heading, address) => lines([
    { text: heading, size: 7 },
    { text: party?.name || '', font: F.b, size: 8.5 },
    party?.company && party.company !== party.name && { text: party.company, size: 7.5 },
    { text: address, size: 7.5 },
    party?.phone && { label: 'Mob', value: party.phone },
    party?.gstin && { label: 'GSTIN/UIN', value: party.gstin },
    party?.state && { label: 'State Name', value: `${party.state}${partyCode ? `, Code : ${partyCode}` : ''}` },
  ]);
  const consignee = partyLines('Consignee (Ship to)', party?.shippingAddress || party?.address);
  const buyer = partyLines('Buyer (Bill to)', party?.address);
  const lineH = (l, w) => (l.label
    ? doc.font(F.r).fontSize(7.5).heightOfString(`: ${l.value}`, { width: w - 56 })
    : doc.font(l.font || F.r).fontSize(l.size || 7.5).heightOfString(l.text, { width: w }));
  const blockH = (arr, w) => arr.reduce((h, l) => h + lineH(l, w), 0);
  const drawBlock = (arr, x, y, w) => {
    for (const l of arr) {
      const h = lineH(l, w);
      if (l.label) {
        doc.font(F.r).fontSize(7.5).text(l.label, x, y, { width: 54 });
        doc.text(`: ${l.value}`, x + 56, y, { width: w - 56 });
      } else doc.font(l.font || F.r).fontSize(l.size || 7.5).text(l.text, x, y, { width: w });
      y += h;
    }
    return y;
  };
  const logoW = logo ? 46 : 0;
  const compW = LW - 2 * P - (logo ? logoW + 6 : 0);
  const docNo = { invoice: 'Invoice No.', challan: 'Challan No.', credit_note: 'Credit Note No.' }[type] || 'No.';
  const fromChallan = source?.type === 'challan';
  const grid = [
    [[docNo, d.number], ['Dated', dmy(d.date)]],
    [['Delivery Note', fromChallan ? source.number : ''], ['Mode/Terms of Payment', d.dueDate ? `Due ${dmy(d.dueDate)}` : '']],
    [['Reference No. & Date.', d.reference || ''], ['Other References', against ? `Against ${against.number}${against.date ? ` dt. ${dmy(against.date)}` : ''}` : '']],
    [["Buyer's Order No.", ''], ['Dated', '']],
    [['Dispatch Doc No.', ''], ['Delivery Note Date', fromChallan ? dmy(source.date) : '']],
    [['Dispatched through', d.delivery?.vehicle ? `Vehicle ${d.delivery.vehicle}` : ''], ['Destination', '']],
  ];
  const GRID_ROW = 22;
  const leftH = Math.max(blockH(companyLines, compW), logoW) + blockH(consignee, LW - 2 * P) + blockH(buyer, LW - 2 * P) + 6 * P;
  const HEAD_H = Math.max(leftH, grid.length * GRID_ROW + 34);

  const header = (y0) => {
    // left: company, consignee, buyer
    let y = y0 + P;
    img(doc, logo, L + P, y, { fit: [logoW, logoW] });
    const cx = L + P + (logo ? logoW + 6 : 0);
    y = Math.max(drawBlock(companyLines, cx, y, compW), y + logoW) + P;
    hline(y, L, RX);
    y = drawBlock(consignee, L + P, y + P, LW - 2 * P) + P;
    hline(y, L, RX);
    drawBlock(buyer, L + P, y + P, LW - 2 * P);
    // right: the details grid, then terms of delivery
    vline(RX, y0, y0 + HEAD_H);
    const half = RW / 2;
    grid.forEach((row, i) => {
      const gy = y0 + i * GRID_ROW;
      row.forEach(([label, value], j) => {
        const x = RX + j * half + P;
        doc.font(F.r).fontSize(7).text(label, x, gy + 2.5, { width: half - 2 * P, height: 9, ellipsis: true });
        if (value) doc.font(F.b).fontSize(8).text(value, x, gy + 11, { width: half - 2 * P, height: 10, ellipsis: true });
      });
      vline(RX + half, gy, gy + GRID_ROW);
      hline(gy + GRID_ROW, RX, R);
    });
    doc.font(F.r).fontSize(7).text('Terms of Delivery', RX + P, y0 + grid.length * GRID_ROW + 2.5, { width: RW - 2 * P });
    hline(y0 + HEAD_H);
    return y0 + HEAD_H;
  };

  // ----- items table -----
  const cols = [
    { k: 'Sl\nNo.', w: 0.04, a: 'center' }, { k: 'Description of Goods', w: 0.40, a: 'left' }, { k: 'HSN/SAC', w: 0.10, a: 'left' },
    { k: 'Quantity', w: 0.10, a: 'right' }, { k: 'Rate', w: 0.10, a: 'right' }, { k: 'per', w: 0.05, a: 'left' },
    { k: 'Disc. %', w: 0.07, a: 'right' }, { k: 'Amount', w: 0.14, a: 'right' },
  ];
  const xs = []; { let cx = L; for (const c of cols) { xs.push(cx); cx += c.w * W; } }
  const cw = (i) => cols[i].w * W - 2 * P;
  const cell = (i, txt, y, o = {}) => doc.text(txt, xs[i] + P, y, { width: cw(i), align: cols[i].a, ...o });
  const HEAD_ROW = 20;
  const tableHead = (y) => {
    doc.font(F.r).fontSize(7.5);
    cols.forEach((c, i) => cell(i, c.k, y + (c.k.includes('\n') ? 2 : 6), { align: 'center' }));
    hline(y + HEAD_ROW);
    return y + HEAD_ROW;
  };
  const colLines = (y1, y2) => xs.slice(1).forEach((x) => vline(x, y1, y2));
  const rowParts = (it) => {
    const desc = (it.description || '').trim();
    const nameH = doc.font(F.b).fontSize(8).heightOfString(it.name, { width: cw(1) });
    const descH = desc ? doc.font(F.i).fontSize(7).heightOfString(desc, { width: cw(1) }) : 0;
    return { desc, nameH, h: nameH + descH + 6 };
  };
  const drawItem = (it, n, y) => {
    const { desc, nameH } = rowParts(it);
    doc.font(F.r).fontSize(8);
    cell(0, String(n + 1), y + 3);
    doc.font(F.b).fontSize(8);
    cell(1, it.name, y + 3);
    if (desc) { doc.font(F.i).fontSize(7); cell(1, desc, y + 3 + nameH); }
    doc.font(F.r).fontSize(8);
    cell(2, it.hsn || '', y + 3);
    doc.font(F.b);
    cell(3, `${qtyText(it.qty)} ${it.unit || ''}`.trim(), y + 3);
    doc.font(F.r);
    cell(4, num(it.unitPrice), y + 3);
    cell(5, it.unit || '', y + 3);
    cell(6, it.discountPct ? `${it.discountPct} %` : '', y + 3);
    doc.font(F.b);
    cell(7, num(it.taxable ?? it.total), y + 3);
  };

  // lines under the items: other charges, tax, discount, round off
  const extra = [
    ...(charges ? [[charges.label || 'Other charges', charges.amount]] : []),
    ...(bos ? [] : d.interState ? [['IGST', t.igst]] : [['CGST', t.cgst], ['SGST', t.sgst]]),
    ...(d.extraDiscount ? [['Less : Discount', -d.extraDiscount]] : []),
    ...(t.roundOff ? [['Round Off', t.roundOff]] : []),
  ];
  const EXTRA_ROW = 13;
  const extrasH = extra.length ? 8 + extra.length * EXTRA_ROW : 0;
  const TOTAL_ROW = 16;

  // ----- summary under the total (last page) -----
  const summary = bos ? [] : taxSummary(d);
  const totalTax = (t.cgst || 0) + (t.sgst || 0) + (t.igst || 0);
  const HSN_HEAD = 20, HSN_ROW = 11;
  const hsnH = summary.length ? HSN_HEAD + (summary.length + 1) * HSN_ROW + 6 : 0;
  const pan = panOf(org.gstin);
  const declaration = (d.terms || '').trim() || declarationOf(type);
  const BW = LW - 2 * P; // bottom-left width
  const DECL_MAX = 150;
  const declH = Math.min(DECL_MAX, doc.font(F.r).fontSize(7).heightOfString(declaration, { width: BW }));
  const notesH = d.notes ? doc.font(F.r).fontSize(7).heightOfString(`Remarks: ${d.notes}`, { width: BW, height: 60 }) + 4 : 0;
  const leftBottom = (pan ? 12 : 0) + (upi ? 70 : 0) + Math.min(64, notesH) + 11 + declH + 2 * P;
  const bankRows = bank && (bank.accountNo || bank.bankName)
    ? [["A/c Holder's Name", bank.holder], ['Bank Name', bank.bankName], ['A/c No.', bank.accountNo], ['Branch & IFS Code', [bank.branch, bank.ifsc].filter(Boolean).join(' & ')]].filter(([, v]) => v)
    : [];
  const SIGN_H = 66;
  const rightBottom = (bankRows.length ? 12 + bankRows.length * 10 + 4 : 0) + SIGN_H;
  const BOTTOM_H = Math.max(leftBottom, rightBottom);
  const SUMMARY_H = 28 + hsnH + (bos ? 0 : 14) + BOTTOM_H;

  // ----- pages -----
  let page = 1;
  const footer = () => {
    if (jurisdiction) doc.font(F.r).fontSize(7.5).text(`SUBJECT TO ${jurisdiction.toUpperCase()} JURISDICTION`, L, BOT + 6, { width: W, align: 'center' });
    doc.font(F.r).fontSize(7).text(type === 'invoice' ? 'This is a Computer Generated Invoice' : 'This is a Computer Generated Document', L, BOT + (jurisdiction ? 17 : 8), { width: W, align: 'center' });
  };
  const startPage = () => {
    if (page > 1) doc.addPage({ size: 'A4', margin: 0 });
    doc.font(F.b).fontSize(11).text(page > 1 ? `${title}(Page ${page})` : title, L, 22, { width: W, align: 'center' });
    doc.rect(L, TOP, W, BOT - TOP).stroke();
    footer();
    const tableTop = header(TOP);
    return { tableTop, y: tableHead(tableTop) };
  };
  const continued = (tableTop) => {
    colLines(tableTop, BOT - 18);
    hline(BOT - 18);
    doc.font(F.r).fontSize(8).text('continued ...', L, BOT - 13, { width: W - P, align: 'right' });
    page += 1;
    return startPage();
  };

  let { tableTop, y } = startPage();
  d.items.forEach((it, n) => {
    const { h } = rowParts(it);
    if (y + h > BOT - 18) ({ tableTop, y } = continued(tableTop));
    drawItem(it, n, y);
    y += h;
  });
  if (y + extrasH + TOTAL_ROW + SUMMARY_H > BOT) ({ tableTop, y } = continued(tableTop));
  if (extra.length) {
    y += 8;
    for (const [label, v] of extra) {
      doc.font(F.bi).fontSize(8);
      cell(1, label, y + 2, { align: 'right' });
      doc.font(F.b).fontSize(8);
      cell(7, signed(v), y + 2);
      y += EXTRA_ROW;
    }
  }

  // total row, pinned above the summary so the columns run down the page
  const totalY = Math.max(y + 2, BOT - SUMMARY_H - TOTAL_ROW);
  colLines(tableTop, totalY + TOTAL_ROW);
  hline(totalY);
  hline(totalY + TOTAL_ROW);
  const units = [...new Set(d.items.map((i) => i.unit || ''))];
  const qtySum = d.items.reduce((a, i) => a + (Number(i.qty) || 0), 0);
  doc.font(F.r).fontSize(8);
  cell(1, 'Total', totalY + 4, { align: 'right' });
  if (units.length === 1) { doc.font(F.b); cell(3, `${qtyText(qtySum)} ${units[0]}`.trim(), totalY + 4); }
  doc.font(F.b).fontSize(9);
  cell(7, `Rs. ${num(t.grandTotal)}`, totalY + 3.5);

  // amount in words
  let sy = totalY + TOTAL_ROW + 2;
  doc.font(F.r).fontSize(7).text('Amount Chargeable (in words)', L + P, sy, { width: W / 2 });
  doc.font(F.i).fontSize(7).text('E. & O.E', L, sy, { width: W - P, align: 'right' });
  doc.font(F.b).fontSize(8.5).text(inrWords(t.grandTotal), L + P, sy + 10, { width: W - 2 * P, height: 11, ellipsis: true });
  sy += 26;

  // HSN/SAC tax summary
  if (summary.length) {
    hline(sy);
    const inter = d.interState;
    const hc = inter
      ? [{ k: 'HSN/SAC', w: 0.42, a: 'left' }, { k: 'Taxable\nValue', w: 0.16, a: 'right' }, { k: 'Rate', w: 0.08, a: 'center', g: 'IGST' }, { k: 'Amount', w: 0.16, a: 'right', g: 'IGST' }, { k: 'Total\nTax Amount', w: 0.18, a: 'right' }]
      : [{ k: 'HSN/SAC', w: 0.28, a: 'left' }, { k: 'Taxable\nValue', w: 0.13, a: 'right' }, { k: 'Rate', w: 0.07, a: 'center', g: 'CGST' }, { k: 'Amount', w: 0.12, a: 'right', g: 'CGST' },
        { k: 'Rate', w: 0.07, a: 'center', g: 'SGST/UTGST' }, { k: 'Amount', w: 0.12, a: 'right', g: 'SGST/UTGST' }, { k: 'Total\nTax Amount', w: 0.21, a: 'right' }];
    const hx = []; { let cx = L; for (const c of hc) { hx.push(cx); cx += c.w * W; } }
    const hcell = (i, txt, yy, o = {}) => doc.text(txt, hx[i] + P, yy, { width: hc[i].w * W - 2 * P, align: hc[i].a, ...o });
    const top = sy;
    doc.font(F.r).fontSize(7);
    hc.forEach((c, i) => {
      if (c.g) {
        if (hc[i - 1]?.g !== c.g) doc.text(c.g, hx[i], top + 1.5, { width: (c.w + hc[i + 1].w) * W, align: 'center' });
        hcell(i, c.k, top + 11.5, { align: 'center' });
      } else hcell(i, c.k, top + 2, { align: 'center' });
    });
    // the group headings' rule, under IGST / CGST / SGST only
    for (let i = 0; i < hc.length; i++) if (hc[i].g && hc[i - 1]?.g !== hc[i].g) hline(top + 10, hx[i], hx[i] + (hc[i].w + hc[i + 1].w) * W);
    sy = top + HSN_HEAD;
    hline(sy);
    const tax = (r) => r.cgst + r.sgst + r.igst;
    const sums = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    doc.font(F.r).fontSize(7.5);
    for (const r of summary) {
      const vals = inter
        ? [r.hsn, num(r.taxable), `${r.rate}%`, num(r.igst), num(tax(r))]
        : [r.hsn, num(r.taxable), `${r.rate / 2}%`, num(r.cgst), `${r.rate / 2}%`, num(r.sgst), num(tax(r))];
      vals.forEach((v, i) => hcell(i, v, sy + 2, { height: 9, ellipsis: true }));
      for (const k of Object.keys(sums)) sums[k] += r[k];
      sy += HSN_ROW;
    }
    hline(sy);
    doc.font(F.b).fontSize(7.5);
    const totals = inter
      ? ['Total', num(sums.taxable), '', num(sums.igst), num(totalTax)]
      : ['Total', num(sums.taxable), '', num(sums.cgst), '', num(sums.sgst), num(totalTax)];
    totals.forEach((v, i) => hcell(i, v, sy + 2, i === 0 ? { align: 'right' } : {}));
    sy += HSN_ROW;
    hline(sy);
    hc.forEach((c, i) => { if (i > 0) vline(hx[i], c.g && hc[i - 1]?.g === c.g ? top + 10 : top, sy); });
    sy += 4;
    doc.font(F.r).fontSize(7.5).text('Tax Amount (in words) : ', L + P, sy, { continued: true }).font(F.b).text(inrWords(totalTax));
    sy += 14;
  }

  // PAN, payment QR, remarks and declaration (left); bank details and signatory (right)
  const by = Math.max(sy, BOT - BOTTOM_H);
  let ly = by + P;
  if (pan) { doc.font(F.r).fontSize(7.5).text("Company's PAN : ", L + P, ly, { continued: true }).font(F.b).text(pan); ly += 12; }
  if (upi) {
    img(doc, upi.png, L + P, ly, { fit: [62, 62] });
    doc.font(F.b).fontSize(7.5).text('Scan to pay with UPI', L + P + 68, ly + 14, { width: BW - 68 });
    doc.font(F.r).fontSize(7.5).text(`${s.upiId}\nRs. ${num(Math.max(0, (t.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0)))}`, L + P + 68, doc.y + 1, { width: BW - 68 });
    ly += 70;
  }
  if (d.notes) { doc.font(F.r).fontSize(7).text(`Remarks: ${d.notes}`, L + P, ly, { width: BW, height: 60, ellipsis: true }); ly += Math.min(64, notesH); }
  doc.font(F.r).fontSize(7.5).text('Declaration', L + P, ly, { underline: true });
  doc.font(F.r).fontSize(7).text(declaration, L + P, ly + 11, { width: BW, height: DECL_MAX, ellipsis: true });

  let ry = by + P;
  if (bankRows.length) {
    doc.font(F.r).fontSize(7.5).text("Company's Bank Details", RX + P, ry, { width: RW - 2 * P });
    ry += 12;
    for (const [k, v] of bankRows) {
      doc.font(F.r).fontSize(7.5).text(k, RX + P, ry, { width: 78, height: 9, ellipsis: true });
      doc.text(':', RX + P + 78, ry, { width: 6 });
      doc.font(F.b).text(v, RX + P + 84, ry, { width: RW - 2 * P - 84, height: 9, ellipsis: true });
      ry += 10;
    }
  }
  const signTop = BOT - SIGN_H;
  hline(signTop, RX, R);
  vline(RX, signTop, BOT);
  doc.font(F.b).fontSize(8).text(`for ${org.name}`, RX + P, signTop + 3, { width: RW - 2 * P, align: 'right' });
  img(doc, seal, RX + P + 8, signTop + 14, { fit: [40, 40] });
  img(doc, sign, R - P - 110, signTop + 16, { fit: [110, 34], align: 'right' });
  doc.font(F.r).fontSize(7.5).text(`${s.signName ? `${s.signName} · ` : ''}Authorised Signatory`, RX + P, BOT - 11, { width: RW - 2 * P, align: 'right' });
  return collect(doc);
}

// ---------------------------------------------------------------------------------------------
// Price sheet (quotations, proforma invoices)
// ---------------------------------------------------------------------------------------------
function priceSheet({ d, type, org, party, s, logo, sign, seal, upi, bos, bank, jurisdiction }) {
  const isPI = type === 'proforma';
  const title = isPI ? 'PROFORMA INVOICE' : 'QUOTATION';
  const short = isPI ? 'PI' : 'QUOTATION';
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `${title} ${d.number}`, Author: org.name } });
  const L = 28, W = doc.page.width - 56, R = L + W;
  const TOP = 28, BOT = doc.page.height - 28;
  const P = 4;
  const t = d.totals;
  const charges = d.otherCharges?.amount ? d.otherCharges : null;
  const hline = (y, x1 = L, x2 = R) => doc.moveTo(x1, y).lineTo(x2, y).stroke();
  const vline = (x, y1, y2) => doc.moveTo(x, y1).lineTo(x, y2).stroke();
  doc.lineWidth(0.6).strokeColor('#000').fillColor('#000');

  let segTop = TOP, y = TOP;
  const newPage = () => {
    doc.rect(L, segTop, W, y - segTop).stroke();
    doc.addPage({ size: 'A4', margin: 0 });
    segTop = TOP; y = TOP;
  };
  const ensure = (h) => { if (y + h > BOT) newPage(); };
  /** A full-width row of centred (or aligned) text with a rule under it. */
  const band = (text, { font = F.b, size = 7.5, align = 'center', pad = 3, underline = false } = {}) => {
    const h = doc.font(font).fontSize(size).heightOfString(text, { width: W - 2 * P }) + 2 * pad;
    ensure(h);
    doc.font(font).fontSize(size).text(text, L + P, y + pad, { width: W - 2 * P, align, underline });
    y += h;
    hline(y);
  };

  // company name, registered office, GST number, title
  const nameH = doc.font(F.r).fontSize(15).heightOfString(org.name.toUpperCase(), { width: W - 120 });
  const topH = Math.max(nameH + 10, logo ? 50 : 0);
  img(doc, logo, L + P + 2, y + 4, { fit: [42, 42] });
  doc.font(F.r).fontSize(15).text(org.name.toUpperCase(), L + 60, y + (topH - nameH) / 2, { width: W - 120, align: 'center' });
  y += topH;
  hline(y);
  if (org.address) band(`Reg Off: ${oneLine(org.address)}`);
  const contact = [org.phone && `Phone: ${org.phone}`, org.email && `E-Mail: ${org.email}`].filter(Boolean).join('   ');
  if (contact) band(contact, { font: F.r });
  if (org.gstin) band(`GST NO- ${org.gstin}`);
  band(title, { size: 8 });

  // bill to / ship to (left) and number, date, bank details (right)
  const LW = Math.round(W * 0.46), RX = L + LW, RW = W - LW;
  const left = [
    { text: 'Bill To Address:', underline: true },
    { text: party?.name || '' },
    party?.company && party.company !== party.name && { text: party.company },
    { text: party?.address || '' },
    party?.phone && { text: `MOB : ${party.phone}` },
    party?.gstin && { text: `GSTIN : ${party.gstin}` },
    { text: 'Ship To Address/ Delivery Address:', underline: true, gap: 4 },
    { text: party?.name || '' },
    { text: [oneLine(party?.shippingAddress || party?.address), party?.phone && `MOB : ${party.phone}`, party?.gstin && `GSTIN : ${party.gstin}`].filter(Boolean).join('  ') },
  ].filter((l) => l && l.text);
  const lw = LW - 2 * P;
  const leftH = left.reduce((h, l) => h + (l.gap || 0) + doc.font(F.b).fontSize(7.5).heightOfString(l.text, { width: lw }) + 2, 0) + 2 * P;
  const meta = [[`${short} NUMBER`, d.number], [`${short} DATE`, slashDate(d.date)], ...(d.validUntil ? [['VALID UNTIL', slashDate(d.validUntil)]] : [])];
  const META_ROW = meta.length > 2 ? 24 : 32;
  const bankLines = bank && (bank.accountNo || bank.bankName)
    ? [['Beneficiary bank Account No', bank.accountNo], ['Beneficiary bank Name', bank.bankName], ['Beneficiary Name', bank.holder], ['Beneficiary Bank IFSC code', bank.ifsc], ['Beneficiary Branch', bank.branch]].filter(([, v]) => v).map(([k, v]) => `${k} : ${v}`)
    : [];
  const bankH = bankLines.length ? 14 + bankLines.length * 10 + 6 : 0;
  const upiH = upi ? 58 : 0;
  const rightH = meta.length * META_ROW + bankH + upiH;
  const blockH = Math.max(leftH, rightH);
  ensure(blockH);
  const by = y;
  let ly = by + P;
  for (const l of left) {
    ly += l.gap || 0;
    doc.font(F.b).fontSize(7.5).text(l.text, L + P, ly, { width: lw, underline: !!l.underline });
    ly = doc.y + 2;
  }
  vline(RX, by, by + blockH);
  const half = RW * 0.42;
  meta.forEach(([k, v], i) => {
    const my = by + i * META_ROW;
    doc.font(F.b).fontSize(7.5).text(k, RX + P, my + META_ROW / 2 - 4, { width: half - 2 * P, align: 'center' });
    doc.font(F.r).fontSize(8).text(v, RX + half + P, my + META_ROW / 2 - 4, { width: RW - half - 2 * P, align: 'center' });
    vline(RX + half, my, my + META_ROW);
    hline(my + META_ROW, RX, R);
  });
  let ry = by + meta.length * META_ROW;
  if (bankLines.length) {
    doc.font(F.b).fontSize(7.5).text('Bank Details', RX + P, ry + 3, { width: RW - 2 * P, align: 'center' });
    ry += 14;
    hline(ry, RX, R);
    ry += 3;
    for (const b of bankLines) { doc.font(F.b).fontSize(7.5).text(b, RX + P, ry, { width: RW - 2 * P, align: 'center', height: 9, ellipsis: true }); ry += 10; }
    ry += 3;
  }
  if (upi) {
    img(doc, upi.png, RX + RW / 2 - 80, ry + 3, { fit: [50, 50] });
    doc.font(F.b).fontSize(7.5).text('Scan to pay with UPI', RX + RW / 2 - 24, ry + 16, { width: 150 });
    doc.font(F.r).fontSize(7.5).text(s.upiId, RX + RW / 2 - 24, doc.y + 1, { width: 150 });
  }
  y = by + blockH;
  hline(y);

  // items
  const disc = d.items.some((i) => i.discountPct);
  const cols = [
    { k: 'SNO', w: 0.07, a: 'center' }, { k: 'DESCRIPTION OF GOODS', w: disc ? 0.28 : 0.35, a: 'center' }, { k: 'HSN CODE\n/SAC CODE', w: 0.12, a: 'center' },
    { k: 'Quantity', w: 0.09, a: 'center' }, { k: 'UQC', w: 0.08, a: 'center' }, ...(disc ? [{ k: 'Disc %', w: 0.07, a: 'center' }] : []),
    { k: 'Unit price', w: 0.13, a: 'right' }, { k: 'Total', w: 0.16, a: 'right' },
  ];
  const xs = []; { let cx = L; for (const c of cols) { xs.push(cx); cx += c.w * W; } }
  const cw = (i) => cols[i].w * W - 2 * P;
  const cell = (i, txt, yy, o = {}) => doc.text(txt, xs[i] + P, yy, { width: cw(i), align: cols[i].a, ...o });
  const HEAD = 28;
  const head = () => {
    ensure(HEAD + 26);
    doc.font(F.b).fontSize(7.5);
    cols.forEach((c, i) => cell(i, c.k, y + (c.k.includes('\n') ? HEAD / 2 - 8 : HEAD / 2 - 4), { align: 'center' }));
    xs.slice(1).forEach((x) => vline(x, y, y + HEAD));
    y += HEAD;
    hline(y);
  };
  head();
  const lastCol = cols.length - 1;
  d.items.forEach((it, n) => {
    const desc = (it.description || '').trim();
    const nameH = doc.font(F.b).fontSize(7.5).heightOfString(it.name, { width: cw(1) });
    const descH = desc ? doc.font(F.i).fontSize(7).heightOfString(desc, { width: cw(1) }) + 1 : 0;
    const h = Math.max(26, nameH + descH + 10);
    if (y + h > BOT) { newPage(); head(); }
    const mid = y + h / 2 - 4;
    doc.font(F.r).fontSize(7.5);
    cell(0, String(n + 1), mid);
    doc.font(F.b).fontSize(7.5);
    cell(1, it.name, y + (h - nameH - descH) / 2);
    if (desc) { doc.font(F.i).fontSize(7); cell(1, desc, y + (h - nameH - descH) / 2 + nameH + 1); }
    doc.font(F.b).fontSize(7.5);
    cell(2, it.hsn || '', mid);
    cell(3, qtyText(it.qty), mid);
    cell(4, (it.unit || '').toUpperCase(), mid);
    if (disc) cell(5, it.discountPct ? `${it.discountPct}%` : '', mid);
    doc.font(F.r).fontSize(7.5);
    cell(lastCol - 1, num(it.unitPrice), mid);
    cell(lastCol, num(it.taxable ?? it.total), mid);
    xs.slice(1).forEach((x) => vline(x, y, y + h));
    y += h;
    hline(y);
  });

  // taxable, tax by rate, total
  const rows = [
    ['TAXABLE', t.taxable - (charges?.amount || 0)],
    ...(charges ? [[(charges.label || 'Other charges').toUpperCase(), charges.amount]] : []),
    ...(bos ? [] : taxByRate(d).map((r) => [`TAX ${r.rate} %`, r.tax])),
    ...(d.extraDiscount ? [['DISCOUNT', -d.extraDiscount]] : []),
    ...(t.roundOff ? [['ROUND OFF', t.roundOff]] : []),
    ['Total Amount', t.grandTotal],
  ];
  const TR = 11;
  ensure(rows.length * TR + 4);
  const lx = xs[lastCol - 1], vx = xs[lastCol];
  for (const [k, v] of rows) {
    doc.font(F.b).fontSize(7.5).text(k, lx, y + 2, { width: vx - lx - P, align: 'right' });
    doc.text(signed(v), vx + P, y + 2, { width: cw(lastCol), align: 'right' });
    vline(vx, y, y + TR);
    hline(y + TR, lx, R);
    y += TR;
  }
  hline(y);

  band(`TOTAL : ${amountWords(t.grandTotal)} only`, { align: 'left' });
  for (const term of String(d.terms || '').split('\n').map((x) => x.trim()).filter(Boolean)) band(term, { align: 'left' });
  if (d.notes) band(`Note : ${d.notes}`, { font: F.r, align: 'left' });
  const pan = panOf(org.gstin);
  if (pan) band(`Company's PAN No: ${pan}`, { align: 'left' });
  const decl = declarationOf(type);
  const dh = doc.font(F.r).fontSize(7).heightOfString(decl, { width: W - 2 * P }) + 16;
  ensure(dh);
  doc.font(F.b).fontSize(7.5).text('Declaration', L + P, y + 3, { underline: true });
  doc.font(F.r).fontSize(7).text(decl, L + P, y + 13, { width: W - 2 * P });
  y += dh;
  hline(y);

  // signatory
  const SIGN = sign || seal ? 64 : 40;
  ensure(SIGN + (jurisdiction ? 14 : 0));
  doc.font(F.b).fontSize(7.5).text(`for ${org.name}`, L + P, y + 4, { width: W - 2 * P, align: 'right' });
  img(doc, seal, R - 190, y + 14, { fit: [40, 40] });
  img(doc, sign, R - P - 120, y + 16, { fit: [120, 32], align: 'right' });
  doc.font(F.r).fontSize(7).fillColor('#555').text(`${s.signName ? `${s.signName} · ` : ''}Authorised Signatory`, L + P, y + SIGN - 11, { width: W - 2 * P, align: 'right' });
  doc.fillColor('#000');
  y += SIGN;
  hline(y);
  if (jurisdiction) band(`SUBJECT TO ${jurisdiction.toUpperCase()} JURISDICTION`);
  doc.rect(L, segTop, W, y - segTop).stroke();
  return collect(doc);
}

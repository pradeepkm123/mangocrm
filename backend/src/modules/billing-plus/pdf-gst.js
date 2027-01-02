import PDFDocument from 'pdfkit';
import { priceSheetWords } from './words.js';
import { printable, wrapLines } from './pdf-text.js';
import { F, num, signed, qtyText, oneLine, slashDate, panOf, taxByRate, declarationOf, collect, img, billedAddress } from './pdf-format.js';
import { taxInvoice } from './pdf-tax-invoice.js';

// The helpers both layouts share live in pdf-format.js; these are the ones other modules and tests read from here.
export { dmy, slashDate, stateCode, panOf, taxSummary, taxByRate } from './pdf-format.js';

/**
 * The "GST format" print design, in the boxed style of Indian accounting software:
 * - invoices, delivery challans and credit notes: a tax invoice (pdf-tax-invoice.js: company, consignee and buyer on the
 *   left, invoice details in a grid on the right, items, tax lines, an HSN/SAC tax summary, PAN,
 *   declaration and the signatory box); long documents continue on the next page;
 * - quotations and proformas: a price sheet (company name across the top, bill-to and ship-to with the
 *   number, date and bank details beside them, items, taxable / tax / total, amount in words, terms).
 * Everything printed comes from the document, the company's settings and its billing settings;
 * a box with nothing to show stays empty.
 */
export function gstLayout(data) {
  return ['quotation', 'proforma'].includes(data.type) ? priceSheet(data) : taxInvoice(data);
}

// ---------------------------------------------------------------------------------------------
// Price sheet (quotations, proforma invoices)
// ---------------------------------------------------------------------------------------------
/**
 * The company's own proforma on paper. A thick frame round everything; the company name, registered office, GST number and the title
 * in rows; the bill-to and ship-to rows on the left with the number, date and bank details beside them; the items in tall rows
 * with centred text and the amounts on the right; the taxable value, tax and total under the last columns; the amount in words, the
 * terms, the PAN, the declaration, the signatory and the jurisdiction in rows. Regular type in one size (the company name larger),
 * the three headings underlined, thin rules between rows. Every size is in points on a frame 539 pt wide and was measured from the
 * company's own sheet; the browser view (PrintGst.tsx PriceSheet) uses the same numbers on a frame of any width.
 * A row is as tall as its text needs (nothing is cut); a long sheet continues on the next page inside the same frame with the
 * table's header repeated.
 */
function priceSheet({ d, type, org, party, s, logo, sign, seal, upi, bos, bank, jurisdiction }) {
  const isPI = type === 'proforma';
  const title = isPI ? 'PROFORMA INVOICE' : 'QUOTATION';
  const short = isPI ? 'PI' : 'QUOTATION';
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `${title} ${d.number}`, Author: org.name } });
  const L = 28, W = doc.page.width - 56, R = L + W;
  const TOP = 28, BOT = doc.page.height - 28;
  const P = 1.3; // the room between a rule and the text beside it
  const SIZE = 7, LH = 9, NAME = 13; // type sizes and the line height of the body text
  const DESC = 6.5, DESC_LH = 8; // the italic description under an item's name
  const ROW = { name: 24.7, regOff: 8.8, gst: 14.6, title: 14.7, line: 12.7, billHead: 8.7, shipHead: 10.6, shipName: 9.4, meta: 36, bankHead: 12.5, head: 38, item: 28.3, total: 8.6, words: 7.9, terms: 17.2, pan: 17.6, declHead: 13.2, decl: 23.9, sign: 7.9, signatory: 8.4, court: 8.8 };
  const pc = (n) => (W * n) / 100; // n percent of the frame width
  const t = d.totals;
  const charges = d.otherCharges?.amount ? d.otherCharges : null;
  const RULE = { heavy: [0.6, '#000000'], thin: [0.45, '#808080'], hair: [0.4, '#b4b4b4'] };
  const hline = (yy, x1 = L, x2 = R, kind = 'thin') => doc.lineWidth(RULE[kind][0]).strokeColor(RULE[kind][1]).moveTo(x1, yy).lineTo(x2, yy).stroke();
  const vline = (x, y1, y2, kind = 'thin') => doc.lineWidth(RULE[kind][0]).strokeColor(RULE[kind][1]).moveTo(x, y1).lineTo(x, y2).stroke();
  doc.fillColor('#000');

  // ----- text: wrapped to its box, centred in its row, in the one regular weight -----
  const fit = (text, w, font = F.r, size = SIZE) => wrapLines(doc, printable(text), w, font, size);
  const ink = (n, size = SIZE, lh = LH) => (n - 1) * lh + size * 0.72; // the height of n lines from the top of the capitals to the last baseline
  const rowH = (minH, n, { size = SIZE, lh = LH, pad = 1.5 } = {}) => Math.max(minH, ink(n, size, lh) + 2 * pad);
  /** Draws lines of text in the box (x, top, w, h): the block is centred in the box, each line aligned by `align`. */
  const put = (lines, x, top, w, h, { font = F.r, size = SIZE, lh = LH, align = 'left', underline = false } = {}) => {
    const y0 = top + (h - ink(lines.length, size, lh)) / 2;
    doc.font(font).fontSize(size).fillColor('#000');
    lines.forEach((ln, i) => { if (ln) doc.text(ln, x, y0 + i * lh, { width: w, align, lineBreak: false, underline }); });
  };

  // ----- pages: one frame round everything; a long sheet goes on to the next page inside a new frame -----
  let segTop = TOP, y = TOP;
  const closeFrame = () => doc.lineWidth(1.2).strokeColor('#000').rect(L, segTop, W, y - segTop).stroke();
  const newPage = () => {
    closeFrame();
    doc.addPage({ size: 'A4', margin: 0 });
    segTop = TOP; y = TOP;
  };
  const ensure = (h) => { if (y + h > BOT) newPage(); };
  /**
   * A full-width row of text with a rule under it (`rule` null: none). A row is kept whole on one page; a text of more than a few
   * lines (a long declaration or note) goes on to the next page line by line, so it is never cut.
   */
  const band = (text, { minH = 0, align = 'left', font = F.r, size = SIZE, lh = LH, rule = 'thin', underline = false, pad = 1.5, x = L + P, w = W - 2 * P, reserve = 0 } = {}) => {
    const lines = fit(text, w, font, size);
    if (lines.length <= 4) {
      const h = rowH(minH, lines.length, { size, lh, pad });
      ensure(h);
      put(lines, x, y, w, h, { font, size, lh, align, underline });
      y += h;
      if (rule) hline(y, L, R, rule);
      return;
    }
    for (let i = 0; i < lines.length;) {
      let room = Math.max(1, Math.floor((BOT - y - 2 * pad - size * 0.72) / lh) + 1); // the lines that still fit on this page
      const left = lines.length - i;
      if (reserve && left > room) room = Math.min(room, left - 2); // never leave one line on its own for the next page
      else if (reserve) {
        // it would all fit, but not with what comes under it (`reserve` points: the signature): at least the last two lines go over with it
        const roomWith = Math.floor((BOT - y - reserve - 2 * pad - size * 0.72) / lh) + 1;
        if (left > roomWith) room = Math.min(roomWith, left - 2);
      }
      if (room < 1) { if (y > TOP) { newPage(); continue; } room = 1; }
      const chunk = lines.slice(i, i + room);
      const h = rowH(0, chunk.length, { size, lh, pad });
      put(chunk, x, y, w, h, { font, size, lh, align, underline });
      y += h;
      i += chunk.length;
      if (i < lines.length) newPage();
      else if (rule) hline(y, L, R, rule);
    }
  };

  // ----- company name (with the logo), registered office, GST number, title -----
  const nameW = W - 2 * (logo ? 60 : 8);
  const nameLines = fit(String(org.name || '').toUpperCase(), nameW, F.r, NAME);
  const topH = rowH(ROW.name, nameLines.length, { size: NAME, lh: 15.6, pad: 5.5 });
  const nameRow = Math.max(topH, logo ? 46 : 0);
  ensure(nameRow);
  img(doc, logo, L + 6, y + (nameRow - 40) / 2, { fit: [40, 40], align: 'center', valign: 'center' });
  put(nameLines, L + (W - nameW) / 2, y, nameW, nameRow, { size: NAME, lh: 15.6, align: 'center' });
  y += nameRow;
  hline(y, L, R, 'heavy');
  if (org.address) band(`Reg Off: ${oneLine(org.address)}`, { minH: ROW.regOff, align: 'center', rule: 'hair', pad: 0.6 });
  if (org.gstin) band(`GST NO- ${org.gstin}`, { minH: ROW.gst, align: 'center', rule: 'heavy' });
  band(title, { minH: ROW.title, align: 'center', rule: 'heavy' });

  // ----- bill to and ship to (left), number, date and bank details (right) -----
  const LW = pc(45.34), RX = L + LW, RW = W - LW;
  const lw = LW - 2 * P;
  const addressRows = billedAddress(party);
  const left = [
    { text: 'Bill To Address:', underline: true, minH: ROW.billHead, rule: 'hair' },
    { text: party?.name || '', minH: ROW.line },
    party?.company && party.company !== party.name && { text: party.company, minH: ROW.line },
    ...addressRows.map((text) => ({ text, minH: ROW.line })),
    party?.phone && { text: `MOB : ${party.phone}`, minH: ROW.line },
    party?.gstin && { text: `GSTIN : ${party.gstin}`, minH: ROW.line },
    { text: 'Ship To Address/ Delivery Address:', underline: true, minH: ROW.shipHead, head: true },
    { text: party?.name || '', minH: ROW.shipName },
  ].filter(Boolean).map((r, i, all) => {
    const lines = fit(r.text, lw);
    return { ...r, lines, h: rowH(r.minH, lines.length), rule: r.rule || (all[i + 1]?.head ? 'thin' : 'hair') };
  });
  const leftFixed = left.reduce((h, r) => h + r.h, 0);
  const shipText = [oneLine(party?.shippingAddress || billedAddress(party).join('\n')), party?.phone && `MOB : ${party.phone}`, party?.gstin && `GSTIN : ${party.gstin}`].filter(Boolean).join('  ');
  const shipLines = fit(shipText, lw);
  const leftNatural = leftFixed + rowH(0, shipLines.length, { pad: 3 });

  const meta = [[`${short} NUMBER`, d.number], [`${short} DATE`, slashDate(d.date)], ...(d.validUntil ? [['VALID UNTIL', slashDate(d.validUntil)]] : [])];
  const labW = pc(62.7 - 45.34), valW = RW - labW;
  const metaRows = meta.map(([k, v]) => {
    const kl = fit(k, labW - 2 * P), vl = fit(String(v ?? ''), valW - 2 * P);
    return { kl, vl, h: rowH(meta.length > 2 ? 28 : ROW.meta, Math.max(kl.length, vl.length), { pad: 3 }) };
  });
  const bankLines = bank && (bank.accountNo || bank.bankName)
    ? [['Beneficiary bank Account No', bank.accountNo], ['Beneficiary bank Name', bank.bankName], ['Beneficiary Name', bank.holder], ['Beneficiary Bank IFSC code', bank.ifsc], ['Beneficiary Branch', bank.branch]].filter(([, v]) => v).map(([k, v]) => `${k} : ${v}`)
    : [];
  const bankWrapped = bankLines.flatMap((l) => fit(l, RW - 2 * P));
  const BANK_LH = 9.7;
  const bankNatural = bankLines.length ? ROW.bankHead + rowH(0, bankWrapped.length, { lh: BANK_LH, pad: 14.1 }) : 0;
  const UPI_H = upi ? 58 : 0;
  const rightNatural = metaRows.reduce((h, r) => h + r.h, 0) + bankNatural + UPI_H;
  const blockH = Math.max(leftNatural, rightNatural);
  ensure(blockH);
  const by = y;
  let ly = by;
  for (const r of left) {
    put(r.lines, L + P, ly, lw, r.h, { underline: r.underline });
    ly += r.h;
    hline(ly, L, RX, r.rule);
  }
  put(shipLines, L + P, ly, lw, by + blockH - ly); // the ship-to address takes what is left of the block
  vline(RX, by, by + blockH, 'heavy');
  let ry = by;
  for (const r of metaRows) {
    put(r.kl, RX + P, ry, labW - 2 * P, r.h, { align: 'center' });
    put(r.vl, RX + labW + P, ry, valW - 2 * P, r.h, { align: 'center' });
    vline(RX + labW, ry, ry + r.h, 'heavy');
    ry += r.h;
    hline(ry, RX, R, 'thin');
  }
  if (bankLines.length) {
    put(['Bank Details'], RX + P, ry, RW - 2 * P, ROW.bankHead, { align: 'center' });
    ry += ROW.bankHead;
    hline(ry, RX, R, 'thin');
    const cellH = by + blockH - UPI_H - ry;
    put(bankWrapped, RX + P, ry, RW - 2 * P, cellH, { align: 'center', lh: BANK_LH });
    ry += cellH;
  }
  if (upi) {
    if (bankLines.length) hline(ry, RX, R, 'thin');
    img(doc, upi.png, RX + RW / 2 - 80, ry + 4, { fit: [50, 50] });
    put(['Scan to pay with UPI', s.upiId], RX + RW / 2 - 24, ry, RW / 2 + 24 - P, UPI_H, { lh: 10 });
  }
  y = by + blockH;
  hline(y, L, R, 'heavy');

  // ----- items -----
  const disc = d.items.some((i) => i.discountPct);
  const cols = [
    { k: 'SNO', w: 7.46 }, { k: 'DESCRIPTION OF GOODS', w: disc ? 30.88 : 37.88 }, { k: 'HSN CODE\n/SAC CODE', w: 8.13 }, { k: 'Quantity', w: 9.23 }, { k: 'UQC', w: 7.5 },
    ...(disc ? [{ k: 'Disc %', w: 7 }] : []),
    { k: 'Unit price', w: 12.88, a: 'right', pr: 2.4 }, { k: 'Total', w: 16.92, a: 'right', pr: 3 },
  ];
  const xs = []; { let cx = L; for (const c of cols) { xs.push(cx); cx += pc(c.w); } }
  const cw = (i) => pc(cols[i].w) - P - (cols[i].pr ?? P);
  const cx = (i) => xs[i] + P;
  const lastCol = cols.length - 1;
  // the totals (taxable value, each tax rate, discount, round-off, total) sit under the last columns; the last item goes over to the next
  // page with them when they would not fit under it, so they never open a page without an item above them
  const rows = [
    [bos ? 'SUB TOTAL' : 'TAXABLE', t.taxable - (charges?.amount || 0)], // nothing is taxable on a bill of supply (Classic and Modern say "Sub total" too)
    ...(charges ? [[(charges.label || 'Other charges').toUpperCase(), charges.amount]] : []),
    ...(bos ? [] : taxByRate(d).map((r) => [`TAX ${r.rate} %`, r.tax])),
    ...(d.extraDiscount ? [['DISCOUNT', -d.extraDiscount]] : []),
    ...(t.roundOff ? [['ROUND OFF', t.roundOff]] : []),
    ['Total Amount', t.grandTotal],
  ];
  const labX = xs[lastCol - 2], vx = xs[lastCol];
  const totalsH = rows.reduce((h, [k]) => h + rowH(ROW.total, fit(k, vx - labX - 2 * P).length), 2);
  const head = () => {
    ensure(ROW.head + ROW.item);
    cols.forEach((c, i) => put(fit(c.k, cw(i)), cx(i), y, cw(i), ROW.head, { align: 'center' }));
    xs.slice(1).forEach((x) => vline(x, y, y + ROW.head));
    y += ROW.head;
    hline(y);
  };
  head();
  d.items.forEach((it, n) => {
    const desc = (it.description || '').trim();
    const nameLines = fit(it.name, cw(1));
    const descLines = desc ? fit(desc, cw(1), F.i, DESC) : [];
    const cells = [String(n + 1), null, it.hsn || '', qtyText(it.qty), (it.unit || '').toUpperCase(), ...(disc ? [it.discountPct ? `${it.discountPct}%` : ''] : []), num(it.unitPrice), num(it.taxable ?? it.total)]
      .map((v, i) => (v === null ? null : fit(v, cw(i))));
    const nameH = nameLines.length * LH, descH = descLines.length * DESC_LH;
    const h = Math.max(ROW.item, nameH + descH + 8, ...cells.map((c) => (c ? ink(c.length) + 8 : 0)));
    if (h > BOT - TOP - ROW.head - 4) {
      // taller than a page (a description of some ninety lines): drawn in parts, its description going on from page to page,
      // the other cells with the first part
      const cellsH = Math.max(ROW.item, ...cells.map((c) => (c ? ink(c.length) + 8 : 0)));
      let rest = descLines;
      for (let first = true; first || rest.length; first = false) {
        if (!first || y + nameH + 3 * DESC_LH + 8 > BOT) { newPage(); head(); }
        const above = first ? nameH : 0, top = y + 4;
        const part = rest.slice(0, Math.max(1, Math.floor((BOT - top - 4 - above) / DESC_LH)));
        rest = rest.slice(part.length);
        const partH = Math.max(above + part.length * DESC_LH + 8, first ? cellsH : 0);
        if (first) put(nameLines, cx(1), top, cw(1), nameH, { align: 'center' });
        put(part, cx(1), top + above, cw(1), part.length * DESC_LH, { font: F.i, size: DESC, lh: DESC_LH, align: 'center' });
        if (first) cells.forEach((lines, i) => { if (lines) put(lines, cx(i), y, cw(i), cellsH, { align: cols[i].a || 'center' }); });
        xs.slice(1).forEach((x) => vline(x, y, y + partH));
        y += partH;
        hline(y);
      }
      return;
    }
    if (y + h + (n === d.items.length - 1 ? totalsH : 0) > BOT) { newPage(); head(); }
    const top = y + (h - nameH - descH) / 2;
    put(nameLines, cx(1), top, cw(1), nameH, { align: 'center' });
    if (descLines.length) put(descLines, cx(1), top + nameH, cw(1), descH, { font: F.i, size: DESC, lh: DESC_LH, align: 'center' });
    cells.forEach((lines, i) => { if (lines) put(lines, cx(i), y, cw(i), h, { align: cols[i].a || 'center' }); });
    xs.slice(1).forEach((x) => vline(x, y, y + h));
    y += h;
    hline(y);
  });

  // ----- taxable, tax by rate, total: in the last two columns, ruled across the sheet -----
  ensure(totalsH);
  for (const [k, v] of rows) {
    const kl = fit(k, vx - labX - 2 * P);
    const h = rowH(ROW.total, kl.length);
    put(kl, labX, y, vx - labX - P, h, { align: 'right' });
    put(fit(signed(v), cw(lastCol)), cx(lastCol), y, cw(lastCol), h, { align: 'right' });
    vline(vx, y, y + h);
    y += h;
    hline(y);
  }

  // ----- amount in words, terms, PAN, declaration -----
  band(`TOTAL : ${priceSheetWords(t.grandTotal)} only`, { minH: ROW.words });
  for (const term of String(d.terms || '').split('\n').map((x) => x.trim()).filter(Boolean)) band(term, { minH: ROW.terms, rule: 'heavy' });
  if (d.notes) band(`Note : ${d.notes}`, { minH: ROW.terms, rule: 'heavy' });
  const pan = String(org.pan || '').trim().toUpperCase() || panOf(org.gstin); // the PAN typed in Settings, else the one inside the GSTIN
  if (pan) band(`Company's PAN No: ${pan}`, { minH: ROW.pan, rule: 'heavy' });
  const declText = (s.declaration || '').trim() || declarationOf(type);
  const declLines = fit(declText, W - 2 * P);

  // ----- signatory: "for <company>", the seal and signature when there are some, "Authorised Signatory" -----
  const IMG_H = sign || seal ? 42 : 0;
  const sigLines = fit(`${s.signName ? `${s.signName} · ` : ''}Authorised Signatory`, W - 2 * P);
  const forLines = fit(`for ${org.name}`, W - 2 * P);
  const forH = rowH(ROW.sign, forLines.length);
  const signH = forH + IMG_H + rowH(ROW.signatory, sigLines.length) + (jurisdiction ? ROW.court : 0);
  // the heading, a short declaration and the signature stay together on a page; a long declaration starts with at least three lines
  ensure(rowH(ROW.declHead, 1) + (declLines.length <= 4 ? rowH(ROW.decl, declLines.length) + signH : rowH(0, 3)));
  band('Declaration', { minH: ROW.declHead, underline: true });
  band(declText, { minH: ROW.decl, rule: 'heavy', reserve: signH });
  ensure(signH);
  put(forLines, L + P, y, W - 2 * P, forH, { align: 'right' });
  y += forH;
  hline(y, L, R, 'hair');
  if (IMG_H) {
    img(doc, seal, R - 192, y + 1, { fit: [40, 40] });
    img(doc, sign, R - P - 124, y + 5, { fit: [120, 32], align: 'right' });
    y += IMG_H;
  }
  const sigH = rowH(ROW.signatory, sigLines.length);
  put(sigLines, L + P, y, W - 2 * P, sigH, { align: 'right' });
  y += sigH;
  if (jurisdiction) {
    hline(y, L, R, 'heavy');
    band(`SUBJECT TO ${jurisdiction.toUpperCase()} JURISDICTION`, { minH: ROW.court, align: 'center', rule: null });
  }
  closeFrame();
  return collect(doc);
}

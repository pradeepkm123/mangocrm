import PDFDocument from 'pdfkit';
import { F, printable, wrapLines, fit, textAt, hline, vline, drawRupee, drawPicture, inr, collect } from './pdf-kit.js';

/**
 * The supplier-format tax invoice (a boxed A4 page: GSTIN and copy name on top, the seller's block, the invoice boxes, "Billed to" and
 * "Shipped to", an IRN row when there is one, the item table with a BOX column, the tax rows, the Grand Total row, the HSN summary, the
 * amount in words, a bank line and three boxes at the foot: terms, e-invoice QR, receiver's signature and "For <seller>").
 *
 * It draws one InvoiceSheet (design B.2) and calculates nothing: every number and every string on the paper is in the sheet.
 *
 *   supplierPdf(sheet, images, opts?) -> Promise<Buffer>
 *     images = { logo, qr, sign, seal }: PNG or JPEG bytes (or missing); a picture that cannot be read is left out, never fails the PDF.
 *     opts   = { size, margin: { left, right, top, bottom } } is for measuring against the reference picture (Letter with its own
 *              margins); the product always uses the default (A4, 28 pt all round).
 *
 * How the layout was fixed: the reference picture's page is 557.5 pt wide inside its frame. Every size below is in those "reference
 * points" (REF) and is multiplied by S = frame width / 557.5, so the same numbers serve A4. Bands that are boxes of fixed height in the
 * picture keep that height (they grow only when their text needs more room); the items are never stretched: what is left under the
 * last block stays blank above the bank line, which is pinned to the foot of every page together with the three boxes.
 *
 * Paging: the header (up to the table head) and the foot repeat on every page; "Page No. N" stands above the frame from page 2,
 * "Contd. on Page N" below a page that has a next page; an item never splits inside a text line (a long description continues on the
 * next page between lines); the HSN summary flows row by row with its head once; its Total row and the amount in words come after its
 * last row, and the last HSN row always goes with them (they are never alone on a page).
 *
 * A tax row's `label` is the whole printed text ("Add : IGST @ 18.00 %", "Less : Discount", "Add : Freight"). It is printed character for
 * character, only set in the picture's columns (Add | : | name | @ | rate | %); a label of another shape is printed whole. `op` 'less'
 * puts "(-)" before the amount. The renderer adds no word of its own.
 */

// ---------------------------------------------------------------------------------------------------------------------------------
// The measured layout, in reference points (the frame of the picture is REF_W wide) and fractions of the frame width (f)
// ---------------------------------------------------------------------------------------------------------------------------------

export const REF_W = 557.5;

/** Everything below is measured from the reference picture (see design D.1); sizes in REF points, `f` = fractions of the frame width. */
const REF = {
  company: { min: 113.3, gstinBase: 14.6, copyBase: 14.6, itcBase: 24.6, titleBase: 39.6, itcCentre: 0.496, titleCentre: 0.4948, underlineGap: 1.2, nameBase: 58.3, nameSize: 19.4, addrGap: 11.3, addrPitch: 11.9, idGap: 11.6, telGap: 10.0, bottomPad: 10.0, addrSize: 9.5, telSize: 9.0, logo: { x: 6, y: 42, w: 68, h: 48 } },
  meta: { h: 71.3, first: 15.9, pitch: 11.9, size: 9.5, left: { l: 0.009, c: 0.1645, v: 0.182 }, right: { l: 0.5007, c: 0.6565, v: 0.676 }, split: 0.4944, timeX: 0.298, grDateX: 0.337 },
  party: { min: 95.0, head: 15.8, pitch: 11.95, bottomPad: 7.5, headSize: 10.3, size: 9.5, wrapW: 0.47, left: { l: 0.009, c: 0.1645, v: 0.182, colon: 0.107 }, right: { l: 0.5007, c: 0.6565, v: 0.676, colon: 0.61 } },
  irn: { h: 23.7, base: 14.2, labelSize: 8.4, valueSize: 8.0 },
  order: { h: 36.5, base: 16.3, pitch: 11.9 },
  head: { h: 34.4, base1: 15.2, base2: 26.9, size: 10.2, ruleShift: -0.4 },
  // the item table: widths as fractions of the frame width (S.N., Description, HSN/SAC, BOX, Qty., Unit, [Disc.], Price, Amount)
  cols: { sn: 0.0534, desc: 0.3169, hsn: 0.1129, box: 0.1226, qty: 0.0815, unit: 0.0616, disc: 0.055, price: 0.1226, amt: 0.1285 },
  items: { pad: 4.3, pitch: 11.9, end: 7.9, size: 9.5, descPitch: 10, descBase: 9, descSize: 8, descIndent: 12 },
  tax: { first: 16.2, pitch: 11.9, end: 7.9, size: 9.5 },
  gt: { h: 22.9, base: 15.8, size: 10.7, amountSize: 11.3 },
  hsn: { head: 14.6, row: 11.2, clear: 9.6, cont: 14.0, headSize: 8.3, rowSize: 7.7, ruleBelowHead: 2.1, totalRule: 2.5, totalBase: 9.5, totalEnd: 1.5, words: 25, wordsAlone: 16.5, wordsSize: 10.4, freshPad: 4.3 },
  bank: { h: 23.8, base: 15.9, size: 9.5, labelSize: 10.3, valueX: 0.152, pitch: 11.9 },
  foot: { h: 129.3, maxH: 215, title: 12.9, titleSize: 7.3, termsFirst: 13, termsPitch: 11.9, termsSize: 8.1, termsMinSize: 6.2, termsWrap: 0.25, termsLeft: 0.0082, boxes: [0, 0.3143, 0.5378, 1], qrTop: 22.3, qr: 95.5, signRule: 34.1, forFromBottom: 43.9, authFromBottom: 6.8, forSize: 10.7, authSize: 10.4 },
  page: { noSize: 7.8, noBase: 5, contdBase: 17, contdInset: 16 },
  rule: { thin: 0.45, heavy: 0.85 },
};

const A4 = { w: 595.28, h: 841.89 };
const DEFAULT_MARGIN = 28;
/** the room (REF pt) the items, tax rows and Grand Total keep between the table head and the foot when long terms grow the foot */
const TERMS_MIN_BODY = 150;

/** The frame (its box on the page) and every number of the layout for it, in points on the page. */
export function layoutFor({ pageW = A4.w, pageH = A4.h, left = DEFAULT_MARGIN, right = DEFAULT_MARGIN, top = DEFAULT_MARGIN, bottom = DEFAULT_MARGIN } = {}) {
  const w = pageW - left - right;
  const S = w / REF_W;
  const pt = (v) => v * S;
  const frame = { x: left, y: top, w, h: pageH - top - bottom };
  // band heights and offsets as drawn on the page
  const bands = {
    company: pt(REF.company.min), meta: pt(REF.meta.h), party: pt(REF.party.min), irn: pt(REF.irn.h), order: pt(REF.order.h), head: pt(REF.head.h), bank: pt(REF.bank.h), foot: pt(REF.foot.h),
  };
  const pitch = pt(REF.items.pitch);
  const colWidths = (box, disc) => {
    const c = REF.cols;
    const out = [['sn', c.sn], ['desc', c.desc + (box ? 0 : c.box) - (disc ? c.disc : 0)], ['hsn', c.hsn]];
    if (box) out.push(['box', c.box]);
    out.push(['qty', c.qty], ['unit', c.unit]);
    if (disc) out.push(['disc', c.disc]);
    out.push(['price', c.price], ['amt', c.amt]);
    let x = 0;
    const edges = {};
    const list = [0];
    for (const [k, v] of out) { edges[k] = { x0: x, x1: x + v }; x += v; list.push(x); }
    return { edges, list };
  };
  return {
    refW: REF_W, S, page: { w: pageW, h: pageH }, frame, ref: REF, bands, pitch,
    /** x on the page of a fraction of the frame width */
    X: (f) => left + f * w,
    pt,
    /** the item table's column edges, as fractions of the frame width (keys sn, desc, hsn, box, qty, unit, disc, price, amt) */
    columns: colWidths,
    /** the printed height of the header (company block .. table head) for a sheet with every optional band, and the foot, on the page */
    weights: { thin: pt(REF.rule.thin), heavy: pt(REF.rule.heavy) },
  };
}

/** The layout of the default paper (A4, 28 pt margins): tests assert the PDF against these numbers. */
export const SUPPLIER_LAYOUT = layoutFor();

// ---------------------------------------------------------------------------------------------------------------------------------
// text helpers on numbers
// ---------------------------------------------------------------------------------------------------------------------------------

/** 8.00, 1,250.50, 2.125 (two decimals, a third only when the quantity has one). */
export function qtyText(q) {
  const v = Math.round(Number(q || 0) * 1000);
  if (v % 10 === 0) return inr(v / 10);
  const whole = Math.trunc(v / 1000);
  return `${inr(whole * 100).slice(0, -3)}.${String(Math.abs(v) % 1000).padStart(3, '0')}`;
}
const rateText = (r) => `${Number(r || 0)}%`;
/** "Add : IGST @ 18.00 %" -> prefix, name, rate text (the rate part is optional); a charge is "Add : Freight" */
const TAX_LABEL = /^\s*(Add|Less)\s*:\s*(.*?)(?:\s+@\s*([0-9.]+)\s*%)?\s*$/;
const twoDec = (v) => Number(v || 0).toFixed(2);

const canOpen = (doc, buf) => { try { return !!(buf && doc.openImage(buf).width > 0); } catch { return false; } };

// ---------------------------------------------------------------------------------------------------------------------------------
// the renderer
// ---------------------------------------------------------------------------------------------------------------------------------

export async function supplierPdf(sheet, images = {}, opts = {}) {
  const size = opts.size || 'A4';
  const m = { left: DEFAULT_MARGIN, right: DEFAULT_MARGIN, top: DEFAULT_MARGIN, bottom: DEFAULT_MARGIN, ...(opts.margin || {}) };
  const doc = new PDFDocument({ size, margin: 0, info: { Title: printable(`${sheet.title || 'Tax Invoice'} ${sheet.meta?.number || ''}`.trim()), Author: printable(sheet.seller?.name || '') } });
  const L = layoutFor({ pageW: doc.page.width, pageH: doc.page.height, ...m });
  const { frame, pt } = L;
  const Fl = frame.x;
  const Ft = frame.y;
  const Fr = frame.x + frame.w;
  const Fb = frame.y + frame.h;
  const W = frame.w;
  const X = (f) => Fl + f * W;
  const { thin, heavy } = L.weights;
  doc.lineWidth(thin).strokeColor('#000').fillColor('#000');

  const hl = (y, x1 = Fl, x2 = Fr, w = thin) => hline(doc, y, x1, x2, w);
  const vl = (x, y1, y2, w = thin) => vline(doc, x, y1, y2, w);
  /** text by baseline, sizes in REF points */
  const put = (s, x, base, { font = 'r', sz = 9.5, align = 'left', width = 0, underline = false } = {}) => textAt(doc, s, x, base, { font: F[font], size: pt(sz), align, width, underline });
  const wrapRef = (s, widthPts, font = 'r', sz = 9.5) => wrapLines(doc, s, widthPts, F[font], pt(sz));
  const widthRef = (s, font, sz) => doc.font(F[font]).fontSize(pt(sz)).widthOfString(printable(s));
  /** the largest size (REF pt), at most `sz` and not below `minFrac` of it, at which the text fits `widthPts`; the text clipped when even that is too wide */
  const fitRef = (s, font, sz, widthPts, minFrac = 0.7) => {
    let z = sz;
    const min = sz * minFrac;
    while (z > min && widthRef(s, font, z) > widthPts) z = Math.max(min, Math.round((z - 0.2) * 100) / 100);
    return { s: widthRef(s, font, z) > widthPts ? fit(doc, s, widthPts, F[font], pt(z)) : printable(s), sz: z };
  };
  /** the lines of `s` in `widthPts`, at the largest of `sizes` (REF pt) that gives at most `maxLines`; clipped with "..." on the last line when none does */
  const wrapCapped = (s, widthPts, font, sizes, maxLines) => {
    let lines = [];
    let z = sizes[0];
    for (const sz of sizes) {
      z = sz;
      lines = wrapRef(s, widthPts, font, sz);
      if (lines.length <= maxLines) return { lines, sz: z };
    }
    const keep = lines.slice(0, maxLines - 1);
    keep.push(fit(doc, lines.slice(maxLines - 1).join(' '), widthPts, F[font], pt(z)));
    return { lines: keep, sz: z };
  };

  const seller = sheet.seller || {};
  const meta = sheet.meta || {};
  const totals = sheet.totals || {};
  const taxRows = sheet.taxRows || [];
  const lines = sheet.lines || [];
  const hsn = sheet.hsn && sheet.hsn.rows?.length ? sheet.hsn : null;
  const signatory = sheet.signatory || {};
  const logoOk = canOpen(doc, images.logo);
  const qrOk = canOpen(doc, images.qr) && !!sheet.einvoice;
  const signOk = canOpen(doc, images.sign);
  const sealOk = canOpen(doc, images.seal);
  const hasBox = sheet.columns ? !!sheet.columns.box : lines.some((l) => l.box);
  const hasDisc = sheet.columns ? !!sheet.columns.discount : lines.some((l) => l.discountPct);
  const colPos = L.columns(hasBox, hasDisc);
  const col = colPos.edges;

  // ---- the seller's block (it is as tall as its text needs, never less than the picture's) ----
  const C = REF.company;
  const nameW = (logoOk ? 0.68 : 0.94) * W;
  // the name: the largest size that needs at most two lines; a name too long even at the smallest size takes three, the third clipped
  let sellerName = { lines: [''], sz: C.nameSize };
  for (const sz of [19.4, 17, 15, 13, 11.5]) {
    sellerName = { lines: wrapRef(seller.name || '', nameW, 'b', sz), sz };
    if (sellerName.lines.length <= 2) break;
  }
  if (sellerName.lines.length > 3) sellerName.lines = [...sellerName.lines.slice(0, 2), fit(doc, sellerName.lines.slice(2).join(' '), nameW, F.b, pt(sellerName.sz))];
  const addrW = (logoOk ? 0.66 : 0.68) * W;
  const addr = wrapCapped((seller.addressLines || []).join('\n'), addrW, 'r', [9.5, 8.5, 7.5], 6);
  const idParts = [seller.cin && `CIN : ${seller.cin}`, seller.pan && `PAN : ${seller.pan}`, seller.udyam && `Udyam No.:${seller.udyam}`].filter(Boolean);
  const idLine = idParts.length ? fitRef(idParts.join(' ; '), 'r', 9.4, 0.96 * W) : null;
  const telParts = [seller.phones?.length && `Tel. : ${seller.phones.join(' , ')}`, seller.email && `email : ${seller.email}`].filter(Boolean);
  const telLine = telParts.length ? fitRef(telParts.join('   '), 'bi', 9.0, 0.96 * W) : null;
  const co = []; // the company block's rows: { s, font, sz, base }
  let base = C.nameBase;
  sellerName.lines.forEach((t, i) => { if (i) base += sellerName.sz * 1.16; co.push({ s: t, font: 'b', sz: sellerName.sz, base }); });
  if ((seller.addressLines || []).some((a) => String(a).trim())) {
    addr.lines.forEach((t, i) => { base += i ? C.addrPitch : C.addrGap; co.push({ s: t, font: 'r', sz: addr.sz, base }); });
  }
  if (idLine) { base += C.idGap; co.push({ s: idLine.s, font: 'r', sz: idLine.sz, base }); }
  if (telLine) { base += C.telGap; co.push({ s: telLine.s, font: 'bi', sz: telLine.sz, base }); }
  const companyH = Math.max(C.min, base + C.bottomPad);

  // ---- the meta grid ----
  const metaLeft = [[meta.numberLabel || 'Invoice No.', meta.number], ['Dated', meta.date, meta.time ? `( ${meta.time} )` : '', REF.meta.timeX], ['Place of Supply', meta.placeOfSupply], ['Reverse Charge', meta.reverseCharge], ['GR/RR No.', meta.grRrNo, meta.grRrDate ? `/${meta.grRrDate}` : '', REF.meta.grDateX]];
  const metaRight = [['Transport', meta.transport], ['Vehicle No.', meta.vehicleNo], ['Station', meta.station], ['E-Way Bill No.', meta.eWayBillNo], ['Payment Terms', meta.paymentTerms]];
  // a value longer than its room (a transport or payment-terms sentence) continues on the next line, as on the paper, and its row takes the
  // lines it needs; a date or GR/RR date that does not fit after the value goes on a line of its own
  const MT = REF.meta;
  const metaLay = (cell, side) => {
    const pos = MT[side];
    const avail = ((side === 'right' ? 0.991 : MT.split - 0.006) - pos.v) * W;
    const vLines = wrapRef(String(cell[1] ?? ''), avail, 'r', MT.size);
    if (!vLines.length) vLines.push('');
    let extra = null;
    if (cell[2]) {
      const last = vLines.length - 1;
      const x = Math.max(X(cell[3]), X(pos.v) + widthRef(vLines[last], 'r', MT.size) + pt(10));
      if (x + widthRef(cell[2], 'r', MT.size) <= X(side === 'right' ? 0.991 : MT.split)) extra = { line: last, x };
      else { vLines.push(''); extra = { line: vLines.length - 1, x: X(pos.v) }; }
    }
    return { vLines, extra };
  };
  const metaL = metaLeft.map((c) => metaLay(c, 'left'));
  const metaR = metaRight.map((c) => metaLay(c, 'right'));
  const metaRowLines = metaL.map((a, i) => Math.max(a.vLines.length, metaR[i].vLines.length));
  const metaLinesTotal = metaRowLines.reduce((a, b) => a + b, 0);
  const metaH = Math.max(MT.h, MT.first + (metaLinesTotal - 1) * MT.pitch + (MT.h - MT.first - 4 * MT.pitch));

  // ---- the two party boxes ----
  const P = REF.party;
  const partyRows = (p = {}) => {
    const stateLine = p.stateName || p.stateCode ? `State : ${[p.stateName, p.stateCode && `(${p.stateCode})`].filter(Boolean).join(' ')}` : '';
    const text = [p.name || '', ...(p.addressLines || []), stateLine].filter((s) => String(s).trim()).join('\n');
    return wrapCapped(text, P.wrapW * W, 'r', [9.5, 8.5, 7.5], 8);
  };
  const billed = partyRows(sheet.billedTo);
  const shipped = partyRows(sheet.shippedTo);
  const partyN = Math.max(billed.lines.length, shipped.lines.length, 5) + 1; // at least the picture's five lines and the GSTIN row
  const partyH = Math.max(P.min, P.head + partyN * P.pitch + P.bottomPad);

  // ---- optional rows ----
  const e = sheet.einvoice;
  const hasIrn = !!(e && (e.irn || e.ackNo || e.ackDate));
  // a value longer than its room (the frame up to 0.78 W; the free note up to 0.95 W) continues on the next line, as on the paper
  const orderRows = [meta.orderNo && ['Order No.', meta.orderNo], meta.orderDate && ['Order Date', meta.orderDate], meta.againstNote && [null, meta.againstNote]].filter(Boolean)
    .map(([label, value]) => ({ label, lines: wrapRef(String(value), (label ? 0.78 - 0.182 : 0.95) * W, 'r', 9.5) }));
  const hasOrder = orderRows.length > 0;
  const orderLineCount = orderRows.reduce((n, r) => n + Math.max(1, r.lines.length), 0);
  const orderH = hasOrder ? Math.max(REF.order.h, REF.order.base + (orderLineCount - 1) * REF.order.pitch + 8.3) : 0;

  // ---- the foot: bank line and the three boxes (the same on every page) ----
  const B = REF.bank;
  const bankAvail = (0.991 - B.valueX) * W;
  const bankWrap = sheet.bankLine ? wrapCapped(sheet.bankLine, bankAvail, 'r', [9.5, 8.5, 7.5], 3) : null;
  const bankH = bankWrap ? B.h + (bankWrap.lines.length - 1) * B.pitch : 0;
  const FT = REF.foot;
  const boxes = qrOk ? FT.boxes : [0, FT.boxes[2], FT.boxes[2], 1];
  const termsRightPad = FT.boxes[1] - FT.termsLeft - FT.termsWrap; // the picture wraps 0.25 W inside a box 0.3143 W wide
  const termsWrapW = (boxes[1] - FT.termsLeft - termsRightPad) * W;
  const termClauses = [...(sheet.terms || [])];
  const termJurisdiction = sheet.jurisdiction ? `Subject to '${sheet.jurisdiction}' Jurisdiction only.` : '';
  let termsSz = FT.termsSize;
  let clauseLines = [];
  let jurLines = [];
  // the terms box is 129.3 tall; longer terms make it taller (up to FT.maxH) and then the type smaller (down to FT.termsMinSize);
  // terms that are still too long at that size grow the box further, as far as the page leaves a body of MIN_BODY above it (the
  // paper does the same), and only beyond that is the text clipped
  const termsBox = (n, sz) => FT.title + FT.termsFirst + Math.max(0, n - 1) * (FT.termsPitch * sz / FT.termsSize) + 6;
  const wrapTerms = () => {
    clauseLines = termClauses.flatMap((t) => wrapRef(t, termsWrapW, 'r', termsSz));
    jurLines = termJurisdiction ? wrapRef(termJurisdiction, termsWrapW, 'r', termsSz) : [];
    return clauseLines.length + jurLines.length;
  };
  for (;;) {
    if (termsBox(wrapTerms(), termsSz) <= FT.maxH || termsSz <= FT.termsMinSize) break;
    termsSz = Math.max(FT.termsMinSize, Math.round((termsSz - 0.3) * 100) / 100);
  }
  const termsPitch = FT.termsPitch * termsSz / FT.termsSize;
  const headerRef = companyH + metaH + partyH + (hasIrn ? REF.irn.h : 0) + (hasOrder ? orderH : 0) + REF.head.h;
  const footMax = Math.max(FT.maxH, frame.h / L.S - headerRef - bankH - TERMS_MIN_BODY);
  const footH = Math.min(Math.max(FT.h, termsBox(clauseLines.length + jurLines.length, termsSz)), footMax);
  const termsFits = Math.floor((footH - FT.title - FT.termsFirst - 6) / termsPitch + 1e-6) + 1; // (the epsilon: the box is exactly n - 1 pitches tall, and 9.999999 must not count as 9)
  if (clauseLines.length + jurLines.length > termsFits) {
    // absurdly long terms: the last clause line that fits ends with "...", and the jurisdiction sentence (a legal line) is kept whole
    const keepJur = jurLines.length < termsFits ? jurLines : [];
    clauseLines = clauseLines.slice(0, Math.max(1, termsFits - keepJur.length));
    clauseLines[clauseLines.length - 1] = fit(doc, `${clauseLines[clauseLines.length - 1]} ...`, termsWrapW, F.r, pt(termsSz));
    jurLines = keepJur;
  }
  const termLines = [...clauseLines, ...jurLines];

  // ---- y positions that are the same on every page ----
  const yCompanyBottom = Ft + pt(companyH);
  const yMetaBottom = yCompanyBottom + pt(metaH);
  const yPartyBottom = yMetaBottom + pt(partyH);
  const yIrnBottom = yPartyBottom + (hasIrn ? pt(REF.irn.h) : 0);
  const yHeadTop = yIrnBottom + (hasOrder ? pt(orderH) : 0);
  const yHeadBottom = yHeadTop + pt(REF.head.h);
  const yFootTop = Fb - pt(bankH + footH); // the rule above the bank line
  const yBoxesTop = yFootTop + pt(bankH);

  // ---------------------------------------------------------------------------------------------------------------------------
  // the flow: blocks in order, each placed on the first page where it fits above the foot
  // ---------------------------------------------------------------------------------------------------------------------------
  const IT = REF.items;
  const nameWidth = (col.desc.x1 - col.desc.x0 - 0.0076 - 0.012) * W;
  const descWidth = nameWidth - pt(IT.descIndent);
  const units = [];
  lines.forEach((ln, i) => {
    const nameLines = wrapRef(ln.name || '', nameWidth, 'r', IT.size);
    const desc = ln.description ? wrapRef(ln.description, descWidth, 'i', IT.descSize) : [];
    units.push({ kind: 'item', ln, nameLines, text: desc[0], h: pt(nameLines.length * IT.pitch + (desc.length ? IT.descPitch : 0)), i });
    desc.slice(1).forEach((t) => units.push({ kind: 'desc', text: t, h: pt(IT.descPitch) }));
  });
  const taxH = taxRows.length ? pt(REF.tax.first + taxRows.length * REF.tax.pitch + REF.tax.end) : 0;
  units.push({ kind: 'taxgt', taxH, gtH: pt(REF.gt.h) });
  if (hsn) {
    // a long name in the HSN column (an other charge is named after itself) wraps inside the column, never over the Tax Rate, as on the paper
    const hsnRoom = (0.087 - 0.009 - 0.006) * W;
    hsn.rows.forEach((row, k) => {
      const hsnLines = wrapRef(String(row.hsn ?? ''), hsnRoom, 'r', REF.hsn.rowSize);
      units.push({ kind: 'hsnRow', row, first: k === 0, last: k === hsn.rows.length - 1, lines: hsnLines.length ? hsnLines : [''] });
    });
    units.push({ kind: 'hsnEnd' });
  } else {
    units.push({ kind: 'words' });
  }

  const H = REF.hsn;
  // the amount in words continues on a second line when it is longer than the frame (a total of crores with paise)
  const wordLines = wrapRef(String(totals.words ?? ''), 0.97 * W, 'b', H.wordsSize);
  if (!wordLines.length) wordLines.push('');
  const wordsExtra = (wordLines.length - 1) * pt(12.5);
  const pages = [];
  const newPage = () => { const p = { n: pages.length + 1, y: yHeadBottom, used: false, rows: [], hasItems: false, taxgt: null, hsnHead: null, hsnRows: [], hsnEnd: null, words: null }; pages.push(p); return p; };
  let pg = newPage();
  for (const u of units) {
    for (;;) {
      const room = yFootTop - pg.y;
      const fresh = !pg.used;
      if (u.kind === 'item' || u.kind === 'desc') {
        const pad = pg.hasItems ? 0 : pt(IT.pad);
        if (pad + u.h + pt(IT.end) <= room || fresh) { pg.rows.push({ u, top: pg.y + pad }); pg.y += pad + u.h; pg.hasItems = true; pg.used = true; break; }
      } else if (u.kind === 'taxgt') {
        const endRule = pg.hasItems ? pt(IT.end) : 0;
        if (endRule + u.taxH + u.gtH <= room || fresh) {
          const top = pg.y + endRule;
          pg.taxgt = { endRule: pg.hasItems ? top : null, taxTop: top, taxBottom: top + u.taxH, gtBottom: top + u.taxH + u.gtH };
          pg.y = pg.taxgt.gtBottom; pg.used = true; break;
        }
      } else if (u.kind === 'hsnRow') {
        const withHead = u.first;
        const adv = withHead ? pt(H.head + H.row) : fresh ? pt(H.cont) : pt(H.row);
        // the last row stays with the Total row and the words (as on the picture's second page): they are never left alone on a page
        const more = (u.lines.length - 1) * pt(H.row);
        const need = u.last ? adv + more + pt(H.totalRule + H.totalBase + H.words + 3) + wordsExtra : adv + more + pt(H.clear);
        if (need <= room || fresh) {
          if (withHead) pg.hsnHead = { base: pg.y + pt(H.head) };
          const rowBase = pg.y + adv;
          pg.hsnRows.push({ row: u.row, base: rowBase, lines: u.lines });
          pg.y = rowBase + more; pg.used = true; break;
        }
      } else if (u.kind === 'hsnEnd') {
        const lastBase = pg.hsnRows.length ? pg.y : pg.y + (fresh ? pt(H.freshPad) : 0);
        const totalBase = lastBase + pt(H.totalRule + H.totalBase);
        const wordsBase = totalBase + pt(H.words);
        if (wordsBase + wordsExtra + pt(3) <= yFootTop || fresh) {
          pg.hsnEnd = { ruleTop: lastBase + pt(H.totalRule), totalBase, ruleBottom: totalBase + pt(H.totalEnd), wordsBase };
          pg.y = wordsBase + wordsExtra + pt(3); pg.used = true; break;
        }
      } else if (u.kind === 'words') {
        const off = fresh ? pt(H.cont) : pt(H.wordsAlone);
        if (off + wordsExtra + pt(3) <= room || fresh) { pg.words = { base: pg.y + off }; pg.y += off + wordsExtra + pt(3); pg.used = true; break; }
      }
      pg = newPage(); // nothing fits here: the block goes to the next page
    }
  }
  const pageCount = pages.length;

  // ---------------------------------------------------------------------------------------------------------------------------
  // drawing
  // ---------------------------------------------------------------------------------------------------------------------------
  const drawHeader = (pageNo) => {
    doc.lineWidth(thin).strokeColor('#000').fillColor('#000');
    doc.save().lineWidth(thin).rect(Fl, Ft, W, frame.h).stroke().restore();
    if (pageNo > 1) put(`Page No. ${pageNo}`, X(REF.meta.left.l), Ft - pt(REF.page.noBase), { sz: REF.page.noSize });

    // company block
    put('GSTIN', X(0.009), Ft + pt(C.gstinBase), { font: 'b', sz: 10.2 });
    put(':', X(0.081), Ft + pt(C.gstinBase), { font: 'b', sz: 10.2 });
    if (seller.gstin) put(seller.gstin, X(0.101), Ft + pt(C.gstinBase), { font: 'b', sz: 10.2 });
    put(sheet.copyLabel || 'Original Copy', Fl, Ft + pt(C.copyBase), { font: 'i', sz: 9.9, align: 'right', width: W - pt(5) });
    if (sheet.itcNote) put(sheet.itcNote, X(C.itcCentre), Ft + pt(C.itcBase), { font: 'b', sz: 8.6, align: 'center' });
    // the title is centred a hair left of the frame's middle, and its underline runs past the text (0.0052 W before it, 0.0127 W after it)
    const titleW = put(sheet.title || 'TAX INVOICE', X(C.titleCentre), Ft + pt(C.titleBase), { font: 'b', sz: 11.8, align: 'center' });
    hl(Ft + pt(C.titleBase + C.underlineGap), X(C.titleCentre) - titleW / 2 - 0.0052 * W, X(C.titleCentre) + titleW / 2 + 0.0127 * W, pt(0.6));
    if (logoOk) drawPicture(doc, images.logo, { x: Fl + pt(C.logo.x), y: Ft + pt(C.logo.y), w: pt(C.logo.w), h: pt(C.logo.h) }, { multiply: true });
    for (const r of co) put(r.s, Fl, Ft + pt(r.base), { font: r.font, sz: r.sz, align: 'center', width: W });
    hl(yCompanyBottom);

    // meta grid
    const mTop = yCompanyBottom;
    let mRow = mTop + pt(MT.first);
    for (let k = 0; k < 5; k++) {
      const b = mRow;
      mRow += pt(metaRowLines[k] * MT.pitch);
      [[metaLeft[k], metaL[k], MT.left], [metaRight[k], metaR[k], MT.right]].forEach(([row, laid, pos]) => {
        put(row[0], X(pos.l), b);
        put(':', X(pos.c), b);
        laid.vLines.forEach((t, j) => { if (t) put(t, X(pos.v), b + pt(j * MT.pitch)); });
        if (laid.extra && row[2]) put(row[2], laid.extra.x, b + pt(laid.extra.line * MT.pitch));
      });
    }
    hl(yMetaBottom);
    vl(X(REF.meta.split), mTop, yPartyBottom, heavy);

    // billed to / shipped to
    const pTop = yMetaBottom;
    [['Billed to', sheet.billedTo || {}, billed, P.left], ['Shipped to', sheet.shippedTo || {}, shipped, P.right]].forEach(([head, p, rows, pos]) => {
      put(head, X(pos.l), pTop + pt(P.head), { font: 'bi', sz: P.headSize });
      put(':', X(pos.colon), pTop + pt(P.head), { font: 'b', sz: P.headSize });
      rows.lines.forEach((t, k) => put(t, X(pos.l), pTop + pt(P.head + (k + 1) * P.pitch), { sz: rows.sz }));
      const gb = yPartyBottom - pt(P.bottomPad);
      put('GSTIN / UIN', X(pos.l), gb);
      put(':', X(pos.c), gb);
      if (p.gstin) put(p.gstin, X(pos.v), gb);
    });
    hl(yPartyBottom);

    // IRN row
    if (hasIrn) {
      const b = yPartyBottom + pt(REF.irn.base);
      const I = REF.irn;
      put('IRN', X(0.009), b, { font: 'b', sz: I.labelSize }); put(':', X(0.0485), b, { sz: I.valueSize });
      if (e.irn) { const v = fitRef(e.irn, 'r', I.valueSize, (0.575 - 0.0606) * W, 0.6); put(v.s, X(0.0606), b, { sz: v.sz }); }
      put('Ack.No.', X(0.585), b, { font: 'b', sz: I.labelSize }); put(':', X(0.6565), b, { sz: I.valueSize });
      if (e.ackNo) { const v = fitRef(e.ackNo, 'r', I.valueSize, (0.795 - 0.672) * W, 0.6); put(v.s, X(0.672), b, { sz: v.sz }); }
      put('Ack. Date', X(0.802), b, { font: 'b', sz: I.labelSize }); put(':', X(0.889), b, { sz: I.valueSize });
      if (e.ackDate) put(e.ackDate, X(0.903), b, { sz: I.valueSize });
      hl(yIrnBottom);
    }

    // order row
    if (hasOrder) {
      let row = 0;
      for (const r of orderRows) {
        r.lines.forEach((t, j) => {
          const b = yIrnBottom + pt(REF.order.base + (row + j) * REF.order.pitch);
          if (r.label && j === 0) { put(r.label, X(0.009), b); put(':', X(0.1645), b); }
          put(t, r.label ? X(0.182) : X(0.009), b);
        });
        row += Math.max(1, r.lines.length);
      }
    }

    // table head
    hl(yHeadTop + pt(REF.head.ruleShift), Fl, Fr, heavy);
    const hb1 = yHeadTop + pt(REF.head.base1);
    const hb2 = yHeadTop + pt(REF.head.base2);
    const HS = REF.head.size;
    const colText = (k, off) => X(col[k].x0) + off * W;
    put('S.N.', X(0.012), hb1, { font: 'b', sz: HS });
    put('Description of Goods', colText('desc', 0.0076), hb1, { font: 'b', sz: HS });
    put('HSN/SAC', colText('hsn', 0.0067), hb1, { font: 'b', sz: HS });
    put('Code', colText('hsn', 0.0067), hb2, { font: 'b', sz: HS });
    if (hasBox) put('BOX', colText('box', 0.0068), hb1, { font: 'b', sz: HS });
    put('Qty.', X(col.qty.x1 - 0.0073), hb1, { font: 'b', sz: HS, align: 'right' });
    put('Unit', colText('unit', 0.0057), hb1, { font: 'b', sz: HS });
    if (hasDisc) { put('Disc.', X(col.disc.x1 - 0.0065), hb1, { font: 'b', sz: HS, align: 'right' }); put('%', X(col.disc.x1 - 0.0065), hb2, { font: 'b', sz: HS, align: 'right' }); }
    put('Price', X(col.price.x1 - 0.0065), hb1, { font: 'b', sz: HS, align: 'right' });
    // "Amount(" + the rupee sign + ")", its right end 0.014 W inside the frame
    const amR = X(1 - 0.014);
    const closeW = widthRef(')', 'b', HS);
    const openW = widthRef('Amount(', 'b', HS);
    const rupeeW = 0.62 * pt(HS);
    const startX = amR - closeW - rupeeW - openW;
    put('Amount(', startX, hb1, { font: 'b', sz: HS });
    drawRupee(doc, startX + openW + pt(0.4), hb1, pt(HS));
    put(')', startX + openW + rupeeW, hb1, { font: 'b', sz: HS });
    hl(yHeadBottom);
  };

  const drawFoot = () => {
    hl(yFootTop);
    if (bankWrap) {
      const b = yFootTop + pt(B.base);
      put('Bank Details', X(0.010), b, { font: 'b', sz: B.labelSize });
      put(':', X(0.132), b, { font: 'b', sz: B.labelSize });
      bankWrap.lines.forEach((t, k) => put(t, X(B.valueX), b + pt(k * B.pitch), { sz: bankWrap.sz }));
    }
    hl(yBoxesTop);
    const bx = boxes.map((f) => X(f));
    vl(bx[1], yBoxesTop, Fb, heavy);
    if (qrOk) vl(bx[2], yBoxesTop, Fb, heavy);
    // terms
    put('Terms & Conditions', X(FT.termsLeft), yBoxesTop + pt(FT.title), { font: 'b', sz: FT.titleSize, underline: true });
    termLines.forEach((t, k) => put(t, X(FT.termsLeft), yBoxesTop + pt(FT.title + FT.termsFirst + k * termsPitch), { sz: termsSz }));
    // e-invoice QR
    if (qrOk) {
      put('E-Invoice QR Code', bx[1], yBoxesTop + pt(FT.title), { font: 'b', sz: FT.titleSize, align: 'center', width: bx[2] - bx[1] });
      const q = pt(FT.qr);
      drawPicture(doc, images.qr, { x: (bx[1] + bx[2]) / 2 - q / 2, y: yBoxesTop + pt(FT.qrTop), w: q, h: q });
    }
    // receiver's signature and the seller's own signature
    const sx = bx[2];
    put("Receiver's Signature", sx + pt(2.3), yBoxesTop + pt(FT.title), { font: 'b', sz: FT.titleSize });
    put(':', X(0.692), yBoxesTop + pt(FT.title), { font: 'b', sz: FT.titleSize });
    hl(yBoxesTop + pt(FT.signRule), sx, Fr);
    const forBase = Fb - pt(FT.forFromBottom);
    const authBase = Fb - pt(FT.authFromBottom);
    const forText = fitRef(`For ${signatory.forName || seller.name || ''}`, 'b', FT.forSize, Fr - pt(5.6) - sx - pt(6), 0.6);
    put(forText.s, sx, forBase, { font: 'b', sz: forText.sz, align: 'right', width: Fr - pt(5.6) - sx });
    put(signatory.label || 'Authorised Signatory', sx, authBase, { font: 'b', sz: FT.authSize, align: 'right', width: Fr - pt(5.6) - sx });
    // the signature between "For <seller>" and "Authorised Signatory"; the seal to the left of it
    const signBox = { x: Fr - pt(5.6 + 106), y: forBase + pt(2.5), w: pt(106), h: authBase - pt(9) - (forBase + pt(2.5)) };
    if (signOk) drawPicture(doc, images.sign, signBox, { multiply: true });
    if (sealOk) drawPicture(doc, images.seal, { x: signBox.x - pt(44), y: forBase + pt(1), w: pt(40), h: pt(36) }, { multiply: true });
  };

  /** a cell of the item table: shrunk (down to 70 %) and then clipped, so that it never runs into the next column */
  const cell = (s, x, base, widthF, { align = 'left', font = 'r', sz = 9.5, minFrac = 0.7 } = {}) => {
    const v = fitRef(String(s ?? ''), font, sz, widthF * W, minFrac);
    put(v.s, x, base, { font, sz: v.sz, align });
  };
  const amountRight = (s, y, font = 'r', sz = 9.5) => cell(s, X(col.amt.x1 - 0.012), y, col.amt.x1 - col.amt.x0 - 0.012 - 0.004, { align: 'right', font, sz });

  const drawBody = (page) => {
    const T = REF.tax;
    // item rows
    for (const { u, top } of page.rows) {
      const base0 = top + pt(IT.pitch);
      if (u.kind === 'item') {
        const ln = u.ln;
        cell(`${ln.sn ?? u.i + 1}.`, X(col.sn.x1 - 0.0124), base0, col.sn.x1 - col.sn.x0 - 0.0124 - 0.004, { align: 'right' });
        u.nameLines.forEach((t, k) => put(t, X(col.desc.x0 + 0.0076), base0 + pt(k * IT.pitch)));
        if (u.text) put(u.text, X(col.desc.x0 + 0.0076) + pt(IT.descIndent), top + pt(u.nameLines.length * IT.pitch + IT.descBase), { font: 'i', sz: IT.descSize });
        cell(ln.hsn, X(col.hsn.x0 + 0.0067), base0, col.hsn.x1 - col.hsn.x0 - 0.0067 - 0.004);
        if (hasBox) cell(ln.box, X(col.box.x0 + 0.0068), base0, col.box.x1 - col.box.x0 - 0.0068 - 0.004);
        cell(qtyText(ln.qty), X(col.qty.x1 - 0.0063), base0, col.qty.x1 - col.qty.x0 - 0.0063 - 0.004, { align: 'right' });
        // the unit column is the narrowest (0.0616 W) and a unit may be 12 characters ("Running Mtr"): it may shrink to half before it is clipped
        cell(ln.unit, X(col.unit.x0 + 0.0067), base0, col.unit.x1 - col.unit.x0 - 0.0067 - 0.003, { minFrac: 0.5 });
        if (hasDisc && ln.discountPct) cell(twoDec(ln.discountPct), X(col.disc.x1 - 0.0065), base0, col.disc.x1 - col.disc.x0 - 0.0065 - 0.003, { align: 'right' });
        cell(inr(ln.price), X(col.price.x1 - 0.0065), base0, col.price.x1 - col.price.x0 - 0.0065 - 0.004, { align: 'right' });
        cell(inr(ln.amount), X(col.amt.x1 - 0.012), base0, col.amt.x1 - col.amt.x0 - 0.012 - 0.004, { align: 'right' });
      } else {
        put(u.text, X(col.desc.x0 + 0.0076) + pt(IT.descIndent), top + pt(IT.descBase), { font: 'i', sz: IT.descSize });
      }
    }
    // tax rows and the Grand Total row
    const tg = page.taxgt;
    if (tg) {
      if (tg.endRule !== null) hl(tg.endRule);
      if (taxRows.length) {
        let b = tg.taxTop + pt(T.first);
        amountRight(inr(sheet.subtotal), b, 'b', 9.8);
        for (const r of taxRows) {
          b += pt(T.pitch);
          // the label is the whole printed text ("Add : IGST @ 18.00 %"); it is set in the picture's columns (Add | : | name | @ | rate | %),
          // every character as it came: nothing is added and a label of another shape is printed whole from the first column
          const parts = TAX_LABEL.exec(String(r.label ?? ''));
          if (parts) {
            const [, prefix, name, rate] = parts;
            put(prefix, X(0.3042), b, { font: 'i' });
            put(':', X(0.359), b, { font: 'i' });
            const room = ((rate === undefined ? 0.862 : 0.69) - 0.377) * W;
            const nm = fitRef(name, 'i', 9.5, room, 0.7);
            put(nm.s, X(0.377), b, { font: 'i', sz: nm.sz });
            if (rate !== undefined) {
              put('@', X(0.699), b, { font: 'i' });
              put(rate, X(0.795), b, { font: 'i', align: 'right' });
              put('%', X(0.808), b, { font: 'i' });
            }
          } else {
            const whole = fitRef(String(r.label ?? ''), 'i', 9.5, (0.862 - 0.3042) * W, 0.7);
            put(whole.s, X(0.3042), b, { font: 'i', sz: whole.sz });
          }
          // A "less" row gets "(-)" before its amount unless its own label already says it ("Less : Rounded Off (-)", as the picture's round-off row).
          amountRight(`${r.op === 'less' && !/\(-\)\s*$/.test(String(r.label ?? '')) ? '(-)' : ''}${inr(r.amount)}`, b);
        }
        hl(tg.taxBottom);
      }
      const gtTop = tg.taxBottom;
      const gb = gtTop + pt(REF.gt.base);
      const G = REF.gt;
      const qtyR = col.qty.x1 - 0.0053;
      put('Grand Total', X(qtyR - 0.1), gb, { font: 'b', sz: G.size, align: 'right' });
      put(qtyText(totals.qtyTotal), X(qtyR), gb, { font: 'b', sz: G.size, align: 'right' });
      put(totals.qtyUnit || '', X(col.unit.x0 + 0.0067), gb, { font: 'b', sz: G.size });
      put(inr(totals.grand), X(col.amt.x1 - 0.012), gb, { font: 'b', sz: G.amountSize, align: 'right' });
      hl(tg.gtBottom, X(qtyR - 0.0804), X(qtyR));
      hl(tg.gtBottom, X(col.amt.x0), Fr);
    }
    // HSN summary
    if (hsn) {
      const igst = hsn.mode !== 'cgst_sgst';
      const cols = igst
        ? [{ k: 'HSN/SAC', l: 0.009, key: 'hsn' }, { k: 'Tax Rate', l: 0.087, key: 'rate', lr: 0.089 }, { k: 'Taxable Amt.', r: 0.252, key: 'taxable' }, { k: 'IGST Amt.', r: 0.330, key: 'igst' }, { k: 'Total Tax', r: 0.418, key: 'totalTax' }]
        : [{ k: 'HSN/SAC', l: 0.009, key: 'hsn' }, { k: 'Tax Rate', l: 0.087, key: 'rate', lr: 0.089 }, { k: 'Taxable Amt.', r: 0.252, key: 'taxable' }, { k: 'CGST Amt.', r: 0.350, key: 'cgst' }, { k: 'SGST Amt.', r: 0.446, key: 'sgst' }, { k: 'Total Tax', r: 0.530, key: 'totalTax' }];
      const cell = (c, rowObj) => (c.key === 'hsn' ? rowObj.hsn : c.key === 'rate' ? rateText(rowObj.rate) : inr(rowObj[c.key]));
      const lastR = cols[cols.length - 1].r;
      if (page.hsnHead) {
        const b = page.hsnHead.base;
        for (const c of cols) put(c.k, X(c.l ?? c.r), b, { font: 'b', sz: H.headSize, align: c.r ? 'right' : 'left' });
        const under = b + pt(H.ruleBelowHead);
        hl(under, X(0.081), X(cols[cols.length - 2].r - 0.005));
        const tw = widthRef('Total Tax', 'b', H.headSize) / W;
        hl(under, X(lastR - tw), X(lastR));
      }
      for (const { row, base: b, lines: nameLines } of page.hsnRows) {
        for (const c of cols) {
          if (c.key === 'hsn') { nameLines.forEach((t, k) => put(t, X(c.l), b + pt(k * H.row), { sz: H.rowSize })); continue; }
          put(cell(c, row), X(c.lr ?? c.l ?? c.r), b, { sz: H.rowSize, align: c.r ? 'right' : 'left' });
        }
      }
      if (page.hsnEnd) {
        const en = page.hsnEnd;
        hl(en.ruleTop, X(0.009), X(lastR));
        for (const c of cols) put(c.key === 'hsn' ? 'Total' : c.key === 'rate' ? '' : inr(hsn.total?.[c.key]), X(c.l ?? c.r), en.totalBase, { font: 'b', sz: H.rowSize, align: c.r ? 'right' : 'left' });
        hl(en.ruleBottom, X(0.009), X(lastR));
        wordLines.forEach((t, k) => put(t, X(0.009), en.wordsBase + pt(k * 12.5), { font: 'b', sz: H.wordsSize }));
      }
    }
    if (page.words) wordLines.forEach((t, k) => put(t, X(0.009), page.words.base + pt(k * 12.5), { font: 'b', sz: H.wordsSize }));

    // the item table's column rules: from the top of the head to where the items end, the Amount rule on through the totals
    let colsEnd = yHeadBottom;
    if (page.hasItems) colsEnd = tg ? (tg.endRule ?? yHeadBottom) : yFootTop;
    const edges = [col.desc.x0, col.hsn.x0, ...(hasBox ? [col.box.x0] : []), col.qty.x0, col.unit.x0, ...(hasDisc ? [col.disc.x0] : []), col.price.x0];
    for (const f of edges) vl(X(f), yHeadTop, colsEnd);
    vl(X(col.amt.x0), yHeadTop, tg ? tg.gtBottom : colsEnd);
  };

  pages.forEach((page, idx) => {
    if (idx) doc.addPage({ size, margin: 0 });
    drawHeader(page.n);
    drawBody(page);
    drawFoot();
    if (idx < pageCount - 1) put(`Contd. on Page ${page.n + 1}`, Fl, Fb + pt(REF.page.contdBase), { sz: REF.page.noSize, align: 'right', width: W - pt(REF.page.contdInset) });
  });

  return collect(doc);
}

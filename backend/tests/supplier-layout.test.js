import { describe, it, expect, beforeAll } from 'vitest';
import { supplierPdf, SUPPLIER_LAYOUT, layoutFor, qtyText, REF_W } from '../src/modules/billing-plus/pdf-supplier.js';
import { inr } from '../src/modules/billing-plus/pdf-kit.js';
import { assembleSheet } from '../src/modules/billing-plus/invoice-sheet.js';
import { computeTotals } from '../src/utils/money.js';
import { gstinCheckChar } from '../src/modules/serviceops/gstin.js';
import { readPdf, hrules, vrules, rows, readingOrder } from './pdf-read.js';
import { solidPng } from './png-fixture.js';
import { madeUpSheet } from './fixtures/supplier-sheet.js';

/**
 * Layout tests of the supplier-format tax invoice. The PDF is read back by geometry (readPdf) and compared with SUPPLIER_LAYOUT (the
 * numbers measured from the reference picture, in "reference points" x S) and, for the picture's own paper, with the picture's rule
 * positions. The sheets are made by the real `assembleSheet` (so their shape is the contract's) from made-up lines; every name, number
 * and GSTIN here is made up.
 */

const L = SUPPLIER_LAYOUT;
const R = L.ref;
const { S, frame, pt } = L;
const Fl = frame.x;
const Ft = frame.y;
const Fr = frame.x + frame.w;
const Fb = frame.y + frame.h;
const W = frame.w;

// ---------------------------------------------------------------------------------------------------------------------------------
// made-up sheets
// ---------------------------------------------------------------------------------------------------------------------------------

const gstin = (first14) => first14 + gstinCheckChar(first14);
const GSTIN_SELLER = gstin('29AAAAA0000A1Z');
const GSTIN_BUYER = gstin('33BBBBB1111B1Z');
const HSNS = ['73181500', '85444200'];
const ONE_LINE = 'Unit 4, Example Industrial Estate, Sample Road, Testville';
const PNG_URL = { dataUrl: 'data:image/png;base64,AAAA' }; // the sheet only says "there is a picture"; the bytes come in `images`

/** A made-up invoice through the real assembleSheet: n lines of 18 % tax (IGST unless interState: false), two HSN codes. */
function makeSheet(n = 8, over = {}) {
  const interState = over.interState !== false;
  const bos = !!over.bos;
  const items = Array.from({ length: n }, (_, i) => ({
    name: `Item ${String(i + 1).padStart(3, '0')} Bolt`, hsn: bos ? '' : HSNS[i % HSNS.length], box: over.noBox ? '' : i % 5 ? '' : String(i + 1),
    qty: 1 + (i % 3), unit: 'Pcs.', unitPrice: 150000 + i * 1000, gstRate: bos ? 0 : 18, ...(over.disc && i % 2 === 0 ? { discountPct: 5 } : {}), ...(over.lineOver ? over.lineOver(i) : {}),
  }));
  const c = computeTotals(items, { interState, charges: over.charges || 0, extraDiscount: over.extraDiscount || 0, roundOff: true });
  const lineDiscount = c.lines.reduce((t, l) => t + l.discount, 0);
  const seller = { name: 'ACME TRADERS PRIVATE LIMITED', addressLines: over.longSeller ? over.longSeller : [ONE_LINE], stateName: 'Karnataka', stateCode: '29', gstin: GSTIN_SELLER, pan: GSTIN_SELLER.slice(2, 12), cin: 'U00000KA2000PTC000000', udyam: 'UDYAM-KA-00-0000000', phones: ['9000000001', '9000000002'], email: 'accounts@example.invalid', ...(over.sellerName ? { name: over.sellerName } : {}) };
  const party = { name: 'BETA RETAIL LIMITED', addressLines: ['12 Sample Street', 'Example Nagar, Testville', 'Sample District, 600001'], stateName: 'Tamil Nadu', stateCode: '33', gstin: GSTIN_BUYER, phones: [], ...over.party };
  const sheet = assembleSheet({
    kind: over.kind || 'invoice', bos, interState, seller, billedTo: party,
    meta: { number: '1001/2026-27', date: '21-10-2026', time: '04:49 PM', placeOfSupply: 'Tamil Nadu (33)', reverseCharge: 'N', grRrNo: 'D123456', grRrDate: '21-10-2026', transport: 'SAMPLE EXPRESS', vehicleNo: 'KA01AB0001', station: 'Testville', eWayBillNo: '123456789012', paymentTerms: '30 days', orderNo: 'SO/100/26-27', orderDate: '', ...over.meta },
    einvoice: over.noIrn ? null : over.einvoice || { irn: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90', ackNo: '112233445566778', ackDate: '21-10-2026', qr: PNG_URL },
    lines: c.lines.map((l) => ({ name: l.name, description: l.description, hsn: l.hsn, box: l.box, qty: l.qty, unit: l.unit, price: l.unitPrice, discountPct: l.discountPct, amount: l.taxable, gstRate: l.gstRate, cgst: l.cgst, sgst: l.sgst, igst: l.igst })),
    subtotal: c.totals.taxable - c.totals.charges,
    charges: c.charges.amount ? [{ label: 'Freight', amount: c.charges.amount, cgst: c.charges.cgst, sgst: c.charges.sgst, igst: c.charges.igst }] : [],
    extraDiscount: c.totals.discount - lineDiscount,
    roundOff: c.totals.roundOff,
    grand: c.totals.grandTotal,
    bankLine: over.bankLine ?? 'SAMPLE BANK, ACCOUNT NO. 000011112222, IFSC SAMP0000001',
    terms: over.terms || ['E.& O.E.', '1. Goods once sold will not be exchanged or returned.', '2. Interest at 18% per year is charged on late payment', 'of the bill.'],
    jurisdiction: 'Testville',
    signatory: { forName: 'ACME TRADERS PRIVATE LIMITED' },
  });
  return { ...sheet, ...over.sheet };
}

const PICS = { logo: solidPng(200, 100, [10, 90, 160]), qr: solidPng(120, 120, [0, 0, 0]), sign: solidPng(300, 100, [20, 20, 120]), seal: solidPng(100, 100, [160, 20, 20]) };

const render = async (sheet, images = {}, opts) => readPdf(await supplierPdf(sheet, images, opts));

// ---------------------------------------------------------------------------------------------------------------------------------
// reading helpers
// ---------------------------------------------------------------------------------------------------------------------------------

const refY = (y) => (y - Ft) / S; // a y on the page as an offset from the frame's top, in reference points
const all = (page, s) => page.texts.filter((t) => t.s === s);
const one = (page, s) => { const f = all(page, s); expect(f, `text "${s}"`).toHaveLength(1); return f[0]; };
const has = (page, s) => all(page, s).length > 0;
const near = (a, b, tol = 0.15) => expect(Math.abs(a - b), `${a} is not within ${tol} of ${b}`).toBeLessThanOrEqual(tol);
const X = (f) => Fl + f * W;
const wide = (page) => hrules(page, W * 0.99);
const words = (pdf) => pdf.pages.flatMap((p) => p.texts.map((t) => t.s));

// the bands of a sheet with the IRN row and the order row and a one-line address, on the default paper
const band = (() => {
  const company = Ft + pt(R.company.min);
  const meta = company + pt(R.meta.h);
  const party = meta + pt(R.party.min);
  const irn = party + pt(R.irn.h);
  const order = irn + pt(R.order.h);
  return { company, meta, party, irn, headTop: order, headBottom: order + pt(R.head.h), foot: Fb - pt(R.bank.h + R.foot.h), boxes: Fb - pt(R.foot.h) };
})();

/** where the blocks under the table head stand on page 1 of a short sheet (n items, its tax rows and HSN rows), in points on the page */
function flow(sheet) {
  const n = sheet.lines.length;
  const itemsEnd = band.headBottom + pt(R.items.pad + n * R.items.pitch + R.items.end);
  const taxBottom = itemsEnd + pt(R.tax.first + sheet.taxRows.length * R.tax.pitch + R.tax.end);
  const gtBottom = taxBottom + pt(R.gt.h);
  const hsnHead = gtBottom + pt(R.hsn.head);
  const lastRow = hsnHead + pt(sheet.hsn.rows.length * R.hsn.row);
  const total = lastRow + pt(R.hsn.totalRule + R.hsn.totalBase);
  return { itemsEnd, taxBottom, gtBottom, hsnHead, lastRow, total, words: total + pt(R.hsn.words) };
}

let sheet8; // the 8-line sheet with IRN, QR, BOX and the four pictures
let base;
let page1;

beforeAll(async () => {
  sheet8 = makeSheet(8);
  base = await render(sheet8, PICS);
  page1 = base.pages[0];
});

// ---------------------------------------------------------------------------------------------------------------------------------

describe('the layout numbers', () => {
  it('scales the reference frame (557.5 pt) to the frame of the paper', () => {
    expect(REF_W).toBe(557.5);
    near(S, frame.w / 557.5, 1e-9);
    near(frame.w, 595.28 - 56, 0.01);
    near(frame.h, 841.89 - 56, 0.01);
    const letter = layoutFor({ pageW: 612, pageH: 792, left: 32.5, right: 22, top: 32, bottom: 19 });
    near(letter.S, 1, 1e-9);
    near(letter.frame.h, 741, 1e-9);
  });

  it('gives item table columns that fill the frame, the BOX and Disc. columns taking their width from Description', () => {
    for (const [box, disc] of [[true, false], [false, false], [true, true], [false, true]]) {
      const { edges, list } = L.columns(box, disc);
      near(list[list.length - 1], 1, 1e-9);
      expect(Object.keys(edges).includes('box')).toBe(box);
      expect(Object.keys(edges).includes('disc')).toBe(disc);
      near(edges.amt.x1, 1, 1e-9);
    }
    const withBox = L.columns(true, false).edges;
    const noBox = L.columns(false, false).edges;
    near(noBox.desc.x1 - noBox.desc.x0, withBox.desc.x1 - withBox.desc.x0 + (withBox.box.x1 - withBox.box.x0), 1e-9);
    const disc = L.columns(true, true).edges;
    near(disc.desc.x1 - disc.desc.x0, withBox.desc.x1 - withBox.desc.x0 - (disc.disc.x1 - disc.disc.x0), 1e-9);
    near(disc.disc.x0, disc.unit.x1, 1e-9); // Disc. sits between Unit and Price
    near(disc.price.x0, disc.disc.x1, 1e-9);
  });
});

describe('the first page of an 8-line invoice, A4', () => {
  it('is one page with the frame and its horizontal bands where the picture has them', () => {
    expect(base.pages).toHaveLength(1);
    expect(page1.width).toBeCloseTo(595.28, 1);
    expect(page1.height).toBeCloseTo(841.89, 1);
    const f = flow(sheet8);
    const ys = wide(page1).map((r) => refY(r.y1));
    // the frame's top and bottom, the seven bands of the header (the picture's 113.3 / 184.6 / 279.6 / 303.3 / 339.8 / 374.2), the end of the items, the tax rows, the GT row, the bank line, the boxes
    const want = [0, 113.3, 184.6, 279.6, 303.3, 339.8 - 0.4, 374.2, refY(f.itemsEnd), refY(f.taxBottom), 812.4 - 153.1, 812.4 - 129.3, 812.4];
    want.forEach((w) => expect(ys.some((y) => Math.abs(y - w) < 0.15), `a rule at ${w.toFixed(1)} (have ${ys.map((y) => y.toFixed(1)).join(' ')})`).toBe(true));
    expect(ys.length).toBe(want.length);
    near(frame.h / S, 812.4, 0.05); // the reference frame on A4 (the picture's own Letter frame is 741)
  });

  it('draws the heavy rules heavier than the thin ones: table head top, meta/party split, the two foot verticals', () => {
    const heavyRule = wide(page1).find((r) => Math.abs(refY(r.y1) - 339.4) < 0.15);
    const thinRule = wide(page1).find((r) => Math.abs(refY(r.y1) - 113.3) < 0.15);
    expect(heavyRule.w).toBeGreaterThan(thinRule.w * 1.6);
    near(thinRule.w, L.weights.thin, 0.01);
    const vs = vrules(page1, 20);
    const split = vs.find((v) => Math.abs(v.x1 - X(R.meta.split)) < 0.1);
    near(refY(split.y1), 113.3, 0.15);
    near(refY(split.y2), 279.6, 0.15);
    expect(split.w).toBeGreaterThan(thinRule.w * 1.6);
    for (const f of [R.foot.boxes[1], R.foot.boxes[2]]) {
      const v = vs.find((r) => Math.abs(r.x1 - X(f)) < 0.1);
      near(v.y1, band.boxes, 0.15);
      near(v.y2, Fb, 0.15);
      expect(v.w).toBeGreaterThan(thinRule.w * 1.6);
    }
  });

  it('draws the frame sides and the item table column rules at the column edges, the Amount rule on through the totals', () => {
    const vs = vrules(page1, 20);
    const sides = vs.filter((v) => Math.abs(v.x1 - Fl) < 0.05 || Math.abs(v.x1 - Fr) < 0.05);
    expect(sides).toHaveLength(2);
    sides.forEach((v) => { near(v.y1, Ft, 0.05); near(v.y2, Fb, 0.05); });
    const e = L.columns(true, false).edges;
    const f = flow(sheet8);
    for (const k of ['desc', 'hsn', 'box', 'qty', 'unit', 'price']) {
      const v = vs.find((r) => Math.abs(r.x1 - X(e[k].x0)) < 0.1 && r.y1 > band.headTop - 1);
      expect(v, `column rule ${k}`).toBeTruthy();
      near(v.y1, band.headTop, 0.2);
      near(v.y2, f.itemsEnd, 0.2);
    }
    const amt = vs.find((r) => Math.abs(r.x1 - X(e.amt.x0)) < 0.1);
    near(amt.y1, band.headTop, 0.2);
    near(amt.y2, f.gtBottom, 0.2); // through the Grand Total row
    expect(vs.some((r) => r.x1 > Fl + 0.1 && r.x1 < X(e.desc.x0) - 0.1)).toBe(false); // S.N. has no rule of its own
  });

  it('puts GSTIN, the copy label, the Input Tax Credit note and the title with its underline in the top band', () => {
    near(refY(one(page1, 'GSTIN').y), R.company.gstinBase, 0.1);
    near(one(page1, 'GSTIN').x, X(0.009), 0.1);
    near(one(page1, GSTIN_SELLER).x, X(0.101), 0.1);
    const copy = one(page1, 'Original Copy');
    near(copy.x + copy.w, Fr - pt(5), 0.2);
    near(refY(copy.y), R.company.copyBase, 0.1);
    const itc = page1.texts.find((t) => t.s.startsWith('( Input Tax Credit'));
    near(itc.x + itc.w / 2, X(R.company.itcCentre), 0.3);
    near(refY(itc.y), R.company.itcBase, 0.1);
    const title = one(page1, 'TAX INVOICE');
    near(title.x + title.w / 2, X(R.company.titleCentre), 0.3);
    near(refY(title.y), R.company.titleBase, 0.1);
    const under = hrules(page1).find((r) => Math.abs(refY(r.y1) - (R.company.titleBase + R.company.underlineGap)) < 0.15 && r.x2 - r.x1 < 200);
    expect(under, 'title underline').toBeTruthy();
    near(under.x1, title.x - 0.0052 * W, 0.3);
    near(under.x2, title.x + title.w + 0.0127 * W, 0.3);
  });

  it('centres the seller block: the name at the largest size, the address, the CIN/PAN line and the Tel. line', () => {
    const name = one(page1, 'ACME TRADERS PRIVATE LIMITED');
    near(name.x + name.w / 2, Fl + W / 2, 0.3);
    near(name.size, pt(R.company.nameSize), 0.05);
    expect(name.font).toBe('Helvetica-Bold');
    near(refY(name.y), R.company.nameBase, 0.1);
    const addr = one(page1, ONE_LINE);
    near(addr.x + addr.w / 2, Fl + W / 2, 0.3);
    near(refY(addr.y), R.company.nameBase + R.company.addrGap, 0.1);
    const id = page1.texts.find((t) => t.s.startsWith('CIN : '));
    expect(id.s).toContain('PAN : ');
    expect(id.s).toContain('Udyam No.:');
    near(refY(id.y), R.company.nameBase + R.company.addrGap + R.company.idGap, 0.1);
    const tel = page1.texts.find((t) => t.s.startsWith('Tel. : '));
    expect(tel.s).toContain('9000000001 , 9000000002');
    expect(tel.font).toBe('Helvetica-BoldOblique');
    near(refY(tel.y), R.company.nameBase + R.company.addrGap + R.company.idGap + R.company.telGap, 0.1);
    expect(refY(tel.y) + R.company.bottomPad).toBeLessThanOrEqual(113.3 + 0.01); // the block is the picture's 113.3 while the text fits
  });

  it('prints the meta grid in two halves: labels, colons and values on five baselines', () => {
    const left = [['Invoice No.', '1001/2026-27'], ['Dated', '21-10-2026'], ['Place of Supply', 'Tamil Nadu (33)'], ['Reverse Charge', 'N'], ['GR/RR No.', 'D123456']];
    const right = [['Transport', 'SAMPLE EXPRESS'], ['Vehicle No.', 'KA01AB0001'], ['Station', 'Testville'], ['E-Way Bill No.', '123456789012'], ['Payment Terms', '30 days']];
    for (let k = 0; k < 5; k++) {
      const y = band.company + pt(R.meta.first + k * R.meta.pitch);
      for (const [[label, value], pos] of [[left[k], R.meta.left], [right[k], R.meta.right]]) {
        const lt = one(page1, label);
        near(lt.y, y, 0.1);
        near(lt.x, X(pos.l), 0.1);
        const vt = all(page1, value).find((t) => Math.abs(t.y - y) < 0.1);
        expect(vt, `${label} value`).toBeTruthy();
        near(vt.x, X(pos.v), 0.1);
      }
    }
    const time = one(page1, '( 04:49 PM )'); // the time follows the date in brackets; the GR/RR date follows the number after a slash
    near(time.y, band.company + pt(R.meta.first + R.meta.pitch), 0.1);
    expect(time.x).toBeGreaterThan(X(R.meta.left.v) + 40);
    near(one(page1, '/21-10-2026').y, band.company + pt(R.meta.first + 4 * R.meta.pitch), 0.1);
    expect(page1.texts.filter((t) => t.s === ':' && Math.abs(t.x - X(R.meta.left.c)) < 0.1).length).toBeGreaterThanOrEqual(5);
    expect(page1.texts.filter((t) => t.s === ':' && Math.abs(t.x - X(R.meta.right.c)) < 0.1).length).toBeGreaterThanOrEqual(5);
  });

  it('prints Billed to / Shipped to with the GSTIN / UIN row pinned to the bottom of the band', () => {
    const b = one(page1, 'Billed to');
    const s = one(page1, 'Shipped to');
    near(b.y, band.meta + pt(R.party.head), 0.1);
    near(s.y, b.y, 0.001);
    near(b.x, X(R.party.left.l), 0.1);
    near(s.x, X(R.party.right.l), 0.1);
    expect(b.font).toBe('Helvetica-BoldOblique');
    const first = all(page1, 'BETA RETAIL LIMITED');
    expect(first).toHaveLength(2);
    first.forEach((t) => near(t.y, b.y + pt(R.party.pitch), 0.1));
    expect(all(page1, 'State : Tamil Nadu (33)')).toHaveLength(2);
    const g = all(page1, 'GSTIN / UIN');
    expect(g).toHaveLength(2);
    g.forEach((t) => near(t.y, band.party - pt(R.party.bottomPad), 0.1));
    const gv = all(page1, GSTIN_BUYER);
    expect(gv).toHaveLength(2);
    near(gv[0].x, X(R.party.left.v), 0.1);
    near(gv[1].x, X(R.party.right.v), 0.1);
    const mid = X(R.meta.split);
    page1.texts.filter((t) => t.y > band.meta && t.y < band.party && t.x < mid).forEach((t) => expect(t.x + t.w).toBeLessThan(mid));
  });

  it('prints the IRN row, the order row and the table head', () => {
    const irn = one(page1, 'IRN');
    near(irn.y, band.party + pt(R.irn.base), 0.1);
    near(irn.x, X(0.009), 0.1);
    const v = page1.texts.find((t) => /^a1b2c3d4/.test(t.s));
    near(v.x, X(0.0606), 0.1);
    expect(v.x + v.w).toBeLessThan(X(0.585));
    near(one(page1, 'Ack.No.').y, irn.y, 0.001);
    near(one(page1, '112233445566778').x, X(0.672), 0.1);
    near(one(page1, 'Ack. Date').x, X(0.802), 0.1);
    near(one(page1, 'Order No.').y, band.irn + pt(R.order.base), 0.1);
    near(one(page1, 'SO/100/26-27').x, X(0.182), 0.1);
    expect(has(page1, 'Order Date')).toBe(false); // an empty date prints nothing

    const e = L.columns(true, false).edges;
    const h1 = band.headTop + pt(R.head.base1);
    near(one(page1, 'S.N.').y, h1, 0.1);
    near(one(page1, 'Description of Goods').y, h1, 0.1);
    near(one(page1, 'Description of Goods').x, X(e.desc.x0 + 0.0076), 0.1);
    near(all(page1, 'HSN/SAC').find((t) => Math.abs(t.y - h1) < 0.05).x, X(e.hsn.x0 + 0.0067), 0.1);
    near(one(page1, 'Code').y, band.headTop + pt(R.head.base2), 0.1);
    near(one(page1, 'BOX').x, X(e.box.x0 + 0.0068), 0.1);
    const qty = one(page1, 'Qty.');
    near(qty.x + qty.w, X(e.qty.x1 - 0.0073), 0.1);
    near(one(page1, 'Unit').x, X(e.unit.x0 + 0.0057), 0.1);
    const price = one(page1, 'Price');
    near(price.x + price.w, X(e.price.x1 - 0.0065), 0.1);
    const closing = one(page1, ')');
    near(closing.x + closing.w, X(1 - 0.014), 0.2);
    expect(one(page1, 'Amount(').font).toBe('Helvetica-Bold');
  });

  it('prints the items in the columns of the table, amounts ending at the same x, baselines 11.9 apart', () => {
    const e = L.columns(true, false).edges;
    sheet8.lines.forEach((ln, k) => {
      const y = band.headBottom + pt(R.items.pad + R.items.pitch * (k + 1));
      const name = one(page1, ln.name);
      near(name.y, y, 0.1);
      near(name.x, X(e.desc.x0 + 0.0076), 0.1);
      const rowTexts = page1.texts.filter((t) => Math.abs(t.y - y) < 0.05);
      const sn = rowTexts.find((t) => t.s === `${k + 1}.`);
      near(sn.x + sn.w, X(e.sn.x1 - 0.0124), 0.15);
      const amount = rowTexts[rowTexts.length - 1];
      expect(amount.s).toBe(inr(ln.amount));
      near(amount.x + amount.w, X(e.amt.x1 - 0.012), 0.15);
      near(rowTexts.find((t) => t.s === ln.hsn).x, X(e.hsn.x0 + 0.0067), 0.1);
      near(rowTexts.find((t) => t.s === 'Pcs.').x, X(e.unit.x0 + 0.0067), 0.1);
      near(rowTexts.find((t) => t.s === qtyText(ln.qty)).x + rowTexts.find((t) => t.s === qtyText(ln.qty)).w, X(e.qty.x1 - 0.0063), 0.15);
      near(rowTexts.find((t) => t.s === inr(ln.price)).x + rowTexts.find((t) => t.s === inr(ln.price)).w, X(e.price.x1 - 0.0065), 0.15);
      if (ln.box) near(rowTexts.find((t) => t.s === ln.box && t.x > X(e.box.x0)).x, X(e.box.x0 + 0.0068), 0.1);
    });
  });

  it('prints the subtotal, the tax rows in the picture\'s columns (label as it came), the Grand Total row and the quantity total', () => {
    const f = flow(sheet8);
    const sub = page1.texts.find((t) => t.s === inr(sheet8.subtotal) && Math.abs(t.y - (f.itemsEnd + pt(R.tax.first))) < 0.05);
    expect(sub, 'subtotal').toBeTruthy();
    expect(sub.font).toBe('Helvetica-Bold');
    near(sub.x + sub.w, X(1 - 0.012), 0.15);
    const tax = sheet8.taxRows.find((r) => r.kind === 'tax');
    expect(tax.label).toBe('Add : IGST @ 18.00 %');
    const k = sheet8.taxRows.indexOf(tax);
    const y = f.itemsEnd + pt(R.tax.first + (k + 1) * R.tax.pitch);
    const row = page1.texts.filter((t) => Math.abs(t.y - y) < 0.05);
    expect(row.map((t) => t.s)).toEqual(['Add', ':', 'IGST', '@', '18.00', '%', inr(tax.amount)]);
    expect(row.every((t, i) => i === row.length - 1 || t.font === 'Helvetica-Oblique')).toBe(true);
    [0.3042, 0.359, 0.377, 0.699].forEach((fx, i) => near(row[i].x, X(fx), 0.1));
    near(row[4].x + row[4].w, X(0.795), 0.15);
    near(row[5].x, X(0.808), 0.1);
    near(row[6].x + row[6].w, X(1 - 0.012), 0.15);
    // the round-off row, when the sheet has one, is printed as its label says
    const ro = sheet8.taxRows.find((r) => r.kind === 'roundoff');
    if (ro) expect(has(page1, ro.label.replace(/^(Add|Less) : /, ''))).toBe(true);
    const gt = one(page1, 'Grand Total');
    near(gt.y, f.taxBottom + pt(R.gt.base), 0.1);
    expect(gt.font).toBe('Helvetica-Bold');
    const gtRow = page1.texts.filter((t) => Math.abs(t.y - gt.y) < 0.05);
    expect(gtRow.map((t) => t.s)).toEqual(['Grand Total', qtyText(sheet8.totals.qtyTotal), 'Pcs.', inr(sheet8.totals.grand)]);
    near(gtRow[3].x + gtRow[3].w, X(1 - 0.012), 0.15);
    expect(hrules(page1).filter((r) => Math.abs(r.y1 - f.gtBottom) < 0.05)).toHaveLength(2); // under the qty cells and under the Amount cell
  });

  it('prints the HSN summary, its Total row and the amount in words', () => {
    const f = flow(sheet8);
    const head = one(page1, 'Tax Rate');
    near(head.y, f.hsnHead, 0.1);
    for (const h of ['Taxable Amt.', 'IGST Amt.', 'Total Tax']) near(one(page1, h).y, head.y, 0.001);
    expect(has(page1, 'CGST Amt.')).toBe(false);
    expect(hrules(page1).filter((r) => Math.abs(r.y1 - (head.y + pt(R.hsn.ruleBelowHead))) < 0.05)).toHaveLength(2);
    sheet8.hsn.rows.forEach((r, k) => {
      const t = page1.texts.find((x) => x.s === r.hsn && x.x < X(0.05) && Math.abs(x.y - (f.hsnHead + pt((k + 1) * R.hsn.row))) < 0.1);
      expect(t, `HSN row ${r.hsn}`).toBeTruthy();
    });
    expect(all(page1, '18%')).toHaveLength(sheet8.hsn.rows.length);
    const total = one(page1, 'Total');
    near(total.y, f.total, 0.1);
    expect(total.font).toBe('Helvetica-Bold');
    const w = one(page1, sheet8.totals.words);
    near(w.y, f.words, 0.1);
    near(w.x, X(0.009), 0.1);
    expect(hrules(page1).some((r) => Math.abs(r.y1 - (total.y - pt(R.hsn.totalBase))) < 0.05)).toBe(true);
    expect(hrules(page1).some((r) => Math.abs(r.y1 - (total.y + pt(R.hsn.totalEnd))) < 0.05)).toBe(true);
    const totals = page1.texts.filter((t) => Math.abs(t.y - total.y) < 0.05).map((t) => t.s);
    expect(totals).toContain(inr(sheet8.hsn.total.taxable));
    expect(totals).toContain(inr(sheet8.hsn.total.totalTax));
  });

  it('prints the bank line, the terms with the jurisdiction last, the QR box, the receiver\'s signature and the signatory', () => {
    const bank = one(page1, 'Bank Details');
    near(bank.y, band.foot + pt(R.bank.base), 0.1);
    const line = one(page1, sheet8.bankLine);
    near(line.x, X(R.bank.valueX), 0.1);
    near(line.y, bank.y, 0.001);

    const terms = one(page1, 'Terms & Conditions');
    near(terms.y, band.boxes + pt(R.foot.title), 0.1);
    near(terms.x, X(R.foot.termsLeft), 0.1);
    const termTexts = page1.texts.filter((t) => t.x < X(R.foot.boxes[1]) && t.y > terms.y && t.y < Fb).sort((a, b) => a.y - b.y);
    near(termTexts[0].y, band.boxes + pt(R.foot.title + R.foot.termsFirst), 0.1);
    near(termTexts[1].y - termTexts[0].y, pt(R.foot.termsPitch), 0.1);
    expect(termTexts[termTexts.length - 1].s).toBe("Subject to 'Testville' Jurisdiction only.");
    termTexts.forEach((t) => expect(t.x + t.w).toBeLessThan(X(R.foot.boxes[1])));

    const qrTitle = one(page1, 'E-Invoice QR Code');
    near(qrTitle.x + qrTitle.w / 2, (X(R.foot.boxes[1]) + X(R.foot.boxes[2])) / 2, 0.2);
    near(qrTitle.y, terms.y, 0.001);
    const qr = page1.images.find((i) => Math.abs(i.w - pt(R.foot.qr)) < 0.3);
    expect(qr, 'the QR picture').toBeTruthy();
    near(qr.h, qr.w, 0.01);
    near(qr.x + qr.w / 2, (X(R.foot.boxes[1]) + X(R.foot.boxes[2])) / 2, 0.2);
    near(qr.y, band.boxes + pt(R.foot.qrTop), 0.2);

    const rs = one(page1, "Receiver's Signature");
    near(rs.x, X(R.foot.boxes[2]) + pt(2.3), 0.1);
    near(rs.y, terms.y, 0.001);
    const signRule = hrules(page1).find((r) => Math.abs(r.y1 - (band.boxes + pt(R.foot.signRule))) < 0.05);
    near(signRule.x1, X(R.foot.boxes[2]), 0.1);
    near(signRule.x2, Fr, 0.1);
    const forText = one(page1, 'For ACME TRADERS PRIVATE LIMITED');
    near(forText.y, Fb - pt(R.foot.forFromBottom), 0.1);
    near(forText.x + forText.w, Fr - pt(5.6), 0.15);
    const auth = one(page1, 'Authorised Signatory');
    near(auth.y, Fb - pt(R.foot.authFromBottom), 0.1);
    near(auth.x + auth.w, Fr - pt(5.6), 0.15);
  });

  it('places the logo, the signature and the seal in their boxes without covering text', () => {
    expect(page1.images).toHaveLength(4);
    const logo = page1.images.find((i) => i.y < band.company);
    near(logo.x, Fl + pt(R.company.logo.x), 1.5);
    expect(logo.x + logo.w).toBeLessThanOrEqual(Fl + pt(R.company.logo.x + R.company.logo.w) + 0.01);
    expect(logo.y).toBeGreaterThanOrEqual(Ft + pt(R.company.logo.y) - 0.01);
    expect(logo.y + logo.h).toBeLessThanOrEqual(Ft + pt(R.company.logo.y + R.company.logo.h) + 0.01);
    near(logo.w / logo.h, 2, 0.02); // contain-fit keeps the shape of the 200 x 100 picture
    const foot = page1.images.filter((i) => i.y > band.boxes && Math.abs(i.w - pt(R.foot.qr)) > 0.3);
    expect(foot).toHaveLength(2);
    const forText = one(page1, 'For ACME TRADERS PRIVATE LIMITED');
    const auth = one(page1, 'Authorised Signatory');
    for (const img of foot) {
      expect(img.x).toBeGreaterThan(X(R.foot.boxes[2]));
      expect(img.x + img.w).toBeLessThanOrEqual(Fr + 0.01);
      expect(img.y).toBeGreaterThanOrEqual(forText.y - 1);
      expect(img.y + img.h).toBeLessThanOrEqual(auth.y + 0.01);
    }
  });
});

describe('the picture\'s own paper (Letter with its margins): the bands are where the picture has them', () => {
  it('matches the horizontal rules of the reference page 1 within 0.15 pt and pages like the picture', async () => {
    const pdf = await render(sheet8, PICS, { size: 'LETTER', margin: { left: 32.5, right: 22, top: 32, bottom: 19 } });
    const p = pdf.pages[0];
    expect(p.width).toBeCloseTo(612, 0);
    const top = 32;
    const ys = hrules(p, 557.5 * 0.99).map((r) => r.y1 - top);
    const f = flow(sheet8);
    // the picture's rules: 113.3 184.6 279.6 303.3 339.8 374.2, the end of the items, the bank line 587.9 and the top of the boxes 611.7
    const want = [113.3, 184.6, 279.6, 303.3, 339.8 - 0.4, 374.2, refY(f.itemsEnd), 587.9, 611.7];
    want.forEach((w) => expect(ys.some((y) => Math.abs(y - w) < 0.15), `a rule at ${w.toFixed(1)} (have ${ys.map((y) => y.toFixed(1)).join(' ')})`).toBe(true));
    expect(hrules(p).some((r) => Math.abs(r.y1 - top - 645.8) < 0.15)).toBe(true); // the receiver's signature rule, 34.1 under the boxes
    // the page is shorter than A4: the HSN summary spills to page 2 as in the picture, with "Page No. 2" and "Contd. on Page 2"
    expect(pdf.pages).toHaveLength(2);
    expect(has(pdf.pages[0], 'Grand Total')).toBe(true);
    expect(has(pdf.pages[1], 'Total')).toBe(true);
    expect(words(pdf).filter((s) => s === 'Tax Rate')).toHaveLength(1);
    expect(has(pdf.pages[1], 'Page No. 2')).toBe(true);
    expect(has(pdf.pages[0], 'Contd. on Page 2')).toBe(true);
    near(one(pdf.pages[1], 'Page No. 2').y, top - 5, 0.1);
    near(one(pdf.pages[0], 'Contd. on Page 2').y, 792 - 19 + 17, 0.1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// paging
// ---------------------------------------------------------------------------------------------------------------------------------

/** the rules every paged invoice must keep, whatever its length */
function checkPaging(pdf, sheet, { perPage } = {}) {
  const n = pdf.pages.length;
  const foots = [];
  pdf.pages.forEach((p, idx) => {
    const no = idx + 1;
    // every text starts and ends inside the frame; the page number is above it, "Contd." below it
    for (const t of p.texts) {
      if (/^Page No\. \d+$/.test(t.s) || /^Contd\. on Page \d+$/.test(t.s)) continue;
      expect(t.x, `"${t.s}" left`).toBeGreaterThanOrEqual(Fl - 0.01);
      expect(t.x + t.w, `"${t.s}" right`).toBeLessThanOrEqual(Fr + 0.01);
      expect(t.y, `"${t.s}" top`).toBeGreaterThan(Ft);
      expect(t.y, `"${t.s}" bottom`).toBeLessThan(Fb);
    }
    // the header, the table head and the foot repeat on every page
    for (const s of ['GSTIN', 'Original Copy', sheet.title, sheet.meta.numberLabel, 'Billed to', 'Shipped to', 'S.N.', 'Description of Goods', 'Terms & Conditions', "Receiver's Signature", 'Authorised Signatory']) {
      expect(all(p, s), `${s} on page ${no}`).toHaveLength(1);
    }
    if (sheet.bankLine) expect(all(p, 'Bank Details')).toHaveLength(1);
    const pn = p.texts.filter((t) => /^Page No\./.test(t.s));
    if (no === 1) expect(pn).toHaveLength(0);
    else {
      expect(pn).toHaveLength(1);
      expect(pn[0].s).toBe(`Page No. ${no}`);
      near(pn[0].x, X(R.meta.left.l), 0.1);
      near(pn[0].y, Ft - pt(R.page.noBase), 0.1);
    }
    const cn = p.texts.filter((t) => /^Contd\./.test(t.s));
    if (no === n) expect(cn).toHaveLength(0);
    else {
      expect(cn).toHaveLength(1);
      expect(cn[0].s).toBe(`Contd. on Page ${no + 1}`);
      near(cn[0].x + cn[0].w, Fr - pt(R.page.contdInset), 0.2);
      near(cn[0].y, Fb + pt(R.page.contdBase), 0.1);
    }
    // the foot: whatever stands under the bank rule is the same strings on every page (nothing of the body slips into it)
    const footTop = Fb - pt((sheet.bankLine ? R.bank.h : 0) + R.foot.h);
    foots.push(p.texts.filter((t) => t.y > footTop + 0.5 && t.y < Fb + 1).map((t) => t.s).join('|'));
    // the frame is drawn whole
    const vs = vrules(p, 20).filter((v) => Math.abs(v.x1 - Fl) < 0.05 || Math.abs(v.x1 - Fr) < 0.05);
    expect(vs).toHaveLength(2);
    vs.forEach((v) => { near(v.y1, Ft, 0.05); near(v.y2, Fb, 0.05); });
  });
  expect(new Set(foots).size).toBe(1);

  // every item once, in order: found by its S.N.; the lines of its name (it may wrap) read back as the name; its amount ends at the right edge
  const e = L.columns(!!sheet.columns.box, !!sheet.columns.discount).edges;
  const nameX = X(e.desc.x0 + 0.0076);
  let k = 0;
  pdf.pages.forEach((p) => {
    const sns = p.texts.filter((t) => /^\d+\.$/.test(t.s) && Math.abs(t.x + t.w - X(e.sn.x1 - 0.0124)) < 0.3).sort((x, y) => x.y - y.y);
    sns.forEach((sn, j) => {
      k += 1;
      expect(sn.s).toBe(`${k}.`);
      const next = j + 1 < sns.length ? sns[j + 1].y : Fb;
      const nameLines = p.texts.filter((t) => Math.abs(t.x - nameX) < 0.1 && t.font === 'Helvetica' && t.y > sn.y - 0.05 && t.y < next - 1 && t.y < Fb - pt(R.foot.h)).sort((x, y) => x.y - y.y);
      expect(nameLines.map((t) => t.s).join(' '), `the name of item ${k}`).toBe(sheet.lines[k - 1].name);
      near(nameLines[0].y, sn.y, 0.05);
      const last = p.texts.filter((x) => Math.abs(x.y - sn.y) < 0.05).pop();
      near(last.x + last.w, X(1 - 0.012), 0.2);
    });
    if (perPage) expect(sns.length).toBeLessThanOrEqual(perPage);
  });
  expect(k).toBe(sheet.lines.length);

  // the tax rows and the Grand Total stay together on one page
  const withGrand = pdf.pages.filter((p) => has(p, 'Grand Total'));
  expect(withGrand).toHaveLength(1);
  if (sheet.taxRows.length) {
    const tax = sheet.taxRows[0];
    const m = /^(?:Add|Less) : (.*?)(?: @ .*)?$/.exec(tax.label);
    expect(has(withGrand[0], m[1])).toBe(true);
  }
  // the HSN head once; Total and the words once, on the last page, under the last HSN row
  const last = pdf.pages[n - 1];
  if (sheet.hsn) {
    expect(words(pdf).filter((s) => s === 'Tax Rate')).toHaveLength(1);
    expect(pdf.pages.filter((p) => has(p, 'Total'))).toHaveLength(1);
    const total = one(last, 'Total');
    expect(one(last, sheet.totals.words).y).toBeGreaterThan(total.y);
    const hsnRows = last.texts.filter((t) => t.x < X(0.05) && sheet.hsn.rows.some((r) => r.hsn === t.s));
    hsnRows.forEach((t) => expect(t.y).toBeLessThan(total.y));
    expect(hsnRows.length, 'the Total row is never alone on a page').toBeGreaterThanOrEqual(1);
  }
  expect(words(pdf).filter((s) => s === sheet.totals.words)).toHaveLength(1);
  expect(has(last, sheet.totals.words)).toBe(true);
}

describe('paging', () => {
  const cases = { 1: 1, 8: 1, 40: 3, 120: 6 };
  for (const [count, pages] of Object.entries(cases)) {
    it(`${count} line(s): ${pages} page(s), the header and the foot repeated, every item once in order`, async () => {
      const sheet = makeSheet(Number(count));
      const t0 = Date.now();
      const pdf = await render(sheet, PICS);
      const ms = Date.now() - t0;
      expect(pdf.pages).toHaveLength(pages);
      checkPaging(pdf, sheet, { perPage: 23 });
      expect(ms).toBeLessThan(8000);
    }, 20000);
  }

  it('runs the column rules down to the bank rule on a page of items only, and ends them at the items on the page with the tax rows', async () => {
    const sheet = makeSheet(60);
    const pdf = await render(sheet, PICS);
    expect(pdf.pages.length).toBeGreaterThanOrEqual(3);
    const e = L.columns(true, false).edges;
    const mid = pdf.pages[1];
    const v = vrules(mid, 20).find((r) => Math.abs(r.x1 - X(e.desc.x0)) < 0.1);
    near(v.y1, band.headTop, 0.2);
    near(v.y2, band.foot, 0.2);
    expect(has(mid, 'Grand Total')).toBe(false);
    expect(mid.texts.some((t) => t.s === 'IGST')).toBe(false);
    const last = pdf.pages.find((p) => has(p, 'Grand Total'));
    const lv = vrules(last, 20).find((r) => Math.abs(r.x1 - X(e.desc.x0)) < 0.1);
    expect(lv.y2).toBeLessThan(band.foot - 5);
  }, 20000);

  it('flows a long HSN summary row by row over pages with its head once and its Total after the last row', async () => {
    const sheet = makeSheet(8);
    const rowsHsn = Array.from({ length: 70 }, (_, i) => ({ hsn: `90${String(1000 + i)}`, rate: 18, taxable: 100000 + i, igst: 18000, cgst: 0, sgst: 0, totalTax: 18000 }));
    sheet.hsn = { mode: 'igst', rows: rowsHsn, total: { taxable: 9999900, igst: 1260000, cgst: 0, sgst: 0, totalTax: 1260000 } };
    const pdf = await render(sheet, PICS);
    expect(pdf.pages.length).toBeGreaterThanOrEqual(2);
    const seen = [];
    pdf.pages.forEach((p) => p.texts.filter((t) => /^90\d{4}$/.test(t.s)).sort((a, b) => a.y - b.y).forEach((t) => seen.push(t.s)));
    expect(seen).toEqual(rowsHsn.map((r) => r.hsn));
    expect(words(pdf).filter((s) => s === 'Tax Rate')).toHaveLength(1);
    checkPaging(pdf, sheet);
    const pg = pdf.pages.find((p, i) => i > 0 && p.texts.some((t) => /^90\d{4}$/.test(t.s)));
    const ys = pg.texts.filter((t) => /^90\d{4}$/.test(t.s)).map((t) => t.y).sort((a, b) => a - b);
    near(ys[1] - ys[0], pt(R.hsn.row), 0.1);
    near(ys[0] - band.headBottom, pt(R.hsn.cont), 0.1);
  }, 20000);

  it('never leaves the Total row and the words alone on a page: the last HSN row moves to the next page with them', async () => {
    const sheet = madeUpSheet({ lines: 8 }); // seven tax rows and three HSN rows: the HSN summary reaches the foot of page 1
    const pdf = await render(sheet, PICS);
    expect(pdf.pages).toHaveLength(2);
    const [p1, p2] = pdf.pages;
    const codes = sheet.hsn.rows.map((r) => r.hsn);
    const summary = (p) => p.texts.filter((t) => t.x < X(0.05) && t.y > wide(p).find((r) => r.y1 > one(p, 'Code').y).y1 && codes.includes(t.s)).map((t) => t.s);
    expect(summary(p1)).toEqual(codes.slice(0, -1));
    expect(summary(p2)).toEqual(codes.slice(-1));
    const row = p2.texts.find((t) => t.s === codes[codes.length - 1] && t.x < X(0.05));
    const headBottom = wide(p2).find((r) => r.y1 > one(p2, 'Code').y).y1; // this sheet has no IRN row and a taller company block than `band`
    near(row.y, headBottom + pt(R.hsn.cont), 0.1);
    near(one(p2, 'Total').y - row.y, pt(R.hsn.totalRule + R.hsn.totalBase), 0.1);
    near(one(p2, sheet.totals.words).y - one(p2, 'Total').y, pt(R.hsn.words), 0.1);
    checkPaging(pdf, sheet);
  });

  it('continues a long description on the next page between lines, never inside a line', async () => {
    const description = Array.from({ length: 330 }, (_, i) => `w${String(i).padStart(3, '0')}`).join(' ');
    const sheet = makeSheet(1, { lineOver: () => ({ description }) });
    const pdf = await render(sheet, PICS);
    expect(pdf.pages.length).toBeGreaterThanOrEqual(2);
    const joined = [];
    pdf.pages.forEach((p) => {
      p.texts.filter((t) => t.font === 'Helvetica-Oblique' && /^w\d{3}/.test(t.s)).sort((a, b) => a.y - b.y).forEach((t) => { joined.push(t.s); near(t.size, pt(R.items.descSize), 0.05); });
    });
    expect(joined.join(' ')).toBe(description);
    expect(words(pdf).filter((s) => s === 'Item 001 Bolt')).toHaveLength(1); // the name and S.N. only on the first page
    expect(all(pdf.pages[1], '1.')).toHaveLength(0);
    const second = pdf.pages[1].texts.filter((t) => /^w\d{3}/.test(t.s)).sort((a, b) => a.y - b.y)[0];
    near(second.y, band.headBottom + pt(R.items.pad + R.items.descBase), 0.1);
  }, 20000);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// variants
// ---------------------------------------------------------------------------------------------------------------------------------

describe('the optional parts', () => {
  it('prints no IRN, Ack. No. or Ack. Date without an e-invoice, closes the gap and draws no QR', async () => {
    const p = (await render(makeSheet(8, { noIrn: true }), PICS)).pages[0];
    for (const s of ['IRN', 'Ack.No.', 'Ack. Date']) expect(has(p, s)).toBe(false);
    expect(has(p, 'E-Invoice QR Code')).toBe(false);
    const ys = wide(p).map((r) => refY(r.y1));
    expect(ys.some((y) => Math.abs(y - 303.3) < 0.15)).toBe(false);
    expect(ys.some((y) => Math.abs(y - (339.4 - R.irn.h)) < 0.15)).toBe(true); // the heavy head rule moves up by the IRN row
    expect(ys.some((y) => Math.abs(y - (374.2 - R.irn.h)) < 0.15)).toBe(true);
    expect(p.images.filter((i) => Math.abs(i.w - pt(R.foot.qr)) < 0.3)).toHaveLength(0);
  });

  it('prints only a QR box, and no IRN row, when the e-invoice has a picture but no numbers', async () => {
    const p = (await render(makeSheet(8, { einvoice: { qr: PNG_URL } }), PICS)).pages[0];
    expect(has(p, 'IRN')).toBe(false);
    expect(has(p, 'E-Invoice QR Code')).toBe(true);
    expect(wide(p).map((r) => refY(r.y1)).some((y) => Math.abs(y - 303.3) < 0.15)).toBe(false);
  });

  it('prints an IRN row with only the parts it has', async () => {
    const p = (await render(makeSheet(8, { einvoice: { irn: 'abc123', ackNo: '', ackDate: '' } }), PICS)).pages[0];
    expect(has(p, 'IRN')).toBe(true);
    expect(has(p, 'abc123')).toBe(true);
    expect(has(p, 'Ack.No.')).toBe(true);
    expect(p.texts.filter((t) => t.y > band.party + 2 && t.y < band.irn && t.x > X(0.66) && !['Ack.No.', 'Ack. Date', ':'].includes(t.s))).toHaveLength(0);
  });

  it('draws no QR box without a readable QR picture: the Terms box widens to the second foot rule', async () => {
    const noPic = (await render(sheet8, { ...PICS, qr: undefined })).pages[0];
    const garbage = (await render(sheet8, { ...PICS, qr: Buffer.from('this is not a picture') })).pages[0];
    for (const p of [noPic, garbage]) {
      expect(has(p, 'E-Invoice QR Code')).toBe(false);
      const vs = vrules(p, 20).filter((v) => v.y1 > band.boxes - 1 && Math.abs(v.y2 - Fb) < 0.1);
      expect(vs).toHaveLength(1);
      near(vs[0].x1, X(R.foot.boxes[2]), 0.1);
      expect(p.images).toHaveLength(3); // the logo, the signature and the seal
      const terms = p.texts.filter((t) => t.x < X(R.foot.boxes[2]) && t.y > band.boxes + pt(R.foot.title) + 1 && t.y < Fb);
      expect(terms.some((t) => t.x + t.w > X(R.foot.boxes[1]))).toBe(true); // the terms use the room of the QR box
      terms.forEach((t) => expect(t.x + t.w).toBeLessThan(X(R.foot.boxes[2])));
    }
  });

  it('prints the order row only when there is an order or a note, and a second line for a date', async () => {
    const p = (await render(makeSheet(8, { meta: { orderNo: '', orderDate: '' } }), PICS)).pages[0];
    expect(has(p, 'Order No.')).toBe(false);
    expect(wide(p).map((r) => refY(r.y1)).some((y) => Math.abs(y - (374.2 - R.order.h)) < 0.15)).toBe(true);
    const p2 = (await render(makeSheet(8, { meta: { orderNo: 'PO-7', orderDate: '01-10-2026' } }), PICS)).pages[0];
    near(one(p2, 'Order Date').y, one(p2, 'Order No.').y + pt(R.order.pitch), 0.1);
    expect(has(p2, '01-10-2026')).toBe(true);
  });

  it('hides the BOX column and gives its width to Description', async () => {
    const p = (await render(makeSheet(8, { noBox: true }), PICS)).pages[0];
    expect(has(p, 'BOX')).toBe(false);
    const e = L.columns(false, false).edges;
    const xs = vrules(p, 20).filter((v) => Math.abs(v.y1 - band.headTop) < 0.3 && v.x1 > Fl + 1 && v.x1 < Fr - 1).map((v) => v.x1).sort((a, b) => a - b);
    const want = [e.desc.x0, e.hsn.x0, e.qty.x0, e.unit.x0, e.price.x0, e.amt.x0].map(X);
    expect(xs).toHaveLength(want.length);
    want.forEach((x) => expect(xs.some((v) => Math.abs(v - x) < 0.1), `a column rule at ${x}`).toBe(true));
    const qty = one(p, 'Qty.');
    near(qty.x + qty.w, X(e.qty.x1 - 0.0073), 0.1);
  });

  it('adds a Disc. column between Unit and Price, printing the discount only on the lines that have one', async () => {
    const sheet = makeSheet(8, { disc: true });
    expect(sheet.columns.discount).toBe(true);
    const p = (await render(sheet, PICS)).pages[0];
    const e = L.columns(true, true).edges;
    const disc = one(p, 'Disc.');
    near(disc.x + disc.w, X(e.disc.x1 - 0.0065), 0.1);
    near(all(p, '%').find((t) => Math.abs(t.y - (band.headTop + pt(R.head.base2))) < 0.05).y, band.headTop + pt(R.head.base2), 0.1);
    expect(disc.x).toBeGreaterThan(X(e.unit.x1));
    expect(disc.x + disc.w).toBeLessThan(X(e.price.x0));
    const withDisc = sheet.lines.filter((l) => l.discountPct).length;
    expect(withDisc).toBe(4);
    const fives = all(p, '5.00').filter((t) => t.x > X(e.disc.x0) && t.x + t.w <= X(e.disc.x1));
    expect(fives).toHaveLength(withDisc);
    fives.forEach((t) => near(t.x + t.w, X(e.disc.x1 - 0.0065), 0.15));
    expect(vrules(p, 20).filter((v) => Math.abs(v.y1 - band.headTop) < 0.3 && v.x1 > Fl + 1 && v.x1 < Fr - 1)).toHaveLength(8); // Description, HSN, BOX, Qty, Unit, Disc., Price and Amount
  });

  it('prints CGST and SGST rows and a six-column HSN summary on an intra-state invoice, IGST otherwise', async () => {
    const sheet = makeSheet(8, { interState: false });
    const intra = (await render(sheet, PICS)).pages[0];
    expect(sheet.taxRows.filter((r) => r.kind === 'tax').map((r) => r.label)).toEqual(['Add : CGST @ 9.00 %', 'Add : SGST @ 9.00 %']);
    expect(has(intra, 'CGST')).toBe(true);
    expect(has(intra, 'SGST')).toBe(true);
    expect(has(intra, 'IGST')).toBe(false);
    expect(all(intra, '9.00')).toHaveLength(2);
    for (const h of ['CGST Amt.', 'SGST Amt.', 'Total Tax', 'Taxable Amt.']) expect(has(intra, h)).toBe(true);
    expect(has(intra, 'IGST Amt.')).toBe(false);
    const head = intra.texts.filter((t) => Math.abs(t.y - one(intra, 'Tax Rate').y) < 0.05).sort((a, b) => a.x - b.x);
    for (let i = 1; i < head.length; i++) expect(head[i - 1].x + head[i - 1].w).toBeLessThan(head[i].x);
    expect(has(page1, 'IGST Amt.')).toBe(true);
    expect(has(page1, 'CGST Amt.')).toBe(false);
  });

  it('prints a charge, a "less" row with (-) before its amount, and a label of another shape whole', async () => {
    const sheet = makeSheet(8, { charges: 12500, extraDiscount: 5000 });
    expect(sheet.taxRows.map((r) => r.label)).toContain('Add : Freight');
    expect(sheet.taxRows.map((r) => r.label)).toContain('Less : Discount');
    const p = (await render(sheet, PICS)).pages[0];
    const f = flow(sheet);
    const freight = sheet.taxRows.findIndex((r) => r.label === 'Add : Freight');
    const fy = f.itemsEnd + pt(R.tax.first + (freight + 1) * R.tax.pitch);
    expect(p.texts.filter((t) => Math.abs(t.y - fy) < 0.05).map((t) => t.s)).toEqual(['Add', ':', 'Freight', '125.00']);
    const less = sheet.taxRows.findIndex((r) => r.label === 'Less : Discount');
    const ly = f.itemsEnd + pt(R.tax.first + (less + 1) * R.tax.pitch);
    const lessRow = p.texts.filter((t) => Math.abs(t.y - ly) < 0.05);
    expect(lessRow.map((t) => t.s)).toEqual(['Less', ':', 'Discount', '(-)50.00']);
    near(lessRow[3].x + lessRow[3].w, X(1 - 0.012), 0.15);
    expect(all(p, '@')).toHaveLength(1); // only the IGST row has a rate

    const odd = makeSheet(8);
    odd.taxRows = [{ kind: 'charge', op: 'add', label: 'Packing for the whole consignment', amount: 100 }];
    const q = (await render(odd, PICS)).pages[0];
    const whole = one(q, 'Packing for the whole consignment');
    near(whole.x, X(0.3042), 0.1);
  });

  it('prints the label and the colon of a meta row whose value is empty, and nothing after it', async () => {
    const p = (await render(makeSheet(8, { meta: { vehicleNo: '', transport: '' } }), PICS)).pages[0];
    for (const label of ['Vehicle No.', 'Transport']) {
      const lt = one(p, label);
      expect(p.texts.filter((t) => Math.abs(t.y - lt.y) < 0.05 && t.x >= lt.x).map((t) => t.s)).toEqual([label, ':']);
    }
  });

  it('prints no time or GR/RR date when there is none, and no Input Tax Credit note without one', async () => {
    const sheet = makeSheet(8, { meta: { time: '', grRrDate: '' } });
    sheet.itcNote = null;
    const p = (await render(sheet, PICS)).pages[0];
    expect(p.texts.some((t) => t.s.startsWith('( 04'))).toBe(false);
    expect(p.texts.some((t) => t.s.startsWith('/'))).toBe(false);
    expect(p.texts.some((t) => t.s.includes('Input Tax Credit'))).toBe(false);
    expect(has(p, '21-10-2026')).toBe(true);
  });

  it('prints a credit note: its title, its number label and the "against" note on the order row', async () => {
    const sheet = makeSheet(8, { kind: 'credit_note', meta: { orderNo: '', orderDate: '', againstNote: 'Against Invoice No. 1001/2026-27 dated 21-10-2026' } });
    expect(sheet.title).toBe('CREDIT NOTE');
    const p = (await render(sheet, PICS)).pages[0];
    expect(has(p, 'CREDIT NOTE')).toBe(true);
    expect(has(p, 'TAX INVOICE')).toBe(false);
    expect(has(p, 'Credit Note No.')).toBe(true);
    expect(has(p, 'Invoice No.')).toBe(false);
    const note = one(p, 'Against Invoice No. 1001/2026-27 dated 21-10-2026');
    near(note.x, X(0.009), 0.1);
    near(note.y, band.irn + pt(R.order.base), 0.1);
    const title = one(p, 'CREDIT NOTE');
    near(title.x + title.w / 2, X(R.company.titleCentre), 0.3);
  });

  it('prints a bill of supply without tax rows or HSN summary: Grand Total, then the amount in words', async () => {
    const sheet = makeSheet(8, { bos: true, noIrn: true });
    expect(sheet.taxRows.filter((r) => r.kind === 'tax')).toHaveLength(0);
    expect(sheet.hsn).toBeNull();
    const pdf = await render(sheet, PICS);
    const p = pdf.pages[0];
    expect(pdf.pages).toHaveLength(1);
    expect(has(p, 'BILL OF SUPPLY')).toBe(true);
    for (const s of ['IGST', 'CGST', 'Tax Rate', 'Total', 'Add', 'Less']) expect(has(p, s)).toBe(false);
    const gt = one(p, 'Grand Total');
    const w = one(p, sheet.totals.words);
    expect(w.y).toBeGreaterThan(gt.y);
    checkPaging(pdf, sheet);
  });

  it('prints the copy label it is given, "Original Copy" when it is given none', async () => {
    const sheet = makeSheet(1);
    delete sheet.copyLabel;
    expect(has((await render(sheet, {})).pages[0], 'Original Copy')).toBe(true);
    const p2 = (await render({ ...makeSheet(1), copyLabel: 'Duplicate Copy' }, {})).pages[0];
    expect(has(p2, 'Duplicate Copy')).toBe(true);
    expect(has(p2, 'Original Copy')).toBe(false);
  });

  it('prints no bank line when there is none, and never invents one', async () => {
    const pdf = await render(makeSheet(8, { bankLine: '' }), PICS);
    const p = pdf.pages[0];
    expect(has(p, 'Bank Details')).toBe(false);
    expect(p.texts.some((t) => /bank|account no|ifsc/i.test(t.s))).toBe(false);
    checkPaging(pdf, makeSheet(8, { bankLine: '' }));
  });

  it('wraps a long bank line to at most three lines and grows the band by a line each', async () => {
    const sheet = makeSheet(8, { bankLine: Array.from({ length: 30 }, (_, i) => `ACCOUNT${i}`).join(' ') });
    const p = (await render(sheet, PICS)).pages[0];
    const texts = p.texts.filter((t) => Math.abs(t.x - X(R.bank.valueX)) < 0.1 && t.y < band.boxes && t.y > band.foot - pt(3 * R.bank.pitch));
    expect(texts.length).toBeGreaterThanOrEqual(2);
    expect(texts.length).toBeLessThanOrEqual(3);
    near(texts[1].y - texts[0].y, pt(R.bank.pitch), 0.1);
    texts.forEach((t) => expect(t.x + t.w).toBeLessThanOrEqual(Fr));
    const boxesTop = hrules(p, W * 0.99).map((r) => r.y1).sort((a, b) => a - b).slice(-2)[0];
    near(boxesTop, band.boxes, 0.1); // the boxes keep their height; the bank band grows upward
  });
});

describe('text that the paper cannot print, and text that is too long', () => {
  it('prints Tamil letters as "?" and the rupee sign as "Rs.", without failing', async () => {
    const sheet = makeSheet(8, { sellerName: 'ஆக்மி TRADERS', party: { name: 'அன்பு கடை' }, lineOver: (i) => (i === 0 ? { name: 'Bolt ₹ pack' } : {}), bankLine: 'வங்கி ACCOUNT 0001' });
    const pdf = await render(sheet, PICS);
    const texts = words(pdf);
    expect(texts).toContain('? TRADERS');
    expect(texts).toContain('Bolt Rs. pack');
    expect(texts).toContain('? ?');
    expect(texts).toContain('? ACCOUNT 0001');
    expect(texts.some((s) => /[^\x20-\x7e\u00a0-\u00ff]/.test(s))).toBe(false);
  });

  it('keeps a very long company name and address, long party names and a long terms list inside the frame', async () => {
    const sheet = makeSheet(8, {
      sellerName: 'THE VERY LONG NAMED TRADING AND MANUFACTURING COMPANY OF SAMPLE AND EXAMPLE PRIVATE LIMITED (A GOVERNMENT RECOGNISED EXPORT HOUSE)',
      longSeller: Array.from({ length: 6 }, (_, i) => `Address line ${i + 1} of the seller with many words in it to make it long, ${'word '.repeat(12)}`),
      party: { name: 'A BUYER WITH AN EXTREMELY LONG REGISTERED NAME PRIVATE LIMITED AND COMPANY', addressLines: Array.from({ length: 7 }, (_, i) => `Buyer address line ${i + 1} ${'long '.repeat(14)}`) },
      terms: Array.from({ length: 40 }, (_, i) => `${i + 1}. A term and condition that is quite long and wraps over the width of the box ${i}`),
      bankLine: 'BANK '.repeat(120),
    });
    const pdf = await render(sheet, PICS);
    checkPaging(pdf, sheet);
    const p = pdf.pages[0];
    const rules = hrules(p, W * 0.99).map((r) => refY(r.y1));
    expect(rules.some((y) => y > 113.4 && y < 200)).toBe(true); // the company block grew
    const nameTexts = p.texts.filter((t) => t.font === 'Helvetica-Bold' && t.size > pt(10.5) && refY(t.y) < 100 && t.s !== 'TAX INVOICE');
    expect(nameTexts.length).toBeGreaterThanOrEqual(1);
    expect(nameTexts.length).toBeLessThanOrEqual(3);
    const sorted = [...rules].sort((a, b) => a - b);
    expect(frame.h / S - sorted[sorted.length - 2]).toBeLessThanOrEqual(215.1); // the boxes grow to 215 at most
    expect(p.texts.some((t) => t.x < X(R.foot.boxes[1]) && t.s.endsWith('...'))).toBe(true); // and the terms that still do not fit end with "..."
  }, 20000);

  it('shrinks and then clips a value wider than its cell instead of running into the next column', async () => {
    const sheet = makeSheet(3, { lineOver: (i) => (i === 0 ? { hsn: '1234567890123456789012', unit: 'Kilogram-Units-Long', box: 'BOX-NUMBER-LONG-TEXT', unitPrice: 99999999999 } : {}) });
    const p = (await render(sheet, PICS)).pages[0];
    const e = L.columns(true, false).edges;
    const cells = p.texts.filter((t) => Math.abs(t.y - one(p, 'Item 001 Bolt').y) < 0.05).sort((a, b) => a.x - b.x);
    for (let i = 1; i < cells.length; i++) expect(cells[i - 1].x + cells[i - 1].w, `${cells[i - 1].s} against ${cells[i].s}`).toBeLessThanOrEqual(cells[i].x + 0.01);
    cells.forEach((t) => { expect(t.x).toBeGreaterThanOrEqual(Fl); expect(t.x + t.w).toBeLessThanOrEqual(X(e.amt.x1)); });
  });

  it('wraps a charge named in the HSN summary inside its column: it stops before the Tax Rate column and no word is lost', async () => {
    const name = 'Packing, forwarding and loading';
    const sheet = makeSheet(8, { charges: 12500 });
    sheet.hsn.rows[sheet.hsn.rows.length - 1].hsn = name;
    const pdf = await render(sheet, PICS);
    const nameWords = new Set(name.split(' '));
    const parts = pdf.pages.flatMap((p) => p.texts).filter((x) => Math.abs(x.x - X(0.009)) < 0.05 && x.s.split(' ').every((w) => nameWords.has(w)));
    expect(parts.map((x) => x.s).join(' ')).toBe(name);
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((x) => expect(x.x + x.w).toBeLessThan(X(0.087)));
    // the wrapped last row stays with the Total row: they stand on the same page, the name above the Total
    const lastPage = pdf.pages.find((p) => has(p, 'Total'));
    const total = one(lastPage, 'Total');
    expect(lastPage.texts.filter((x) => parts.includes(x) && x.y < total.y).length).toBeGreaterThan(0);
  });

  it('continues the amount in words on a second line when it is longer than the frame (crores with paise)', async () => {
    const sheet = makeSheet(8);
    sheet.totals = { ...sheet.totals, words: 'Rupees Seventeen Crore Seventeen Lakh Seventeen Thousand One Hundred Seventy One and Seventy One Paise Only' };
    const pdf = await render(sheet, PICS);
    const parts = pdf.pages.flatMap((p) => p.texts).filter((x) => Math.abs(x.x - X(0.009)) < 0.05 && x.font === 'Helvetica-Bold' && /^(Rupees|Seventeen|Crore|Lakh|Thousand|One|Hundred|Seventy|and|Paise|Only)/.test(x.s));
    expect(parts.map((x) => x.s).join(' ')).toBe(sheet.totals.words);
    expect(parts).toHaveLength(2);
    parts.forEach((x) => expect(x.x + x.w).toBeLessThanOrEqual(Fr + 0.01));
  });
});

describe('ordinary long text keeps every word (the paper shows all of it, so the PDF must too)', () => {
  const wordList = (strings) => strings.flatMap((s) => s.split(/\s+/)).filter(Boolean).sort();
  /** the words printed in the terms box of page 1 (under its title, in the terms column) */
  const termsWords = (p) => {
    const title = one(p, 'Terms & Conditions');
    return p.texts.filter((t) => t.y > title.y + 0.5 && Math.abs(t.x - X(R.foot.termsLeft)) < 0.05).map((t) => t.s);
  };
  const CLAUSES = [
    'E.& O.E.',
    '1. Goods once sold will not be taken back or exchanged unless the seller agrees in writing within seven days of delivery.',
    '2. Payment is due within thirty days of the date of the invoice; interest at eighteen percent a year is charged on any late payment.',
    '3. The seller is not responsible for loss or damage in transit; the buyer must make the claim with the carrier on the day of receipt.',
    '4. Any dispute about the quality of the goods must be notified in writing within three days of delivery together with a photograph.',
    '5. Warranty, where it is given, is the maker\'s warranty and is limited to repair or replacement of the part found faulty.',
    '6. Cheques returned unpaid will attract a charge, and the goods supplied against them remain the property of the seller until paid.',
    '7. Prices are ex-godown and exclude freight, loading, insurance and any tax that the law adds after the date of this invoice.',
  ];

  for (const [name, noIrn] of [['with the e-invoice QR box (a narrow terms column)', false], ['without the QR box', true]]) {
    it(`prints all eight clauses and the jurisdiction sentence ${name}`, async () => {
      const sheet = makeSheet(8, { terms: CLAUSES, noIrn });
      expect(CLAUSES.join(' ').length).toBeGreaterThan(850);
      const p = (await render(sheet, PICS)).pages[0];
      const printed = termsWords(p);
      expect(printed.some((s) => s.includes('...'))).toBe(false);
      expect(wordList(printed)).toEqual(wordList([...CLAUSES, "Subject to 'Testville' Jurisdiction only."]));
      expect(has(p, 'Item 008 Bolt')).toBe(true); // the body kept its room
    });
  }

  it('does not drop the last terms line when the box is exactly as tall as the lines need (no floating-point rounding down)', async () => {
    const terms = [
      'E.& O.E.',
      '1. Goods once sold will not be taken back or exchanged under any circumstances whatsoever.',
      '2. Interest @ 18% p.a. will be charged if the payment is not made within the stipulated time.',
      "3. All disputes are subject to the jurisdiction of the courts at the seller's city only.",
      "4. Goods are dispatched at the buyer's risk; the company is not responsible for loss or damage in transit; any claim must be made with the carrier within seven days of receipt.",
      '5. Warranty is given by the manufacturer only and is void if the seal is broken, the serial number is removed or the product is used with an unsuitable supply.',
      '6. Cheques must be drawn in favour of the company and crossed A/C payee only; a charge of Rs 500 applies for every dishonoured cheque.',
      '7. Prices are ex-godown and exclusive of packing, freight and insurance unless stated otherwise in the order.',
    ];
    const sheet = madeUpSheet({ lines: 8 });
    sheet.terms = terms;
    const p = (await render(sheet, {})).pages[0];
    const printed = termsWords(p);
    expect(printed.some((s) => s.includes('...'))).toBe(false);
    expect(wordList(printed)).toEqual(wordList([...terms, `Subject to '${sheet.jurisdiction}' Jurisdiction only.`]));
  });

  it('keeps the jurisdiction sentence when the terms are so long that they are clipped', async () => {
    const terms = Array.from({ length: 60 }, (_, i) => `${i + 1}. A term and condition that is quite long and wraps over the width of the box ${i}`);
    const p = (await render(makeSheet(8, { terms }), PICS)).pages[0];
    const printed = termsWords(p);
    expect(printed.some((s) => s.endsWith('...'))).toBe(true);
    expect(printed[printed.length - 1]).toBe("Subject to 'Testville' Jurisdiction only.");
    const top = Math.min(...p.texts.filter((t) => /^Item 00\d Bolt$/.test(t.s)).map((t) => refY(t.y)));
    expect(top).toBeGreaterThan(0);
    // even then the foot leaves the table head its 150 reference points of body
    const foot = p.texts.find((t) => t.s === 'Terms & Conditions');
    const headBottom = Math.max(...p.texts.filter((t) => t.s === 'Description of Goods').map((t) => refY(t.y))) + R.head.h;
    expect(refY(foot.y) - headBottom).toBeGreaterThanOrEqual(150 - 1);
  });

  it('breaks a long Order No. and a long note over lines inside the frame instead of running off the page', async () => {
    const orderNo = 'PO/2026-27/HO/PROJECT-ALPHA/0042 dated 10-12-2026 against the rate contract for the supply of fasteners and fittings to all regional stores';
    const note = 'Against our letter of intent and the delivery schedule agreed with your purchase department; ' + 'deliver to the stores gate only and send the bill in triplicate. '.repeat(2);
    const sheet = makeSheet(8, { meta: { orderNo, orderDate: '10-12-2026', againstNote: note } });
    const pdf = await render(sheet, PICS);
    const p = pdf.pages[0];
    for (const t of p.texts) expect(t.x + t.w, `"${t.s}" runs off the frame`).toBeLessThanOrEqual(Fr + 0.2);
    // the order rows stand between the IRN row and the table head; their words are exactly the labels, the number, the date and the note
    const headTop = one(p, 'S.N.').y - pt(R.head.base1);
    const zone = p.texts.filter((t) => t.y > band.irn && t.y < headTop).map((t) => t.s);
    expect(wordList(zone)).toEqual(wordList(['Order No.', ':', orderNo, 'Order Date', ':', '10-12-2026', note]));
    expect(headTop).toBeGreaterThan(band.headTop + pt(11.9 * 2)); // the table head moved down to make room for the extra lines
    checkPaging(pdf, sheet);
  });

  it('continues a long Payment Terms and a long Transport over lines instead of clipping them, and the rows below move down', async () => {
    const paymentTerms = '50% advance and the balance against delivery within 15 days of the date of the invoice, by cheque or transfer';
    const transport = 'Shree Maruti Courier and Logistics Private Limited, Chennai Branch Office';
    const sheet = makeSheet(8, { meta: { paymentTerms, transport } });
    const p = (await render(sheet, PICS)).pages[0];
    for (const t of p.texts) expect(t.x + t.w, `"${t.s}" runs off the frame`).toBeLessThanOrEqual(Fr + 0.2);
    expect(p.texts.some((t) => t.s.endsWith('...'))).toBe(false);
    const right = p.texts.filter((t) => Math.abs(t.x - X(R.meta.right.v)) < 0.05 && t.y > band.company && t.y < band.meta + pt(60)).map((t) => t.s);
    expect(wordList(right.filter((s) => s !== 'KA01AB0001' && s !== 'Testville' && s !== '123456789012'))).toEqual(wordList([paymentTerms, transport]));
    // five rows of one line make the 71.3 band; every line more than five in the right column (its left column is one line a row) adds a pitch to it, and the Billed to box moves down by as much
    expect(right.length).toBeGreaterThan(5 + 2);
    const billed = one(p, 'Billed to');
    near(billed.y - (band.company + pt(R.meta.h + R.party.head)), pt(R.meta.pitch) * (right.length - 5), 0.6);
    // the GR/RR date still follows its number on the same line
    const gr = one(p, 'D123456');
    expect(p.texts.some((t) => t.s === '/21-10-2026' && Math.abs(t.y - gr.y) < 0.05)).toBe(true);
  });

  it('breaks an Order No. that is one unbroken run of 120 characters inside the frame', async () => {
    const orderNo = 'ORD'.repeat(40);
    const p = (await render(makeSheet(8, { meta: { orderNo } }), PICS)).pages[0];
    for (const t of p.texts) expect(t.x + t.w, `"${t.s}" runs off the frame`).toBeLessThanOrEqual(Fr + 0.2);
    const printed = p.texts.filter((t) => t.y > band.irn && t.y < band.headTop + pt(60) && /^[ORD]+$/.test(t.s)).map((t) => t.s).join('');
    expect(printed).toBe(orderNo);
  });

  it('prints a 12-character unit whole (the unit column is the narrowest)', async () => {
    const p = (await render(makeSheet(3, { lineOver: (i) => (i === 0 ? { unit: 'Running Mtr' } : {}) }), PICS)).pages[0];
    const t = one(p, 'Running Mtr');
    const e = L.columns(true, false).edges;
    expect(t.x + t.w).toBeLessThanOrEqual(X(e.unit.x1) + 0.01);
    expect(p.texts.some((x) => x.s.endsWith('...'))).toBe(false);
  });
});

describe('pictures', () => {
  it('stores each picture once even when it is drawn on every page', async () => {
    const buf = await supplierPdf(makeSheet(60), PICS);
    const pdf = readPdf(buf);
    expect(pdf.pages.length).toBeGreaterThanOrEqual(3);
    pdf.pages.forEach((p) => expect(p.images).toHaveLength(4));
    expect((buf.toString('latin1').match(/\/Subtype \/Image/g) || []).length).toBe(4);
  }, 20000);

  it('leaves out a picture that cannot be read, without failing the PDF', async () => {
    const junk = { logo: Buffer.from('not a picture'), qr: Buffer.alloc(0), sign: Buffer.from([1, 2, 3]), seal: null };
    const pdf = await render(sheet8, junk);
    expect(pdf.pages).toHaveLength(1);
    expect(pdf.pages[0].images).toHaveLength(0);
    expect(has(pdf.pages[0], 'E-Invoice QR Code')).toBe(false);
    expect(has(pdf.pages[0], 'Authorised Signatory')).toBe(true);
    expect((await render(sheet8)).pages[0].images).toHaveLength(0);
  });

  it('fits a tall signature picture inside its box, keeping its shape', async () => {
    const p = (await render(sheet8, { ...PICS, sign: solidPng(50, 200, [0, 0, 100]) })).pages[0];
    const img = p.images.filter((i) => i.y > band.boxes && Math.abs(i.w - pt(R.foot.qr)) > 0.3).find((i) => i.h > i.w * 2);
    expect(img, 'the tall picture').toBeTruthy();
    near(img.h / img.w, 4, 0.05);
    expect(img.x + img.w).toBeLessThanOrEqual(Fr);
    expect(img.y + img.h).toBeLessThanOrEqual(one(p, 'Authorised Signatory').y);
  });
});

describe('numbers as printed', () => {
  it('prints quantities with two decimals, three when the quantity has them, in Indian grouping', () => {
    expect(qtyText(8)).toBe('8.00');
    expect(qtyText(1250.5)).toBe('1,250.50');
    expect(qtyText(2.125)).toBe('2.125');
    expect(qtyText(0)).toBe('0.00');
    expect(qtyText(undefined)).toBe('0.00');
    expect(qtyText(1234567)).toBe('12,34,567.00');
    expect(qtyText('3')).toBe('3.00');
  });

  it('prints money in Indian grouping with the amounts right-aligned in one column', async () => {
    const sheet = makeSheet(3, { lineOver: (i) => ({ qty: 1, unitPrice: [100, 123456789, 5][i], hsn: HSNS[0] }) });
    const p = (await render(sheet, PICS)).pages[0];
    const e = L.columns(true, false).edges;
    for (const s of ['1.00', '12,34,567.89', '0.05']) {
      const t = all(p, s).find((x) => x.x > X(e.amt.x0));
      expect(t, s).toBeTruthy();
      near(t.x + t.w, X(e.amt.x1 - 0.012), 0.15);
    }
  });

  it('reads back in order: the header first, the foot last', () => {
    const order = readingOrder(page1, 1.2);
    const at = (s) => order.indexOf(s);
    expect(at('GSTIN')).toBeLessThan(at('Invoice No.'));
    expect(at('Invoice No.')).toBeLessThan(at('Billed to'));
    expect(at('Billed to')).toBeLessThan(at('S.N.'));
    expect(at('S.N.')).toBeLessThan(at('Grand Total'));
    expect(at('Grand Total')).toBeLessThan(at('Bank Details'));
    expect(at('Bank Details')).toBeLessThan(at('Terms & Conditions'));
    expect(rows(page1).length).toBeGreaterThan(30);
  });
});

describe('sheets made by the shared fixture (the contract as built)', () => {
  const variants = [
    ['8 lines, CGST + SGST', { lines: 8 }],
    ['1 line', { lines: 1 }],
    ['40 lines, IRN, QR, BOX, discount', { lines: 40, irn: true, qr: true, box: true, discount: true, interState: true }],
    ['120 lines with a serial-number line under each item', { lines: 120, description: true }],
    ['a 2000-character description', { lines: 2, description: 2000 }],
    ['long names and address, a charge and a discount', { lines: 12, long: true, charges: 5055, extraDiscount: 10000 }],
    ['a credit note', { lines: 8, kind: 'credit_note', irn: true }],
    ['a delivery challan', { lines: 8, kind: 'challan' }],
    ['a bill of supply', { lines: 8, bos: true }],
    ['a Tamil buyer name', { lines: 8, tamil: true }],
  ];
  for (const [name, o] of variants) {
    it(`lays out ${name} without breaking a rule of paging`, async () => {
      const sheet = madeUpSheet(o);
      const pdf = await render(sheet, PICS);
      checkPaging(pdf, sheet);
    }, 30000);
  }
});

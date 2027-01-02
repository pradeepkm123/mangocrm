import { describe, it, expect } from 'vitest';
import PDFDocument from 'pdfkit';
import { F, printable, wrapLines, fit, textAt, hline, vline, drawRupee, drawPicture, inr, plain, dmy, tallyDate, collect } from '../src/modules/billing-plus/pdf-kit.js';
import { readPdf, hrules, vrules, rows, readingOrder, findText } from './pdf-read.js';
import { solidPng as png } from './png-fixture.js';

const newDoc = () => new PDFDocument({ size: 'A4', margin: 0 });
/** Draw with the kit, end the document, read it back. */
async function drawn(fn, make = newDoc) {
  const doc = make();
  fn(doc);
  const buf = await collect(doc);
  return { buf, ...readPdf(buf) };
}
const near = (a, b, tol = 0.05) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol);

describe('readPdf', () => {
  it('reads the page size, the text with its place, and the rules', async () => {
    const { pages } = await drawn((doc) => {
      textAt(doc, 'Hello World', 50, 100, { font: F.b, size: 12 });
      hline(doc, 20, 10, 200, 0.5);
      doc.rect(30, 40, 100, 50).stroke();
    });
    expect(pages).toHaveLength(1);
    near(pages[0].width, 595.28, 0.01); near(pages[0].height, 841.89, 0.01);
    const [t] = pages[0].texts;
    expect(t.s).toBe('Hello World');
    expect(t.font).toBe('Helvetica-Bold');
    near(t.x, 50); near(t.y, 100); near(t.size, 12);
    expect(pages[0].rules).toHaveLength(5); // one line and the four sides of the rectangle
    expect(hrules(pages[0]).map((r) => r.y1)).toEqual([20, 40, 90]);
    expect(vrules(pages[0]).map((r) => r.x1)).toEqual([30, 130]);
  });

  it('follows pages in order and a transformed drawing to where it lands', async () => {
    const { pages } = await drawn((doc) => {
      textAt(doc, 'first', 40, 60);
      doc.addPage({ size: 'A4', margin: 0 });
      textAt(doc, 'second', 41, 61);
      doc.save().translate(100, 200).scale(0.5).moveTo(0, 0).lineTo(100, 0).lineWidth(2).stroke().restore();
    });
    expect(pages.map((p) => p.texts.map((t) => t.s))).toEqual([['first'], ['second']]);
    const r = pages[1].rules[0];
    expect([r.x1, r.y1, r.x2, r.y2]).toEqual([100, 200, 150, 200]);
    near(r.w, 1);
  });

  it('gives rows in reading order', async () => {
    const { pages } = await drawn((doc) => {
      textAt(doc, 'right', 300, 100); textAt(doc, 'left', 50, 100.3); textAt(doc, 'below', 60, 120); textAt(doc, 'top', 70, 50);
    });
    expect(rows(pages[0]).map((r) => r.map((t) => t.s))).toEqual([['top'], ['left', 'right'], ['below']]);
    expect(readingOrder(pages[0])).toEqual(['top', 'left', 'right', 'below']);
    expect(findText(pages[0], 'left')).toHaveLength(1);
  });
});

describe('textAt', () => {
  it('stands the text on the baseline asked for, at any size', async () => {
    const { pages } = await drawn((doc) => {
      textAt(doc, 'A', 20, 100, { size: 9.5 });
      textAt(doc, 'B', 40, 100, { size: 19.4, font: F.b });
      textAt(doc, 'C', 80, 100, { size: 7.3, font: F.i });
    });
    for (const t of pages[0].texts) near(t.y, 100);
    expect(pages[0].texts.map((t) => t.font)).toEqual(['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique']);
  });

  it('aligns left, right and centre inside a box, and on a point when there is no width', async () => {
    const { pages } = await drawn((doc) => {
      textAt(doc, '12,345.00', 100, 100, { align: 'right', width: 80 });
      textAt(doc, 'Centre', 100, 120, { align: 'center', width: 80, font: F.b, size: 11 });
      textAt(doc, 'Ends here', 300, 140, { align: 'right' });
      textAt(doc, 'Middle', 300, 160, { align: 'center' });
      textAt(doc, 'Left', 100, 180, { width: 80 });
    });
    const by = Object.fromEntries(pages[0].texts.map((t) => [t.s, t]));
    near(by['12,345.00'].x + by['12,345.00'].w, 180);
    near(by.Centre.x + by.Centre.w / 2, 140);
    near(by['Ends here'].x + by['Ends here'].w, 300);
    near(by.Middle.x + by.Middle.w / 2, 300);
    near(by.Left.x, 100);
  });

  it('draws a name in Tamil as "?" and the rupee sign as "Rs.", and nothing for an empty text', async () => {
    const { pages } = await drawn((doc) => {
      textAt(doc, 'தமிழ் Traders', 20, 50);
      textAt(doc, '\u20b91,000', 20, 70);
      expect(textAt(doc, '', 20, 90)).toBe(0);
      expect(textAt(doc, null, 20, 90)).toBe(0);
      textAt(doc, 'two\nlines', 20, 110);
    });
    expect(pages[0].texts.map((t) => t.s)).toEqual(['? Traders', 'Rs.1,000', 'two lines']);
    expect(printable('தமிழ்தமிழ்')).toBe('?');
    expect(printable('a\u200bb')).toBe('ab');
    expect(printable(undefined)).toBe('');
  });

  it('underlines with a rule of its own under the text', async () => {
    const { pages } = await drawn((doc) => { textAt(doc, ' TAX INVOICE ', 100, 100, { font: F.b, size: 12, underline: true }); });
    const [t] = pages[0].texts;
    const [r] = hrules(pages[0]);
    near(r.x1, t.x); near(r.x2, t.x + t.w); expect(r.y1).toBeGreaterThan(100);
  });
});

describe('wrapLines and fit', () => {
  const doc = newDoc();
  const width = (s, font = F.r, size = 9.5) => doc.font(font).fontSize(size).widthOfString(s);

  it('wraps at the width, keeps lines typed, and never cuts a word that fits', () => {
    const lines = wrapLines(doc, 'Ground floor, Old No 9 New No 15 Street Extension\nSecond line', 120, F.r, 9.5);
    expect(lines.length).toBeGreaterThan(2);
    for (const l of lines) expect(width(l)).toBeLessThanOrEqual(120.001);
    expect(lines.join(' ')).toContain('Second line');
    expect(lines.join(' ').replace(/\s+/g, ' ')).toBe('Ground floor, Old No 9 New No 15 Street Extension Second line');
  });

  it('breaks a word wider than the box by letters and always gives one line', () => {
    const lines = wrapLines(doc, 'X'.repeat(80), 60, F.r, 9.5);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe('X'.repeat(80));
    for (const l of lines) expect(width(l)).toBeLessThanOrEqual(60.001);
    expect(wrapLines(doc, '', 60, F.r, 9.5)).toEqual(['']);
    expect(wrapLines(doc, 'தமிழ் name', 60, F.r, 9.5)).toEqual(['? name']);
  });

  it('accepts the short face names', () => {
    expect(wrapLines(doc, 'some words here', 1000, 'b', 10)).toEqual(['some words here']);
  });

  it('clips with "..." only when the text is too wide', () => {
    expect(fit(doc, 'Short', 200, F.r, 9.5)).toBe('Short');
    const clipped = fit(doc, 'A very long company name that does not fit the box at all', 90, F.b, 9.5);
    expect(clipped.endsWith('...')).toBe(true);
    expect(width(clipped, F.b)).toBeLessThanOrEqual(90);
    expect(clipped.length).toBeGreaterThan(5);
    expect(fit(doc, 'abc', 2, F.r, 9.5)).toBe('');
    expect(fit(doc, 'தமிழ் abc', 200, F.r, 9.5)).toBe('? abc');
  });
});

describe('rules, the rupee sign and pictures', () => {
  it('draws horizontal and vertical rules of the width asked for, and leaves the drawing state alone', async () => {
    const { pages } = await drawn((doc) => {
      doc.lineWidth(3);
      hline(doc, 100.25, 28, 567.3, 0.8);
      vline(doc, 200.5, 50, 400, 0.45);
      doc.moveTo(0, 0).lineTo(10, 0).stroke(); // the caller's own width is still 3
    });
    const [h] = hrules(pages[0], 100);
    const [v] = vrules(pages[0], 100);
    expect([h.x1, h.y1, h.x2, h.y2]).toEqual([28, 100.25, 567.3, 100.25]);
    near(h.w, 0.8, 0.001);
    expect([v.x1, v.y1, v.x2, v.y2]).toEqual([200.5, 50, 200.5, 400]);
    near(v.w, 0.45, 0.001);
    expect(pages[0].rules.find((r) => r.x2 === 10).w).toBe(3);
  });

  it('draws the rupee sign as a vector and gives its width', async () => {
    let w = 0;
    const { pages } = await drawn((doc) => { w = drawRupee(doc, 100, 200, 10); });
    near(w, 6.2, 1e-9);
    expect(pages[0].texts).toHaveLength(0);
    expect(pages[0].rules.length + pages[0].curves).toBeGreaterThanOrEqual(3);
    for (const r of pages[0].rules) { expect(r.x1).toBeGreaterThanOrEqual(99.9); expect(r.x2).toBeLessThanOrEqual(107); expect(r.y1).toBeGreaterThan(190); expect(r.y2).toBeLessThan(200.1); }
  });

  it('fits a picture inside its box without changing its shape, centred', async () => {
    const wide = png(200, 100); // twice as wide as tall
    const tall = png(40, 160);
    const { pages } = await drawn((doc) => {
      expect(drawPicture(doc, wide, { x: 10, y: 20, w: 100, h: 100 })).toEqual({ x: 10, y: 45, w: 100, h: 50 });
      expect(drawPicture(doc, tall, { x: 200, y: 20, w: 100, h: 80 })).toEqual({ x: 240, y: 20, w: 20, h: 80 });
      expect(drawPicture(doc, wide, { x: 300, y: 300, w: 400, h: 400 }, { multiply: true })).toEqual({ x: 300, y: 400, w: 400, h: 200 }); // a small picture is enlarged to fit
    });
    expect(pages[0].images).toEqual([{ x: 10, y: 45, w: 100, h: 50 }, { x: 240, y: 20, w: 20, h: 80 }, { x: 300, y: 400, w: 400, h: 200 }]);
  });

  it('leaves a picture out, not the document, when the bytes are not a picture or the box is empty', async () => {
    const { buf, pages } = await drawn((doc) => {
      expect(drawPicture(doc, Buffer.from('this is not a picture at all'), { x: 0, y: 0, w: 50, h: 50 })).toBeNull();
      expect(drawPicture(doc, null, { x: 0, y: 0, w: 50, h: 50 })).toBeNull();
      expect(drawPicture(doc, png(10, 10), { x: 0, y: 0, w: 0, h: 50 })).toBeNull();
      textAt(doc, 'still here', 10, 20);
    });
    expect(buf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pages[0].images).toHaveLength(0);
    expect(pages[0].texts.map((t) => t.s)).toEqual(['still here']);
  });

  it('stores a picture once when it is drawn on several pages', async () => {
    const logo = png(60, 30);
    const { buf, pages } = await drawn((doc) => {
      for (let i = 0; i < 3; i++) { if (i) doc.addPage({ size: 'A4', margin: 0 }); drawPicture(doc, logo, { x: 20, y: 20, w: 60, h: 30 }); }
    });
    expect(pages.map((p) => p.images.length)).toEqual([1, 1, 1]);
    expect((buf.toString('latin1').match(/\/Subtype \/Image/g) || []).length).toBe(1);
  });
});

describe('money and dates', () => {
  it('groups rupees the Indian way with two decimals', () => {
    expect(inr(123456789)).toBe('12,34,567.89');
    expect(inr(0)).toBe('0.00');
    expect(inr(5)).toBe('0.05');
    expect(inr(99)).toBe('0.99');
    expect(inr(100000)).toBe('1,000.00');
    expect(inr(123456)).toBe('1,234.56');
    expect(inr(12345678)).toBe('1,23,456.78');
    expect(inr(1234567890123)).toBe('12,34,56,78,901.23');
    expect(inr(-150)).toBe('-1.50');
    expect(inr(undefined)).toBe('0.00');
    expect(inr(1000.4)).toBe('10.00');
  });

  it('prints plain rupees without grouping', () => {
    expect(plain(123456789)).toBe('1234567.89');
    expect(plain(116000)).toBe('1160.00');
    expect(plain(0)).toBe('0.00');
    expect(plain(-1250)).toBe('-12.50');
  });

  it('prints dates as dd-mm-yyyy (India time) and as the ledger writes them', () => {
    expect(dmy('2026-10-21')).toBe('21-10-2026');
    expect(dmy(new Date('2026-10-20T20:00:00Z'))).toBe('21-10-2026'); // 01:30 the next day in India
    expect(dmy('2026-10-20T18:00:00.000Z')).toBe('20-10-2026'); // 23:30 that day in India
    expect(dmy('')).toBe('');
    expect(dmy(null)).toBe('');
    expect(dmy('not a date')).toBe('');
    expect(tallyDate('2026-04-01')).toBe('1-Apr-26');
    expect(tallyDate('2026-12-25')).toBe('25-Dec-26');
    expect(tallyDate(new Date('2027-03-31T19:00:00Z'))).toBe('1-Apr-27');
    expect(tallyDate(undefined)).toBe('');
  });
});

describe('collect', () => {
  it('gives the whole PDF as one buffer', async () => {
    const doc = newDoc();
    textAt(doc, 'x', 10, 20);
    const buf = await collect(doc);
    expect(Buffer.isBuffer(buf)).toBe(true);
    expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buf.subarray(-6).toString()).toContain('EOF');
  });
});

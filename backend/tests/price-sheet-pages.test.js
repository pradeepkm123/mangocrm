import { describe, it, expect } from 'vitest';
import { gstLayout } from '../src/modules/billing-plus/pdf-gst.js';
import { computeTotals, toMinor } from '../src/utils/money.js';
import { readPdf } from './pdf-read.js';

// Page breaks of the price sheet (quotations and proforma invoices in the GST format), read back from the PDF's own geometry.
// Made-up company, customer and products: nothing here is real data.

const org = { name: 'Northwind Traders Pvt Ltd', address: '12 Mill Road\nCoimbatore - 641001', state: 'Tamil Nadu', gstin: '33ABCDE1234F1Z5' };
const party = { name: 'Harbour Lights Stores', address: '4 Beach Road\nKochi - 682001', state: 'Kerala', phone: '9000012345', gstin: '32ABCDE1234F1Z5' };
const bank = { holder: 'Northwind Traders Pvt Ltd', bankName: 'Example Bank', accountNo: '123456789012', ifsc: 'EXMP0001234', branch: 'Mill Road' };
const goods = (n) => Array.from({ length: n }, (_, i) => ({ name: `Camera model ${i + 1}`, hsn: '85258900', qty: i + 1, unit: 'nos', unitPrice: 1000 + i * 10, gstRate: 18 }));
const lines = (n, what) => Array.from({ length: n }, (_, i) => `${what} line ${i + 1}`).join('\n');

function render({ items, declaration = '', terms = '' }) {
  const t = computeTotals(items.map((i) => ({ ...i, unitPrice: toMinor(i.unitPrice) })), { interState: true });
  const d = { number: 'PI/001/26-27', date: new Date('2026-06-22T06:00:00Z'), items: t.lines, totals: t.totals, terms, notes: '', interState: true, type: 'proforma', amountPaid: 0 };
  return gstLayout({ d, type: 'proforma', org, party, due: t.totals.grandTotal, s: { upiId: '', signName: '', declaration }, logo: null, sign: null, seal: null, upi: null, bos: false, bank, jurisdiction: 'Coimbatore' })
    .then((buf) => readPdf(buf).pages.map((p) => p.texts.map((x) => x.s)));
}

describe('where a price sheet breaks across pages', () => {
  it('never starts a page with the totals: the last item goes over with them, under a repeated header', async () => {
    const broken = [];
    for (let n = 1; n <= 60; n += 1) {
      const pages = await render({ items: goods(n) });
      pages.forEach((texts, i) => {
        if (texts.includes('TAXABLE') && !texts.some((s) => s.startsWith('Camera model'))) broken.push(`${n} items: page ${i + 1} has the totals and no item`);
        if (i > 0 && texts.some((s) => s.startsWith('Camera model')) && !texts.includes('SNO')) broken.push(`${n} items: page ${i + 1} has items and no header`);
      });
    }
    expect(broken).toEqual([]);
  });

  it('keeps the last lines of a long declaration with the signature instead of leaving the signature alone on a page', async () => {
    const broken = [];
    for (let n = 5; n <= 40; n += 1) {
      const pages = await render({ items: goods(7), declaration: lines(n, 'Declaration') });
      const signed = pages.find((texts) => texts.includes('Authorised Signatory'));
      const here = signed.filter((s) => s.startsWith('Declaration line')).length;
      if (here < 2) broken.push(`${n} declaration lines: ${here} of them on the page of the signature`);
      // every line is printed exactly once
      const all = pages.flat();
      for (let i = 1; i <= n; i += 1) if (all.filter((s) => s === `Declaration line ${i}`).length !== 1) broken.push(`${n} declaration lines: line ${i} not printed exactly once`);
    }
    expect(broken).toEqual([]);
  });
});

describe('text that does not fit its box', () => {
  /** Anything drawn outside the page frame, or across one of the sheet's vertical rules, as "page n: what". */
  function strays(buf) {
    const out = [];
    readPdf(buf).pages.forEach((page, i) => {
      const rules = page.rules.filter((r) => r.x1 === r.x2 && r.y2 - r.y1 > 6);
      const across = page.rules.filter((r) => r.y1 === r.y2 && r.x2 - r.x1 > 6);
      for (const t of page.texts.filter((x) => x.s.trim())) {
        const top = t.y - t.size * 0.72, bottom = t.y + t.size * 0.15;
        if (t.x < 28 || t.x + t.w > 567.5 || top < 28 || bottom > 814.5) out.push(`page ${i + 1}: "${t.s.slice(0, 20)}" outside the frame`);
        // a rule through the letters (an underline is a short rule just under the text: left alone)
        for (const r of across) if (r.x1 <= t.x + 0.5 && r.x2 >= t.x + t.w - 0.5 && r.x2 - r.x1 > t.w + 3 && r.y1 > top + 0.6 && r.y1 < t.y - 0.8) out.push(`page ${i + 1}: a rule at y ${r.y1.toFixed(0)} strikes "${t.s.slice(0, 20)}"`);
        for (const r of rules) if (r.x1 > t.x + 0.3 && r.x1 < t.x + t.w - 0.3 && r.y1 < bottom - 0.5 && r.y2 > top + 0.5) out.push(`page ${i + 1}: a rule at ${r.x1.toFixed(0)} cuts "${t.s.slice(0, 20)}"`);
      }
    });
    return out;
  }
  const build = (items, { docOrg = org, docParty = party, terms = '', declaration = '', notes = '' } = {}) => {
    const t = computeTotals(items.map((i) => ({ ...i, unitPrice: toMinor(i.unitPrice) })), { interState: true });
    const d = { number: 'PI/001/26-27', date: new Date('2026-06-22T06:00:00Z'), items: t.lines, totals: t.totals, terms, notes, interState: true, type: 'proforma', amountPaid: 0 };
    return gstLayout({ d, type: 'proforma', org: docOrg, party: docParty, due: t.totals.grandTotal, s: { upiId: '', signName: 'S'.repeat(90), declaration }, logo: null, sign: null, seal: null, upi: null, bos: false, bank, jurisdiction: 'J'.repeat(60) });
  };

  it('breaks a word that is wider than its box instead of drawing it across the next column or out of the frame', async () => {
    const items = [
      { name: 'W'.repeat(60), description: 'D'.repeat(300), hsn: '123456789012', qty: 999999.5, unit: 'MMMMMMMMMMMM', unitPrice: 99999999, gstRate: 18, discountPct: 12.5 },
      { name: 'X'.repeat(200), hsn: '85258900', qty: 1, unit: 'nos', unitPrice: 1, gstRate: 5 },
    ];
    const buf = await build(items, { docOrg: { ...org, name: 'O'.repeat(100), address: 'A'.repeat(300) }, docParty: { ...party, name: 'Q'.repeat(80), address: 'U'.repeat(200), phone: '9'.repeat(20) }, terms: 'T'.repeat(300), notes: 'N'.repeat(400), declaration: 'E'.repeat(500) });
    expect(strays(buf)).toEqual([]);
  });

  it('prints a long unit and a huge amount whole in their columns', async () => {
    const buf = await build([{ name: 'Rope', hsn: '1234', qty: 1234567.123, unit: 'kilograms', unitPrice: 123456789.55, gstRate: 28 }]);
    expect(strays(buf)).toEqual([]);
  });
});

describe('an item taller than a page', () => {
  it('goes on from page to page: every line of its description once, inside the frame, the header repeated', async () => {
    const spec = Array.from({ length: 130 }, (_, i) => `Spec line ${i + 1}`);
    const items = [{ name: 'Camera with a very long specification', description: spec.join('\n'), hsn: '85258900', qty: 1, unit: 'nos', unitPrice: 1000, gstRate: 18 }, ...goods(2)];
    const t = computeTotals(items.map((i) => ({ ...i, unitPrice: toMinor(i.unitPrice) })), { interState: true });
    const d = { number: 'PI/001/26-27', date: new Date('2026-06-22T06:00:00Z'), items: t.lines, totals: t.totals, terms: '', notes: '', interState: true, type: 'proforma', amountPaid: 0 };
    const buf = await gstLayout({ d, type: 'proforma', org, party, due: t.totals.grandTotal, s: { upiId: '', signName: '', declaration: '' }, logo: null, sign: null, seal: null, upi: null, bos: false, bank, jurisdiction: 'Coimbatore' });
    const pages = readPdf(buf).pages;
    const all = pages.flatMap((p) => p.texts.map((x) => x.s));
    for (const line of spec) expect(all.filter((s) => s === line), line).toHaveLength(1);
    expect(all).toContain('Camera with a very long specification');
    expect(all).toContain('Camera model 2');
    expect(all).toContain('Authorised Signatory');
    pages.forEach((p, i) => {
      for (const x of p.texts) if (x.s.trim()) expect(x.y, `page ${i + 1} "${x.s}"`).toBeLessThanOrEqual(814.5);
      if (i > 0 && p.texts.some((x) => x.s.startsWith('Spec line'))) expect(p.texts.map((x) => x.s), `page ${i + 1}`).toContain('DESCRIPTION OF GOODS');
    });
    expect(pages.length).toBeLessThanOrEqual(4);
  });
});

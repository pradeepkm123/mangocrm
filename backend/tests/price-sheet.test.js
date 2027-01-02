import { describe, it, expect } from 'vitest';
import zlib from 'node:zlib';
import { gstLayout } from '../src/modules/billing-plus/pdf-gst.js';
import { computeTotals, toMinor } from '../src/utils/money.js';
import { amountWords, inrWords, priceSheetWords } from '../src/modules/billing-plus/words.js';
import { printable } from '../src/modules/billing-plus/pdf-text.js';

// The price sheet (quotations and proforma invoices in the GST format), drawn without a database: gstLayout() takes the document, the
// company and the settings and returns the PDF. Made-up company, customer, bank and products: nothing here is real data.

/** The content stream of each page of a PDF, as text. */
function streamsOf(buf) {
  const s = buf.toString('latin1');
  const out = [];
  for (const m of s.matchAll(/stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    try { out.push(zlib.inflateSync(buf.subarray(start, end)).toString('latin1')); } catch { /* not a compressed content stream */ }
  }
  return out;
}
/** What a page's stream draws as text, one entry for each piece of text (pdfkit writes each as a TJ of hex strings), in drawing order. */
function drawn(stream) {
  const out = [];
  for (const t of stream.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
    let line = '';
    for (const h of t[1].matchAll(/<([0-9a-fA-F]*)>/g)) line += Buffer.from(h[1], 'hex').toString('latin1');
    out.push(line);
  }
  return out;
}
const textOf = (buf) => streamsOf(buf).flatMap(drawn);
const pagesOf = (buf) => (buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
/** How many times a piece of text was drawn as a line of its own. */
const count = (lines, text) => lines.filter((l) => l === text).length;

const org = { name: 'Northwind Traders Pvt Ltd', address: '12 Mill Road\nCoimbatore - 641001', state: 'Tamil Nadu', phone: '+91 98765 43210', email: 'Accounts@Northwind.example', gstin: '33ABCDE1234F1Z5' };
const party = { name: 'Harbour Lights Stores', address: '4 Beach Road\nKochi - 682001', state: 'Kerala', phone: '9000012345', gstin: '32ABCDE1234F1Z5' };
const bank = { holder: 'Northwind Traders Pvt Ltd', bankName: 'Example Bank', accountNo: '123456789012', ifsc: 'EXMP0001234', branch: 'Mill Road' };
const goods = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ name: `Camera model ${i + 1}`, hsn: '85258900', qty: i + 1, unit: 'nos', unitPrice: 1000 + i * 10, gstRate: 18, ...extra }));

/** A price sheet made the way the server makes one (totals by computeTotals), with the settings of a company on the GST format. */
function sheet({ type = 'proforma', items = goods(3), s = {}, charges = 0, extraDiscount = 0, roundOff = true, upi = null, terms = '', notes = '', validUntil, docOrg = org, docParty = party, docBank = bank, jurisdiction = 'Coimbatore' } = {}) {
  const t = computeTotals(items.map((i) => ({ ...i, unitPrice: toMinor(i.unitPrice) })), { interState: true, extraDiscount: toMinor(extraDiscount), charges: toMinor(charges), roundOff });
  const d = {
    number: type === 'proforma' ? 'PI/001/26-27' : 'QTN-0001', date: new Date('2026-06-22T06:00:00Z'), validUntil, items: t.lines, totals: t.totals, terms, notes,
    otherCharges: charges ? { label: 'Freight', ...t.charges } : undefined, extraDiscount: toMinor(extraDiscount), interState: true, type, amountPaid: 0,
  };
  return { d, type, org: docOrg, party: docParty, due: t.totals.grandTotal, s: { upiId: '', signName: '', declaration: '', ...s }, logo: null, sign: null, seal: null, upi, bos: false, bank: docBank, jurisdiction };
}
const render = async (opts) => { const buf = await gstLayout(sheet(opts)); return { buf, lines: textOf(buf), pages: pagesOf(buf) }; };
const STANDARD = { proforma: 'We declare that this proforma invoice shows the actual price of the goods described and that all particulars are true and correct.', quotation: 'We declare that this quotation shows the actual price of the goods described and that all particulars are true and correct.' };

describe('the amount in words of a price sheet', () => {
  it('puts "and" before the last two digits, as on a cheque', () => {
    expect(priceSheetWords(38881000)).toBe('Three Lakh Eighty Eight Thousand Eight Hundred and Ten');
    expect(priceSheetWords(10500)).toBe('One Hundred and Five');
    expect(priceSheetWords(5900000)).toBe('Fifty Nine Thousand');
    expect(priceSheetWords(1000000)).toBe('Ten Thousand');
    expect(priceSheetWords(10100)).toBe('One Hundred and One');
    expect(priceSheetWords(250000)).toBe('Two Thousand Five Hundred');
    expect(priceSheetWords(1900000)).toBe('Nineteen Thousand');
    expect(priceSheetWords(0)).toBe('Zero');
    expect(priceSheetWords(5000)).toBe('Fifty');
    expect(priceSheetWords(12000000)).toBe('One Lakh Twenty Thousand');
    expect(priceSheetWords(100000000)).toBe('Ten Lakh');
    expect(priceSheetWords(1234567800)).toBe('One Crore Twenty Three Lakh Forty Five Thousand Six Hundred and Seventy Eight');
    expect(priceSheetWords(3960528)).toBe('Thirty Nine Thousand Six Hundred and Five and Twenty Eight Paise');
    expect(priceSheetWords(2050)).toBe('Twenty and Fifty Paise');
    expect(priceSheetWords(50)).toBe('Zero and Fifty Paise');
  });

  it('never prints "undefined" for the crores of a very large amount', () => {
    expect(amountWords(1e11)).toBe('One Hundred Crore'); // unchanged
    expect(amountWords(1e12)).toBe('One Thousand Crore');
    expect(amountWords(2.5e12 + 25)).toBe('Two Thousand Five Hundred Crore and Twenty Five Paise');
    expect(amountWords(1.2345e15)).toBe('One Thousand Two Hundred Thirty Four Thousand Five Hundred Crore');
    expect(amountWords(1e9)).toBe('One Crore');
  });

  it('changes no other amount in words', () => {
    expect(amountWords(38881000)).toBe('Three Lakh Eighty Eight Thousand Eight Hundred Ten');
    expect(inrWords(38881000)).toBe('INR Three Lakh Eighty Eight Thousand Eight Hundred Ten Only');
    expect(inrWords(3960528)).toBe('INR Thirty Nine Thousand Six Hundred Five and Twenty Eight Paise Only');
  });
});

describe('text the PDF font cannot draw', () => {
  it('becomes a ? (and the rupee sign Rs.) instead of nonsense letters, and keeps lines, accents and typographic marks', () => {
    expect(printable('கேமரா Camera')).toBe('? Camera');
    expect(printable('Ravi शर्मा Sharma')).toBe('Ravi ? Sharma');
    expect(printable('Total ₹ 500')).toBe('Total Rs. 500');
    expect(printable('Café – “quoted” … ok®\nnext\tline')).toBe('Café – “quoted” … ok®\nnext line');
    expect(printable('a\u200bb')).toBe('ab');
    expect(printable(null)).toBe('');
  });
});

describe('a proforma invoice', () => {
  it('is one page in the labels of the company’s own sheet, without a phone and e-mail band', async () => {
    const { lines, pages, buf } = await render({ roundOff: false });
    expect(pages).toBe(1);
    const wanted = [
      'NORTHWIND TRADERS PVT LTD', 'Reg Off: 12 Mill Road, Coimbatore - 641001', 'GST NO- 33ABCDE1234F1Z5', 'PROFORMA INVOICE',
      'Bill To Address:', 'Harbour Lights Stores', '4 Beach Road', 'Kochi - 682001', 'MOB : 9000012345', 'GSTIN : 32ABCDE1234F1Z5',
      'Ship To Address/ Delivery Address:', 'PI NUMBER', 'PI/001/26-27', 'PI DATE', '22/06/2026',
      'Bank Details', 'Beneficiary bank Account No : 123456789012', 'Beneficiary bank Name : Example Bank', 'Beneficiary Name : Northwind Traders Pvt Ltd',
      'Beneficiary Bank IFSC code : EXMP0001234', 'Beneficiary Branch : Mill Road',
      'SNO', 'DESCRIPTION OF GOODS', 'HSN CODE', '/SAC CODE', 'Quantity', 'UQC', 'Unit price', 'Total',
      'Camera model 1', 'Camera model 2', 'Camera model 3', 'NOS', '85258900',
      'TAXABLE', 'TAX 18 %', 'Total Amount', "Company's PAN No: ABCDE1234F", 'Declaration', STANDARD.proforma,
      'for Northwind Traders Pvt Ltd', 'Authorised Signatory', 'SUBJECT TO COIMBATORE JURISDICTION',
    ];
    for (const w of wanted) expect(lines, w).toContain(w);
    // the amount in words, in the company's own style
    expect(lines.find((l) => l.startsWith('TOTAL : '))).toMatch(/^TOTAL : .+ only$/);
    // the company has a phone number and an e-mail address, but the sheet prints neither of them
    const all = lines.join('\n');
    expect(all).not.toMatch(/Phone|E-Mail|Email|98765|Accounts@/i);
    // one regular weight throughout: no bold font is used
    expect(buf.toString('latin1')).not.toMatch(/Helvetica-Bold/);
    // none of the optional parts when the document has none of them
    for (const w of ['Disc %', 'ROUND OFF', 'DISCOUNT', 'VALID UNTIL', 'Scan to pay with UPI', 'Note :']) expect(lines, w).not.toContain(w);
  });

  it('prints the parts a document has: a discount column, round-off, discount, charges, UPI, terms and notes', async () => {
    const items = [...goods(1, { discountPct: 10 }), ...goods(2)];
    const { lines } = await render({ items, roundOff: true, extraDiscount: 50, charges: 120, upi: { png: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') }, s: { upiId: 'northwind@example' }, terms: 'Payment within 15 days.\nDelivery in two weeks.', notes: 'Quote the number in all letters.' });
    for (const w of ['Disc %', '10%', 'DISCOUNT', '(-)50.00', 'FREIGHT', '120.00', 'Scan to pay with UPI', 'northwind@example', 'Payment within 15 days.', 'Delivery in two weeks.', 'Note : Quote the number in all letters.']) expect(lines, w).toContain(w);
  });

  it('shows ROUND OFF only when the total was rounded', async () => {
    const odd = goods(1, { unitPrice: 333.33 });
    expect((await render({ items: odd, roundOff: false })).lines).not.toContain('ROUND OFF');
    const rounded = (await render({ items: odd, roundOff: true })).lines;
    expect(rounded).toContain('ROUND OFF');
    expect((await render({ items: goods(1, { unitPrice: 100 }), roundOff: true })).lines).not.toContain('ROUND OFF');
  });

  it('leaves out what the company has not set: the registered office, GST number, PAN, jurisdiction and bank', async () => {
    const { lines } = await render({ docOrg: { name: 'Plain Traders' }, docBank: null, jurisdiction: '' });
    expect(lines).toContain('PLAIN TRADERS');
    expect(lines.some((l) => l.startsWith('Reg Off:') || l.startsWith('GST NO-') || l.startsWith("Company's PAN") || l.startsWith('SUBJECT TO') || l.startsWith('Beneficiary') || l === 'Bank Details')).toBe(false);
    expect(lines).toContain('PROFORMA INVOICE');
    expect(lines).toContain('for Plain Traders');
  });
});

describe('a quotation', () => {
  it('is one page with its own title, number labels and valid-until row', async () => {
    const { lines, pages } = await render({ type: 'quotation', validUntil: new Date('2026-07-22T06:00:00Z') });
    expect(pages).toBe(1);
    for (const w of ['QUOTATION', 'QUOTATION NUMBER', 'QTN-0001', 'QUOTATION DATE', '22/06/2026', 'VALID UNTIL', '22/07/2026', STANDARD.quotation]) expect(lines, w).toContain(w);
    for (const w of ['PROFORMA INVOICE', 'PI NUMBER', 'PI DATE']) expect(lines, w).not.toContain(w);
    expect(lines.join('\n')).not.toMatch(/Phone|E-Mail/);
  });

  it('has no valid-until row when the quotation has no date', async () => {
    expect((await render({ type: 'quotation' })).lines).not.toContain('VALID UNTIL');
  });
});

describe('a long price sheet', () => {
  it('goes on to more pages inside a frame of its own, the table header repeated, every line once', async () => {
    const { buf, lines, pages } = await render({ items: goods(40), terms: 'Payment within 15 days.' });
    expect(pages).toBeGreaterThanOrEqual(2);
    // a header on each page that has items, each item exactly once, the totals once
    expect(count(lines, 'DESCRIPTION OF GOODS')).toBeGreaterThanOrEqual(2);
    for (let i = 1; i <= 40; i++) expect(count(lines, `Camera model ${i}`), `item ${i}`).toBe(1);
    for (const w of ['TAXABLE', 'Total Amount', 'Declaration', 'Authorised Signatory']) expect(count(lines, w), w).toBe(1);
    expect(count(lines, 'PROFORMA INVOICE')).toBe(1);
    // the thick frame is drawn on every page
    expect(streamsOf(buf).filter((x) => /\b1\.2 w\b/.test(x))).toHaveLength(pages);
  });

  it('keeps the declaration and the signature together on a page of their own rather than splitting them', async () => {
    const { buf } = await render({ items: goods(40) });
    const pages = streamsOf(buf).map(drawn).filter((p) => p.length);
    const withSignature = pages.filter((p) => p.includes('Authorised Signatory'));
    expect(withSignature).toHaveLength(1);
    expect(withSignature[0]).toContain('Declaration');
    expect(withSignature[0]).toContain(STANDARD.proforma);
    expect(withSignature[0]).toContain('SUBJECT TO COIMBATORE JURISDICTION');
  });
});

describe('the declaration', () => {
  it('is printed as typed, line for line, and the standard sentence only when none was set', async () => {
    const typed = 'Goods are sold as seen.\nNo returns after seven days.\n  Disputes go to the local court.';
    const { lines } = await render({ s: { declaration: typed } });
    for (const w of ['Goods are sold as seen.', 'No returns after seven days.', 'Disputes go to the local court.']) expect(lines, w).toContain(w);
    expect(lines).not.toContain(STANDARD.proforma);
    for (const none of ['', '   ', undefined]) {
      expect((await render({ s: { declaration: none } })).lines, `declaration ${JSON.stringify(none)}`).toContain(STANDARD.proforma);
    }
    expect((await render({ type: 'quotation', s: { declaration: '' } })).lines).toContain(STANDARD.quotation);
    expect((await render({ type: 'quotation', s: { declaration: 'Our own words.' } })).lines).toEqual(expect.arrayContaining(['Our own words.']));
  });

  it('prints a declaration of 25 lines in full, on to the next page when it must', async () => {
    const declaration = Array.from({ length: 25 }, (_, i) => `Declaration line ${i + 1}: we declare that the particulars are true and correct.`).join('\n');
    const { lines, pages } = await render({ s: { declaration }, items: goods(12), terms: 'Payment within 15 days.' });
    for (let i = 1; i <= 25; i++) expect(count(lines, `Declaration line ${i}: we declare that the particulars are true and correct.`), `line ${i}`).toBe(1);
    expect(pages).toBeGreaterThanOrEqual(1);
    expect(lines).toContain('Authorised Signatory');
  });
});

describe('long and foreign text', () => {
  it('cuts nothing: a long company name, a 200-character address, ten lines of terms, a long item name and description', async () => {
    const words = Array.from({ length: 30 }, (_, i) => `Lane${String(i + 1).padStart(2, '0')}`).join(' ');
    const address = `Unit 4 ${words}`.slice(0, 200);
    const name = 'The Extremely Long Company Name Of Northwind Trading And Distribution Private Limited Of South India';
    const termLines = Array.from({ length: 10 }, (_, i) => `Term ${i + 1}: the goods remain the property of the seller until paid for in full.`);
    const itemName = 'A very long product name that goes on and on to see how it wraps in the description column of the sheet';
    const items = [{ name: itemName, description: 'Line one of the description\nLine two of the description with more words to wrap around the cell', hsn: '85258900', qty: 2, unit: 'nos', unitPrice: 2500, gstRate: 18 }];
    const { lines } = await render({ items, docOrg: { ...org, name }, docParty: { ...party, address }, terms: termLines.join('\n') });
    const flat = (l) => l.join('').replace(/\s+/g, '');
    expect(flat(lines)).toContain(name.toUpperCase().replace(/\s+/g, ''));
    expect(flat(lines)).toContain(address.replace(/\s+/g, ''));
    expect(flat(lines)).toContain(itemName.replace(/\s+/g, ''));
    for (const w of [...termLines, 'Line one of the description']) expect(lines, w).toContain(w);
    expect(flat(lines)).toContain('Line two of the description with more words to wrap around the cell'.replace(/\s+/g, ''));
  });

  it('prints Tamil and Hindi names as a ? rather than as nonsense, and the rupee sign as Rs.', async () => {
    const { lines } = await render({
      items: [{ name: 'கேமரா Camera', hsn: '85258900', qty: 1, unit: 'nos', unitPrice: 2500, gstRate: 18 }],
      docParty: { ...party, name: 'Ravi குமார் Sharma शर्मा', address: 'சென்னை 600001\nदिल्ली' }, s: { declaration: 'We declare ₹ amounts மற்றும் पूरा' },
    });
    const all = lines.join('\n');
    expect(all).toMatch(/^[\x20-\x7e\n]*$/);
    expect(lines).toContain('Ravi ? Sharma ?');
    expect(lines).toContain('? Camera');
    expect(lines).toContain('We declare Rs. amounts ? ?');
    expect(lines).toContain('? 600001');
  });
});

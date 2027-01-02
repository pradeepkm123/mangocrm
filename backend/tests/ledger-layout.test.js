import { describe, it, expect } from 'vitest';
import PDFDocument from 'pdfkit';
import { collect } from '../src/modules/billing-plus/pdf-kit.js';
import { ledgerPdf, ledgerFileName } from '../src/modules/billing-plus/pdf-ledger.js';
import { TALLY, drawLedgerTally } from '../src/modules/billing-plus/pdf-ledger-tally.js';
import { ACCOUNT, MM, drawLedgerAccount } from '../src/modules/billing-plus/pdf-ledger-account.js';
import { readPdf, hrules, vrules, rows, readingOrder } from './pdf-read.js';
import { makeSheet, manyEntries, example1, example3, OWNER, PARTY } from './fixtures/ledger-sheets-made-up.js';

/**
 * The geometry of the ledger PDFs, read back with readPdf (no picture is needed): the tally "Ledger Account" (picture 91) against TALLY and
 * the boxed "Account Ledger" (picture 90) against ACCOUNT. Made-up sheets only (tests/fixtures/ledger-sheets-made-up.js).
 */

async function build(sheet) {
  const doc = new PDFDocument({ size: 'A4', margin: 0 });
  const info = (sheet.style === 'tally' ? drawLedgerTally : drawLedgerAccount)(doc, sheet);
  const buf = await collect(doc);
  return { info, buf, pages: readPdf(buf).pages };
}

const near = (a, b, tol = 0.05) => expect(Math.abs(a - b), `${a} is not within ${tol} of ${b}`).toBeLessThanOrEqual(tol);
const strings = (page) => page.texts.map((t) => t.s);
const at = (page, s) => page.texts.filter((t) => t.s === s);
const capTop = (t) => t.y - TALLY.cap * t.size;
const sheetOf = (style, books, n, extra = {}) => makeSheet({ style, books, entries: manyEntries(n, { books }), ...extra });

// ---------------------------------------------------------------------------------------------------------------------------------
// tally (picture 91)
// ---------------------------------------------------------------------------------------------------------------------------------

/** The tally cells of the entries on a page: the voucher type cells stand on the Vch Type edge, one for every entry row. */
const entryTypeCells = (page) => page.texts.filter((t) => Math.abs(t.x - TALLY.typeL) < 0.05 && t.s !== 'Vch Type').sort((a, b) => a.y - b.y);

describe('tally ledger: where everything stands (picture 91)', () => {
  it('draws the reference letterhead at the measured heights, centred on the measured centre', async () => {
    const sheet = makeSheet({ style: 'tally', opening: 500000, entries: manyEntries(8) });
    const { pages, info } = await build(sheet);
    expect(info).toEqual({ pages: 1, rowsPerPage: [8] });
    const p = pages[0];
    near(p.width, TALLY.pageW, 0.01); near(p.height, TALLY.pageH, 0.01);
    const one = (s) => { const f = at(p, s); expect(f, s).toHaveLength(1); return f[0]; };
    const Y = TALLY.y;
    const expectLine = (s, y, size, font = 'Helvetica') => {
      const t = one(s);
      near(capTop(t), y, 0.02); near(t.size, size, 0.001); expect(t.font).toBe(font);
      near(t.x + t.w / 2, TALLY.cx, 0.05); // centred on 304.9, not on the page
    };
    expectLine(OWNER.name, Y.company, 12, 'Helvetica-Bold');
    OWNER.addressLines.forEach((l, i) => expectLine(l, Y.addr0 + i * TALLY.gap.ownerAddr, 10));
    expectLine(`E-Mail : ${OWNER.email}`, Y.email, 10);
    expectLine(PARTY.name, Y.party, 12, 'Helvetica-Bold');
    expectLine('Ledger Account', Y.title, 10);
    PARTY.addressLines.forEach((l, i) => expectLine(l, Y.partyAddr0 + i * TALLY.gap.partyAddr, 10));
    expectLine(`MOB : ${PARTY.phones.join(' / ')}`, Y.mob, 10);
    expectLine('1-Apr-26 to 31-Mar-27', Y.period, 9);
    // the e-mail is underlined: a 0.48 pt rule under its own width, 2.9 pt under the baseline
    const mail = one(`E-Mail : ${OWNER.email}`);
    const under = p.rules.find((r) => r.y1 === r.y2 && Math.abs(r.y1 - (mail.y + 2.9)) < 0.02);
    near(under.x1, mail.x, 0.05); near(under.x2, mail.x + mail.w, 0.05); near(under.w, TALLY.ruleThin, 0.001);
    // "Page 1", the two heading rules, the heading words
    const page = one('Page 1');
    near(capTop(page), Y.page, 0.02); near(page.x + page.w, TALLY.creditR, 0.05); near(page.size, 9, 0.001);
    const long = hrules(p, 500);
    expect(long.map((r) => r.y1)).toEqual([Y.ruleTop, Y.ruleHead]);
    for (const r of long) { near(r.x1, TALLY.tableL, 0.01); near(r.x2, TALLY.tableR, 0.01); near(r.w, TALLY.ruleThin, 0.001); }
    near(capTop(one('Date')), Y.head, 0.02); near(capTop(one('Debit')), Y.head, 0.02);
    near(one('Date').x + one('Date').w, TALLY.dateR, 0.05);
    near(one('Particulars').x, TALLY.partHeadL, 0.05);
    near(one('Vch Type').x, TALLY.typeL, 0.05);
    near(one('Vch No.').x + one('Vch No.').w, TALLY.vnoR, 0.05);
    near(one('Debit').x + one('Debit').w, TALLY.debitR, 0.05);
    near(one('Credit').x + one('Credit').w, TALLY.creditR, 0.05);
    expect(one('Particulars').font).toBe('Helvetica-Bold'); expect(one('Vch Type').font).toBe('Helvetica');
    // the opening row and the first entry
    const open = one('Opening Balance');
    near(capTop(open), Y.opening, 0.02); near(open.x, TALLY.openL, 0.05); expect(open.font).toBe('Helvetica-Bold');
    const firstType = entryTypeCells(p)[0];
    near(capTop(firstType), Y.firstAfterOpening, 0.02);
    // the rows come every 11.53 pt
    const tops = entryTypeCells(p).map(capTop);
    tops.slice(1).forEach((t, i) => near(t - tops[i], TALLY.pitch, 0.02));
  });

  it('puts every cell of a row on its column edge and top-aligns the cells (a 9 pt date and a 10 pt amount share the cap line)', async () => {
    const sheet = makeSheet({ style: 'tally', opening: 0, entries: manyEntries(6) });
    const { pages } = await build(sheet);
    const p = pages[0];
    for (const e of sheet.entries) {
      const no = p.texts.find((t) => t.s === e.voucherNo && Math.abs(t.x + t.w - TALLY.vnoR) < 0.05);
      expect(no, e.voucherNo).toBeTruthy();
      const top = capTop(no);
      const sameRow = p.texts.filter((t) => Math.abs(capTop(t) - top) < 0.05);
      const word = sameRow.find((t) => t.s === (e.side === 'Dr' ? 'To' : 'By'));
      near(word.x, TALLY.sideL, 0.05); expect(word.size).toBe(10);
      const part = sameRow.find((t) => t.s === e.particulars);
      near(part.x, TALLY.partL, 0.05); expect(part.font).toBe('Helvetica-Bold'); expect(part.size).toBe(10);
      const type = sameRow.find((t) => t.s === e.voucherType);
      near(type.x, TALLY.typeL, 0.05); expect(type.font).toBe('Helvetica-Bold'); expect(type.size).toBe(9);
      expect(no.size).toBe(9);
      const amount = sameRow.find((t) => t.s === (e.debit || e.credit).text);
      near(amount.x + amount.w, e.debit ? TALLY.debitR : TALLY.creditR, 0.05); expect(amount.size).toBe(10);
      expect(sameRow.find((t) => t.s === (e.debit ? e.credit : e.debit)?.text)).toBeUndefined();
      if (e.showDate) {
        const date = sameRow.find((t) => t.s === e.dateText);
        near(date.x + date.w, TALLY.dateR, 0.05); expect(date.size).toBe(9);
        // baselines differ by 0.7 pt: 9 pt against 10 pt, same cap line
        near(amount.y - date.y, TALLY.cap, 0.02);
      } else expect(sameRow.some((t) => t.s === e.dateText)).toBe(false);
    }
  });

  it('prints a date only when it changes', async () => {
    const entries = [
      { date: '2026-04-20', kind: 'sale', amount: 100000 }, { date: '2026-04-20', kind: 'receipt', amount: 100000 },
      { date: '2026-04-21', kind: 'sale', amount: 50000 }, { date: '2026-04-21', kind: 'sale', amount: 60000 }, { date: '2026-04-21', kind: 'receipt', amount: 110000 },
    ];
    const sheet = makeSheet({ style: 'tally', entries });
    expect(sheet.entries.map((e) => e.showDate)).toEqual([true, false, true, false, false]);
    const { pages } = await build(sheet);
    const dates = pages[0].texts.filter((t) => Math.abs(t.x + t.w - TALLY.dateR) < 0.05 && t.size === 9);
    expect(dates.map((t) => t.s)).toEqual(['20-Apr-26', '21-Apr-26']);
  });

  it('prints the opening row only when there is an opening balance, on the side it belongs to', async () => {
    const none = await build(makeSheet({ style: 'tally', opening: 0, entries: manyEntries(3) }));
    expect(at(none.pages[0], 'Opening Balance')).toHaveLength(0);
    near(capTop(entryTypeCells(none.pages[0])[0]), TALLY.y.opening, 0.02); // the first entry takes the opening row's place

    const dr = await build(makeSheet({ style: 'tally', opening: 123456, entries: manyEntries(3) }));
    const drRow = dr.pages[0].texts.filter((t) => Math.abs(capTop(t) - TALLY.y.opening) < 0.05);
    near(drRow.find((t) => t.s === '1,234.56').x + drRow.find((t) => t.s === '1,234.56').w, TALLY.debitR, 0.05);
    expect(drRow.find((t) => t.s === 'To')).toBeTruthy();
    expect(drRow.find((t) => t.s === '1-Apr-26').size).toBe(10);

    const cr = await build(makeSheet({ style: 'tally', opening: -123456, entries: manyEntries(3) }));
    const crRow = cr.pages[0].texts.filter((t) => Math.abs(capTop(t) - TALLY.y.opening) < 0.05);
    const amt = crRow.find((t) => t.s === '1,234.56');
    near(amt.x + amt.w, TALLY.creditR, 0.05); expect(amt.font).toBe('Helvetica-Bold');
    expect(crRow.find((t) => t.s === 'By')).toBeTruthy();
  });
});

describe('tally ledger: the closing block (design B.3.2, worked example 1)', () => {
  const lastTop = (page) => capTop(entryTypeCells(page).at(-1));

  it('debits over credits: By Closing Balance in the Credit column, both columns then total the same', async () => {
    const sheet = example1();
    expect(sheet.twoSided).toMatchObject({ debitTotal: { text: '20,700.00' }, creditTotal: { text: '11,180.00' }, closingRow: { word: 'By', amount: { text: '9,520.00' } }, grand: { text: '20,700.00' } });
    const { pages } = await build(sheet);
    const p = pages[0];
    const L = lastTop(p);
    const t = TALLY.tail;
    const cap = (off) => L + off;
    // thin rule, totals, closing row, thin rule, equal totals (bold), thick rule: each where the picture has it
    const short = hrules(p).filter((r) => r.x2 - r.x1 < 200 && r.y1 > L);
    expect(short.map((r) => [Math.round((r.y1 - L) * 10) / 10, r.w])).toEqual([[t.rule1, TALLY.ruleThin], [t.rule2, TALLY.ruleThin], [t.rule3, TALLY.ruleThick]]);
    for (const r of short) { near(r.x1, TALLY.amtRuleL, 0.01); near(r.x2, TALLY.tableR, 0.01); }
    const sub = [at(p, '20,700.00'), at(p, '11,180.00')];
    const [debitTotals, creditTotal] = [sub[0], sub[1][0]];
    expect(debitTotals).toHaveLength(3); // the sub-total and the two bold equal totals (debit, credit)
    const regular = debitTotals.find((t) => t.font === 'Helvetica');
    near(capTop(regular), cap(t.totals), 0.02); near(regular.x + regular.w, TALLY.debitR, 0.05);
    near(capTop(creditTotal), cap(t.totals), 0.02); near(creditTotal.x + creditTotal.w, TALLY.creditR, 0.05);
    const word = at(p, 'By').find((x) => capTop(x) > L + 20);
    near(capTop(word), cap(t.closing), 0.02); near(word.x, TALLY.sideL, 0.05);
    const label = at(p, 'Closing Balance')[0];
    near(label.x, TALLY.closeL, 0.05); expect(label.font).toBe('Helvetica-Bold'); near(capTop(label), cap(t.closing), 0.02);
    const amount = at(p, '9,520.00');
    expect(amount).toHaveLength(1);
    near(amount[0].x + amount[0].w, TALLY.creditR, 0.05); expect(amount[0].font).toBe('Helvetica');
    const grand = at(p, '20,700.00').filter((x) => x.font === 'Helvetica-Bold');
    expect(new Set(grand.map((x) => x.s))).toEqual(new Set(['20,700.00']));
    for (const g of grand) near(capTop(g), cap(t.grand), 0.02);
    expect(grand.map((g) => Math.round(g.x + g.w))).toEqual([Math.round(TALLY.debitR), Math.round(TALLY.creditR)]);
  });

  it('credits over debits: To Closing Balance in the Debit column', async () => {
    const sheet = makeSheet({ style: 'tally', opening: 0, entries: [{ date: '2026-04-02', kind: 'sale', amount: 500000 }, { date: '2026-04-03', kind: 'receipt', amount: 800000 }] });
    expect(sheet.twoSided.closingRow).toEqual({ word: 'To', amount: { paise: 300000, text: '3,000.00' } });
    const { pages } = await build(sheet);
    const p = pages[0];
    const amount = at(p, '3,000.00');
    expect(amount).toHaveLength(1);
    near(amount[0].x + amount[0].w, TALLY.debitR, 0.05);
    const word = at(p, 'To').find((x) => capTop(x) > lastTop(p) + 20);
    expect(word).toBeTruthy();
    const grand = p.texts.filter((t) => t.s === '8,000.00' && t.font === 'Helvetica-Bold');
    expect(grand).toHaveLength(2);
  });

  it('balanced: no sub-total and no Closing Balance row, only the equal totals between a thin and a thick rule', async () => {
    const sheet = makeSheet({ style: 'tally', entries: [{ date: '2026-04-02', kind: 'sale', amount: 500000 }, { date: '2026-04-03', kind: 'receipt', amount: 500000 }] });
    expect(sheet.twoSided.closingRow).toBeNull();
    const { pages } = await build(sheet);
    const p = pages[0];
    expect(at(p, 'Closing Balance')).toHaveLength(0);
    const L = capTop(entryTypeCells(p).at(-1));
    const totals = at(p, '5,000.00').filter((t) => capTop(t) > L + 10);
    expect(totals).toHaveLength(2);
    expect(totals.every((t) => t.font === 'Helvetica-Bold')).toBe(true);
    const short = hrules(p).filter((r) => r.x2 - r.x1 < 200 && r.y1 > L);
    expect(short.map((r) => r.w)).toEqual([TALLY.ruleThin, TALLY.ruleThick]);
  });

  it('the fixtures obey the invariants of B.3 (debit total - credit total = the signed closing), for three books', () => {
    for (const books of ['seller', 'vendor', 'company']) {
      for (const opening of [0, 300000, -450000]) {
        const s = makeSheet({ style: 'tally', books, opening, entries: manyEntries(9, { books }) });
        const two = s.twoSided;
        const signed = s.closing.side === 'Dr' ? s.closing.amount.paise : s.closing.side === 'Cr' ? -s.closing.amount.paise : 0;
        expect(two.debitTotal.paise - two.creditTotal.paise).toBe(signed);
        expect(two.grand.paise).toBe(Math.max(two.debitTotal.paise, two.creditTotal.paise));
      }
    }
  });
});

describe('tally ledger: pages', () => {
  // 48 rows on page 1 and 58 after it (the opening row is not counted); the closing block is never alone on a page: when it does not
  // fit under the last row, the last two rows move to a new page with it
  const EXPECT = { 0: [0], 1: [1], 43: [43], 44: [42, 2], 47: [45, 2], 48: [46, 2], 49: [48, 1], 58: [48, 10], 106: [48, 56, 2], 107: [48, 58, 1], 200: [48, 58, 58, 36] };

  for (const [n, counts] of Object.entries(EXPECT)) {
    it(`${n} rows go ${JSON.stringify(counts)}; every page carries its heading and "Page N"; the block stands once, on the last page`, async () => {
      const sheet = sheetOf('tally', 'seller', Number(n), { opening: 500000 });
      const { info, pages } = await build(sheet);
      expect(info.rowsPerPage).toEqual(counts);
      expect(info.pages).toBe(counts.length);
      expect(pages).toHaveLength(counts.length);
      pages.forEach((p, i) => {
        expect(at(p, `Page ${i + 1}`)).toHaveLength(1);
        for (const w of ['Date', 'Particulars', 'Vch Type', 'Vch No.', 'Debit', 'Credit']) expect(at(p, w), `${w} on page ${i + 1}`).toHaveLength(1);
        expect(entryTypeCells(p)).toHaveLength(counts[i]);
        if (i > 0) { // a later page repeats the two names, the title and the period
          expect(at(p, OWNER.name)).toHaveLength(1); expect(at(p, PARTY.name)).toHaveLength(1);
          expect(at(p, 'Ledger Account')).toHaveLength(1); expect(at(p, '1-Apr-26 to 31-Mar-27')).toHaveLength(1);
          expect(at(p, `MOB : ${PARTY.phones.join(' / ')}`)).toHaveLength(0);
        }
        // nothing lower than 36 pt above the page's foot, nothing outside the page
        for (const t of p.texts) { expect(t.y).toBeLessThanOrEqual(TALLY.pageH - TALLY.bottom); expect(t.x).toBeGreaterThanOrEqual(0); expect(t.x + t.w).toBeLessThanOrEqual(TALLY.pageW); }
        for (const r of p.rules) expect(r.y2).toBeLessThanOrEqual(TALLY.pageH - TALLY.bottom);
      });
      const closing = pages.flatMap((p, i) => at(p, 'Closing Balance').map(() => i));
      expect(closing).toEqual(Number(n) === 0 && !sheet.twoSided.closingRow ? [] : [pages.length - 1]);
      if (Number(n) > 0) expect(entryTypeCells(pages.at(-1)).length).toBeGreaterThanOrEqual(1);
      // the first entry of each page stands where the layout says
      if (Number(n) > 0) near(capTop(entryTypeCells(pages[0])[0]), TALLY.y.firstAfterOpening, 0.02);
      if (pages.length > 1) near(capTop(entryTypeCells(pages[1])[0]), TALLY.next.firstRow, 0.02);
    });
  }

  it('5000 rows: 87 pages, 48 then 58 a page, the last page 22 rows with the block, in a moment', async () => {
    const sheet = sheetOf('tally', 'seller', 5000, { opening: 500000 });
    const t0 = Date.now();
    const { info, pages } = await build(sheet);
    expect(Date.now() - t0).toBeLessThan(20000);
    expect(info.pages).toBe(87);
    expect(info.rowsPerPage).toEqual([48, ...Array(85).fill(58), 22]);
    expect(info.rowsPerPage.reduce((a, b) => a + b, 0)).toBe(5000);
    pages.forEach((p, i) => expect(at(p, `Page ${i + 1}`)).toHaveLength(1));
    expect(pages.flatMap((p) => at(p, 'Closing Balance'))).toHaveLength(1);
    expect(at(pages.at(-1), sheet.twoSided.grand.text).filter((t) => t.font === 'Helvetica-Bold')).toHaveLength(2);
  });

  it('a sheet with no entry and no opening says so under the heading and prints no closing block', async () => {
    const sheet = makeSheet({ style: 'tally', entries: [] });
    expect(sheet.empty).toBe(true);
    const { info, pages } = await build(sheet);
    expect(info).toEqual({ pages: 1, rowsPerPage: [0] });
    const p = pages[0];
    const note = at(p, 'No entries in this period');
    expect(note).toHaveLength(1);
    near(note[0].x, TALLY.partL, 0.05); near(capTop(note[0]), TALLY.y.opening, 0.02);
    expect(at(p, 'Closing Balance')).toHaveLength(0);
    expect(at(p, 'Date')).toHaveLength(1);
  });

  it('an opening balance and no entry: the opening row and the block under it', async () => {
    const sheet = makeSheet({ style: 'tally', opening: 250000, entries: [] });
    expect(sheet.empty).toBe(false);
    const { info, pages } = await build(sheet);
    expect(info.rowsPerPage).toEqual([0]);
    const p = pages[0];
    expect(at(p, 'Opening Balance')).toHaveLength(1);
    expect(at(p, 'Closing Balance')).toHaveLength(1);
    expect(at(p, '2,500.00').filter((t) => t.font === 'Helvetica-Bold')).toHaveLength(3); // the opening figure and the two equal totals
  });
});

describe('tally ledger: names, addresses, big amounts, other scripts', () => {
  it('wraps a long name and a long address on the letterhead and never clips or runs off the page', async () => {
    const longName = 'The Extremely Long Named Distribution And Trading Company Of Made Up Industrial Supplies And Services Private Limited';
    const longAddr = 'Unit 14B, Third Floor, The Imaginary Commerce Tower, Opposite The Sample Bus Stand, Beside The Made Up Bank Branch Office, Testville Industrial Area Phase Two';
    const party = { ...PARTY, name: longName, addressLines: [longAddr, 'Exampleland - 560001'] };
    const ownerAddr = 'Block C, Fourth Floor, The Sample Trade Centre, Near The Model Railway Junction, Behind The Imaginary Market Complex, Testville North';
    const owner = { ...OWNER, addressLines: [ownerAddr, ...OWNER.addressLines] };
    const sheet = makeSheet({ style: 'tally', opening: 1000, entries: manyEntries(5), party, owner });
    const { pages } = await build(sheet);
    const p = pages[0];
    const bold = p.texts.filter((t) => t.font === 'Helvetica-Bold' && t.size === 12);
    const nameLines = bold.filter((t) => longName.includes(t.s.trim()) && t.s.trim());
    expect(nameLines.length).toBeGreaterThan(1);
    expect(nameLines.map((t) => t.s).join(' ')).toBe(longName);
    const addr = p.texts.filter((t) => t.size === 10 && longAddr.includes(t.s) && t.s.length > 10);
    expect(addr.length).toBeGreaterThan(1);
    expect(addr.map((t) => t.s).join(' ')).toBe(longAddr);
    expect(p.texts.filter((t) => t.size === 10 && ownerAddr.includes(t.s) && t.s.length > 10).map((t) => t.s).join(' ')).toBe(ownerAddr);
    expect(addr.some((t) => t.s.endsWith('...'))).toBe(false);
    for (const t of p.texts) { expect(t.x).toBeGreaterThanOrEqual(0); expect(t.x + t.w).toBeLessThanOrEqual(TALLY.pageW); }
    for (const t of [...bold, ...addr]) expect(t.w).toBeLessThanOrEqual(TALLY.wrapW + 0.01);
    // the extra lines push the table down, and the rows then stand under its heading rule at the same distance as before
    const ruleHead = hrules(p, 500).at(-1).y1;
    expect(ruleHead).toBeGreaterThan(TALLY.y.ruleHead + 20);
    near(capTop(at(p, 'Opening Balance')[0]) - ruleHead, TALLY.y.opening - TALLY.y.ruleHead, 0.02);
    // fewer rows fit on page 1 than the 48 of the reference letterhead when it is longer: the counts still add up
    const many = await build(makeSheet({ style: 'tally', opening: 1000, entries: manyEntries(60), party, owner }));
    expect(many.info.rowsPerPage.reduce((a, b) => a + b, 0)).toBe(60);
    expect(many.info.rowsPerPage[0]).toBeLessThanOrEqual(TALLY.rowsFirst);
  });

  it('a Tamil name prints as "?" (built-in Helvetica) and never fails the PDF', async () => {
    const party = { ...PARTY, name: 'ஆக்மே டிஸ்ட்ரிபியூட்டர்ஸ்', addressLines: ['12 மாதிரி தெரு', 'Testville - 600001'] };
    const sheet = makeSheet({ style: 'tally', opening: 5000, entries: [{ date: '2026-04-05', kind: 'sale', amount: 1000, label: 'விற்பனை' }], party });
    const { pages } = await build(sheet);
    const all = strings(pages[0]).join('|');
    expect(all).toContain('?');
    expect(all).not.toMatch(/[\u0B80-\u0BFF]/);
    expect(strings(pages[0]).filter((s) => s.includes('?')).length).toBeGreaterThanOrEqual(3); // the name, the address line and the particulars
  });

  it('widens the amount columns (and narrows Vch No.) for amounts of ten crore, and never cuts an amount', async () => {
    const entries = [{ date: '2026-04-05', kind: 'sale', amount: 123456789012 }, { date: '2026-04-06', kind: 'receipt', amount: 23456789012 }, { date: '2026-04-07', kind: 'sale', amount: 1000 }];
    const sheet = makeSheet({ style: 'tally', opening: 0, entries });
    expect(sheet.entries[0].debit.text).toBe('1,23,45,67,890.12');
    const { pages } = await build(sheet);
    const p = pages[0];
    const big = at(p, '1,23,45,67,890.12');
    expect(big.length).toBeGreaterThan(0);
    const debit = big.find((t) => capTop(t) < 300);
    const g = TALLY.debitR - (debit.x + debit.w);
    expect(g).toBeGreaterThan(0.5); expect(g).toBeLessThanOrEqual(TALLY.amountGrowMax + 0.01);
    // the credit column keeps its right edge, the subtotal rules and the voucher numbers move left by twice the growth
    const receipt = at(p, '23,45,67,890.12').find((t) => t.font === 'Helvetica');
    near(receipt.x + receipt.w, TALLY.creditR, 0.05);
    const rule = hrules(p).find((r) => r.x1 > 300);
    near(rule.x1, TALLY.amtRuleL - 2 * g, 0.02);
    const no = p.texts.find((t) => t.s === sheet.entries[0].voucherNo);
    near(no.x + no.w, TALLY.vnoR - 2 * g, 0.05);
    // the debit text never overlaps the voucher number, and no text is clipped
    expect(no.x + no.w).toBeLessThan(debit.x);
    expect(strings(p).some((s) => s.endsWith('...'))).toBe(false);
  });

  it('shrinks an amount that is wider than the widest columns instead of cutting it', async () => {
    const sheet = makeSheet({ style: 'tally', entries: [{ date: '2026-04-05', kind: 'sale', amount: 1234567890123456 }] });
    const { pages } = await build(sheet);
    const t = at(pages[0], sheet.entries[0].debit.text);
    expect(t.length).toBeGreaterThan(0);
    expect(t.every((x) => x.size < 10 && x.size >= 6)).toBe(true);
    expect(strings(pages[0]).some((s) => s.endsWith('...'))).toBe(false);
  });

  it('keeps a long particulars text and voucher number inside their columns (smaller first, clipped with "..." only at the last)', async () => {
    const sheet = makeSheet({ style: 'tally', entries: [{ date: '2026-04-05', kind: 'receipt', amount: 1000, label: 'THE MADE UP COOPERATIVE BANK OF TESTVILLE LIMITED MAIN BRANCH', voucherNo: 'REF-2026-27/ABCDEFGHIJ/0000000123456789' }] });
    const { pages } = await build(sheet);
    const p = pages[0];
    const part = p.texts.find((t) => t.x === TALLY.partL || Math.abs(t.x - TALLY.partL) < 0.05);
    expect(part.x + part.w).toBeLessThanOrEqual(TALLY.typeL);
    expect(part.w).toBeLessThanOrEqual(TALLY.partW + 0.01);
    const no = p.texts.find((t) => Math.abs(t.x + t.w - TALLY.vnoR) < 0.05 && t.size <= 9 && t.s.startsWith('REF'));
    expect(no.x).toBeGreaterThan(TALLY.typeL + TALLY.typeW);
  });

  it('draws the same three books the same way (a seller, a vendor and a company copy in tally style)', async () => {
    for (const books of ['seller', 'vendor', 'company']) {
      for (const opening of [250000, -250000, 0]) {
        const sheet = makeSheet({ style: 'tally', books, opening, entries: manyEntries(12, { books }) });
        const { pages } = await build(sheet);
        const p = pages.at(-1);
        const grand = p.texts.filter((t) => t.s === sheet.twoSided.grand.text && t.font === 'Helvetica-Bold');
        expect(grand.length, `${books} ${opening}`).toBeGreaterThanOrEqual(2);
        expect(new Set(grand.map((g) => Math.round(g.x + g.w))).size).toBeGreaterThanOrEqual(2);
        const word = sheet.twoSided.closingRow?.word;
        if (word) expect(at(p, 'Closing Balance')).toHaveLength(1);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// account (picture 90)
// ---------------------------------------------------------------------------------------------------------------------------------

const refOwner = { name: 'Made Up Traders Private Limited', addressLines: ['12 Sample Street, Model Nagar', 'Testville Industrial Area - 600001'], email: '', phones: [], gstin: '' };
const colEdges = (mm = ACCOUNT.mm) => {
  const w = mm.map((v) => v * MM);
  const total = w.reduce((a, b) => a + b, 0);
  const left = (ACCOUNT.pageW - total) / 2;
  return w.reduce((acc, v) => [...acc, acc.at(-1) + v], [left]);
};

describe('account ledger: where everything stands (picture 90)', () => {
  it('draws the reference header at the measured baselines and the grid at 188 mm with 20/17/29/59/21/21/21 columns', async () => {
    const sheet = example3('vendor');
    const plain = { ...sheet, owner: refOwner };
    const { info, pages } = await build(plain);
    expect(info).toEqual({ pages: 1, rowsPerPage: [5] });
    const p = pages[0];
    near(p.width, ACCOUNT.pageW, 0.01);
    const one = (s) => { const f = at(p, s); expect(f, s).toHaveLength(1); return f[0]; };
    const mid = ACCOUNT.pageW / 2;
    const centred = (t) => near(t.x + t.w / 2, mid, 0.05);
    const name = one(refOwner.name); near(name.y, ACCOUNT.y.name, 0.02); near(name.size, 12, 0.001); expect(name.font).toBe('Helvetica-Bold'); centred(name);
    const a0 = one(refOwner.addressLines[0]); near(a0.y, ACCOUNT.y.addr0, 0.02); near(a0.size, 9.5, 0.001); centred(a0);
    const a1 = one(refOwner.addressLines[1]); near(a1.y, ACCOUNT.y.addr0 + ACCOUNT.gap.addrLine, 0.02);
    const title = one('Account Ledger'); near(title.y, ACCOUNT.y.title, 0.02); near(title.size, 12, 0.001); expect(title.font).toBe('Helvetica-Bold'); centred(title);
    const acct = one(`Account : ${PARTY.name}`); near(acct.y, ACCOUNT.y.account, 0.02); near(acct.size, 10, 0.001); expect(acct.font).toBe('Helvetica-Bold'); centred(acct);
    const period = one('From  01-04-2026 To 31-03-2027'); near(period.y, ACCOUNT.y.period, 0.02); centred(period);
    const open = one('Opening Balance : 2500.00 Dr'); near(open.y, ACCOUNT.y.opening, 0.02); expect(open.font).toBe('Helvetica-Bold');
    near(open.x + open.w, ACCOUNT.pageW - ACCOUNT.margin - ACCOUNT.lineInset, 0.05);
    // the grid: 7 rows (head, five entries, totals) of 14.17 pt from the top rule at 132.8, 0.5 pt lines
    const hs = hrules(p);
    expect(hs).toHaveLength(8);
    hs.forEach((r, i) => { near(r.y1, ACCOUNT.tableTop + i * ACCOUNT.rowH, 0.02); near(r.w, ACCOUNT.ruleW, 0.001); });
    const edges = colEdges();
    near(edges.at(-1) - edges[0], 188 * MM, 0.01);
    near(edges[0], ACCOUNT.margin, 0.01);
    const vs = vrules(p);
    expect(vs).toHaveLength(8);
    vs.forEach((r, i) => { near(r.x1, edges[i], 0.01); near(r.y1, ACCOUNT.tableTop, 0.02); near(r.y2, ACCOUNT.tableTop + 7 * ACCOUNT.rowH, 0.02); });
    hs.forEach((r) => { near(r.x1, edges[0], 0.01); near(r.x2, edges.at(-1), 0.01); });
    // the head row: bold 8 pt, centred in each column, baseline 11 pt under the rule
    ACCOUNT.headings.forEach((h, i) => {
      const t = one(h);
      near(t.y, ACCOUNT.tableTop + ACCOUNT.rowBase, 0.02); expect(t.font).toBe('Helvetica-Bold'); near(t.size, 8, 0.001);
      near(t.x + t.w / 2, (edges[i] + edges[i + 1]) / 2, 0.05);
    });
    // the closing line: bold 10 pt, 18.4 pt under the last rule, right edge 3.4 pt inside the frame
    const close = one('Closing Balance : 1160.00 Dr');
    near(close.y, hs.at(-1).y1 + ACCOUNT.closingGap, 0.02); near(close.x + close.w, ACCOUNT.pageW - ACCOUNT.margin - ACCOUNT.lineInset, 0.05);
  });

  it('draws each cell of a row in its column: dates and types centred, numbers and accounts left, amounts and balance right', async () => {
    const sheet = { ...example3('vendor'), owner: refOwner };
    const { pages } = await build(sheet);
    const p = pages[0];
    const edges = colEdges();
    sheet.entries.forEach((e, r) => {
      const base = ACCOUNT.tableTop + (r + 1) * ACCOUNT.rowH + ACCOUNT.rowBase;
      const cells = p.texts.filter((t) => Math.abs(t.y - base) < 0.02);
      const want = [e.dateText, e.voucherType, e.voucherNo, e.particulars, e.debit?.text, e.credit?.text, e.balanceText];
      want.forEach((s, c) => {
        if (!s) return;
        const t = cells.find((x) => x.s === s && x.x >= edges[c] - 0.01 && x.x < edges[c + 1]);
        expect(t, `row ${r} column ${c} "${s}"`).toBeTruthy();
        expect(t.size).toBe(8); expect(t.font).toBe('Helvetica');
        if (c < 2) near(t.x + t.w / 2, (edges[c] + edges[c + 1]) / 2, 0.05);
        else if (c < 4) near(t.x, edges[c] + ACCOUNT.inL, 0.05);
        else near(t.x + t.w, edges[c + 1] - ACCOUNT.inR, 0.05);
      });
    });
    // the totals row: bold amounts in the Debit and Credit cells only (the opening balance is not in them)
    const base = ACCOUNT.tableTop + 6 * ACCOUNT.rowH + ACCOUNT.rowBase;
    const tot = p.texts.filter((t) => Math.abs(t.y - base) < 0.02);
    expect(tot.map((t) => [t.s, t.font])).toEqual([['14160.00', 'Helvetica-Bold'], ['15500.00', 'Helvetica-Bold']]);
    near(tot[0].x + tot[0].w, edges[5] - ACCOUNT.inR, 0.05); near(tot[1].x + tot[1].w, edges[6] - ACCOUNT.inR, 0.05);
  });

  it('worked example 3: the vendor copy and the company copy show the same rows on opposite sides', async () => {
    const v = example3('vendor');
    const c = example3('company');
    expect(v.opening.text).toBe('Opening Balance : 2500.00 Dr');
    expect(v.entries.map((e) => e.balanceText)).toEqual(['14300.00 Dr', '4300.00 Dr', '3800.00 Dr', '1200.00 Cr', '1160.00 Dr']);
    expect(v.totals.debit.text).toBe('14160.00'); expect(v.totals.credit.text).toBe('15500.00');
    expect(v.closing.text).toBe('Closing Balance : 1160.00 Dr');
    expect(c.entries.map((e) => e.side)).toEqual(v.entries.map((e) => (e.side === 'Dr' ? 'Cr' : 'Dr')).map((s, i) => (c.entries[i].kind === 'debit_note' ? 'Dr' : s)));
    const pv = (await build(v)).pages[0];
    const pc = (await build(c)).pages[0];
    for (const [sheet, p] of [[v, pv], [c, pc]]) {
      expect(strings(p)).toContain(sheet.closing.text);
      expect(strings(p)).toContain(sheet.opening.text);
      for (const e of sheet.entries) expect(strings(p)).toContain(e.balanceText);
    }
    // the sides differ: a 11800.00 bill is in the Debit column of the vendor's copy and in the Credit column of the company's
    const edges = colEdges();
    const inCol = (p, s) => { const t = p.texts.find((x) => x.s === s && x.font === 'Helvetica'); return edges.findIndex((e, i) => i < 7 && t.x + t.w > e && t.x + t.w <= edges[i + 1] + 0.01); };
    expect(inCol(pv, '11800.00')).toBe(4);
    expect(inCol(pc, '11800.00')).toBe(5);
  });

  it('a contact line under the address moves everything below it down by 10 pt, and the grid with it (acceptance is relative to the top rule)', async () => {
    const without = await build({ ...example3('vendor'), owner: refOwner });
    const withContact = await build({ ...example3('vendor'), owner: { ...refOwner, gstin: OWNER.gstin, phones: ['9000000011', '9000000012'], email: 'accounts@madeup.example' } });
    const line = `GSTIN ${OWNER.gstin} . Phone 9000000011 / 9000000012 . E-mail accounts@madeup.example`;
    const t = at(withContact.pages[0], line)[0];
    expect(t).toBeTruthy(); near(t.size, 8.5, 0.001);
    near(t.y - at(withContact.pages[0], refOwner.addressLines[1])[0].y, ACCOUNT.gap.contact, 0.02);
    const top = (r) => hrules(r.pages[0])[0].y1;
    near(top(withContact) - top(without), ACCOUNT.gap.contact, 0.02);
    near(at(withContact.pages[0], 'Account Ledger')[0].y - at(without.pages[0], 'Account Ledger')[0].y, ACCOUNT.gap.contact, 0.02);
    expect(withContact.pages[0].texts.filter((x) => x.s.startsWith('GSTIN'))).toHaveLength(1);
    expect(strings(without.pages[0]).some((s) => s.startsWith('GSTIN'))).toBe(false);
  });

  it('obeys the server\'s column widths: amounts of ten lakh widen the amount columns and narrow the Account column', async () => {
    const entries = [{ date: '2026-05-05', kind: 'purchase', amount: 123456789 }, { date: '2026-05-06', kind: 'payment', amount: 100000000 }, { date: '2026-05-07', kind: 'purchase', amount: 1000 }];
    const sheet = { ...makeSheet({ style: 'account', books: 'vendor', entries }), owner: refOwner };
    const mm = sheet.columns.mm;
    expect(mm[4]).toBeGreaterThan(21); expect(mm[3]).toBeLessThan(59);
    expect(mm.reduce((a, b) => a + b, 0)).toBeCloseTo(188, 3);
    const { pages } = await build(sheet);
    const p = pages[0];
    const edges = colEdges(mm);
    const vs = vrules(p);
    vs.forEach((r, i) => near(r.x1, edges[i], 0.01));
    const big = at(p, '1234567.89')[0];
    expect(big.x).toBeGreaterThan(edges[4]); near(big.x + big.w, edges[5] - ACCOUNT.inR, 0.05);
    const bal = at(p, '1234567.89 Dr')[0];
    expect(bal.x).toBeGreaterThan(edges[6]); expect(bal.size).toBe(8);
    // a row with nothing in the Account column's way: the default widths would have clipped or shrunk it
    expect(strings(p).some((s) => s.endsWith('...'))).toBe(false);
  });

  it('ignores a server column list that is not seven good widths and draws the default grid', async () => {
    const sheet = { ...example3('vendor'), owner: refOwner, columns: { mm: [20, 17, 'x'] } };
    const { pages } = await build(sheet);
    vrules(pages[0]).forEach((r, i) => near(r.x1, colEdges()[i], 0.01));
  });

  it('wraps a long cell onto more lines and makes its row 9.2 pt a line + 5 tall, never cutting the text', async () => {
    const long = 'THE MADE UP COOPERATIVE BANK OF TESTVILLE LIMITED MAIN BRANCH CURRENT ACCOUNT NUMBER ENDING 7301 (CHEQUE)';
    const sheet = { ...makeSheet({ style: 'account', books: 'vendor', entries: [{ date: '2026-05-05', kind: 'purchase', amount: 1000 }, { date: '2026-05-06', kind: 'payment', amount: 500, label: long }, { date: '2026-05-07', kind: 'purchase', amount: 1000 }] }), owner: refOwner };
    const { pages } = await build(sheet);
    const p = pages[0];
    const edges = colEdges();
    const lines = p.texts.filter((t) => t.x >= edges[3] && t.x < edges[4] && long.includes(t.s) && t.s.length > 6).sort((a, b) => a.y - b.y);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.map((t) => t.s).join(' ')).toBe(long);
    lines.slice(1).forEach((t, i) => near(t.y - lines[i].y, ACCOUNT.lineH, 0.02));
    for (const t of lines) expect(t.x + t.w).toBeLessThanOrEqual(edges[4] - ACCOUNT.inL + 0.01);
    // the rules: head row 14.17, the first entry 14.17, the wrapped one 9.2 x n + 5, the last 14.17
    const ys = hrules(p).map((r) => r.y1);
    const n = lines.length;
    near(ys[2] - ys[1], ACCOUNT.rowH, 0.02);
    near(ys[3] - ys[2], ACCOUNT.lineH * n + ACCOUNT.pad, 0.02);
    near(ys[4] - ys[3], ACCOUNT.rowH, 0.02);
    // the other cells of that row keep their first baseline 11 pt under the row's rule
    const date = at(p, '06-05-2026')[0];
    near(date.y, ys[2] + ACCOUNT.rowBase, 0.02);
  });

  it('wraps a long owner name, address and party name, and a Tamil name prints "?"', async () => {
    const longName = 'The Extremely Long Named Distribution And Trading Company Of Made Up Industrial Supplies And Services Private Limited';
    const longAddr = 'Unit 14B, Third Floor, The Imaginary Commerce Tower, Opposite The Sample Bus Stand, Beside The Made Up Bank Branch Office, Testville Industrial Area Phase Two';
    const sheet = makeSheet({ style: 'account', books: 'vendor', entries: manyEntries(3, { books: 'vendor' }), owner: { ...refOwner, name: longName, addressLines: [longAddr, 'Exampleland - 560001'] }, party: { ...PARTY, name: longName } });
    const { pages } = await build(sheet);
    const p = pages[0];
    const bold12 = p.texts.filter((t) => t.size === 12 && t.font === 'Helvetica-Bold' && longName.includes(t.s));
    expect(bold12.map((t) => t.s).join(' ')).toBe(longName);
    expect(p.texts.filter((t) => t.size === 9.5).map((t) => t.s).join(' ')).toBe(`${longAddr} Exampleland - 560001`);
    const account = p.texts.filter((t) => t.size === 10 && t.font === 'Helvetica-Bold' && `Account : ${longName}`.includes(t.s) && t.s.startsWith('Account') || (t.size === 10 && longName.includes(t.s) && t.y < 150 && t.font === 'Helvetica-Bold'));
    expect(account.map((t) => t.s).join(' ')).toBe(`Account : ${longName}`);
    for (const t of p.texts) { expect(t.x).toBeGreaterThanOrEqual(0); expect(t.x + t.w).toBeLessThanOrEqual(ACCOUNT.pageW); }
    expect(hrules(p)[0].y1).toBeGreaterThan(ACCOUNT.tableTop + 30);

    const tamil = makeSheet({ style: 'account', books: 'vendor', entries: [{ date: '2026-05-05', kind: 'purchase', amount: 1000, label: 'விற்பனை' }], party: { ...PARTY, name: 'ஆக்மே டிஸ்ட்ரிபியூட்டர்ஸ்' } });
    const t = await build(tamil);
    expect(strings(t.pages[0]).join('|')).not.toMatch(/[\u0B80-\u0BFF]/);
    expect(strings(t.pages[0])).toContain('Account : ? ?');
  });

  it('an empty period: the head row, "No entries in this period" in one wide cell, the opening and closing lines, no totals row', async () => {
    const sheet = { ...makeSheet({ style: 'account', books: 'vendor', entries: [] }), owner: refOwner };
    expect(sheet.empty).toBe(true);
    const { info, pages } = await build(sheet);
    expect(info).toEqual({ pages: 1, rowsPerPage: [0] });
    const p = pages[0];
    expect(at(p, 'No entries in this period')).toHaveLength(1);
    expect(at(p, 'Opening Balance : 0.00')).toHaveLength(1);
    expect(at(p, 'Closing Balance : 0.00')).toHaveLength(1);
    expect(hrules(p)).toHaveLength(3);
    expect(vrules(p).filter((r) => r.y2 - r.y1 > 20)).toHaveLength(2); // only the frame's two sides run through the wide cell
    expect(p.texts.filter((t) => t.font === 'Helvetica-Bold' && t.size === 8).map((t) => t.s)).toEqual(ACCOUNT.headings);
  });

  it('a zero opening reads "Opening Balance : 0.00" with no side, and a credit opening reads Cr', async () => {
    const zero = await build({ ...makeSheet({ style: 'account', books: 'vendor', opening: 0, entries: manyEntries(2, { books: 'vendor' }) }), owner: refOwner });
    expect(strings(zero.pages[0])).toContain('Opening Balance : 0.00');
    const cr = await build({ ...makeSheet({ style: 'account', books: 'vendor', opening: -70000, entries: manyEntries(2, { books: 'vendor' }) }), owner: refOwner });
    expect(strings(cr.pages[0])).toContain('Opening Balance : 700.00 Cr');
  });
});

describe('account ledger: the three books, both directions of the balance', () => {
  for (const books of ['vendor', 'company', 'seller']) {
    for (const opening of [250000, -250000, 0]) {
      it(`books ${books}, opening ${opening}: every string of the sheet is drawn, the totals row adds the entries only, and nothing else is printed`, async () => {
        const sheet = makeSheet({ style: 'account', books, opening, entries: manyEntries(14, { books }) });
        const debits = sheet.entries.reduce((s, e) => s + (e.debit?.paise || 0), 0);
        const credits = sheet.entries.reduce((s, e) => s + (e.credit?.paise || 0), 0);
        expect(sheet.totals.debit.paise).toBe(debits); expect(sheet.totals.credit.paise).toBe(credits);
        const signed = (side, p) => (side === 'Cr' ? -p : p);
        expect(signed(sheet.opening.side, sheet.opening.amount.paise) + debits - credits).toBe(signed(sheet.closing.side, sheet.closing.amount.paise));
        const { pages } = await build(sheet);
        const p = pages[0];
        const drawn = new Set(strings(p));
        const want = [sheet.owner.name, sheet.title, `Account : ${sheet.party.name}`, sheet.period.label, sheet.opening.text, sheet.closing.text, sheet.totals.debit.text, sheet.totals.credit.text, ...sheet.entries.flatMap((e) => [e.dateText, e.voucherType, e.voucherNo, e.particulars, e.debit?.text, e.credit?.text, e.balanceText])].filter(Boolean);
        for (const s of want) expect(drawn.has(s), s).toBe(true);
        // nothing beyond the sheet's own strings, the head row and the small contact line
        const allowed = new Set([...want, ...ACCOUNT.headings, ...sheet.owner.addressLines, 'GSTIN ' + sheet.owner.gstin + ' . Phone ' + sheet.owner.phones.join(' / ') + ' . E-mail ' + sheet.owner.email]);
        for (const s of strings(p)) expect(allowed.has(s), `unexpected text "${s}"`).toBe(true);
        expect(sheet.closing.text).toMatch(/Closing Balance : \d+\.\d\d( Dr| Cr)?$/);
      });
    }
  }
});

describe('account ledger: pages', () => {
  // the paper on screen makes the same cuts for the reference owner (three address lines and a contact line): the last two rows travel
  // with the totals row and the closing line when those do not fit under the last row
  const EXPECT = { 0: [0], 1: [1], 41: [41], 43: [41, 2], 47: [45, 2], 48: [45, 3], 49: [45, 4], 106: [45, 53, 8], 107: [45, 53, 9], 200: [45, 53, 53, 49] };

  for (const [n, counts] of Object.entries(EXPECT)) {
    it(`${n} rows go ${JSON.stringify(counts)}; a later page has the caption and the head row, every page "Page n of N", the totals and the closing line once`, async () => {
      const sheet = sheetOf('account', 'company', Number(n), { opening: 500000 });
      const { info, pages } = await build(sheet);
      const count = counts.length;
      expect(info.rowsPerPage).toEqual(counts);
      expect(pages).toHaveLength(count);
      const caption = `${sheet.title} : ${sheet.party.name} (continued)`;
      pages.forEach((p, i) => {
        expect(at(p, 'Date'), `head row on page ${i + 1}`).toHaveLength(1);
        expect(at(p, caption)).toHaveLength(i > 0 ? 1 : 0);
        expect(at(p, `Page ${i + 1} of ${count}`)).toHaveLength(count > 1 ? 1 : 0);
        expect(p.texts.filter((t) => /^Page \d+ of \d+$/.test(t.s))).toHaveLength(count > 1 ? 1 : 0);
        const rowsHere = p.texts.filter((t) => Math.abs(t.x + t.w / 2 - (colEdges()[0] + colEdges()[1]) / 2) < 0.1 && /^\d\d-\d\d-\d{4}$/.test(t.s));
        expect(rowsHere).toHaveLength(counts[i]);
        // the table stays inside the margins: no rule lower than the page's foot margin
        for (const r of p.rules) expect(r.y2).toBeLessThanOrEqual(ACCOUNT.pageH - ACCOUNT.margin + 0.01);
        for (const t of p.texts) { expect(t.x).toBeGreaterThanOrEqual(0); expect(t.x + t.w).toBeLessThanOrEqual(ACCOUNT.pageW); }
        // the head row of a later page stands under the caption
        if (i > 0) near(hrules(p)[0].y1, ACCOUNT.margin + ACCOUNT.captionH, 0.02);
        // the totals row (the entries only) stands on the last page only; with no entry it reads 0.00 twice
        const bold = p.texts.filter((x) => x.font === 'Helvetica-Bold' && x.size === 8 && x.s === sheet.totals.debit.text);
        expect(bold).toHaveLength(i === count - 1 ? (sheet.totals.debit.text === sheet.totals.credit.text ? 2 : 1) : 0);
        expect(at(p, sheet.closing.text)).toHaveLength(i === count - 1 ? 1 : 0);
        if (Number(n) > 0) expect(rowsHere.length).toBeGreaterThanOrEqual(1);
      });
    });
  }

  it('5000 rows: 95 pages, every row once, the totals row and the closing line only on the last page', async () => {
    const sheet = sheetOf('account', 'vendor', 5000, { opening: 500000 });
    const t0 = Date.now();
    const { info, pages } = await build(sheet);
    expect(Date.now() - t0).toBeLessThan(20000);
    expect(info.pages).toBe(95);
    expect(info.rowsPerPage[0]).toBe(45); // the reference owner has three address lines and a contact line
    expect(info.rowsPerPage.slice(1, -1).every((n) => n === 53)).toBe(true);
    expect(info.rowsPerPage.reduce((a, b) => a + b, 0)).toBe(5000);
    pages.forEach((p, i) => expect(at(p, `Page ${i + 1} of 95`)).toHaveLength(1));
    expect(pages.flatMap((p) => at(p, sheet.closing.text))).toHaveLength(1);
    expect(at(pages.at(-1), sheet.closing.text)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// the entry points
// ---------------------------------------------------------------------------------------------------------------------------------

describe('ledgerPdf and ledgerFileName', () => {
  it('draws either style into a real PDF (and the same text the sheet holds, in reading order)', async () => {
    for (const sheet of [example1(), example3('vendor')]) {
      const buf = await ledgerPdf(sheet);
      expect(buf.subarray(0, 5).toString()).toBe('%PDF-');
      const { pages } = readPdf(buf);
      expect(pages).toHaveLength(1);
      const order = readingOrder(pages[0]);
      expect(order).toContain(sheet.owner.name);
      expect(order).toContain(sheet.period.label);
      for (const e of sheet.entries) expect(order).toContain(e.voucherNo || e.particulars);
      // the reading order: the letterhead first, the closing at the end
      expect(order.indexOf(sheet.owner.name)).toBe(0);
      const partyAt = order.indexOf(sheet.style === 'account' ? `Account : ${sheet.party.name}` : sheet.party.name);
      expect(partyAt).toBeGreaterThan(-1);
      expect(partyAt).toBeLessThan(order.indexOf(sheet.period.label));
    }
    expect(rows(readPdf(await ledgerPdf(example1())).pages[0]).length).toBeGreaterThan(20);
  });

  it('refuses a sheet whose style it does not know, in plain words', async () => {
    await expect(ledgerPdf({ ...example1(), style: 'modern' })).rejects.toThrow('no known layout');
    await expect(ledgerPdf(null)).rejects.toThrow('no known layout');
  });

  it('gives a file name of letters, digits, "_" and "-" only, whatever the party is called', () => {
    expect(ledgerFileName(example1())).toBe('Ledger-Account-Acme-Distributors-2026-04-01-to-2027-03-31');
    expect(ledgerFileName(example3('vendor'))).toBe('Account-Ledger-Acme-Distributors-2026-04-01-to-2027-03-31');
    const odd = { ...example1(), party: { ...PARTY, name: 'ஆக்மே /../ "Co" & Sons <b>' }, period: { from: null, to: '2026-12-16', label: '' } };
    const name = ledgerFileName(odd);
    expect(name).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(name).toBe('Ledger-Account-Co-Sons-b-up-to-2026-12-16');
    expect(ledgerFileName({ style: 'tally' })).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('prints no account number, IFSC or note: the PDF holds only the strings of the sheet', async () => {
    const sheet = example1();
    const { pages } = await build(sheet);
    const allowed = new Set([sheet.owner.name, sheet.party.name, sheet.title, sheet.period.label, 'Page 1', ...sheet.owner.addressLines, ...sheet.party.addressLines, `E-Mail : ${sheet.owner.email}`, `MOB : ${sheet.party.phones.join(' / ')}`, 'Date', 'Particulars', 'Vch Type', 'Vch No.', 'Debit', 'Credit', 'Opening Balance', 'Closing Balance', 'To', 'By', sheet.opening.dateText]);
    const fromSheet = new Set(sheet.entries.flatMap((e) => [e.dateText, e.particulars, e.voucherType, e.voucherNo, e.debit?.text, e.credit?.text]).filter(Boolean));
    const two = sheet.twoSided;
    [two.opening?.amount.text, two.debitTotal.text, two.creditTotal.text, two.closingRow?.amount.text, two.grand.text].forEach((s) => s && fromSheet.add(s));
    for (const s of strings(pages[0])) expect(allowed.has(s) || fromSheet.has(s), `"${s}" is not in the sheet`).toBe(true);
  });
});

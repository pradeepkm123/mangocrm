import { textAt, hline, wrapLines, fit, printable } from './pdf-kit.js';

/**
 * The "Ledger Account" on paper, the two-sided ledger of a distributor's or a dealer's account (the layout of the reference picture 91):
 * A4 portrait, Helvetica, a centred letterhead (the seller, then the party, the title, the period), a table of
 * Date | To/By Particulars | Vch Type | Vch No. | Debit | Credit with hairline rules only above and below the heading row and no grid,
 * the closing block under the two amount columns (totals, "By|To Closing Balance", equal final totals).
 *
 * It draws one LedgerSheet (design B.3, style 'tally') and calculates nothing: every word and every amount is in the sheet
 * (`twoSided` carries the arithmetic). The only work done here is where a page ends.
 *
 * Every number of TALLY is a measure of the reference picture in points on A4 (its sheet is 1267 px wide for 595.28 pt, 2.1285 px per
 * point). Heights of the letterhead's lines are CAP TOPS (where the tops of the capitals are), the way they were measured; the code
 * turns them into baselines with `cap x size`. The cells of one row are top-aligned, so a 9 pt date and a 10 pt amount share the cap
 * line and their baselines differ by 0.7 pt, as in the picture.
 *
 * Paging (the same as the paper on screen, so the two agree): page 1 holds 48 rows under the reference letterhead (three address lines
 * and an e-mail for the seller, three address lines and a mobile line for the party; the opening row is not counted) and every later
 * page 58. "Page N" stands above the heading on every page; a later page has the two names, the title and the period above it. The
 * closing block is printed once, on the last page, and never alone: when it does not fit under the last row, the last two rows move to
 * a new page with it. The seller's phone numbers are not printed (the picture has none).
 */

export const TALLY = {
  pageW: 595.28,
  pageH: 841.89,
  /** The table: left and right end of the rules (0.0608 and 0.9723 of the page width; 0.9115 wide, not centred on the page). */
  tableL: 36.18,
  tableR: 578.8,
  tableW: 542.62,
  /** The letterhead is centred here (0.5122 of the page width), and a line of it may be this wide before it wraps. */
  cx: 304.9,
  wrapW: 500,
  /** Column edges: *R = the text ends here (right-aligned), *L = the text starts here. */
  dateR: 81.2,
  sideL: 86.7,
  partL: 104.3,
  partHeadL: 110.6,
  openL: 116.1,
  closeL: 128.3,
  typeL: 265.0,
  vnoR: 420.9,
  debitR: 498.4,
  creditR: 576.1,
  /** The subtotal and final rules run from here to tableR. */
  amtRuleL: 423.3,
  /** Widest a Particulars text and a Vch Type text may be. */
  partW: 160.7,
  typeW: 50,
  /** Sizes in points: names 12 bold, the rest 10, with 9 for the period, "Page N", the date, the voucher type and number. */
  size: { name: 12, body: 10, small: 9 },
  /** Helvetica's cap height: the baseline is the cap top plus cap x size. */
  cap: 0.718,
  /** Row pitch (0.0137 of the page height) and the opening row's own slot. */
  pitch: 11.53,
  openSlot: 14.1,
  /** Rows on page 1 and on every later page (the most; a long letterhead leaves less room on page 1). */
  rowsFirst: 48,
  rowsNext: 58,
  /** Gaps between the lines of the letterhead and the table's head (cap top to cap top). */
  gap: { nameLine: 14.1, ownerAddr0: 14.1, ownerAddr: 11.7, email: 11.7, toParty: 18.4, partyLine: 14.1, toTitle: 14.1, titleToAddr: 14.6, partyAddr: 11.6, toPeriod: 22.5, periodToPage: 16.5, pageToRule: 8.5, ruleToHead: 2.3, headToRule: 9.6, ruleToRow: 8.2, contPeriod: 15.3 },
  /** The reference letterhead on page 1, as measured: cap tops (pt from the top of the page) and the rules. */
  y: { company: 39.0, addr0: 53.1, email: 88.2, party: 106.6, title: 120.7, partyAddr0: 135.3, mob: 170.1, period: 192.6, page: 209.1, ruleTop: 217.6, head: 219.9, ruleHead: 229.5, opening: 237.7, firstAfterOpening: 251.8 },
  /** The same on a later page (two names, the title, the period, "Page N", the heading). */
  next: { company: 39.0, party: 53.1, title: 67.2, period: 82.5, page: 99.0, ruleTop: 107.5, head: 109.8, ruleHead: 119.4, firstRow: 127.6 },
  /** The closing block, measured from the cap top of the last row: thin rule, totals, closing row, thin rule, equal totals, thick rule. */
  tail: { rule1: 15.7, totals: 17.8, closing: 29.6, rule2: 38.8, grand: 41.3, rule3: 50.9 },
  ruleThin: 0.48,
  ruleThick: 0.87,
  /** Nothing is drawn lower than pageH - bottom. A row's top may not pass pageH - bottom - 11.6. */
  bottom: 36,
  /** The block needs this much under the top of the last row (its final rule and a row). */
  blockNeeds: 62.5,
  /** The most lines a name or an address may take (a longer one ends in "..."). */
  maxLines: 14,
  /** The amount columns are 77.5 and 78 wide; they grow (by at most 21.6 each) at the cost of the Vch No. column when an amount needs it. */
  amountW: 77.5,
  amountGrowMax: 21.6,
};

const cap = (y, size) => y + TALLY.cap * size;
/** A text of the body size (10 pt) unless told otherwise. */
const body = (doc, s, x, y, opts) => textAt(doc, s, x, y, { size: TALLY.size.body, ...opts });
const faceOf = (font) => (font === 'b' ? 'Helvetica-Bold' : 'Helvetica');

/** The lines of a name: wrapped to the letterhead's width, at most `max` lines, the last one ending in "..." when cut. */
function nameLines(doc, text, max = 3) {
  const lines = wrapLines(doc, text, TALLY.wrapW, 'b', TALLY.size.name);
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max - 1), fit(doc, `${lines[max - 1]} ...`, TALLY.wrapW, 'b', TALLY.size.name)];
}

/** Every line of a list of typed address lines (each wrapped to the width), empty ones dropped, at most `maxLines`, the last ending in "..." when cut. */
function addressLines(doc, list) {
  const lines = (list || []).filter((l) => String(l ?? '').trim()).flatMap((l) => wrapLines(doc, l, TALLY.wrapW, 'r', TALLY.size.body));
  if (lines.length <= TALLY.maxLines) return lines;
  return [...lines.slice(0, TALLY.maxLines - 1), fit(doc, `${lines[TALLY.maxLines - 1]} ...`, TALLY.wrapW, 'r', TALLY.size.body)];
}

/**
 * Where everything of the head of a page goes (cap tops): the letterhead, "Page N", the table's top rule, the heading row and its rule,
 * and the top of what comes under it. Nothing is drawn here: the pages are planned before any is drawn.
 */
export function headLayout(doc, sheet, first) {
  const G = TALLY.gap;
  const S = TALLY.size;
  const texts = [];
  let y = TALLY.y.company;
  let started = false;
  const put = (s, font, size, gap, extra = {}) => {
    y = started ? y + gap : TALLY.y.company;
    started = true;
    texts.push({ s, y, font, size, ...extra });
  };
  nameLines(doc, sheet.owner?.name).forEach((l, i) => put(l, 'b', S.name, i ? G.nameLine : 0));
  if (first) {
    const addr = addressLines(doc, sheet.owner?.addressLines);
    addr.forEach((l, i) => put(l, 'r', S.body, i ? G.ownerAddr : G.ownerAddr0));
    if (sheet.owner?.email) put(`E-Mail : ${sheet.owner.email}`, 'r', S.body, addr.length ? G.email : G.ownerAddr0, { underline: true });
  }
  nameLines(doc, sheet.party?.name).forEach((l, i) => put(l, 'b', S.name, i ? G.partyLine : first ? G.toParty : G.nameLine));
  put(sheet.title, 'r', S.body, G.toTitle);
  if (first) {
    const addr = addressLines(doc, sheet.party?.addressLines);
    addr.forEach((l, i) => put(l, 'r', S.body, i ? G.partyAddr : G.titleToAddr));
    const phones = (sheet.party?.phones || []).filter(Boolean);
    if (phones.length) put(`MOB : ${phones.join(' / ')}`, 'r', S.body, addr.length ? G.partyAddr : G.titleToAddr);
    put(sheet.period?.label || '', 'r', S.small, G.toPeriod);
  } else {
    put(sheet.period?.label || '', 'r', S.small, G.contPeriod);
  }
  const pageY = y + G.periodToPage;
  const ruleTop = pageY + G.pageToRule;
  const headY = ruleTop + G.ruleToHead;
  const ruleHead = ruleTop + G.ruleToHead + G.headToRule;
  return { texts, pageY, ruleTop, headY, ruleHead, rowTop: ruleHead + G.ruleToRow };
}

/** Draws the head of page `n` from its layout. */
function paintHead(doc, h, n) {
  const T = TALLY;
  for (const t of h.texts) {
    const base = cap(t.y, t.size);
    const w = textAt(doc, t.s, T.cx, base, { font: t.font, size: t.size, align: 'center' });
    if (t.underline && w) hline(doc, base + 2.9, T.cx - w / 2, T.cx + w / 2, T.ruleThin);
  }
  textAt(doc, `Page ${n}`, T.creditR, cap(h.pageY, T.size.small), { size: T.size.small, align: 'right' });
  hline(doc, h.ruleTop, T.tableL, T.tableR, T.ruleThin);
  const b = cap(h.headY, T.size.body);
  body(doc, 'Date', T.dateR, b, { align: 'right' });
  body(doc, 'Particulars', T.partHeadL, b, { font: 'b' });
  body(doc, 'Vch Type', T.typeL, b);
  body(doc, 'Vch No.', T.vnoR, b, { align: 'right' });
  body(doc, 'Debit', T.debitR, b, { font: 'b', align: 'right' });
  body(doc, 'Credit', T.creditR, b, { font: 'b', align: 'right' });
  hline(doc, h.ruleHead, T.tableL, T.tableR, T.ruleThin);
}

/**
 * How many rows go on each page. `firstTop` is the cap top of the first row of page 1 (under the opening row when there is one),
 * `nextTop` the same on a later page. The last page carries the closing block, never alone: when the rows that are left would fit but
 * the block would not, the last two of them move to a new page with it.
 */
export function tallyPlan(rows, firstTop, nextTop) {
  const T = TALLY;
  const limit = T.pageH - T.bottom - 11.6; // the lowest a row's top may be
  const room = (top, most) => Math.min(most, Math.max(0, Math.floor((limit - top) / T.pitch + 1e-9) + 1));
  // the block hangs under the top of the last row; with no row at all, under the slot above the first row
  const fitsBlock = (top, k) => top + (k - 1) * T.pitch + T.blockNeeds <= T.pageH - T.bottom + 1e-9;
  const counts = [];
  let left = rows;
  for (let p = 0; ; p++) {
    const top = p === 0 ? firstTop : nextTop;
    if (fitsBlock(top, left)) { counts.push(left); break; }
    const most = room(top, p === 0 ? T.rowsFirst : T.rowsNext);
    if (left <= most) { // everything fits but the block does not: the last two rows go over with it
      const moved = Math.min(2, left);
      counts.push(left - moved);
      left = moved;
    } else {
      counts.push(most);
      left -= most;
    }
  }
  return counts;
}

/**
 * The geometry of the amount columns: as measured, or wider when the sheet's biggest amount needs more room than 77.5 pt (the room
 * comes from the Vch No. column). Gives where the amounts, the voucher numbers and the subtotal rules end, and the size of the amounts
 * (10, smaller only when even the widest columns are too narrow: an amount is never cut).
 */
export function tallyGeometry(doc, sheet) {
  const T = TALLY;
  const two = sheet.twoSided;
  const width = (s, font) => (s ? doc.font(faceOf(font)).fontSize(T.size.body).widthOfString(printable(s)) : 0);
  let widest = 0;
  for (const e of sheet.entries || []) widest = Math.max(widest, width(e.debit?.text), width(e.credit?.text));
  if (two) widest = Math.max(widest, width(two.opening?.amount?.text, 'b'), width(two.debitTotal?.text), width(two.creditTotal?.text), width(two.closingRow?.amount?.text), width(two.grand?.text, 'b'));
  const need = widest + 5.4; // the right padding 2.4 and a gap to the column's left edge
  const g = Math.min(Math.max(0, need - T.amountW), T.amountGrowMax);
  const room = T.amountW + g - 5.4;
  const amountSize = widest > room ? Math.max(6, Math.floor(((T.size.body * room) / widest) * 2) / 2) : T.size.body;
  return { g, debitR: T.debitR - g, creditR: T.creditR, vnoR: T.vnoR - 2 * g, amtRuleL: T.amtRuleL - 2 * g, amountSize };
}

/** `s` at the largest size from `size` down to `min` at which it is at most `width` wide; clipped with "..." only if even `min` is too wide. */
function fitted(doc, s, width, font, size, min) {
  const text = printable(s).replace(/\s*\n\s*/g, ' ');
  let sz = size;
  while (sz > min && doc.font(faceOf(font)).fontSize(sz).widthOfString(text) > width) sz -= 0.5;
  return { text: fit(doc, text, width, font, sz), size: sz };
}

function drawRow(doc, e, top, g) {
  const T = TALLY;
  const S = T.size;
  const at = (s, x, size, opts) => textAt(doc, s, x, cap(top, size), { size, ...opts });
  if (e.showDate) at(e.dateText, T.dateR, S.small, { align: 'right' });
  at(e.side === 'Cr' ? 'By' : 'To', T.sideL, S.body);
  const part = fitted(doc, e.particulars, T.partW, 'b', S.body, 8);
  at(part.text, T.partL, part.size, { font: 'b' });
  const type = fitted(doc, e.voucherType, T.typeW, 'b', S.small, 7);
  at(type.text, T.typeL, type.size, { font: 'b' });
  const no = fitted(doc, e.voucherNo, g.vnoR - (T.typeL + T.typeW + 3), 'r', S.small, 7);
  at(no.text, g.vnoR, no.size, { align: 'right' });
  if (e.debit) at(e.debit.text, g.debitR, g.amountSize, { align: 'right' });
  if (e.credit) at(e.credit.text, g.creditR, g.amountSize, { align: 'right' });
}

function drawOpening(doc, sheet, top, g) {
  const T = TALLY;
  const o = sheet.twoSided?.opening;
  if (!o) return;
  const base = cap(top, T.size.body);
  body(doc, sheet.opening?.dateText, T.dateR, base, { align: 'right' });
  body(doc, o.side === 'Cr' ? 'By' : 'To', T.sideL, base);
  body(doc, 'Opening Balance', T.openL, base, { font: 'b' });
  textAt(doc, o.amount.text, o.side === 'Cr' ? g.creditR : g.debitR, base, { font: 'b', align: 'right', size: g.amountSize });
}

/** The closing block. `y` is the cap top of the row that would come next under the last one (or under the opening row). */
function drawBlock(doc, sheet, y, g) {
  const T = TALLY;
  const two = sheet.twoSided;
  if (!two) return;
  const L = y - T.pitch; // the same offsets as the picture measures them from its last row
  const t = T.tail;
  const base = (off) => cap(L + off, T.size.body);
  const amount = (s, x, off, font) => textAt(doc, s, x, base(off), { font, align: 'right', size: g.amountSize });
  hline(doc, L + t.rule1, g.amtRuleL, T.tableR, T.ruleThin);
  if (two.closingRow) {
    amount(two.debitTotal.text, g.debitR, t.totals);
    amount(two.creditTotal.text, g.creditR, t.totals);
    body(doc, two.closingRow.word, T.sideL, base(t.closing));
    body(doc, 'Closing Balance', T.closeL, base(t.closing), { font: 'b' });
    amount(two.closingRow.amount.text, two.closingRow.word === 'By' ? g.creditR : g.debitR, t.closing);
    hline(doc, L + t.rule2, g.amtRuleL, T.tableR, T.ruleThin);
    amount(two.grand.text, g.debitR, t.grand, 'b');
    amount(two.grand.text, g.creditR, t.grand, 'b');
    hline(doc, L + t.rule3, g.amtRuleL, T.tableR, T.ruleThick);
  } else {
    // nothing owed either way: no sub-total and no closing row, only the equal totals between a thin and a thick rule
    amount(two.grand.text, g.debitR, t.totals, 'b');
    amount(two.grand.text, g.creditR, t.totals, 'b');
    hline(doc, L + t.totals + (t.rule3 - t.grand), g.amtRuleL, T.tableR, T.ruleThick);
  }
}

/**
 * Draws the whole ledger (every page) of a 'tally' LedgerSheet on `doc`: a PDFDocument, size A4, margin 0, with its first page.
 * Returns { pages, rowsPerPage } (the rows of entries on each page, for tests).
 */
export function drawLedgerTally(doc, sheet) {
  const T = TALLY;
  const entries = sheet.entries || [];
  const blank = !!sheet.empty || (!entries.length && !sheet.twoSided);
  const g = tallyGeometry(doc, sheet);
  const head1 = headLayout(doc, sheet, true);
  const headN = headLayout(doc, sheet, false);
  const hasOpening = !blank && !!sheet.twoSided?.opening;
  const firstTop = head1.rowTop + (hasOpening ? T.openSlot : 0);
  const counts = blank ? [0] : tallyPlan(entries.length, firstTop, headN.rowTop);

  let at = 0;
  counts.forEach((count, p) => {
    if (p > 0) doc.addPage({ size: 'A4', margin: 0 });
    const h = p === 0 ? head1 : headN;
    paintHead(doc, h, p + 1);
    let y = h.rowTop;
    if (blank) {
      body(doc, 'No entries in this period', T.partL, cap(y, T.size.body));
      return;
    }
    if (p === 0 && hasOpening) { drawOpening(doc, sheet, y, g); y += T.openSlot; }
    for (const e of entries.slice(at, at + count)) { drawRow(doc, e, y, g); y += T.pitch; }
    at += count;
    if (p === counts.length - 1) drawBlock(doc, sheet, y, g);
  });
  return { pages: counts.length, rowsPerPage: counts };
}

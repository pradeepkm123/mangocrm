import { textAt, hline, vline, wrapLines, fit, printable } from './pdf-kit.js';

/**
 * The "Account Ledger" on paper, the boxed account of one party with the books' owner (the layout of the reference picture 90, a
 * vendor's own statement of its account with the company): A4 portrait, 11 mm margins, the owner's name and address centred on top,
 * the title, "Account : <party>", the period, "Opening Balance : ...", then Date | Type | Vch/Bill No | Account | Debit | Credit | Balance
 * in a fully ruled table with a totals row, and "Closing Balance : ..." under it.
 *
 * It draws one LedgerSheet (design B.3, style 'account') and calculates nothing: the balance cell of every row ("1200.00 Cr"), the
 * totals, the opening and closing lines are the sheet's own strings. The widths of the columns are the server's (`columns.mm`; it
 * widens the amount columns for big amounts). The only work done here is where a page ends.
 *
 * Paging (the same as the paper on screen): a row is never split; a row whose cell needs two lines or more grows (9.2 pt a line + 5);
 * a later page starts with the caption "<title> : <party> (continued)" and the head row again; the totals row and the closing line
 * come after the last row and never stand alone (when they do not fit, the last two rows move with them); a sheet of several pages has
 * "Page n of N" at the foot of every page.
 */

export const MM = 72 / 25.4;

export const ACCOUNT = {
  pageW: 595.28,
  pageH: 841.89,
  margin: 31.18,
  /** Date, Type, Vch/Bill No, Account, Debit, Credit, Balance (mm; 188 mm in all). */
  mm: [20, 17, 29, 59, 21, 21, 21],
  headings: ['Date', 'Type', 'Vch/Bill No', 'Account', 'Debit(Rs.)', 'Credit(Rs.)', 'Balance(Rs.)'],
  /** Align of each column's text: Date and Type centred, the two text columns left, the three amounts right. */
  align: ['center', 'center', 'left', 'left', 'right', 'right', 'right'],
  /** One-line row height; the first baseline of a row's text is `rowBase` under its top; a later line of a cell is `lineH` under it. */
  rowH: 14.17,
  rowBase: 11.0,
  lineH: 9.2,
  pad: 5,
  /** Room between a cell's rules and its text: left, and right for the amounts. */
  inL: 3.1,
  inR: 3.5,
  ruleW: 0.5,
  /** Sizes: 12 bold name and title, 9.5 address, 8.5 contact line, 10 bold account, period, opening and closing, 8 the table. */
  size: { name: 12, addr: 9.5, contact: 8.5, title: 12, line: 10, cell: 8, caption: 8, pageNo: 7 },
  /** Page 1 header, baselines (pt from the top): the name; then the gaps down the page to the table's top rule. */
  y: { name: 40.2, addr0: 55.2, title: 82.6, account: 94.7, period: 108.9, opening: 123.0 },
  gap: { nameLine: 13.6, toAddr: 15.0, addrLine: 11.2, contact: 10.0, toTitle: 16.2, toAccount: 12.1, line: 12.0, toPeriod: 14.2, toOpening: 14.1, toTable: 9.8 },
  /** The table's top rule with two address lines and no contact line. */
  tableTop: 132.8,
  /** The opening and closing lines end this far inside the frame's right edge. */
  lineInset: 3.4,
  /** The closing line's baseline is this far under the table's last rule; the totals row and closing line need `closeRoom` more. */
  closingGap: 18.4,
  closeRoom: 10,
  /** The caption above the head row of a later page, and where "Page n of N" stands. */
  captionH: 11.3,
  captionBase: 8.4,
  pageNoBase: 824.3,
  maxLines: 14,
};

/** The small line under the owner's address: only the parts that exist (the same words as the paper on screen). */
export function contactLine(who) {
  return [who?.gstin && `GSTIN ${who.gstin}`, (who?.phones || []).length > 0 && `Phone ${who.phones.join(' / ')}`, who?.email && `E-mail ${who.email}`].filter(Boolean).join(' . ');
}

/** The seven column widths in points, from the server's `columns.mm` (the default when it sent none or something odd). */
export function accountColumns(sheet) {
  const mm = sheet.columns?.mm;
  const ok = Array.isArray(mm) && mm.length === 7 && mm.every((n) => Number.isFinite(n) && n > 5);
  return (ok ? mm : ACCOUNT.mm).map((v) => v * MM);
}

/** The lines of a typed text wrapped to `width`, at most `max`, the last ending in "..." when cut. */
function limited(doc, text, width, font, size, max) {
  const lines = wrapLines(doc, text, width, font, size);
  if (lines.length <= max) return lines;
  return [...lines.slice(0, max - 1), fit(doc, `${lines[max - 1]} ...`, width, font, size)];
}

/** `s` on one line at the largest size from `size` down to 5.5 at which it is at most `width` wide (an amount is never cut). */
function oneLine(doc, s, width, font, size) {
  const text = printable(s).replace(/\s*\n\s*/g, ' ');
  const face = font === 'b' ? 'Helvetica-Bold' : 'Helvetica';
  let sz = size;
  while (sz > 5.5 && doc.font(face).fontSize(sz).widthOfString(text) > width) sz -= 0.5;
  return { text: fit(doc, text, width, font, sz), size: sz };
}

/** The lines each cell of an entry row takes (amounts stay on one line) and the row's height. */
function measureRow(doc, e, colW) {
  const A = ACCOUNT;
  const cells = [e.dateText, e.voucherType, e.voucherNo, e.particulars, e.debit?.text ?? '', e.credit?.text ?? '', e.balanceText];
  const lines = cells.map((c, i) => {
    const inner = colW[i] - (A.align[i] === 'center' ? 2 : A.inL + (A.align[i] === 'right' ? A.inR : A.inL));
    if (A.align[i] === 'right') return [oneLine(doc, c, inner, 'r', A.size.cell)];
    return wrapLines(doc, c, inner, 'r', A.size.cell).map((text) => ({ text, size: A.size.cell }));
  });
  const n = Math.max(...lines.map((l) => l.length));
  return { lines, height: n === 1 ? A.rowH : A.lineH * n + A.pad };
}

/**
 * The head of page 1 (baselines) and the top of the table. Under the reference letterhead (two address lines, no contact line) the
 * table's top rule stands at 132.8; every line more pushes the table down.
 */
export function accountHead(doc, sheet) {
  const A = ACCOUNT;
  const wrapW = A.pageW - 2 * A.margin - 20;
  const lines = [];
  let y = 0;
  const put = (s, font, size, gap, extra = {}) => {
    y = lines.length ? y + gap : A.y.name;
    lines.push({ s, y, font, size, ...extra });
  };
  limited(doc, sheet.owner?.name, wrapW, 'b', A.size.name, 3).forEach((l) => put(l, 'b', A.size.name, A.gap.nameLine));
  const addr = (sheet.owner?.addressLines || []).filter((l) => String(l ?? '').trim()).flatMap((l) => wrapLines(doc, l, wrapW, 'r', A.size.addr));
  const shown = addr.length > A.maxLines ? [...addr.slice(0, A.maxLines - 1), fit(doc, `${addr[A.maxLines - 1]} ...`, wrapW, 'r', A.size.addr)] : addr;
  shown.forEach((l, i) => put(l, 'r', A.size.addr, i ? A.gap.addrLine : A.gap.toAddr));
  const contact = contactLine(sheet.owner);
  if (contact) {
    const [fitted] = wrapLines(doc, contact, wrapW, 'r', A.size.contact);
    put(fitted, 'r', A.size.contact, shown.length ? A.gap.contact : A.gap.toAddr);
  }
  put(sheet.title, 'b', A.size.title, A.gap.toTitle);
  limited(doc, `Account : ${sheet.party?.name ?? ''}`, wrapW, 'b', A.size.line, 3).forEach((l, i) => put(l, 'b', A.size.line, i ? A.gap.line : A.gap.toAccount));
  put(sheet.period?.label || '', 'b', A.size.line, A.gap.toPeriod);
  put(sheet.opening?.text || '', 'b', A.size.line, A.gap.toOpening, { right: true });
  return { lines, tableTop: y + A.gap.toTable };
}

/**
 * Splits the rows of an account over pages. `heights` is each row's height; `firstTop` and `nextTop` the top of the first row of page 1
 * and of a later page (under the head row); `tail` what the totals row and the closing line need under the last row. The tail never
 * stands alone: when the last page's rows leave no room for it, its last two rows move to a new page with it.
 */
export function accountPlan(heights, firstTop, nextTop, tail) {
  const A = ACCOUNT;
  const limit = A.pageH - A.margin + 1e-9;
  const pages = [[]];
  let y = firstTop;
  heights.forEach((h, i) => {
    let page = pages[pages.length - 1];
    if (y + h > limit && page.length) { page = []; pages.push(page); y = nextTop; }
    page.push(i);
    y += h;
  });
  const last = pages[pages.length - 1];
  const top = pages.length === 1 ? firstTop : nextTop;
  if (top + last.reduce((s, i) => s + heights[i], 0) + tail > limit && last.length) {
    pages.push(last.splice(Math.max(0, last.length - 2)));
  }
  return pages;
}

/**
 * Draws the whole ledger (every page) of an 'account' LedgerSheet on `doc`: a PDFDocument, size A4, margin 0, with its first page.
 * Returns { pages, rowsPerPage } (the rows of entries on each page, for tests).
 */
export function drawLedgerAccount(doc, sheet) {
  const A = ACCOUNT;
  const entries = sheet.entries || [];
  const blank = !!sheet.empty; // no opening and no entry: one line says so (an opening balance and no entry still gets its totals row)
  const colW = accountColumns(sheet);
  const total = colW.reduce((a, b) => a + b, 0);
  const left = (A.pageW - total) / 2;
  const right = left + total;
  const edges = colW.reduce((acc, w) => [...acc, acc[acc.length - 1] + w], [left]);
  const head = accountHead(doc, sheet);
  const frameRight = A.pageW - A.margin;

  // the rows first: their heights decide the pages
  const rows = blank ? [{ lines: [[{ text: 'No entries in this period', size: A.size.cell }]], height: A.rowH, blank: true }] : entries.map((e) => measureRow(doc, e, colW));
  // the paper on screen counts a header line as 11.2 pt (the contact line too): plan with the larger of the two tops
  const contact = !!contactLine(sheet.owner);
  const addrLines = (sheet.owner?.addressLines || []).filter((l) => String(l ?? '').trim()).length;
  const screenTop = A.tableTop + Math.max(0, addrLines - 2) * A.gap.addrLine + (contact ? A.gap.addrLine : 0);
  const planTop = Math.max(head.tableTop + (contact ? A.gap.addrLine - A.gap.contact : 0), screenTop);
  const nextTop = A.margin + A.captionH + A.rowH;
  const tail = A.rowH + A.closingGap + A.closeRoom;
  const pages = blank ? [[0]] : accountPlan(rows.map((r) => r.height), planTop + A.rowH, nextTop, tail);

  pages.forEach((idx, p) => {
    if (p > 0) doc.addPage({ size: 'A4', margin: 0 });
    const first = p === 0;
    const last = p === pages.length - 1;
    let tableTop;
    if (first) {
      for (const t of head.lines) {
        if (t.right) textAt(doc, t.s, frameRight - A.lineInset, t.y, { font: t.font, size: t.size, align: 'right' });
        else textAt(doc, t.s, A.pageW / 2, t.y, { font: t.font, size: t.size, align: 'center' });
      }
      tableTop = head.tableTop;
    } else {
      const caption = fit(doc, `${sheet.title} : ${sheet.party?.name ?? ''} (continued)`, A.pageW - 2 * A.margin, 'b', A.size.caption);
      textAt(doc, caption, A.margin, A.margin + A.captionBase, { font: 'b', size: A.size.caption });
      tableTop = A.margin + A.captionH;
    }
    // the head row
    let y = tableTop;
    hline(doc, y, left, right, A.ruleW);
    A.headings.forEach((h, i) => textAt(doc, h, edges[i], y + A.rowBase, { font: 'b', size: A.size.cell, align: 'center', width: colW[i] }));
    y += A.rowH;
    hline(doc, y, left, right, A.ruleW);
    // the rows
    for (const i of idx) {
      const r = rows[i];
      r.lines.forEach((cell, c) => {
        cell.forEach((ln, j) => {
          const base = y + A.rowBase + j * A.lineH;
          if (r.blank) textAt(doc, ln.text, edges[c] + A.inL, base, { size: ln.size });
          else if (A.align[c] === 'center') textAt(doc, ln.text, edges[c], base, { size: ln.size, align: 'center', width: colW[c] });
          else if (A.align[c] === 'right') textAt(doc, ln.text, edges[c], base, { size: ln.size, align: 'right', width: colW[c] - A.inR });
          else textAt(doc, ln.text, edges[c] + A.inL, base, { size: ln.size });
        });
      });
      y += r.height;
      hline(doc, y, left, right, A.ruleW);
    }
    // the totals row (the entries only, the opening is not in it) on the last page
    if (last && !blank) {
      [[4, sheet.totals?.debit?.text ?? ''], [5, sheet.totals?.credit?.text ?? '']].forEach(([c, s]) => {
        const t = oneLine(doc, s, colW[c] - A.inL - A.inR, 'b', A.size.cell);
        textAt(doc, t.text, edges[c], y + A.rowBase, { font: 'b', size: t.size, align: 'right', width: colW[c] - A.inR });
      });
      y += A.rowH;
      hline(doc, y, left, right, A.ruleW);
    }
    // the column rules; a sheet with no entry has one wide cell under the head row
    edges.forEach((x, i) => vline(doc, x, tableTop, blank && i > 0 && i < edges.length - 1 ? tableTop + A.rowH : y, A.ruleW));
    if (last) textAt(doc, sheet.closing?.text || '', frameRight - A.lineInset, y + A.closingGap, { font: 'b', size: A.size.line, align: 'right' });
    if (pages.length > 1) textAt(doc, `Page ${p + 1} of ${pages.length}`, A.pageW / 2, A.pageNoBase, { size: A.size.pageNo, align: 'center' });
  });
  return { pages: pages.length, rowsPerPage: blank ? [0] : pages.map((idx) => idx.length) };
}

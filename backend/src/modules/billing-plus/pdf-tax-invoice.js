import PDFDocument from 'pdfkit';
import { inrWords } from './words.js';
import { printable, wrapLines } from './pdf-text.js';
import { F, num, signed, qtyText, declarationOf, collect, dmy, ist, stateCode, panOf, taxSummary, billedAddress } from './pdf-format.js';

/**
 * The tax invoice of the GST print format (invoices, delivery challans, credit notes), laid out like the invoice of Indian accounting
 * software: one frame round everything; the company, the consignee and the buyer on the left and the details grid on the right (invoice
 * number and date, delivery note, terms of payment, references, buyer's order, dispatch, destination, terms of delivery); the items with
 * their serial numbers and warranty lines; the tax lines, the total, the amount in words, the HSN/SAC tax summary, the PAN, the
 * declaration, the bank details and the signatory box. Page 2 onwards carry the same header, titled "Tax Invoice(Page 2)".
 *
 * Every size is in points on an A4 page and was measured from the company's own sample invoice (frame 456.6 x 754 pt at 34.4 / 42.9,
 * body text 9.85 pt, 11.07 pt between lines). Everything printed comes from the document, the company's settings and its billing
 * settings; a box with nothing to show stays empty.
 *
 * Nothing is cut: a line of text that is wider than its box is wrapped (or, in a narrow number box, made smaller), the items go on
 * to the next page line by line (an item's name is kept with its first two lines), the tax lines, total and everything under it move to
 * a page of their own when they do not fit under the last item, and a declaration or remark too long for the bottom of the last page is
 * made smaller and then goes on to the pages after it.
 */

// ----- the page (points) -----
const L = 34.4, W = 456.6, R = L + W;
const TOP = 43.1, BOT = 796.9;
const PAD = 2.6; // between a rule and the text beside it
const LW = 230.7, RX = L + LW, RW = R - RX; // the header's left column (company, consignee, buyer) and right column (details grid)
const HALF = 377.7 - RX; // the grid's two columns meet here (the left one is a little wider than half)
const SX = RX - 2; // the signatory box at the bottom reaches a little further left than the header's columns
const FRAME = 0.5, RULE = 0.5, HEAVY = 1.1;
const GPAD = 3.3; // between a rule of the details grid and the text in its box
const RPAD = 1.8; // between a number and the rule on its right

// ----- type -----
const SIZE = 9.9, SMALL = 9.07, PER = 9.7, DESC = 9, LABEL = 9; // body, the HSN / rate columns, the unit column, item notes, the labels of boxes
const HEAD = 8.7; // the table heading's labels
const CONT = 9.6; // "continued ..."
const LH = 11.07; // between two lines of the items and of the party blocks
const FIRST = 8.0; // from the rule under the table heading to the capitals of the first line
const LIMIT = BOT - 40; // an item line may not end lower: the rule under the items and "continued ..." need the room

const GRID_ROW = 24.56;
const HEAD_ROW = 22.8;
const HEAD_AT = 2.2; // from the top of the table heading to the capitals of its labels
const TOTAL_H = 14;
const HSN_HEAD = 19.7, HSN_ROW = 10.4, HSN_TOTAL = 11;

/** The seven columns of the items table as fractions of the frame: Sl No., Description of Goods, HSN/SAC, Quantity, Rate, per, Disc. %, Amount. */
const COLS = [0.0293, 0.4039, 0.1021, 0.1021, 0.1021, 0.0449, 0.0666, 0.1492];

/** Declaration and remarks: the largest size that lets the bottom of the last page hold them; smaller ones, down to the last, when it does not. */
const DECL_SIZES = [7.6, 7.2, 6.8, 6.4, 6];
const DECL_TAIL_SIZE = 7.2; // what the pages that carry on an over-long declaration or remark use
const DECL_SCALE = 1.2; // the sample prints the declaration in letters 20 % wider than their height asks for: a line then holds as many words as on the sample
const PAN_AT = 3.9, PAN_H = 10; // the PAN's capitals below the tax words' row; the next line below the PAN

const safe = (v) => printable(v == null ? '' : String(v)).trim();
const text = (v) => (v == null ? '' : String(v).trim());

/** Whole days between two moments as the calendar shows them in India (due date minus invoice date). */
const daysBetween = (from, to) => {
  const a = ist(from), b = ist(to);
  return Math.round((Date.UTC(+b[0], +b[1] - 1, +b[2]) - Date.UTC(+a[0], +a[1] - 1, +a[2])) / 86400000);
};

/**
 * What the details grid prints, box by box: what was typed on the document (dispatch), else what the document already knows (the
 * challan it was made from, the invoice a credit note is against, its due date, the vehicle of its delivery).
 */
export function gridValues({ d, type, source, against }) {
  const x = d.dispatch || {};
  const fromChallan = source?.type === 'challan';
  const typedNote = text(x.deliveryNote);
  const noteDate = x.deliveryNoteDate ? dmy(x.deliveryNoteDate) : (!typedNote && fromChallan && source.date ? dmy(source.date) : '');
  const ref = text(d.reference);
  const refDate = x.referenceDate ? dmy(x.referenceDate) : '';
  let terms = text(x.paymentTerms);
  let due = '';
  if (!terms && d.dueDate) {
    const days = daysBetween(d.date || new Date(), d.dueDate);
    terms = days <= 0 ? 'Immediate' : days === 1 ? '1 Day' : `${days} Days`;
    due = ` (Due ${dmy(d.dueDate)})`;
  }
  return {
    no: { invoice: 'Invoice No.', challan: 'Challan No.', credit_note: 'Credit Note No.' }[type] || 'No.',
    deliveryNote: typedNote || (fromChallan ? text(source.number) : ''),
    deliveryNoteDate: noteDate,
    paymentTerms: terms, paymentDue: due,
    reference: ref && refDate ? `${ref} dt. ${refDate}` : ref || refDate,
    otherReferences: text(x.otherReferences) || (against ? `Against ${against.number}${against.date ? ` dt. ${dmy(against.date)}` : ''}` : ''),
    buyerOrderNo: text(x.buyerOrderNo),
    buyerOrderDate: x.buyerOrderDate ? dmy(x.buyerOrderDate) : '',
    dispatchDocNo: text(x.dispatchDocNo),
    dispatchedThrough: text(x.dispatchedThrough) || (d.delivery?.vehicle ? `Vehicle ${d.delivery.vehicle}` : ''),
    destination: text(x.destination),
    termsOfDelivery: text(x.termsOfDelivery),
  };
}

export function taxInvoice({ d, type, org, party, s, logo, sign, seal, upi, bos, bank, source, against, jurisdiction }) {
  const title = type === 'invoice' ? (bos ? 'Bill of Supply' : party?.gstin ? 'Tax Invoice' : 'Invoice') : { challan: 'Delivery Challan', credit_note: 'Credit Note' }[type] || 'Invoice';
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `${title} ${d.number}`, Author: org.name } });
  const t = d.totals;
  const charges = d.otherCharges?.amount ? d.otherCharges : null;
  doc.lineWidth(RULE).strokeColor('#000').fillColor('#000');

  // ----- drawing -----
  const hrule = (y, x1 = L, x2 = R, w = RULE) => doc.lineWidth(w).moveTo(x1, y).lineTo(x2, y).stroke();
  const vrule = (x, y1, y2, w = RULE) => doc.lineWidth(w).moveTo(x, y1).lineTo(x, y2).stroke();
  /** One line of text, its capitals' top at y; `w` is the width of the box it is aligned in. Returns its width. */
  const put = (str, x, y, { font = F.r, size = SIZE, align = 'left', w = 0, underline = false, stretch = 1 } = {}) => {
    if (!str) return 0;
    doc.font(font).fontSize(size);
    const tw = doc.widthOfString(str);
    const px = align === 'right' ? x + w - tw : align === 'center' ? x + (w - tw) / 2 : x;
    doc.text(str, px, y, stretch === 1 ? { lineBreak: false, underline } : { lineBreak: false, underline, horizontalScaling: stretch * 100 });
    return tw;
  };
  const wrap = (str, width, font = F.r, size = SIZE) => wrapLines(doc, safe(str), width, font, size);
  const widthOf = (str, font, size) => doc.font(font).fontSize(size).widthOfString(str);
  /** "continued ..." at the right of the page, its capitals' top at y. */
  const continued = (y) => put('continued ...', R - 13.9 - widthOf('continued ...', F.r, CONT), y, { size: CONT });
  /** The largest size, at most `size`, at which `str` fits in `width` (never below `min`). */
  const fitSize = (str, font, size, width, min = 6) => {
    let z = size;
    while (z > min && widthOf(str, font, z) > width) z = Math.max(min, Math.round((z - 0.2) * 100) / 100);
    return z;
  };
  /** A picture drawn so that a white or scanned background does not hide what is under it (the blend mode "Multiply"; a clear background is kept). */
  let multiply = null;
  const picture = (buf, x, y, opts) => {
    if (!buf) return;
    doc.save();
    try {
      multiply ||= (() => { const r = doc.ref({ Type: 'ExtGState', BM: 'Multiply' }); r.end(); return r; })();
      doc.page.ext_gstates.Mul = multiply;
      doc.addContent('/Mul gs');
      doc.image(buf, x, y, opts);
    } catch { /* a picture the PDF library cannot read is left out */ } finally { doc.restore(); }
  };
  const pictureSize = (buf, box) => {
    if (!buf) return null;
    try {
      const im = doc.openImage(buf);
      const k = Math.min(box[0] / im.width, box[1] / im.height, 1);
      return { w: im.width * k, h: im.height * k };
    } catch { return null; }
  };
  /** The rupee sign as a small drawing (the built-in fonts have none): two bars, the bowl and the leg, `size` pt tall from the baseline up. */
  const rupee = (x, baseline, size) => {
    const u = size, top = baseline - 0.716 * u;
    doc.save().lineWidth(0.095 * u).lineCap('butt').lineJoin('miter').strokeColor('#000');
    doc.moveTo(x + 0.02 * u, top + 0.05 * u).lineTo(x + 0.56 * u, top + 0.05 * u).stroke();
    doc.moveTo(x + 0.02 * u, top + 0.235 * u).lineTo(x + 0.56 * u, top + 0.235 * u).stroke();
    doc.moveTo(x + 0.17 * u, top + 0.05 * u).bezierCurveTo(x + 0.66 * u, top + 0.05 * u, x + 0.66 * u, top + 0.43 * u, x + 0.17 * u, top + 0.43 * u).lineTo(x + 0.57 * u, baseline - 0.015 * u).stroke();
    doc.restore();
    return 0.62 * u;
  };

  // ----- the header's blocks: lines with their positions, measured once and drawn on every page -----
  const grid = gridValues({ d, type, source, against });
  const orgCode = stateCode(org.gstin, org.state);
  const partyCode = stateCode(party?.gstin, party?.state);
  const logoBox = pictureSize(logo, [56, 46]);
  const LOGO_GAP = 5;

  /** Lays out `entries` ({ text, font, label, value }) from the block's top: each wrapped to `width`, the capitals of each line at `y`. */
  const flow = (entries, { width, f, first, afterFirst, after, pitch, colon = 0 }) => {
    const out = [];
    let y = first * f;
    entries.forEach((e, i) => {
      const font = e.font || F.r, size = (e.size || SIZE) * f;
      const valueX = colon ? colon * f + 7 * f : 0;
      const lines = e.label ? wrap(e.value, width - valueX, font, size) : wrap(e.text, width, font, size);
      lines.forEach((ln, j) => {
        out.push({ text: ln, label: j === 0 ? e.label : undefined, valueX, font, size, y, colon: colon * f });
        const last = i === entries.length - 1 && j === lines.length - 1;
        if (!last) y += (i === 0 && j === lines.length - 1 ? (afterFirst ?? pitch) : pitch) * f;
      });
    });
    return { lines: out, h: y + after * f };
  };

  const companyEntries = () => {
    const e = [{ text: org.name, font: F.b }];
    for (const ln of String(org.address || '').split('\n')) if (ln.trim()) e.push({ text: ln.trim() });
    if (org.gstin) e.push({ text: `GSTIN/UIN: ${org.gstin}` });
    if (org.state) e.push({ text: `State Name :  ${org.state}${orgCode ? `, Code : ${orgCode}` : ''}` });
    if (org.phone) e.push({ text: `Contact : ${org.phone}` });
    if (org.email) e.push({ text: `E-Mail : ${org.email}` });
    return e;
  };
  const partyEntries = (heading, address) => {
    const e = [{ text: heading, size: LABEL }, { text: party?.name || '', font: F.b }];
    if (party?.company && party.company !== party.name) e.push({ text: party.company });
    for (const ln of String(address || '').split('\n')) if (ln.trim()) e.push({ text: ln.trim() });
    if (party?.phone) e.push({ text: `mob-${party.phone}` });
    if (party?.gstin) e.push({ label: 'GSTIN/UIN', value: party.gstin });
    if (party?.state) e.push({ label: 'State Name', value: `${party.state}${partyCode ? `, Code : ${partyCode}` : ''}` });
    return e;
  };
  const layoutHeader = (f) => {
    const textW = LW - 2 * PAD;
    const companyX = PAD + (logoBox ? logoBox.w + LOGO_GAP : 0);
    const company = flow(companyEntries(), { width: textW - (logoBox ? logoBox.w + LOGO_GAP : 0), f, first: 4.25, afterFirst: 11.3, after: 11.08, pitch: 10.36 });
    company.h = Math.max(company.h, logoBox ? logoBox.h + 8 : 0);
    const ship = flow(partyEntries('Consignee (Ship to)', party?.shippingAddress || billedAddress(party).join('\n')), { width: textW, f, first: 1.95, afterFirst: 12.7, after: 21.13, pitch: 11.03, colon: 76.3 });
    const buy = flow(partyEntries('Buyer (Bill to)', billedAddress(party).join('\n')), { width: textW, f, first: 1.95, afterFirst: 12.7, after: 22.13, pitch: 11.03, colon: 76.3 });
    // the party blocks' second line comes 12.7 after the heading and the third 11.3 after the name: one rule for both
    for (const b of [ship, buy]) {
      const i = b.lines.findIndex((ln, k) => k > 0 && ln.font === F.b);
      if (i > 0) for (let k = i + 1; k < b.lines.length; k++) b.lines[k].y += (11.3 - 11.03) * f;
      if (i > 0) b.h += (11.3 - 11.03) * f;
    }
    // the grid
    const valueW = HALF - GPAD - 2;
    const cells = [
      [[grid.no, d.number, true], ['Dated', dmy(d.date), true]],
      [['Delivery Note', grid.deliveryNote], ['Mode/Terms of Payment', grid.paymentTerms, false, grid.paymentDue]],
      [['Reference No. & Date.', grid.reference], ['Other References', grid.otherReferences]],
      [["Buyer's Order No.", grid.buyerOrderNo], ['Dated', grid.buyerOrderDate]],
      [['Dispatch Doc No.', grid.dispatchDocNo], ['Delivery Note Date', grid.deliveryNoteDate]],
      [['Dispatched through', grid.dispatchedThrough], ['Destination', grid.destination]],
    ].map((row) => row.map(([label, value, bold, extra]) => {
      const font = bold ? F.b : F.r;
      let shown = value || '';
      // "(Due 15-Jan-27)" goes after the days only where the box has room for it
      if (extra && shown && widthOf(safe(shown + extra), font, SIZE * f) <= valueW) shown += extra;
      return { label, lines: shown ? wrap(shown, valueW, font, SIZE * f) : [], font };
    }));
    // the grid's text is set smaller too when the header as a whole has to be (f < 1: very long values in its boxes)
    const rows = cells.map((row) => Math.max(GRID_ROW, 15.5 + (Math.max(...row.map((c) => c.lines.length), 1) - 1) * LH * f + 9));
    const gridH = rows.reduce((a, b) => a + b, 0);
    const termLines = grid.termsOfDelivery ? wrap(grid.termsOfDelivery, RW - 2 * PAD, F.r, SIZE * f) : [];
    const termsH = 3 + LABEL * 0.72 + (termLines.length ? 5.3 + termLines.length * LH * f : 0) + 4;
    const leftH = company.h + ship.h + buy.h;
    return { f, company, companyX, ship, buy, cells, rows, gridH, termLines, height: Math.max(leftH, gridH + termsH) };
  };
  // A header that would take more than half the page (a very long address) is set a little smaller, down to a limit, so the items still fit.
  let H = layoutHeader(1);
  for (const f of [0.92, 0.85, 0.78, 0.7, 0.62]) if (H.height > (BOT - TOP) * 0.5) H = layoutHeader(f);
  const HEAD_H = H.height;

  // ----- the items table: columns, and each item as lines -----
  const xs = []; { let x = L; for (const c of COLS) { xs.push(x); x += c * W; } }
  const colW = COLS.map((c) => c * W);
  const NAME_X = xs[1] + 2.1, NAME_W = colW[1] - 2.1 - 2;
  const INDENT = 9.5, DESC_W = colW[1] - 2.1 - INDENT - 1; // an item's notes are indented and may run almost to the column's rule
  const itemLines = (it, n) => {
    const out = [];
    wrap(it.name, NAME_W, F.b, SIZE).forEach((ln, i) => out.push({ text: ln, font: F.b, size: SIZE, x: NAME_X, cells: i === 0 ? it : null, n }));
    const desc = String(it.description || '').trim();
    if (desc) wrap(desc, DESC_W, F.i, DESC).forEach((ln) => out.push({ text: ln, font: F.i, size: DESC, x: NAME_X + INDENT }));
    return out;
  };
  const items = d.items.map((it, n) => itemLines(it, n));

  // ----- what comes after the items -----
  const extra = [
    ...(charges ? [[charges.label || 'Other charges', charges.amount]] : []),
    ...(bos ? [] : d.interState ? [['IGST', t.igst]] : [['CGST', t.cgst], ['SGST', t.sgst]]),
    ...(d.extraDiscount ? [['Less : Discount', -d.extraDiscount]] : []),
    ...(t.roundOff ? [['Round Off', t.roundOff]] : []),
  ];
  const summary = bos ? [] : taxSummary(d);
  const totalTax = (t.cgst || 0) + (t.sgst || 0) + (t.igst || 0);
  const pan = String(org.pan || '').trim().toUpperCase() || panOf(org.gstin); // the PAN typed in Settings, else the one inside the GSTIN
  const wordsLines = wrap(inrWords(t.grandTotal), W - 2 * PAD, F.b, SIZE);
  const AMOUNT_H = 14.6 + (wordsLines.length - 1) * LH + 12;
  const HSN_H = summary.length ? HSN_HEAD + summary.length * HSN_ROW + HSN_TOTAL : 0;
  const TAX_WORDS_X = 90; // where the tax in words starts, after its label and colon
  const taxWordsLines = summary.length ? wrap(inrWords(totalTax), W - 2 * PAD - TAX_WORDS_X, F.b, SIZE) : []; // a tax of lakhs with paise is longer than the box's width
  const TAXW_H = summary.length ? 30.1 + (taxWordsLines.length - 1) * LH : 2;
  const bankRows = bank && (bank.accountNo || bank.bankName)
    ? [["A/c Holder's Name", bank.holder], ['Bank Name', bank.bankName], ['A/c No.', bank.accountNo], ['Branch & IFS Code', [bank.branch, bank.ifsc].filter(Boolean).join(' & ')]].filter(([, v]) => v)
    : [];
  const BANK_LABEL_W = 78, BANK_X = 84;
  const bankWrapped = bankRows.map(([k, v]) => ({ k, lines: wrap(v, R - SX - 2 * PAD - BANK_X, F.b, LABEL) }));
  const BANK_H = bankRows.length ? 12 + bankWrapped.reduce((a, r) => a + r.lines.length * 10.4, 0) + 3 : 0;
  const sigPics = [sign && pictureSize(sign, [104, 40]), seal && pictureSize(seal, [46, 46])].filter(Boolean);
  const forLines = wrap(`for ${org.name}`, R - SX - 2 * PAD, F.b, 8);
  // "<signer> · Authorised Signatory" on one line; a long name goes on lines of its own above the words, so nothing runs out of the box
  const SIGN_W = R - SX - 2 * PAD;
  const signWords = safe(`${s.signName ? `${s.signName} · ` : ''}Authorised Signatory`);
  const signNameLines = s.signName && widthOf(signWords, F.r, 8) > SIGN_W ? wrap(s.signName, SIGN_W, F.r, 8) : [];
  const SIGN_H = Math.max(43, 3.6 + forLines.length * 9.4 + (sigPics.length ? Math.max(...sigPics.map((p) => p.h)) + 6 : 0) + 15 + signNameLines.length * 9.4);

  // the declaration and the remarks: one flow of text under the PAN, in the left half
  const flowParas = [
    ...(d.notes ? [{ kind: 'note', text: safe(`Remarks: ${d.notes}`) }] : []),
    { kind: 'head', text: 'Declaration' },
    { kind: 'decl', text: safe(text(d.terms) || declarationOf(type)) },
  ];
  /** The paragraphs as lines of one size in a width: each line knows its paragraph and where in it the line ends. */
  const wrapFlow = (paras, size, width) => paras.flatMap((p, pi) => {
    if (p.kind === 'head') return [{ text: p.text, kind: 'head', size, gap: pi > 0 ? 2.5 : 0, para: pi, end: 0 }];
    let at = 0;
    return wrap(p.text, width / DECL_SCALE, F.r, size).map((ln) => {
      const i = p.text.indexOf(ln, at);
      at = (i < 0 ? at : i) + ln.length;
      return { text: ln, kind: p.kind, size, para: pi, end: at };
    });
  });
  const leftW = SX - L - PAD - 3;
  const UPI_H = upi ? 66 : 0;
  const pitchOf = (size) => size * 1.005; // lines as close as the sample's: the type size is the distance between two lines
  const lineH = (ln) => (ln.kind === 'head' ? 7 + ln.gap : pitchOf(ln.size));
  const flowH = (lines) => lines.reduce((h, ln) => h + lineH(ln), 0);
  // the part of the bottom block that is not the declaration
  const leftFixed = PAN_AT + (pan ? PAN_H : 0) + UPI_H;
  const bodyTop = TOP + HEAD_H + HEAD_ROW; // the capitals of the first line are FIRST below this
  const TAIL_MAX = BOT - bodyTop - 60;
  const blockOf = (lines, more) => Math.max(leftFixed + flowH(lines) + 1.5, more ? 24 : BANK_H + SIGN_H);
  // Many different HSN codes make the tax summary too tall for one page together with everything under it. It then goes on to pages of
  // its own: the total row and the words stay under the items, and the last page keeps at least one row of the summary with its heading
  // and total, the tax words, and the bottom block (PAN, declaration, bank details, signatory).
  const splitHsn = summary.length > 0 && TOTAL_H + AMOUNT_H + HSN_H + TAXW_H + Math.max(leftFixed + pitchOf(DECL_TAIL_SIZE) + 1.5, 24) > TAIL_MAX;
  const tailNoBlock = splitHsn ? HSN_HEAD + HSN_ROW + HSN_TOTAL + TAXW_H : TOTAL_H + AMOUNT_H + HSN_H + TAXW_H;
  const fitsTail = (lines) => tailNoBlock + blockOf(lines, false) <= TAIL_MAX;
  let flowLines = DECL_SIZES.map((size) => wrapFlow(flowParas, size, leftW)).find(fitsTail);
  // Too long even at the smallest size: what fits stays in the bottom block of this page and the rest goes on to pages of its own, all in one size.
  let rest = [];
  if (!flowLines) {
    flowLines = wrapFlow(flowParas, DECL_TAIL_SIZE, leftW);
    let k = flowLines.length;
    while (k > 1 && tailNoBlock + blockOf(flowLines.slice(0, k), k < flowLines.length) > TAIL_MAX) k -= 1;
    while (k > 0 && flowLines[k - 1].kind === 'head') k -= 1; // a heading is never left alone at the bottom of a page
    const kept = flowLines.slice(0, k);
    const last = kept[kept.length - 1];
    const carried = last && last.kind !== 'head' ? flowParas[last.para].text.slice(last.end).trim() : '';
    rest = [...(carried ? [{ kind: last.kind, text: carried }] : []), ...flowParas.slice(last ? last.para + 1 : 0)];
    flowLines = kept;
  }
  const more = rest.length > 0;
  const BLOCK_H = blockOf(flowLines, more);
  const TAIL_H = tailNoBlock + BLOCK_H;

  // ----- pages -----
  let page = 0;
  let tableTop = 0;
  const startPage = ({ withTable = true } = {}) => {
    if (page > 0) doc.addPage({ size: 'A4', margin: 0 });
    page += 1;
    put(page > 1 ? `${title}(Page ${page})` : title, L - 2.4, 19.3, { font: F.b, size: 12.15, align: 'center', w: W });
    doc.lineWidth(FRAME).rect(L, TOP, W, BOT - TOP).stroke();
    const foot = jurisdiction ? [`SUBJECT TO ${safe(jurisdiction).toUpperCase()} JURISDICTION`] : [];
    foot.push(type === 'invoice' ? 'This is a Computer Generated Invoice' : 'This is a Computer Generated Document');
    foot.forEach((ln, i) => put(ln, L + W / 2 - (i ? 3.4 : 6) - widthOf(ln, F.r, i ? 8.67 : 8.35) / 2, BOT + 3.9 + i * 16.4, { size: i ? 8.67 : 8.35 }));
    drawHeader();
    tableTop = TOP + HEAD_H;
    if (withTable) drawTableHead();
    return bodyTop;
  };

  function drawHeader() {
    let y = TOP;
    const block = (b, x0, y0, extraX = 0) => {
      for (const ln of b.lines) {
        const cy = y0 + ln.y;
        if (ln.label) {
          put(ln.label, x0 + PAD, cy, { font: ln.font, size: ln.size });
          put(':', x0 + PAD + ln.colon, cy, { font: ln.font, size: ln.size });
          put(ln.text, x0 + PAD + ln.valueX, cy, { font: ln.font, size: ln.size });
        } else put(ln.text, x0 + PAD + extraX, cy, { font: ln.font, size: ln.size });
      }
    };
    picture(logo, L + PAD, y + 3.5, { fit: [56, 46] });
    block(H.company, L, y, logoBox ? logoBox.w + LOGO_GAP : 0);
    y += H.company.h;
    hrule(y, L, RX);
    block(H.ship, L, y);
    y += H.ship.h;
    hrule(y, L, RX);
    block(H.buy, L, y);
    // the grid
    vrule(RX, TOP, TOP + HEAD_H);
    let gy = TOP;
    H.cells.forEach((row, i) => {
      const h = H.rows[i];
      row.forEach((c, j) => {
        const x = RX + j * HALF + GPAD;
        put(safe(c.label), x, gy + 2.3, { size: LABEL });
        c.lines.forEach((ln, k) => put(ln, x, gy + 15.5 + k * LH * H.f, { font: c.font, size: SIZE * H.f }));
      });
      vrule(RX + HALF, gy, gy + h);
      gy += h;
      hrule(gy, RX, R);
    });
    put('Terms of Delivery', RX + PAD, gy + 3, { size: LABEL });
    H.termLines.forEach((ln, k) => put(ln, RX + PAD, gy + 3 + LABEL * 0.72 + 5.3 + k * LH * H.f, { size: SIZE * H.f }));
    hrule(TOP + HEAD_H, L, R, HEAVY);
  }

  const drawTableHead = () => {
    const y = TOP + HEAD_H;
    put('Sl', xs[0] + 2.3, y + HEAD_AT, { size: HEAD });
    put('No.', xs[0] + 2.3, y + 14.2, { size: 7.4 });
    ['Description of Goods', 'HSN/SAC', 'Quantity', 'Rate', 'per', 'Disc. %', 'Amount'].forEach((k, i) => put(k, xs[i + 1] - (i === 0 ? 2.8 : 0), y + HEAD_AT, { size: HEAD, align: 'center', w: colW[i + 1] })); // the first label sits a little left of the column's middle
    hrule(y + HEAD_ROW);
  };
  const columnLines = (y2) => xs.slice(1).forEach((x) => vrule(x, tableTop, y2));

  /** The cells of an item's first line. */
  const drawCells = (it, n, y) => {
    const right = (str, i, font, size) => { const z = fitSize(str, font, size, colW[i] - RPAD - PAD); put(str, xs[i], y, { font, size: z, align: 'right', w: colW[i] - RPAD }); };
    right(String(n + 1), 0, F.r, SMALL);
    const hsn = safe(it.hsn);
    if (hsn) put(hsn, xs[2] + PAD, y, { size: fitSize(hsn, F.r, SMALL, colW[2] - 2 * PAD) });
    const qty = safe(`${qtyText(it.qty)} ${it.unit || ''}`);
    right(qty, 3, F.b, SIZE);
    right(num(it.unitPrice), 4, F.r, SMALL);
    const per = safe(it.unit);
    if (per) put(per, xs[5] + PAD, y, { size: fitSize(per, F.r, PER, colW[5] - 2 * PAD) });
    if (it.discountPct) right(`${it.discountPct} %`, 6, F.r, SMALL);
    right(num(it.taxable ?? it.total), 7, F.b, SIZE);
  };

  // pages of items
  let y = startPage();
  y += FIRST;
  let drewItems = false;
  const breakPage = () => {
    const ruleY = y - 1.2;
    columnLines(ruleY);
    hrule(ruleY);
    continued(ruleY + 24.6);
    y = startPage() + FIRST;
    drewItems = false;
  };
  for (const lines of items) {
    const keep = Math.min(lines.length, lines.findIndex((ln) => ln.font === F.i) < 0 ? lines.length : lines.findIndex((ln) => ln.font === F.i) + 2);
    if (y + keep * LH > LIMIT) breakPage();
    for (const ln of lines) {
      if (y + LH > LIMIT) breakPage();
      put(ln.text, ln.x, y, { font: ln.font, size: ln.size });
      if (ln.cells) drawCells(ln.cells, ln.n, y);
      y += LH;
      drewItems = true;
    }
  }

  // the tax lines, the total and everything under it are kept together on the last page
  // (a label such as a long "Other charges" name wraps inside the description column, its amount on the first line)
  const extraRows = extra.map(([label, v]) => ({ lines: wrap(label, colW[1] - 2 * PAD, F.bi, SIZE), v }));
  const extraH = extra.length ? (drewItems ? LH : 19.5 - FIRST) + extraRows.reduce((n, r) => n + r.lines.length, 0) * LH : 0;
  // (a summary that goes on to other pages: the total, the words and the first rows stay together under the items)
  const tailHere = splitHsn ? TOTAL_H + AMOUNT_H + HSN_HEAD + Math.min(summary.length, 3) * HSN_ROW + 18 : TAIL_H;
  if (y + extraH + 2 > BOT - tailHere) breakPage();
  if (extra.length) {
    y += drewItems ? LH : 19.5 - FIRST;
    for (const { lines, v } of extraRows) {
      lines.forEach((ln, k) => put(ln, xs[1], y + k * LH, { font: F.bi, size: SIZE, align: 'right', w: colW[1] - PAD }));
      const amount = signed(v);
      put(amount, xs[7], y, { font: F.b, size: fitSize(amount, F.b, SIZE, colW[7] - 2 * PAD), align: 'right', w: colW[7] - PAD });
      y += lines.length * LH;
    }
  }

  // ----- the tail, from the total row to the bottom of the frame -----
  const T = splitHsn ? y + 3 : BOT - TAIL_H;
  columnLines(T + TOTAL_H);
  hrule(T);
  hrule(T + TOTAL_H);
  const units = [...new Set(d.items.map((i) => i.unit || ''))];
  const qtySum = d.items.reduce((a, i) => a + (Number(i.qty) || 0), 0);
  const base = T + 11.2; // the total row's baseline
  const at = (size) => base - 0.718 * size; // the top of the capitals of text of this size that sits on the baseline
  put('Total', xs[1], at(SIZE), { size: SIZE, align: 'right', w: colW[1] - PAD });
  if (units.length === 1) put(safe(`${qtyText(qtySum)} ${units[0]}`), xs[3], at(9.6), { font: F.b, size: 9.6, align: 'right', w: colW[3] - PAD });
  {
    const amount = num(t.grandTotal);
    const room = colW[7] - 2 * PAD;
    let z = 12;
    while (z > 7 && widthOf(amount, F.b, z) + 0.62 * z + 0.3 * z > room) z -= 0.25;
    const tw = widthOf(amount, F.b, z);
    put(amount, R - PAD - tw, at(z), { font: F.b, size: z });
    rupee(R - PAD - tw - 0.3 * z - 0.62 * z, base, z);
  }

  // the amount in words
  let sy = T + TOTAL_H;
  put('Amount Chargeable (in words)', L + PAD, sy + 2.9, { size: 7.6 });
  put('E. & O.E', L, sy + 2.9, { font: F.i, size: 7.6, align: 'right', w: W - PAD });
  wordsLines.forEach((ln, k) => put(ln, L + PAD, sy + 14.6 + k * LH, { font: F.b, size: SIZE }));
  sy += AMOUNT_H;

  // the HSN/SAC tax summary
  if (summary.length) {
    const inter = d.interState;
    const frac = inter ? [0.589, 0.115, 0.067, 0.114, 0.114] : [0.409, 0.115, 0.067, 0.114, 0.067, 0.114, 0.114];
    const heads = inter
      ? [{ k: 'HSN/SAC' }, { k: 'Taxable\nValue' }, { k: 'Rate', g: 'IGST' }, { k: 'Amount', g: 'IGST' }, { k: 'Total\nTax Amount' }]
      : [{ k: 'HSN/SAC' }, { k: 'Taxable\nValue' }, { k: 'Rate', g: 'CGST' }, { k: 'Amount', g: 'CGST' }, { k: 'Rate', g: 'SGST/UTGST' }, { k: 'Amount', g: 'SGST/UTGST' }, { k: 'Total\nTax Amount' }];
    const hx = []; { let x = L; for (const c of frac) { hx.push(x); x += c * W; } }
    const hw = frac.map((c) => c * W);
    /** The heading of the summary, its top rule at `top`; gives the bottom of the heading. */
    const hsnHead = (top) => {
      hrule(top);
      heads.forEach((c, i) => {
        if (c.g) {
          if (heads[i - 1]?.g !== c.g) { put(c.g, hx[i], top + 2.9, { size: LABEL, align: 'center', w: hw[i] + hw[i + 1] }); hrule(top + 10, hx[i], hx[i] + hw[i] + hw[i + 1]); }
          put(c.k, hx[i], top + 12.6, { size: LABEL, align: 'center', w: hw[i] });
        } else c.k.split('\n').forEach((part, k) => put(part, hx[i], top + (c.k.includes('\n') ? 2.9 + k * 9.4 : 7.4), { size: LABEL, align: 'center', w: hw[i] }));
      });
      hrule(top + HSN_HEAD);
      return top + HSN_HEAD;
    };
    const taxOf = (r) => r.cgst + r.sgst + r.igst;
    const sums = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    for (const r of summary) for (const k of Object.keys(sums)) sums[k] += r[k];
    const cellRow = (vals, yy, font, aligns) => vals.forEach((v, i) => {
      if (!v) return;
      const z = fitSize(v, font, LABEL, hw[i] - 2 * PAD, 6.5);
      put(v, hx[i] + PAD, yy, { font, size: z, align: aligns[i], w: hw[i] - 2 * PAD });
    });
    const aligns = inter ? ['left', 'right', 'center', 'right', 'right'] : ['left', 'right', 'center', 'right', 'center', 'right', 'right'];
    /** Rows `from` to `to` of the summary from `at` downwards; gives the bottom of the last one. */
    const hsnRows = (from, to, at) => {
      let yy = at;
      for (const r of summary.slice(from, to)) {
        const vals = inter
          ? [safe(r.hsn), num(r.taxable), `${r.rate}%`, num(r.igst), num(taxOf(r))]
          : [safe(r.hsn), num(r.taxable), `${r.rate / 2}%`, num(r.cgst), `${r.rate / 2}%`, num(r.sgst), num(taxOf(r))];
        cellRow(vals, yy + 2.6, F.r, aligns);
        yy += HSN_ROW;
        hrule(yy);
      }
      return yy;
    };
    const hsnTotalRow = (at) => {
      const totals = inter
        ? ['Total', num(sums.taxable), '', num(sums.igst), num(totalTax)]
        : ['Total', num(sums.taxable), '', num(sums.cgst), '', num(sums.sgst), num(totalTax)];
      cellRow(totals, at + 2.9, F.b, ['right', ...aligns.slice(1)]);
      hrule(at + HSN_TOTAL);
      return at + HSN_TOTAL;
    };
    const hsnLines = (top, bottom) => hx.forEach((x, i) => { if (i > 0) vrule(x, heads[i].g && heads[i - 1]?.g === heads[i].g ? top + 10 : top, bottom); });
    if (!splitHsn) {
      const top = sy;
      sy = hsnTotalRow(hsnRows(0, summary.length, hsnHead(top)));
      hsnLines(top, sy);
    } else {
      // Page by page: as many rows as the page holds, "continued ...", the same header on the next page; the last page has the total row and
      // everything under it (its room is checked for the rows that are left).
      const fresh = TOP + HEAD_H + 8;
      for (let i = 0; ;) {
        const top = sy;
        const left = summary.length - i;
        const room = BOT - top;
        let all = HSN_HEAD + left * HSN_ROW + HSN_TOTAL + TAXW_H + BLOCK_H <= room;
        let n = all ? left : Math.min(left - 1, Math.floor((room - HSN_HEAD - 20) / HSN_ROW));
        if (top === fresh && n < 1) { n = Math.min(left, 1); all = n === left; } // a page with nothing on it takes at least one row (never a page turned for ever)
        if (n > 0) {
          sy = hsnRows(i, i + n, hsnHead(top));
          if (all) sy = hsnTotalRow(sy);
          hsnLines(top, sy);
        }
        i += n;
        if (all) break;
        continued(BOT - 14);
        startPage({ withTable: false });
        sy = fresh;
      }
    }
    // the words for the tax
    put('Tax Amount (in words)', L + PAD, sy + 8.4, { size: 7.86 });
    put(':', L + PAD + 84, sy + 7.4, { size: SIZE });
    taxWordsLines.forEach((ln, k) => put(ln, L + PAD + TAX_WORDS_X, sy + 7.4 + k * LH, { font: F.b, size: SIZE }));
    sy += TAXW_H;
  } else sy += TAXW_H;

  // PAN, payment QR, remarks and declaration (left); bank details and the signatory box (right)
  let ly = sy + PAN_AT;
  if (pan) {
    put("Company's PAN", L + PAD, ly, { size: 9.05 });
    put(':', L + 106.9, ly, { size: 9.05 });
    put(pan, L + 113.3, ly, { font: F.b, size: SIZE });
    ly += PAN_H;
  }
  if (upi) {
    picture(upi.png, L + PAD, ly, { fit: [62, 62] });
    put('Scan to pay with UPI', L + PAD + 68, ly + 14, { font: F.b, size: 8.5 });
    const balance = Math.max(0, (t.grandTotal || 0) - (d.amountPaid || 0) - (d.amountCredited || 0));
    put(safe(s.upiId), L + PAD + 68, ly + 26, { size: 8.5 });
    put(`Rs. ${num(balance)}`, L + PAD + 68, ly + 37, { size: 8.5 });
    ly += UPI_H;
  }
  for (const ln of flowLines) {
    put(ln.text, L + PAD, ly + (ln.gap || 0), { size: ln.size, underline: ln.kind === 'head', stretch: ln.kind === 'head' ? 1 : DECL_SCALE });
    ly += lineH(ln);
  }
  const signTop = more ? BOT : BOT - SIGN_H;
  if (more) continued(BOT - 14);
  else drawSignature(sy + PAN_AT, signTop);

  // ----- pages that carry on an over-long declaration or remark: the full width, the bank details and the signatory box on the last -----
  if (more) {
    const lines = wrapFlow(rest, DECL_TAIL_SIZE, W - 2 * PAD);
    let k = 0;
    while (k < lines.length) {
      startPage({ withTable: false });
      let yy = TOP + HEAD_H + 8;
      const first = lines[k];
      if (first.kind !== 'head') {
        put(first.kind === 'note' ? 'Remarks (continued)' : 'Declaration (continued)', L + PAD, yy, { size: DECL_TAIL_SIZE, underline: true });
        yy += 7 + 2.5;
      }
      const count = (room) => { let h = 0, n = 0; while (k + n < lines.length && h + lineH(lines[k + n]) <= room) { h += lineH(lines[k + n]); n += 1; } return n; };
      let n = count(BOT - 6 - yy);
      if (k + n >= lines.length) n = count(BOT - 6 - BANK_H - SIGN_H - yy); // the last page keeps room for the bank details and the signature
      n = Math.max(1, n);
      for (const ln of lines.slice(k, k + n)) {
        put(ln.text, L + PAD, yy + (ln.kind === 'head' ? ln.gap : 0), { size: ln.size, underline: ln.kind === 'head', stretch: ln.kind === 'head' ? 1 : DECL_SCALE });
        yy += lineH(ln);
      }
      k += n;
      if (k >= lines.length) drawSignature(BOT - SIGN_H - BANK_H, BOT - SIGN_H);
      else continued(BOT - 14);
    }
  }

  /** Bank details above, the signatory box below: "for <company>", the seal and the signature, "Authorised Signatory". */
  function drawSignature(bankTop, boxTop) {
    if (bankRows.length) {
      let ry = bankTop;
      put("Company's Bank Details", SX + PAD, ry, { size: LABEL });
      ry += 12;
      for (const r of bankWrapped) {
        put(safe(r.k), SX + PAD, ry, { size: LABEL });
        put(':', SX + PAD + BANK_LABEL_W, ry, { size: LABEL });
        r.lines.forEach((ln, i) => put(ln, SX + PAD + BANK_X, ry + i * 10.4, { font: F.b, size: LABEL }));
        ry += r.lines.length * 10.4;
      }
    }
    hrule(boxTop, SX, R);
    vrule(SX, boxTop, BOT);
    forLines.forEach((ln, i) => put(ln, SX + PAD, boxTop + 3.6 + i * 9.4, { font: F.b, size: 8, align: 'right', w: R - SX - 2 * PAD }));
    const picTop = boxTop + 3.6 + forLines.length * 9.4 + 2;
    const picRoom = BOT - 15 - signNameLines.length * 9.4 - picTop;
    if (seal) { const p = pictureSize(seal, [46, 46]); if (p) picture(seal, SX + 16, picTop + Math.max(0, (picRoom - p.h) / 2), { fit: [46, 46] }); }
    if (sign) { const p = pictureSize(sign, [104, 40]); if (p) picture(sign, R - PAD - 8 - p.w, picTop + Math.max(0, (picRoom - p.h) / 2), { fit: [104, 40] }); }
    const signAt = BOT - 2 - 0.718 * 8 - 0.7;
    if (signNameLines.length) {
      signNameLines.forEach((ln, i) => put(ln, SX + PAD, signAt - (signNameLines.length - i) * 9.4, { size: 8, align: 'right', w: SIGN_W }));
      put('Authorised Signatory', SX + PAD, signAt, { size: 8, align: 'right', w: SIGN_W });
    } else put(signWords, SX + PAD, signAt, { size: 8, align: 'right', w: SIGN_W });
  }

  return collect(doc);
}

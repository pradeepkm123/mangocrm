/**
 * The drawing kit of the supplier-format invoice (pdf-supplier.js) and of the ledgers (pdf-ledger*.js): a small set of pdfkit helpers that
 * stands on its own. It imports nothing from pdf-format.js, pdf-text.js or pictures.js (the tax-invoice layouts own and change those);
 * the few lines it shares with them are copies.
 *
 * Conventions every helper follows:
 *   - coordinates are points from the TOP-LEFT of the page (pdfkit's own), sizes are points;
 *   - a text is placed by its BASELINE (`y` is where the letters stand, not the top of the line box), so a layout measured from a picture
 *     can be written down as the picture shows it;
 *   - text goes through printable(): the built-in Helvetica draws only Windows-1252, so a Tamil or Hindi name prints as "?" and the rupee
 *     sign as "Rs." (the screen shows the text as typed); nothing is ever cut: wrapLines() makes lines that fit, fit() clips with "...".
 */

/** The four faces, by the short names the layouts use. */
export const F = { r: 'Helvetica', b: 'Helvetica-Bold', i: 'Helvetica-Oblique', bi: 'Helvetica-BoldOblique' };
const face = (f) => F[f] || f || F.r;

// ---------------------------------------------------------------------------------------------------------------------------------
// text safety (the behaviour of pdf-text.js: a copy)
// ---------------------------------------------------------------------------------------------------------------------------------

// The characters Windows-1252 has in the 0x80 to 0x9F slots (0x20-0x7E and 0xA0-0xFF are drawable as they are).
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
// Characters that take no room and show nothing: zero-width spaces and joiners, direction marks, the byte order mark, variation selectors.
const isInvisible = (ch) => {
  const c = ch.codePointAt(0);
  return (c >= 0x200b && c <= 0x200f) || c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x2064) || (c >= 0xfe00 && c <= 0xfe0f) || c === 0xfeff;
};
const drawable = (ch) => {
  const c = ch.codePointAt(0);
  return (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || CP1252_EXTRA.has(ch);
};

/** `text` as the built-in font can draw it: lines kept, tabs as spaces, "Rs." for the rupee sign, one "?" for each run of anything else. */
export function printable(text) {
  let out = '';
  let unknown = false;
  for (const ch of String(text ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/\u20b9/g, 'Rs.')) {
    if (ch === '\n' || drawable(ch)) { out += ch; unknown = false; } else if (!isInvisible(ch) && !unknown) { out += '?'; unknown = true; }
  }
  return out;
}

/**
 * The lines `text` makes in `width` points of `font` at `size`: a new line where the text has one, else where the next word would not
 * fit (a word wider than the width is broken by letters). The text is made printable first. Spaces inside a line are kept as typed; the
 * spaces where a line breaks are dropped. Always at least one line.
 */
export function wrapLines(doc, text, width, font, size) {
  doc.font(face(font)).fontSize(size);
  const w = (s) => doc.widthOfString(s);
  const out = [];
  for (const para of printable(text).split('\n')) {
    let line = '';
    const push = () => { out.push(line.replace(/ +$/, '')); line = ''; };
    for (const token of para.match(/ +|[^ ]+/g) || []) {
      if (!token.trim()) { if (line) line += token; continue; } // spaces at the start of a line are dropped
      if (w(line + token) <= width) { line += token; continue; }
      if (line) push();
      if (w(token) <= width) { line = token; continue; }
      // a word wider than the box: as many letters as fit on each line
      let chunk = '';
      for (const ch of token) {
        if (chunk && w(chunk + ch) > width) { out.push(chunk); chunk = ''; }
        chunk += ch;
      }
      line = chunk;
    }
    push();
  }
  return out.length ? out : [''];
}

/** `s` (made printable, on one line) clipped with "..." so that it is at most `width` points wide; unchanged when it fits. */
export function fit(doc, s, width, font, size) {
  const text = printable(s).replace(/\s*\n\s*/g, ' ');
  doc.font(face(font)).fontSize(size);
  if (doc.widthOfString(text) <= width) return text;
  const dots = '...';
  if (doc.widthOfString(dots) > width) return '';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) { // the longest start of the text that still fits with the dots
    const mid = Math.ceil((lo + hi) / 2);
    if (doc.widthOfString(text.slice(0, mid).replace(/ +$/, '') + dots) <= width) lo = mid; else hi = mid - 1;
  }
  return text.slice(0, lo).replace(/ +$/, '') + dots;
}

/**
 * One line of text. `y` is the BASELINE. The line sits in the box [x, x + width]: left-aligned at x, right-aligned so that it ends at
 * x + width, or centred in it. With no width the box has no width, so 'right' ends the text at x and 'center' centres it on x.
 * Returns the width drawn. An empty text draws nothing (and returns 0). `underline` draws a rule under the text's own width.
 */
export function textAt(doc, s, x, y, { font = F.r, size = 9.5, align = 'left', width = 0, underline = false } = {}) {
  const text = printable(s).replace(/\s*\n\s*/g, ' ');
  if (!text) return 0;
  doc.font(face(font)).fontSize(size);
  const tw = doc.widthOfString(text);
  const px = align === 'right' ? x + width - tw : align === 'center' ? x + (width - tw) / 2 : x;
  // pdfkit places the top of the line box: the baseline is the font's ascender below it
  doc.text(text, px, y - (doc._font.ascender / 1000) * size, { lineBreak: false });
  if (underline) hline(doc, y + size * 0.1, px, px + tw, Math.max(0.3, size * 0.05));
  return tw;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// lines, the rupee sign, pictures
// ---------------------------------------------------------------------------------------------------------------------------------

/** A horizontal rule at `y` from x1 to x2, `w` points thick, black. Leaves the drawing state as it found it. */
export function hline(doc, y, x1, x2, w = 0.5) {
  doc.save().lineWidth(w).strokeColor('#000').moveTo(x1, y).lineTo(x2, y).stroke().restore();
}

/** A vertical rule at `x` from y1 to y2, `w` points thick, black. Leaves the drawing state as it found it. */
export function vline(doc, x, y1, y2, w = 0.5) {
  doc.save().lineWidth(w).strokeColor('#000').moveTo(x, y1).lineTo(x, y2).stroke().restore();
}

/**
 * The rupee sign as a small drawing (the built-in fonts have none): two bars, the bowl and the leg, `size` points tall from the baseline
 * up, its left edge at x. Returns the width it takes (0.62 x size).
 */
export function drawRupee(doc, x, y, size) {
  const u = size;
  const top = y - 0.716 * u;
  doc.save().lineWidth(0.095 * u).lineCap('butt').lineJoin('miter').strokeColor('#000');
  doc.moveTo(x + 0.02 * u, top + 0.05 * u).lineTo(x + 0.56 * u, top + 0.05 * u).stroke();
  doc.moveTo(x + 0.02 * u, top + 0.235 * u).lineTo(x + 0.56 * u, top + 0.235 * u).stroke();
  doc.moveTo(x + 0.17 * u, top + 0.05 * u).bezierCurveTo(x + 0.66 * u, top + 0.05 * u, x + 0.66 * u, top + 0.43 * u, x + 0.17 * u, top + 0.43 * u).lineTo(x + 0.57 * u, y - 0.015 * u).stroke();
  doc.restore();
  return 0.62 * u;
}

const opened = new WeakMap(); // doc -> Map(buffer -> opened image): a picture used on several pages is stored once
const blends = new WeakMap(); // doc -> the "Multiply" graphics state

/**
 * A PNG or JPEG drawn inside `box` ({ x, y, w, h }), as large as fits without changing its proportions (contain-fit), centred in the
 * box. `multiply` draws it with the blend mode "Multiply", so the white background of a scanned signature or seal does not hide what is
 * under it. Returns the rectangle it took ({ x, y, w, h }), or null when there is no picture, the box is empty or the bytes are not a
 * picture pdfkit can read (the document is then made without it, never failed).
 */
export function drawPicture(doc, buf, box, { multiply = false } = {}) {
  if (!buf || !box || !(box.w > 0) || !(box.h > 0)) return null;
  let cache = opened.get(doc);
  if (!cache) { cache = new Map(); opened.set(doc, cache); }
  let im = cache.get(buf);
  if (!im) {
    try { im = doc.openImage(buf); } catch { return null; }
    if (!(im.width > 0) || !(im.height > 0)) return null;
    cache.set(buf, im);
  }
  const k = Math.min(box.w / im.width, box.h / im.height);
  const w = im.width * k;
  const h = im.height * k;
  const x = box.x + (box.w - w) / 2;
  const y = box.y + (box.h - h) / 2;
  try {
    doc.save();
    if (multiply) {
      let gs = blends.get(doc);
      if (!gs) { gs = doc.ref({ Type: 'ExtGState', BM: 'Multiply' }); gs.end(); blends.set(doc, gs); }
      doc.page.ext_gstates.Mul = gs;
      doc.addContent('/Mul gs');
    }
    doc.image(im, x, y, { width: w, height: h });
  } catch { return null; } finally { doc.restore(); }
  return { x, y, w, h };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// money and dates
// ---------------------------------------------------------------------------------------------------------------------------------

const whole = (paise) => { const p = Math.round(Number(paise) || 0); return { neg: p < 0, rupees: Math.floor(Math.abs(p) / 100), paise: Math.abs(p) % 100 }; };

/** Paise as rupees with Indian grouping and two decimals: 123456789 -> "12,34,567.89". */
export function inr(paise) {
  const { neg, rupees, paise: ps } = whole(paise);
  let r = String(rupees);
  if (r.length > 3) r = `${r.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${r.slice(-3)}`;
  return `${neg ? '-' : ''}${r}.${String(ps).padStart(2, '0')}`;
}

/** Paise as plain rupees with two decimals and no grouping: 123456789 -> "1234567.89". */
export function plain(paise) {
  const { neg, rupees, paise: ps } = whole(paise);
  return `${neg ? '-' : ''}${rupees}.${String(ps).padStart(2, '0')}`;
}

/** [yyyy, mm, dd] of a plain yyyy-mm-dd day, or of a moment as the calendar shows it in India; null when it is no date. */
function dayOf(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split('-');
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).split('-');
}

/** 21-10-2026 (a plain yyyy-mm-dd day is taken as it is; a date or a timestamp is read as the India day); '' for no date. */
export function dmy(v) {
  const p = dayOf(v);
  return p ? `${p[2]}-${p[1]}-${p[0]}` : '';
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The ledger's date, day without a zero: 1-Apr-26; '' for no date. */
export function tallyDate(v) {
  const p = dayOf(v);
  return p ? `${Number(p[2])}-${MONTHS[Number(p[1]) - 1]}-${p[0].slice(2)}` : '';
}

// ---------------------------------------------------------------------------------------------------------------------------------
// finishing
// ---------------------------------------------------------------------------------------------------------------------------------

/** Ends the document and gives back the whole PDF as one buffer. */
export function collect(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

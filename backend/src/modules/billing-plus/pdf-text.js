/**
 * Text for the boxed price sheet (pdf-gst.js priceSheet).
 *
 * pdfkit's built-in Helvetica draws the Windows-1252 letters only. Any other character (a Tamil or Hindi name, a rupee sign, an
 * emoji) is drawn as some other, wrong Latin letter and counted as zero wide, which also throws the layout off. printable() swaps
 * what the font cannot draw for a "?" (one for each run of such characters) and the rupee sign for "Rs.", so text in another
 * script shows that something is there instead of printing as nonsense; the browser view shows the same text as typed.
 * wrapLines() breaks text into lines that fit a width, so a row can be as tall as its text needs and nothing is cut.
 */

// The characters Windows-1252 has above the ASCII range (0xA0 to 0xFF are all drawable) in the 0x80 to 0x9F slots.
const CP1252_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
// Characters that take no room and show nothing (zero-width spaces and joiners, direction marks, the byte order mark, variation selectors).
const isInvisible = (ch) => { const c = ch.codePointAt(0); return (c >= 0x200b && c <= 0x200f) || c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x2064) || (c >= 0xfe00 && c <= 0xfe0f) || c === 0xfeff; };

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
 * The lines `text` (already printable) makes in `width` points of `font` at `size`: a new line where the text has one, else where the
 * next word would not fit (a word wider than the width is broken by letters). Spaces inside a line are kept as typed; the spaces where
 * a line breaks are dropped. Always at least one line.
 */
export function wrapLines(doc, text, width, font, size) {
  doc.font(font).fontSize(size);
  const w = (s) => doc.widthOfString(s);
  const out = [];
  for (const para of String(text ?? '').split('\n')) {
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

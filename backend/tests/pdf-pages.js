import zlib from 'node:zlib';

/**
 * The text of a PDF made by pdfkit, page by page, without any library: each page's content stream is inflated and the text operators
 * are read back (pdfkit writes each piece of text as a TJ array of hex strings in the built-in font's own encoding, Windows-1252).
 *
 * pdfPages(buffer) gives one array for each page (in page order) of the pieces of text in the order they were drawn, so a test can say
 * what is on page 2 and what is not. A picture on a page is a stream of its own and is never taken for text. Vector drawings (the rupee
 * sign, the rules of the boxes) are not text and are not in it.
 */
export function pdfPages(buffer, placed = false) {
  const s = buffer.toString('latin1'); // one character for each byte, so offsets in the string are offsets in the buffer
  const objects = new Map();
  for (const m of s.matchAll(/(\d+) 0 obj\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endobj', start);
    if (end < 0) break;
    objects.set(Number(m[1]), { start, end });
  }
  const dict = (n) => {
    const o = objects.get(n);
    const body = s.slice(o.start, o.end);
    const at = body.indexOf('stream');
    return at < 0 ? body : body.slice(0, at);
  };
  const stream = (n) => {
    const o = objects.get(n);
    const body = s.slice(o.start, o.end);
    const at = body.search(/stream\r?\n/);
    if (at < 0) return '';
    const from = o.start + at + body.slice(at).match(/stream\r?\n/)[0].length;
    const to = s.indexOf('endstream', from);
    try { return zlib.inflateSync(buffer.subarray(from, to)).toString('latin1'); } catch { return to >= 0 ? s.slice(from, to) : ''; }
  };
  // placed: every piece of text with where it starts on the page and its size, for a test that looks for text printed over other text
  const where = (content) => {
    const out = [];
    for (const t of content.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm\s*\/F\d+ ([\d.]+) Tf\s*\[([^\]]*)\]\s*TJ/g)) {
      let line = '';
      for (const h of t[4].matchAll(/<([0-9a-fA-F]*)>/g)) line += Buffer.from(h[1], 'hex').toString('latin1');
      out.push({ x: Number(t[1]), y: Number(t[2]), size: Number(t[3]), text: line });
    }
    return out;
  };
  const text = (content) => {
    const out = [];
    for (const t of content.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
      let line = '';
      for (const h of t[1].matchAll(/<([0-9a-fA-F]*)>/g)) line += Buffer.from(h[1], 'hex').toString('latin1');
      out.push(line);
    }
    return out;
  };

  // The page tree's own order: /Kids of the /Pages object, each a page whose /Contents is one stream.
  const root = [...objects.keys()].find((n) => /\/Type \/Pages\b/.test(dict(n)) && !/\/Parent\b/.test(dict(n)));
  const kids = root === undefined ? [] : [...(dict(root).match(/\/Kids \[([^\]]*)\]/)?.[1] || '').matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
  return kids.map((page) => {
    const contents = dict(page).match(/\/Contents (\d+) 0 R/);
    return contents ? (placed ? where : text)(stream(Number(contents[1]))) : [];
  });
}

/**
 * The text of each page with its place: { x, y, size, text } for every piece (y counts up the page, in points). The pieces that sit on one
 * another are listed by overprints(): two pieces on different baselines, less than 0.6 of a line apart, whose letters run over the same
 * stretch of the line (a letter is taken as 0.4 of the type size wide, less than any real one, so only real overlaps are found).
 */
export const pdfPlaced = (buffer) => pdfPages(buffer, true);
export function overprints(placed) {
  const found = [];
  placed.forEach((page, p) => {
    for (let i = 0; i < page.length; i++) {
      for (let j = i + 1; j < page.length; j++) {
        const a = page[i]; const b = page[j];
        const dy = Math.abs(a.y - b.y);
        if (dy < 0.05 || dy >= 0.6 * Math.min(a.size, b.size)) continue;
        const wa = a.text.length * a.size * 0.4; const wb = b.text.length * b.size * 0.4;
        if (a.x < b.x + wb - 1 && b.x < a.x + wa - 1) found.push(`page ${p + 1}: "${a.text}" over "${b.text}"`);
      }
    }
  });
  return found;
}

/** Every piece of text of every page, in one list. */
export const pdfText = (buffer) => pdfPages(buffer).flat();

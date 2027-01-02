import zlib from 'node:zlib';
import PDFDocument from 'pdfkit';

/**
 * A geometry reader for the PDFs pdfkit writes, without any library: for each page it gives the text (with where it stands), the
 * straight lines that were stroked (rules), and the pictures, so a layout test can assert "this text starts at x = 130.5, that rule is
 * at y = 113.3" without looking at a picture.
 *
 *   readPdf(buffer) -> { pages: [{ width, height, texts: [{ s, x, y, size, font, w }], rules: [{ x1, y1, x2, y2, w }], images: [{ x, y, w, h }] }] }
 *
 * Every coordinate is in points counted from the TOP-LEFT of the page (y grows downwards). For a text, (x, y) is the start of its
 * BASELINE and `w` its drawn width (so the right edge is x + w); `size` is the font size as drawn and `font` the base font name
 * ('Helvetica-Bold'). A rule's w is its stroke width; the four sides of a stroked rectangle are four rules; a line is given with
 * x1 <= x2 and y1 <= y2 when it is horizontal or vertical. A thin filled rectangle counts as a rule too. A picture's box is the
 * place it was drawn in. Curves are not rules (they are counted in `curves`).
 *
 * It follows the content stream's own operators (q Q cm w m l c re h S s f B n BT ET Tf Tm Td T* Tj TJ Do), so a transformed
 * drawing (scaled, moved) is read where it lands on the page.
 */

const TOKEN = /\s*(?:(\[)|(\])|(<<)|(>>)|<([0-9a-fA-F\s]*)>|\(((?:\\[\s\S]|[^\\()])*)\)|\/([^\s/[\]()<>]+)|([+-]?(?:\d+\.?\d*|\.\d+))|([A-Za-z'"*]+))/y;

const win1252 = new TextDecoder('windows-1252');
const decodeHex = (h) => win1252.decode(Buffer.from(h.replace(/\s+/g, ''), 'hex'));
const decodeLiteral = (t) => win1252.decode(Buffer.from(t.replace(/\\([\s\S])/g, (_, c) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' })[c] ?? c), 'latin1'));

function tokens(src) {
  const out = [];
  TOKEN.lastIndex = 0;
  let m;
  while (TOKEN.lastIndex < src.length && (m = TOKEN.exec(src))) {
    if (m[1]) out.push({ t: '[' });
    else if (m[2]) out.push({ t: ']' });
    else if (m[5] !== undefined) out.push({ t: 'str', v: decodeHex(m[5]) });
    else if (m[6] !== undefined) out.push({ t: 'str', v: decodeLiteral(m[6]) });
    else if (m[7] !== undefined) out.push({ t: 'name', v: m[7] });
    else if (m[8] !== undefined) out.push({ t: 'num', v: Number(m[8]) });
    else if (m[9] !== undefined) out.push({ t: 'op', v: m[9] });
    if (m[3] || m[4]) continue;
    if (TOKEN.lastIndex === m.index) TOKEN.lastIndex++; // never stand still
  }
  return out;
}

// [a b c d e f] matrices, PDF style: point (x, y) becomes (a x + c y + e, b x + d y + f)
const mul = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const scaleOf = (m) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
const ID = [1, 0, 0, 1, 0, 0];

// The width of a drawn text: the built-in font's own metrics, as pdfkit measures them when it draws.
let measurer = null;
function widthOf(s, font, size) {
  measurer ||= new PDFDocument({ size: 'A4', margin: 0 });
  try { return Math.round(measurer.font(font || 'Helvetica').fontSize(size).widthOfString(s) * 1000) / 1000; } catch { return 0; }
}

function parseObjects(buffer) {
  const s = buffer.toString('latin1'); // one character per byte, so an offset in the string is an offset in the buffer
  const objects = new Map();
  for (const m of s.matchAll(/(?:^|[\r\n])(\d+) 0 obj\r?\n/g)) {
    const start = m.index + m[0].length;
    const n = Number(m[1]);
    const streamAt = s.slice(start, start + 4000).search(/>>\s*stream\r?\n/);
    const head = streamAt >= 0 ? s.slice(start, start + streamAt + 2) : null;
    if (head !== null && !/\bendobj\b/.test(head)) {
      const open = s.slice(start + streamAt).match(/>>\s*stream\r?\n/)[0];
      const from = start + streamAt + open.length;
      const len = head.match(/\/Length (\d+)(?! \d+ R)/);
      const to = len ? from + Number(len[1]) : s.indexOf('endstream', from);
      objects.set(n, { dict: head, data: buffer.subarray(from, to) });
    } else {
      const end = s.indexOf('endobj', start);
      objects.set(n, { dict: s.slice(start, end < 0 ? s.length : end), data: null });
    }
  }
  return objects;
}

export function readPdf(buffer) {
  const objects = parseObjects(buffer);
  const dictOf = (n) => objects.get(n)?.dict || '';
  const inflate = (n) => {
    const o = objects.get(n);
    if (!o?.data) return '';
    try { return zlib.inflateSync(o.data).toString('latin1'); } catch { return o.data.toString('latin1'); }
  };
  const ref = (text, key) => text.match(new RegExp(`/${key} (\\d+) 0 R`))?.[1];

  // the page tree's own order
  const pageIds = [];
  const walk = (n) => {
    const d = dictOf(n);
    if (/\/Type \/Pages\b/.test(d)) {
      for (const k of (d.match(/\/Kids \[([^\]]*)\]/)?.[1] || '').matchAll(/(\d+) 0 R/g)) walk(Number(k[1]));
    } else if (/\/Type \/Page\b/.test(d)) pageIds.push(n);
  };
  const root = [...objects.keys()].find((n) => /\/Type \/Pages\b/.test(dictOf(n)) && !/\/Parent\b/.test(dictOf(n)));
  if (root !== undefined) walk(root);

  const pages = pageIds.map((pid) => {
    const pd = dictOf(pid);
    const box = (pd.match(/\/MediaBox \[([^\]]*)\]/)?.[1] || '0 0 595.28 841.89').trim().split(/\s+/).map(Number);
    const width = box[2] - box[0];
    const height = box[3] - box[1];
    const resText = ref(pd, 'Resources') ? dictOf(Number(ref(pd, 'Resources'))) : pd;
    const fonts = {};
    const fontBlock = resText.match(/\/Font\s*<<([\s\S]*?)>>/)?.[1] || '';
    for (const f of fontBlock.matchAll(/\/(\S+)\s+(\d+) 0 R/g)) fonts[f[1]] = dictOf(Number(f[2])).match(/\/BaseFont \/(\S+)/)?.[1] || f[1];
    const contentRefs = pd.match(/\/Contents (\[[^\]]*\]|\d+ 0 R)/)?.[1] || '';
    const content = [...contentRefs.matchAll(/(\d+) 0 R/g)].map((m) => inflate(Number(m[1]))).join('\n');

    const out = { width, height, texts: [], rules: [], images: [], curves: 0 };
    // device space is the PDF's own (origin bottom-left); `top` turns a y into "from the top of the page"
    const top = (y) => height - y;
    const round = (v) => Math.round(v * 1000) / 1000;

    let ctm = ID;
    let lw = 1;
    const stack = [];
    let font = '';
    let fsize = 0;
    let tm = ID; // text matrix
    let tlm = ID; // text line matrix
    let leading = 0;
    let path = []; // { type: 'm'|'l'|'re'|'c', pts }
    let cur = null;
    let start = null;

    const rule = (ax, ay, bx, by, w) => {
      const [x1, y1] = apply(ctm, ax, ay);
      const [x2, y2] = apply(ctm, bx, by);
      let r = { x1: round(x1), y1: round(top(y1)), x2: round(x2), y2: round(top(y2)), w: round(w * scaleOf(ctm)) };
      if (r.x1 > r.x2 || (r.x1 === r.x2 && r.y1 > r.y2)) r = { ...r, x1: r.x2, y1: r.y2, x2: r.x1, y2: r.y1 };
      out.rules.push(r);
    };
    const showText = (str) => {
      if (!str) return;
      const m = mul(tm, ctm);
      const [x, y] = apply(ctm, ...apply(tm, 0, 0)); // the baseline start on the page
      const size = fsize * scaleOf(m);
      out.texts.push({ s: str, x: round(x), y: round(top(y)), size: round(size), font, w: widthOf(str, font, size) });
    };

    const ops = tokens(content);
    const args = [];
    let arrays = [];
    for (const tk of ops) {
      if (tk.t === '[') { arrays.push([]); continue; }
      if (tk.t === ']') { const a = arrays.pop(); (arrays.length ? arrays[arrays.length - 1] : args).push({ t: 'arr', v: a }); continue; }
      if (tk.t !== 'op') { (arrays.length ? arrays[arrays.length - 1] : args).push(tk); continue; }
      const nums = args.filter((a) => a.t === 'num').map((a) => a.v);
      switch (tk.v) {
        case 'q': stack.push({ ctm, lw }); break;
        case 'Q': { const p = stack.pop(); if (p) { ctm = p.ctm; lw = p.lw; } break; }
        case 'cm': if (nums.length === 6) ctm = mul(nums, ctm); break;
        case 'w': lw = nums[0] ?? lw; break;
        case 'm': cur = start = [nums[0], nums[1]]; path.push({ type: 'm', pts: [cur] }); break;
        case 'l': path.push({ type: 'l', pts: [cur, [nums[0], nums[1]]] }); cur = [nums[0], nums[1]]; break;
        case 'c': path.push({ type: 'c', pts: [cur, [nums[4], nums[5]]] }); cur = [nums[4], nums[5]]; break;
        case 'v': case 'y': path.push({ type: 'c', pts: [cur, [nums[2], nums[3]]] }); cur = [nums[2], nums[3]]; break;
        case 're': {
          const [x, y, w, h] = nums;
          path.push({ type: 're', pts: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]] });
          cur = start = [x, y];
          break;
        }
        case 'h': if (cur && start) { path.push({ type: 'l', pts: [cur, start] }); cur = start; } break;
        case 'S': case 's': case 'B': case 'b': case 'B*': case 'b*': {
          if (tk.v === 's' || tk.v === 'b' || tk.v === 'b*') if (cur && start) path.push({ type: 'l', pts: [cur, start] });
          for (const seg of path) {
            if (seg.type === 'l') rule(seg.pts[0][0], seg.pts[0][1], seg.pts[1][0], seg.pts[1][1], lw);
            else if (seg.type === 'c') out.curves++;
            else if (seg.type === 're') {
              const p = seg.pts;
              for (let i = 0; i < 4; i++) rule(p[i][0], p[i][1], p[(i + 1) % 4][0], p[(i + 1) % 4][1], lw);
            }
          }
          path = []; cur = start = null;
          break;
        }
        case 'f': case 'F': case 'f*': {
          for (const seg of path) {
            if (seg.type !== 're') continue;
            const [a, , c] = seg.pts;
            const w = Math.abs(c[0] - a[0]) * scaleOf(ctm);
            const h = Math.abs(c[1] - a[1]) * scaleOf(ctm);
            if (Math.min(w, h) <= 1.5 && Math.max(w, h) > 1.5) {
              if (h <= w) rule(a[0], (a[1] + c[1]) / 2, c[0], (a[1] + c[1]) / 2, Math.abs(c[1] - a[1]));
              else rule((a[0] + c[0]) / 2, a[1], (a[0] + c[0]) / 2, c[1], Math.abs(c[0] - a[0]));
            }
          }
          path = []; cur = start = null;
          break;
        }
        case 'n': path = []; cur = start = null; break;
        case 'BT': tm = ID; tlm = ID; break;
        case 'Tf': { const nm = args.find((a) => a.t === 'name'); font = fonts[nm?.v] || nm?.v || ''; fsize = nums[0] ?? fsize; break; }
        case 'TL': leading = nums[0] ?? leading; break;
        case 'Tm': if (nums.length === 6) { tm = nums; tlm = nums; } break;
        case 'Td': tlm = mul([1, 0, 0, 1, nums[0], nums[1]], tlm); tm = tlm; break;
        case 'TD': leading = -nums[1]; tlm = mul([1, 0, 0, 1, nums[0], nums[1]], tlm); tm = tlm; break;
        case 'T*': tlm = mul([1, 0, 0, 1, 0, -leading], tlm); tm = tlm; break;
        case 'Tj': showText(args.find((a) => a.t === 'str')?.v); break;
        case 'TJ': showText((args.find((a) => a.t === 'arr')?.v || []).filter((a) => a.t === 'str').map((a) => a.v).join('')); break;
        case 'Do': {
          const [x1, y1] = apply(ctm, 0, 0);
          const [x2, y2] = apply(ctm, 1, 1);
          out.images.push({ x: round(Math.min(x1, x2)), y: round(top(Math.max(y1, y2))), w: round(Math.abs(x2 - x1)), h: round(Math.abs(y2 - y1)) });
          break;
        }
        default: break;
      }
      args.length = 0;
      arrays = [];
    }
    return out;
  });
  return { pages };
}

// ---- small helpers for the tests ----

/** The horizontal rules of a page (y1 = y2), at least `min` pt long, top to bottom. */
export const hrules = (page, min = 0) => page.rules.filter((r) => r.y1 === r.y2 && r.x2 - r.x1 >= min).sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1);
/** The vertical rules of a page (x1 = x2), at least `min` pt long, left to right. */
export const vrules = (page, min = 0) => page.rules.filter((r) => r.x1 === r.x2 && r.y2 - r.y1 >= min).sort((a, b) => a.x1 - b.x1 || a.y1 - b.y1);
/** The text pieces of a page as reading rows: pieces whose baselines are within `tol` pt share a row, each row left to right. */
export function rows(page, tol = 1.2) {
  const list = [...page.texts].sort((a, b) => a.y - b.y || a.x - b.x);
  const out = [];
  for (const t of list) {
    const row = out[out.length - 1];
    if (row && Math.abs(row[0].y - t.y) <= tol) row.push(t); else out.push([t]);
  }
  return out.map((r) => r.sort((a, b) => a.x - b.x));
}
/** Every string of a page in reading order (rows top to bottom, each left to right). */
export const readingOrder = (page, tol) => rows(page, tol).flat().map((t) => t.s);
/** The pieces of text on a page that say exactly `s`. */
export const findText = (page, s) => page.texts.filter((t) => t.s === s);

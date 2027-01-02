import PDFDocument from 'pdfkit';
import { Tenant } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { readFileBuffer } from '../../services/files.service.js';
import { getBillingSettings } from '../billing-plus/settings.js';

/**
 * Letter PDFs (docs/HRMS_PLAN.md H3). renderLetterPdf makes one letter from what it is given: the letterhead
 * (logo, company name and address, as the billing documents print them), the date and reference number, a subject,
 * the body, the signature block and page numbers. A preview carries a diagonal DRAFT watermark; an approved one
 * does not. Everything is plain text: nothing is read as markup. The standard PDF font (Helvetica) prints
 * Latin letters only, so a letter or a payslip with other letters in a name is refused instead of printed with
 * question marks (printable()).
 */

const INK = '#15141f';
const DIM = '#5f5d73';
const LINE = '#cfcdd9';
const MARGIN = { top: 48, bottom: 72, left: 56, right: 56 };

/** Characters Helvetica prints besides plain ASCII and Latin-1: the Windows-1252 punctuation. */
const WIN_ANSI_EXTRA = new Set([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ']);

/** The letters of `text` the PDF font cannot print. */
export function unsupportedChars(text) {
  const bad = new Set();
  for (const ch of String(text ?? '')) {
    const c = ch.codePointAt(0);
    if (c === 10 || c === 9 || c === 13) continue;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(ch)) continue;
    bad.add(ch);
  }
  return [...bad];
}

/**
 * Text as it can be printed. The rupee sign becomes "Rs." (the font has none). Other letters the font cannot
 * print: refused when `strict` (a name or a letter must never be printed wrong), else shown as "?" and counted
 * in `lost` (a free-text label on a payslip).
 */
export function printable(text, { strict = true, what = 'The text' } = {}) {
  const s = String(text ?? '').replace(/\r/g, '').replace(/\t/g, ' ').replace(/₹\s?/g, 'Rs. ');
  const bad = unsupportedChars(s);
  if (!bad.length) return { text: s, lost: 0 };
  if (strict) throw ApiError.badRequest(`${what} has letters the PDF font cannot print (${bad.slice(0, 6).join(' ')}). Write it in English letters.`);
  let lost = 0;
  const out = [...s].map((ch) => (bad.includes(ch) ? (lost += 1, '?') : ch)).join('');
  return { text: out, lost };
}

/** Pictures pdfkit can place: PNG and JPEG. */
async function picture(ctx, id) {
  if (!id) return null;
  try {
    const { file, buffer } = await readFileBuffer(ctx, String(id));
    return /^image\/(png|jpeg)$/.test(file.mime) ? buffer : null;
  } catch (err) {
    logger.warn({ err, id: String(id) }, 'letter pdf: picture not readable');
    return null;
  }
}

/**
 * The company's letterhead, read once: its name and address (as the billing documents print them), the logo
 * and the signature picture of the billing settings.
 */
export async function loadLetterhead(ctx) {
  const [tenant, billing] = await Promise.all([Tenant.findById(ctx.tenantId), getBillingSettings(ctx)]);
  const s = tenant?.settings || {};
  const [logo, signature] = await Promise.all([picture(ctx, billing.logoId), picture(ctx, billing.signatureId)]);
  return {
    company: { name: s.legalName || tenant?.name || '', address: s.address || '', state: s.state || '', phone: s.phone || '', email: s.email || '' },
    logo,
    signature,
  };
}

/** A new A4 page set that keeps every page in memory until finishPdf (page numbers need the count). */
export function startPdf({ title, author, subject }) {
  const doc = new PDFDocument({ size: 'A4', margins: MARGIN, bufferPages: true, info: { Title: title, Author: author || undefined, Subject: subject || undefined } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  return { doc, done };
}

/** The letterhead block: logo and company on the left, a rule below. Returns the y to continue from. */
export function drawLetterhead(doc, { company, logo }) {
  const L = MARGIN.left;
  const W = doc.page.width - MARGIN.left - MARGIN.right;
  let y = MARGIN.top;
  let x = L;
  if (logo) {
    try { doc.image(logo, L, y, { fit: [60, 60] }); x = L + 72; } catch (err) { logger.warn({ err }, 'letter pdf: logo not placed'); }
  }
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(15).text(printable(company.name, { what: 'The company name' }).text, x, y, { width: W - (x - L) });
  const lines = [company.address, [company.state, company.phone, company.email].filter(Boolean).join(' · ')].filter(Boolean).map((l) => printable(l, { strict: false }).text);
  if (lines.length) doc.font('Helvetica').fontSize(8.5).fillColor(DIM).text(lines.join('\n'), x, doc.y + 2, { width: W - (x - L) });
  y = Math.max(doc.y, y + (logo ? 62 : 0)) + 8;
  doc.moveTo(L, y).lineTo(L + W, y).lineWidth(1).strokeColor(INK).stroke();
  return y + 14;
}

/** The DRAFT watermark across the current page. */
function watermark(doc) {
  const w = doc.page.width;
  const h = doc.page.height;
  doc.save();
  doc.fillColor('#b91c1c').opacity(0.1).font('Helvetica-Bold').fontSize(130);
  doc.rotate(-45, { origin: [w / 2, h / 2] });
  doc.text('DRAFT', 0, h / 2 - 70, { width: w, align: 'center', lineBreak: false });
  doc.restore();
}

/** Page numbers (and the watermark of a preview) on every page, then closes the document. */
export function finishPdf(doc, { footerLeft, draft = false }) {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    if (draft) watermark(doc);
    const keep = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // so that writing in the foot margin does not add a page
    const y = doc.page.height - 44;
    const W = doc.page.width - MARGIN.left - MARGIN.right;
    doc.font('Helvetica').fontSize(8).fillColor(DIM);
    if (footerLeft) doc.text(footerLeft, MARGIN.left, y, { width: W / 2, align: 'left', lineBreak: false });
    doc.text(`Page ${i + 1} of ${range.count}`, MARGIN.left + W / 2, y, { width: W / 2, align: 'right', lineBreak: false });
    doc.page.margins.bottom = keep;
  }
  doc.end();
}

const dateText = (ymd) => (ymd ? new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');

/** A date as letters print it ("5 Jan 2027"). */
export const letterDate = dateText;

/** Splits plain letter text into blocks: headings ("## "), bullets ("- ") and paragraphs. */
export function letterBlocks(text) {
  const blocks = [];
  for (const raw of String(text || '').replace(/\r/g, '').split(/\n{2,}/)) {
    let para = [];
    const flush = () => { if (para.length) { blocks.push({ kind: 'p', text: para.join('\n') }); para = []; } };
    for (const line of raw.split('\n')) {
      if (/^##\s+/.test(line)) { flush(); blocks.push({ kind: 'h', text: line.replace(/^##\s+/, '') }); }
      else if (/^-\s+/.test(line)) { flush(); blocks.push({ kind: 'li', text: line.replace(/^-\s+/, '') }); }
      else if (line.trim()) para.push(line);
    }
    flush();
    blocks.push({ kind: 'gap' });
  }
  return blocks;
}

/**
 * One letter as a PDF buffer.
 *   input: { referenceNo, letterDate: 'YYYY-MM-DD', subject, text, signatory: { name, title, signed }, draft, letterhead }
 * `letterhead` is what loadLetterhead returns; it is read here when not given. `draft` adds the watermark.
 */
export async function renderLetterPdf(ctx, input) {
  const head = input.letterhead || await loadLetterhead(ctx);
  const ref = printable(input.referenceNo || '', { what: 'The reference number' }).text;
  const subject = printable(input.subject || '', { what: 'The subject' }).text;
  const text = printable(input.text, { what: 'The letter' }).text;
  const sig = input.signatory || {};
  const sigName = printable(sig.name || '', { what: 'The signatory name' }).text;
  const sigTitle = printable(sig.title || '', { what: 'The signatory title' }).text;
  const { doc, done } = startPdf({ title: subject || ref || 'Letter', author: head.company.name, subject: ref });
  const L = MARGIN.left;
  const W = doc.page.width - MARGIN.left - MARGIN.right;

  let y = drawLetterhead(doc, head);
  doc.font('Helvetica').fontSize(10).fillColor(INK);
  if (ref) doc.text(`Ref: ${ref}`, L, y, { width: W / 2, align: 'left' });
  doc.text(`Date: ${dateText(input.letterDate)}`, L + W / 2, y, { width: W / 2, align: 'right' });
  y = doc.y + 16;
  doc.x = L;
  doc.y = y;
  if (subject) {
    doc.font('Helvetica-Bold').fontSize(11.5).fillColor(INK).text(subject, L, y, { width: W });
    doc.moveDown(0.8);
  }

  const bottom = () => doc.page.height - MARGIN.bottom;
  for (const b of letterBlocks(text)) {
    if (b.kind === 'gap') { doc.moveDown(0.5); continue; }
    if (b.kind === 'h') doc.font('Helvetica-Bold').fontSize(10.5).fillColor(INK).text(b.text, L, doc.y, { width: W });
    else if (b.kind === 'li') doc.font('Helvetica').fontSize(10.5).fillColor(INK).text(`•  ${b.text}`, L + 10, doc.y, { width: W - 10, lineGap: 2 });
    else doc.font('Helvetica').fontSize(10.5).fillColor(INK).text(b.text, L, doc.y, { width: W, lineGap: 3, align: 'left' });
  }

  // The signature block stays together on one page.
  const need = 120;
  if (doc.y + need > bottom()) doc.addPage();
  doc.moveDown(1.5);
  doc.font('Helvetica').fontSize(10).fillColor(INK).text(`For ${printable(head.company.name, { what: 'The company name' }).text}`, L, doc.y, { width: W });
  const sy = doc.y + 6;
  if (sig.signed && head.signature) {
    try { doc.image(head.signature, L, sy, { fit: [130, 46] }); } catch (err) { logger.warn({ err }, 'letter pdf: signature not placed'); }
  }
  const ly = sy + 52;
  doc.moveTo(L, ly).lineTo(L + 170, ly).lineWidth(0.7).strokeColor(LINE).stroke();
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(sigName, L, ly + 4, { width: W });
  if (sigTitle) doc.font('Helvetica').fontSize(9.5).fillColor(DIM).text(sigTitle, L, doc.y, { width: W });

  finishPdf(doc, { footerLeft: ref, draft: Boolean(input.draft) });
  return done;
}

import { startPdf, drawLetterhead, finishPdf, printable, loadLetterhead, letterDate } from './documents-pdf.js';
import { ymdIST } from './common.js';
import { categoryLabel, conditionLabel, outcomeLabel, STANDARD_TERMS } from './assets-catalog.js';

/**
 * The handover form and the return form of an asset (docs/HRMS_PLAN.md H6) as PDFs, on the company letterhead
 * of the letters (documents-pdf.js: logo, company block, page numbers). Both are printed for the employee to sign:
 * the employee has no page, HR records the signed copy afterwards. Plain text only; the standard PDF font prints
 * Latin letters, so a name with other letters is refused with a message (printable) instead of being printed wrong.
 * The terms are generic wording, not legal advice: the company should have them reviewed by its own adviser, and
 * may write its own (the `handoverTerms` setting).
 */

const INK = '#15141f';
const DIM = '#5f5d73';
const LINE = '#cfcdd9';
const SHADE = '#f3f2f8';

/**
 * A line break typed into a one-line field (a brand, an accessory, a note) would start a line of its own on the form
 * and could pass for one of its labels ("Serial number or service tag"): it is printed as a space. The terms are
 * paragraphs on purpose and are cut at their breaks before they come here.
 */
const oneLine = (t) => t.replace(/\s*\n+\s*/g, ' ').trim();
const strict = (t, what) => oneLine(printable(t, { what }).text);
const lax = (t) => oneLine(printable(t, { strict: false }).text);

/**
 * One form. `kind` is 'handover' or 'return'.
 *   asset: the asset record; employee: { name, title, employeeCode, branch }; assignment: the assignment record;
 *   signatory: { name, title } of the company's letter settings (optional); terms: the company's own text or ''.
 */
export async function renderAssetFormPdf(ctx, { kind, asset, employee, assignment, signatory, terms, letterhead }) {
  const head = letterhead || await loadLetterhead(ctx);
  const isReturn = kind === 'return';
  const r = assignment.return || {};
  const tag = strict(asset.assetTag, 'The asset tag');
  const name = strict(employee.name, 'The employee name');
  const title = isReturn ? 'Asset Return Form' : 'Asset Handover Form';
  const { doc, done } = startPdf({ title: `${title} ${tag}`, author: head.company.name, subject: `${title} ${tag}` });
  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;

  let y = drawLetterhead(doc, head);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(title, L, y, { width: W, align: 'center' });
  y = doc.y + 4;
  doc.font('Helvetica').fontSize(10).fillColor(INK).text(`Asset ID: ${tag}`, L, y, { width: W / 2, align: 'left' });
  doc.text(`Date: ${letterDate(isReturn ? (assignment.returnedAt ? ymdIST(assignment.returnedAt) : assignment.assignedOn) : assignment.assignedOn)}`, L + W / 2, y, { width: W / 2, align: 'right' });
  y = doc.y + 12;

  const rows = (list) => {
    for (const [k, v] of list.filter(([, val]) => val !== '' && val !== null && val !== undefined)) {
      const text = String(v);
      const h = Math.max(doc.heightOfString(text, { width: W * 0.62 }), 12);
      if (y + h > bottom() - 40) { doc.addPage(); y = doc.page.margins.top; }
      doc.font('Helvetica').fontSize(8.5).fillColor(DIM).text(k, L, y + 1, { width: W * 0.34 });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(text, L + W * 0.36, y, { width: W * 0.62 });
      y += h + 5;
      doc.moveTo(L, y - 2).lineTo(L + W, y - 2).lineWidth(0.4).strokeColor(LINE).stroke();
    }
  };
  const heading = (text) => {
    if (y > bottom() - 80) { doc.addPage(); y = doc.page.margins.top; }
    doc.rect(L, y, W, 17).fill(SHADE);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(text, L + 6, y + 4, { width: W - 12 });
    y += 23;
  };
  const list = (items, empty) => {
    doc.font('Helvetica').fontSize(10).fillColor(INK);
    if (!items.length) { doc.text(empty, L + 6, y, { width: W - 12 }); y = doc.y + 8; return; }
    for (const item of items) {
      if (y > bottom() - 40) { doc.addPage(); y = doc.page.margins.top; }
      doc.font('Helvetica').fontSize(10).fillColor(INK).text(`-  ${lax(item)}`, L + 8, y, { width: W - 16 });
      y = doc.y + 2;
    }
    y += 6;
  };

  heading('The asset');
  rows([
    ['Asset ID', tag], ['Category', categoryLabel(asset.category)], ['Brand', asset.brand ? lax(asset.brand) : ''], ['Model', asset.model ? lax(asset.model) : ''],
    ['Name', asset.name ? lax(asset.name) : ''], ['Serial number or service tag', asset.serial ? lax(asset.serial) : 'Not recorded'],
  ]);
  y += 8;
  heading('The employee');
  rows([
    ['Name', name], ['Employee code', employee.employeeCode ? strict(employee.employeeCode, 'The employee code') : 'Not recorded'],
    ['Designation', employee.title ? lax(employee.title) : ''], ['Branch', employee.branch?.name ? lax(employee.branch.name) : ''],
  ]);
  y += 8;

  if (!isReturn) {
    heading('Handover');
    rows([
      ['Assigned on', letterDate(assignment.assignedOn)], ['Condition at handover', conditionLabel(assignment.conditionOut)],
      ['Expected return', assignment.expectedReturn ? letterDate(assignment.expectedReturn) : 'Not set'], ['Note', assignment.note ? lax(assignment.note) : ''],
    ]);
    y += 8;
    heading('Accessories handed over');
    list(assignment.accessoriesOut || [], 'None recorded');
  } else {
    heading('Inspection at return');
    rows([
      ['Assigned on', letterDate(assignment.assignedOn)], ['Condition at handover', conditionLabel(assignment.conditionOut)],
      ['Condition at return', r.conditionIn ? conditionLabel(r.conditionIn) : 'Not inspected (reported missing)'],
      ['Serial number checked', r.serialVerified === null || r.serialVerified === undefined ? 'No serial number on record' : r.serialVerified ? 'Yes, it matches' : 'No, it does not match'],
      ['Proposed next step', r.outcome ? outcomeLabel(r.outcome) : ''], ['What changed', r.note ? lax(r.note) : ''],
    ]);
    y += 8;
    heading('Accessories handed over');
    list(assignment.accessoriesOut || [], 'None recorded');
    heading('Accessories returned');
    list(r.accessoriesReturned || [], 'None');
    if ((r.missing || []).length) { heading('Not returned'); list(r.missing, ''); }
    if ((r.damaged || []).length) { heading('Damaged'); list(r.damaged, ''); }
  }

  heading('Terms');
  doc.font('Helvetica').fontSize(9.5).fillColor(INK);
  const paragraphs = terms && terms.trim() ? terms.trim().split(/\n{1,}/).map((p) => p.trim()).filter(Boolean) : STANDARD_TERMS;
  for (const p of paragraphs) {
    const text = lax(p);
    if (y + doc.heightOfString(text, { width: W - 12 }) > bottom() - 20) { doc.addPage(); y = doc.page.margins.top; }
    doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(text, L + 6, y, { width: W - 12, lineGap: 2 });
    y = doc.y + 5;
  }

  // The two signature lines stay together on one page.
  if (y + 110 > bottom()) { doc.addPage(); y = doc.page.margins.top; }
  y += 34;
  const colW = W / 2 - 20;
  const sign = (x, label, line1, line2) => {
    doc.moveTo(x, y).lineTo(x + colW, y).lineWidth(0.7).strokeColor(INK).stroke();
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(label, x, y + 4, { width: colW });
    if (line1) doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(line1, x, doc.y, { width: colW });
    if (line2) doc.font('Helvetica').fontSize(9).fillColor(DIM).text(line2, x, doc.y, { width: colW });
    doc.font('Helvetica').fontSize(9).fillColor(DIM).text('Date: ____ / ____ / ________', x, doc.y + 6, { width: colW });
  };
  sign(L, isReturn ? 'Employee signature (returned by)' : 'Employee signature (received by)', name, employee.employeeCode ? `Code ${strict(employee.employeeCode, 'The employee code')}` : '');
  sign(L + W / 2 + 20, isReturn ? 'HR signature (received and inspected by)' : 'HR signature (issued by)', signatory?.name ? strict(signatory.name, 'The signatory name') : '', signatory?.title ? lax(signatory.title) : '');

  finishPdf(doc, { footerLeft: `${title} ${tag}` });
  return done;
}

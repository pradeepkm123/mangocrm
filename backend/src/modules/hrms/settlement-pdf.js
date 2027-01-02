import {
  startPdf, drawLetterhead, finishPdf, printable, loadLetterhead, letterDate,
} from './documents-pdf.js';
import { LEGAL_BANNER, NEGATIVE_NOTICE, modeLabel } from './settlement-catalog.js';
import { rs } from './settlement-calc.js';
import { totalsOf } from './settlement-lines.js';

/**
 * The full and final settlement statement as a PDF (docs/HRMS_PLAN.md H5), on the company letterhead of the letters
 * (documents-pdf.js). Every figure printed is taken from the stored lines and the totals are worked out from them again
 * here (totalsOf): the statement can never print a total the lines do not add up to. Before the payment it carries the
 * DRAFT watermark; after it, none. The standard PDF font prints Latin letters only: a name or a company name with other
 * letters is refused with a message, a free-text label or reason is printed with "?" for the letter it can not print.
 * The asset purchase value is never on the statement (it is not stored in a line at all).
 */

const INK = '#15141f';
const DIM = '#5f5d73';
const LINE = '#cfcdd9';
const SHADE = '#f3f2f8';

/** A line break typed into a one-line field would start a line of its own on a printed form: it is printed as a space. */
const oneLine = (t) => t.replace(/\s*\n+\s*/g, ' ').trim();
const strict = (t, what) => oneLine(printable(t, { what }).text);
const lax = (t) => oneLine(printable(t, { strict: false }).text);
/** A moment as its India day. */
const ymd = (d) => new Date(new Date(d).getTime() + 330 * 60_000).toISOString().slice(0, 10);

/**
 * `settlement`: the stored settlement (plain). `employee`: { name, title, employeeCode, department, branch: { name }, joinDate }.
 * `people`: a Map of id to { name } for the preparer, the approvers and the person who recorded the payment.
 * `final`: after the payment (no watermark). `referenceNo`: the vault reference of the statement.
 */
export async function renderStatementPdf(ctx, {
  settlement: s, employee, people, referenceNo, final, today, letterhead,
}) {
  const head = letterhead || await loadLetterhead(ctx);
  const name = strict(employee.name, 'The employee name');
  const title = 'Full and Final Settlement Statement';
  const { doc, done } = startPdf({ title: `${title} ${s.settlementNo}`, author: head.company.name, subject: `${title} ${s.settlementNo}` });
  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const who = (id) => (id ? strict(people.get(String(id))?.name || 'Former employee', 'A name') : '');
  const lines = (s.lines || []).map((l) => (l.toObject ? l.toObject() : l));
  const totals = totalsOf(lines); // worked out again from the lines, never taken from what was stored

  let y = drawLetterhead(doc, head);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(title, L, y, { width: W, align: 'center' });
  y = doc.y + 2;
  if (!final) {
    doc.font('Helvetica').fontSize(9).fillColor(DIM).text('Draft: the payment has not been recorded yet', L, y, { width: W, align: 'center' });
    y = doc.y;
  }
  y += 6;
  doc.font('Helvetica').fontSize(10).fillColor(INK).text(`Ref: ${referenceNo}`, L, y, { width: W / 2, align: 'left' });
  doc.text(`Date: ${letterDate(today)}`, L + W / 2, y, { width: W / 2, align: 'right' });
  y = doc.y + 4;
  doc.font('Helvetica').fontSize(8.5).fillColor(DIM).text(`Settlement ${s.settlementNo} - Exit case ${s.caseNo}`, L, y, { width: W });
  y = doc.y + 10;

  const room = (h) => { if (y + h > bottom() - 20) { doc.addPage(); y = doc.page.margins.top; } };
  const heading = (text) => {
    room(60);
    doc.rect(L, y, W, 17).fill(SHADE);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(text, L + 6, y + 4, { width: W - 12 });
    y += 23;
  };
  const rows = (list) => {
    for (const [k, v] of list.filter(([, val]) => val !== '' && val !== null && val !== undefined)) {
      const text = String(v);
      const h = Math.max(doc.heightOfString(text, { width: W * 0.62 }), 12);
      room(h + 6);
      doc.font('Helvetica').fontSize(8.5).fillColor(DIM).text(k, L, y + 1, { width: W * 0.34 });
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(text, L + W * 0.36, y, { width: W * 0.62 });
      y += h + 5;
      doc.moveTo(L, y - 2).lineTo(L + W, y - 2).lineWidth(0.4).strokeColor(LINE).stroke();
    }
  };
  const amountW = 110;
  /** One figure of the statement: the name, a short line of where it comes from (or why it was set), and the amount on the right. */
  const figure = (l) => {
    const label = lax(l.label);
    const detail = l.kind === 'manual' ? `Entered by HR. Reason: ${lax(l.reason || '')}` : l.override ? `Figure set by HR. Reason: ${lax(l.override.reason || '')}` : lax(l.basis?.summary || l.source || '');
    const h1 = doc.heightOfString(label, { width: W - amountW - 10 });
    const h2 = detail ? doc.heightOfString(detail, { width: W - amountW - 10 }) : 0;
    room(h1 + h2 + 10);
    doc.font('Helvetica').fontSize(10).fillColor(INK).text(label, L + 4, y, { width: W - amountW - 10 });
    doc.font('Helvetica').fontSize(10).fillColor(INK).text(rs(l.amountPaise), L + W - amountW, y, { width: amountW, align: 'right', lineBreak: false });
    y += h1 + 1;
    if (detail) {
      doc.font('Helvetica').fontSize(8).fillColor(DIM).text(detail, L + 10, y, { width: W - amountW - 16 });
      y += h2 + 1;
    }
    y += 4;
    doc.moveTo(L, y - 2).lineTo(L + W, y - 2).lineWidth(0.3).strokeColor(LINE).stroke();
  };
  const total = (label, paise, bold = true) => {
    room(22);
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).fillColor(INK).text(label, L + 4, y + 2, { width: W - amountW - 10 });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10.5).fillColor(INK).text(rs(paise), L + W - amountW, y + 2, { width: amountW, align: 'right', lineBreak: false });
    y += 22;
  };

  heading('The employee');
  rows([
    ['Name', name], ['Employee code', employee.employeeCode ? strict(employee.employeeCode, 'The employee code') : 'Not recorded'],
    ['Designation', employee.title ? lax(employee.title) : ''], ['Department', employee.department ? lax(employee.department) : ''], ['Branch', employee.branch?.name ? lax(employee.branch.name) : ''],
    ['Date of joining', employee.joinDate ? letterDate(employee.joinDate) : ''], ['Last working day', letterDate(s.lastDay)],
  ]);
  y += 8;

  const shown = (side) => lines.filter((l) => l.side === side && !l.info);
  heading('Earnings');
  if (!shown('earning').length) { doc.font('Helvetica').fontSize(10).fillColor(INK).text('None', L + 4, y, { width: W }); y = doc.y + 6; }
  for (const l of shown('earning')) figure(l);
  total('Total earnings', totals.earningsPaise);
  y += 6;
  heading('Deductions');
  if (!shown('deduction').length) { doc.font('Helvetica').fontSize(10).fillColor(INK).text('None', L + 4, y, { width: W }); y = doc.y + 6; }
  for (const l of shown('deduction')) figure(l);
  total('Total deductions', totals.deductionsPaise);
  y += 8;

  const net = totals.netPaise;
  room(net < 0 ? 90 : 50);
  doc.rect(L, y, W, 26).lineWidth(1).strokeColor(INK).stroke();
  doc.font('Helvetica-Bold').fontSize(11.5).fillColor(INK).text(net > 0 ? 'Net payable to the employee' : net < 0 ? 'Net amount the employee owes the company' : 'Net: nothing is payable either way', L + 8, y + 7, { width: W - amountW - 20 });
  doc.text(rs(Math.abs(net)), L + W - amountW - 8, y + 7, { width: amountW, align: 'right', lineBreak: false });
  y += 34;
  if (net < 0) {
    doc.font('Helvetica').fontSize(9).fillColor(INK).text(NEGATIVE_NOTICE, L, y, { width: W });
    y = doc.y + 8;
  }

  const notes = lines.filter((l) => l.info);
  if (notes.length) {
    heading('Noted for information: no amount is taken for these');
    for (const l of notes) {
      const text = `-  ${lax(l.label)}`;
      room(doc.heightOfString(text, { width: W - 16 }) + 8);
      doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(text, L + 8, y, { width: W - 16 });
      y = doc.y + 3;
    }
    y += 6;
  }

  // Nothing is paid when the employee owes the company or the net is nil: the record was only closed, and the statement the employee is handed must not say that a payment was made or how.
  const closedUnpaid = ['from_employee', 'nil'].includes(s.payment?.direction);
  heading('Prepared and approved');
  rows([
    ['Prepared by', s.preparedBy ? `${who(s.preparedBy)}${s.preparedAt ? `, ${letterDate(ymd(s.preparedAt))}` : ''}` : ''],
    ['Approved by HR', s.hrApprovedAt ? `${who(s.hrApprovedBy)}, ${letterDate(ymd(s.hrApprovedAt))}` : 'Not yet'],
    ['Approved by the Super Admin', s.saApprovedAt ? `${who(s.saApprovedBy)}, ${letterDate(ymd(s.saApprovedAt))}` : 'Not yet'],
    ...(s.payment ? (closedUnpaid ? [
      ['Closed on', `${letterDate(s.payment.date)}, with nothing paid to the employee`],
      ['Closing reference', lax(s.payment.reference)],
    ] : [
      ['Payment recorded', `${letterDate(s.payment.date)} by ${modeLabel(s.payment.mode)}`],
      ['Payment reference', lax(s.payment.reference)],
    ]) : []),
  ]);
  y += 8;

  room(64);
  doc.font('Helvetica').fontSize(8).fillColor(DIM).text(lax(LEGAL_BANNER), L, y, { width: W, lineGap: 1.5 });
  y = doc.y + 24;
  room(80);
  const colW = W / 2 - 20;
  const sign = (x, label, line1) => {
    doc.moveTo(x, y + 30).lineTo(x + colW, y + 30).lineWidth(0.7).strokeColor(INK).stroke();
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(label, x, y + 34, { width: colW });
    if (line1) doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(line1, x, doc.y, { width: colW });
    doc.font('Helvetica').fontSize(9).fillColor(DIM).text('Date: ____ / ____ / ________', x, doc.y + 6, { width: colW });
  };
  sign(L, 'Employee signature (received and agreed)', name);
  sign(L + W / 2 + 20, 'For the company', '');

  finishPdf(doc, { footerLeft: `${title} ${referenceNo}`, draft: !final });
  return done;
}


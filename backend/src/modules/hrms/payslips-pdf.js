import { startPdf, drawLetterhead, finishPdf, printable, loadLetterhead, letterDate } from './documents-pdf.js';

/**
 * One payslip as a PDF (docs/HRMS_PLAN.md H3). It prints what payslipModel (payslips.js) hands it, which is
 * what the finalised payroll snapshot carries and nothing else: a line the snapshot does not have is not printed.
 */

const INK = '#15141f';
const DIM = '#5f5d73';
const LINE = '#cfcdd9';
const SHADE = '#f3f2f8';
const money = (p) => `Rs. ${((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Renders the payslip. `lossy` counts the letters of free-text labels that the font cannot print and that were
 * shown as "?" (a name that cannot be printed is refused instead).
 */
export async function renderPayslipPdf(ctx, { model, monthLabel, letterhead }) {
  const head = letterhead || await loadLetterhead(ctx);
  let lossy = 0;
  const label = (t) => { const r = printable(t, { strict: false }); lossy += r.lost; return r.text; };
  const strict = (t, what) => printable(t, { what }).text;
  const e = model.employee;
  const name = strict(e.name, 'The employee name');
  const code = e.code ? strict(e.code, 'The employee code') : '';
  const { doc, done } = startPdf({ title: `Payslip ${monthLabel} - ${name}`, author: head.company.name, subject: `Payslip ${monthLabel}` });
  const L = doc.page.margins.left;
  const W = doc.page.width - L - doc.page.margins.right;

  let y = drawLetterhead(doc, head);
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(`Payslip for ${monthLabel}`, L, y, { width: W, align: 'center' });
  y = doc.y + 12;

  // The person: only what is recorded.
  const facts = [
    ['Employee', name], ['Employee code', code], ['Designation', e.title ? label(e.title) : ''], ['Branch', e.branch ? label(e.branch) : ''],
    ['Date of joining', e.joinDate ? letterDate(e.joinDate) : ''],
    ['Days in the month', model.attendance.daysInMonth ?? ''], ['Paid days', model.attendance.paidDays ?? ''], ['Loss of pay days', model.attendance.lopDays ?? ''],
    ['Bank', model.bank ? label([model.bank.bankName, model.bank.masked].filter(Boolean).join(' · ')) : ''],
  ].filter(([, v]) => v !== '' && v !== null && v !== undefined);
  const half = Math.ceil(facts.length / 2);
  const colW = W / 2 - 8;
  const top = y;
  facts.forEach(([k, v], i) => {
    const x = i < half ? L : L + W / 2 + 8;
    const yy = top + (i < half ? i : i - half) * 17;
    doc.font('Helvetica').fontSize(8.5).fillColor(DIM).text(k, x, yy, { width: colW * 0.4 });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(String(v), x + colW * 0.4, yy - 1, { width: colW * 0.6 });
  });
  y = top + half * 17 + 10;

  const table = (title, rows, totalRow) => {
    if (!rows.length && !totalRow) return;
    if (y > doc.page.height - 150) { doc.addPage(); y = doc.page.margins.top; }
    doc.rect(L, y, W, 18).fill(SHADE);
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(title, L + 6, y + 5, { width: W * 0.65 });
    doc.text('Amount', L + W * 0.65, y + 5, { width: W * 0.35 - 6, align: 'right' });
    y += 22;
    for (const r of rows) {
      if (y > doc.page.height - 100) { doc.addPage(); y = doc.page.margins.top; }
      doc.font(r.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor(INK);
      const text = label(r.label);
      const h = Math.max(doc.heightOfString(text, { width: W * 0.65 - 6 }), 12);
      doc.text(text, L + 6, y, { width: W * 0.65 - 6 });
      doc.text(money(r.amount), L + W * 0.65, y, { width: W * 0.35 - 6, align: 'right' });
      y += h + 5;
      doc.moveTo(L, y - 2).lineTo(L + W, y - 2).lineWidth(0.4).strokeColor(LINE).stroke();
    }
    if (totalRow) {
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(totalRow.label, L + 6, y + 2, { width: W * 0.65 - 6 });
      doc.text(money(totalRow.amount), L + W * 0.65, y + 2, { width: W * 0.35 - 6, align: 'right' });
      y += 20;
    } else y += 6;
  };

  table('Earnings', model.earnings.map((l) => ({ label: l.label, amount: l.amount })), model.grossEarnings === null ? null : { label: 'Gross earnings', amount: model.grossEarnings });
  y += 6;
  table('Statutory deductions', model.statutory.lines.map((l) => ({ label: l.label, amount: l.amount })), model.statutory.lines.length && model.statutory.total !== null ? { label: 'Total statutory deductions', amount: model.statutory.total } : null);
  table('Approved additional deductions', model.additional.lines.map((l) => ({ label: l.label, amount: l.amount })), model.additional.lines.length && model.additional.total !== null ? { label: 'Total additional deductions', amount: model.additional.total } : null);
  y += 4;
  if (y > doc.page.height - 130) { doc.addPage(); y = doc.page.margins.top; }
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor(INK).text('Total deductions', L + 6, y, { width: W * 0.65 - 6 });
  doc.text(money(model.totalDeductions), L + W * 0.65, y, { width: W * 0.35 - 6, align: 'right' });
  y += 24;
  doc.rect(L, y, W, 28).lineWidth(1).strokeColor(INK).stroke();
  doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text('Net salary', L + 8, y + 8, { width: W * 0.6 });
  doc.text(money(model.net), L + W * 0.55, y + 8, { width: W * 0.45 - 8, align: 'right' });
  y += 40;
  if (model.paymentDate) {
    doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(`Payment date: ${letterDate(model.paymentDate)}`, L, y, { width: W });
    y = doc.y + 6;
  }
  doc.font('Helvetica').fontSize(8).fillColor(DIM).text('This is a computer-generated payslip made from the finalised payroll. It needs no signature.', L, y + 6, { width: W });

  finishPdf(doc, { footerLeft: `Payslip ${monthLabel}${code ? ` · ${code}` : ''}`, draft: false });
  return { buffer: await done, lossy };
}

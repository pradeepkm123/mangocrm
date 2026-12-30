import PDFDocument from 'pdfkit';
import { Customer } from '../../models/index.js';

const money = (p) => `Rs. ${((p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d) => new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });

/**
 * A dealer's bill to an end customer, as the customer downloads it from their pages: the shop, the
 * customer, the lines with their serial numbers, tax and the total. Nothing about what the shop paid.
 */
export async function invoicePdf(tenantId, sale, shop) {
  const sc = shop?.customerId ? await Customer.findOne({ tenantId, _id: shop.customerId }).setOptions({ allBranches: true }).select('address city state pincode phone email gstin').lean() : null;
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Bill ${sale.number}` } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const L = 40;
  const W = doc.page.width - 80;
  const ink = '#1f2937';
  const dim = '#6b7280';

  doc.fillColor(ink).font('Helvetica-Bold').fontSize(16).text(shop?.name || 'Shop', L, 40, { width: W * 0.6 });
  const where = [sc?.address, [sc?.city, sc?.state, sc?.pincode].filter(Boolean).join(', '), [sc?.phone, sc?.email].filter(Boolean).join(' · '), sc?.gstin ? `GSTIN ${sc.gstin}` : ''].filter(Boolean).join('\n');
  if (where) doc.font('Helvetica').fontSize(9).fillColor(dim).text(where, L, doc.y + 2, { width: W * 0.6 });
  doc.fillColor(ink).font('Helvetica-Bold').fontSize(14).text('Bill', L, 40, { width: W, align: 'right' });
  doc.font('Helvetica').fontSize(10).text(sale.number, L, 60, { width: W, align: 'right' }).text(day(sale.date), L, 74, { width: W, align: 'right' });

  let y = Math.max(doc.y, 110) + 16;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(dim).text('BILLED TO', L, y);
  doc.font('Helvetica').fontSize(10).fillColor(ink).text([sale.customer?.name, sale.customer?.phone, sale.customer?.email, sale.customer?.address].filter(Boolean).join('\n'), L, doc.y + 2, { width: W * 0.6 });

  y = doc.y + 18;
  const cols = [
    { k: 'Item', w: W * 0.46, a: 'left' }, { k: 'Qty', w: W * 0.08, a: 'right' }, { k: 'Rate', w: W * 0.16, a: 'right' },
    { k: 'GST', w: W * 0.1, a: 'right' }, { k: 'Amount', w: W * 0.2, a: 'right' },
  ];
  const row = (vals, font, yy) => {
    let x = L;
    let h = 0;
    vals.forEach((v, i) => {
      doc.font(font).fontSize(9.5).fillColor(ink).text(String(v), x + (i ? 0 : 0), yy, { width: cols[i].w - 6, align: cols[i].a });
      h = Math.max(h, doc.heightOfString(String(v), { width: cols[i].w - 6 }));
      x += cols[i].w;
    });
    return yy + h + 6;
  };
  doc.rect(L, y - 4, W, 18).fill('#f3f4f6');
  y = row(cols.map((c) => c.k), 'Helvetica-Bold', y);
  for (const l of sale.lines) {
    if (y > doc.page.height - 140) { doc.addPage(); y = 40; }
    const name = l.serials?.length ? `${l.name}\nSerial: ${l.serials.join(', ')}` : l.name;
    y = row([name, l.qty, money(l.rate), `${l.gstRate || 0}%`, money(l.total)], 'Helvetica', y);
    doc.moveTo(L, y - 3).lineTo(L + W, y - 3).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
  }
  y += 6;
  const total = (k, v, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 10).fillColor(ink).text(k, L + W * 0.5, y, { width: W * 0.28, align: 'right' }).text(v, L + W * 0.78, y, { width: W * 0.22, align: 'right' });
    y += bold ? 18 : 15;
  };
  total('Taxable value', money(sale.totals?.taxable));
  total('GST', money(sale.totals?.tax));
  total('Total', money(sale.totals?.grandTotal), true);
  total(`Paid (${sale.mode || 'Cash'})`, money(sale.paid));
  const due = (sale.totals?.grandTotal || 0) - (sale.paid || 0);
  if (due > 0) total('Balance', money(due), true);
  doc.font('Helvetica').fontSize(8.5).fillColor(dim).text('Keep this bill: its number and a product’s serial number register the product on your pages.', L, doc.page.height - 70, { width: W, align: 'center' });
  doc.end();
  return done;
}

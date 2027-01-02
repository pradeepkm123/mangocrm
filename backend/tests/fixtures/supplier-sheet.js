import { computeTotals } from '../../src/utils/money.js';
import { assembleSheet } from '../../src/modules/billing-plus/invoice-sheet.js';
import { CIN, GSTIN, PAN, UDYAM } from './supplier-made-up.js';

/**
 * A made-up InvoiceSheet for the layout tests (pdf-supplier, the React paper): built with the real `assembleSheet` from lines and totals
 * that `computeTotals` calculated, so every sheet adds up to the paisa. Nothing here is real data.
 *
 *   madeUpSheet()                        8 lines, intra-state (CGST + SGST), no IRN, no QR, no BOX, no discount
 *   madeUpSheet({ lines: 40 })           two pages; { lines: 120 } several pages
 *   madeUpSheet({ interState: true })    IGST rows and the IGST columns of the HSN summary
 *   madeUpSheet({ irn: true, qr: true, box: true, discount: true })
 *   madeUpSheet({ kind: 'credit_note' | 'challan', bos: true, charges: 5055, extraDiscount: 10000, description: true })
 *
 * Options: lines, interState, irn (IRN, Ack. no., Ack. date), qr (a 1 x 1 PNG as a data URL), box, discount, kind, bos, charges (paise),
 * extraDiscount (paise), description (a serial-number line under every item; `description: 2000` = one that long), terms (paragraphs),
 * bank, signature (a 1 x 1 PNG as the signature), logo, long (very long names and address lines), tamil (a Tamil buyer name).
 */

export const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
export const PNG_DATA_URL = `data:image/png;base64,${PNG_1X1.toString('base64')}`;

const HSN = [['85176200', 18], ['85444200', 5], ['85258900', 18], ['39269099', 12]];

export function madeUpSheet({
  lines = 8, interState = false, irn = false, qr = false, box = false, discount = false, kind = 'invoice', bos = false, charges = 0, extraDiscount = 0,
  description = false, terms = 3, bank = true, signature = false, logo = false, long = false, tamil = false,
} = {}) {
  const items = Array.from({ length: lines }, (_, i) => {
    const [hsn, rate] = HSN[i % HSN.length];
    const name = long ? `Made up item number ${i + 1} with a very long description that has to wrap onto a second and a third printed line of the table` : `Made up item ${i + 1}`;
    return {
      name, hsn: bos ? '' : hsn, qty: (i % 5) + 1, unit: 'Pcs.', unitPrice: (i + 1) * 12345, gstRate: bos ? 0 : rate,
      ...(discount && i % 3 === 0 ? { discountPct: 5 } : {}),
      ...(box ? { box: String((i % 7) + 1) } : {}),
      ...(description ? { description: typeof description === 'number' ? `SN-${'0123456789'.repeat(Math.ceil(description / 10))}`.slice(0, description) : `SN-${i + 1}001, SN-${i + 1}002` } : {}),
    };
  });
  const c = computeTotals(items, { interState, charges, extraDiscount, roundOff: true });
  const seller = {
    name: 'Made Up Industries Pvt Ltd',
    addressLines: long
      ? ['Unit 12, Plot 34, Made Up Industrial Estate, Phase 2, Made Up Nagar, Sample District, Sample State', 'Second line of a very long made-up address for the wrap check, near the made-up junction', 'Sample City - 600099']
      : ['12 Sample Road', 'Made Up Nagar', 'Sample City - 600099'],
    stateName: 'Tamil Nadu', stateCode: '33', gstin: GSTIN.company, pan: PAN.company, cin: CIN, udyam: UDYAM, phones: ['9000000001', '9000000002'], email: 'accounts@madeup-industries.example',
    ...(logo ? { logo: { dataUrl: PNG_DATA_URL } } : {}),
  };
  const billedTo = {
    name: tamil ? 'அன்பு கடை' : 'Anand Retail Stores', addressLines: ['7 Bazaar Street', 'Sample City - 600010'],
    stateName: interState ? 'Kerala' : 'Tamil Nadu', stateCode: interState ? '32' : '33', gstin: interState ? GSTIN.outstate : GSTIN.local, phones: ['9000000031'],
  };
  const lineDiscount = c.lines.reduce((t, l) => t + l.discount, 0);
  return assembleSheet({
    kind, bos, interState, seller, billedTo,
    meta: {
      number: 'INV/2026-27/0001', date: '15-11-2026', time: '10:25 AM', placeOfSupply: interState ? 'Kerala (32)' : 'Tamil Nadu (33)', reverseCharge: 'N',
      grRrNo: 'LR-5501', grRrDate: '14-11-2026', transport: 'Speedy Carriers', vehicleNo: 'MU 01 AB 1234', station: 'Sample Harbour', eWayBillNo: '123456789012',
      paymentTerms: '30 Days', orderNo: 'PO/2026/0042', orderDate: '01-11-2026', ...(kind === 'credit_note' ? { againstNote: 'Against INV/2026-27/0001 dt. 01-11-2026' } : {}),
    },
    einvoice: irn || qr ? { irn: irn ? 'a1b2c3d4'.repeat(8) : '', ackNo: irn ? '112233445566' : '', ackDate: irn ? '15-11-2026' : '', ...(qr ? { qr: { dataUrl: PNG_DATA_URL } } : {}) } : null,
    lines: c.lines.map((l) => ({ name: l.name, description: l.description, hsn: l.hsn, box: l.box, qty: l.qty, unit: l.unit, price: l.unitPrice, discountPct: l.discountPct, amount: l.taxable, gstRate: l.gstRate, cgst: l.cgst, sgst: l.sgst, igst: l.igst })),
    subtotal: c.totals.taxable - c.totals.charges,
    charges: c.charges.amount ? [{ label: 'Freight', amount: c.charges.amount, cgst: c.charges.cgst, sgst: c.charges.sgst, igst: c.charges.igst }] : [],
    extraDiscount: c.totals.discount - lineDiscount,
    roundOff: c.totals.roundOff,
    grand: c.totals.grandTotal,
    bankLine: bank ? 'Made Up Bank, Sample Branch, A/C NO. 000011112222, IFSC MADE0000001' : '',
    terms: Array.from({ length: terms }, (_, i) => `Made up term ${i + 1}: goods once sold will not be taken back; interest is charged on late payment. E.& O.E.`),
    jurisdiction: 'Sample City',
    signatory: { forName: seller.name, ...(signature ? { sign: { dataUrl: PNG_DATA_URL } } : {}) },
  });
}

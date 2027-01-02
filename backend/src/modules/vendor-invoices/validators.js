import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { EWAY_RE, IRN_RE, IDENTITY_MESSAGES } from '../../utils/identity-patterns.js';

/**
 * What a vendor sends to make or change its own tax invoice for a dispatch (modules/vendor-invoices, design B.6).
 * Money is typed in rupees with at most two decimals and kept as integer paise, as every request of the portal. What comes from the
 * dispatch (the lines and their quantities) is never sent: a body that names `amount` or a line's `qty` is refused in plain words by
 * the service, because the invoice is worked out from the dispatch and the prices.
 */

const { id, ymd } = fields;
const text = (max) => z.string().trim().max(max);
/** A number that was really typed: nothing, spaces, null, true or a list is not "0" (z.coerce would make each of them 0). */
const typedNumber = (v) => (v == null || typeof v === 'boolean' || Array.isArray(v) || (typeof v === 'string' && !v.trim()) ? undefined : v);
/** Rupees with at most two decimals, as integer paise. */
export const rupeesTwoDecimals = z.preprocess(typedNumber, z.coerce.number({ error: 'Enter the price in rupees' }).min(0, 'Enter zero or more').max(1e9)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'At most 2 decimals')
  .transform((v) => Math.round(v * 100)));
/** A day, or '' for "none". */
const dayOrBlank = z.union([ymd, z.literal('')]);

const transport = z.object({
  name: text(80).optional(),
  vehicleNo: text(30).optional(),
  station: text(80).optional(),
  grRrNo: text(60).optional(),
  grRrDate: dayOrBlank.optional(),
  ewayBillNo: z.union([z.string().trim().regex(EWAY_RE, IDENTITY_MESSAGES.eway), z.literal('')]).optional(),
});

// The IRN, the Ack. number and the Ack. date belong together: all three, or none of them (a QR picture is its own).
const eInvoice = z.object({
  irn: z.union([z.string().trim().regex(IRN_RE, IDENTITY_MESSAGES.irn), z.literal('')]).optional(),
  ackNo: text(30).optional(),
  ackDate: dayOrBlank.optional(),
  qrFileId: z.union([id, z.literal('')]).optional(),
}).refine((e) => {
  const given = [e.irn, e.ackNo, e.ackDate].filter(Boolean).length;
  return given === 0 || given === 3;
}, { message: 'Give the IRN, the Ack. no. and the Ack. date together, or none of them', path: ['irn'] });

const line = z.object({
  lineId: id,
  hsn: z.union([z.string().trim().regex(/^\d{4,8}$/, 'The HSN code has 4 to 8 digits'), z.literal('')]).optional(),
  box: text(20).optional(),
  unitPrice: rupeesTwoDecimals,
  gstRate: z.preprocess(typedNumber, z.coerce.number({ error: 'Enter the GST % (0 to 28)' }).min(0, 'GST is 0 to 28').max(28, 'GST is 0 to 28')),
  why: text(200).optional(),
  qty: z.unknown().optional(), // refused by the service: the quantity is the dispatch's
});

export const invoiceBody = z.object({
  rev: z.coerce.number().int().min(0).optional(),
  number: z.string().trim().min(1, 'Enter the invoice number').max(32, 'At most 32 characters')
    .regex(/^[A-Za-z0-9/\-. ]+$/, 'Use letters, digits and / - . only in the invoice number')
    .refine((n) => /[A-Za-z0-9]/.test(n), 'The invoice number needs a letter or a digit'),
  date: ymd,
  time: z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour time like 16:45'), z.literal('')]).optional(),
  reverseCharge: z.enum(['Y', 'N']).optional(),
  orderNo: text(60).optional(),
  orderDate: dayOrBlank.optional(),
  transport: transport.optional(),
  eInvoice: eInvoice.optional(),
  roundOff: z.boolean().optional(),
  lines: z.array(line).min(1, 'Send every line of the dispatch').max(100),
  refreshIssuer: z.boolean().optional(),
  issuerOverride: z.object({ bankLine: text(200).optional(), terms: text(1000).optional(), jurisdiction: text(80).optional() }).optional(),
  amount: z.unknown().optional(), // refused by the service: the amount is worked out from the lines
});

export const invoiceParams = z.object({ id, shipmentId: id });
export const pdfQuery = z.object({ download: z.enum(['0', '1']).optional() });

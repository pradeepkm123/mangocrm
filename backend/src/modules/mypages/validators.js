import { z } from 'zod';
import { fields } from '../../validators/index.js';

const { id, str, optStr, optPhone, optEmail } = fields;
const page = {
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
};

export const V = {
  slug: z.object({ slug: z.string().trim().toLowerCase().min(1).max(80) }),
  slugId: z.object({ slug: z.string().trim().toLowerCase().min(1).max(80), id }),
  slugSerial: z.object({ slug: z.string().trim().toLowerCase().min(1).max(80), serial: z.string().trim().min(3, 'Enter the serial number').max(80) }),
  code: z.object({ to: z.string().trim().min(5, 'Enter your mobile number or email').max(160) }),
  signIn: z.object({ to: z.string().trim().min(5).max(160), code: z.string().trim().regex(/^\d{6}$/, 'The code has 6 digits') }),
  register: z.object({ serial: z.string().trim().min(3, 'Enter the serial number').max(80), billNumber: z.string().trim().min(1, 'Enter the bill number').max(40) }),
  request: z.object({
    unitId: id,
    kind: z.enum(['repair', 'replacement']),
    problem: str(1000).min(10, 'Describe the problem in a few words'),
    method: z.enum(['visit', 'carry_in', 'pickup']),
    to: z.enum(['dealer', 'company']).optional(),
    contact: z.object({ name: z.string().trim().min(2, 'Enter your name').max(120), phone: z.string().trim().regex(/^\+?[0-9\s-]{6,20}$/, 'Enter a valid phone number'), email: optEmail, address: optStr(300) }),
    fileIds: z.array(id).max(5, 'Add up to 5 photos').optional(),
  }),
  profile: z.object({
    name: z.string().trim().min(2, 'Enter your name').max(120).optional(),
    address: z.string().trim().max(300).optional(),
    contactPhone: optPhone,
    contactEmail: optEmail,
    promo: z.enum(['yes', 'no']).nullable().optional(),
  }),
  settings: z.object({ enabled: z.boolean().optional(), smsTemplateId: z.string().trim().max(40).optional() }),
  list: z.object({ ...page, state: z.enum(['open', 'claim_raised', 'in_service', 'resolved', 'closed', 'rejected']).optional(), to: z.enum(['company', 'dealers']).optional() }),
  idParam: z.object({ id }),
  claim: z.object({ note: optStr(300) }),
  close: z.object({ state: z.enum(['resolved', 'rejected']), note: optStr(300) }),
};

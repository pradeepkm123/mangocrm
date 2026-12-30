import { z } from 'zod';
import { fields } from '../../validators/index.js';

const { id, optStr } = fields;
const page = { page: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(200).optional() };
const serials = z.array(z.string().trim().min(3, 'A serial number has at least 3 characters').max(80)).max(2000);
const qty = z.coerce.number().int().min(1).max(100000);
const bin = z.object({ code: optStr(40), rack: optStr(20), shelf: optStr(20), bin: optStr(20), note: optStr(120) });

const warehouseShape = {
  name: z.string().trim().min(2, 'Name the warehouse').max(120),
  code: z.string().trim().min(1, 'Give the warehouse a short code').max(20).regex(/^[A-Za-z0-9-]+$/, 'Letters, digits and - only'),
  address: optStr(300), city: optStr(80), pincode: optStr(10),
  branchId: id.nullable().optional(), managerId: id.nullable().optional(),
  capacity: z.coerce.number().int().min(0).max(100000000).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  bins: z.array(bin).max(2000).optional(),
  note: optStr(500),
};

export const V = {
  idParam: z.object({ id }),
  warehouse: z.object(warehouseShape),
  warehouseUpdate: z.object({
    name: warehouseShape.name.optional(), code: warehouseShape.code.optional(),
    address: optStr(300), city: optStr(80), pincode: optStr(10), branchId: id.nullable().optional(), managerId: id.nullable().optional(),
    capacity: warehouseShape.capacity, status: warehouseShape.status, bins: warehouseShape.bins, note: optStr(500),
  }),
  stock: z.object({ q: optStr(100), brand: optStr(80), category: optStr(80) }),
  bin: z.object({ productId: id, bin: optStr(40), serials: serials.optional() }),
  overview: z.object({ ...page, warehouseId: id.optional(), q: optStr(100), brand: optStr(80), category: optStr(80), all: z.enum(['1']).optional() }),

  transfers: z.object({ ...page, state: z.enum(['open', 'requested', 'dispatched', 'short', 'received', 'closed', 'cancelled']).optional(), warehouseId: id.optional() }),
  transfer: z.object({
    fromId: id, toId: id, note: optStr(500),
    lines: z.array(z.object({ productId: id, qty, serials: serials.optional() })).min(1, 'Add at least one product').max(200),
  }),
  dispatch: z.object({ vehicle: optStr(40), note: optStr(300) }),
  receive: z.object({
    note: optStr(500),
    lines: z.array(z.object({ productId: id, received: z.coerce.number().int().min(0).max(100000).optional(), serials: serials.optional() })).max(200).optional(),
  }),
  shortage: z.object({ productId: id, action: z.enum(['found', 'write_off']), qty: qty.optional(), serials: serials.optional(), reason: optStr(300) }),

  audits: z.object({ ...page, state: z.enum(['open', 'counting', 'submitted', 'approved', 'rejected']).optional(), warehouseId: id.optional() }),
  audit: z.object({
    warehouseId: id, note: optStr(500),
    scope: z.object({ kind: z.enum(['all', 'brand', 'category']), value: optStr(80) }).optional(),
  }),
  count: z.object({
    lines: z.array(z.object({ productId: id, counted: z.coerce.number().int().min(0).max(1000000).nullable().optional(), scanned: z.array(z.string().trim().min(3).max(80)).max(5000).optional(), note: optStr(200) })).min(1).max(500),
  }),
  decide: z.object({ approve: z.boolean(), note: optStr(500) }),
  exportQ: z.object({ format: z.enum(['csv', 'xlsx']).optional() }),
};

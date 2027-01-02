import { z } from 'zod';
import { fields } from '../../validators/index.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { toCsv } from '../../services/helpers.js';
import { anyPerm } from '../serviceops/common.js';
import * as S from './service.js';
import { importPreview, importProducts } from './import.js';

const ymd = fields.ymd.optional();
const text = (n) => z.string().trim().max(n).optional();
const page = z.coerce.number().int().min(1).max(100_000).default(1);
const limit = (d) => z.coerce.number().int().min(1).max(100).default(d);
const kind = z.object({ kind: z.enum(['inward', 'outward', 'sales']) });

const V = {
  connect: z.object({ uri: z.string().trim().min(12, 'Paste the database address').max(2000) }),
  stock: z.object({ account: z.string().trim().max(80).default('all') }),
  products: z.object({ q: text(120), category: text(120), state: z.enum(['in', 'low', 'out']).optional(), page, limit: limit(24) }),
  dispatchFilter: z.object({ q: text(120), customer: text(200), salesPerson: text(120), from: ymd, to: ymd, sort: z.enum(['newest', 'oldest', 'value', 'units']).default('newest') }),
  reportFilter: z.object({ from: ymd, to: ymd, brand: text(120), category: text(120) }),
  warranty: z.object({ code: z.string().trim().min(3, 'Type at least 3 characters').max(300) }),
  storeSales: z.object({ store: text(80), from: ymd, to: ymd }),
};
V.dispatches = V.dispatchFilter.extend({ page, limit: limit(25) });
V.report = V.reportFilter.extend({ page, limit: limit(25) });

const csvOut = (res, name, body) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.csv"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send('\uFEFF' + body);
};
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const REPORT_NAME = { inward: 'inward', outward: 'outward', sales: 'store-sales' };

/**
 * Inventory: the company's own inventory software, read from its database (never changed). The
 * Super Admin connects it (warehouse.manage, SUPER_ADMIN_ONLY); the Inventory page shows its stock,
 * products, dispatches and reports (warehouse.view, Super Admin by default). The warranty check also
 * serves the warranty & service desk (warranty.view). Not plan-gated.
 */
export default {
  key: 'warehouse',
  paths: ['/warehouse'],
  routes(r) {
    const view = P('warehouse.view');
    const manage = P('warehouse.manage');
    const viewOrWarranty = anyPerm('warehouse.view', 'warranty.view');

    r.get('/warehouse/connection', viewOrWarranty, async (req, res) => ok(res, await S.status(req.ctx)));
    r.put('/warehouse/connection', manage, validate({ body: V.connect }), async (req, res) => ok(res, await S.connect(req.ctx, req.body)));
    r.delete('/warehouse/connection', manage, async (req, res) => {
      await S.disconnect(req.ctx);
      res.status(204).end();
    });

    // The inventory software's products into MangoFlo's product list (what distributors and dealers order from).
    r.get('/warehouse/import', manage, async (req, res) => ok(res, await importPreview(req.ctx)));
    r.post('/warehouse/import', manage, async (req, res) => ok(res, await importProducts(req.ctx)));

    r.get('/warehouse/stock', view, validate({ query: V.stock }), async (req, res) => ok(res, await S.stock(req.ctx, req.valid.query)));
    r.get('/warehouse/products', view, validate({ query: V.products }), async (req, res) => ok(res, await S.products(req.ctx, req.valid.query)));
    r.get('/warehouse/dispatches', view, validate({ query: V.dispatches }), async (req, res) => ok(res, await S.dispatches(req.ctx, req.valid.query)));
    r.get('/warehouse/dispatches/export', view, validate({ query: V.dispatchFilter }), async (req, res) =>
      csvOut(res, `dispatches-${today()}`, toCsv(await S.dispatchesCsvRows(req.ctx, req.valid.query), S.DISPATCH_CSV)),
    );
    r.get('/warehouse/reports/:kind', view, validate({ params: kind, query: V.report }), async (req, res) => ok(res, await S.report(req.ctx, req.params.kind, req.valid.query)));
    r.get('/warehouse/reports/:kind/export', view, validate({ params: kind, query: V.reportFilter }), async (req, res) =>
      csvOut(res, `${REPORT_NAME[req.params.kind]}-${today()}`, toCsv(await S.reportCsvRows(req.ctx, req.params.kind, req.valid.query), S.reportCsv(req.params.kind))),
    );
    r.get('/warehouse/store-sales', view, validate({ query: V.storeSales }), async (req, res) => ok(res, await S.storeSales(req.ctx, req.valid.query)));
    r.get('/warehouse/warranty', viewOrWarranty, validate({ query: V.warranty }), async (req, res) => ok(res, await S.warranty(req.ctx, req.valid.query.code)));
  },
  seed: async ({ users, ctxFor }) => {
    const { seedInventory } = await import('./seed.js');
    await seedInventory({ ctx: await ctxFor(users.admin) });
  },
};

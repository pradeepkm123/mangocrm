import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ok } from '../../utils/errors.js';
import './model.js';
import './split.js'; // follows every stock move: the warehouses always add up to the stock
import * as W from './warehouses.js';
import * as T from './transfers.js';
import * as A from './audits.js';
import { V } from './validators.js';

const q = (req) => req.valid?.query || req.query;
const created = (res, data) => ok(res, data, undefined, 201);
const VIEW = P('inventory.view');
const ADJUST = P('inventory.adjust');
const APPROVE = P('inventory.approve');

/**
 * Warehouses (docs/CHANNEL_NETWORK_PLAN.md H3; the brief's 5.1 and 5.5–5.7): the company's
 * warehouses with racks, shelves and bins, its stock split over them, the inventory overview by
 * status, transfers between warehouses and stock audits. Not the inventory software's read-only
 * warehouse (modules/warehouse). The stock itself is still changed only by stock moves.
 */
export default {
  key: 'stores',
  feature: 'billing',
  paths: ['/warehouses'],
  routes(r) {
    r.get('/warehouses', VIEW, async (req, res) => ok(res, await W.listWarehouses(req.ctx)));
    r.post('/warehouses', APPROVE, validate({ body: V.warehouse }), async (req, res) => created(res, await W.createWarehouse(req.ctx, req.body)));
    r.get('/warehouses/overview', VIEW, validate({ query: V.overview }), async (req, res) => ok(res, await W.overview(req.ctx, q(req))));

    // Transfers between warehouses
    r.get('/warehouses/transfers', VIEW, validate({ query: V.transfers }), async (req, res) => ok(res, await T.listTransfers(req.ctx, q(req))));
    r.post('/warehouses/transfers', ADJUST, validate({ body: V.transfer }), async (req, res) => created(res, await T.createTransfer(req.ctx, req.body)));
    r.get('/warehouses/transfers/:id', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await T.getTransfer(req.ctx, req.params.id)));
    r.post('/warehouses/transfers/:id/dispatch', APPROVE, validate({ params: V.idParam, body: V.dispatch }), async (req, res) => ok(res, await T.dispatchTransfer(req.ctx, req.params.id, req.body)));
    r.post('/warehouses/transfers/:id/receive', ADJUST, validate({ params: V.idParam, body: V.receive }), async (req, res) => ok(res, await T.receiveTransfer(req.ctx, req.params.id, req.body)));
    // Found: inventory.adjust; written off: inventory.approve too (checked inside).
    r.post('/warehouses/transfers/:id/shortage', ADJUST, validate({ params: V.idParam, body: V.shortage }), async (req, res) => ok(res, await T.settleShortage(req.ctx, req.params.id, req.body)));
    r.post('/warehouses/transfers/:id/cancel', ADJUST, validate({ params: V.idParam }), async (req, res) => ok(res, await T.cancelTransfer(req.ctx, req.params.id)));

    // Stock audits
    r.get('/warehouses/audits', VIEW, validate({ query: V.audits }), async (req, res) => ok(res, await A.listAudits(req.ctx, q(req))));
    r.post('/warehouses/audits', ADJUST, validate({ body: V.audit }), async (req, res) => created(res, await A.startAudit(req.ctx, req.body)));
    r.get('/warehouses/audits/:id', VIEW, validate({ params: V.idParam }), async (req, res) => ok(res, await A.getAudit(req.ctx, req.params.id)));
    r.patch('/warehouses/audits/:id/count', ADJUST, validate({ params: V.idParam, body: V.count }), async (req, res) => ok(res, await A.countAudit(req.ctx, req.params.id, req.body)));
    r.post('/warehouses/audits/:id/submit', ADJUST, validate({ params: V.idParam }), async (req, res) => ok(res, await A.submitAudit(req.ctx, req.params.id)));
    r.post('/warehouses/audits/:id/decide', APPROVE, validate({ params: V.idParam, body: V.decide }), async (req, res) => ok(res, await A.decideAudit(req.ctx, req.params.id, req.body)));
    r.get('/warehouses/audits/:id/export', VIEW, P('reports.export'), validate({ params: V.idParam, query: V.exportQ }), async (req, res) => {
      const f = await A.auditExport(req.ctx, req.params.id, q(req).format);
      res.setHeader('Content-Type', f.type);
      res.setHeader('Content-Disposition', `attachment; filename="${f.name.replace(/[^A-Za-z0-9._-]+/g, '-')}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(f.body);
    });

    // One warehouse
    r.get('/warehouses/:id', VIEW, validate({ params: V.idParam, query: V.stock }), async (req, res) => ok(res, await W.getWarehouse(req.ctx, req.params.id, q(req))));
    r.patch('/warehouses/:id', APPROVE, validate({ params: V.idParam, body: V.warehouseUpdate }), async (req, res) => ok(res, await W.updateWarehouse(req.ctx, req.params.id, req.body)));
    r.post('/warehouses/:id/bins', ADJUST, validate({ params: V.idParam, body: V.bin }), async (req, res) => ok(res, await W.assignBin(req.ctx, req.params.id, req.body)));
  },
  wipe: [{ key: 'billing', models: ['Warehouse', 'WarehouseStock', 'StoreMove', 'StoreTransfer', 'StockAudit'] }],
};

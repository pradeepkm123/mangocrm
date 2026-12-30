import { validate } from '../../middleware/common.js';
import { requirePerm as P } from '../../middleware/auth.js';
import { ApiError, ok } from '../../utils/errors.js';
import { S, billOrder, cancelOrder, cancelRequest, createOrder, createRequest, decideRequest, getOrder, listOrders, listRequests, payOrder, receive, reorderList } from './service.js';

const anyOf = (...perms) => {
  const mw = (req, _res, next) => (perms.some((p) => req.ctx?.permissions.has(p)) ? next() : next(ApiError.forbidden(`Missing permission: one of ${perms.join(', ')}`)));
  mw.permissions = perms;
  return mw;
};
const ASK = anyOf('purchases.create', 'materials.use', 'inventory.adjust');

/**
 * Buying: purchase requests (anyone who uses or keeps stock asks; a buyer approves), purchase
 * orders to vendors, goods receipts that bring the stock in, and the vendor's bill made from the
 * order (an ordinary purchase in Billing). Also the reorder list: products at their low-stock level
 * with what is already on order.
 */
export default {
  key: 'procure',
  feature: 'billing',
  paths: ['/procure'],
  routes(r) {
    r.get('/procure/requests', anyOf('purchases.view', 'purchases.create', 'materials.use', 'inventory.adjust'), validate({ query: S.list }), async (req, res) => ok(res, await listRequests(req.ctx, req.valid.query)));
    r.post('/procure/requests', ASK, validate({ body: S.request }), async (req, res) => ok(res, await createRequest(req.ctx, req.body), undefined, 201));
    r.post('/procure/requests/:id/decide', P('purchases.edit'), validate({ params: S.idParam, body: S.decide }), async (req, res) => ok(res, await decideRequest(req.ctx, req.params.id, req.body)));
    r.post('/procure/requests/:id/cancel', ASK, validate({ params: S.idParam }), async (req, res) => ok(res, await cancelRequest(req.ctx, req.params.id)));

    r.get('/procure/orders', P('purchases.view'), validate({ query: S.list }), async (req, res) => ok(res, await listOrders(req.ctx, req.valid.query)));
    r.post('/procure/orders', P('purchases.create'), validate({ body: S.order }), async (req, res) => ok(res, await createOrder(req.ctx, req.body), undefined, 201));
    r.get('/procure/orders/:id', P('purchases.view'), validate({ params: S.idParam }), async (req, res) => ok(res, await getOrder(req.ctx, req.params.id)));
    r.post('/procure/orders/:id/cancel', P('purchases.edit'), validate({ params: S.idParam }), async (req, res) => ok(res, await cancelOrder(req.ctx, req.params.id)));
    r.post('/procure/orders/:id/receive', anyOf('purchases.create', 'inventory.adjust'), validate({ params: S.idParam, body: S.receive }), async (req, res) => ok(res, await receive(req.ctx, req.params.id, req.body)));
    r.post('/procure/orders/:id/bill', P('purchases.create'), validate({ params: S.idParam, body: S.bill }), async (req, res) => ok(res, await billOrder(req.ctx, req.params.id, req.body), undefined, 201));
    // Money against the order (advance, on delivery, or towards its bills), as Vendors › Pay needs purchases.edit.
    r.post('/procure/orders/:id/pay', P('purchases.edit'), validate({ params: S.idParam, body: S.pay }), async (req, res) => ok(res, await payOrder(req.ctx, req.params.id, req.body), undefined, 201));

    r.get('/procure/reorder', anyOf('purchases.view', 'inventory.view'), async (req, res) => ok(res, await reorderList(req.ctx)));
  },
};

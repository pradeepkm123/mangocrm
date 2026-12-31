import { Product, nextSeq } from '../../models/index.js';
import { ApiError } from '../../utils/errors.js';
import { assertId } from '../../middleware/auth.js';
import { parsePaging } from '../../utils/query.js';
import { toCsv } from '../../services/helpers.js';
import { withTxn, fyLabel } from '../../services/billing.service.js';
import { moveStock } from '../../services/stock.service.js';
import { audit } from '../../services/audit.service.js';
import { emitToTenant } from '../../realtime/socket.js';
import { buildXlsx } from '../backup/xlsx.js';
import { SerialEvent, SerialUnit } from '../partners/model.js';
import { Warehouse, WarehouseStock, StockAudit } from './model.js';
import { bumpHeld } from './split.js';
import { IN_STOCK, stockSplit, unitPlace, visible, warehouseOf } from './warehouses.js';

/**
 * Stock audits (H3; the brief's 5.7): a warehouse counted, all of it, a brand or a category. The
 * expected figures and serial numbers are taken when counting starts; the count and the serial scans
 * are entered (inventory.adjust); the excess, the shortage and the missing and extra serial numbers
 * are worked out; the counter submits; a supervisor who neither started nor counted it approves
 * (inventory.approve: each difference becomes a stock adjustment) or rejects it. Printed and exported.
 */
const serialsOf = (list) => [...new Set((list || []).map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
const diffOf = (l) => (l.counted == null ? null : l.counted - l.expected);

async function auditOf(ctx, id) {
  const a = await StockAudit.findOne({ tenantId: ctx.tenantId, _id: assertId(id) });
  if (!a) throw ApiError.notFound('Audit not found');
  if (ctx.branchLocked && !(await Warehouse.exists({ tenantId: ctx.tenantId, _id: a.warehouseId, ...visible(ctx) }))) throw ApiError.notFound('Audit not found');
  return a;
}

/** The audit with its differences, and where each serial number scanned but not expected is. */
async function view(ctx, a, { serialInfo = true } = {}) {
  const w = await Warehouse.findOne({ tenantId: ctx.tenantId, _id: a.warehouseId }).select('name code main').lean();
  const extras = [...new Set(a.lines.flatMap((l) => (l.scanned || []).filter((s) => !(l.expectedSerials || []).includes(s))))];
  const where = new Map();
  if (serialInfo && extras.length) {
    const units = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: extras } }).select('serial productId ownerId status warehouseId').lean();
    const whs = new Map((await Warehouse.find({ tenantId: ctx.tenantId }).select('name main').lean()).map((x) => [String(x._id), x]));
    const mainName = [...whs.values()].find((x) => x.main)?.name || 'Main warehouse';
    for (const u of units) {
      let text;
      if (u.ownerId) text = 'With a partner';
      else if (IN_STOCK.includes(u.status)) text = `In ${u.warehouseId ? whs.get(String(u.warehouseId))?.name || 'another warehouse' : mainName}'s stock`;
      else text = { sold: 'Sold', in_transit: 'On the way', missing: 'Marked missing', inspection: 'Under inspection', quarantined: 'Quarantined', vendor_returned: 'Sent back to the vendor' }[u.status] || u.status;
      where.set(u.serial, { text, productId: String(u.productId || ''), movable: !u.ownerId && IN_STOCK.includes(u.status) });
    }
  }
  const lines = a.lines.map((l) => {
    const diff = diffOf(l);
    const missingSerials = l.counted == null ? [] : (l.expectedSerials || []).filter((s) => !(l.scanned || []).includes(s));
    const extraSerials = (l.scanned || []).filter((s) => !(l.expectedSerials || []).includes(s)).map((s) => {
      const x = where.get(s);
      return { serial: s, where: x ? x.text : 'Not in the register', otherProduct: Boolean(x && x.productId && x.productId !== String(l.productId)) };
    });
    return {
      productId: String(l.productId), name: l.name, brand: l.brand || '', category: l.category || '', unitCost: l.unitCost || 0,
      expected: l.expected, counted: l.counted, diff, value: diff == null ? 0 : diff * (l.unitCost || 0),
      expectedSerials: l.expectedSerials || [], scanned: l.scanned || [], missingSerials, extraSerials, note: l.note || '',
    };
  });
  const sum = (f) => lines.reduce((acc, l) => acc + f(l), 0);
  const isCounter = [String(a.startedById), String(a.submittedById || ''), ...a.counters.map(String)].includes(String(ctx.userId));
  return {
    id: String(a._id), number: a.number, state: a.state,
    warehouse: w ? { id: String(w._id), name: w.name, code: w.code, main: w.main } : null,
    scope: { kind: a.scope?.kind || 'all', value: a.scope?.value || '' }, note: a.note || '',
    lines,
    totals: {
      products: lines.length, counted: lines.filter((l) => l.counted != null).length,
      expected: sum((l) => l.expected), found: sum((l) => l.counted || 0),
      excess: sum((l) => Math.max(0, l.diff || 0)), shortage: sum((l) => Math.max(0, -(l.diff || 0))), value: sum((l) => l.value),
      missingSerials: sum((l) => l.missingSerials.length), extraSerials: sum((l) => l.extraSerials.length),
    },
    startedByName: a.startedByName || '', startedAt: a.createdAt,
    submittedByName: a.submittedByName || '', submittedAt: a.submittedAt || null,
    decidedByName: a.decidedByName || '', decidedAt: a.decidedAt || null, decisionNote: a.decisionNote || '',
    result: a.result?.excess != null ? { excess: a.result.excess, shortage: a.result.shortage, stockChange: a.result.stockChange || 0, value: a.result.value, missingSerials: a.result.missingSerials || [], movedSerials: a.result.movedSerials || [] } : null,
    can: {
      count: a.state === 'counting' && ctx.permissions.has('inventory.adjust'),
      submit: a.state === 'counting' && ctx.permissions.has('inventory.adjust'),
      decide: a.state === 'submitted' && ctx.permissions.has('inventory.approve') && !isCounter,
    },
  };
}

export async function listAudits(ctx, q = {}) {
  const f = { tenantId: ctx.tenantId };
  if (q.state === 'open') f.state = { $in: ['counting', 'submitted'] };
  else if (q.state) f.state = q.state;
  const mine = ctx.branchLocked ? (await Warehouse.find({ tenantId: ctx.tenantId, ...visible(ctx) }).select('_id').lean()).map((w) => String(w._id)) : null;
  if (q.warehouseId) {
    if (mine && !mine.includes(String(q.warehouseId))) throw ApiError.notFound('Warehouse not found');
    f.warehouseId = assertId(q.warehouseId);
  } else if (mine) f.warehouseId = { $in: mine.map(assertId) };
  const { page, limit, skip } = parsePaging(q);
  const [rows, total] = await Promise.all([StockAudit.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit), StockAudit.countDocuments(f)]);
  const items = await Promise.all(rows.map(async (a) => {
    const v = await view(ctx, a, { serialInfo: false });
    return { ...v, lines: undefined };
  }));
  return { items, total, page, limit };
}

export const getAudit = async (ctx, id) => view(ctx, await auditOf(ctx, id));

/** Counting starts: what the warehouse should hold now, product by product, with its serial numbers. */
export async function startAudit(ctx, input) {
  const w = await warehouseOf(ctx, input.warehouseId, { active: true });
  if (await StockAudit.exists({ tenantId: ctx.tenantId, warehouseId: w._id, state: { $in: ['counting', 'submitted'] } })) throw ApiError.conflict(`${w.name} is already being counted: finish that audit first`);
  const kind = input.scope?.kind || 'all';
  const value = kind === 'all' ? '' : (input.scope?.value || '').trim();
  if (kind !== 'all' && !value) throw ApiError.badRequest(`Name the ${kind} to count`);
  const split = await stockSplit(ctx, kind === 'brand' ? { brand: value } : kind === 'category' ? { category: value } : {});
  const units = await SerialUnit.find({ tenantId: ctx.tenantId, ownerId: null, status: { $in: IN_STOCK }, warehouseId: unitPlace(w), productId: { $in: split.map((r) => r.product._id) } }).select('serial productId').lean();
  const serialsBy = new Map();
  for (const u of units) serialsBy.set(String(u.productId), [...(serialsBy.get(String(u.productId)) || []), u.serial]);
  const lines = split.map((r) => ({ r, qty: w.main ? r.main : r.byWarehouse.get(String(w._id)) || 0 }))
    .filter((x) => x.qty !== 0 || serialsBy.has(String(x.r.product._id)))
    .map(({ r, qty }) => ({
      productId: r.product._id, name: r.product.name, brand: r.product.brand, category: r.product.category, unitCost: r.product.purchasePrice || 0,
      expected: qty, counted: null, ...(serialsBy.has(String(r.product._id)) ? { expectedSerials: serialsBy.get(String(r.product._id)).sort() } : {}),
    }));
  const number = `SA/${fyLabel()}/${String(await nextSeq(ctx.tenantId, `stock-audit:${fyLabel()}`)).padStart(4, '0')}`;
  const a = await StockAudit.create({ tenantId: ctx.tenantId, number, warehouseId: w._id, scope: { kind, value }, lines, note: input.note, startedById: ctx.userId, startedByName: ctx.userName, counters: [] });
  await audit(ctx, 'stores.audit_start', { entity: 'StockAudit', entityId: a._id, summary: `Started stock audit ${number} of ${w.name}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return view(ctx, a);
}

/** The count and the scans, for any products of the audit (and products found that were not expected). */
export async function countAudit(ctx, id, input) {
  const a = await auditOf(ctx, id);
  if (a.state !== 'counting') throw ApiError.conflict(`This audit is ${a.state}: counting is over`);
  const add = input.lines.filter((x) => !a.lines.some((l) => String(l.productId) === String(x.productId)));
  if (add.length) {
    const products = await Product.find({ tenantId: ctx.tenantId, _id: { $in: add.map((x) => assertId(x.productId)) }, trackStock: true }).select('name brand category purchasePrice').lean();
    if (products.length !== new Set(add.map((x) => String(x.productId))).size) throw ApiError.badRequest('Product not found, or it does not keep stock');
    for (const p of products) {
      if (a.scope?.kind === 'brand' && (p.brand || '').toLowerCase() !== (a.scope.value || '').toLowerCase()) throw ApiError.badRequest(`${p.name} is not of the brand counted`);
      if (a.scope?.kind === 'category' && (p.category || '').toLowerCase() !== (a.scope.value || '').toLowerCase()) throw ApiError.badRequest(`${p.name} is not of the category counted`);
      a.lines.push({ productId: p._id, name: p.name, brand: p.brand, category: p.category, unitCost: p.purchasePrice || 0, expected: 0, counted: null });
    }
  }
  for (const x of input.lines) {
    const l = a.lines.find((y) => String(y.productId) === String(x.productId));
    if (x.scanned) {
      l.scanned = serialsOf(x.scanned);
      if (x.counted == null) l.counted = l.scanned.length;
    }
    if (x.counted != null) l.counted = x.counted;
    if (x.note != null) l.note = x.note;
  }
  a.counters.addToSet(ctx.userId);
  a.markModified('lines');
  await a.save();
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return view(ctx, a);
}

export async function submitAudit(ctx, id) {
  const a = await auditOf(ctx, id);
  if (a.state !== 'counting') throw ApiError.conflict(`This audit is already ${a.state}`);
  const left = a.lines.filter((l) => l.counted == null);
  if (left.length) throw ApiError.badRequest(`Count every product first: ${left.length} not counted (${left.slice(0, 3).map((l) => l.name).join(', ')}${left.length > 3 ? '…' : ''}). Enter 0 for one not found.`);
  const r = await StockAudit.updateOne({ _id: a._id, tenantId: ctx.tenantId, state: 'counting' }, { $set: { state: 'submitted', submittedAt: new Date(), submittedById: ctx.userId, submittedByName: ctx.userName } });
  if (!r.modifiedCount) throw ApiError.conflict('This audit changed: open it again');
  await audit(ctx, 'stores.audit_submit', { entity: 'StockAudit', entityId: a._id, summary: `Submitted stock audit ${a.number}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return getAudit(ctx, id);
}

/**
 * A supervisor decides. Approved: each product's difference (counted less expected when counting
 * started) is a stock adjustment, in the warehouse and in the stock; serial numbers expected and not
 * found are marked missing; ones of the company found here from another warehouse are moved here.
 * Each unit's history says it: 'lost' when not found, 'found' when one marked missing is (the staff's
 * serial page reads its latest step, so an old shortage written off does not speak for it).
 */
export async function decideAudit(ctx, id, { approve, note }) {
  const a = await auditOf(ctx, id);
  if (a.state !== 'submitted') throw ApiError.conflict(a.state === 'counting' ? 'This audit is not submitted yet' : `This audit is already ${a.state}`);
  if ([String(a.startedById), String(a.submittedById || ''), ...a.counters.map(String)].includes(String(ctx.userId))) {
    throw ApiError.forbidden('A supervisor who did not count this audit decides it');
  }
  if (!approve && !note) throw ApiError.badRequest('Say why the audit is rejected');
  const w = await warehouseOf(ctx, a.warehouseId);
  const v = await view(ctx, a);
  await withTxn(async (session) => {
    const d = await StockAudit.findOne({ _id: a._id, tenantId: ctx.tenantId, state: 'submitted' }).session(session);
    if (!d) throw ApiError.conflict('This audit changed: open it again');
    d.set({ state: approve ? 'approved' : 'rejected', decidedAt: new Date(), decidedById: ctx.userId, decidedByName: ctx.userName, decisionNote: note });
    if (approve) {
      const ref = { kind: 'StockAudit', id: d._id, label: d.number };
      const eventRef = { kind: 'StockAudit', id: d._id, number: d.number };
      const events = []; // units found again, and units not found
      const missing = [];
      const moved = [];
      let stockChange = 0;
      for (const l of v.lines) {
        // Serial numbers found here of the company's: from another warehouse's stock (moved here, the
        // stock is the same) or marked missing before (back in stock).
        const movable = l.extraSerials.filter((x) => !x.otherProduct).map((x) => x.serial);
        const units = movable.length ? await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: movable }, productId: l.productId, ownerId: null, status: { $in: [...IN_STOCK, 'missing'] }, storeTransferId: null }).select('serial status warehouseId').session(session).lean() : [];
        const fromStock = units.filter((u) => IN_STOCK.includes(u.status) && String(u.warehouseId || '') !== String(unitPlace(w) || ''));
        // Warehouses first, then the stock move: what is taken off a warehouse is not taken twice.
        const byWh = new Map();
        for (const u of fromStock) if (u.warehouseId) byWh.set(String(u.warehouseId), (byWh.get(String(u.warehouseId)) || 0) + 1);
        for (const [x, n] of byWh) {
          const held = await WarehouseStock.findOne({ tenantId: ctx.tenantId, warehouseId: assertId(x), productId: l.productId }).session(session).lean();
          const take = Math.min(held?.qty || 0, n);
          if (take) await bumpHeld(ctx, { warehouseId: assertId(x), productId: l.productId, name: l.name, qty: -take, kind: 'audit', ref }, session);
        }
        if (l.diff && !w.main) await bumpHeld(ctx, { warehouseId: w._id, productId: l.productId, name: l.name, qty: l.diff, kind: 'audit', ref }, session);
        const stockQty = (l.diff || 0) - fromStock.length;
        stockChange += stockQty;
        if (stockQty) await moveStock(ctx, { productId: l.productId, qty: stockQty, kind: 'adjustment', ref, unitCost: l.unitCost, note: `Stock audit ${d.number} of ${w.name}`.slice(0, 300), allowNegative: true, session });
        if (units.length) {
          // In the company's stock, here: headed to no one (a unit a partner reported short on a sale,
          // found here, never left; its shortage note is credited, not said delivered).
          await SerialUnit.updateMany({ tenantId: ctx.tenantId, _id: { $in: units.map((u) => u._id) } }, { $set: { status: 'in_stock', warehouseId: unitPlace(w), toId: null }, $unset: { bin: 1 } }, { session });
          moved.push(...units.map((u) => u.serial));
          // A unit marked missing before (here or at a partner's receipt) is found: its history says so.
          events.push(...units.filter((u) => u.status === 'missing').map((u) => ({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'found', partnerId: null, otherId: null, ref: eventRef, note: `Found in stock audit ${d.number} of ${w.name}`, by: ctx.userId })));
        }
        if (l.missingSerials.length) {
          const gone = await SerialUnit.find({ tenantId: ctx.tenantId, serial: { $in: l.missingSerials }, ownerId: null, status: { $in: IN_STOCK }, warehouseId: unitPlace(w) }).select('serial').session(session).lean();
          if (gone.length) {
            await SerialUnit.updateMany({ tenantId: ctx.tenantId, _id: { $in: gone.map((u) => u._id) } }, { $set: { status: 'missing' }, $unset: { bin: 1 } }, { session });
            missing.push(...gone.map((u) => u.serial));
            events.push(...gone.map((u) => ({ tenantId: ctx.tenantId, unitId: u._id, serial: u.serial, kind: 'lost', partnerId: null, otherId: null, ref: eventRef, note: `Not found in stock audit ${d.number} of ${w.name}`, by: ctx.userId })));
          }
        }
      }
      // The company's own steps: no partner on either side, so no partner sees them (partners/scopes.js).
      if (events.length) await SerialEvent.create(events, { session, ordered: true });
      d.result = { excess: v.totals.excess, shortage: v.totals.shortage, stockChange, value: v.totals.value, missingSerials: missing, movedSerials: moved };
    }
    await d.save({ session });
  });
  await audit(ctx, approve ? 'stores.audit_approve' : 'stores.audit_reject', { entity: 'StockAudit', entityId: a._id, summary: `${approve ? 'Approved' : 'Rejected'} stock audit ${a.number} of ${w.name}${approve ? `: ${v.totals.excess} over, ${v.totals.shortage} short` : `: ${note}`}` });
  emitToTenant(ctx.tenantId, 'changed', { entity: 'warehouses' });
  return getAudit(ctx, id);
}

/** The audit report, as CSV or Excel. */
export async function auditExport(ctx, id, format = 'csv') {
  const v = await getAudit(ctx, id);
  const rupees = (p) => (p / 100).toFixed(2);
  const cols = [
    ['Product', (l) => l.name], ['Brand', (l) => l.brand], ['Category', (l) => l.category],
    ['Expected', (l) => l.expected], ['Counted', (l) => (l.counted == null ? '' : l.counted)], ['Difference', (l) => (l.diff == null ? '' : l.diff)],
    ['Unit cost (Rs)', (l) => rupees(l.unitCost)], ['Difference value (Rs)', (l) => rupees(l.value)],
    ['Serials missing', (l) => l.missingSerials.join(' ')], ['Serials not expected', (l) => l.extraSerials.map((x) => `${x.serial} (${x.where})`).join(' ')], ['Note', (l) => l.note],
  ];
  const name = `${v.number.replace(/\//g, '-')}-${v.warehouse?.code || 'audit'}`;
  if (format === 'xlsx') {
    const buf = buildXlsx([{ name: 'Audit', columns: cols.map((c) => c[0]), rows: v.lines.map((l) => cols.map((c) => c[1](l))) }]);
    return { name: `${name}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: Buffer.from(buf) };
  }
  return { name: `${name}.csv`, type: 'text/csv; charset=utf-8', body: `\uFEFF${toCsv(v.lines, cols.map(([label, get]) => ({ label, get })))}` };
}

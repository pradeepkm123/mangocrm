import { tenantStore } from '../utils/tenantContext.js';
import { localDate } from '../services/helpers.js';
import mongoose from 'mongoose';
import { AuditLog, Notification, StockMove } from '../models/index.js';
import { Chat, ChatMessage } from '../modules/chat/model.js';

/** An ObjectId from a string id (raw collection writes do not cast). */
export const oid = (id) => (typeof id === 'string' ? new mongoose.Types.ObjectId(id) : id);

/**
 * Small helpers shared by the demo seed (seed-lib.js, demo-core.js and the module seeds).
 * Everything here is deterministic: random choices come from a seeded generator, never
 * Math.random, so every boot builds the same demo relative to "now".
 */

/** Seeded pseudo-random generator (mulberry32) with the helpers the seeds need. */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min, max) => min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
    /** pairs: [[value, weight], …] */
    weighted(pairs) {
      const total = pairs.reduce((s, [, w]) => s + w, 0);
      let r = next() * total;
      for (const [v, w] of pairs) { r -= w; if (r < 0) return v; }
      return pairs[pairs.length - 1][0];
    },
    shuffle(arr) {
      const out = [...arr];
      for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
      return out;
    },
    /** A rupee amount between min and max, rounded to `step`, in paise. */
    money(min, max, step = 500) { return Math.round(int(min, max) / step) * step * 100; },
  };
}

export const DAY_MS = 864e5;
export const IST_MS = 330 * 60_000;

/** Local (IST) date YYYY-MM-DD, `n` days from today (negative = in the past). */
export const ymd = (n = 0) => localDate('Asia/Kolkata', new Date(Date.now() + n * DAY_MS));

/** A moment `n` days ago at hh:mm IST, never later than a minute ago (today's times clamp to "now"). */
export function ago(n, hh = 10, mm = 0) {
  const day = ymd(-n);
  const t = Date.parse(`${day}T00:00:00Z`) - IST_MS + (hh * 60 + mm) * 60_000;
  return new Date(Math.min(t, Date.now() - 60_000));
}

/** A moment `days` (fractional) before now. */
export const before = (days) => new Date(Date.now() - days * DAY_MS);

/** Day of week (0 = Sunday) of an IST date string. */
export const dow = (ymdStr) => new Date(`${ymdStr}T00:00:00Z`).getUTCDay();

/**
 * Run `fn` as if a person of `branchId` made the request: new branch-tagged records (leads,
 * customers, tickets, bills, projects) take that branch, exactly like the API does with the
 * creator's home branch. List reads are not narrowed (all branches).
 */
export const inBranch = (tenantId, branchId, fn) => tenantStore.run({ tenantId, branchId: null, createBranchId: branchId || null }, fn);

/**
 * Back-date records created through the services. `rows` are [_id, { field: value }] pairs; the
 * raw collection is used because Mongoose keeps createdAt immutable. Fields stay consistent with
 * what the services wrote (only times move).
 */
export async function backdate(Model, tenantId, rows) {
  const tid = oid(tenantId);
  const ops = rows.filter(([id, set]) => id && set && Object.keys(set).length)
    .map(([id, set]) => ({ updateOne: { filter: { tenantId: tid, _id: oid(id) }, update: { $set: set } } }));
  if (ops.length) await Model.collection.bulkWrite(ops, { ordered: false });
}

/** Spread `n` moments evenly between two dates (inclusive of the end). */
export function spread(from, to, n) {
  if (n <= 1) return [to];
  const a = from.getTime(), b = to.getTime();
  return Array.from({ length: n }, (_, i) => new Date(a + ((b - a) * i) / (n - 1)));
}

/** Team member by e-mail local part (e.g. "karthik" for karthik@demo.local) from users.team. */
export const member = (users, local) => (users.team || []).find((u) => u.email.split('@')[0] === local) || null;

/** Branch doc by code ("CHN", "CBE", "MDU") from users.branches. */
export const branchOf = (users, code) => (users.branches || []).find((b) => b.code === code) || null;

/**
 * Records audit entries, stock moves and notifications made while each step runs, so they can
 * be moved to the step's (past) time afterwards. Steps run one after another, so a time window
 * identifies its rows exactly. `extra` adds models: [[Model, 'createdAt' | 'at']] ('at' also
 * moves createdAt).
 */
export function timeline(tenantId, extra = []) {
  const windows = [];
  const startedAt = new Date();
  return {
    async at(when, fn) {
      const s = Date.now();
      try { return await fn(); } finally { windows.push([s, Date.now(), new Date(Math.min(new Date(when).getTime(), Date.now() - 60_000))]); }
    },
    async apply() {
      if (!windows.length) return;
      const find = (t) => {
        const ms = t.getTime();
        for (const [s, e, w] of windows) if (ms >= s && ms <= e) return w;
        return null;
      };
      for (const [Model, field] of [[AuditLog, 'createdAt'], [Notification, 'createdAt'], [StockMove, 'at'], ...extra]) {
        const rows = await Model.find({ tenantId, createdAt: { $gte: startedAt } }).setOptions({ withDeleted: true }).select('_id createdAt').lean();
        const ops = [];
        for (const r of rows) {
          const w = find(r.createdAt);
          if (!w) continue;
          const set = field === 'at' ? { at: w, createdAt: w, updatedAt: w } : { createdAt: w, updatedAt: w };
          ops.push({ updateOne: { filter: { _id: r._id }, update: { $set: set } } });
        }
        if (ops.length) await Model.collection.bulkWrite(ops, { ordered: false });
      }
    },
  };
}

/**
 * Recompute StockMove.balance in time order after moves were back-dated (each balance is the
 * product's stock right after that move). Quantities and Product.stock are not changed: the
 * final balance is the same whatever the order.
 */
export async function rebalanceStock(tenantId) {
  const moves = await StockMove.find({ tenantId }).sort({ at: 1, _id: 1 }).select('_id productId qty balance').lean();
  const bal = new Map();
  const ops = [];
  for (const m of moves) {
    const k = String(m.productId);
    const b = (bal.get(k) || 0) + m.qty;
    bal.set(k, b);
    if (b !== m.balance) ops.push({ updateOne: { filter: { _id: m._id }, update: { $set: { balance: b } } } });
  }
  if (ops.length) await StockMove.collection.bulkWrite(ops, { ordered: false });
  return bal;
}

/**
 * After back-dating: record discussions (lead, ticket, project chats the services open on their
 * own) show their latest message time, and members who were added "now" joined when the chat
 * started. Only times change.
 */
export async function settleRecordChats(tenantId) {
  const tid = oid(tenantId);
  const last = await ChatMessage.aggregate([{ $match: { tenantId: tid } }, { $group: { _id: '$chatId', at: { $max: '$createdAt' } } }]);
  const lastAt = new Map(last.map((r) => [String(r._id), r.at]));
  const cutoff = new Date(Date.now() - 15 * 60_000);
  const chats = await Chat.find({ tenantId: tid, kind: 'record' }).select('_id createdAt').lean();
  const ops = chats.map((c) => ({
    updateOne: {
      filter: { _id: c._id },
      update: { $set: { lastMessageAt: lastAt.get(String(c._id)) || null, 'members.$[m].joinedAt': c.createdAt } },
      arrayFilters: [{ 'm.joinedAt': { $gt: cutoff } }],
    },
  }));
  if (ops.length) await Chat.collection.bulkWrite(ops, { ordered: false });
}

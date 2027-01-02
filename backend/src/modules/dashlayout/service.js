import { ApiError } from '../../utils/errors.js';
import { DashboardLayout } from './model.js';
import { LAYOUT_VERSION } from './rules.js';

/** Only the Super Admin (role key tenant_admin) customizes a dashboard; a partner login is never one. */
export const isSuperAdmin = (ctx) => ctx.roleKey === 'tenant_admin' && !ctx.partner;

export function assertSuperAdmin(ctx) {
  if (!isSuperAdmin(ctx)) throw ApiError.forbidden('Only the Super Admin can customize the dashboard');
}

const mine = (ctx) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

/** What a saved row looks like to the screen: the arrangement and when the server saved it. */
const view = (doc) => (doc ? {
  version: doc.version,
  widgets: doc.widgets.map((w) => ({ id: w.id, hidden: w.hidden, span: w.span })),
  updatedAt: doc.updatedAt,
} : null);

/**
 * The person's layout and whether they may change it. Anyone else gets no layout at all: nobody but a
 * Super Admin has one, and the row is not even read for them, so a stray row can never be shown.
 */
export async function read(ctx) {
  if (!isSuperAdmin(ctx)) return { layout: null, canCustomize: false };
  const doc = await DashboardLayout.findOne(mine(ctx)).lean();
  return { layout: view(doc), canCustomize: true };
}

/** Replaces the person's layout (one row each). The last write wins; `updatedAt` is the server's. */
export async function save(ctx, { widgets }) {
  assertSuperAdmin(ctx);
  const update = { $set: { version: LAYOUT_VERSION, widgets } };
  const options = { upsert: true, returnDocument: 'after', runValidators: true, setDefaultsOnInsert: true };
  // Two first saves at the same moment: the second finds the row the first made, so it is simply tried again.
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { layout: view(await DashboardLayout.findOneAndUpdate(mine(ctx), update, options).lean()) };
    } catch (e) {
      if (e?.code !== 11000 || attempt >= 2) throw e;
    }
  }
}

/** Back to the default arrangement: the row is deleted. */
export async function reset(ctx) {
  assertSuperAdmin(ctx);
  await DashboardLayout.deleteOne(mine(ctx));
  return { layout: null };
}

/** Removes a person's layout for good (their account is being erased: modules/data). */
export const eraseFor = (tenantId, userId) => DashboardLayout.deleteMany({ tenantId, userId });

import { Resignation } from './exit-models.js';
import { Settlement } from './settlement-models.js';
import { create } from './settlement.js';

/**
 * Demo company only: ONE sample settlement (flagged `sample: true` because the resignation it belongs to is a sample; a real company starts with
 * none), for the approved sample resignation of Karthik (exit-seed.js), made through the real calculation and the same service the route uses, so
 * its lines, its history and its audit entry are real. It stays a draft: nothing is confirmed, approved or paid, so nobody's exit is closed.
 * When that resignation is not there (the exit demo was not seeded, or it was changed) nothing is made. Running it twice changes nothing.
 */
export async function seedSettlements({ users, ctxFor }) {
  const hr = users.team?.find((u) => u.email === 'hr@demo.local');
  const karthik = users.team?.find((u) => u.email === 'karthik@demo.local');
  if (!hr || !karthik) return;
  const hrCtx = await ctxFor(hr);
  const r = await Resignation.findOne({ tenantId: hrCtx.tenantId, userId: karthik._id, status: 'approved', sample: true });
  if (!r) return;
  if (await Settlement.exists({ tenantId: hrCtx.tenantId, resignationId: r._id })) return;
  await create(hrCtx, String(r._id));
}

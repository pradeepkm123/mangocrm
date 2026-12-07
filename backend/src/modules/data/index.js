import { z } from 'zod';
import { requireSuperAdmin, assertId } from '../../middleware/auth.js';
import { validate } from '../../middleware/common.js';
import { ok } from '../../utils/errors.js';
import { fields } from '../../validators/index.js';
import { createOrganization } from '../../services/auth.service.js';
import { audit } from '../../services/audit.service.js';
import * as svc from './service.js';

/**
 * Data controls that cannot be undone:
 * - Delete my account (anyone; erases personal details, keeps work records)
 * - Delete old data by category (Tenant Admin, password + "DELETE")
 * - Delete the organization (Tenant Admin, password + its name): logins stop now, data is purged
 *   after 30 days unless the platform owner restores it
 * - Platform owner: new company, restore, delete for good
 */
const { str, email, password, optPhone } = fields;
const pw = z.string().min(1, 'Enter your password').max(128);

export default {
  key: 'data',
  paths: ['/data'],
  routes(r) {
    r.post('/account/delete', validate({ body: z.object({ password: pw }) }), async (req, res) => ok(res, await svc.deleteMyAccount(req.ctx, req.body)));
    r.get('/data/wipe', async (req, res) => ok(res, await svc.wipeCounts(req.ctx)));
    r.post('/data/wipe', validate({ body: z.object({ what: z.array(z.string().max(40)).min(1).max(30), password: pw, confirm: z.literal('DELETE', { message: 'Type DELETE to confirm' }) }) }), async (req, res) => ok(res, await svc.wipe(req.ctx, req.body)));
    r.post('/data/delete-organization', validate({ body: z.object({ password: pw, confirm: str(160).min(1, 'Type the organization name to confirm') }) }), async (req, res) => ok(res, await svc.requestCompanyDeletion(req.ctx, req.body)));

    // Platform owner
    r.post('/platform/tenants', requireSuperAdmin, validate({ body: z.object({ name: str(120).min(2), ownerName: str(100).min(2), email, phone: optPhone, password }) }), async (req, res) => {
      const b = req.body;
      const user = await createOrganization({ organization: b.name, name: b.ownerName, email: b.email, phone: b.phone, password: b.password, emailVerified: true });
      await audit(req.ctx, 'platform.tenant_create', { entity: 'Tenant', entityId: user.tenantId, summary: `Created ${b.name} with admin ${b.email}` });
      ok(res, { tenantId: String(user.tenantId), adminId: String(user._id) }, undefined, 201);
    });
    r.post('/platform/tenants/:id/restore', requireSuperAdmin, async (req, res) => ok(res, await svc.restoreCompany(req.ctx, assertId(req.params.id))));
    r.post('/platform/tenants/:id/purge', requireSuperAdmin, validate({ body: z.object({ confirm: str(160) }) }), async (req, res) => ok(res, await svc.purgeNow(req.ctx, assertId(req.params.id), req.body)));
  },
  jobs: [{ name: 'purge-deleted-organizations', everyMs: 6 * 3600_000, run: ({ tenantId, now }) => svc.purgeExpired(tenantId, now) }],
};


// Brings the inventory software's products into a company's MangoFlo product list (see
// modules/warehouse/import.js). The inventory database is only read; products MangoFlo already has are
// left as they are. Without --apply it only says what it would do.
// Usage: npm run inventory:import -- "Company name" [--apply]   (the database at MONGO_URI; DNS_SERVER=<ip>
// when Node's own DNS cannot resolve a mongodb+srv address)
import dns from 'node:dns';

if (process.env.DNS_SERVER) dns.setServers(process.env.DNS_SERVER.split(','));
const { connectDb, disconnectDb } = await import('../config/db.js');
const { Tenant, User } = await import('../models/index.js');
const { buildContext } = await import('../middleware/auth.js');
const { signAccess } = await import('../services/auth.service.js');
const { runWithTenant } = await import('../utils/tenantContext.js');
const { importPreview, importProducts } = await import('../modules/warehouse/import.js');
const { closeAll } = await import('../modules/warehouse/connection.js');

const apply = process.argv.includes('--apply');
const name = process.argv.slice(2).find((a) => !a.startsWith('--'));
const X = { skipTenant: true };

await connectDb();
try {
  const tenant = name && (await Tenant.findOne({ name }).setOptions(X));
  if (!tenant) throw new Error('Name the company: npm run inventory:import -- "Company name" [--apply]');
  await runWithTenant(tenant._id, async () => {
    let ctx = null;
    for (const u of await User.find({ tenantId: tenant._id, active: { $ne: false } }).sort({ createdAt: 1 }).limit(50).setOptions(X)) {
      const c = await buildContext(signAccess(u)).catch(() => null);
      if (c?.permissions?.has?.('warehouse.manage') || c?.permissions?.includes?.('warehouse.manage')) { ctx = c; break; }
    }
    if (!ctx) throw new Error('That company has no Super Admin login');
    console.log(apply ? await importProducts(ctx) : await importPreview(ctx));
    if (!apply) console.log('Nothing was changed. Add --apply to bring them in.');
  });
} finally {
  await closeAll();
  await disconnectDb();
}

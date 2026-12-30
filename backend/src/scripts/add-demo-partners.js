// One-time, for a demo company made before the partner network: adds the demo partner logins and
// their trade, exactly as a new demo company gets them (the partners module's seed):
//  - vendor@demo.local: a portal login for the demo vendor with the most bills;
//  - distributor@demo.local and dealer@demo.local: two demo business customers made a distributor and
//    a dealer, linked, with the default warranty rule (2 years, Option A), the company's invoices of
//    stock to them, a dealer sale, a retail bill, a payment, a claim, two orders and a low-stock level.
// The logins get admin@demo.local's password. Nothing is changed or removed; a login that already
// exists is left as it is. Only the demo company (the one admin@demo.local belongs to) is touched.
// Usage: npm run demo:partners   (the database at MONGO_URI; DNS_SERVER=<ip> when Node's own DNS
// cannot resolve a mongodb+srv address)
import dns from 'node:dns';

if (process.env.DNS_SERVER) dns.setServers(process.env.DNS_SERVER.split(','));
const { connectDb, disconnectDb } = await import('../config/db.js');
const { Tenant, User } = await import('../models/index.js');
const { modules } = await import('../modules/index.js'); // every module's models and the partner guard's rules
const { buildContext } = await import('../middleware/auth.js');
const { signAccess } = await import('../services/auth.service.js');
const { runWithTenant } = await import('../utils/tenantContext.js');

const X = { crossTenant: true, withPartners: true };
const EMAILS = ['vendor@demo.local', 'distributor@demo.local', 'dealer@demo.local'];
const have = async (tenantId) => (await User.find({ tenantId, email: { $in: EMAILS } }).setOptions(X).select('email').lean()).map((u) => u.email);

await connectDb();
try {
  const admin = await User.findOne({ email: 'admin@demo.local' }).setOptions(X);
  if (!admin) {
    console.log('No demo company (no admin@demo.local): nothing to do.');
  } else {
    const tenant = await Tenant.findById(admin.tenantId).setOptions(X);
    const before = await have(admin.tenantId);
    if (before.length === EMAILS.length) {
      console.log('The demo company already has all three partner logins: nothing to do.');
    } else {
      const partners = modules.find((m) => m.key === 'partners');
      await runWithTenant(admin.tenantId, () => partners.seed({ tenant, users: { admin }, ctxFor: async (u) => buildContext(signAccess(u)) }));
      const after = await have(admin.tenantId);
      for (const e of EMAILS) console.log(`${e.padEnd(24)} ${before.includes(e) ? 'was already there' : after.includes(e) ? 'added' : 'NOT added (the demo company lacks what it needs: see modules/partners/seed.js)'}`);
    }
  }
} finally {
  await disconnectDb();
}

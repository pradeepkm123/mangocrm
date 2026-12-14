// Seeds the database at MONGO_URI with the platform super admin (if configured) and a demo tenant.
// The super admin then joins the demo company while their own company is still empty
// (SEED_DEMO_OWNER=false: never; see demo-owner.js).
// Usage: npm run seed
import { connectDb, disconnectDb } from '../config/db.js';
import { ensureSuperAdmin, seedDemo } from './seed-lib.js';
import { bringOwnerIntoDemo } from './demo-owner.js';

await connectDb();
await ensureSuperAdmin();
const r = await seedDemo();
console.log(r ? `Demo tenant ready: ${r.email}` : 'Demo tenant already exists — nothing to do.');
const o = process.env.SEED_DEMO_OWNER !== 'false' ? await bringOwnerIntoDemo() : null;
if (o) console.log(`Super admin ${o.email} joined the demo company: ${o.tasks} to-dos, ${o.notes} notes, ${o.leads} deals, ${o.chats} group chats, ${o.notifications} notifications.`);
await disconnectDb();

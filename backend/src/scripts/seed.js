// Seeds the database at MONGO_URI with the platform super admin (if configured) and a demo tenant.
// Usage: npm run seed
import { connectDb, disconnectDb } from '../config/db.js';
import { ensureSuperAdmin, seedDemo } from './seed-lib.js';

await connectDb();
await ensureSuperAdmin();
const r = await seedDemo();
console.log(r ? `Demo tenant ready: ${r.email}` : 'Demo tenant already exists — nothing to do.');
await disconnectDb();

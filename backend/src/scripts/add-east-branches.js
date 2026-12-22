// One-time, for a demo company made before Bhubaneswar and Kolkata were part of the demo (see
// addEastBranches in seed-lib.js): adds the two branches with their people and logins, customers,
// leads, service jobs, bills and payments, and their offices to the attendance settings. Nothing else
// is changed or removed, and it does nothing when the company already has them.
// Usage: npm run demo:east   (the database at MONGO_URI; DNS_SERVER=<ip> when Node's own DNS cannot
// resolve a mongodb+srv address)
import dns from 'node:dns';

if (process.env.DNS_SERVER) dns.setServers(process.env.DNS_SERVER.split(','));
const { connectDb, disconnectDb } = await import('../config/db.js');
const { addEastBranches } = await import('./seed-lib.js');

await connectDb();
try {
  const r = await addEastBranches();
  if (!r) console.log('No demo company, or it already has Bhubaneswar or Kolkata: nothing to do.');
  else {
    console.log(`Added Bhubaneswar and Kolkata: ${r.people} people; offices added: ${r.offices.join(', ') || 'none (already there)'}.`);
    if (r.problems.length) console.log(`${r.problems.length} part(s) failed:\n${r.problems.join('\n')}`);
  }
} finally {
  await disconnectDb();
}

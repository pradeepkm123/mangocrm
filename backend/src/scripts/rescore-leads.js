// One-time, for leads saved before MangoFlo worked out the score itself (utils/leadScore.js):
// stores each lead's score from its stage and priority, the same rule used on every save (see
// rescoreAll in lead.service.js). Only the score field changes; running it again changes nothing.
// Usage: npm run leads:rescore   (the database at MONGO_URI; DNS_SERVER=<ip> when Node's own DNS
// cannot resolve a mongodb+srv address)
import dns from 'node:dns';

if (process.env.DNS_SERVER) dns.setServers(process.env.DNS_SERVER.split(','));
const { connectDb, disconnectDb } = await import('../config/db.js');
const { rescoreAll } = await import('../services/lead.service.js');

await connectDb();
try {
  console.log(`Scores updated on ${await rescoreAll()} lead(s).`);
} finally {
  await disconnectDb();
}

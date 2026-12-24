// One "server" for tests/two-servers.test.js: a separate Node process on the test's in-memory
// database, running the reminder pass and the event dispatcher at a moment the test sets. It is
// started with no .env (DOTENV_CONFIG_PATH points nowhere), so nothing from a real deployment loads.
import mongoose from 'mongoose';

const [uri, startAt] = process.argv.slice(2);
await mongoose.connect(uri);
const { runReminders } = await import('../../src/jobs/scheduler.js');
const { onEvent, dispatchDue, eventsSaved } = await import('../../src/jobs/events.js');
const { OWNER } = await import('../../src/jobs/lease.js');

// A listener with a side effect of its own: every time it runs is written down, with this server.
const ran = mongoose.connection.collection('test_side_effects');
onEvent('two.servers.ping', async function ping(e) {
  await ran.insertOne({ eventId: e.eventId, owner: OWNER, at: new Date() });
  await new Promise((r) => setTimeout(r, 5));
});

await new Promise((r) => setTimeout(r, Math.max(0, Number(startAt) - Date.now())));
const [sent, handled] = await Promise.all([runReminders(), dispatchDue()]);
await eventsSaved();
process.stdout.write(`\nRESULT ${JSON.stringify({ owner: OWNER, sent, handled })}\n`);
await mongoose.disconnect();
process.exit(0);

import http from 'node:http';
import env from './config/env.js';
import { connectDb, disconnectDb } from './config/db.js';
import { createApp } from './app.js';
import { initSocket } from './realtime/socket.js';
import { startScheduler, stopScheduler } from './jobs/scheduler.js';
import { ensureSuperAdmin, seedDemo } from './scripts/seed-lib.js';
import { bringOwnerIntoDemo } from './scripts/demo-owner.js';
import { upgradeTenantRoles } from './services/migrations.service.js';
import { ensureBarcodeKeys } from './services/barcode-keys.service.js';
import { logger } from './utils/logger.js';

async function main() {
  await connectDb();
  await upgradeTenantRoles();
  // Products get their barcode key and its unique index before anything is served (and before demo data is made).
  await ensureBarcodeKeys().catch((err) => logger.error({ err }, 'Product barcode keys could not be brought up to date'));
  await ensureSuperAdmin();
  // Demo data: automatic for the throwaway in-memory dev DB; elsewhere only on explicit opt-in with a set password.
  const optIn = process.env.SEED_DEMO === 'true' && !!process.env.DEMO_PASSWORD;
  if ((!env.MONGO_URI && !env.isProd && process.env.SEED_DEMO !== 'false') || optIn) {
    await seedDemo();
    // The Super Admin joins the demo too, while their own company is still empty (SEED_DEMO_OWNER=false: never).
    if (process.env.SEED_DEMO_OWNER !== 'false') await bringOwnerIntoDemo();
  }

  const server = http.createServer(createApp());
  initSocket(server);
  startScheduler();
  // Listens on every interface, on PORT (Render sets it). "localhost" is only true on your own computer.
  server.listen(env.PORT, () => logger.info(env.isProd ? `API listening on port ${env.PORT} (docs: /api/docs)` : `API listening on http://localhost:${env.PORT} (docs: /api/docs)`));

  const shutdown = async (sig) => {
    logger.info({ sig }, 'shutting down');
    stopScheduler();
    server.close();
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});

import http from 'node:http';
import env from './config/env.js';
import { connectDb, disconnectDb } from './config/db.js';
import { createApp } from './app.js';
import { initSocket } from './realtime/socket.js';
import { startScheduler, stopScheduler } from './jobs/scheduler.js';
import { ensureSuperAdmin, seedDemo } from './scripts/seed-lib.js';
import { bringOwnerIntoDemo } from './scripts/demo-owner.js';
import { upgradeTenantRoles, limitCreditDays } from './services/migrations.service.js';
import { ensureBarcodeKeys } from './services/barcode-keys.service.js';
import { logger } from './utils/logger.js';
import { keepConnectionsOpen } from './config/http-server.js';

async function main() {
  await connectDb();
  await upgradeTenantRoles();
  // Credit days stored above the 30-day limit are brought down to 30 (each change is recorded); a failure here never stops the server.
  await limitCreditDays().catch((err) => logger.error({ err }, 'Credit days could not be limited to 30 days'));
  // Products get their barcode key and its unique index before anything is served (and before demo data is made).
  await ensureBarcodeKeys().catch((err) => logger.error({ err }, 'Product barcode keys could not be brought up to date'));
  await import('./services/invoice-format.migration.js').then((m) => m.useTaxInvoiceFormat()).catch((err) => logger.error({ err }, 'The tax invoice format could not be made the default')); // once per company
  await ensureSuperAdmin();
  // Demo data: automatic for the throwaway in-memory dev DB; elsewhere only on explicit opt-in with a set password.
  const optIn = process.env.SEED_DEMO === 'true' && !!process.env.DEMO_PASSWORD;
  if ((!env.MONGO_URI && !env.isProd && process.env.SEED_DEMO !== 'false') || optIn) {
    await seedDemo();
    // The Super Admin joins the demo too, while their own company is still empty (SEED_DEMO_OWNER=false: never).
    if (process.env.SEED_DEMO_OWNER !== 'false') await bringOwnerIntoDemo();
  }

  const server = keepConnectionsOpen(http.createServer(createApp()));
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

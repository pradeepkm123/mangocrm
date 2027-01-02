import { readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Feature module registry. Every folder in src/modules with an index.js is loaded at startup,
 * in alphabetical order. A module's default export:
 *
 * {
 *   key: 'attendance',                       // unique id
 *   feature: 'attendance',                   // optional plan feature (config/permissions.js FEATURES)
 *   paths: ['/attendance', '/leave'],        // URL prefixes it owns under /api/v1; gated by `feature`
 *   publicRoutes(router) {},                 // optional: unauthenticated routes (webhooks, device ingestion)
 *   routes(router) {},                       // authenticated routes, mounted on the main /api/v1 router
 *   jobs: [{ name, everyMs, run({ tenantId, now }) }], // optional periodic jobs, run once per active tenant
 *   seed: async ({ tenant, users, ctxFor }) => {},       // optional demo data (dev / SEED_DEMO only)
 *   seedPeople: async ({ tenant, users, ctxFor }) => {}, // optional: demo people/roles, run before every module's seed
 *   wipe: [{ key, label, models: ['Attendance'], fileKinds: [] }], // optional "Delete old data" categories (modules/data)
 *   backupFilters: { Grievance: async (ctx) => filter },   // optional: what a backup holds of a model, for the person who downloads it (modules/backup)
 *   backupRedactions: { Model: async (ctx) => (doc) => doc }, // optional: fields of a row a backup blanks for the person who downloads it (null: nothing to blank)
 *   enabled: false,                          // optional: switched off (an env setting); nothing of it is mounted or run
 * }
 *
 * Routes are mounted directly on the main router (not sub-routers) so the OpenAPI generator
 * documents them like every core endpoint.
 */
const dir = path.dirname(fileURLToPath(import.meta.url));
const names = readdirSync(dir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(path.join(dir, d.name, 'index.js')))
  .map((d) => d.name)
  .sort();

export const modules = [];
for (const name of names) {
  const mod = (await import(pathToFileURL(path.join(dir, name, 'index.js')).href)).default;
  if (!mod?.key) throw new Error(`Module ${name} has no default export with a key`);
  if (modules.some((m) => m.key === mod.key)) throw new Error(`Duplicate module key ${mod.key}`);
  if (mod.enabled === false) continue;
  modules.push(mod);
}

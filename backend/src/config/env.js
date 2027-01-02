import 'dotenv/config';
import { z } from 'zod';

// A number that a blank line in .env leaves at its default (a bare z.coerce.number() would read a blank as 0).
const number = (def, min = 1) => z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().min(min).default(def));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  MONGO_URI: z.string().optional(),
  // When MONGO_URI is not set in development, an in-memory MongoDB is started.
  USE_MEMORY_DB: z.enum(['true', 'false']).default('true'),
  JWT_ACCESS_SECRET: z.string().min(16).optional(),
  JWT_REFRESH_SECRET: z.string().min(16).optional(),
  ACCESS_TOKEN_TTL: z.string().default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(30),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  APP_URL: z.string().default('http://localhost:5173'),
  ENCRYPTION_KEY: z.string().optional(), // 32-byte hex, used for integration credentials
  REDIS_URL: z.string().optional(),
  SMTP_URL: z.string().optional(),
  MAIL_FROM: z.string().default('CRM <no-reply@localhost>'),
  LOG_LEVEL: z.string().default('info'),
  // Optional: folder with the built SPA (frontend/dist). When set, the API also serves the app on the same origin.
  STATIC_DIR: z.string().optional(),
  // Web push (optional). Generate a pair with `npx web-push generate-vapid-keys`.
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default('mailto:admin@example.com'),
  // Android app notifications (optional): the Firebase service-account key JSON, as text or base64.
  FCM_SERVICE_ACCOUNT: z.string().optional(),
  // Razorpay (optional) for plan payments. Without both keys the Plan page offers a renewal request instead.
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  SUPERADMIN_EMAIL: z.string().optional(),
  SUPERADMIN_PASSWORD: z.string().optional(),
  // AI calls (the Bolna voice assistant). Off by default: no AI calls page, API, call reports or
  // calling job. Set to true to switch it on (blank counts as off); its saved data stays either way.
  AI_CALLS_ENABLED: z.enum(['true', 'false', '']).default('false'),
  // Uploads from the portals and the customer pages (services/portal-uploads.js): what ONE partner (vendor, distributor, dealer) or ONE end customer
  // may upload in a rolling 24 hours, and what a whole company's portals and customer pages may upload together. A blank value uses the default.
  PORTAL_UPLOAD_FILES_PER_DAY: number(100),
  PORTAL_UPLOAD_MB_PER_DAY: number(200),
  PORTAL_UPLOAD_TENANT_FILES_PER_DAY: number(2000),
  PORTAL_UPLOAD_TENANT_MB_PER_DAY: number(4096),
  // The clean-up of file bytes nobody claimed (services/file-cleanup.js): an upload that is on no record, and a file a record dropped, is
  // removed after this many days (at least 1). FILE_CLEANUP_BATCH is how many files one company's run looks at. FILE_CLEANUP_ENABLED=false stops the job.
  FILE_CLEANUP_DAYS: number(7),
  FILE_CLEANUP_BATCH: number(500, 10),
  FILE_CLEANUP_ENABLED: z.enum(['true', 'false', '']).default('true'), // blank counts as on
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsed.data;

if (env.NODE_ENV === 'production') {
  const missing = ['MONGO_URI', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'ENCRYPTION_KEY'].filter((k) => !env[k]);
  if (missing.length) {
    console.error(`Missing required production env vars: ${missing.join(', ')}`);
    process.exit(1);
  }
} else {
  // Development/test only: deterministic non-secret fallbacks so the app boots without a .env.
  env.JWT_ACCESS_SECRET ??= 'dev-access-secret-change-me-0001';
  env.JWT_REFRESH_SECRET ??= 'dev-refresh-secret-change-me-0002';
  env.ENCRYPTION_KEY ??= '0'.repeat(64);
}

// A browser sends its address without a trailing slash ("https://mangoflo.onrender.com"), so one
// typed into CORS_ORIGINS or APP_URL ("https://mangoflo.onrender.com/") must not stop it matching.
const noTrailingSlash = (s) => s.trim().replace(/\/+$/, '');
env.corsOrigins = env.CORS_ORIGINS.split(',').map(noTrailingSlash).filter(Boolean);
env.APP_URL = noTrailingSlash(env.APP_URL);
env.isProd = env.NODE_ENV === 'production';
env.isTest = env.NODE_ENV === 'test';
env.aiCallsEnabled = env.AI_CALLS_ENABLED === 'true';
env.fileCleanupEnabled = env.FILE_CLEANUP_ENABLED !== 'false';

export default env;

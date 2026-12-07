import 'dotenv/config';
import { z } from 'zod';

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
  // Razorpay (optional) for plan payments. Without both keys the Plan page offers a renewal request instead.
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  SUPERADMIN_EMAIL: z.string().optional(),
  SUPERADMIN_PASSWORD: z.string().optional(),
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

env.corsOrigins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
env.isProd = env.NODE_ENV === 'production';
env.isTest = env.NODE_ENV === 'test';

export default env;

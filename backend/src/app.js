import { existsSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import env from './config/env.js';
import routes from './routes/index.js';
import { sanitize, notFound, errorHandler } from './middleware/common.js';
import { apiRateKey, apiRateLimit } from './middleware/rateKey.js';
import { logger } from './utils/logger.js';
import { openapi } from './config/openapi.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // behind Render / load balancer
  app.disable('x-powered-by');
  // Razorpay Checkout (plan payments) loads its script and payment frame from razorpay.com; allowed only when configured.
  const rzp = env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET;
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", ...(rzp ? ['https://checkout.razorpay.com'] : [])],
        // Keyless Google Maps embeds: the service ticket's Location card and the office location in Settings.
        frameSrc: ["'self'", 'https://maps.google.com', 'https://www.google.com', ...(rzp ? ['https://api.razorpay.com', 'https://checkout.razorpay.com'] : [])],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
        fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
        // Map tiles for field visits / attendance locations come from OpenStreetMap.
        imgSrc: ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org', ...(rzp ? ['https://*.razorpay.com'] : [])],
        mediaSrc: ["'self'", 'blob:', 'data:'],
        connectSrc: ["'self'", ...env.corsOrigins, ...(rzp ? ['https://api.razorpay.com', 'https://lumberjack.razorpay.com'] : [])],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: env.isProd ? [] : null,
      },
    },
  }));
  app.use(cors({
    origin: (origin, cb) => (!origin || env.corsOrigins.includes(origin) ? cb(null, true) : cb(null, false)),
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Branch'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
    // Headers the screens read on a download or an export (a separate API address hides the others from the page).
    exposedHeaders: ['Content-Disposition', 'X-Row-Count', 'X-Truncated', 'Retry-After'],
  }));
  if (!env.isTest) app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/api/v1/health' } }));
  // Keep the raw bytes as well: provider webhooks (e.g. WhatsApp X-Hub-Signature-256) sign the exact body.
  app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(cookieParser());
  app.use(sanitize);
  app.use('/api', rateLimit({ windowMs: 60_000, limit: apiRateLimit, keyGenerator: apiRateKey, standardHeaders: 'draft-7', legacyHeaders: false }));

  app.get('/api/v1/openapi.json', (_req, res) => res.json(openapi));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'CRM API' }));
  app.use('/api/v1', routes);

  // Single-service deployment: serve the built SPA, and index.html for any client-side route (nested routes survive refresh).
  const staticDir = env.STATIC_DIR && path.resolve(env.STATIC_DIR);
  if (staticDir && existsSync(path.join(staticDir, 'index.html'))) {
    app.use('/assets', express.static(path.join(staticDir, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
    // The service worker must be revalidated on every load so updates roll out.
    app.get('/sw.js', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(staticDir, 'sw.js')));
    app.use(express.static(staticDir, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api\/|\/socket\.io\/).*/, (req, res, next) => {
      if (!req.accepts('html')) return next();
      res.set('Cache-Control', 'no-cache').sendFile(path.join(staticDir, 'index.html'));
    });
  } else {
    // API-only deployment (the backend on its own, as on Render): the bare address says what it is
    // instead of "Route not found". HEAD, which Render sends, is answered too.
    app.get('/', (_req, res) => res.json({ name: 'MangoFlo API', status: 'ok', api: '/api/v1', docs: '/api/docs', health: '/api/v1/health' }));
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

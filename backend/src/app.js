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
import { logger } from './utils/logger.js';
import { openapi } from './config/openapi.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // behind Render / load balancer
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({
    origin: (origin, cb) => (!origin || env.corsOrigins.includes(origin) ? cb(null, true) : cb(null, false)),
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
  }));
  if (!env.isTest) app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/api/v1/health' } }));
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use(sanitize);
  app.use('/api', rateLimit({ windowMs: 60_000, limit: env.isTest ? 100000 : 600, standardHeaders: 'draft-7', legacyHeaders: false }));

  app.get('/api/v1/openapi.json', (_req, res) => res.json(openapi));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openapi, { customSiteTitle: 'CRM API' }));
  app.use('/api/v1', routes);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

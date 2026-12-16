// #secure
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { config } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { apiIpLimiter } from './middleware/rateLimit.js';
import type { JobQueue } from './queue/jobQueue.js';
import { createImagesRouter } from './routes/images.routes.js';
import type { StorageService } from './services/storage.service.js';

export function createApp(deps: { queue: JobQueue; storage: StorageService }): Express {
  const app = express();

  // Exact hop count — never `true`, which would trust the client-written X-Forwarded-For.
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.disable('x-powered-by');
  app.set('etag', false);

  // JSON-only API: lock the document down completely.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
      },
      crossOriginResourcePolicy: { policy: 'same-site' },
      referrerPolicy: { policy: 'no-referrer' },
      strictTransportSecurity: { maxAge: 31_536_000, includeSubDomains: true },
    }),
  );

  // Explicit origin allow-list; no credentials (auth is a bearer header, never a cookie).
  // In local dev the Vite proxy makes requests same-origin, so the list can stay empty.
  const allowed = new Set(config.CORS_ORIGINS);
  app.use(
    cors({
      origin: (origin, callback) => callback(null, origin !== undefined && allowed.has(origin)),
      methods: ['GET', 'POST', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type'],
      credentials: false,
      maxAge: 600,
    }),
  );

  app.get('/healthz', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ status: 'ok' });
  });

  app.use('/api', apiIpLimiter, createImagesRouter(deps));
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
// #secure

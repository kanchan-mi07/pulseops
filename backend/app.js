import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import multer from 'multer';
import pino from 'pino';
import { ZodError } from 'zod';
import { accountRoutes } from './routes/accounts.js';
import { googleRoutes } from './routes/google.js';
import { makeGoogleProvider } from './services/google-oauth.js';
import { incidentRoutes } from './routes/incidents.js';
import { notificationRoutes } from './routes/notifications.js';
import { analyticsRoutes } from './routes/analytics.js';
import { incomingWebhookRoutes, webhookRoutes } from './routes/webhooks.js';
import { makeAttachmentStore } from './services/attachments.js';
import { makeIncidentAssistant } from './services/assistant.js';
import { makeMailer } from './services/mail.js';
import { HttpError } from './utils/http.js';

export function createApp(config, {
  mail = makeMailer(config), storage = makeAttachmentStore(config), events = new EventEmitter(),
  assistant = makeIncidentAssistant(config),
  google = makeGoogleProvider(config),
} = {}) {
  const app = express();
  const logger = pino({ level: config.LOG_LEVEL ?? 'info' });
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY_HOPS ?? 0);
  app.use((req, res, next) => {
    req.id = randomUUID();
    req.log = logger.child({ requestId: req.id });
    res.set('X-Request-Id', req.id);
    next();
  });
  app.use(helmet(), cors({ origin: config.APP_ORIGIN, credentials: true }), cookieParser());
  app.use('/api/v1', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/api/v1/health', (_req, res) => res.json({ data: { status: 'ok' } }));
  app.use('/api/v1', rateLimit({
    windowMs: 60000, limit: 300, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new HttpError(429, 'RATE_LIMITED', 'Too many requests. Try again shortly.')),
  }));
  app.use('/api/v1/hooks', express.json({ limit: '384kb' }), incomingWebhookRoutes(config, events));
  app.use('/api/v1/organizations/:organizationId/incidents',
    express.json({ limit: '384kb' }), incidentRoutes(config, storage, events, assistant));
  app.use('/api/v1/organizations/:organizationId/notifications', notificationRoutes(config));
  app.use('/api/v1/organizations/:organizationId/analytics', analyticsRoutes(config));
  app.use('/api/v1/organizations/:organizationId/webhooks', express.json({ limit: '8kb' }), webhookRoutes(config));
  app.use(express.json({ limit: '32kb' }));
  app.use('/api/v1/auth/google', googleRoutes(config, google));
  app.use('/api/v1', accountRoutes(config, mail, events, Boolean(google)));
  app.use((_req, _res, next) => next(new HttpError(404, 'NOT_FOUND', 'Route not found.')));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    let response = error;
    if (error instanceof ZodError) response = new HttpError(400, 'INVALID_INPUT', error.issues[0]?.message ?? 'Invalid input.');
    else if (error.code === 11000) response = new HttpError(409, 'CONFLICT', 'A record with those details already exists.');
    else if (error instanceof multer.MulterError) response = error.code === 'LIMIT_FILE_SIZE'
      ? new HttpError(413, 'FILE_TOO_LARGE', 'Attachments must be 5 MB or smaller.')
      : new HttpError(400, 'INVALID_ATTACHMENT', 'Send exactly one file in the attachment field.');
    else if (error.type === 'entity.parse.failed') response = new HttpError(400, 'INVALID_JSON', 'Malformed JSON.');
    else if (error.type === 'entity.too.large') response = new HttpError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
    if (!(response instanceof HttpError)) {
      req.log.error({ errorType: error.name }, 'Request failed');
      response = new HttpError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
    }
    res.status(response.status).json({ error: { code: response.code, message: response.message, requestId: req.id } });
  });
  return app;
}

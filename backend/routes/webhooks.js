import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { authenticate, requireMembership, requireRole } from '../middleware/access.js';
import { Webhook, WebhookDelivery } from '../models/webhooks.js';
import { pageOf } from '../services/incidents.js';
import * as service from '../services/webhooks.js';
import { body, fail, HttpError, send } from '../utils/http.js';
import { id } from '../validators/accounts.js';
import { createIncident, paging } from '../validators/incidents.js';

const name = z.string().trim().min(2).max(80);
const deliveryKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const incoming = createIncident.omit({ assigneeId: true });
const pagingSchema = z.strictObject(paging);

export function webhookRoutes(config) {
  const router = Router({ mergeParams: true });
  router.use(authenticate(config), requireMembership, requireRole('Owner', 'Admin'));
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.param('webhookId', (req, _res, next, value) => { req.webhookId = id.parse(value); next(); });
  const organization = req => req.membership.organizationId;
  router.get('/', async (req, res) => send(res, await service.listWebhooks(organization(req))));
  router.post('/', body(z.strictObject({ name })), async (req, res) =>
    send(res, await service.createWebhook(organization(req), req.user.id, req.input.name), 201));
  router.patch('/:webhookId', body(z.strictObject({ enabled: z.boolean() })), async (req, res) =>
    send(res, await service.updateWebhook(organization(req), req.webhookId, req.input)));
  router.post('/:webhookId/rotate', async (req, res) =>
    send(res, await service.rotateWebhook(organization(req), req.webhookId)));
  router.get('/:webhookId/deliveries', async (req, res) => {
    const filter = { organizationId: organization(req), webhookId: req.webhookId };
    if (!await Webhook.exists({ _id: filter.webhookId, organizationId: filter.organizationId })) fail(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found.');
    send(res, await pageOf(WebhookDelivery, filter, pagingSchema.parse(req.query), 'incidentId key createdAt'));
  });
  return router;
}

export function incomingWebhookRoutes(config, events) {
  const router = Router();
  const limit = rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new HttpError(429, 'WEBHOOK_RATE_LIMIT', 'Too many webhook requests.')) });
  router.post('/:organizationId/:webhookId', limit, body(incoming), async (req, res) => {
    const organizationId = id.parse(req.params.organizationId).toLowerCase();
    const result = await service.receiveWebhook({
      organizationId, webhookId: id.parse(req.params.webhookId),
      authorization: req.get('authorization'), key: deliveryKey.parse(req.get('idempotency-key')),
      payload: req.input, escalationMinutes: config.ESCALATION_MINUTES ?? 60,
    });
    if (!result.duplicate) events.emit('incident:changed', { organizationId, incidentId: result.incidentId, kind: 'created' });
    res.set('Cache-Control', 'no-store');
    send(res, result, result.duplicate ? 200 : 201);
  });
  return router;
}

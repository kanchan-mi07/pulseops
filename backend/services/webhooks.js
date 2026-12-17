import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import mongoose from 'mongoose';
import { Webhook, WebhookDelivery } from '../models/webhooks.js';
import { recordIncident } from './incidents.js';
import { fail } from '../utils/http.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const dummy = digest('');
const fields = 'name enabled lastReceivedAt createdAt';

function authenticateSecret(webhook, authorization) {
  const token = /^Bearer ([a-f0-9]{64})$/.exec(authorization ?? '')?.[1] ?? '';
  const valid = timingSafeEqual(Buffer.from(digest(token), 'hex'), Buffer.from(webhook?.secretHash ?? dummy, 'hex'));
  if (!token || !valid || !webhook?.enabled) fail(401, 'INVALID_WEBHOOK', 'Webhook credentials are invalid.');
}

export const publicWebhook = webhook => ({
  id: webhook.id, name: webhook.name, enabled: webhook.enabled,
  lastReceivedAt: webhook.lastReceivedAt, createdAt: webhook.createdAt,
});

export async function listWebhooks(organizationId) {
  return (await Webhook.find({ organizationId }).select(fields).sort({ createdAt: -1, _id: -1 })).map(publicWebhook);
}

export async function createWebhook(organizationId, createdBy, name) {
  const secret = randomBytes(32).toString('hex');
  const webhook = await Webhook.create({ organizationId, createdBy, name, secretHash: digest(secret) });
  return { ...publicWebhook(webhook), secret };
}

export async function updateWebhook(organizationId, webhookId, fields) {
  const webhook = await Webhook.findOneAndUpdate({ organizationId, _id: webhookId }, fields, { returnDocument: 'after', runValidators: true });
  if (!webhook) fail(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found.');
  return publicWebhook(webhook);
}

export async function rotateWebhook(organizationId, webhookId) {
  const secret = randomBytes(32).toString('hex');
  return { ...await updateWebhook(organizationId, webhookId, { secretHash: digest(secret) }), secret };
}

function duplicateResponse(delivery, payloadHash) {
  if (delivery.payloadHash !== payloadHash) fail(409, 'IDEMPOTENCY_CONFLICT', 'This idempotency key was already used with a different payload.');
  return { incidentId: String(delivery.incidentId), duplicate: true };
}

export async function receiveWebhook({ organizationId, webhookId, authorization, key, payload, escalationMinutes }) {
  const webhookFilter = { organizationId, _id: webhookId };
  authenticateSecret(await Webhook.findOne(webhookFilter).select('+secretHash'), authorization);
  const deliveryFilter = { organizationId, webhookId, key };
  const payloadHash = digest(JSON.stringify(payload));
  try {
    return await mongoose.connection.transaction(async session => {
      const webhook = await Webhook.findOne(webhookFilter).select('+secretHash').session(session);
      authenticateSecret(webhook, authorization);
      const existing = await WebhookDelivery.findOne(deliveryFilter).select('+payloadHash').session(session);
      if (existing) return duplicateResponse(existing, payloadHash);
      const incident = await recordIncident(organizationId, { webhookId }, payload, escalationMinutes, session);
      await WebhookDelivery.create([{ ...deliveryFilter, incidentId: incident.id, payloadHash }], { session });
      webhook.lastReceivedAt = new Date();
      await webhook.save({ session });
      return { incidentId: incident.id, duplicate: false };
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    authenticateSecret(await Webhook.findOne(webhookFilter).select('+secretHash'), authorization);
    const existing = await WebhookDelivery.findOne(deliveryFilter).select('+payloadHash');
    if (!existing) throw error;
    return duplicateResponse(existing, payloadHash);
  }
}

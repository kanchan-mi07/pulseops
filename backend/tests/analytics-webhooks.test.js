import { afterAll, beforeAll, expect, test } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app.js';
import { ActivityLog, Incident } from '../models/incidents.js';
import { Membership } from '../models/accounts.js';
import { WebhookDelivery } from '../models/webhooks.js';

const origin = 'http://localhost:5173';
const config = { NODE_ENV: 'test', APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'test-key-for-analytics-webhooks-long-enough',
  JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30 };
let mongo, api, owner, outsider, viewer, org, other;
const secured = (method, path, user) => api[method]('/api/v1' + path).set('Authorization', 'Bearer ' + user.accessToken);
async function register(name) {
  return (await api.post('/api/v1/auth/register').set('Origin', origin).send({
    name, email: name.toLowerCase() + '@example.test', password: 'another safe test password',
  }).expect(201)).body.data;
}
async function organization(name, user) {
  return (await secured('post', '/organizations', user).send({ name }).expect(201)).body.data.id;
}
beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: 'pulseops_phase7_test_' + Date.now() });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  api = request(createApp(config));
  [owner, outsider, viewer] = await Promise.all(['Owner', 'Outsider', 'Viewer'].map(register));
  [org, other] = await Promise.all([organization('Primary', owner), organization('Separate', outsider)]);
  await Membership.create({ organizationId: org, userId: viewer.user.id, role: 'Viewer' });
}, 150000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('aggregates tenant records with correctly sampled duration and complete weekly and monthly series', async () => {
  const createdAt = new Date(Date.now() - 86400000);
  const base = { description: 'fixture', createdAt, priority: 2 };
  await Incident.create([
    { ...base, organizationId: org, createdBy: owner.user.id, title: 'A resolved incident', severity: 'Critical',
      status: 'Resolved', assigneeId: owner.user.id, acknowledgedAt: new Date(+createdAt + 120000), resolvedAt: new Date(+createdAt + 360000) },
    { ...base, organizationId: org, createdBy: owner.user.id, title: 'An open incident', severity: 'Low' },
    { ...base, organizationId: org, createdBy: owner.user.id, title: 'A deleted incident', severity: 'High', deletedAt: new Date() },
    { ...base, organizationId: org, createdBy: owner.user.id, title: 'An older incident', severity: 'High', createdAt: new Date(Date.now() - 40 * 86400000) },
    { ...base, organizationId: other, createdBy: outsider.user.id, title: 'Outside the tenant', severity: 'High' },
  ]);
  const path = `/organizations/${org}/analytics`;
  await secured('get', path, outsider).expect(404);
  await secured('get', path + '?days=8', viewer).expect(400);
  const response = (await secured('get', path + '?days=30', viewer).expect(200)).body.data;
  expect(response.totals).toEqual({ total: 2, open: 1, resolved: 1, critical: 1, mttaMs: 120000, mttrMs: 360000, mttaSamples: 1, mttrSamples: 1 });
  expect(response.severity).toContainEqual({ label: 'High', count: 0 });
  expect(response.assignees).toEqual(expect.arrayContaining([{ id: owner.user.id, label: 'Owner', count: 1 },
    { id: 'unassigned', label: 'Unassigned', count: 1 }]));
  for (const series of [response.weekly, response.monthly]) {
    expect(series.reduce((sum, row) => sum + row.count, 0)).toBe(2);
  }
  expect(response.weekly.some(row => row.count === 0)).toBe(true);
});

test('authenticates webhook delivery, sees one incident for concurrent retries, and supports secret rotation and disable', async () => {
  const path = `/organizations/${org}/webhooks`;
  await secured('post', path, viewer).send({ name: 'Monitoring' }).expect(403);
  const { id, secret } = (await secured('post', path, owner).send({ name: 'Monitoring' }).expect(201)).body.data;
  const listing = await secured('get', path, owner).expect(200);
  expect(listing.body.data[0]).not.toHaveProperty('secret');
  expect(JSON.stringify(listing.body)).not.toContain(secret);
  const payload = { title: 'Alert from monitoring', description: 'The service returned 503', severity: 'High', priority: 2 };
  const deliver = (key, token, data = payload, organizationId = org) =>
    api.post(`/api/v1/hooks/${organizationId}/${id}`).set('Authorization', 'Bearer ' + token).set('Idempotency-Key', key).send(data);
  await deliver('bad-secret', 'a'.repeat(64)).expect(401);
  await deliver('wrong-tenant', secret, payload, other).expect(401);
  await deliver('invalid-payload', secret, { ...payload, priority: 9 }).expect(400);
  const results = await Promise.all([deliver('event-123', secret), deliver('event-123', secret)]);
  expect(results.map(result => result.status).sort()).toEqual([200, 201]);
  const incidentId = results[0].body.data.incidentId;
  expect(results[1].body.data.incidentId).toBe(incidentId);
  expect(await Incident.countDocuments({ organizationId: org, sourceWebhookId: id })).toBe(1);
  expect(await ActivityLog.exists({ organizationId: org, incidentId, webhookId: id, action: 'created' })).toBeTruthy();
  expect(await WebhookDelivery.countDocuments({ organizationId: org, webhookId: id })).toBe(1);
  await deliver('event-123', secret, { ...payload, title: 'Different payload' }).expect(409);
  await secured('get', `${path}/${id}/deliveries`, owner).expect(200);
  await secured('get', `${path}/${id}/deliveries`, outsider).expect(404);
  const rotated = (await secured('post', `${path}/${id}/rotate`, owner).expect(200)).body.data.secret;
  await deliver('event-124', secret).expect(401);
  await deliver('event-123', rotated).expect(200);
  await secured('patch', `${path}/${id}`, owner).send({ enabled: false }).expect(200);
  await deliver('event-124', rotated).expect(401);
});

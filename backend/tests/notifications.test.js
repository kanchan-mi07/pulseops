import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app.js';
import { Membership } from '../models/accounts.js';
import { Notification, OutboxEvent } from '../models/notifications.js';
import { dispatchAvailable, notificationProcessor, startNotificationWorker } from '../jobs/notifications.js';

const origin = 'http://localhost:5173';
const config = { NODE_ENV: 'test', APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'notification-test-key-at-least-32-characters',
  JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30, ESCALATION_MINUTES: 1 };
let mongo, api, owner, teammate, organizationId;
const auth = (method, path, user) => api[method](`/api/v1/organizations/${organizationId}/${path}`)
  .set('Authorization', `Bearer ${user.accessToken}`);
async function incident(title, severity, assigneeId) {
  return (await auth('post', 'incidents', owner)
    .send({ title, severity, assigneeId, description: 'Notification integration test', priority: 2 }).expect(201)).body.data;
}
beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: `pulseops_notifications_test_${Date.now()}` });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  api = request(createApp(config));
  [owner, teammate] = await Promise.all(['Owner', 'Teammate'].map(async name =>
    (await api.post('/api/v1/auth/register').set('Origin', origin)
      .send({ name, email: `${name.toLowerCase()}@example.test`, password: 'verified test password' }).expect(201)).body.data));
  organizationId = (await api.post('/api/v1/organizations').set('Authorization', `Bearer ${owner.accessToken}`)
    .send({ name: 'Notification team' }).expect(201)).body.data.id;
  await Membership.create({ organizationId, userId: teammate.user.id, role: 'Developer' });
}, 150000);
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('email retries do not duplicate private inbox entries', async () => {
  const created = await incident('Assigned incident', 'Medium', teammate.user.id);
  const event = await OutboxEvent.findOne({ incidentId: created.id, type: 'incident_assigned' });
  const queue = { addBulk: vi.fn(async () => {}) };
  await dispatchAvailable(queue);
  expect(queue.addBulk).toHaveBeenCalledWith(expect.arrayContaining([
    expect.objectContaining({ opts: { jobId: `event-${event.id}` }, data: { eventId: event.id } }),
  ]));
  await dispatchAvailable(queue);
  expect(queue.addBulk).toHaveBeenCalledTimes(1);
  const publish = vi.fn();
  const mail = vi.fn().mockRejectedValueOnce(new Error('SMTP interrupted')).mockResolvedValue(undefined);
  const processEvent = notificationProcessor({ mail, publish, origin });
  await expect(processEvent(event.id)).rejects.toThrow('notification emails');
  await processEvent(event.id);
  await processEvent(event.id);
  expect(mail).toHaveBeenCalledTimes(2);
  expect(mail.mock.calls[0][0].messageId).toBe(mail.mock.calls[1][0].messageId);
  expect(publish).toHaveBeenCalledTimes(1);
  const result = (await auth('get', 'notifications?unread=true', teammate).expect(200)).body.data;
  expect(result).toMatchObject({ unreadCount: 1, items: [{ incidentId: created.id, type: 'incident_assigned' }] });
  const id = result.items[0].id;
  await auth('patch', `notifications/${id}/read`, owner).expect(404);
  await auth('patch', `notifications/${id}/read`, teammate).expect(200);
  await auth('patch', `notifications/${id}/read`, teammate).expect(200);
  await auth('get', 'notifications/unread-count', teammate).expect(200, { data: { unreadCount: 0 } });
});
test('escalations are due only for unresolved eligible incidents', async () => {
  const open = await incident('Critical and open', 'Critical');
  const resolved = await incident('High then resolved', 'High');
  const event = await OutboxEvent.findOne({ incidentId: open.id, type: 'incident_escalated' });
  const cancelled = await OutboxEvent.findOne({ incidentId: resolved.id, type: 'incident_escalated' });
  await notificationProcessor({ origin })(event.id);
  expect(await Notification.countDocuments({ eventId: event.id })).toBe(0);
  await auth('patch', `incidents/${resolved.id}`, owner).send({ status: 'Resolved' }).expect(200);
  expect(await OutboxEvent.exists({ incidentId: resolved.id, type: 'incident_resolved' })).toBeTruthy();
  const later = notificationProcessor({ origin, clock: () => new Date(Date.now() + 120000) });
  await later(event.id);
  await later(cancelled.id);
  expect(await Notification.findOne({ eventId: event.id }).lean()).toMatchObject({ emailStatus: 'disabled', type: 'incident_escalated' });
  expect(await Notification.countDocuments({ eventId: cancelled.id })).toBe(0);
  await auth('patch', 'notifications/read-all', owner).expect(200, { data: { updated: 1 } });
});
test.skipIf(!process.env.PULSEOPS_TEST_REDIS_URL)('BullMQ processes a persisted outbox job on actual Redis', async () => {
  const created = await incident('Redis delivery test', 'Low');
  const mail = vi.fn().mockResolvedValue(undefined);
  const stop = startNotificationWorker({ ...config, REDIS_URL: process.env.PULSEOPS_TEST_REDIS_URL,
    REDIS_PREFIX: `pulseops-test-${Date.now()}` }, mail);
  try {
    await vi.waitFor(async () => {
      expect(await Notification.exists({ incidentId: created.id, recipientId: teammate.user.id, emailStatus: 'sent' })).toBeTruthy();
    }, { timeout: 15000, interval: 200 });
    expect(mail.mock.calls.filter(([entry]) => entry.subject === 'New incident: Redis delivery test')).toHaveLength(1);
  } finally { await stop(); }
}, 25000);

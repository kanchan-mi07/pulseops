import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app.js';
import { Membership } from '../models/accounts.js';
import { ActivityLog } from '../models/incidents.js';
import { makeAttachmentStore, MAX_UPLOAD } from '../services/attachments.js';

const origin = 'http://localhost:5173';
const config = {
  APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'a-test-only-key-at-least-32-characters',
  JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30, NODE_ENV: 'test',
};
const storage = {
  upload: vi.fn(async () => 'test-private-id'),
  remove: vi.fn(async () => {}),
  downloadUrl: vi.fn(() => 'https://example.test/signed-download'),
};
let mongo;
let api;
let owner;
let developer;
let viewer;
let outsider;
let orgId;
let otherId;
const data = { title: 'Payment outage', description: 'Payment requests returning 503', priority: 1, severity: 'Critical', tags: ['Checkout', 'checkout'] };
const call = (method, path, user, app = api) =>
  app[method](`/api/v1${path}`).set('Authorization', `Bearer ${user.token}`);
const base = (id = orgId) => `/organizations/${id}/incidents`;

async function register(name) {
  const response = await api.post('/api/v1/auth/register').set('Origin', origin)
    .send({ name, email: `${name.toLowerCase()}@example.test`, password: 'safe test password for phase three' }).expect(201);
  return { id: response.body.data.user.id, token: response.body.data.accessToken };
}
async function createOrg(name, user) {
  const response = await call('post', '/organizations', user).send({ name }).expect(201);
  return response.body.data.id;
}

beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: `pulseops_incident_test_${Date.now()}` });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  api = request(createApp(config, { storage }));
  [owner, developer, viewer, outsider] = await Promise.all(['Owner', 'Developer', 'Viewer', 'Outsider'].map(register));
  [orgId, otherId] = await Promise.all([createOrg('Payments', owner), createOrg('Separate', outsider)]);
  await Membership.create([
    { organizationId: orgId, userId: developer.id, role: 'Developer' },
    { organizationId: orgId, userId: viewer.id, role: 'Viewer' },
  ]);
}, 150000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('incident lifecycle scopes assignment, comments, activity, and deletion to the organization', async () => {
  await call('post', base(), viewer).send(data).expect(403);
  await call('post', base(), developer).send({ ...data, assigneeId: outsider.id }).expect(400);
  await call('post', base(), developer).send({ ...data, assigneeId: viewer.id }).expect(400);
  await call('post', base(), developer).send({ ...data, status: 'Resolved' }).expect(400);
  const created = await call('post', base(), developer).send({ ...data, assigneeId: developer.id }).expect(201);
  const incident = created.body.data;
  const path = `${base()}/${incident.id}`;
  expect(incident).toMatchObject({ status: 'Open', assigneeId: developer.id, tags: ['checkout'] });
  await call('get', path, viewer).expect(200);
  await call('get', path, outsider).expect(404);
  await call('get', `${base(otherId)}/${incident.id}`, outsider).expect(404);
  await call('patch', path, viewer).send({ status: 'Resolved' }).expect(403);
  await call('patch', path, developer).send({ assigneeId: outsider.id }).expect(400);
  await call('patch', path, developer).send({ organizationId: otherId }).expect(400);
  const assigned = await call('patch', path, owner).send({ assigneeId: owner.id, severity: 'High', status: 'Investigating' }).expect(200);
  expect(assigned.body.data).toMatchObject({ assigneeId: owner.id, severity: 'High', status: 'Investigating', acknowledgedAt: expect.any(String) });
  const resolved = await call('patch', path, developer).send({ status: 'Resolved', errorLogs: 'request failed' }).expect(200);
  expect(resolved.body.data.resolvedAt).toBeTruthy();
  const reopened = await call('patch', path, developer).send({ status: 'Open' }).expect(200);
  expect(reopened.body.data).toMatchObject({ resolvedAt: null, acknowledgedAt: assigned.body.data.acknowledgedAt });
  await call('post', `${path}/comments`, viewer).send({ body: 'Viewer cannot post' }).expect(403);
  await call('post', `${path}/comments`, developer).send({ body: 'Investigating the gateway.' }).expect(201);
  await call('get', `${base(otherId)}/${incident.id}/comments`, outsider).expect(404);
  const comments = await call('get', `${path}/comments`, viewer).expect(200);
  expect(comments.body.data.items).toMatchObject([{ authorId: developer.id, body: 'Investigating the gateway.' }]);
  const activity = await call('get', `${path}/activity`, viewer).expect(200);
  expect(activity.body.data.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: 'created', actorId: developer.id }),
    expect.objectContaining({ action: 'updated', actorId: owner.id, changes: expect.objectContaining({ severity: { from: 'Critical', to: 'High' } }) }),
    expect.objectContaining({ action: 'commented', actorId: developer.id }),
  ]));
  expect(JSON.stringify(activity.body)).not.toContain('request failed');
  await call('delete', path, developer).expect(403);
  await call('delete', path, owner).expect(204);
  await call('get', path, owner).expect(404);
  await call('post', `${path}/comments`, developer).send({ body: 'Deleted incident' }).expect(404);
  expect(await ActivityLog.exists({ organizationId: orgId, incidentId: incident.id, action: 'deleted' })).toBeTruthy();
});

test('search, filtering, priority ordering, and pagination return tenant-scoped records', async () => {
  await call('post', base(), owner).send({ ...data, title: 'Gateway timeout', assigneeId: developer.id }).expect(201);
  await call('post', base(), owner).send({ ...data, title: 'Worker timeout', priority: 4, severity: 'Low' }).expect(201);
  await call('post', base(otherId), outsider).send({ ...data, title: 'Other tenant timeout' }).expect(201);
  const first = await call('get', `${base()}?search=timeout&status=Open&sort=priority&limit=1`, viewer).expect(200);
  expect(first.body.data).toMatchObject({ total: 2, totalPages: 2, items: [{ title: 'Gateway timeout' }] });
  const second = await call('get', `${base()}?search=timeout&status=Open&sort=priority&limit=1&page=2`, viewer).expect(200);
  expect(second.body.data.items).toMatchObject([{ title: 'Worker timeout' }]);
  const filtered = await call('get', `${base()}?severity=Critical&assigneeId=${developer.id}`, viewer).expect(200);
  expect(filtered.body.data.items).toMatchObject([{ title: 'Gateway timeout' }]);
  const empty = await call('get', `${base()}?status=Resolved`, viewer).expect(200);
  expect(empty.body.data.total).toBe(0);
  await call('get', `${base()}?page=0`, owner).expect(400);
  await call('get', `${base()}?assigneeId[$ne]=null`, owner).expect(400);
});

test('attachments enforce file validation, limits, role permissions, and private download access', async () => {
  const created = await call('post', base(), owner).send({ ...data, title: 'Attachment incident' }).expect(201);
  const path = `${base()}/${created.body.data.id}`;
  const file = Buffer.from('Internal diagnostic log');
  await call('post', `${path}/attachments`, viewer).attach('attachment', file, 'diagnostics.log').expect(403);
  await call('post', `${path}/attachments`, outsider).attach('attachment', file, 'diagnostics.log').expect(404);
  await call('post', `${path}/attachments`, developer).attach('attachment', file, 'fake.pdf').expect(415);
  await call('post', `${path}/attachments`, developer).attach('attachment', Buffer.alloc(MAX_UPLOAD + 1), 'large.txt').expect(413);
  await call('post', `${path}/attachments`, developer).expect(400);
  const withoutStorage = request(createApp(config, { storage: null }));
  await call('post', `${path}/attachments`, developer, withoutStorage).attach('attachment', file, 'diagnostics.log').expect(503);
  expect(storage.upload).not.toHaveBeenCalled();
  const added = await call('post', `${path}/attachments`, developer).attach('attachment', file, 'diagnostics.log').expect(201);
  expect(added.body.data).toMatchObject({ name: 'diagnostics.log', contentType: 'text/plain', size: file.length });
  expect(added.body.data).not.toHaveProperty('storageId');
  const details = await call('get', path, viewer).expect(200);
  expect(details.body.data.attachments).toHaveLength(1);
  expect(JSON.stringify(details.body)).not.toContain('test-private-id');
  const download = `${path}/attachments/${added.body.data.id}`;
  await call('get', download, outsider).expect(404);
  await call('get', download, viewer).expect(200, { data: { url: 'https://example.test/signed-download' } });
  expect(storage.downloadUrl).toHaveBeenCalledWith('test-private-id');
});

test('Cloudinary download URLs sign authenticated raw assets and expire', () => {
  const adapter = makeAttachmentStore({ CLOUDINARY_CLOUD_NAME: 'example-cloud', CLOUDINARY_API_KEY: 'example-key', CLOUDINARY_API_SECRET: 'example-secret' });
  const url = new URL(adapter.downloadUrl('pulseops/example.txt'));
  expect(url.protocol).toBe('https:');
  expect(url.pathname).toBe('/v1_1/example-cloud/raw/download');
  expect(url.searchParams.get('type')).toBe('authenticated');
  expect(url.searchParams.get('public_id')).toBe('pulseops/example.txt');
  expect(Number(url.searchParams.get('expires_at'))).toBeGreaterThan(Date.now() / 1000);
  expect(url.searchParams.get('signature')).toBeTruthy();
  expect(url.toString()).not.toContain('example-secret');
});

import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { io as connect } from 'socket.io-client';
import { createApp } from '../app.js';
import { Membership } from '../models/accounts.js';
import { attachCollaboration } from '../sockets/collaboration.js';

const origin = 'http://localhost:5173';
const config = {
  APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'test-collaboration-key-at-least-32-characters',
  JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30, NODE_ENV: 'test',
};
const clients = [];
const events = new EventEmitter();
let mongo;
let realtime;
let api;
let url;
let owner;
let developer;
let viewer;
let outsider;
let organizationId;
let otherId;
let incidentId;
const auth = (method, path, user) =>
  api[method](`/api/v1${path}`).set('Authorization', `Bearer ${user.token}`);
const incidentPath = () => `/organizations/${organizationId}/incidents/${incidentId}`;

function nextEvent(socket, name, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(name, listener);
      reject(new Error(`Timed out waiting for ${name}`));
    }, 5000);
    function listener(data) {
      if (!predicate(data)) return;
      clearTimeout(timeout);
      socket.off(name, listener);
      resolve(data);
    }
    socket.on(name, listener);
  });
}

function makeSocket(token) {
  const socket = connect(url, { auth: { token }, autoConnect: false, transports: ['websocket'],
    reconnection: false, extraHeaders: { Origin: origin } });
  clients.push(socket);
  return socket;
}

async function open(user) {
  const socket = makeSocket(user.token);
  const ready = nextEvent(socket, 'connect');
  socket.connect();
  await ready;
  return socket;
}

function watch(socket, org, incident) {
  return socket.timeout(3000).emitWithAck('workspace:watch', { organizationId: org, incidentId: incident });
}

async function register(name) {
  const response = await api.post('/api/v1/auth/register').set('Origin', origin)
    .send({ name, email: `${name.toLowerCase()}@example.test`, password: 'test password for realtime' }).expect(201);
  return {
    id: response.body.data.user.id,
    token: response.body.data.accessToken,
    cookie: response.headers['set-cookie'][0].split(';')[0],
  };
}

beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: `pulseops_live_test_${Date.now()}` });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  const server = createServer(createApp(config, { events }));
  realtime = attachCollaboration(server, config, events);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${server.address().port}`;
  api = request(url);
  [owner, developer, viewer, outsider] = await Promise.all(['Owner', 'Developer', 'Viewer', 'Outsider'].map(register));
  const primary = await auth('post', '/organizations', owner).send({ name: 'Primary' }).expect(201);
  const other = await auth('post', '/organizations', outsider).send({ name: 'Other' }).expect(201);
  organizationId = primary.body.data.id;
  otherId = other.body.data.id;
  await Membership.create([
    { organizationId, userId: developer.id, role: 'Developer' },
    { organizationId, userId: viewer.id, role: 'Viewer' },
  ]);
  const result = await auth('post', `/organizations/${organizationId}/incidents`, owner)
    .send({ title: 'Realtime incident', description: 'Service is unavailable', severity: 'High', priority: 2 }).expect(201);
  incidentId = result.body.data.id;
}, 150000);

afterAll(async () => {
  for (const client of clients) client.disconnect();
  await realtime?.close();
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('authenticates connections and isolates organization and incident rooms', async () => {
  const invalid = makeSocket('invalid-token');
  const refused = nextEvent(invalid, 'connect_error');
  invalid.connect();
  expect((await refused).data.code).toBe('UNAUTHENTICATED');
  const socket = await open(outsider);
  expect(await watch(socket, organizationId, incidentId)).toEqual({ ok: false, code: 'NOT_FOUND' });
  expect(await watch(socket, otherId, incidentId)).toEqual({ ok: false, code: 'NOT_FOUND' });
  expect(await watch(socket, otherId)).toEqual({ ok: true });
  socket.disconnect();
});

test('publishes committed REST changes, assignment alerts, comments, presence, and typing to authorized rooms', async () => {
  const [lead, worker, reader, outside] = await Promise.all([owner, developer, viewer, outsider].map(open));
  const leadSecondTab = await open(owner);
  expect(await watch(lead, organizationId, incidentId)).toEqual({ ok: true });
  expect(await watch(leadSecondTab, organizationId)).toEqual({ ok: true });
  expect(await watch(reader, organizationId)).toEqual({ ok: true });
  expect(await watch(outside, otherId)).toEqual({ ok: true });
  const present = nextEvent(lead, 'presence:changed', data => data.onlineUserIds.includes(developer.id));
  expect(await watch(worker, organizationId, incidentId)).toEqual({ ok: true });
  expect((await present).onlineUserIds.sort()).toEqual([owner.id, developer.id, viewer.id].sort());

  const escaped = [];
  outside.on('incident:changed', event => escaped.push(event));
  reader.on('comment:created', event => escaped.push(event));
  lead.on('notification:assignment', event => escaped.push(event));
  const changed = nextEvent(reader, 'incident:changed');
  const assignment = nextEvent(worker, 'notification:assignment');
  const result = await auth('patch', incidentPath(), owner)
    .send({ status: 'Investigating', assigneeId: developer.id, expectedRevision: 0 }).expect(200);
  expect(result.body.data.revision).toBe(1);
  expect(await changed).toMatchObject({ kind: 'updated', organizationId, incidentId });
  expect(await assignment).toMatchObject({ incidentId, title: 'Realtime incident' });
  await auth('patch', incidentPath(), viewer).send({ status: 'Resolved' }).expect(403);
  await auth('patch', incidentPath(), developer).send({ title: 'Stale title', expectedRevision: 0 }).expect(409);

  const posted = nextEvent(lead, 'comment:created');
  await auth('post', `${incidentPath()}/comments`, developer).send({ body: 'Investigating production traffic.' }).expect(201);
  expect(await posted).toMatchObject({ organizationId, incidentId, actorId: developer.id });
  expect(await watch(reader, organizationId, incidentId)).toEqual({ ok: true });
  lead.on('typing:changed', event => { if (event.userId === viewer.id) escaped.push(event); });
  reader.emit('typing:set', { active: true });
  const typing = nextEvent(lead, 'typing:changed', event => event.userId === developer.id && event.active);
  worker.emit('typing:set', { active: true });
  expect(await typing).toMatchObject({ organizationId, incidentId, userId: developer.id, active: true });
  const stopped = nextEvent(lead, 'typing:changed', event => event.userId === developer.id && !event.active);
  worker.emit('typing:set', { active: false });
  await stopped;

  const member = await Membership.findOne({ organizationId, userId: developer.id });
  const revoked = nextEvent(worker, 'workspace:revoked');
  await auth('delete', `/organizations/${organizationId}/members/${member.id}`, owner).expect(204);
  expect(await revoked).toMatchObject({ organizationId });
  expect(await watch(worker, organizationId, incidentId)).toEqual({ ok: false, code: 'NOT_FOUND' });
  await auth('post', `${incidentPath()}/comments`, developer).send({ body: 'Forbidden' }).expect(404);
  expect(escaped).toEqual([]);
  const disconnected = nextEvent(leadSecondTab, 'disconnect');
  await api.post('/api/v1/auth/logout').set('Origin', origin).set('Cookie', owner.cookie).expect(204);
  expect(await disconnected).toBe('io server disconnect');
}, 25000);

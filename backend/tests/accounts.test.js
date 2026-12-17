import { beforeAll, afterAll, describe, expect, test } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../app.js';

const origin = 'http://localhost:5173';
const password = 'a long example password';
const messages = [];
let mongo;
let api;
const post = (path) => api.post(`/api/v1${path}`).set('Origin', origin);
const authorized = (method, path, token) => api[method](`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: `pulseops_test_${Date.now()}` });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  api = request(createApp({
    APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'a-test-only-key-at-least-32-characters',
    JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30, NODE_ENV: 'test',
  }, { mail: async message => { messages.push(message); } }));
}, 150000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

async function register(email) {
  const response = await post('/auth/register').send({ email, password, name: 'Test Member' }).expect(201);
  return { token: response.body.data.accessToken, cookie: response.headers['set-cookie'][0].split(';')[0] };
}
const tokenFrom = message => /#token=([a-f0-9]{64})/.exec(message.text)[1];

describe('Phase 2 accounts and tenancy', () => {
  test('registration, login, refresh rotation and replay, profile, and reset', async () => {
    const email = 'account@example.com';
    const account = await register(email);
    await post('/auth/register').send({ name: 'Duplicate', email, password }).expect(409);
    await api.get('/api/v1/me').expect(401);
    await authorized('get', '/me', 'forged').expect(401);
    await post('/auth/login').send({ email, password: 'an incorrect password' }).expect(401);
    await post('/auth/login').send({ email: 'missing@example.com', password }).expect(401);
    await post('/auth/login').send({ email, password }).expect(200);
    await authorized('patch', '/me', account.token).send({ name: 'Updated Name' }).expect(200);
    const rotated = await post('/auth/refresh').set('Cookie', account.cookie).expect(200);
    const nextCookie = rotated.headers['set-cookie'][0].split(';')[0];
    await authorized('get', '/me', rotated.body.data.accessToken).expect(200);
    await post('/auth/refresh').set('Cookie', account.cookie).expect(401);
    await post('/auth/refresh').set('Cookie', nextCookie).expect(401);
    await authorized('get', '/me', rotated.body.data.accessToken).expect(401);
    await api.post('/api/v1/auth/refresh').set('Origin', 'http://other.example').expect(403);
    await post('/auth/forgot-password').send({ email }).expect(202);
    await expect.poll(() => messages.find(message => message.to === email)).toBeTruthy();
    const token = tokenFrom(messages.find(message => message.to === email));
    const newPassword = 'another example password';
    await post('/auth/reset-password').send({ token, password: newPassword }).expect(204);
    await post('/auth/reset-password').send({ token, password: newPassword }).expect(400);
    await authorized('get', '/me', account.token).expect(401);
    const loggedIn = await post('/auth/login').send({ email, password: newPassword }).expect(200);
    const cookie = loggedIn.headers['set-cookie'][0].split(';')[0];
    await post('/auth/logout').set('Cookie', cookie).expect(204);
    await post('/auth/refresh').set('Cookie', cookie).expect(401);
    await authorized('get', '/me', loggedIn.body.data.accessToken).expect(401);
  }, 25000);

  test('logout leaves other signed-in sessions intact and account endpoints prevent caching', async () => {
    const email = 'separate-sessions@example.com';
    const original = await register(email);
    const other = await post('/auth/login').send({ email, password }).expect(200);
    expect(other.headers['set-cookie'][0]).toMatch(/HttpOnly.*SameSite=Strict/i);
    await api.post('/api/v1/auth/forgot-password').set('Origin', 'http://outside.example').send({ email }).expect(403);
    await authorized('get', '/me', original.token).expect('Cache-Control', 'no-store')
      .expect('X-Content-Type-Options', 'nosniff').expect(200);
    await post('/auth/logout').set('Cookie', original.cookie).expect(204);
    await authorized('get', '/me', original.token).expect(401);
    await authorized('get', '/me', other.body.data.accessToken).expect(200);
  }, 25000);

  test('isolates organization resources and enforces invitation and role policy', async () => {
    const owner = await register('owner@example.com');
    const viewer = await register('viewer@example.com');
    const outsider = await register('outsider@example.com');
    const a = await authorized('post', '/organizations', owner.token).send({ name: 'Primary' }).expect(201);
    const b = await authorized('post', '/organizations', outsider.token).send({ name: 'Separate' }).expect(201);
    const primary = `/organizations/${a.body.data.id}`;
    const separate = `/organizations/${b.body.data.id}`;
    await authorized('get', `${primary}/members`, outsider.token).expect(404);
    await authorized('get', separate, owner.token).expect(404);
    await authorized('post', `${primary}/invitations`, owner.token)
      .send({ email: 'viewer@example.com', role: 'Viewer' }).expect(204);
    const token = tokenFrom(messages.find(message => message.to === 'viewer@example.com'));
    await authorized('post', '/invitations/accept', outsider.token).send({ token }).expect(400);
    await authorized('post', '/invitations/accept', viewer.token).send({ token }).expect(200);
    await authorized('post', '/invitations/accept', viewer.token).send({ token }).expect(400);
    await authorized('patch', primary, viewer.token).send({ name: 'Forbidden' }).expect(403);
    const roster = await authorized('get', `${primary}/members`, viewer.token).expect(200);
    const member = roster.body.data.find(row => row.role === 'Viewer');
    const ownerRow = roster.body.data.find(row => row.role === 'Owner');
    await authorized('delete', `${primary}/members/${ownerRow.id}`, owner.token).expect(403);
    await authorized('patch', `${primary}/members/${member.id}`, owner.token).send({ role: 'Admin' }).expect(204);
    await authorized('patch', primary, viewer.token).send({ name: 'Allowed now' }).expect(204);
    await authorized('post', `${primary}/invitations`, viewer.token)
      .send({ email: 'another@example.com', role: 'Admin' }).expect(403);
    await authorized('post', `${primary}/ownership-transfer`, viewer.token).send({ membershipId: ownerRow.id }).expect(403);
    await authorized('post', `${primary}/ownership-transfer`, owner.token).send({ membershipId: member.id }).expect(204);
    const transferred = await authorized('get', primary, viewer.token).expect(200);
    expect(transferred.body.data.role).toBe('Owner');
    await authorized('delete', `${primary}/members/${ownerRow.id}`, viewer.token).expect(204);
    await authorized('get', primary, owner.token).expect(404);
  }, 25000);
});

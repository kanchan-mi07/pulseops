import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app.js';
import { makeGoogleProvider, safeReturnPath } from '../services/google-oauth.js';

const origin = 'http://localhost:5173';
const config = { NODE_ENV: 'test', APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'long-test-secret-for-google-sign-in-only',
  JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30 };
const exchange = vi.fn();
const google = { exchange, authorizationUrl: flow => 'https://accounts.google.com/?state=' + flow.state };
let mongo, api;
const at = '/api/v1/auth/google';
const post = (path, agent = api) => agent.post(at + path).set('Origin', origin);
const cookie = response => response.headers['set-cookie'][0].split(';')[0];
async function start(returnTo, token) {
  const response = token ? await post('/link').set('Authorization', 'Bearer ' + token).expect(200) :
    await post('/start').send({ returnTo }).expect(200);
  return { state: new URL(response.body.data.url).searchParams.get('state'), cookie: cookie(response) };
}
const finish = flow => api.get(at + '/callback').set('Cookie', flow.cookie).query({ state: flow.state, code: 'example-code' });

beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: 'pulseops_google_test_' + Date.now() });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  api = request(createApp(config, { google }));
}, 150000);
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('requires callback state, creates a Google-only session, and preserves a safe return path', async () => {
  await post('/start', request(createApp(config))).send({}).expect(503);
  await finish({ ...await start('/app'), state: 'x'.repeat(43) }).expect(303).expect('Location', origin + '/login?google=invalid');
  expect(exchange).not.toHaveBeenCalled();
  exchange.mockResolvedValue({ subject: 'subject-new', name: 'New Google user', email: 'new-user@gmail.com' });
  const next = await finish(await start('/app/team')).expect(303).expect('Location', origin + '/app/team');
  const refresh = next.headers['set-cookie'].find(value => value.startsWith('pulseops_refresh=')).split(';')[0];
  const valid = await api.post('/api/v1/auth/refresh').set('Origin', origin).set('Cookie', refresh).expect(200);
  expect(valid.body.data.user).toMatchObject({ email: 'new-user@gmail.com', googleConnected: true });
  expect(JSON.stringify(valid.body.data.user)).not.toContain('subject-new');
  await api.post('/api/v1/auth/login').set('Origin', origin)
    .send({ email: 'new-user@gmail.com', password: 'arbitrary long password' }).expect(401);
  expect(safeReturnPath('//outside.example')).toBe('/app');
  expect(safeReturnPath('/invite#token=abc')).toBe('/invite#token=abc');
});

test('requires explicit Google linking for an existing password account', async () => {
  const email = 'existing-user@gmail.com';
  const registered = await api.post('/api/v1/auth/register').set('Origin', origin)
    .send({ email, name: 'Existing member', password: 'long existing account password' }).expect(201);
  const token = registered.body.data.accessToken;
  exchange.mockResolvedValue({ subject: 'subject-link', name: 'Existing member', email });
  await finish(await start('/app')).expect(303).expect('Location', origin + '/login?google=link_required');
  await finish(await start(undefined, token)).expect(303).expect('Location', origin + '/app/profile?google=linked');
  const profile = await api.get('/api/v1/me').set('Authorization', 'Bearer ' + token).expect(200);
  expect(profile.body.data.googleConnected).toBe(true);
  const signedIn = await finish(await start('/app/settings')).expect(303).expect('Location', origin + '/app/settings');
  expect(signedIn.headers['set-cookie'].some(value => value.startsWith('pulseops_refresh='))).toBe(true);
});

test('validates Google signatures, audience, nonce and verified email claims', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const providerConfig = { ...config, GOOGLE_CLIENT_ID: 'example-client', GOOGLE_CLIENT_SECRET: 'example-secret' };
  const flow = { verifier: 'example-verifier', nonce: 'correct-nonce', state: 'example-state' };
  const signed = claims => jwt.sign({ email: 'staff@gmail.com', email_verified: true, nonce: flow.nonce, ...claims }, privateKey, {
    algorithm: 'RS256', issuer: 'https://accounts.google.com', audience: 'example-client',
    subject: 'provider-subject', keyid: 'example-kid', expiresIn: 300,
  });
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ id_token: signed({}) }))
    .mockResolvedValueOnce(Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'example-kid' }] }))
    .mockResolvedValueOnce(Response.json({ id_token: signed({ nonce: 'different' }) }))
    .mockResolvedValueOnce(Response.json({ id_token: signed({ email_verified: false }) }));
  const provider = makeGoogleProvider(providerConfig, fetcher);
  expect(new URL(provider.authorizationUrl(flow)).searchParams.get('code_challenge_method')).toBe('S256');
  await expect(provider.exchange('code', flow)).resolves.toMatchObject({ email: 'staff@gmail.com', subject: 'provider-subject' });
  await expect(provider.exchange('code', flow)).rejects.toMatchObject({ code: 'GOOGLE_IDENTITY' });
  await expect(provider.exchange('code', flow)).rejects.toMatchObject({ code: 'GOOGLE_IDENTITY' });
});

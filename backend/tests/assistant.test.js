import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app.js';
import { Membership } from '../models/accounts.js';
import { makeIncidentAssistant } from '../services/assistant.js';

const origin = 'http://localhost:5173';
const config = { NODE_ENV: 'test', APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'assistant-test-secret-more-than-32-chars',
  JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30 };
const provider = { ...config, AI_PROVIDER: 'gemini', AI_API_KEY: 'example-gemini-key', AI_MODEL: 'gemini-test', AI_TIMEOUT_MS: 1000 };
const assistant = vi.fn(async action => ({ action, text: 'Hypothesis: upstream timeout.' }));
let mongo, api, owner, viewer, outsider, incidentPath;
const auth = (method, path, user, client = api) => client[method]('/api/v1' + path).set('Authorization', 'Bearer ' + user.accessToken);

beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: 'pulseops_ai_test_' + Date.now() });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  api = request(createApp(config, { assistant }));
  [owner, viewer, outsider] = await Promise.all(['Owner', 'Viewer', 'Outsider'].map(async name =>
    (await api.post('/api/v1/auth/register').set('Origin', origin)
      .send({ name, email: name.toLowerCase() + '@example.test', password: 'verified test password' }).expect(201)).body.data));
  const org = (await auth('post', '/organizations', owner).send({ name: 'Incident team' }).expect(201)).body.data;
  await Membership.create({ organizationId: org.id, userId: viewer.user.id, role: 'Viewer' });
  const base = '/organizations/' + org.id + '/incidents';
  const { body } = await auth('post', base, owner).send({
    title: 'Gateway timeout', description: 'Ask alice@example.test about timeout', severity: 'High', priority: 2,
    errorLogs: 'HTTP 504 Authorization: Bearer valid-fake-token',
  }).expect(201);
  incidentPath = base + '/' + body.data.id;
  await auth('post', incidentPath + '/comments', owner).send({ body: 'Mitigated through failover. password="sensitive-test-value"' }).expect(201);
}, 150000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('guards AI requests by role and tenant and sends only redacted action-specific evidence', async () => {
  const path = incidentPath + '/assistant';
  await auth('post', path, outsider).send({ action: 'analyze_logs' }).expect(404);
  await auth('post', path, viewer).send({ action: 'analyze_logs' }).expect(403);
  await auth('post', path, owner).send({ action: 'free_prompt' }).expect(400);
  expect(assistant).not.toHaveBeenCalled();
  await auth('post', path, owner).send({ action: 'analyze_logs' }).expect(200);
  const [action, context] = assistant.mock.calls[0];
  expect(action).toBe('analyze_logs');
  expect(context).toMatchObject({ title: 'Gateway timeout', comments: [], errorLogs: expect.stringContaining('HTTP 504') });
  expect(JSON.stringify(context)).not.toMatch(/valid-fake-token|alice@example/);
  await auth('post', path, owner).send({ action: 'summarize_discussion' }).expect(200);
  const discussion = assistant.mock.calls[1][1];
  expect(discussion).not.toHaveProperty('errorLogs');
  expect(discussion.comments[0].body).toContain('Mitigated through failover.');
  expect(discussion.comments[0].body).not.toContain('sensitive-test-value');
  const disabled = request(createApp(config));
  await auth('post', path, owner, disabled).send({ action: 'prevention' }).expect(503);
  const response = await auth('get', incidentPath, owner, disabled).expect(200);
  expect(response.body.data.assistantAvailable).toBe(false);
});

test('Gemini uses a server-side key and handles response failures without exposing credentials', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
    candidates: [{ content: { parts: [{ thought: true, text: 'internal thought' }, { text: 'Check upstream health.' }] } }],
  }))).mockResolvedValueOnce(new Response('', { status: 429 }))
    .mockResolvedValueOnce(new Response(provider.AI_API_KEY, { status: 403 }))
    .mockRejectedValueOnce(new Error(provider.AI_API_KEY))
    .mockResolvedValueOnce(new Response('{}'));
  const generate = makeIncidentAssistant({ ...provider, AI_MODEL: 'gemini-4-hydrogen' }, fetcher);
  await expect(generate('prevention', {})).resolves.toEqual({ action: 'prevention', text: 'Check upstream health.' });
  expect(fetcher.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent');
  expect(JSON.parse(fetcher.mock.calls[0][1].body).generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
  expect(fetcher.mock.calls[0][1].headers['x-goog-api-key']).toBe(provider.AI_API_KEY);
  expect(fetcher.mock.calls[0][1].body).not.toContain(provider.AI_API_KEY);
  await expect(generate('prevention', {})).rejects.toMatchObject({ status: 429, code: 'AI_RATE_LIMITED' });
  await expect(generate('prevention', {})).rejects.toMatchObject({ status: 503, code: 'AI_CONFIGURATION' });
  await expect(generate('prevention', {})).rejects.toMatchObject({ status: 502, code: 'AI_PROVIDER_ERROR' });
  await expect(generate('prevention', {})).rejects.toMatchObject({ status: 422, code: 'AI_EMPTY_RESULT' });
  const timeout = makeIncidentAssistant({ ...provider, AI_TIMEOUT_MS: 5 }, (_url, { signal }) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  await expect(timeout('prevention', {})).rejects.toMatchObject({ status: 504, code: 'AI_TIMEOUT' });
});

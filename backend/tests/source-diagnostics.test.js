import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { createApp } from '../app.js';
import { Membership } from '../models/accounts.js';
import { inspectSource, proposeSourceFix, stackLocations } from '../services/source-diagnostics.js';

const origin = 'http://localhost:5173';
const trace = 'SyntaxError: Unexpected token\n    at handler (D:\\demo\\src\\index.js:1:15)\nfn@http://localhost:5173/src/worker.ts?t=123:4:8';
const invalid = { filename: 'index.js', source: 'const count = ;\nconsole.log(count);' };
const patch = { summary: 'Provide an initializer.', search: 'const count = ;', replacement: 'const count = 0;' };
test('locates browser and Windows frames and checks JS, JSX and TS without executing source', () => {
  expect(stackLocations(trace)).toEqual([
    { file: 'D:/demo/src/index.js', line: 1, column: 15 },
    { file: '/src/worker.ts', line: 4, column: 8 },
  ]);
  expect(inspectSource(invalid, trace)).toMatchObject({
    syntaxError: { line: 1, column: 15 }, frames: [{ file: 'D:/demo/src/index.js', line: 1, column: 15 }],
  });
  for (const input of [
    { filename: 'index.js', source: 'throw new Error("must never execute");' },
    { filename: 'index.jsx', source: 'export default () => <h1>Hi</h1>;' },
    { filename: 'index.ts', source: 'const total: number = 1;' },
  ]) expect(inspectSource(input, '').syntaxError).toBeNull();
});
test('only accepts a unique exact edit that produces parsable source', async () => {
  const answer = suggestion => async () => ({ text: JSON.stringify(suggestion) });
  const incident = { title: 'Test', errorLogs: trace };
  expect(await proposeSourceFix(answer(patch), invalid, incident)).toEqual({
    summary: patch.summary, patch: { search: patch.search, replacement: patch.replacement, start: 0 },
  });
  for (const suggestion of [
    { ...patch, search: 'not in source' },
    { ...patch, replacement: 'const count = (' },
    { ...patch, replacement: 'const count = "[redacted]";' },
  ]) expect((await proposeSourceFix(answer(suggestion), invalid, incident)).patch).toBeNull();
  expect((await proposeSourceFix(answer(patch), { ...invalid, source: invalid.source + '\n' + patch.search }, incident)).patch).toBeNull();
});

let api, mongo, owner, viewer, outsider, incidentPath;
const assistant = vi.fn(async () => ({ text: JSON.stringify(patch) }));
async function register(name) {
  return (await api.post('/api/v1/auth/register').set('Origin', origin).send({
    name, email: name + '@example.test', password: 'source-diagnostic test password',
  }).expect(201)).body.data;
}
const apiCall = (method, path, user) => api[method]('/api/v1' + path).set('Authorization', 'Bearer ' + user.accessToken);

beforeAll(async () => {
  if (!process.env.PULSEOPS_TEST_MONGO_URI) mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(process.env.PULSEOPS_TEST_MONGO_URI || mongo.getUri(), { dbName: 'pulseops_source_test_' + Date.now() });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  api = request(createApp({ NODE_ENV: 'test', APP_ORIGIN: origin, JWT_ACCESS_SECRET: 'source-diagnostics-test-secret-long-enough',
    JWT_ACCESS_TTL_SECONDS: 900, REFRESH_TTL_DAYS: 30 }, { assistant }));
  [owner, viewer, outsider] = await Promise.all(['owner', 'viewer', 'outsider'].map(register));
  const org = (await apiCall('post', '/organizations', owner).send({ name: 'Debug workspace' }).expect(201)).body.data;
  await Membership.create({ organizationId: org.id, userId: viewer.user.id, role: 'Viewer' });
  const base = '/organizations/' + org.id + '/incidents';
  const created = await apiCall('post', base, owner).send({
    title: 'Startup failure', description: 'Failed to start', severity: 'High', priority: 2, errorLogs: trace,
  }).expect(201);
  incidentPath = base + '/' + created.body.data.id;
}, 150000);
afterAll(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  await mongo?.stop();
});

test('scopes source checks and AI fixes to authorized responders and sends only redacted evidence', async () => {
  await apiCall('post', incidentPath + '/source/check', viewer).send(invalid).expect(403);
  await apiCall('post', incidentPath + '/source/fix', outsider).send(invalid).expect(404);
  expect(assistant).not.toHaveBeenCalled();
  const incident = await apiCall('get', incidentPath, owner).expect(200);
  expect(incident.body.data.stackLocations[0]).toMatchObject({ file: 'D:/demo/src/index.js', line: 1, column: 15 });
  await apiCall('post', incidentPath + '/source/check', owner).send({ ...invalid, filename: '../.env' }).expect(400);
  const checked = await apiCall('post', incidentPath + '/source/check', owner).send(invalid).expect(200);
  expect(checked.body.data.syntaxError.line).toBe(1);
  const fixed = await apiCall('post', incidentPath + '/source/fix', owner)
    .send({ ...invalid, source: invalid.source + '\n// password=fake-secret-value' }).expect(200);
  expect(fixed.body.data.patch.replacement).toBe(patch.replacement);
  expect(assistant.mock.calls[0][0]).toBe('propose_source_fix');
  expect(assistant.mock.calls[0][1].source).not.toContain('fake-secret-value');
});

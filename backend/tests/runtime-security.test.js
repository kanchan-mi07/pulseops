import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { readConfig } from '../config/env.js';

const dev = {
  MONGODB_URI: 'mongodb://127.0.0.1/test',
  JWT_ACCESS_SECRET: 'a-test-only-key-with-thirty-two-characters',
  APP_ORIGIN: 'http://localhost:5174',
};

test('development uses loopback and production requires a canonical HTTPS origin', () => {
  expect(readConfig(dev).HOST).toBe('127.0.0.1');
  expect(() => readConfig({ ...dev, NODE_ENV: 'production' })).toThrow();
  expect(() => readConfig({ ...dev, APP_ORIGIN: 'https://pulseops.example/app' })).toThrow();
  expect(readConfig({ ...dev, NODE_ENV: 'production', APP_ORIGIN: 'https://pulseops.example' }).HOST).toBe('0.0.0.0');
});

test('startup reports invalid setting names without printing secret values', () => {
  const marker = 'do-not-log-test-secret';
  const startup = spawnSync(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, ...dev, NODE_ENV: 'production', JWT_ACCESS_SECRET: marker },
    encoding: 'utf8', timeout: 10000,
  });
  expect(startup.status).toBe(1);
  expect(startup.stderr).toContain('JWT_ACCESS_SECRET');
  expect(startup.stderr).toContain('APP_ORIGIN');
  expect(startup.stderr + startup.stdout).not.toContain(marker);
}, 15000);

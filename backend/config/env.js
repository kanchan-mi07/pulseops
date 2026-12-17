import { z } from 'zod';

export function readConfig(env = process.env) {
  const config = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    HOST: z.string().regex(/^[a-zA-Z0-9.:-]+$/).optional(),
    MONGODB_URI: z.string().min(1),
    APP_ORIGIN: z.url({ protocol: /^https?$/ }).refine(value => new URL(value).origin === value, 'Use an origin without a path or trailing slash.').default('http://localhost:5173'),
    JWT_ACCESS_SECRET: z.string().min(32),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().max(3600).default(900),
    REFRESH_TTL_DAYS: z.coerce.number().int().positive().max(90).default(30),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(1025),
    SMTP_SECURE: z.enum(['true', 'false']).default('false'),
    SMTP_REQUIRE_TLS: z.enum(['true', 'false']).optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    MAIL_FROM: z.string().min(1).default('PulseOps <pulseops@localhost>'),
    CLOUDINARY_CLOUD_NAME: z.string().optional(),
    CLOUDINARY_API_KEY: z.string().optional(),
    CLOUDINARY_API_SECRET: z.string().optional(),
    REDIS_URL: z.url().refine(value => ['redis:', 'rediss:'].includes(new URL(value).protocol)).optional(),
    REDIS_PREFIX: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/).default('pulseops'),
    ESCALATION_MINUTES: z.coerce.number().int().min(1).max(10080).default(60),
    AI_PROVIDER: z.enum(['gemini']).default('gemini'),
    AI_API_KEY: z.string().trim().optional(),
    AI_MODEL: z.preprocess(value => value === '' ? undefined : value, z.string().regex(/^gemini-[a-zA-Z0-9._-]+$/).optional()),
    AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(30000),
    GOOGLE_CLIENT_ID: z.string().trim().optional(),
    GOOGLE_CLIENT_SECRET: z.string().trim().optional(),
  }).refine(value => value.NODE_ENV !== 'production' || value.APP_ORIGIN.startsWith('https://'), {
    path: ['APP_ORIGIN'], message: 'Production requires an HTTPS application origin.',
  }).parse(env);
  return { ...config, HOST: config.HOST ?? (config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1') };
}

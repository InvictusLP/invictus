import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.ts';

const base = {
  INVICTUS_ENV: 'local',
  SERVICE_TOKEN: 'x'.repeat(32),
  DATABASE_URL: 'postgres://localhost/db',
  REDIS_URL: 'redis://localhost:6390',
};

describe('WEB_ORIGIN', () => {
  it('keeps only the origin of an http(s) URL', () => {
    expect(loadEnv({ ...base, WEB_ORIGIN: 'https://app.example.com/path?x=1' }).WEB_ORIGIN).toBe(
      'https://app.example.com',
    );
  });

  it('rejects other schemes', () => {
    expect(() => loadEnv({ ...base, WEB_ORIGIN: 'ftp://app.example.com' })).toThrow();
  });
});

describe('SENTRY_DSN', () => {
  const required = { ...base, WEB_ORIGIN: 'https://app.example.com' };

  it('is optional, and an empty value counts as unset', () => {
    expect(loadEnv(required).SENTRY_DSN).toBeUndefined();
    expect(loadEnv({ ...required, SENTRY_DSN: '' }).SENTRY_DSN).toBeUndefined();
  });

  it('keeps an https DSN and rejects other schemes', () => {
    const dsn = 'https://public@o1.ingest.example.invalid/1';
    expect(loadEnv({ ...required, SENTRY_DSN: dsn }).SENTRY_DSN).toBe(dsn);
    expect(() => loadEnv({ ...required, SENTRY_DSN: 'http://public@example.invalid/1' })).toThrow();
  });
});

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

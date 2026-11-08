import { EnvError } from '@invictus/config';
import { describe, expect, it } from 'vitest';
import { loadEnv } from './env.ts';

const base = {
  INVICTUS_ENV: 'local',
  WORKER_ROLES: 'refresh, anti-entropy,refresh',
  DATABASE_URL: 'postgres://worker@127.0.0.1:5442/invictus',
  QUEUE_REDIS_URL: 'redis://127.0.0.1:6389',
  CACHE_REDIS_URL: 'redis://127.0.0.1:6390',
};

describe('loadEnv', () => {
  it('accepts an empty optional Codex key and preserves a configured key', () => {
    expect(loadEnv({ ...base, WORKER_ROLES: 'candle-repair', CODEX_API_KEY: '' }).CODEX_API_KEY).toBeUndefined();
    expect(loadEnv({ ...base, CODEX_API_KEY: 'synthetic-test-key' }).CODEX_API_KEY).toBe('synthetic-test-key');
  });

  it('reads the roles as a set of job kinds', () => {
    expect(loadEnv(base).WORKER_ROLES).toEqual(['refresh', 'anti-entropy']);
  });

  it.each(['', 'refresh,nope', ' , '])('refuses the roles %j', (WORKER_ROLES) => {
    expect(() => loadEnv({ ...base, WORKER_ROLES })).toThrow(EnvError);
  });

  it('names a bad URL without printing it', () => {
    const attempt = () => loadEnv({ ...base, DATABASE_URL: 'mysql://user:secret@host/db' });
    expect(attempt).toThrow(expect.objectContaining({ variables: ['DATABASE_URL'] }));
    expect(attempt).not.toThrow(/secret/);
  });
});

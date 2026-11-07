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

describe('API_TRUST_PROXY', () => {
  const web = { ...base, WEB_ORIGIN: 'https://app.example.com' };

  it('is unset or empty when no proxy is trusted', () => {
    expect(loadEnv(web).API_TRUST_PROXY).toBeUndefined();
    expect(loadEnv({ ...web, API_TRUST_PROXY: '' }).API_TRUST_PROXY).toBeUndefined();
  });

  it('takes exact addresses', () => {
    expect(loadEnv({ ...web, API_TRUST_PROXY: '172.20.0.5, fd00::5' }).API_TRUST_PROXY).toBe('172.20.0.5, fd00::5');
  });

  it.each(['true', '*', '0.0.0.0/0', '172.20.0.0/16', 'proxy.internal', 'loopback', '172.20.0.5,'])(
    'refuses %s, which trusts more than one address',
    (value) => {
      expect(() => loadEnv({ ...web, API_TRUST_PROXY: value })).toThrow();
    },
  );
});

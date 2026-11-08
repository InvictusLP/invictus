import Fastify from 'fastify';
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

  it.each([
    'https://public@example.invalid',
    'https://public@example.invalid/',
    'https://public@example.invalid/project',
    'https://public@example.invalid/123abc',
    'https://public@example.invalid/123/',
    'https://public@example.invalid/?projectId=123',
    'https://example.invalid/123',
    'http://public@example.invalid/123',
    'invalid-secret-dsn',
  ])('rejects malformed DSNs without exposing their value (%#)', (dsn) => {
    try {
      loadEnv({ ...required, SENTRY_DSN: dsn });
      expect.fail('Expected invalid DSN to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).toBe('EnvError: Environment missing or invalid: SENTRY_DSN');
      expect(JSON.stringify(error)).not.toContain(dsn);
    }
  });

  it.each(['https://public@o1.ingest.example.invalid/1', 'https://public@example.invalid/sentry/12345678901234567890'])(
    'keeps an https DSN with a project ID (%#)',
    (dsn) => {
      expect(loadEnv({ ...required, SENTRY_DSN: dsn }).SENTRY_DSN).toBe(dsn);
      expect(() => loadEnv({ ...required, SENTRY_DSN: 'http://public@example.invalid/1' })).toThrow();
    },
  );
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

  it.each(['fe80::1%eth0', 'fe80::1%1', 'fe80::1%ETH0', '::ffff:192.0.2.1%eth0'])(
    'accepts the scoped address %s trusted by Fastify',
    async (address) => {
      const value = `172.20.0.5, ${address}`;
      const env = loadEnv({ ...web, API_TRUST_PROXY: value });
      expect(env.API_TRUST_PROXY).toBe(value);
      const app = Fastify({ trustProxy: env.API_TRUST_PROXY ?? false });
      app.get('/', (request) => ({ ip: request.ip }));
      try {
        const response = await app.inject({
          url: '/',
          remoteAddress: address,
          headers: { 'x-forwarded-for': '192.0.2.10' },
        });
        expect(response.json()).toEqual({ ip: '192.0.2.10' });
      } finally {
        await app.close();
      }
    },
  );

  it.each([
    'fe80::1%eth0/64',
    'fe80::/64',
    'fe80::1%',
    'fe80::1%eth0%eth1',
    'fe80::1%eth-0',
    'fe80::1%eth_0',
    '172.20.0.5%eth0',
    'fe80:::1%eth0',
    'proxy.internal%eth0',
    '172.20.0.5, fe80::1%eth0/64',
  ])('rejects invalid scoped addresses and ranges: %s', (value) => {
    expect(() => loadEnv({ ...web, API_TRUST_PROXY: value })).toThrow();
  });

  it.each(['true', '*', '0.0.0.0/0', '172.20.0.0/16', 'proxy.internal', 'loopback', '172.20.0.5,'])(
    'refuses %s, which trusts more than one address',
    (value) => {
      expect(() => loadEnv({ ...web, API_TRUST_PROXY: value })).toThrow();
    },
  );
});

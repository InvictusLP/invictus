import { afterEach, describe, expect, it } from 'vitest';
import { fakeServices, serverBase, silentLog, webOrigin } from '../../tests/fakes/services.ts';
import { buildServer } from '../server.ts';
import { defaultSettings } from '../settings.ts';
import { directiveOf } from './csp-report.ts';

const lines: Record<string, unknown>[] = [];
const log = Object.assign(Object.create(silentLog), {
  warn: (fields: Record<string, unknown>, message: string) => void lines.push({ ...fields, message }),
});
const open = (kind: 'public' | 'internal' = 'public') =>
  buildServer({ kind, services: fakeServices(), log, lifecycle: { draining: false }, ...serverBase });
afterEach(() => {
  lines.length = 0;
});

const legacy = {
  'csp-report': {
    'document-uri': 'https://app.invictus.test/pools/ethereum/0xabc?session=secret-token#frag',
    'violated-directive': 'script-src-elem',
    'effective-directive': 'script-src-elem',
    'blocked-uri': 'https://evil.test/x.js?token=secret-token',
  },
};

describe('the CSP report endpoint', () => {
  it('stores a legacy report as a security event with the blocked origin and page path only', async () => {
    const app = await open();
    const res = await app.inject({
      method: 'POST',
      url: '/csp-report',
      headers: { 'content-type': 'application/csp-report' },
      payload: JSON.stringify(legacy),
    });
    expect(res.statusCode).toBe(204);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      message: 'security.csp_violation',
      directive: 'script-src',
      blockedOrigin: 'https://evil.test',
      documentPath: '/pools/ethereum/0xabc',
    });
    expect(JSON.stringify(lines)).not.toContain('secret-token');
  });

  it('reads the Reporting API format and ignores other report types', async () => {
    const app = await open();
    const res = await app.inject({
      method: 'POST',
      url: '/csp-report',
      headers: { 'content-type': 'application/reports+json' },
      payload: JSON.stringify([
        {
          type: 'csp-violation',
          body: { documentURL: 'https://app.invictus.test/', effectiveDirective: 'connect-src', blockedURL: 'inline' },
        },
        { type: 'deprecation', body: { documentURL: 'https://app.invictus.test/' } },
      ]),
    });
    expect(res.statusCode).toBe(204);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ directive: 'connect-src', blockedOrigin: 'inline', documentPath: '/' });
  });

  it('answers 204 to a body it cannot read, writes nothing, and refuses one over the limit', async () => {
    const app = await open();
    const post = (payload: string) =>
      app.inject({
        method: 'POST',
        url: '/csp-report',
        headers: { 'content-type': 'application/csp-report' },
        payload,
      });
    expect((await post('{"csp-report":')).statusCode).toBe(204);
    expect((await post('{"other":1}')).statusCode).toBe(204);
    expect(lines).toHaveLength(0);
    expect((await post(JSON.stringify({ pad: 'x'.repeat(defaultSettings['api.csp'].maxBytes) }))).statusCode).toBe(413);
  });

  it('refuses another content type, and drops reports past the per-minute limit unread', async () => {
    const app = await open();
    const send = (type: string) =>
      app.inject({
        method: 'POST',
        url: '/csp-report',
        headers: { 'content-type': type },
        payload: JSON.stringify(legacy),
      });
    expect((await send('text/plain')).statusCode).toBe(415);
    for (let i = 0; i < defaultSettings['api.csp'].maxPerMinute + 5; i++) await send('application/csp-report');
    expect(lines).toHaveLength(defaultSettings['api.csp'].maxPerMinute);
  });

  it('is not on the internal listener', async () => {
    const app = await open('internal');
    const res = await app.inject({
      method: 'POST',
      url: '/csp-report',
      headers: { 'content-type': 'application/csp-report' },
      payload: '{}',
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('the CSP report endpoint across origins (answered by the CORS plugin)', () => {
  it('answers the preflight of the web origin, and only that one, and marks a report from it', async () => {
    const app = await open();
    const ok = await app.inject({
      method: 'OPTIONS',
      url: '/csp-report',
      headers: { origin: webOrigin, 'access-control-request-method': 'POST' },
    });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(webOrigin);
    expect(ok.headers['access-control-allow-headers']).toBe('content-type, idempotency-key');
    const other = await app.inject({ method: 'OPTIONS', url: '/csp-report', headers: { origin: 'https://evil.test' } });
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    const report = await app.inject({
      method: 'POST',
      url: '/csp-report',
      headers: { 'content-type': 'application/reports+json', origin: webOrigin },
      payload: '[]',
    });
    expect(report.headers['access-control-allow-origin']).toBe(webOrigin);
  });
});

describe('directiveOf', () => {
  it('folds a fallback suffix into its directive and anything unknown into other', () => {
    expect(directiveOf('script-src-attr')).toBe('script-src');
    expect(directiveOf('style-src')).toBe('style-src');
    expect(directiveOf('sandbox')).toBe('other');
    expect(directiveOf(undefined)).toBe('other');
  });
});

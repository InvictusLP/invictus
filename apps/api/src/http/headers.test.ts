import { describe, expect, it } from 'vitest';
import { bareServer, serve } from '../../tests/fakes/hooks.ts';
import { registerHeaders } from './headers.ts';

const headersOf = async (kind: 'public' | 'internal') => {
  const app = bareServer();
  registerHeaders(app, kind);
  serve(app, 'getNetworkStatus', async () => ({ chains: [], asOf: 1 }));
  await app.ready();
  const { headers } = await app.inject('/v1/network');
  const pick = [
    'x-content-type-options',
    'cross-origin-resource-policy',
    'referrer-policy',
    'strict-transport-security',
  ];
  return Object.fromEntries(pick.map((name) => [name, headers[name]]));
};

describe('security headers', () => {
  it('public listener', async () => {
    expect(await headersOf('public')).toEqual({
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-site',
      'referrer-policy': 'no-referrer',
      'strict-transport-security': 'max-age=31536000; includeSubDomains',
    });
  });

  it('internal listener has no HSTS', async () => {
    expect((await headersOf('internal'))['strict-transport-security']).toBeUndefined();
  });
});

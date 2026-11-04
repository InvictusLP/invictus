import { currentContext } from '@invictus/observability';
import { describe, expect, it } from 'vitest';
import { bareServer, serve } from '../../tests/fakes/hooks.ts';
import { requestId } from './context.ts';

const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';

describe('request id', () => {
  it('is the trace id of a valid traceparent', () => {
    expect(requestId({ traceparent: `00-${traceId}-00f067aa0ba902b7-01` })).toBe(traceId);
  });

  it('is a new 32-hex id for a missing or invalid traceparent, never one the caller chose', () => {
    expect(requestId({})).toMatch(/^[0-9a-f]{32}$/);
    expect(requestId({ traceparent: 'garbage', 'x-request-id': 'mine' })).toMatch(/^[0-9a-f]{32}$/);
  });

  it('names the request and joins the log context of the handler', async () => {
    const app = bareServer();
    let seen: unknown;
    serve(app, 'getNetworkStatus', async () => {
      seen = currentContext();
      return {};
    });
    const res = await app.inject({
      url: '/v1/network',
      headers: { traceparent: `00-${traceId}-00f067aa0ba902b7-01` },
    });
    expect(res.statusCode).toBe(200);
    expect(seen).toMatchObject({ op: 'getNetworkStatus' });
  });
});

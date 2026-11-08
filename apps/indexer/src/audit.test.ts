import { type ChainSpec, type EndpointConfig, evmChains, type Fetch } from '@invictus/chains';
import { describe, expect, it, vi } from 'vitest';
import { independentTransport } from './audit.ts';

const spec = evmChains[0] as ChainSpec;
const endpoints: EndpointConfig[] = [
  { id: 'live', tier: 'primary', url: 'https://live.example/key' },
  { id: 'fallback', tier: 'secondary', url: 'https://fallback.example/key' },
];
const options = {
  spec,
  endpoints,
  clock: { now: () => 0 },
  log: { warn: () => undefined },
  fetch: vi.fn<Fetch>(async () => new Response(JSON.stringify({ result: '0x10' }))),
};

describe('independent audit transport', () => {
  it('requires an explicitly configured audit endpoint', () => {
    expect(() => independentTransport({ ...options, url: undefined })).toThrow('independent audit RPC is required');
  });

  it.each(['https://live.example/other-key', 'http://FALLBACK.example.:8545/other'])(
    'rejects overlap with any live fallback: %s',
    (url) => {
      expect(() => independentTransport({ ...options, url })).toThrow('separate operator');
    },
  );

  it('uses only the audit endpoint, including after failure', async () => {
    const fetch = vi.fn<Fetch>(async () => new Response(JSON.stringify({ result: '0x10' })));
    const url = 'https://audit.example/key';
    const transport = independentTransport({ ...options, url, fetch });
    const request = { channel: 'backfill', methodClass: 'logs', method: 'eth_getLogs', params: [] } as const;
    expect(await transport.call(request)).toBe('0x10');
    fetch.mockImplementation(async () => new Response('', { status: 503 }));
    await expect(transport.call(request)).rejects.toThrow('no endpoint could serve');
    expect(fetch.mock.calls.map(([target]) => target)).toEqual([url, url]);
  });
});

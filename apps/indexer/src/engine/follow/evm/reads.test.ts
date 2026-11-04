import { type CallRequest, createHeaderRing, type Transport } from '@invictus/chains';
import { describe, expect, it } from 'vitest';
import { chainReads } from './reads.ts';

const hash = `0x${'1'.repeat(64)}`;
const header = (number: string) => ({
  number,
  hash,
  parentHash: hash,
  logsBloom: `0x${'0'.repeat(512)}`,
  timestamp: '0x5',
});

function scripted(answer: (request: CallRequest) => unknown) {
  const requests: CallRequest[] = [];
  const transport = {
    call: async (request: CallRequest) => {
      requests.push(request);
      const result = answer(request);
      request.validate?.(result);
      return result;
    },
  } as unknown as Transport;
  return { transport, requests };
}

describe('chainReads', () => {
  it('reads the head and a header on the live channel and keeps both in the ring', async () => {
    const ring = createHeaderRing();
    const { transport, requests } = scripted((r) => (r.params[0] === 'latest' ? header('0x2a') : header('0x29')));
    const reads = chainReads(transport, ring);
    expect((await reads.head()).number).toBe(42);
    expect((await reads.header(41)).number).toBe(41);
    expect(requests.map((r) => r.channel)).toEqual(['live', 'live']);
    expect(ring.get(41)?.timestamp).toBe(5);
  });

  it('reads logs through the validating getLogs', async () => {
    const ring = createHeaderRing();
    const { transport, requests } = scripted(() => []);
    expect(
      await chainReads(transport, ring).logs({ fromBlock: 1, toBlock: 2, topics: [`0x${'a'.repeat(64)}`] }),
    ).toEqual([]);
    expect(requests[0]?.method).toBe('eth_getLogs');
  });
});

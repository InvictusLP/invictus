import { evmChains, type Transport } from '@invictus/chains';
import { expect, it, vi } from 'vitest';
import { auditReads } from './audit-reads.ts';

it('refreshes audit headers when a range is retried after the chain changes', async () => {
  const spec = evmChains[0];
  if (spec === undefined) throw new Error('no EVM chain');
  let fork = '1';
  const call = vi.fn<Transport['call']>(async (request) => {
    expect(request.channel).toBe('backfill');
    if (request.method === 'eth_getLogs') return [];
    return {
      number: '0xa',
      hash: `0x${fork.repeat(64)}`,
      parentHash: `0x${'0'.repeat(64)}`,
      logsBloom: `0x${'0'.repeat(512)}`,
      timestamp: '0x64',
    };
  });
  const reads = auditReads({ spec, call, stats: () => ({}) }, [], () => ({ span: 1, headerConcurrency: 1 }));
  await reads.logs(10, 10);
  fork = '2';
  await reads.logs(10, 10);
  expect(call.mock.calls.filter(([request]) => request.method === 'eth_getBlockByNumber')).toHaveLength(2);
});

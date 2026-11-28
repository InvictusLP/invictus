import type { WorkerRole } from '../../src/env.ts';
import type { Payload } from '../../src/queues.ts';

const pool = {
  chain: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  deployment: 'mainnet',
  poolKey: { kind: 'address', value: '0x88e6a0c2ddd26feeb64f039a2c41296fcb3f5640' },
} as const;
const block = { number: 10, hash: '0xabc' };

/** One valid payload per job kind. */
export const samples: { [K in WorkerRole]: Payload<K> } = {
  refresh: { chain: 'eip155:8453', tick: 1 },
  'provider-refresh': { provider: 'mobula', tick: 1 },
  'token-metadata': { chain: 'eip155:8453', tick: 1 },
  'pool-fee': { chain: 'eip155:8453', tick: 1 },
  enrich: { event: { type: 'token.discovered', v: 1, chain: 'eip155:8453', token: '0xa', block } },
  'pool-history': { pool },
  'candle-repair': { pool, from: 1_793_836_800, to: 1_793_923_200 },
  'wallet-backfill': { wallet: 'evm:0xabc' },
  'operation-status': { operation: 'op_0123456789' },
  'anti-entropy': { level: 'warm', tick: 1 },
  'attention-trim': { chain: 'eip155:8453', tick: 1 },
  discover: { chain: 'eip155:8453', tick: 1 },
  'warm-up': { tick: 1 },
  'position-valuation': { tick: 1 },
  'alert-range': { tick: 1 },
  'alert-account': { tick: 1 },
  'alert-digest': { tick: 1 },
  fx: { hour: 100 },
  sanctions: { day: 20 },
  'idempotency-purge': { day: 20 },
  'outbox-dispatch': {},
};

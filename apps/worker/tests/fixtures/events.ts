import type { OutboxEvent } from '@invictus/contracts/internal';
import { samples } from './payloads.ts';

const block = { number: 10, hash: '0xabc' };

/** An outbox event of each type, numbered so that two differ. */
export const events = {
  pool: (n: number): OutboxEvent => ({
    type: 'pool.discovered',
    v: 1,
    chain: 'eip155:8453',
    pool: {
      ...samples['pool-history'].pool,
      poolKey: { kind: 'address', value: `0x${n.toString(16).padStart(40, '0')}` },
    },
    block,
    tokens: ['0xa', '0xb'],
  }),
  token: (n: number): OutboxEvent => ({
    type: 'token.discovered',
    v: 1,
    chain: 'eip155:8453',
    token: `0x${n}`,
    block,
  }),
  wallet: (n: number): OutboxEvent => ({ type: 'wallet.added', v: 1, wallet: `evm:0x${n}` }),
};

export const row = (event: unknown) => ({ topic: 'event', key: 'k', payload: event as never });

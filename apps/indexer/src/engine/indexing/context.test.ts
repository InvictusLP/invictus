import { createChainId } from '@invictus/core';
import { describe, expect, it } from 'vitest';
import type { PoolInfo } from '../define.ts';
import { createBatchContext } from './context.ts';
import type { IndexedEvent } from './decode.ts';

const chain = createChainId('eip155:4663');
const POOL = '0x00000000000000000000000000000000000000a1';
const info: PoolInfo = {
  token0: { kind: 'address', value: '0x1' },
  token1: { kind: 'address', value: '0x2' },
  feePpb: 3_000_000n,
  tickSpacing: 60,
};
const event = { block: 5, revision: 1n, timeMs: 0 } as IndexedEvent;
const held = { sqrtPrice: 9n, tick: 3, liquidity: 4n, feePpb: null, extra: {} };

describe('registering a pool in a batch', () => {
  it('starts the pool empty even when a draft was held for it', () => {
    const batch = createBatchContext(chain, new Map([[POOL, held]]));
    batch.enter(event, POOL);
    expect(batch.context.pools.add(POOL, info)).toEqual({
      sqrtPrice: null,
      tick: null,
      liquidity: null,
      feePpb: 3_000_000n,
      extra: {},
    });
    expect(batch.output().registered).toEqual([{ pool: POOL, info, event }]);
  });

  it('refuses a second creation of the same pool in one batch', () => {
    const batch = createBatchContext(chain, new Map());
    batch.enter(event, POOL);
    batch.context.pools.add(POOL, info);
    expect(() => batch.context.pools.add(POOL, info)).toThrow('registered twice');
  });
});

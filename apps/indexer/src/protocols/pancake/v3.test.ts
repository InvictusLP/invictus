import { createChainId } from '@invictus/core';
import { pancake } from '@invictus/protocols';
import { pancakeLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { emptyDraft } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { v3Variant } from './v3.ts';

const POOL = '0x00000000000000000000000000000000000000a1';

describe('pancake v3 handlers', () => {
  it.each(pancakeLogs.filter((recorded) => recorded.event === 'Swap'))(
    'store the swap recorded on $chain as the pool changed',
    (recorded) => {
      const decoded = pancake.v3.decode.pool(recorded.log);
      if (!decoded.ok) throw new Error('the recorded Swap does not decode');
      const batch = createBatchContext(
        createChainId(recorded.chain as 'eip155:1'),
        new Map([[POOL, { ...emptyDraft(), sqrtPrice: 1n, tick: 0, liquidity: 1n, feePpb: 2_500_000n }]]),
      );
      const event: IndexedEvent = {
        key: 'Pool:Swap',
        pair: 'pancake/v3',
        source: 'Pool',
        emitter: POOL,
        args: decoded.args,
        block: recorded.log.blockNumber,
        logIndex: recorded.log.logIndex,
        blockHash: 'hash',
        txHash: recorded.log.transactionHash,
        txIndex: 0,
        revision: 1n,
        timeMs: 1000,
      };
      dispatch([event], (entry) => ({ pool: POOL, handler: v3Variant.handlers[entry.key] }), batch);
      const [swap] = batch.output().swaps;
      expect({
        amount0: String(swap?.amount0),
        amount1: String(swap?.amount1),
        sqrtPrice: String(swap?.sqrtPrice),
        tick: swap?.tick,
        liquidity: String(swap?.liquidity),
      }).toEqual({
        amount0: recorded.args.amount0,
        amount1: recorded.args.amount1,
        sqrtPrice: recorded.args.sqrtPriceX96,
        tick: recorded.args.tick,
        liquidity: recorded.args.liquidity,
      });
    },
  );

  it('runs on the factory of each chain that has one, and only the factory', () => {
    expect(v3Variant.deployments.map((deployment) => `${deployment.chain} ${deployment.role}`)).toEqual([
      'eip155:1 Factory',
      'eip155:56 Factory',
      'eip155:8453 Factory',
    ]);
  });
});

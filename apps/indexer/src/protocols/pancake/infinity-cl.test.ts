import { createChainId } from '@invictus/core';
import { pancake } from '@invictus/protocols';
import { pancakeInfinityClLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { infinityClVariant } from './infinity-cl.ts';

const NO_HOOK = '0x0000000000000000000000000000000000000000';

const run = (chain: string, ids: ReadonlySet<string>) => {
  const batch = createBatchContext(createChainId(chain as 'eip155:56'), new Map());
  const recorded = pancakeInfinityClLogs.filter(
    (entry) =>
      entry.chain === chain &&
      ids.has(String(entry.args.id)) &&
      ['Initialize', 'Swap', 'ModifyLiquidity'].includes(entry.event),
  );
  const events: IndexedEvent[] = recorded.map((entry, order) => {
    const decoded = pancake.infinityCl.decode.poolManager(entry.log);
    if (!decoded.ok) throw new Error(`${entry.event} does not decode`);
    return {
      key: `PoolManager:${decoded.eventName}`,
      pair: 'pancake/infinity-cl',
      source: 'PoolManager',
      emitter: entry.log.address,
      args: decoded.args,
      block: entry.log.blockNumber,
      logIndex: entry.log.logIndex,
      blockHash: 'hash',
      txHash: entry.log.transactionHash,
      txIndex: 0,
      revision: BigInt(order + 1),
      timeMs: 1000,
    };
  });
  dispatch(
    events,
    (entry) => ({
      pool: `${entry.emitter}:${String((entry.args as { id: string }).id)}`,
      handler: infinityClVariant.handlers[entry.key],
    }),
    batch,
  );
  return { recorded, output: batch.output() };
};

describe('pancake infinity-cl handlers', () => {
  it.each(['eip155:56', 'eip155:4663'])(
    'follow the hookless pool recorded on %s from its key to its swaps',
    (chain) => {
      const initialize = pancakeInfinityClLogs.find(
        (entry) => entry.chain === chain && entry.event === 'Initialize' && entry.args.hooks === NO_HOOK,
      );
      const { recorded, output } = run(chain, new Set([String(initialize?.args.id)]));
      expect(output.registered).toHaveLength(1);
      expect(output.registered[0]?.info.feePpb).toBe(BigInt(String(initialize?.args.fee)) * 1000n);
      // The manager reports the swapper's balance change; the pool's is the opposite.
      expect(output.swaps.map((swap) => [String(swap.amount0), String(swap.amount1)])).toEqual(
        recorded
          .filter((entry) => entry.event === 'Swap')
          .map((entry) => [String(-BigInt(String(entry.args.amount0))), String(-BigInt(String(entry.args.amount1)))]),
      );
      expect(output.liquidity.map((change) => String(change.liquidityDelta))).toEqual(
        recorded.filter((entry) => entry.event === 'ModifyLiquidity').map((entry) => String(entry.args.liquidityDelta)),
      );
    },
  );

  it('registers no pool that has a hook, as no hook is reviewed', () => {
    const hooked = pancakeInfinityClLogs.find((entry) => entry.event === 'Initialize' && entry.args.hooks !== NO_HOOK);
    const { output } = run(hooked?.chain ?? '', new Set([String(hooked?.args.id)]));
    expect(output.registered).toEqual([]);
  });

  it('runs on the pool manager of BSC, Robinhood, Base and Arc', () => {
    expect(infinityClVariant.deployments.map((deployment) => deployment.chain)).toEqual([
      'eip155:56',
      'eip155:4663',
      'eip155:8453',
      'eip155:5042',
    ]);
  });
});

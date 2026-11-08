import { createChainId } from '@invictus/core';
import { binPriceX128, pancake } from '@invictus/protocols';
import { pancakeInfinityBinLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { emptyDraft, type PoolDraft } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { infinityBinVariant } from './infinity-bin.ts';

const NO_HOOK = '0x0000000000000000000000000000000000000000';

const run = (
  entries: typeof pancakeInfinityBinLogs,
  loaded: ConstructorParameters<typeof Map<string, PoolDraft>>[0] = [],
) => {
  const batch = createBatchContext(createChainId('eip155:56'), new Map(loaded));
  const events: IndexedEvent[] = entries.map((entry, order) => {
    const decoded = pancake.infinityBin.decode.poolManager(entry.log);
    if (!decoded.ok) throw new Error(`${entry.event} does not decode`);
    return {
      key: `PoolManager:${decoded.eventName}`,
      pair: 'pancake/infinity-bin',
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
      handler: infinityBinVariant.handlers[entry.key],
    }),
    batch,
  );
  return batch.output();
};

const initializes = pancakeInfinityBinLogs.filter((entry) => entry.event === 'Initialize');

describe('pancake infinity-bin handlers', () => {
  it('register the hookless pool recorded on BSC with its step, fee and active bin', () => {
    const initialize = initializes.find((entry) => entry.args.hooks === NO_HOOK);
    const output = run([initialize as NonNullable<typeof initialize>]);
    expect(output.registered).toHaveLength(1);
    const info = output.registered[0]?.info;
    expect(info?.feePpb).toBe(BigInt(String(initialize?.args.fee)) * 1000n);
    expect(info?.tickSpacing).toBeNull();
    // The step is bits 16..31 of the key's parameters word.
    expect(info?.binStep).toBe(Number(BigInt(String(initialize?.args.parameters)) >> 16n));
    expect([...output.touched.values()][0]?.draft.activeBinId).toBe(Number(initialize?.args.activeId));
  });

  it('turn a recorded swap into the pool balance change, the active bin and its price', () => {
    // The recorded swaps are of pools whose Initialize is not recorded, so their step is a test input here.
    const STEP = 25;
    const swaps = pancakeInfinityBinLogs.filter((entry) => entry.event === 'Swap');
    expect(swaps.length).toBeGreaterThan(0);
    for (const swap of swaps) {
      const key = `${swap.log.address}:${String(swap.args.id)}`;
      const output = run([swap], [[key, { ...emptyDraft(), binStep: STEP }]]);
      // The manager reports the swapper's balance change; the pool's is the opposite.
      expect(output.swaps.map((event) => [String(event.amount0), String(event.amount1)])).toEqual([
        [String(-BigInt(String(swap.args.amount0))), String(-BigInt(String(swap.args.amount1)))],
      ]);
      expect(output.swaps[0]).toMatchObject({
        activeBinId: Number(swap.args.activeId),
        priceX128: binPriceX128(Number(swap.args.activeId), STEP),
        feePpb: BigInt(String(swap.args.fee)) * 1000n,
      });
      expect(output.touched.get(key)?.draft.activeBinId).toBe(Number(swap.args.activeId));
    }
  });

  it('counts every swap of an unregistered pool without emitting a swap or changing its draft', () => {
    const swaps = pancakeInfinityBinLogs.filter((entry) => entry.event === 'Swap');
    expect(swaps.length).toBeGreaterThan(0);
    const loaded = swaps.map(
      (swap) => [`${swap.log.address}:${String(swap.args.id)}`, emptyDraft()] as [string, PoolDraft],
    );
    const output = run(swaps, loaded);
    expect(output.skippedSwaps).toBe(swaps.length);
    expect(output.swaps).toEqual([]);
    for (const touched of output.touched.values()) expect(touched.draft).toEqual(emptyDraft());
  });

  it('registers no pool that has a hook, as no hook is reviewed', () => {
    const hooked = initializes.find((entry) => entry.args.hooks !== NO_HOOK);
    expect(run([hooked as NonNullable<typeof hooked>]).registered).toEqual([]);
  });

  it('runs on the pool manager of BSC and Base', () => {
    expect(infinityBinVariant.deployments.map((deployment) => deployment.chain)).toEqual(['eip155:56', 'eip155:8453']);
  });
});

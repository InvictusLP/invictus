import { createChainId } from '@invictus/core';
import { type RecordedLog, uniswapLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import config from '../../config.ts';
import { indexBatch, pairKey, seedSnapshot } from '../../src/engine/indexing/batch.ts';
import { createBatchContext } from '../../src/engine/indexing/context.ts';
import { buildRegistry } from '../../src/engine/registry.ts';
import { createRejected } from '../../src/engine/sources/rejected.ts';
import { createSnapshot } from '../../src/engine/sources/snapshot.ts';
import { createSources } from '../../src/engine/sources/verify.ts';

const registry = buildRegistry(config);

/** Replays the recorded Robinhood logs of one enabled pair as one batch and returns what the handlers wrote. */
async function replay(variant: 'v3' | 'v4') {
  const chain = createChainId('eip155:4663');
  const recorded = uniswapLogs.filter(
    (entry) => entry.chain === chain && entry.variant === variant && entry.event === 'Swap',
  );
  const pairs = registry.pairsOf(chain).filter((pair) => pair.variant.name === variant);
  const snapshot = createSnapshot();
  seedSnapshot(pairs, snapshot);
  const pair = pairKey(pairs[0] as (typeof pairs)[number]);
  // A v3 pool is a followed emitter once verified; a v4 pool lives inside the manager, which is seeded.
  if (variant === 'v3')
    for (const entry of recorded) snapshot.add(entry.log.address.toLowerCase(), { pair, source: 'Pool' });
  const loaded = new Map(
    recorded.map((entry) => [
      variant === 'v3'
        ? entry.log.address.toLowerCase()
        : `${entry.log.address.toLowerCase()}:${String(entry.args.id).toLowerCase()}`,
      { sqrtPrice: null, tick: null, liquidity: null, feePpb: null, extra: {} },
    ]),
  );
  const batch = createBatchContext(chain, loaded);
  const sources = createSources({
    snapshot,
    rejected: createRejected({ cap: 1, ttlMs: 1 }),
    candidates: [],
    batch: 1,
    concurrency: 1,
    queue: 0,
    now: () => 0,
  });
  const logs = recorded.map((entry) => ({
    address: entry.log.address,
    topics: entry.log.topics,
    data: entry.log.data,
    blockNumber: `0x${entry.log.blockNumber.toString(16)}`,
    blockHash: `0x${entry.log.blockNumber.toString(16).padStart(64, '0')}`,
    transactionHash: entry.log.transactionHash,
    transactionIndex: '0x0',
    logIndex: `0x${entry.log.logIndex.toString(16)}`,
  }));
  const quarantined = await indexBatch({ pairs, snapshot, sources, batch, logs, timeMsOf: (block) => block * 1000 });
  return { recorded, quarantined, output: batch.output() };
}

const expectedAmounts = (entry: RecordedLog, variant: 'v3' | 'v4') => {
  const [a0, a1] = [BigInt(String(entry.args.amount0)), BigInt(String(entry.args.amount1))];
  // The v4 manager reports the swapper's change; the store keeps the pool's.
  return variant === 'v4' ? [-a0, -a1] : [a0, a1];
};

describe.each(['v3', 'v4'] as const)('Robinhood uniswap %s replay', (variant) => {
  it('stores each recorded swap as the log carries it', async () => {
    const { recorded, quarantined, output } = await replay(variant);
    expect(recorded.length).toBeGreaterThan(0);
    expect(quarantined).toEqual([]);
    expect(output.swaps).toHaveLength(recorded.length);
    for (const entry of recorded) {
      const swap = output.swaps.find(
        (s) => s.event.logIndex === entry.log.logIndex && s.event.block === entry.log.blockNumber,
      );
      expect(swap, `${entry.log.transactionHash}`).toBeDefined();
      expect([swap?.amount0, swap?.amount1]).toEqual(expectedAmounts(entry, variant));
      expect(swap?.sqrtPrice).toBe(BigInt(String(entry.args.sqrtPriceX96)));
      expect(swap?.tick).toBe(Number(String(entry.args.tick)));
      expect(swap?.liquidity).toBe(BigInt(String(entry.args.liquidity)));
      expect(swap?.feePpb).toBe(variant === 'v4' ? BigInt(String(entry.args.fee)) * 1000n : null);
    }
    expect([...output.touched.values()].every((pool) => pool.draft.feePpb === null)).toBe(true);
  });
});

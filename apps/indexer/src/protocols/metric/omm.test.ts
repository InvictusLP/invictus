import { createChainId } from '@invictus/core';
import { metric } from '@invictus/protocols';
import { metricLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { emptyDraft } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { ommVariant } from './omm.ts';

const chain = createChainId('eip155:1');
const Q128 = 1n << 128n;
const abs = (value: bigint) => (value < 0n ? -value : value);

const run = (entry: (typeof metricLogs)[number], loaded = false) => {
  const created = entry.event === 'PoolCreated';
  const batch = createBatchContext(chain, new Map(loaded ? [[entry.log.address, emptyDraft()]] : []));
  const decoded = (created ? metric.omm.decode.factory : metric.omm.decode.pool)(entry.log);
  if (!decoded.ok) throw new Error(`${entry.event} does not decode`);
  const event: IndexedEvent = {
    key: `${created ? 'Factory' : 'Pool'}:${decoded.eventName}`,
    pair: 'metric/omm',
    source: created ? 'Factory' : 'Pool',
    emitter: entry.log.address,
    args: decoded.args,
    block: entry.log.blockNumber,
    logIndex: entry.log.logIndex,
    blockHash: 'hash',
    txHash: entry.log.transactionHash,
    txIndex: 0,
    revision: 1n,
    timeMs: 1000,
  };
  dispatch(
    [event],
    (entered) => ({
      pool: created ? String((entered.args as { poolAddress: string }).poolAddress).toLowerCase() : entered.emitter,
      handler: ommVariant.handlers[entered.key],
    }),
    batch,
  );
  return batch.output();
};

describe('metric omm handlers', () => {
  it('register each recorded pool with its tokens and no grid or fee', () => {
    const created = metricLogs.filter((entry) => entry.event === 'PoolCreated');
    expect(created.length).toBeGreaterThan(0);
    for (const entry of created) {
      const [pool] = run(entry).registered;
      expect([pool?.pool, pool?.info.token0, pool?.info.token1, pool?.info.feePpb, pool?.info.tickSpacing]).toEqual([
        entry.args.pool,
        { kind: 'address', value: entry.args.side0 },
        { kind: 'address', value: entry.args.side1 },
        null,
        null,
      ]);
      expect(pool?.info.binStep).toBeUndefined();
    }
  });

  it('turn each recorded swap into what the pool gained and lost, with its execution price', () => {
    const swaps = metricLogs.filter((entry) => entry.event === 'Swap');
    expect(swaps.length).toBeGreaterThan(0);
    for (const entry of swaps) {
      const { swaps: out, skippedSwaps } = run(entry, true);
      const [swap] = out;
      expect(skippedSwaps).toBe(0);
      const word = BigInt(entry.args.amountDeltas as string);
      const half = (bits: bigint) => (bits >= 1n << 127n ? bits - (1n << 128n) : bits);
      const amount0 = half(word >> 128n);
      const amount1 = half(word & (Q128 - 1n));
      expect([swap?.amount0, swap?.amount1]).toEqual([amount0, amount1]);
      expect(swap?.executionPriceX128).toBe((abs(amount1) * Q128) / abs(amount0));
      expect(swap?.sender).toBe(entry.args.sender);
      expect(swap?.feePpb).toBeNull();
    }
  });

  it('runs on the factories of Ethereum and BSC', () => {
    expect(ommVariant.deployments.map((deployment) => deployment.chain)).toEqual(
      metric.deployments.map((deployment) => deployment.chain),
    );
  });
});

import { createChainId } from '@invictus/core';
import { binPriceX128, ramses } from '@invictus/protocols';
import { dlmmLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { emptyDraft, type PoolDraft } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { dlmmVariant } from './dlmm.ts';

const chain = createChainId('eip155:4663');
const LOW = (1n << 128n) - 1n;

const run = (entries: typeof dlmmLogs, loaded: [string, PoolDraft][] = []) => {
  const batch = createBatchContext(chain, new Map(loaded));
  const events: IndexedEvent[] = entries.map((entry, order) => {
    const factoryEvent = entry.event === 'LBPairCreated';
    const decoded = (factoryEvent ? ramses.dlmm.decode.factory : ramses.dlmm.decode.pair)(entry.log);
    if (!decoded.ok) throw new Error(`${entry.event} does not decode`);
    return {
      key: `${factoryEvent ? 'Factory' : 'Pair'}:${decoded.eventName}`,
      pair: 'ramses/dlmm',
      source: factoryEvent ? 'Factory' : 'Pair',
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
      pool:
        entry.key === 'Factory:LBPairCreated'
          ? String((entry.args as { LBPair: string }).LBPair).toLowerCase()
          : entry.emitter,
      handler: dlmmVariant.handlers[entry.key],
    }),
    batch,
  );
  return batch.output();
};

describe('ramses dlmm handlers', () => {
  it('register each recorded pair with its tokens and bin step and no fee', () => {
    const created = dlmmLogs.filter((entry) => entry.event === 'LBPairCreated');
    const output = run(created);
    expect(
      output.registered.map((pool) => [pool.pool, pool.info.binStep, pool.info.feePpb, pool.info.tickSpacing]),
    ).toEqual(created.map((entry) => [entry.args.pair, Number(entry.args.binStep), null, null]));
    expect(output.registered.map((pool) => [pool.info.token0, pool.info.token1])).toEqual(
      created.map((entry) => [
        { kind: 'address', value: entry.args.side0 },
        { kind: 'address', value: entry.args.side1 },
      ]),
    );
  });

  it('turn each recorded swap of a bin into what the pair gained and lost, with the bin and its price', () => {
    // The recorded swaps are of pairs whose creation is not recorded, so their step is a test input here.
    const STEP = 25;
    const swaps = dlmmLogs.filter((entry) => entry.event === 'Swap');
    expect(swaps.length).toBeGreaterThan(0);
    for (const swap of swaps) {
      const output = run([swap], [[swap.log.address, { ...emptyDraft(), binStep: STEP }]]);
      const protocolX = BigInt(String(swap.args.protocolFees)) & LOW;
      const protocolY = BigInt(String(swap.args.protocolFees)) >> 128n;
      // What the trader paid in is the event's input plus the protocol share charged on it.
      expect(output.swaps).toHaveLength(1);
      expect([output.swaps[0]?.amount0, output.swaps[0]?.amount1]).toEqual([
        BigInt(String(swap.args.amountInX)) + protocolX - BigInt(String(swap.args.amountOutX)),
        BigInt(String(swap.args.amountInY)) + protocolY - BigInt(String(swap.args.amountOutY)),
      ]);
      expect(output.swaps[0]).toMatchObject({
        activeBinId: Number(swap.args.id),
        priceX128: binPriceX128(Number(swap.args.id), STEP),
        feePpb: null,
      });
      expect(output.touched.get(swap.log.address)?.draft.activeBinId).toBe(Number(swap.args.id));
    }
  });

  it('counts and skips a swap of an unfollowed pair', () => {
    const swap = dlmmLogs.find((entry) => entry.event === 'Swap');
    if (!swap) throw new Error('missing swap fixture');
    const output = run([swap], [[swap.log.address, emptyDraft()]]);
    expect(output.skippedSwaps).toBe(1);
    expect(output.swaps).toEqual([]);
    expect(output.touched.get(swap.log.address)?.draft.activeBinId).toBeNull();
  });

  it('runs on the DLMM factory of Robinhood', () => {
    expect(dlmmVariant.deployments.map((deployment) => deployment.chain)).toEqual(['eip155:4663']);
  });
});

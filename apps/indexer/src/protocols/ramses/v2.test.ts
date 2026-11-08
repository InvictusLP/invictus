import { createChainId } from '@invictus/core';
import { ramses } from '@invictus/protocols';
import { ramsesCreated, ramsesSwaps } from '@invictus/protocols/tests';
import { encodeFunctionResult } from 'viem';
import { describe, expect, it } from 'vitest';
import { emptyDraft } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { v2Variant } from './v2.ts';

const { v2 } = ramses;
const chain = createChainId('eip155:999');

type Raw = Readonly<{
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: number;
  logIndex: number;
  transactionHash: string;
}>;
const eventOf = (log: Raw, factory: boolean, order: number): IndexedEvent => {
  const decoded = (factory ? v2.decode.factory : v2.decode.pair)(log);
  if (!decoded.ok) throw new Error('a recorded log does not decode');
  return {
    key: `${factory ? 'Factory' : 'Pool'}:${decoded.eventName}`,
    pair: 'ramses/v2',
    source: factory ? 'Factory' : 'Pool',
    emitter: log.address,
    args: decoded.args,
    block: log.blockNumber,
    logIndex: log.logIndex,
    blockHash: 'hash',
    txHash: log.transactionHash,
    txIndex: 0,
    revision: BigInt(order + 1),
    timeMs: 1000,
  };
};

describe('ramses v2 handlers', () => {
  it('reads the pair curve flag in a batch and refuses failed or malformed answers', async () => {
    const filter = v2Variant.sources.Pool?.acceptCreated;
    if (!filter) throw new Error('missing curve filter');
    const args = ramsesCreated.slice(0, 1).map((recorded) => eventOf(recorded.log as Raw, true, 0).args);
    const data = (stable: boolean) =>
      encodeFunctionResult({ abi: v2.abi.pair, functionName: 'stable', result: stable });
    expect(
      await filter([...args, ...args], async (calls) => {
        expect(calls).toHaveLength(2);
        return [
          { ok: true, data: data(true) },
          { ok: true, data: data(false) },
        ];
      }),
    ).toEqual([false, true]);
    await expect(filter(args, async () => [{ ok: false }])).rejects.toThrow('curve type');
    await expect(filter(args, async () => [{ ok: true, data: '0x' }])).rejects.toThrow();
  });

  it('register a created pair with no tick spacing and an unknown fee', () => {
    const [recorded] = ramsesCreated;
    const batch = createBatchContext(chain, new Map());
    dispatch(
      [eventOf(recorded?.log as Raw, true, 0)],
      (entry) => ({ pool: recorded?.args.pair ?? '', handler: v2Variant.handlers[entry.key] }),
      batch,
    );
    expect(batch.output().registered.map((entry) => [entry.pool, entry.info.tickSpacing, entry.info.feePpb])).toEqual([
      [recorded?.args.pair, null, null],
    ]);
  });

  it.each(ramsesSwaps.slice(0, 6).map((recorded) => [recorded.swap.log.blockNumber, recorded] as const))(
    'follow the Syncs and the Swap of block %i: the swap carries its pool balance change and the reserves it left',
    (_block, { pool, before, after, swap }) => {
      const batch = createBatchContext(chain, new Map([[pool.toLowerCase(), emptyDraft()]]));
      const events = [before, after, swap].map((part, order) => eventOf(part.log, false, order));
      dispatch(events, (entry) => ({ pool: pool.toLowerCase(), handler: v2Variant.handlers[entry.key] }), batch);
      const [out] = batch.output().swaps;
      const at = (name: string) => BigInt(swap.args[name] ?? '0');
      expect([String(out?.amount0), String(out?.amount1)]).toEqual([
        String(at('amount0In') - at('amount0Out')),
        String(at('amount1In') - at('amount1Out')),
      ]);
      expect([String(out?.reserve0), String(out?.reserve1)]).toEqual([after.args.reserve0, after.args.reserve1]);
    },
  );

  it('refuse a swap that comes before any Sync of its pool, rather than price it', () => {
    const { pool, swap } = ramsesSwaps[0] as (typeof ramsesSwaps)[number];
    const batch = createBatchContext(chain, new Map([[pool.toLowerCase(), emptyDraft()]]));
    expect(() =>
      dispatch(
        [eventOf(swap.log, false, 0)],
        (entry) => ({ pool: pool.toLowerCase(), handler: v2Variant.handlers[entry.key] }),
        batch,
      ),
    ).toThrow('before any Sync');
  });

  it('runs on the v2 factory of HyperEVM only', () => {
    expect(v2Variant.deployments.map((deployment) => `${deployment.chain} ${deployment.role}`)).toEqual([
      'eip155:999 Factory',
    ]);
    expect(v2Variant.family).toBe('reserve');
  });
});

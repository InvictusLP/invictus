import { createChainId } from '@invictus/core';
import { uniswap } from '@invictus/protocols';
import { uniswapV2Created, uniswapV2Swaps } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { emptyDraft } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { v2Variant } from './v2.ts';

const { v2 } = uniswap;
const chain = createChainId('eip155:1');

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
    pair: 'uniswap/v2',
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

describe('uniswap v2 handlers', () => {
  it('register a created pair with no tick spacing and the fee every pair has', () => {
    const [recorded] = uniswapV2Created;
    const batch = createBatchContext(chain, new Map());
    dispatch(
      [eventOf(recorded?.log as Raw, true, 0)],
      (entry) => ({ pool: recorded?.args.pair ?? '', handler: v2Variant.handlers[entry.key] }),
      batch,
    );
    expect(batch.output().registered.map((entry) => [entry.pool, entry.info.tickSpacing, entry.info.feePpb])).toEqual([
      [recorded?.args.pair, null, 3_000_000n],
    ]);
  });

  it.each(uniswapV2Swaps.map((recorded) => [recorded.swap.log.blockNumber, recorded] as const))(
    'follow the Syncs and the Swap of block %i: the swap carries its pool balance change, the reserves it left and the fee',
    (_block, { pair, before, after, swap }) => {
      const batch = createBatchContext(chain, new Map([[pair.toLowerCase(), { ...emptyDraft(), feePpb: 3_000_000n }]]));
      const events = [before, after, swap].map((part, order) => eventOf(part.log, false, order));
      dispatch(events, (entry) => ({ pool: pair.toLowerCase(), handler: v2Variant.handlers[entry.key] }), batch);
      const [out] = batch.output().swaps;
      const at = (name: string) => {
        const amount = swap.args[name];
        if (amount === undefined) throw new Error(`recorded swap lacks ${name}`);
        return BigInt(amount);
      };
      expect([String(out?.amount0), String(out?.amount1)]).toEqual([
        String(at('amount0In') - at('amount0Out')),
        String(at('amount1In') - at('amount1Out')),
      ]);
      expect([String(out?.reserve0), String(out?.reserve1)]).toEqual([after.args.reserve0, after.args.reserve1]);
      expect(out?.feePpb).toBe(3_000_000n);
    },
  );

  it('runs on the v2 factory of Ethereum only', () => {
    expect(v2Variant.deployments.map((deployment) => `${deployment.chain} ${deployment.role}`)).toEqual([
      'eip155:1 Factory',
    ]);
    expect(v2Variant.family).toBe('reserve');
  });
});

import { createChainId } from '@invictus/core';
import { ramses } from '@invictus/protocols';
import { ramsesLogs } from '@invictus/protocols/tests';
import { describe, expect, it } from 'vitest';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { v3Variant } from './v3.ts';

const { v3 } = ramses;

describe('ramses v3 handlers', () => {
  it('register the recorded pool with its tick spacing and an unknown fee, then follow its swaps and liquidity', () => {
    const created = ramsesLogs.find((recorded) => recorded.event === 'PoolCreated');
    const pool = created?.args.pool?.toLowerCase() ?? '';
    const batch = createBatchContext(createChainId('eip155:4663'), new Map());
    const events: IndexedEvent[] = ramsesLogs.flatMap((recorded, order) => {
      const factory = recorded.event === 'PoolCreated';
      const decoded = (factory ? v3.decode.factory : v3.decode.pool)(recorded.log);
      if (!decoded.ok) throw new Error(`${recorded.event} does not decode`);
      return [
        {
          key: `${factory ? 'Factory' : 'Pool'}:${decoded.eventName}`,
          pair: 'ramses/v3',
          source: factory ? 'Factory' : 'Pool',
          emitter: recorded.log.address,
          args: decoded.args,
          block: recorded.log.blockNumber,
          logIndex: recorded.log.logIndex,
          blockHash: 'hash',
          txHash: recorded.log.transactionHash,
          txIndex: 0,
          revision: BigInt(order + 1),
          timeMs: 1000,
        },
      ];
    });
    dispatch(events, (entry) => ({ pool, handler: v3Variant.handlers[entry.key] }), batch);

    const output = batch.output();
    expect(output.registered.map((entry) => [entry.pool, entry.info.tickSpacing, entry.info.feePpb])).toEqual([
      [pool, Number(created?.args.tickSpacing), null],
    ]);
    const swaps = ramsesLogs.filter((recorded) => recorded.event === 'Swap');
    expect(output.swaps.map((swap) => [String(swap.amount0), String(swap.amount1), String(swap.sqrtPrice)])).toEqual(
      swaps.map((recorded) => [recorded.args.amount0, recorded.args.amount1, recorded.args.sqrtPriceX96]),
    );
    // A zero amount is not a change of the distribution and is dropped.
    const moved = ramsesLogs.filter(
      (recorded) => (recorded.event === 'Mint' || recorded.event === 'Burn') && recorded.args.amount !== '0',
    );
    expect(output.liquidity.map((change) => String(change.liquidityDelta))).toEqual(
      moved.map((recorded) => (recorded.event === 'Burn' ? `-${recorded.args.amount}` : recorded.args.amount)),
    );
  });

  it('runs on the v3 factory of Robinhood and HyperEVM only', () => {
    expect(v3Variant.deployments.map((deployment) => `${deployment.chain} ${deployment.role}`)).toEqual([
      'eip155:4663 Factory',
      'eip155:999 Factory',
    ]);
  });
});

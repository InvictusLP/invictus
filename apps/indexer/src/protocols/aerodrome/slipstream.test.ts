import { createChainId } from '@invictus/core';
import { aerodrome } from '@invictus/protocols';
import { slipstreamLogs } from '@invictus/protocols/tests';
import { decodeFunctionData, encodeFunctionResult, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ChainRead, Source } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { slipstreamVariant } from './slipstream.ts';

const { slipstream } = aerodrome;

describe('slipstream handlers', () => {
  it('register the recorded pool with its tick spacing and no invented fee, then follow its swaps and liquidity', () => {
    const created = slipstreamLogs.find((recorded) => recorded.event === 'PoolCreated');
    const pool = created?.args.pool?.toLowerCase() ?? '';
    const batch = createBatchContext(createChainId('eip155:8453'), new Map());
    const events: IndexedEvent[] = slipstreamLogs.flatMap((recorded, order) => {
      const factory = recorded.event === 'PoolCreated';
      const decoded = (factory ? slipstream.decode.factory : slipstream.decode.pool)(recorded.log);
      if (!decoded.ok) throw new Error(`${recorded.event} does not decode`);
      return [
        {
          key: `${factory ? 'Factory' : 'Pool'}:${decoded.eventName}`,
          pair: 'aerodrome/slipstream',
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
    dispatch(events, (entry) => ({ pool, handler: slipstreamVariant.handlers[entry.key] }), batch);

    const output = batch.output();
    expect(output.registered.map((entry) => [entry.pool, entry.info.tickSpacing, entry.info.feePpb])).toEqual([
      [pool, Number(created?.args.tickSpacing), null],
    ]);
    const swaps = slipstreamLogs.filter((recorded) => recorded.event === 'Swap');
    expect(output.swaps.map((swap) => [String(swap.amount0), String(swap.amount1), String(swap.sqrtPrice)])).toEqual(
      swaps.map((recorded) => [recorded.args.amount0, recorded.args.amount1, recorded.args.sqrtPriceX96]),
    );
    // A zero amount is not a change of the distribution and is dropped.
    const moved = slipstreamLogs.filter(
      (recorded) => (recorded.event === 'Mint' || recorded.event === 'Burn') && recorded.args.amount !== '0',
    );
    expect(output.liquidity.map((change) => String(change.liquidityDelta))).toEqual(
      moved.map((recorded) => (recorded.event === 'Burn' ? `-${recorded.args.amount}` : recorded.args.amount)),
    );
  });

  it('runs on the Base factory only', () => {
    expect(slipstreamVariant.deployments.map((deployment) => `${deployment.chain} ${deployment.role}`)).toEqual([
      'eip155:8453 Factory',
    ]);
  });
});

describe('slipstream verification', () => {
  const FACTORY = '0x00000000000000000000000000000000000000f1';
  const OURS = '0x00000000000000000000000000000000000000a1';
  const LOOKALIKE = '0x00000000000000000000000000000000000000a2';
  const T0 = '0x0000000000000000000000000000000000000001';
  const T1 = '0x0000000000000000000000000000000000000002';
  const abi = [...slipstream.abi.pool, ...slipstream.abi.factory];
  const values: Record<string, Record<string, unknown>> = {
    [OURS]: { factory: FACTORY, token0: T0, token1: T1, tickSpacing: 100 },
    [LOOKALIKE]: { factory: FACTORY, token0: T0, token1: T1, tickSpacing: 1 },
  };
  const read: ChainRead = async (members) =>
    members.map((member) => {
      const call = decodeFunctionData({ abi, data: member.callData });
      const answer = (value: unknown) =>
        ({
          ok: true,
          data: encodeFunctionResult({ abi, functionName: call.functionName, result: value } as never) as Hex,
        }) as const;
      // The factory lists only OURS, for tick spacing 100.
      if (call.functionName === 'getPool')
        return answer(call.args?.[2] === 100 ? OURS : '0x0000000000000000000000000000000000000000');
      const field = values[member.target]?.[call.functionName];
      return field === undefined ? ({ ok: false } as const) : answer(field);
    });
  const verify = (slipstreamVariant.sources.Pool as { verify: NonNullable<Source['verify']> }).verify;

  it('keeps the pool its factory lists by tick spacing and skips a lookalike', async () => {
    expect(await verify([OURS, LOOKALIKE], read, [FACTORY])).toEqual(['ours', 'foreign']);
  });
});

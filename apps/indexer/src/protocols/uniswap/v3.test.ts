import { createChainId } from '@invictus/core';
import { uniswap } from '@invictus/protocols';
import { decodeFunctionData, encodeFunctionResult, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { type ChainRead, emptyDraft, type Source } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { v3Variant } from './v3.ts';

const { v3 } = uniswap;
const FACTORY = '0x1f7d7550b1b028f7571e69a784071f0205fd2efa';
const T0 = '0x0000000000000000000000000000000000000001';
const T1 = '0x0000000000000000000000000000000000000002';
const OURS = '0x00000000000000000000000000000000000000a1';
const FAKE_OWNER = '0x00000000000000000000000000000000000000b1';
const LIES = '0x00000000000000000000000000000000000000b2';
const FOREIGN = '0x00000000000000000000000000000000000000b3';
const REVERTS = '0x00000000000000000000000000000000000000b4';

type Claim = { factory: string; token0: string; token1: string; fee: number };
const pools: Record<string, Claim> = {
  [OURS]: { factory: FACTORY, token0: T0, token1: T1, fee: 3000 },
  [LIES]: { factory: FACTORY, token0: T0, token1: T1, fee: 500 },
  [FOREIGN]: { factory: FAKE_OWNER, token0: T0, token1: T1, fee: 3000 },
};
// The real factory lists only OURS for (T0, T1, 3000); it has no pool at fee 500.
const listed = new Map([[`${T0}:${T1}:3000`, OURS]]);

const abi = [...v3.abi.pool, ...v3.abi.factory];
const read: ChainRead = async (members) =>
  members.map((member) => {
    const call = decodeFunctionData({ abi, data: member.callData });
    const result = (functionName: string, value: unknown) =>
      ({ ok: true, data: encodeFunctionResult({ abi, functionName, result: value } as never) as Hex }) as const;
    if (call.functionName === 'getPool') {
      const [a, b, fee] = call.args as [string, string, number];
      return result(
        'getPool',
        listed.get(`${a.toLowerCase()}:${b.toLowerCase()}:${fee}`) ?? '0x0000000000000000000000000000000000000000',
      );
    }
    const claim = pools[member.target];
    if (claim === undefined) return { ok: false } as const;
    return result(call.functionName, claim[call.functionName as keyof Claim]);
  });

const verify = (v3Variant.sources.Pool as { verify: NonNullable<Source['verify']> }).verify;

describe('uniswap v3 verification', () => {
  it('keeps a pool its factory lists and skips every lookalike', async () => {
    const verdicts = await verify([OURS, LIES, FOREIGN, REVERTS], read, [FACTORY]);
    expect(verdicts).toEqual(['ours', 'foreign', 'foreign', 'foreign']);
  });

  it('asks the chain twice at most, whatever the number of addresses', async () => {
    let rounds = 0;
    await verify(
      [OURS, LIES, FOREIGN, REVERTS],
      async (members) => {
        rounds++;
        return read(members);
      },
      [FACTORY],
    );
    expect(rounds).toBe(2);
  });

  it('lets a failure of the chain itself stop the batch', async () => {
    await expect(
      verify([OURS], async () => {
        throw new Error('down');
      }, [FACTORY]),
    ).rejects.toThrow('down');
  });
});

describe('uniswap v3 liquidity', () => {
  it('records Mint and Burn as changes of the distribution and still moves the active liquidity', () => {
    const batch = createBatchContext(
      createChainId('eip155:4663'),
      new Map([[OURS, { ...emptyDraft(), sqrtPrice: 1n, tick: 0, liquidity: 10n, feePpb: 0n }]]),
    );
    const at = (key: string, args: Record<string, unknown>, order: number): IndexedEvent => ({
      key,
      pair: 'uniswap/v3',
      source: 'Pool',
      emitter: OURS,
      args,
      block: 1,
      logIndex: order,
      blockHash: 'hash',
      txHash: 'transaction',
      txIndex: 0,
      revision: BigInt(order),
      timeMs: 1000,
    });
    dispatch(
      [
        at('Pool:Mint', { tickLower: -60, tickUpper: 60, amount: 5n }, 1),
        at('Pool:Burn', { tickLower: -60, tickUpper: 60, amount: 0n }, 2),
        at('Pool:Burn', { tickLower: 60, tickUpper: 120, amount: 3n }, 3),
      ],
      (entry) => ({ pool: OURS, handler: v3Variant.handlers[entry.key] }),
      batch,
    );

    expect(batch.output().liquidity.map((entry) => [entry.tickLower, entry.tickUpper, entry.liquidityDelta])).toEqual([
      [-60, 60, 5n],
      [60, 120, -3n],
    ]);
    expect(batch.output().touched.get(OURS)?.draft.liquidity).toBe(15n);
  });
});

import { uniswap } from '@invictus/protocols';
import { decodeFunctionData, encodeFunctionResult, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import type { ChainRead, Source } from '../../engine/define.ts';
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

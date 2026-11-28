import { createChainId } from '@invictus/core';
import { aerodrome } from '@invictus/protocols';
import { aerodromeCreated, aerodromeSwaps } from '@invictus/protocols/tests';
import { decodeFunctionData, encodeFunctionResult, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { type ChainRead, emptyDraft, type Source } from '../../engine/define.ts';
import { createBatchContext } from '../../engine/indexing/context.ts';
import type { IndexedEvent } from '../../engine/indexing/decode.ts';
import { dispatch } from '../../engine/indexing/dispatch.ts';
import { v2Variant } from './v2.ts';

const { v2 } = aerodrome;
const chain = createChainId('eip155:8453');

type Raw = Readonly<{
  address: string;
  topics: readonly string[];
  data: string;
  blockNumber: number;
  logIndex: number;
  transactionHash: string;
}>;
const eventOf = (log: Raw, factory: boolean, order: number): IndexedEvent => {
  const decoded = (factory ? v2.decode.factory : v2.decode.pool)(log);
  if (!decoded.ok) throw new Error('a recorded log does not decode');
  return {
    key: `${factory ? 'Factory' : 'Pool'}:${decoded.eventName}`,
    pair: 'aerodrome/v2',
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

describe('aerodrome v2 handlers', () => {
  it('register a pool with no tick spacing and an unknown fee, and a stable one with its curve', () => {
    for (const recorded of aerodromeCreated) {
      const batch = createBatchContext(chain, new Map());
      dispatch(
        [eventOf(recorded.log as Raw, true, 0)],
        (entry) => ({ pool: recorded.args.pool, handler: v2Variant.handlers[entry.key] }),
        batch,
      );
      expect(batch.output().registered.map((entry) => [entry.pool, entry.info.tickSpacing, entry.info.feePpb])).toEqual(
        [[recorded.args.pool.toLowerCase(), null, null]],
      );
      expect(batch.output().registered[0]?.info.extra?.curve).toBeUndefined();
    }
  });

  it('announces a stable pool with its curve', () => {
    const [recorded] = aerodromeCreated;
    if (recorded === undefined) throw new Error('no recorded creation');
    const batch = createBatchContext(chain, new Map());
    const event = {
      ...eventOf(recorded.log as Raw, true, 0),
      args: { ...eventOf(recorded.log as Raw, true, 0).args, stable: true },
    };
    dispatch([event], (entry) => ({ pool: recorded.args.pool, handler: v2Variant.handlers[entry.key] }), batch);
    expect(batch.output().registered[0]?.info.extra).toEqual({ curve: 'stable' });
  });

  it.each(aerodromeSwaps.map((recorded) => [recorded.swap.log.blockNumber, recorded] as const))(
    'follow the Syncs and the Swap of block %i: the swap carries its pool balance change and the reserves it left',
    (_block, { pool, stable, before, after, swap }) => {
      const key = pool.toLowerCase();
      const draft = { ...emptyDraft(), extra: stable ? { curve: 'stable' } : {} };
      const batch = createBatchContext(chain, new Map([[key, draft]]));
      const events = [before, after, swap].map((part, order) => eventOf(part.log, false, order));
      dispatch(events, (entry) => ({ pool: key, handler: v2Variant.handlers[entry.key] }), batch);
      const [out] = batch.output().swaps;
      const at = (name: string) => BigInt(swap.args[name] ?? '0');
      expect([String(out?.amount0), String(out?.amount1)]).toEqual([
        String(at('amount0In') - at('amount0Out')),
        String(at('amount1In') - at('amount1Out')),
      ]);
      expect([String(out?.reserve0), String(out?.reserve1)]).toEqual([after.args.reserve0, after.args.reserve1]);
      // A stable pool's price is what the swap paid; a volatile pool's is its reserves' ratio.
      const [paid0, paid1] = [out?.amount0, out?.amount1].map((amount) =>
        amount === undefined || amount < 0n ? -(amount ?? 0n) : amount,
      );
      expect(out?.executionPriceX128).toEqual(
        stable && (paid0 ?? 0n) > 0n && (paid1 ?? 0n) > 0n ? ((paid1 ?? 0n) << 128n) / (paid0 ?? 1n) : undefined,
      );
    },
  );

  it('runs on the v2 factory of Base only', () => {
    expect(v2Variant.deployments.map((deployment) => `${deployment.chain} ${deployment.role}`)).toEqual([
      'eip155:8453 Factory',
    ]);
    expect(v2Variant.family).toBe('reserve');
  });
});

const FACTORY = aerodrome.deployments.find((entry) => entry.variant === 'v2')?.address.toLowerCase() ?? '';
const OURS = '0x00000000000000000000000000000000000000a1';
const FAKE_OWNER = '0x00000000000000000000000000000000000000b1';
const LIES = '0x00000000000000000000000000000000000000b2';
const FOREIGN = '0x00000000000000000000000000000000000000b3';
const REVERTS = '0x00000000000000000000000000000000000000b4';
// OURS is listed by the real factory; LIES claims it but is not listed; FOREIGN claims another factory.
const claims: Record<string, string> = { [OURS]: FACTORY, [LIES]: FACTORY, [FOREIGN]: FAKE_OWNER };
const listed = new Set([OURS]);
const abi = [...v2.abi.pool, ...v2.abi.factory];
const read: ChainRead = async (members) =>
  members.map((member) => {
    const call = decodeFunctionData({ abi, data: member.callData });
    const result = (functionName: string, value: unknown) =>
      ({ ok: true, data: encodeFunctionResult({ abi, functionName, result: value } as never) as Hex }) as const;
    if (call.functionName === 'isPool') return result('isPool', listed.has((call.args as [string])[0].toLowerCase()));
    if (call.functionName === 'stable') return result('stable', false);
    const claim = claims[member.target];
    return claim === undefined ? ({ ok: false } as const) : result('factory', claim);
  });
const verify = (v2Variant.sources.Pool as { verify: NonNullable<Source['verify']> }).verify;

describe('aerodrome v2 verification', () => {
  it('keeps a pool its factory lists and skips every lookalike', async () => {
    expect(await verify([OURS, LIES, FOREIGN, REVERTS], read, [FACTORY])).toEqual([
      'ours',
      'foreign',
      'foreign',
      'foreign',
    ]);
  });

  it('refuses stable pools even when listed by the factory', async () => {
    const stableRead: ChainRead = async (members) => {
      const results = await read(members);
      return results.map((result, i) =>
        decodeFunctionData({ abi, data: members[i]?.callData ?? '0x' }).functionName === 'stable'
          ? { ok: true, data: encodeFunctionResult({ abi, functionName: 'stable', result: true } as never) }
          : result,
      );
    };
    expect(await verify([OURS], stableRead, [FACTORY])).toEqual(['foreign']);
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

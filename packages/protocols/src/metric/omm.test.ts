import { describe, expect, it } from 'vitest';
import { metricLogs } from '../../tests/metric-logs.ts';
import { omm } from './omm.ts';
import { unpackInt128Pair, unpackSwapDetails, unpackUint128Pair } from './packed.ts';

const lower = (value: unknown) => (typeof value === 'string' ? value.toLowerCase() : String(value));
const hexOf = (value: unknown): `0x${string}` => `0x${(value as bigint).toString(16).padStart(64, '0')}`;

describe('omm decoders', () => {
  it('cover pool creation, swaps, bin steps and liquidity changes', () => {
    expect(new Set(metricLogs.map((recorded) => recorded.event))).toEqual(
      new Set(['PoolCreated', 'Swap', 'BinSwapped', 'LiquidityAdded', 'LiquidityRemoved', 'ProtocolFeesCollected']),
    );
    expect(new Set(metricLogs.map((recorded) => recorded.chain)).size).toBeGreaterThan(1);
  });

  it.each(
    metricLogs.map(
      (recorded) => [`${recorded.chain} ${recorded.event} ${recorded.log.blockNumber}`, recorded] as const,
    ),
  )('decode %s to the words of its log', (_name, { event, log, args }) => {
    const decoded = (event === 'PoolCreated' ? omm.decode.factory : omm.decode.pool)(log);
    expect(decoded).toMatchObject({ ok: true, eventName: event });
    if (!decoded.ok) return;
    const read = decoded.args as Record<string, unknown>;
    if (event === 'PoolCreated') {
      const parsed = omm.parse.poolCreated(read);
      expect({
        pool: lower(parsed.poolAddress),
        side0: lower(parsed.token0),
        side1: lower(parsed.token1),
        poolIdx: String(parsed.poolIdx),
        factory: lower(parsed.factory),
        admin: lower(parsed.admin),
        priceProvider: lower(parsed.priceProvider),
      }).toEqual(args);
    } else if (event === 'Swap') {
      expect(lower(read.sender)).toBe(args.sender);
      expect(lower(read.recipient)).toBe(args.recipient);
      for (const name of ['details', 'amountDeltas', 'platformFees']) expect(hexOf(read[name])).toBe(args[name]);
      unpackSwapDetails(hexOf(read.details));
      const { high, low } = unpackInt128Pair(hexOf(read.amountDeltas));
      // A swap moves one token in and the other out, whichever is which.
      expect(high === 0n || low === 0n || high > 0n !== low > 0n).toBe(true);
    } else if (event === 'BinSwapped') {
      expect(String(read.binIdx)).toBe(args.binIdx);
      expect(hexOf(read.binDeltas)).toBe(args.binDeltas);
      expect(hexOf(read.fees)).toBe(args.fees);
      unpackInt128Pair(hexOf(read.binDeltas));
      unpackUint128Pair(hexOf(read.fees));
    } else if (event === 'ProtocolFeesCollected') {
      expect(
        ['amount0ToProtocol', 'amount1ToProtocol', 'amount0ToAdmin', 'amount1ToAdmin'].map((name) =>
          String(read[name]),
        ),
      ).toEqual(
        ['amount0ToProtocol', 'amount1ToProtocol', 'amount0ToAdmin', 'amount1ToAdmin'].map((name) => args[name]),
      );
    } else {
      expect(lower(read.provider)).toBe(args.provider);
      expect(String(read.salt)).toBe(args.salt);
      expect((read.binIdxs as bigint[]).map(String).join(',')).toBe(args.binIdxs);
      expect((read.shares as bigint[]).map(String).join(',')).toBe(args.shares);
      expect(
        (read.binBalanceDeltas as { delta0Scaled: bigint; delta1Scaled: bigint }[])
          .map((delta) => `${delta.delta0Scaled}:${delta.delta1Scaled}`)
          .join(','),
      ).toBe(args.deltas);
    }
  });

  it('splits the amounts of a recorded swap into the pool’s gain of one token and loss of the other', () => {
    const swaps = metricLogs.filter((recorded) => recorded.event === 'Swap');
    for (const { args } of swaps) {
      const { high, low } = unpackInt128Pair(args.amountDeltas as `0x${string}`);
      expect(high > 0n !== low > 0n).toBe(true);
    }
  });

  it('refuse a pool log read as the factory’s event, and a PoolCreated that is not canonical', () => {
    const swap = metricLogs.find((recorded) => recorded.event === 'Swap');
    expect(omm.decode.factory(swap?.log ?? { topics: [], data: '0x' })).toMatchObject({
      ok: false,
      error: { reason: 'unknown-event' },
    });
    expect(() => omm.parse.poolCreated({ poolAddress: '0x1' })).toThrow();
  });
});

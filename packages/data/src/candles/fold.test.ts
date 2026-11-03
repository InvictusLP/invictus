import { CANDLE_INTERVALS, type CandleInterval } from '@invictus/contracts';
import { compareRatios, createRatio } from '@invictus/core';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { bucketStart } from './buckets.ts';
import { DERIVED_FROM, type DerivedInterval, deriveCandles } from './derive.ts';
import { type Candle, type CandleSwap, candleOf, foldSwaps, mergeCandles } from './fold.ts';
import { secondCandles } from './seconds.ts';

const ratio = fc.integer({ min: 0, max: 5000 }).map((n) => createRatio(BigInt(n), 100n));
// Unique revisions: a swap is one place in the chain's order.
const swaps = fc.uniqueArray(fc.integer({ min: 0, max: 1_000_000 }), { minLength: 1, maxLength: 40 }).chain((revs) =>
  fc.tuple(
    ...revs.map((rev) =>
      fc.record({
        revision: fc.constant(BigInt(rev)),
        time: fc.integer({ min: 1_700_000_000, max: 1_700_000_000 + 3 * 86_400 }),
        price: ratio,
        amount0: fc.bigInt({ min: 0n, max: 10n ** 24n }),
        amount1: fc.bigInt({ min: 0n, max: 10n ** 24n }),
        usd: fc.option(fc.record({ token0: ratio, token1: ratio }), { nil: null }),
      }),
    ),
  ),
) as fc.Arbitrary<CandleSwap[]>;

/** The oracle: one bucket's swaps sorted by revision, read off directly. */
function direct(group: CandleSwap[]): Candle {
  const sorted = [...group].sort((a, b) => (a.revision < b.revision ? -1 : 1));
  const first = sorted[0] as CandleSwap;
  const last = sorted.at(-1) as CandleSwap;
  const cmp = compareRatios;
  const prices = sorted.map((s) => s.price).sort(cmp);
  const withUsd = sorted.filter((s) => s.usd);
  const side = (pick: 'token0' | 'token1') => {
    const values = withUsd.map((s) => s.usd?.[pick] as ReturnType<typeof createRatio>).sort(cmp);
    const open = withUsd[0]?.usd?.[pick];
    const close = withUsd.at(-1)?.usd?.[pick];
    return { open, high: values.at(-1), low: values[0], close };
  };
  return {
    openRev: first.revision,
    closeRev: last.revision,
    quote: { open: first.price, high: prices.at(-1), low: prices[0], close: last.price },
    volume0: sorted.reduce((n, s) => n + s.amount0, 0n),
    volume1: sorted.reduce((n, s) => n + s.amount1, 0n),
    trades: sorted.length,
    usd: withUsd.length
      ? {
          openRev: (withUsd[0] as CandleSwap).revision,
          closeRev: (withUsd.at(-1) as CandleSwap).revision,
          token0: side('token0'),
          token1: side('token1'),
        }
      : null,
    usdCoverage: withUsd.length === 0 ? 'none' : withUsd.length === sorted.length ? 'complete' : 'partial',
  } as Candle;
}

function oracle(all: CandleSwap[], interval: CandleInterval) {
  const groups = new Map<number, CandleSwap[]>();
  for (const s of all)
    groups.set(bucketStart(s.time, interval), [...(groups.get(bucketStart(s.time, interval)) ?? []), s]);
  return [...groups].map(([time, group]) => ({ time, candle: direct(group) })).sort((a, b) => a.time - b.time);
}

describe('fold', () => {
  it('equals the direct fold for every interval, in any order and any batching', () => {
    fc.assert(
      fc.property(
        swaps,
        fc.constantFrom(...CANDLE_INTERVALS),
        fc.integer({ min: 1, max: 7 }),
        fc.infiniteStream(fc.nat()),
        (all, interval, batches, noise) => {
          const shuffled = [...all].sort(() => 0);
          const it = noise[Symbol.iterator]();
          for (let i = shuffled.length - 1; i > 0; i--) {
            const j = (it.next().value as number) % (i + 1);
            [shuffled[i], shuffled[j]] = [shuffled[j] as CandleSwap, shuffled[i] as CandleSwap];
          }
          // Fold each batch alone, then merge the batches' candles per bucket.
          const merged = new Map<number, Candle>();
          for (let b = 0; b < batches; b++) {
            const batch = shuffled.filter((_, i) => i % batches === b);
            for (const { time, candle } of foldSwaps(batch, interval)) {
              const held = merged.get(time);
              merged.set(time, held ? mergeCandles(candle, held) : candle);
            }
          }
          const got = [...merged].map(([time, candle]) => ({ time, candle })).sort((a, b) => a.time - b.time);
          expect(got).toEqual(oracle(all, interval));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('derives 5s, 15s, 30s from 1s and 4h from 1h exactly as a direct fold', () => {
    fc.assert(
      fc.property(swaps, (all) => {
        for (const target of Object.keys(DERIVED_FROM) as DerivedInterval[]) {
          const base = foldSwaps(all, DERIVED_FROM[target]);
          expect(deriveCandles(target, [...base].reverse())).toEqual(foldSwaps(all, target));
        }
        expect(secondCandles(all)).toEqual(foldSwaps(all, '1s'));
      }),
      { numRuns: 200 },
    );
  });

  it('aligns buckets to UTC, a day at 00:00 and 4h at 00, 04, … 20', () => {
    const t = Date.UTC(2026, 10, 3, 13, 59, 59) / 1000;
    expect(new Date(bucketStart(t, '1d') * 1000).toISOString()).toBe('2026-11-03T00:00:00.000Z');
    expect(new Date(bucketStart(t, '4h') * 1000).toISOString()).toBe('2026-11-03T12:00:00.000Z');
    expect(new Date(bucketStart(t, '30s') * 1000).toISOString()).toBe('2026-11-03T13:59:30.000Z');
    expect(() => bucketStart(-1, '1s')).toThrow(RangeError);
  });

  it('gives partial coverage and no USD value to a swap without a quote price, and none when no swap has one', () => {
    const base = { time: 10, price: createRatio(2n, 1n), amount0: 1n, amount1: 2n };
    const usd = { token0: createRatio(2n, 1n), token1: createRatio(1n, 1n) };
    const priced = candleOf({ ...base, revision: 1n, usd });
    const unpriced = candleOf({ ...base, revision: 2n, usd: null });
    expect(mergeCandles(priced, unpriced).usdCoverage).toBe('partial');
    expect(mergeCandles(priced, unpriced).usd?.closeRev).toBe(1n);
    expect(unpriced.usdCoverage).toBe('none');
    expect(unpriced.usd).toBeNull();
    expect(mergeCandles(unpriced, unpriced).usd).toBeNull();
  });

  it('rejects a negative amount', () => {
    expect(() =>
      candleOf({ revision: 1n, time: 0, price: createRatio(1n, 1n), amount0: -1n, amount1: 0n, usd: null }),
    ).toThrow(RangeError);
  });
});

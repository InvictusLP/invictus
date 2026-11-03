import { type Amount, createAmount, createRatio, formatRatio, parseRatio } from '@invictus/core';
import { sqrtPriceToPrice } from '@invictus/protocols';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { reconcile } from './provider.ts';
import { type Anchor, type PricedPool, type PriceRules, tokenPrice } from './token.ts';

const rules: PriceRules = {
  minWeightUsd: createRatio(1000n, 1n),
  outlierFraction: parseRatio('0.1'),
  pegDeviation: parseRatio('0.01'),
  maxRoutes: 512,
  maxAgeS: 60,
};
const usd = (dollars: bigint): Amount => createAmount(dollars * 10n ** 6n, 6);
const NOW = 1_000;
const face = new Map<string, Anchor>([['S', { observedPrice: createRatio(1n, 1n) }]]);
const price = (text: string) => parseRatio(text);

/** token0 X priced in token1 `other`, whose reserve is `otherUsd` dollars (the token nearer the anchor). */
const pool = (id: string, other: string, perX: string, otherUsd: bigint, observedAt = NOW): PricedPool => ({
  id,
  token0: 'X',
  token1: other,
  price: price(perX),
  reserve0: usd(1n),
  reserve1: usd(otherUsd),
  observedAt,
});
const priceOf = (pools: PricedPool[], over: Partial<Parameters<typeof tokenPrice>[0]> = {}) =>
  tokenPrice({ target: 'X', pools, anchors: face, priced: new Map(), rules, now: NOW, ...over });
const shown = (result: ReturnType<typeof tokenPrice>) =>
  result.status === 'exact' ? formatRatio(result.value, 6, 'floor') : result.status;

describe('tokenPrice', () => {
  it('F1: is unavailable with a reason, never zero, when no route reaches a stable', () => {
    const result = priceOf([pool('p', 'Z', '2', 1_000_000n)]);
    expect(result).toMatchObject({ status: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('"value"');
  });

  it('prices a one-hop route in the anchor', () => {
    expect(shown(priceOf([pool('p', 'S', '2', 100_000n)]))).toBe('2.000000');
  });

  it('prices a two-hop route as the product through the intermediate', () => {
    const pools = [pool('p1', 'M', '2', 100_000n), { ...pool('p2', 'S', '3', 100_000n), token0: 'M' }];
    expect(shown(priceOf(pools, { priced: new Map([['M', price('3')]]) }))).toBe('6.000000');
  });

  it('F3: drops a thin pool moved far (bottleneck) and a heavy route far from the median (outlier)', () => {
    const heavy = [pool('a', 'S', '2', 100_000n), pool('b', 'S', '2.02', 100_000n)];
    expect(shown(priceOf([...heavy, pool('thin', 'S', '200', 500n)]))).toBe('2.000000');
    expect(shown(priceOf([...heavy, pool('far', 'S', '3', 5_000n)]))).toBe('2.000000');
  });

  it('F3: a single thin pool moved 100x does not move the price', () => {
    const base = [pool('a', 'S', '2', 100_000n), pool('b', 'S', '2.05', 80_000n), pool('c', 'S', '1.95', 60_000n)];
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 999 }), fc.integer({ min: 1, max: 9 }), (thinUsd, perX) => {
        const before = priceOf([...base, pool('thin', 'S', String(perX), BigInt(thinUsd))]);
        const after = priceOf([...base, pool('thin', 'S', String(perX * 100), BigInt(thinUsd))]);
        expect(after).toEqual(before);
      }),
    );
  });

  it('F4: ends at an anchor within two hops and never reads the target as an intermediate', () => {
    const pools = [pool('p1', 'M', '2', 100_000n), { ...pool('p2', 'S', '3', 100_000n), token0: 'M' }];
    const withTarget = new Map([
      ['M', price('3')],
      ['X', price('999')],
    ]);
    expect(priceOf(pools, { priced: withTarget })).toEqual(priceOf(pools, { priced: new Map([['M', price('3')]]) }));
    const threeHops = [
      pool('p1', 'M', '2', 100_000n),
      { ...pool('p2', 'N', '3', 100_000n), token0: 'M' },
      { ...pool('p3', 'S', '4', 100_000n), token0: 'N' },
    ];
    expect(
      priceOf(threeHops, {
        priced: new Map([
          ['M', price('3')],
          ['N', price('12')],
        ]),
      }).status,
    ).toBe('unavailable');
  });

  it('F2: an anchor off its peg beyond the deviation makes the price disputed with both values', () => {
    const anchors = new Map<string, Anchor>([['S', { observedPrice: price('0.95') }]]);
    expect(priceOf([pool('p', 'S', '2', 100_000n)], { anchors })).toEqual({
      status: 'disputed',
      values: [
        { value: price('2'), source: 'anchor_face' },
        { value: price('1.9'), source: 'anchor_observed' },
      ],
      observedAt: NOW,
    });
  });

  it('F2: an anchor within the deviation stays exact', () => {
    const anchors = new Map<string, Anchor>([['S', { observedPrice: price('0.995') }]]);
    expect(shown(priceOf([pool('p', 'S', '2', 100_000n)], { anchors }))).toBe('2.000000');
  });

  it('is as old as its oldest input and stale once past the bound', () => {
    const result = priceOf([pool('a', 'S', '2', 100_000n, NOW - 10), pool('b', 'S', '2', 100_000n, NOW - 90)]);
    expect(result).toMatchObject({ status: 'stale', observedAt: NOW - 90 });
  });

  it('prices WETH from a recorded pool state exactly', () => {
    const recorded = sqrtPriceToPrice(3876726409386208396353915n, 18, 6);
    const weth: PricedPool = { ...pool('weth-usdc', 'S', '1', 1_000_000n), token0: 'X', price: recorded };
    expect(shown(priceOf([weth]))).toBe('2394.259052');
  });
});

describe('reconcile', () => {
  const ours = { value: price('100'), observedAt: NOW };
  const tolerance = price('0.005');

  it('F5: our price and a provider that differ by more than 0.5% are disputed with both values', () => {
    expect(reconcile(ours, { value: price('100.6'), source: 'dexscreener' }, tolerance)).toEqual({
      status: 'disputed',
      values: [
        { value: price('100'), source: 'own' },
        { value: price('100.6'), source: 'dexscreener' },
      ],
      observedAt: NOW,
    });
  });

  it('F5: a gap within the tolerance leaves ours, and a zero provider price is ignored', () => {
    expect(reconcile(ours, { value: price('100.4'), source: 'dexscreener' }, tolerance).status).toBe('exact');
    expect(reconcile(ours, { value: price('0'), source: 'dexscreener' }, tolerance).status).toBe('exact');
  });
});

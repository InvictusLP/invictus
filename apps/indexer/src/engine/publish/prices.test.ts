import type { Measured } from '@invictus/contracts';
import { type Amount, createAmount, createRatio, formatRatio, parseRatio, type Ratio } from '@invictus/core';
import { type Anchor, type LivePort, type PricedPool, type PriceRules, tokenPrice } from '@invictus/data';
import { describe, expect, it } from 'vitest';
import { createRng } from '../../../tests/sim/rng.ts';
import { buildRouteIndex, dirtyTokens, publishPrices, repriceTokens } from './prices.ts';

const rules: PriceRules = {
  minWeightUsd: createRatio(1000n, 1n),
  outlierFraction: parseRatio('0.1'),
  pegDeviation: parseRatio('0.01'),
  maxRoutes: 512,
  maxAgeS: 60,
};
const NOW = 1_000;
const anchors = new Map<string, Anchor>([['S', { observedPrice: createRatio(1n, 1n) }]]);
const usd = (dollars: bigint): Amount => createAmount(dollars * 10n ** 6n, 6);
const pool = (id: string, token0: string, token1: string, perToken0: string, reserve1Usd = 100_000n): PricedPool => ({
  id,
  token0,
  token1,
  price: parseRatio(perToken0),
  reserve0: usd(100_000n),
  reserve1: usd(reserve1Usd),
  observedAt: NOW,
});
const shown = (price: Measured<Ratio> | undefined) =>
  price?.status === 'exact' ? formatRatio(price.value, 6, 'floor') : price?.status;
const input = (pools: PricedPool[], priced = new Map<string, Ratio>()) => ({
  pools,
  anchors,
  priced,
  rules,
  now: NOW,
});

describe('route index', () => {
  it('finds the tokens a moved pool can change, through one hop or two but not through an anchor', () => {
    const pools = [pool('xm', 'X', 'M', '2'), pool('ms', 'M', 'S', '3'), pool('ys', 'Y', 'S', '5')];
    const index = buildRouteIndex(pools, new Set(['X', 'M', 'Y']), anchors);
    expect([...dirtyTokens(['xm'], index)].sort()).toEqual(['M', 'X']);
    expect([...dirtyTokens(['ms'], index)].sort()).toEqual(['M', 'X']);
    expect([...dirtyTokens(['ys'], index)]).toEqual(['Y']);
    expect([...dirtyTokens(['unknown'], index)]).toEqual([]);
  });

  it('never misses a token: a token outside the dirty set keeps its price when a pool moves', () => {
    const rng = createRng(11);
    const tokens = ['A', 'B', 'C', 'D', 'E', 'S'];
    for (let run = 0; run < 60; run++) {
      const pools: PricedPool[] = [];
      for (let i = 0; i < 3 + rng.int(6); i++) {
        const a = tokens[rng.int(tokens.length)] as string;
        const b = tokens[rng.int(tokens.length)] as string;
        if (a !== b) pools.push(pool(`p${i}`, a, b, String(1 + rng.int(9)), BigInt(2000 + rng.int(200_000))));
      }
      const eager = new Set(tokens.filter((token) => !anchors.has(token)));
      const index = buildRouteIndex(pools, eager, anchors);
      const priced = new Map<string, Ratio>(tokens.map((token) => [token, createRatio(BigInt(1 + rng.int(5)), 1n)]));
      const priceAll = (set: PricedPool[]) =>
        new Map(
          [...eager].map((token) => [
            token,
            tokenPrice({ target: token, pools: set, anchors, priced, rules, now: NOW }),
          ]),
        );
      const before = priceAll(pools);
      for (const moved of pools) {
        const after = priceAll(pools.map((p) => (p.id === moved.id ? { ...p, price: parseRatio('7.5') } : p)));
        const dirty = dirtyTokens([moved.id], index);
        for (const token of eager) if (!dirty.has(token)) expect(after.get(token)).toEqual(before.get(token));
      }
    }
  });
});

describe('repriceTokens', () => {
  it('prices the tokens next to an anchor first so a token behind them goes through their price', () => {
    const pools = [pool('xm', 'X', 'M', '2'), pool('ms', 'M', 'S', '3')];
    const result = repriceTokens(new Set(['X', 'M']), input(pools));
    expect(shown(result.get('M'))).toBe('3.000000');
    expect(shown(result.get('X'))).toBe('6.000000');
  });

  it('prices a token with a direct and a two-hop route on both, whatever order the dirty set is in', () => {
    // Direct: 2 with a thin pool. Two-hop: 1 × 3 = 3 with deep pools, which outweigh the direct one.
    const pools = [
      pool('xs', 'X', 'S', '2', 5_000n),
      pool('xm', 'X', 'M', '1', 200_000n),
      pool('ms', 'M', 'S', '3', 200_000n),
    ];
    for (const dirty of [new Set(['X', 'M']), new Set(['M', 'X'])])
      expect(shown(repriceTokens(dirty, input(pools)).get('X'))).toBe('3.000000');
  });

  it('gives a token with no route an unavailable price with a reason, never zero', () => {
    const result = repriceTokens(new Set(['Z']), input([pool('zq', 'Z', 'Q', '2')]));
    expect(result.get('Z')).toMatchObject({ status: 'unavailable' });
  });
});

describe('publishPrices', () => {
  const recording = () => {
    const trips: { key: string; args: readonly string[] }[][] = [];
    const port: LivePort = {
      run: async () => 0,
      command: async () => 0,
      pipeline: async (calls) => {
        trips.push(
          calls.map((call) => ({
            key: 'keys' in call ? (call.keys[0] as string) : '',
            args: 'args' in call ? call.args : [],
          })),
        );
        return calls.map((call) => ('keys' in call && call.keys[0]?.endsWith(':M:price') ? 1 : 0));
      },
    };
    return { port, trips };
  };
  const prices = () =>
    repriceTokens(new Set(['X', 'M']), input([pool('xm', 'X', 'M', '2'), pool('ms', 'M', 'S', '3')]));

  it('sends each price as exact decimal text under the block and reports only the ones pushed', async () => {
    const { port, trips } = recording();
    expect(await publishPrices(port, 'local', prices(), 123, 10)).toEqual(['M']);
    const m = trips.flat().find(({ key }) => key.endsWith(':M:price'));
    expect(JSON.parse(m?.args[1] as string)).toEqual({
      rev: 123,
      price: { status: 'exact', value: `3.${'0'.repeat(36)}`, observedAt: NOW },
    });
    expect(m?.args[2]).toBe('123');
  });

  it('makes one round trip per batch, not one per token', async () => {
    const all = prices();
    const whole = recording();
    await publishPrices(whole.port, 'local', all, 1, 100);
    expect(whole.trips).toHaveLength(1);
    expect(whole.trips[0]).toHaveLength(all.size);
    const split = recording();
    await publishPrices(split.port, 'local', all, 1, 1);
    expect(split.trips).toHaveLength(all.size);
  });
});

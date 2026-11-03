import type { Measured } from '@invictus/contracts';
import {
  type Amount,
  compareRatios,
  createRatio,
  divideRatios,
  multiplyRatios,
  type Ratio,
  subtractRatios,
} from '@invictus/core';
import { amountUsd } from '../value/usd.ts';
import { type Weighted, weightedMedian } from './median.ts';

/** A pool as the price needs it: token keys (see `assetKey`), the price of token0 in token1 and the reserves. */
export type PricedPool = Readonly<{
  id: string;
  token0: string;
  token1: string;
  /** Whole token1 per whole token0, as `sqrtPriceToPrice` gives. */
  price: Ratio;
  reserve0: Amount;
  reserve1: Amount;
  /** Unix seconds of the watermark or read the state rests on. */
  observedAt: number;
}>;

/** A trusted stable anchor, valued at face (1 USD) unless its own pools put it off the peg. */
export type Anchor = Readonly<{ observedPrice: Ratio }>;

/** Thresholds, all from settings through the caller. */
export type PriceRules = Readonly<{
  /** Routes whose thinnest pool is worth less than this (USD) are dropped. */
  minWeightUsd: Ratio;
  /** Routes further than this fraction from the first median are dropped (0.1 for 10%). */
  outlierFraction: Ratio;
  /** Largest tolerated distance of an anchor from 1 USD, as a fraction. */
  pegDeviation: Ratio;
  /** The heaviest routes kept per token. */
  maxRoutes: number;
  /** A price older than this many seconds is stale. */
  maxAgeS: number;
}>;

type Route = Weighted & Readonly<{ anchor: string; observedAt: number }>;

const ONE = createRatio(1n, 1n);
const TWO = createRatio(2n, 1n);

function side(pool: PricedPool, token: string) {
  if (token === pool.token0)
    return { other: pool.token1, per: pool.price, reserve: pool.reserve0, otherReserve: pool.reserve1 };
  if (token === pool.token1)
    return {
      other: pool.token0,
      per: pool.price.numerator > 0n ? divideRatios(ONE, pool.price) : pool.price,
      reserve: pool.reserve1,
      otherReserve: pool.reserve0,
    };
  return undefined;
}

function minRatio(a: Ratio, b: Ratio): Ratio {
  return compareRatios(a, b) <= 0 ? a : b;
}

function median(routes: readonly Route[], rules: PriceRules): { price: Ratio; kept: Route[] } | undefined {
  const heavy = routes
    .filter((route) => compareRatios(route.weight, rules.minWeightUsd) >= 0)
    .sort((a, b) => compareRatios(b.weight, a.weight) || (a.id < b.id ? -1 : 1))
    .slice(0, rules.maxRoutes);
  const first = weightedMedian(heavy);
  if (!first) return undefined;
  const kept = heavy.filter((route) => {
    const gap = subtractRatios(route.value, first.value);
    const distance = gap.numerator < 0n ? createRatio(-gap.numerator, gap.denominator) : gap;
    return compareRatios(distance, multiplyRatios(rules.outlierFraction, first.value)) <= 0;
  });
  const price = weightedMedian(kept);
  return price && { price: price.value, kept };
}

/**
 * Routes of at most two hops from `target` to an anchor, as a list. A one-hop route is the pool (target, anchor); a
 * two-hop route is (target, M) and (M, anchor) with M neither an anchor nor the target, so a route never loops and
 * never reads the target's own price. A pool's weight is twice the USD worth of its reserve of the token nearer the
 * anchor; a route weighs its thinnest pool. `priced` holds the USD prices of intermediates M. Pools: p; routes: O(p²)
 * worst case, bounded by `maxRoutes` after the sort.
 */
function routesOf(
  target: string,
  pools: readonly PricedPool[],
  anchorPrice: (anchor: string) => Ratio | undefined,
  priced: ReadonlyMap<string, Ratio>,
): Route[] {
  const routes: Route[] = [];
  const byToken = new Map<string, PricedPool[]>();
  for (const pool of pools)
    for (const token of [pool.token0, pool.token1]) byToken.set(token, [...(byToken.get(token) ?? []), pool]);

  for (const first of byToken.get(target) ?? []) {
    const a = side(first, target);
    if (!a || a.per.numerator <= 0n) continue;
    const direct = anchorPrice(a.other);
    if (direct) {
      routes.push({
        id: first.id,
        value: multiplyRatios(a.per, direct),
        weight: multiplyRatios(TWO, amountUsd(a.otherReserve, direct)),
        anchor: a.other,
        observedAt: first.observedAt,
      });
      continue;
    }
    const middlePrice = priced.get(a.other);
    if (!middlePrice || a.other === target) continue;
    for (const second of byToken.get(a.other) ?? []) {
      if (second.id === first.id) continue;
      const b = side(second, a.other);
      const end = b && anchorPrice(b.other);
      if (!b || !end || b.per.numerator <= 0n) continue;
      routes.push({
        id: `${first.id}/${second.id}`,
        value: multiplyRatios(multiplyRatios(a.per, b.per), end),
        weight: minRatio(
          multiplyRatios(TWO, amountUsd(a.otherReserve, middlePrice)),
          multiplyRatios(TWO, amountUsd(b.otherReserve, end)),
        ),
        anchor: b.other,
        observedAt: Math.min(first.observedAt, second.observedAt),
      });
    }
  }
  return routes;
}

function offPeg(anchor: Anchor, rules: PriceRules): boolean {
  const gap = subtractRatios(anchor.observedPrice, ONE);
  const distance = gap.numerator < 0n ? createRatio(-gap.numerator, gap.denominator) : gap;
  return compareRatios(distance, rules.pegDeviation) > 0;
}

/**
 * The USD price of `target`: the weighted median of its routes after the bottleneck and outlier rules. A price is
 * `unavailable` with a reason when no route survives, never zero. When a surviving route ends at an anchor beyond its
 * peg deviation the price is `disputed`, with the value at face and the value at the anchor's observed price. The
 * price is as old as its oldest input and `stale` once older than `maxAgeS` at `now`.
 */
export function tokenPrice(input: {
  target: string;
  pools: readonly PricedPool[];
  anchors: ReadonlyMap<string, Anchor>;
  /** USD prices of intermediate tokens, from an earlier layer. */
  priced: ReadonlyMap<string, Ratio>;
  rules: PriceRules;
  now: number;
}): Measured<Ratio> {
  const { target, pools, anchors, priced, rules, now } = input;
  const atFace = median(
    routesOf(target, pools, (anchor) => (anchors.has(anchor) ? ONE : undefined), priced),
    rules,
  );
  if (!atFace)
    return { status: 'unavailable', reason: 'no route of two hops or fewer to a stable anchor with enough liquidity' };
  const observedAt = Math.min(...atFace.kept.map((route) => route.observedAt));
  const off = atFace.kept.some((route) => {
    const anchor = anchors.get(route.anchor);
    return anchor !== undefined && offPeg(anchor, rules);
  });
  if (off) {
    const observed = median(
      routesOf(target, pools, (anchor) => anchors.get(anchor)?.observedPrice, priced),
      rules,
    );
    if (!observed)
      return { status: 'unavailable', reason: 'a stable anchor is off its peg and its observed price has no route' };
    return {
      status: 'disputed',
      values: [
        { value: atFace.price, source: 'anchor_face' },
        { value: observed.price, source: 'anchor_observed' },
      ],
      observedAt,
    };
  }
  return now - observedAt > rules.maxAgeS
    ? { status: 'stale', value: atFace.price, observedAt }
    : { status: 'exact', value: atFace.price, observedAt };
}

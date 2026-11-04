import type { Measured } from '@invictus/contracts';
import type { InvictusEnv } from '@invictus/contracts/internal';
import type { Ratio } from '@invictus/core';
import {
  type Anchor,
  type LivePort,
  type PricedPool,
  type PriceRules,
  publishTokenPrice,
  tokenPrice,
} from '@invictus/data';
import { priceText } from '../candles/ingest.ts';

/** For each pool, the tokens whose price can depend on it. */
export type RouteIndex = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Which tokens a pool's move can change: a token's routes use the pools that hold it and, for two hops, the pools that
 * hold a token it is paired with that is not an anchor. Built once per change of the pool set. With P(t) the pools
 * holding t, the cost is O(|pools| + Σ over the tokens and their pools of (1 + |P(paired token)|)), so a flush finds
 * its dirty tokens in O(moved pools) instead of scanning every token.
 */
export function buildRouteIndex(
  pools: readonly PricedPool[],
  tokens: ReadonlySet<string>,
  anchors: ReadonlyMap<string, Anchor>,
): RouteIndex {
  const byToken = new Map<string, PricedPool[]>();
  for (const pool of pools)
    for (const token of [pool.token0, pool.token1]) {
      const held = byToken.get(token);
      if (held) held.push(pool);
      else byToken.set(token, [pool]);
    }
  const index = new Map<string, Set<string>>();
  const add = (pool: PricedPool, token: string) => index.set(pool.id, (index.get(pool.id) ?? new Set()).add(token));
  for (const token of tokens)
    for (const first of byToken.get(token) ?? []) {
      add(first, token);
      const other = first.token0 === token ? first.token1 : first.token0;
      if (anchors.has(other)) continue;
      for (const second of byToken.get(other) ?? []) add(second, token);
    }
  return index;
}

/** The tokens to reprice after the given pools moved. */
export function dirtyTokens(moved: Iterable<string>, index: RouteIndex): Set<string> {
  const dirty = new Set<string>();
  for (const pool of moved) for (const token of index.get(pool) ?? []) dirty.add(token);
  return dirty;
}

const hasValue = (price: Measured<Ratio>): price is Extract<Measured<Ratio>, { value: Ratio }> =>
  price.status === 'exact' || price.status === 'stale';

/** A price as it goes on the wire: its figures as exact decimal text. */
function wire(price: Measured<Ratio>): Measured<string> {
  switch (price.status) {
    case 'exact':
    case 'stale':
      return { ...price, value: priceText(price.value) };
    case 'provisional':
      return { ...price, value: priceText(price.value) };
    case 'disputed': {
      const [a, b] = price.values;
      return {
        ...price,
        values: [
          { ...a, value: priceText(a.value) },
          { ...b, value: priceText(b.value) },
        ],
      };
    }
    case 'unavailable':
      return price;
  }
}

export type PriceInput = Readonly<{
  /** The pools as of the flush, with their reserves. */
  pools: readonly PricedPool[];
  anchors: ReadonlyMap<string, Anchor>;
  /**
   * The USD prices already known of tokens that may be an intermediate. A pool that did not move is as current as the
   * chain's watermark, so the price built on it is too; the dirty ones are repriced here.
   */
  priced: ReadonlyMap<string, Ratio>;
  rules: PriceRules;
  /** Unix seconds. */
  now: number;
}>;

/**
 * Reprices the dirty tokens in two layers: first the tokens with a route straight to an anchor, priced on those routes;
 * then every dirty token on all its routes, with the first layer's prices (a snapshot, so the order does not matter) as
 * its intermediates. A token with no route is `unavailable`, never zero.
 */
export function repriceTokens(dirty: ReadonlySet<string>, input: PriceInput): Map<string, Measured<Ratio>> {
  const result = new Map<string, Measured<Ratio>>();
  const priced = new Map(input.priced);
  // A dirty token's old price is not an intermediate: it may have lost the route that gave it.
  for (const token of dirty) priced.delete(token);
  const compute = (token: string, known: ReadonlyMap<string, Ratio>) =>
    tokenPrice({
      target: token,
      pools: input.pools,
      anchors: input.anchors,
      priced: known,
      rules: input.rules,
      now: input.now,
    });
  for (const token of dirty) {
    const price = compute(token, new Map());
    if (price.status === 'unavailable') continue;
    result.set(token, price);
    if (hasValue(price)) priced.set(token, price.value);
  }
  const layerOne = new Map(priced);
  for (const token of dirty) result.set(token, compute(token, layerOne));
  return result;
}

/**
 * Publishes the prices of the dirty tokens under the block the flush ended on, once the flush has committed. A price
 * that did not change is not pushed again. Returns the tokens whose price was pushed.
 */
export async function publishPrices(
  port: LivePort,
  env: InvictusEnv,
  prices: ReadonlyMap<string, Measured<Ratio>>,
  block: number,
): Promise<string[]> {
  const pushed: string[] = [];
  for (const [token, price] of prices)
    if (await publishTokenPrice(port, env, token, block, wire(price))) pushed.push(token);
  return pushed;
}

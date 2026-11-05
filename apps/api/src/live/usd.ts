import type { Measured } from '@invictus/contracts';
import { type InvictusEnv, tokenPriceKey, tokenPriceTopicPayload } from '@invictus/contracts/internal';
import { formatRatio, parseRatio } from '@invictus/core';
import { usdPrices } from '@invictus/data';
import { sqrtPriceToPrice } from '@invictus/protocols';
import type { Redis } from 'ioredis';
import type pg from 'pg';

/** What a tick pool's USD price needs besides its state: which token is the quote and the decimals of both. */
export type UsdModel = {
  /** The id of the quote token, whose USD price the token's topic carries. */
  readonly quoteToken: string;
  readonly quoteIsToken0: boolean;
  readonly decimals0: number;
  readonly decimals1: number;
};

/** The inputs of one pool's USD price, as the hub last saw them. */
export type UsdInputs = {
  /** The pool's `sqrtPrice` field as text; undefined until a producer publishes it. */
  sqrtPrice: string | undefined;
  quote: Measured<string> | undefined;
};

const unavailable = (reason: string): Measured<string> => ({ status: 'unavailable', reason });

/**
 * The USD price of the pool's base token: its price in the quote token (from the pool's `sqrtPrice`) times the quote
 * token's USD price, to `places` decimals toward zero. It is as old and as fresh as the quote price; without either
 * input it is `unavailable` with a reason, never zero. Exact arithmetic, O(1).
 */
export function poolPriceUsd(model: UsdModel | undefined, inputs: UsdInputs, places: number): Measured<string> {
  if (!model) return unavailable('the pool has no token price to value it with');
  if (inputs.sqrtPrice === undefined) return unavailable('the pool price is not published yet');
  const { quote } = inputs;
  if (!quote) return unavailable('the quote token has no price yet');
  if (quote.status !== 'exact' && quote.status !== 'stale')
    return unavailable(quote.status === 'unavailable' ? quote.reason : `the quote token price is ${quote.status}`);
  if (!/^[0-9]{1,78}$/.test(inputs.sqrtPrice)) return unavailable('the published pool price is not a number');
  const sqrt = BigInt(inputs.sqrtPrice);
  if (sqrt <= 0n) return unavailable('the pool price is not positive');
  const prices = usdPrices(sqrtPriceToPrice(sqrt, model.decimals0, model.decimals1), {
    side: model.quoteIsToken0 ? 'token0' : 'token1',
    price: { status: 'exact', value: parseRatio(quote.value), observedAt: quote.observedAt },
  });
  if (!prices) return unavailable('the base token cannot be valued from this pool price');
  const base = model.quoteIsToken0 ? prices.token1 : prices.token0;
  return { status: quote.status, value: formatRatio(base, places, 'toward-zero'), observedAt: quote.observedAt };
}

const MODEL = `
SELECT pc.quote_token_id::text AS quote_token, pc.quote_token_id = p.token0_id AS quote_is_token0,
       t0.decimals AS decimals0, t1.decimals AS decimals1
FROM market.pools p
JOIN market.pool_cards pc ON pc.pool_id = p.pool_id
JOIN asset.tokens t0 ON t0.token_id = p.token0_id
JOIN asset.tokens t1 ON t1.token_id = p.token1_id
WHERE p.pool_id = $1 AND p.family = 'tick' AND pc.quote_token_id IN (p.token0_id, p.token1_id) AND t0.decimals IS NOT NULL AND t1.decimals IS NOT NULL`;

/** The model of a tick pool, or undefined for another family or a token without decimals. One indexed read. */
export async function readUsdModel(db: Pick<pg.Pool, 'query'>, poolId: string): Promise<UsdModel | undefined> {
  const { rows } = await db.query<{
    quote_token: string;
    quote_is_token0: boolean;
    decimals0: number;
    decimals1: number;
  }>(MODEL, [poolId]);
  const row = rows[0];
  return (
    row && {
      quoteToken: row.quote_token,
      quoteIsToken0: row.quote_is_token0,
      decimals0: row.decimals0,
      decimals1: row.decimals1,
    }
  );
}

/** A token price as a producer writes it; undefined for anything else. */
const parseTokenPrice = (value: unknown): Measured<string> | undefined => {
  const parsed = tokenPriceTopicPayload.shape.price.safeParse(value);
  return parsed.success ? parsed.data : undefined;
};

/** The price a token's topic last carried, as Redis holds it; undefined when none was published. */
export async function readTokenPrice(
  redis: Redis,
  env: InvictusEnv,
  token: string,
): Promise<Measured<string> | undefined> {
  const text = await redis.hget(tokenPriceKey(env, token), 'price');
  try {
    return text === null ? undefined : parseTokenPrice(JSON.parse(text));
  } catch {
    return undefined;
  }
}

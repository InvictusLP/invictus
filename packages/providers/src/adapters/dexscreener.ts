import { type ChainSlug, divideRatios, formatRatio, parseRatio } from '@invictus/core';
import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';

const BASE = 'https://api.dexscreener.com/tokens/v1';
const PRICE_DECIMALS = 18;
const MAX_PAIRS = 30;

const decimalText = z.string().regex(/^\d{1,30}(\.\d{1,30})?$/);
const side = z.object({ address: z.string().max(100) });
const pair = z.object({
  baseToken: side,
  quoteToken: side,
  priceUsd: decimalText.optional(),
  priceNative: decimalText.optional(),
  liquidity: z.object({ usd: z.number().nonnegative() }).optional(),
});
const pairs = z.array(pair).max(MAX_PAIRS);

export type PriceAnswer = { priceUsd: string };

/** EVM addresses differ by case only; a Solana mint is exact. */
const same = (chain: ChainSlug, left: string, right: string): boolean =>
  chain === 'solana' ? left === right : left.toLowerCase() === right.toLowerCase();

/**
 * The token's price in US dollars from DexScreener, for a cross-check. The token is found by its address on either
 * side of a pair, never by position; the deepest pair that prices it wins. A token on the quote side is priced from
 * the pair's two prices, exactly.
 */
export const dexscreenerPrice = async (
  deps: Deps,
  chain: ChainSlug,
  address: string,
): Promise<Answered<PriceAnswer>> => {
  const fetched = await callJson(deps, `${BASE}/${chain}/${encodeURIComponent(address)}`, pairs);
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const priced = fetched.body.flatMap((p) => {
    if (p.priceUsd === undefined || parseRatio(p.priceUsd).numerator === 0n) return [];
    const liquidity = p.liquidity?.usd ?? 0;
    if (same(chain, p.baseToken.address, address)) return [{ liquidity, priceUsd: p.priceUsd }];
    const native = p.priceNative === undefined ? undefined : parseRatio(p.priceNative);
    if (!same(chain, p.quoteToken.address, address) || native === undefined || native.numerator === 0n) return [];
    const price = formatRatio(divideRatios(parseRatio(p.priceUsd), native), PRICE_DECIMALS, 'floor');
    return [{ liquidity, priceUsd: price }];
  });
  const best = priced.reduce<(typeof priced)[number] | undefined>(
    (top, p) => (top === undefined || p.liquidity > top.liquidity ? p : top),
    undefined,
  );
  if (best === undefined) return { reading: { unavailable: 'no pair prices the token' }, cost: 1 };
  return { reading: { value: { priceUsd: best.priceUsd }, source: 'dexscreener', observedAt: deps.now() }, cost: 1 };
};

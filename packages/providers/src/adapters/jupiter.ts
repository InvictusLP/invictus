import { z } from 'zod';
import { type Answered, callJson, type Deps } from './call.ts';
import type { PriceAnswer } from './dexscreener.ts';

const BASE = 'https://lite-api.jup.ag/tokens/v2/search';
const MAX_TOKENS = 20;

const token = z.object({
  id: z.string().max(100),
  // Both are nullable in the provider's answer; null is read as absent.
  launchpad: z.string().min(1).max(80).nullish(),
  createdAt: z.iso.datetime({ offset: true }).nullish(),
});
const answer = z.array(token).max(MAX_TOKENS);

/** What Jupiter knows of a Solana token: when it was created (Unix seconds) and the launchpad it came from. */
export type JupiterToken = { createdAt?: number; launchpad?: string };

/**
 * Jupiter's token search for one mint. The token is the entry whose id is the mint, exactly: a search also returns
 * lookalikes. The creation time is the token's own: a pool's creation time is never reported as the token's. A figure it
 * does not give is left out.
 */
export const jupiterToken = async (deps: Deps, mint: string): Promise<Answered<JupiterToken>> => {
  const fetched = await callJson(deps, `${BASE}?query=${encodeURIComponent(mint)}`, answer);
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const found = fetched.body.find((t) => t.id === mint);
  if (found === undefined) return { reading: { unavailable: 'token not known to the provider' }, cost: 1 };
  const value: JupiterToken = {
    ...(found.createdAt == null ? {} : { createdAt: Math.floor(Date.parse(found.createdAt) / 1000) }),
    ...(found.launchpad == null ? {} : { launchpad: found.launchpad }),
  };
  if (Object.keys(value).length === 0)
    return { reading: { unavailable: 'provider has no figure for the token' }, cost: 1 };
  return { reading: { value, source: 'jupiter', observedAt: deps.now() }, cost: 1 };
};

const PRICE_URL = 'https://lite-api.jup.ag/price/v3';
const NUMBER = /^(\d{1,30})(?:\.(\d{1,40}))?(?:[eE]([+-]?\d{1,2}))?$/;
const prices = z
  .record(z.string().max(100), z.object({ usdPrice: z.string().regex(NUMBER) }))
  .refine((r) => Object.keys(r).length <= 1);

/** A JSON number's text as plain decimal text, exactly: `1.2e-7` is `0.00000012`. Undefined for an exponent out of bounds. */
const plainDecimal = (text: string): string | undefined => {
  const [, whole = '', fraction = '', exponent = '0'] = NUMBER.exec(text) ?? [];
  const exp = Number(exponent);
  if (Math.abs(exp) > 40) return undefined;
  const digits = `${whole}${fraction}`;
  const point = whole.length + exp;
  const plain =
    point <= 0
      ? `0.${'0'.repeat(-point)}${digits}`
      : point >= digits.length
        ? `${digits}${'0'.repeat(point - digits.length)}`
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return plain.replace(/^0+(?=\d)/, '');
};

/**
 * Jupiter's price in US dollars for one Solana mint, as the decimal text the provider wrote (never a binary float). A
 * mint it does not price is absent from its answer, which is unavailable, never zero.
 */
export const jupiterPrice = async (deps: Deps, mint: string): Promise<Answered<PriceAnswer>> => {
  const fetched = await callJson(deps, `${PRICE_URL}?ids=${encodeURIComponent(mint)}`, prices, { numbersAsText: true });
  if ('unavailable' in fetched) return { reading: { unavailable: fetched.unavailable }, cost: 1 };
  const text = fetched.body[mint]?.usdPrice;
  const priceUsd = text === undefined ? undefined : plainDecimal(text);
  if (priceUsd === undefined || /^[0.]*$/.test(priceUsd))
    return { reading: { unavailable: 'provider has no price for the token' }, cost: 1 };
  return { reading: { value: { priceUsd }, source: 'jupiter', observedAt: deps.now() }, cost: 1 };
};

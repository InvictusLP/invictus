import type { SwapQuoteQuery } from '@invictus/contracts';
import { amountOut, quoteSwap } from '@invictus/protocols';
import { describe, expect, it } from 'vitest';
import { NoQuote, type SwapQuoteRow, swapQuote } from './swap-quote.ts';

const Q96 = 1n << 96n;
const NOW = 1_000_000;
const POINTS = [
  { tick: -60_000, net: '1000000000000000000' },
  { tick: 60_000, net: '-1000000000000000000' },
];
const row: SwapQuoteRow = {
  family: 'tick',
  curve: null,
  caip2: 'eip155:8453',
  protocol: 'uniswap',
  variant: 'v3',
  fee_ppb: '3000000',
  sqrt_price: Q96.toString(),
  tick: 0,
  liquidity: '1000000000000000000',
  reserve0: null,
  reserve1: null,
  state_at: String(NOW - 2),
  base_is_token0: true,
  depth_state: 'exact',
  depth_reason: null,
  grid: 'ticks',
  points: POINTS,
  base_address: Buffer.alloc(20, 1),
  base_symbol: 'AAA',
  base_name: 'Token A',
  base_logo: null,
  base_decimals: 18,
  base_trust: 'trusted',
  base_category: 'mid',
  base_price: '2',
  base_price_state: 'exact',
  base_price_reason: null,
  base_price_at: String(NOW - 1),
  quote_address: Buffer.alloc(20, 2),
  quote_symbol: 'BBB',
  quote_name: 'Token B',
  quote_logo: null,
  quote_decimals: 18,
  quote_trust: 'unknown',
  quote_price: null,
  quote_price_state: null,
  quote_price_reason: 'no price yet',
  quote_price_at: null,
};
const query: SwapQuoteQuery = {
  sell: 'base',
  counter: 'quote',
  amount: '1000000000000000',
  slippage: 'auto',
  speed: 'standard',
} as const;
const settings = {
  fresh: { now: NOW, staleAfter: 60 },
  places: 8,
  autoSlippagePercent: { pegged: '0.1', high: '0.5', mid: '1', low: '2', micro: '5', fresh: '5' },
  ttlSeconds: 5,
};
const quote = (over: Partial<SwapQuoteRow> = {}, q: Partial<SwapQuoteQuery> = {}) =>
  swapQuote({ ...row, ...over }, { ...query, ...q }, ['pool'], settings);

describe('swapQuote', () => {
  it('gives the pool math to the wei, at the category slippage', () => {
    const oracle = quoteSwap(
      { sqrtPrice: Q96, tick: 0, liquidity: 10n ** 18n },
      POINTS.map((p) => ({ tick: p.tick, liquidityNet: BigInt(p.net) })),
      3000,
      true,
      10n ** 15n,
      4295128740n,
    );
    const answer = quote();
    expect(answer.receives.units).toBe(oracle.amountOut.toString());
    expect(answer.pays.units).toBe('1000000000000000');
    expect(answer.minimum).toBe(((oracle.amountOut * 99n) / 100n).toString());
    expect(answer).toMatchObject({ slippagePercent: '1', slippageAuto: true, category: 'mid', routes: 1 });
    expect(answer.unverified).toEqual(['receives']);
    expect(answer.expiresAt).toBe(NOW + 5);
    expect(answer.asOf).toBe(NOW - 2);
  });

  it('values what has a price and leaves the rest unavailable with a reason', () => {
    const answer = quote();
    expect(answer.pays.valueUsd).toMatchObject({ status: 'exact', value: '0.00200000' });
    expect(answer.receives.valueUsd).toMatchObject({ status: 'unavailable', reason: 'no price yet' });
    expect(answer.fees.networkUsd.status).toBe('unavailable');
    expect(answer.fees.swapFeePercent).toBe('0.3000');
  });

  it('keeps an explicit slippage and sells the quote side the other way round', () => {
    const answer = quote({ base_is_token0: false }, { sell: 'quote', slippage: '0.5' });
    expect(answer).toMatchObject({ slippagePercent: '0.5', slippageAuto: false });
    expect(answer.pays.token.symbol).toBe('BBB');
    expect(BigInt(answer.minimum)).toBeLessThan(BigInt(answer.receives.units));
  });

  it('measures impact in the seller price orientation in both directions', () => {
    // At price 1 with liquidity 1e18, 0.1 tokens less the 0.3% fee moves the
    // seller's price to 1 / 1.0997² in either direction.
    for (const sell of ['base', 'quote'] as const) {
      expect(quote({}, { sell, amount: '100000000000000000' }).priceImpactPercent).toEqual({
        status: 'exact',
        value: '17.3102',
        observedAt: NOW - 2,
      });
    }
  });

  it('classifies empty liquidity as a data error and a tiny input as a request error', () => {
    expect(() => quote({ points: [], liquidity: '0' })).toThrow(
      expect.objectContaining({ kind: 'data', message: expect.stringContaining('liquidity') }),
    );
    expect(() => quote({}, { amount: '1' })).toThrow(
      expect.objectContaining({ kind: 'request', message: expect.stringContaining('too small') }),
    );
  });

  it('refuses what it cannot vouch for', () => {
    const request = (q: Partial<SwapQuoteQuery>) => () => quote({}, q);
    expect(request({ pay: 'native' })).toThrow(NoQuote);
    expect(request({ counter: 'native' })).toThrow(NoQuote);
    expect(request({ amount: '0' })).toThrow('above zero');
    expect(request({ amount: '1' })).toThrow('too small');
    expect(() => quote({ family: 'bin' })).toThrow('no tick grid');
    for (const family of ['tick', 'reserve'] as const)
      expect(() =>
        quote({ family, caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', protocol: 'raydium', variant: 'clmm' }),
      ).toThrow('Solana pools');
    expect(() => quote({ base_category: null })).toThrow('category');
    expect(() => quote({ state_at: null })).toThrow('state');
    expect(() => quote({ depth_state: 'unavailable', depth_reason: 'too-many-points' })).toThrow('too-many-points');
    expect(() => quote({ fee_ppb: '3000500' })).toThrow('fee');
    expect(() => quote({}, { amount: (10n ** 30n).toString() })).toThrow('liquidity');
    expect(() => swapQuote(row, query, ['jupiter'], settings)).toThrow('pool source');
  });

  describe('a constant-product pool', () => {
    const reserve = {
      family: 'reserve',
      depth_state: null,
      grid: null,
      points: null,
      sqrt_price: null,
      tick: null,
      liquidity: null,
    };
    const pool = { ...reserve, reserve0: (10n ** 21n).toString(), reserve1: (4n * 10n ** 21n).toString() };

    it("gives the pair's own getAmountOut to the wei, selling either token", () => {
      expect(quote(pool, { amount: '1000000000000000000' }).receives.units).toBe(
        amountOut(10n ** 18n, 10n ** 21n, 4n * 10n ** 21n, 3_000_000n).toString(),
      );
      const reversed = quote(pool, { sell: 'quote', amount: '1000000000000000000' });
      expect(reversed.receives.units).toBe(amountOut(10n ** 18n, 4n * 10n ** 21n, 10n ** 21n, 3_000_000n).toString());
      expect(reversed.pays.token.symbol).toBe('BBB');
    });

    it('swaps against token1 first when the pool price base is token1', () => {
      const answer = quote({ ...pool, base_is_token0: false }, { amount: '1000000000000000000' });
      expect(answer.receives.units).toBe(amountOut(10n ** 18n, 4n * 10n ** 21n, 10n ** 21n, 3_000_000n).toString());
    });

    it('measures the impact as the spot price moving once the input less the fee is in', () => {
      // Equal reserves, an input of the whole reserve: the spot price goes from 1 to about 0.2508.
      const even = { ...reserve, reserve0: (10n ** 21n).toString(), reserve1: (10n ** 21n).toString() };
      expect(quote(even, { amount: (10n ** 21n).toString() }).priceImpactPercent).toMatchObject({
        status: 'exact',
        value: '74.9248',
      });
      expect(quote(pool, { amount: (10n ** 18n).toString() }).priceImpactPercent).toMatchObject({ value: '0.1991' });
    });

    it('refuses a pool on the stable curve rather than quote it as constant product', () => {
      expect(() => quote({ ...pool, curve: 'stable' })).toThrow('stable-curve pool is not quoted');
    });

    it('refuses missing or empty reserves and an input too small to pay out', () => {
      expect(() => quote(reserve)).toThrow('reserves are not stored');
      expect(() => quote({ ...reserve, reserve0: '0', reserve1: '5' })).toThrow('no reserve');
      expect(() => quote(pool, { sell: 'quote', amount: '1' })).toThrow('too small');
    });
  });
});

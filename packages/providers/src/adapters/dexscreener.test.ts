import { describe, expect, it } from 'vitest';
import { fakeDeps, fixture } from '../../tests/fakes/fetch.ts';
import { dexscreenerPrice } from './dexscreener.ts';

const pair = (base: string, quote: string, priceUsd: string, priceNative: string, liquidity: number) => ({
  baseToken: { address: base },
  quoteToken: { address: quote },
  priceUsd,
  priceNative,
  liquidity: { usd: liquidity },
});

describe('dexscreenerPrice', () => {
  it('reads the price of a base-side token', async () => {
    const deps = fakeDeps({ body: fixture('dexscreener-tokens-v1-base') });
    const { reading, cost } = await dexscreenerPrice(deps, 'base', '0x07b3d902783c3c12b077508c3b5c00113d1291d0');
    expect(deps.urls).toEqual([
      'https://api.dexscreener.com/tokens/v1/base/0x07b3d902783c3c12b077508c3b5c00113d1291d0',
    ]);
    expect(cost).toBe(1);
    expect(reading).toEqual({ value: { priceUsd: '0.01882' }, source: 'dexscreener', observedAt: 1_793_000_000 });
  });

  it('matches a Solana mint exactly', async () => {
    const mint = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
    const { reading } = await dexscreenerPrice(
      fakeDeps({ body: fixture('dexscreener-tokens-v1-solana') }),
      'solana',
      mint,
    );
    expect(reading).toMatchObject({ value: { priceUsd: '0.2800' } });
    const other = await dexscreenerPrice(
      fakeDeps({ body: fixture('dexscreener-tokens-v1-solana') }),
      'solana',
      mint.toLowerCase(),
    );
    expect(other.reading).toEqual({ unavailable: 'no pair prices the token' });
  });

  it('prices a quote-side token by address, not by position, exactly', async () => {
    // 1 BASE = 0.5 QUOTE and 1 BASE = $2, so 1 QUOTE = $4.
    const body = JSON.stringify([pair('0xBASE', '0xQuote', '2', '0.5', 10)]);
    const { reading } = await dexscreenerPrice(fakeDeps({ body }), 'base', '0xquote');
    expect(reading).toMatchObject({ value: { priceUsd: '4.000000000000000000' } });
  });

  it('takes the deepest pair', async () => {
    const body = JSON.stringify([pair('0xa', '0xb', '1', '1', 5), pair('0xa', '0xc', '1.5', '1', 50)]);
    const { reading } = await dexscreenerPrice(fakeDeps({ body }), 'base', '0xA');
    expect(reading).toMatchObject({ value: { priceUsd: '1.5' } });
  });

  it('has no price for a pair without one, a zero price, or a zero native price on the quote side', async () => {
    const body = JSON.stringify([
      { baseToken: { address: '0xa' }, quoteToken: { address: '0xb' } },
      pair('0xa', '0xb', '0', '1', 5),
      pair('0xc', '0xa', '3', '0', 5),
    ]);
    const { reading } = await dexscreenerPrice(fakeDeps({ body }), 'base', '0xa');
    expect(reading).toEqual({ unavailable: 'no pair prices the token' });
  });

  it('refuses a malformed price and an oversized list', async () => {
    const bad = JSON.stringify([pair('0xa', '0xb', '1e-7', '1', 5)]);
    expect((await dexscreenerPrice(fakeDeps({ body: bad }), 'base', '0xa')).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
    const many = JSON.stringify(Array.from({ length: 31 }, () => pair('0xa', '0xb', '1', '1', 5)));
    expect((await dexscreenerPrice(fakeDeps({ body: many }), 'base', '0xa')).reading).toEqual({
      unavailable: 'answer has an unexpected shape',
    });
  });

  it('reports a rate limit as unavailable', async () => {
    const { reading } = await dexscreenerPrice(fakeDeps({ status: 429 }), 'base', '0xa');
    expect(reading).toEqual({ unavailable: 'rate limited' });
  });
});

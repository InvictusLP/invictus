import { describe, expect, it } from 'vitest';
import { exchangeRatesSchema, TOKEN_LIST_LIMIT, tokenListSchema } from './market.ts';

const token = {
  chain: 'eip155:8453',
  address: null,
  symbol: 'ETH',
  name: 'Ether',
  logoUrl: null,
  decimals: 18,
  tier: 'native',
  priceUsd: { status: 'unavailable', reason: 'no USD price' },
};
const list = { chain: token.chain, tokens: [token], asOf: 1 };

describe('token list', () => {
  it('requires every token to belong to the response chain', () => {
    expect(tokenListSchema.safeParse(list).success).toBe(true);
    expect(tokenListSchema.safeParse({ ...list, tokens: [] }).success).toBe(true);
    const foreign = { ...token, chain: 'eip155:1' };
    for (const tokens of [[foreign], [token, foreign], [foreign, token]])
      expect(tokenListSchema.safeParse({ ...list, tokens }).success).toBe(false);
  });

  it('preserves the size limit and token validation', () => {
    expect(tokenListSchema.safeParse({ ...list, tokens: Array(TOKEN_LIST_LIMIT).fill(token) }).success).toBe(true);
    expect(tokenListSchema.safeParse({ ...list, tokens: Array(TOKEN_LIST_LIMIT + 1).fill(token) }).success).toBe(false);
    for (const invalid of [
      { ...token, decimals: -1 },
      { ...token, tier: 'untrusted' },
    ])
      expect(tokenListSchema.safeParse({ ...list, tokens: [invalid] }).success).toBe(false);
  });
});

describe('exchange rates', () => {
  const rates = {
    base: 'USD',
    rates: [
      { currency: 'EUR', perUsd: { status: 'exact', value: '0.92', observedAt: 1 } },
      { currency: 'IDR', perUsd: { status: 'unavailable', reason: 'No rate source answered.' } },
    ],
    source: { name: 'ExchangeRate-API', url: 'https://www.exchangerate-api.com', publishedOn: '2026-10-29' },
  };

  it('takes measured rates from USD, with their source or none', () => {
    expect(exchangeRatesSchema.safeParse(rates).success).toBe(true);
    expect(exchangeRatesSchema.safeParse({ ...rates, source: null }).success).toBe(true);
  });

  it('refuses another base, a currency twice or not ISO 4217, a bare number, or a source of no day', () => {
    const [eur] = rates.rates;
    for (const invalid of [
      { ...rates, base: 'EUR' },
      { ...rates, rates: [eur, eur] },
      { ...rates, rates: [{ ...eur, currency: 'eur' }] },
      { ...rates, rates: [{ ...eur, perUsd: 0.92 }] },
      { ...rates, source: { ...rates.source, publishedOn: '29/10/2026' } },
      { ...rates, source: { ...rates.source, url: 'javascript:alert(1)' } },
    ])
      expect(exchangeRatesSchema.safeParse(invalid).success).toBe(false);
  });
});

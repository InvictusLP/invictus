import { describe, expect, it } from 'vitest';
import { exchangeRatesSchema, TOKEN_LIST_LIMIT, tokenListSchema, tokenLookupSchema, tokenPageSchema } from './market.ts';

const token = {
  chain: 'eip155:8453',
  address: null,
  symbol: 'ETH',
  name: 'Ether',
  logo: null,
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

describe('token lookup', () => {
  const { tier: _, priceUsd, ...ref } = token;
  const found = {
    token: { ...ref, address: `0x${'7'.repeat(40)}` },
    tier: null,
    security: { status: 'unavailable', reason: 'no answer' },
    priceUsd,
    asOf: 1,
  };

  it('says whether a token is on the verified registry, by its tier or null', () => {
    expect(tokenLookupSchema.safeParse(found).success).toBe(true);
    expect(tokenLookupSchema.safeParse({ ...found, tier: 'trusted' }).success).toBe(true);
    expect(tokenLookupSchema.safeParse({ ...found, tier: 'unverified' }).success).toBe(false);
    const { security: __, ...unchecked } = found;
    expect(tokenLookupSchema.safeParse(unchecked).success).toBe(false);
  });
});

describe('token page', () => {
  const { tier: _, priceUsd, ...ref } = token;
  const stamp = { source: 'geckoterminal', observedAt: 5 };
  const page = {
    token: { ...ref, address: `0x${'7'.repeat(40)}` },
    tier: null,
    security: { status: 'unavailable', reason: 'no answer' },
    priceUsd,
    description: { ...stamp, value: 'A token.' },
    links: { ...stamp, value: [{ label: 'Website', url: 'https://example.com/' }] },
    socials: null,
    tags: { ...stamp, value: ['meme'] },
    creators: null,
    launchpad: { ...stamp, value: { id: 'pump', name: 'Pump', graduation: { graduated: false } } },
    asOf: 1,
  };

  it('serves declared text with its source and null where nothing was declared', () => {
    expect(tokenPageSchema.safeParse(page).success).toBe(true);
    expect(tokenPageSchema.safeParse({ ...page, description: { value: 'x', source: 'a' } }).success).toBe(false);
    const { socials: __, ...missing } = page;
    expect(tokenPageSchema.safeParse(missing).success).toBe(false);
  });

  it('refuses a link that is not https', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'http://example.com', '//example.com', '/path', 'https://a b'])
      for (const field of ['links', 'socials'])
        expect(tokenPageSchema.safeParse({ ...page, [field]: { ...stamp, value: [{ label: 'x', url }] } }).success).toBe(false);
  });

  it('bounds its text and lists', () => {
    expect(tokenPageSchema.safeParse({ ...page, description: { ...stamp, value: 'x'.repeat(2001) } }).success).toBe(false);
    expect(tokenPageSchema.safeParse({ ...page, tags: { ...stamp, value: Array(17).fill('t') } }).success).toBe(false);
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

  const measuredRates = (value: string) => [
    { status: 'exact', value, observedAt: 1 },
    { status: 'stale', value, observedAt: 1 },
    { status: 'provisional', value, observedAt: 1, source: 'one' },
    {
      status: 'disputed',
      values: [
        { value, source: 'one' },
        { value: '1', source: 'two' },
      ],
      observedAt: 1,
    },
    {
      status: 'disputed',
      values: [
        { value: '1', source: 'one' },
        { value, source: 'two' },
      ],
      observedAt: 1,
    },
  ];

  it('preserves positive rates as decimal text in every measured state', () => {
    for (const value of [
      '1',
      '0.92',
      '000.00100',
      '9007199254740993.1234567890123456789',
      `0.${'0'.repeat(77)}1`,
      '9'.repeat(80),
    ])
      for (const perUsd of measuredRates(value)) {
        const answer = { ...rates, rates: [{ currency: 'EUR', perUsd }] };
        expect(exchangeRatesSchema.parse(answer)).toEqual(answer);
      }
  });

  it('refuses zero and negative rates in every measured state', () => {
    for (const value of ['0', '0.00', '000.000', '-0', '-0.00', '-1', '-0.92', `-0.${'0'.repeat(76)}1`])
      for (const perUsd of measuredRates(value))
        expect(exchangeRatesSchema.safeParse({ ...rates, rates: [{ currency: 'EUR', perUsd }] }).success).toBe(false);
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
